import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { ADMIN_TOKEN_MIN_LENGTH, secureEquals } from '../common/secure-compare';

// nanoid 형식 (영숫자 + `_` `-`, 8~16자). 임의 문자열로 enumeration 시도 차단.
const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{8,16}$/;
const MAX_ROOMS_PER_SOCKET = 20;
const MAX_ADMIN_AUTH_FAILS = 5;

// 결과 push 묶기 — 투표가 몰려도 방마다 계산은 한 번.
// 마지막 변경 후 250ms 조용하면 보내고(trailing debounce), 계속 몰려도 첫 변경
// 후 1초 안에는 반드시 보낸다(max wait).
export const RESULTS_DEBOUNCE_MS = 250;
export const RESULTS_MAX_WAIT_MS = 1000;

// 결과를 계산해 주는 쪽(RoomsService)이 등록한다. 게이트웨이가 RoomsService 를
// 직접 주입하면 RoomsService 가 게이트웨이를 주입하는 순환이 생겨서 콜백으로 푼다.
// 변경 순번 — 쓰기가 커밋된 **뒤** emitResultsUpdated 에서 1씩 올린다.
// 결과를 계산하기 직전에 읽은 값(seq)이 W 의 순번 이상이면 그 계산은 W 의 커밋 뒤에
// 시작했다는 뜻이라 W 를 담고 있다. 클라이언트는 시계 대신 이 순번으로 "내 저장보다
// 먼저 계산된 낡은 결과" 를 가려낸다. 서버 재시작 뒤에도 줄지 않게 시작 시각으로 띄운다.
//
// 그래도 배포 때 컨테이너 시계가 뒤로 가면(NTP 보정 등) 새 프로세스의 seq 가 더 작을 수
// 있다. 그래서 프로세스마다 bootId 를 하나 만들어 모든 결과·쓰기 응답·방 상태 이벤트에 같이
// 싣는다. 클라이언트는 bootId 가 바뀌면 순번 상태를 버리고 새 스냅샷을 받아들인다.
export const BOOT_ID = randomUUID();
let changeSeq = Date.now() * 1000;
export function currentChangeSeq(): number {
  return changeSeq;
}

export type ResultsProvider = (roomId: string) => Promise<unknown>;

// 순번 표식 — 쓰기 응답·방 상태 이벤트에 `...stamp(seq)` 로 펼친다.
export function stamp(seq: number): { seq: number; bootId: string } {
  return { seq, bootId: BOOT_ID };
}

// 계산 상한 — 쿼리가 멈추면 방의 묶음 상태(running)가 영영 안 풀려 push 가 끊긴다.
export const RESULTS_COMPUTE_TIMEOUT_MS = 5000;
// 같은 소켓이 같은 방에 join 을 반복해도 스냅샷은 이 간격에 한 번만.
export const SNAPSHOT_MIN_INTERVAL_MS = 2000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout ${ms}ms`)), ms);
    t.unref?.();
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

interface PendingResults {
  firstAt: number;
  timer: NodeJS.Timeout | null;
  running: boolean;
  dirty: boolean;
  refreshMe: boolean;
}

// CORS_ORIGIN을 연결 시점에 lazy 평가한다.
// (모듈 import 시점엔 ConfigModule의 .env 로딩이 아직 안 끝나 process.env가 비어있을 수 있다)
function allowedOrigins(): string[] {
  return (process.env.CORS_ORIGIN ?? 'http://localhost:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

@Injectable()
@WebSocketGateway({
  cors: {
    credentials: true,
    origin: (
      origin: string | undefined,
      cb: (err: Error | null, allow?: boolean) => void,
    ) => {
      const allowed = allowedOrigins();
      // origin 없는 요청(서버-서버, 헬스체크 등)은 허용
      if (!origin || allowed.includes(origin)) cb(null, true);
      else cb(new Error('Not allowed by CORS'), false);
    },
  },
})
export class RealtimeGateway implements OnGatewayInit, OnModuleDestroy {
  @WebSocketServer()
  server!: Server;

  private readonly log = new Logger(RealtimeGateway.name);
  private resultsProvider: ResultsProvider | null = null;
  private readonly pendingResults = new Map<string, PendingResults>();

  afterInit() {
    this.log.log('socket.io ready');
  }

  @SubscribeMessage('room:join')
  joinRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { roomId?: unknown },
  ): { ok: boolean; room?: string } {
    const roomId = typeof data?.roomId === 'string' ? data.roomId : '';
    if (!ROOM_ID_PATTERN.test(roomId)) return { ok: false };
    const room = `room:${roomId}`;
    // 소켓 하나가 방을 무한히 구독해 서버 메모리를 늘리는 것 방지.
    // client.rooms 에는 자기 id 방이 하나 들어 있다. 실제 사용은 1~2개.
    if (!client.rooms.has(room) && client.rooms.size > MAX_ROOMS_PER_SOCKET) {
      return { ok: false };
    }
    void client.join(room);
    // 들어온 소켓에게 지금 결과를 한 번 보낸다(이 소켓에만 — 묶음 방송이 아니다).
    // join 이 먼저고 계산은 그 뒤라서, 이후의 변경은 일반 push 로 오고 그 사이 틈이 없다.
    // 첫 화면이 낡았어도(캐시·재연결 동안 놓친 변경) 별도 조회 없이 맞춰진다.
    // join 을 반복해 계산(쿼리 5개)을 계속 시키지 못하게 소켓·방마다 2초에 한 번만.
    // 첫 join 은 항상 보낸다.
    const sockData = client.data as { snapshotAt?: Record<string, number> };
    const at = (sockData.snapshotAt ??= {});
    const now = Date.now();
    if (at[roomId] == null || now - at[roomId] >= SNAPSHOT_MIN_INTERVAL_MS) {
      at[roomId] = now;
      void this.sendSnapshot(client, roomId);
    }
    return { ok: true, room: roomId };
  }

  private async sendSnapshot(client: Socket, roomId: string) {
    if (!this.resultsProvider) return;
    try {
      const results = await withTimeout(
        this.resultsProvider(roomId),
        RESULTS_COMPUTE_TIMEOUT_MS,
      );
      client.emit('room:results_updated', {
        roomId,
        results,
        refreshMe: false,
      });
    } catch {
      // 없는 방 등 — 조용히. 클라이언트는 폴백 조회를 한다.
    }
  }

  @SubscribeMessage('room:leave')
  leaveRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { roomId?: unknown },
  ): { ok: boolean } {
    const roomId = typeof data?.roomId === 'string' ? data.roomId : '';
    if (!ROOM_ID_PATTERN.test(roomId)) return { ok: false };
    void client.leave(`room:${roomId}`);
    return { ok: true };
  }

  setResultsProvider(fn: ResultsProvider) {
    this.resultsProvider = fn;
  }

  onModuleDestroy() {
    for (const p of this.pendingResults.values()) {
      if (p.timer) clearTimeout(p.timer);
    }
    this.pendingResults.clear();
  }

  // 표·참여자·장소 등 "결과 화면" 값이 바뀌었다는 신호.
  // 이벤트 이름과 `roomId` 는 예전 그대로(캐시된 옛 JS 는 이걸 보고 다시 조회한다).
  // 여기에 방마다 한 번 계산한 `results`(공개 GET /results 와 같은 값)를 실어 보내서
  // 방에 열려 있는 탭마다 GET /results 를 부르던 걸 없앤다.
  // refreshMe: "내 것"(/me — 내 장소 👍)도 이 변경으로 달라질 수 있는 경우만 true.
  // 반환: 이 변경의 순번 — 쓰기 응답에 실어 보내면 클라이언트가 "이 순번 이상으로
  // 계산된 결과" 부터 내 저장을 담고 있다고 판단한다. 쓰기가 커밋된 뒤에 불러야 한다.
  emitResultsUpdated(
    roomId: string,
    opts: { refreshMe?: boolean } = {},
  ): number {
    const seq = ++changeSeq;
    if (!this.resultsProvider) {
      // 제공자 미등록(단위 테스트 등) — 예전 방식 그대로.
      this.server
        ?.to(`room:${roomId}`)
        .emit('room:results_updated', { roomId });
      return seq;
    }
    let p = this.pendingResults.get(roomId);
    if (!p) {
      p = {
        firstAt: Date.now(),
        timer: null,
        running: false,
        dirty: false,
        refreshMe: false,
      };
      this.pendingResults.set(roomId, p);
    }
    if (opts.refreshMe) p.refreshMe = true;
    if (p.running) {
      // 계산 중에 또 바뀜 — 끝나면 한 번 더.
      p.dirty = true;
      return seq;
    }
    this.scheduleResultsFlush(roomId, p);
    return seq;
  }

  private scheduleResultsFlush(roomId: string, p: PendingResults) {
    if (p.timer) clearTimeout(p.timer);
    const sinceFirst = Date.now() - p.firstAt;
    const delay = Math.max(
      0,
      Math.min(RESULTS_DEBOUNCE_MS, RESULTS_MAX_WAIT_MS - sinceFirst),
    );
    p.timer = setTimeout(() => void this.flushResults(roomId), delay);
    // 대기 중인 타이머가 프로세스 종료를 붙잡지 않게
    p.timer.unref?.();
  }

  private async flushResults(roomId: string) {
    const p = this.pendingResults.get(roomId);
    if (!p) return;
    p.timer = null;
    p.running = true;
    p.dirty = false;
    const refreshMe = p.refreshMe;
    p.refreshMe = false;
    const channel = `room:${roomId}`;
    try {
      // 구독자가 없으면 계산할 필요가 없다.
      // (어댑터를 못 읽는 환경이면 구독자가 있다고 보고 계산한다)
      const adapterRooms = this.server?.sockets?.adapter?.rooms;
      const hasListeners = adapterRooms
        ? (adapterRooms.get(channel)?.size ?? 0) > 0
        : true;
      if (hasListeners && this.resultsProvider) {
        let results: unknown;
        try {
          results = await withTimeout(
            this.resultsProvider(roomId),
            RESULTS_COMPUTE_TIMEOUT_MS,
          );
        } catch (err) {
          // 방이 지워졌거나 DB 오류 — 결과 없이 신호만 보내 클라이언트가 직접 조회하게 한다
          // (방 삭제면 거기서 404 를 받는다). 예전 동작과 같다.
          this.log.warn(
            `results push compute failed (${roomId}): ${(err as Error)?.message}`,
          );
        }
        this.server
          ?.to(channel)
          .emit(
            'room:results_updated',
            results === undefined ? { roomId } : { roomId, results, refreshMe },
          );
      }
    } finally {
      p.running = false;
      if (p.dirty) {
        p.firstAt = Date.now();
        this.scheduleResultsFlush(roomId, p);
      } else {
        this.pendingResults.delete(roomId);
      }
    }
  }

  // 마감·지역·확정은 결과 payload 에도 들어 있는 값이다. 그래서 이 변경들도 순번을 올리고
  // 결과 push 를 예약한다(이미 날아가는 중인 더 낡은 push 가 되돌리지 못하게).
  // 반환 stamp 는 쓰기 응답에 싣는다. 이벤트에도 같이 실어 받는 탭이 ack 로 쓴다.
  emitDeadlineUpdated(roomId: string, deadline: string | null) {
    const seq = this.emitResultsUpdated(roomId);
    this.server
      .to(`room:${roomId}`)
      .emit('room:deadline_updated', { roomId, deadline, ...stamp(seq) });
    return stamp(seq);
  }

  emitRegionUpdated(roomId: string, region: string | null) {
    const seq = this.emitResultsUpdated(roomId);
    this.server
      .to(`room:${roomId}`)
      .emit('room:region_updated', { roomId, region, ...stamp(seq) });
    return stamp(seq);
  }

  emitRoomDeleted(roomId: string) {
    this.server.to(`room:${roomId}`).emit('room:deleted', { roomId });
  }

  // 모임 확정/해제 — 방 참여자 전원에게 실시간 배너를 띄우기 위한 브로드캐스트.
  emitConfirmed(
    roomId: string,
    payload: { confirmedDateId: number | null; confirmedDate: string | null },
  ) {
    const seq = this.emitResultsUpdated(roomId);
    this.server
      .to(`room:${roomId}`)
      .emit('room:confirmed', { roomId, ...payload, ...stamp(seq) });
    return stamp(seq);
  }

  // 어드민 페이지가 구독하는 채널. 이벤트마다 type 을 분리한다.
  // 인증은 단순 token-by-event 로 단순화 — 클라이언트가 'admin:auth' 로
  // 토큰을 보내면 그 소켓만 admin 룸에 합류시킨다.
  @SubscribeMessage('admin:auth')
  adminAuth(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { token?: unknown },
  ): { ok: boolean } {
    const expected = process.env.ADMIN_TOKEN ?? '';
    const got = typeof data?.token === 'string' ? data.token : '';
    if (
      expected.length >= ADMIN_TOKEN_MIN_LENGTH &&
      secureEquals(got, expected)
    ) {
      void client.join('admin');
      return { ok: true };
    }
    // 소켓 하나로 토큰을 계속 대입하지 못하게 — 몇 번 틀리면 연결을 끊는다.
    const fails =
      ((client.data as { adminFails?: number }).adminFails ?? 0) + 1;
    (client.data as { adminFails?: number }).adminFails = fails;
    if (fails >= MAX_ADMIN_AUTH_FAILS) client.disconnect(true);
    return { ok: false };
  }

  emitAdminEvent(type: string, payload: Record<string, unknown>) {
    this.server
      .to('admin')
      .emit('admin:event', { type, ts: new Date().toISOString(), ...payload });
  }
}
