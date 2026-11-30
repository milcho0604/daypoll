import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import type { JoinRoomResponse } from '@whenever/shared';
import { MAX_PARTICIPANTS_PER_ROOM } from '@whenever/shared';
import { PG_POOL } from '../database/database.module';
import { withTransaction } from '../common/db.helpers';

// 트랜잭션 안에서 rooms row 를 FOR UPDATE 로 잠그고 write 가능(미마감·미확정)한지
// 재검증한다. 확정(confirmDate 의 UPDATE)과 직렬화해, 사전 체크→write 사이 확정이
// 끼어들어 잠금이 새는 TOCTOU 를 막는다.
async function assertRoomWritable(
  c: PoolClient,
  roomId: string,
): Promise<void> {
  const r = await c.query<{
    deadline: Date | null;
    confirmed_date_id: string | null;
  }>(
    `SELECT deadline, confirmed_date_id::text FROM rooms WHERE id = $1 FOR UPDATE`,
    [roomId],
  );
  if (r.rowCount === 0) throw new NotFoundException('room not found');
  const dl = r.rows[0].deadline;
  if (dl && dl.getTime() <= Date.now()) {
    throw new HttpException('room is locked', HttpStatus.LOCKED);
  }
  if (r.rows[0].confirmed_date_id != null) {
    throw new HttpException('room is confirmed', HttpStatus.LOCKED);
  }
}

// 불참 토글 가능 여부. 날짜 투표만 있던 때는 "날짜 확정 = 잠금" 하나였지만,
// 장소 투표는 날짜 확정 뒤에도 열려 있다. 그래서:
//   - 마감 지남 → 잠금
//   - 날짜 미확정 → 허용 (기존 그대로)
//   - 날짜 확정 + 장소 투표 열림 → **복귀(false)만** 허용. 불참했던 친구가
//     돌아와 장소를 고를 수 있게. 불참(true)은 막는다 — 불참은 날짜표를 지워
//     확정된 날짜의 표수를 흔든다(강퇴를 막는 것과 같은 이유).
//   - 날짜·장소 둘 다 확정 → 잠금
function declineBlockReason(
  row: {
    deadline: Date | null;
    confirmed_date_id: string | null;
    confirmed_place_id: string | null;
  },
  declined: boolean,
): string | null {
  if (row.deadline && row.deadline.getTime() <= Date.now()) {
    return 'room is locked';
  }
  if (row.confirmed_date_id == null) return null;
  if (!declined && row.confirmed_place_id == null) return null;
  return 'room is confirmed';
}

async function assertDeclineWritable(
  c: PoolClient,
  roomId: string,
  declined: boolean,
): Promise<void> {
  const r = await c.query<{
    deadline: Date | null;
    confirmed_date_id: string | null;
    confirmed_place_id: string | null;
  }>(
    `SELECT deadline, confirmed_date_id::text, confirmed_place_id::text
       FROM rooms WHERE id = $1 FOR UPDATE`,
    [roomId],
  );
  if (r.rowCount === 0) throw new NotFoundException('room not found');
  const reason = declineBlockReason(r.rows[0], declined);
  if (reason) throw new HttpException(reason, HttpStatus.LOCKED);
}
import { newToken } from '../common/ids';
import { hashPin, verifyPin } from '../common/pin';
import { secureEquals } from '../common/secure-compare';
import { RealtimeGateway } from '../realtime/realtime.gateway';

// advisory lock 키공간 구분용 네임스페이스(첫 번째 int4). 두 인자 형태는 한 인자(bigint) 형태와
// 서로 다른 공간이라 e2e 직렬화 락 같은 다른 잠금과 안 겹친다. 잠금 순서는 항상 닉네임 → 방.
const LOCK_NS_NICK = 0x4e49434b; // 'NICK'
const LOCK_NS_CAP = 0x43415020; // 'CAP '

@Injectable()
export class ParticipantsService {
  private readonly logger = new Logger(ParticipantsService.name);
  // PIN 닉네임당 lockout — IP-기반 rate limit 위에 닉네임 차원 추가 가드.
  // 공격자가 IP 회전으로 IP rate limit 을 피해도 같은 (방, 닉네임) 조합은
  // 5회 실패 시 30분 잠금. in-memory 라 재시작 시 리셋.
  private readonly pinFailures = new Map<
    string,
    { count: number; until: number; ts: number }
  >();
  private static readonly PIN_MAX_ATTEMPTS = 5;
  private static readonly PIN_LOCKOUT_MS = 30 * 60 * 1000;
  private lastPinSweep = Date.now();
  // IP 와 무관한 상한 — IP(또는 IPv6 대역)를 바꿔 가며 위 잠금을 피하는 대입을 막는다.
  // PIN 만 넣는 경로는 방 전체가 후보라 방 단위로, 닉네임 경로는 그 닉네임 단위로 센다.
  // 닉네임 상한을 IP 잠금(5)보다 넉넉하게 둬서 트롤이 한 IP 로 남의 복원을 막기 어렵게 한다.
  private readonly pinWindows = new Map<
    string,
    { count: number; start: number }
  >();
  private static readonly PIN_WINDOW_MS = 60 * 60 * 1000;
  static readonly PIN_ROOM_MAX_FAILURES = 30;
  static readonly PIN_NICKNAME_MAX_FAILURES = 20;

  // ── 재시작해도 안 지워지는 30일 롤링 상한 (DB, 마이그레이션 0017) ────────────────
  // 위 메모리 카운터는 배포·재시작 때마다 0 으로 돌아가고, IP 를 바꾸면 우회된다.
  // 4자리 PIN = 10,000 가지라, 시간·IP 와 무관하게 "누적 시도 횟수" 자체를 막아야 끝까지 안전하다.
  //  - 닉네임 경로: 참여자 한 명당 30일에 60회 (participants.pin_fail_count / pin_fail_since)
  //  - PIN 만 넣는 경로: 방 하나당 30일에 PIN 검증 120회 (rooms.pin_only_fail_count / pin_only_fail_since)
  // 창이 30일 지나면 다음 시도가 카운트를 새로 시작한다.
  // 세는 단위는 "요청" 이 아니라 "PIN 검증(scrypt) 횟수" 다: 닉네임 경로는 요청 1회 = 검증 1회,
  // PIN-only 는 요청 1회가 후보 n 명(≤20)을 전부 검증하므로 방 카운터를 max(1, n) 만큼 올린다.
  // (요청 수로 세면 후보 20명 방에서 한 추측이 20명에게 동시에 가는 걸 놓친다.)
  //
  // 계산 — 방은 90일 뒤 정리되므로 창은 최대 3번, 4자리 PIN 은 10,000 가지:
  //  · 한 대상 기준: 닉네임 60×3 = 180 + PIN-only 요청 ≤ 120/n 개×3 (n=1 이 최악이라 360)
  //    = 최대 540회 → 5.4%. 후보가 많을수록 PIN-only 몫은 줄어든다(n=20 이면 18회).
  //  · 방 안 누군가 하나라도 (공격자가 닉네임을 다 알 때): 대상 n 명이 각자 닉네임 180회씩 +
  //    PIN-only 검증 360회 → n=20 이면 약 3,960회 → 1-e^-0.396 ≈ 33% (90일 내내 쉬지 않고 시도할 때).
  //    이 값은 PIN-only 가 아니라 "대상마다 따로 있는 닉네임 상한" 이 좌우한다.
  //    닉네임 상한을 30 으로 낮추면 n=20 에서 약 19% 로 줄지만, 정상 사용자의 오타 여유도 준다.
  //    지금은 60/120 을 유지한다 — 4자리 PIN 자체의 한계라 완전한 해법은 PIN 자릿수를 늘리는 것.
  // 상한이 없으면 IP 만 바꿔도 100% 에 수렴한다. 성공하면 이번 요청이 예약한 만큼만 되돌려(환불)
  // 공격자가 쌓은 실패 기록은 지워지지 않는다. 정상 사용자는 오타 몇 번이라 상한에 닿지 않는다.
  // 받아들인 트레이드오프: 남이 일부러 틀려서 상한을 태우면 그 참여자의 "PIN 복원" 은 막힌다 —
  // 하지만 길어야 30일이면 풀린다(방장도 그때 다시 복원 가능). 그동안 이미 쓰던 기기의 토큰
  // (localStorage)은 그대로라 투표는 계속되고, PIN-only 가 잠겨도 닉네임을 같이 넣는 경로는
  // 별개 카운터라 열려 있다.
  static readonly PIN_NICKNAME_WINDOW_MAX = 60;
  static readonly PIN_ROOM_ONLY_WINDOW_MAX = 120;
  static readonly PIN_DB_WINDOW_DAYS = 30;
  // PIN 만 넣는 요청 한 번이 scrypt 를 몇 번 돌리는지 묶는다 — 후보가 이보다 많으면 검증하지 않고
  // 닉네임을 요구한다 (PIN 과 무관한 응답이라 아무것도 새지 않는다).
  static readonly PIN_ONLY_MAX_CANDIDATES = 20;
  // 방 하나에서 동시에 처리하는 복원 요청 수. 시도 횟수는 요청 "시작" 때 먼저 예약하지만,
  // scrypt(CPU)를 동시에 수십 개 돌리게 두면 서버가 막히므로 방 단위로도 묶는다.
  static readonly PIN_ROOM_MAX_IN_FLIGHT = 3;
  private readonly recoverInFlight = new Map<string, number>();

  private pinKey(roomId: string, nickname: string): string {
    return `${roomId}::${nickname.trim().toLowerCase()}`;
  }

  // 마지막 갱신 후 lockout 기간(30분) 지난 엔트리를 가끔 청소.
  // 다시 접근 안 되는 (방,닉네임) 조합이 영구 누적되는 메모리 누수를 막는다.
  private sweepPinFailures(now: number): void {
    if (now - this.lastPinSweep < 60_000) return;
    this.lastPinSweep = now;
    for (const [k, v] of this.pinFailures) {
      if (now - v.ts > ParticipantsService.PIN_LOCKOUT_MS) {
        this.pinFailures.delete(k);
      }
    }
    for (const [k, v] of this.pinWindows) {
      if (now - v.start > ParticipantsService.PIN_WINDOW_MS) {
        this.pinWindows.delete(k);
      }
    }
  }

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly realtime: RealtimeGateway,
  ) {}

  async join(
    roomId: string,
    nickname: string,
    pin?: string,
    creatorToken?: string,
  ): Promise<JoinRoomResponse> {
    const roomRes = await this.pool.query<{ creator_token: string | null }>(
      'SELECT creator_token FROM rooms WHERE id = $1',
      [roomId],
    );
    if (roomRes.rowCount === 0) {
      throw new NotFoundException('room not found');
    }
    const base = nickname.trim();
    const clientToken = newToken();
    const pinHash = pin ? await hashPin(pin) : null;

    // 같은 방에 같은 닉네임이 이미 있으면 "지수 (2)" 식으로 자동 차별화.
    // 카운트→insert 사이 경쟁(TOCTOU)으로 같은 닉네임이 동시 생성되지 않도록
    // (방, 닉네임) 단위 advisory lock 으로 동시 입장을 직렬화한다.
    const { finalNickname, participantId } = await withTransaction(
      this.pool,
      async (c) => {
        await c.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [
          LOCK_NS_NICK,
          `${roomId}:${base.toLowerCase()}`,
        ]);
        // 방 인원 상한. 닉네임이 다른 동시 입장은 위 잠금으로 직렬화되지 않으므로
        // 방 단위 잠금을 하나 더 잡고(투표 쪽 rooms FOR UPDATE 와 안 부딪치게 advisory 로),
        // 그 안에서 센다. 잠금 순서는 항상 닉네임 → 방이라 교착이 없다.
        await c.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [
          LOCK_NS_CAP,
          roomId,
        ]);
        const cnt = await c.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM participants WHERE room_id = $1',
          [roomId],
        );
        if (cnt.rows[0].n >= MAX_PARTICIPANTS_PER_ROOM) {
          throw new ConflictException('room is full');
        }
        // 접미사는 COUNT 가 아니라 "실제 비어있는 번호" 로 — 강퇴로 구멍이 나도
        // 기존 닉네임("지수 (2)")과 중복 생성되지 않는다. LIKE 와일드카드는 이스케이프.
        const esc = base.replace(/([\\%_])/g, '\\$1');
        const dup = await c.query<{ nickname: string }>(
          `SELECT nickname FROM participants
           WHERE room_id = $1 AND (nickname = $2 OR nickname LIKE $3 || ' (%)')`,
          [roomId, base, esc],
        );
        const taken = new Set(dup.rows.map((r) => r.nickname));
        let fn = base;
        if (taken.has(base)) {
          let n = 2;
          while (taken.has(`${base} (${n})`)) n++;
          fn = `${base} (${n})`;
        }
        const res = await c.query<{ id: string; nickname: string }>(
          `INSERT INTO participants (room_id, nickname, client_token, pin_hash)
           VALUES ($1, $2, $3, $4)
           RETURNING id::text, nickname`,
          [roomId, fn, clientToken, pinHash],
        );
        return {
          finalNickname: res.rows[0].nickname,
          participantId: Number(res.rows[0].id),
        };
      },
    );

    // 방 만든 사람의 첫 입장 — creator_token 매칭되면 이 participant 를 방 주인으로 link.
    // 그 후 같은 PIN 으로 다른 기기 복원 시 creator_token 자동 회수 가능.
    let returnedCreatorToken: string | undefined;
    if (
      creatorToken &&
      roomRes.rows[0].creator_token &&
      secureEquals(creatorToken, roomRes.rows[0].creator_token)
    ) {
      await this.pool.query(
        `UPDATE rooms SET creator_participant_id = $1
         WHERE id = $2 AND creator_participant_id IS NULL`,
        [participantId, roomId],
      );
      returnedCreatorToken = roomRes.rows[0].creator_token;
    }

    this.realtime.emitResultsUpdated(roomId); // 참여자 수 변경
    this.realtime.emitAdminEvent('participant_joined', {
      roomId,
      nickname: finalNickname,
    });
    return {
      participantId,
      clientToken,
      nickname: finalNickname,
      creatorToken: returnedCreatorToken,
    };
  }

  async recover(
    roomId: string,
    pin: string,
    nickname?: string,
    ip?: string,
  ): Promise<JoinRoomResponse> {
    // 방 단위 동시 처리 상한 — 넘으면 DB·scrypt 에 닿기 전에 바로 429.
    const inFlight = this.recoverInFlight.get(roomId) ?? 0;
    if (inFlight >= ParticipantsService.PIN_ROOM_MAX_IN_FLIGHT) {
      throw new HttpException(
        'too many concurrent attempts — try again later',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.recoverInFlight.set(roomId, inFlight + 1);
    try {
      return await this.recoverGuarded(roomId, pin, nickname, ip);
    } finally {
      const left = (this.recoverInFlight.get(roomId) ?? 1) - 1;
      if (left <= 0) this.recoverInFlight.delete(roomId);
      else this.recoverInFlight.set(roomId, left);
    }
  }

  private async recoverGuarded(
    roomId: string,
    pin: string,
    nickname: string | undefined,
    ip: string | undefined,
  ): Promise<JoinRoomResponse> {
    // 1) IP 단위 잠금 — (방, 닉네임, IP) 또는 (방, IP). 5회 실패 시 30분.
    //    IP 로 좁혀서 트롤 한 명이 남의 복원을 통째로 잠그지 못하게 한다.
    // 2) IP 무관 상한 — 닉네임 경로는 (방, 닉네임) 1시간 20회, PIN 만 넣는 경로는 방 1시간 30회.
    //    IP/대역을 바꿔 가며 1) 을 피하는 대입을 막는다 (4자리 = 1만 가지).
    //    PIN 만 넣는 경로가 막혀도 닉네임을 같이 넣으면 복원할 수 있다.
    // 3) 30일 롤링 상한(DB) — 위 둘은 재시작하면 지워지므로 PIN_*_WINDOW_MAX 참고.
    //
    // 중요: 1)·2) 는 첫 await 이전에 "예약"한다. 실패 기록을 DB 조회·scrypt 뒤에 하면, 동시에
    // 쏜 N 개 요청이 전부 카운트 0 을 보고 통과해 상한이 무력화된다. 그래서 모든 시도를 일단
    // 실패로 세고, 단일 매칭 성공일 때만 환불한다.
    const ipKey = ip ?? 'unknown';
    const key = nickname
      ? `${this.pinKey(roomId, nickname)}::ip:${ipKey}`
      : `${roomId}::ip:${ipKey}`;
    const windowKey = nickname
      ? `win::${this.pinKey(roomId, nickname)}`
      : `win::${roomId}`;
    const windowMax = nickname
      ? ParticipantsService.PIN_NICKNAME_MAX_FAILURES
      : ParticipantsService.PIN_ROOM_MAX_FAILURES;
    const now = Date.now();
    this.sweepPinFailures(now);
    const entry = this.pinFailures.get(key);
    if (entry && entry.until > now) {
      throw new HttpException(
        'too many failed attempts — try again later',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    // 잠금이 만료됐으면 실패 카운트도 리셋 — 안 그러면 만료 후 1회
    // 실패만으로 (count 6 ≥ 5) 즉시 30분 재잠금돼 사실상 영구 잠금이 된다.
    const expired = !!entry && entry.until > 0 && entry.until <= now;
    const win = this.pinWindows.get(windowKey);
    if (win && now - win.start > ParticipantsService.PIN_WINDOW_MS) {
      this.pinWindows.delete(windowKey);
    } else if (win && win.count >= windowMax) {
      throw new HttpException(
        'too many failed attempts — try again later',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // ── 예약 (동기) ──
    const nextCount = (expired ? 0 : (entry?.count ?? 0)) + 1;
    this.pinFailures.set(key, {
      count: nextCount,
      until:
        nextCount >= ParticipantsService.PIN_MAX_ATTEMPTS
          ? now + ParticipantsService.PIN_LOCKOUT_MS
          : 0,
      ts: now,
    });
    const w = this.pinWindows.get(windowKey);
    if (w) w.count += 1;
    else this.pinWindows.set(windowKey, { count: 1, start: now });

    // 환불: 이번 요청이 예약한 1회만 되돌린다 — 성공이든(정상 사용자) 아무것도 드러나지 않은
    // 거절(후보 과다 409)이든 같다. IP 엔트리를 통째로 지우면, 4번 틀린 멤버가 자기 PIN 으로
    // 한 번 성공해 5회/30분 잠금을 풀 수 있다. 이번 예약이 잠금을 걸었다면 그 잠금만 푼다
    // (이미 잠겨 있었다면 위에서 429 로 끝났으므로 여기 오지 않는다).
    const refundOne = () => {
      const cur = this.pinFailures.get(key);
      if (cur) {
        cur.count -= 1;
        if (cur.count < ParticipantsService.PIN_MAX_ATTEMPTS) cur.until = 0;
        if (cur.count <= 0) this.pinFailures.delete(key);
      }
      const cw = this.pinWindows.get(windowKey);
      if (cw && cw.count > 0) cw.count -= 1;
    };

    type Cand = {
      id: string;
      nickname: string;
      client_token: string;
      pin_hash: string | null;
    };
    let candidates: Cand[];
    let roomCounterReserved = false;
    let roomCost = 1;

    if (nickname) {
      // 닉네임 경로 — 30일 상한을 DB 에서 원자적으로 예약(UPDATE ... RETURNING)한 뒤에만 검증한다.
      // 동시 요청이 몇 개든 상한을 넘겨 통과할 수 없다. 창이 지났으면 같은 UPDATE 가 카운트를 1 로 되돌린다.
      const nick = nickname.trim();
      const reserved = await this.pool.query<Cand>(
        `UPDATE participants SET
           pin_fail_count = CASE
             WHEN pin_fail_since IS NULL
               OR pin_fail_since < now() - make_interval(days => $4)
             THEN 1 ELSE pin_fail_count + 1 END,
           pin_fail_since = CASE
             WHEN pin_fail_since IS NULL
               OR pin_fail_since < now() - make_interval(days => $4)
             THEN now() ELSE pin_fail_since END
          WHERE room_id = $1 AND nickname = $2 AND pin_hash IS NOT NULL
            AND (pin_fail_count < $3
                 OR pin_fail_since IS NULL
                 OR pin_fail_since < now() - make_interval(days => $4))
        RETURNING id::text, nickname, client_token, pin_hash`,
        [
          roomId,
          nick,
          ParticipantsService.PIN_NICKNAME_WINDOW_MAX,
          ParticipantsService.PIN_DB_WINDOW_DAYS,
        ],
      );
      if (reserved.rowCount === 0) {
        const exists = await this.pool.query(
          `SELECT 1 FROM participants
            WHERE room_id = $1 AND nickname = $2 AND pin_hash IS NOT NULL
            LIMIT 1`,
          [roomId, nick],
        );
        if (exists.rowCount) {
          // 상한에 걸림 — scrypt 도 돌리지 않는다.
          throw new HttpException(
            'pin recovery locked',
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
        throw new ForbiddenException('pin does not match');
      }
      candidates = reserved.rows;
    } else {
      // PIN 만 넣는 경로 — 방 전체가 후보. client_token 도 같이 SELECT: recover 는 새 토큰을
      // 발급하지 않고 기존 토큰을 그대로 반환해야 한 사람 = 한 토큰 (폰/PC 동시 본인 인식).
      const max = ParticipantsService.PIN_ONLY_MAX_CANDIDATES;
      const found = await this.pool.query<Cand>(
        `SELECT id::text, nickname, client_token, pin_hash FROM participants
          WHERE room_id = $1 AND pin_hash IS NOT NULL
          ORDER BY created_at ASC
          LIMIT $2`,
        [roomId, max + 1],
      );
      if (found.rows.length > max) {
        // 후보가 너무 많아 검증 비용이 커진다 — 검증하지 않고 닉네임을 요구한다.
        // PIN 과 무관한 응답이라 아무것도 드러나지 않으므로 예약을 되돌린다.
        refundOne();
        throw new HttpException(
          'multiple matches — provide nickname',
          HttpStatus.CONFLICT,
        );
      }
      if (found.rows.length > 0) {
        // 방 카운터는 "요청" 이 아니라 PIN 검증 횟수로 센다 — 후보 n 명이면 n 만큼.
        roomCost = Math.max(1, found.rows.length);
        const reserved = await this.pool.query(
          `UPDATE rooms SET
             pin_only_fail_count = CASE
               WHEN pin_only_fail_since IS NULL
                 OR pin_only_fail_since < now() - make_interval(days => $3)
               THEN $4::int ELSE pin_only_fail_count + $4::int END,
             pin_only_fail_since = CASE
               WHEN pin_only_fail_since IS NULL
                 OR pin_only_fail_since < now() - make_interval(days => $3)
               THEN now() ELSE pin_only_fail_since END
            WHERE id = $1
              AND (pin_only_fail_count < $2
                   OR pin_only_fail_since IS NULL
                   OR pin_only_fail_since < now() - make_interval(days => $3))
          RETURNING 1`,
          [
            roomId,
            ParticipantsService.PIN_ROOM_ONLY_WINDOW_MAX,
            ParticipantsService.PIN_DB_WINDOW_DAYS,
            roomCost,
          ],
        );
        if (reserved.rowCount === 0) {
          throw new HttpException(
            'pin recovery locked — provide nickname',
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
        roomCounterReserved = true;
      }
      candidates = found.rows;
    }

    // verifyPin 이 비동기(scrypt)라 순차 await — 후보는 최대 20 명.
    const matches: Cand[] = [];
    for (const row of candidates) {
      if (await verifyPin(pin, row.pin_hash)) matches.push(row);
    }

    if (matches.length === 1) {
      const row = matches[0];
      // 메모리 환불을 먼저(동기) — 이후 DB 환불이 실패해도 이중 청구는 없다(카운터가 그대로 남을 뿐).
      refundOne();
      // DB 환불은 최선 노력: 정답을 맞힌 정상 사용자가 카운터 갱신 실패 때문에 500 을 받지 않게
      // 실패하면 로그만 남기고 계속한다. 닉네임 경로는 이번 예약 1회만 환불한다(0 초기화는 공격자의
      // 누적까지 지운다). PIN-only 경로는 예약한 검증 횟수(roomCost)만큼 환불한다.
      try {
        if (nickname) {
          await this.pool.query(
            `UPDATE participants SET pin_fail_count = GREATEST(pin_fail_count - 1, 0)
              WHERE id = $1`,
            [row.id],
          );
        }
        if (roomCounterReserved) {
          await this.pool.query(
            `UPDATE rooms SET pin_only_fail_count = GREATEST(pin_only_fail_count - $2::int, 0)
              WHERE id = $1`,
            [roomId, roomCost],
          );
        }
      } catch (err) {
        this.logger.warn(
          `pin refund failed (room ${roomId.slice(0, 3)}…): ${(err as Error).message}`,
        );
      }

      // 이 participant 가 방 주인으로 link 되어 있으면 creator_token 도 회수.
      const ownerRes = await this.pool.query<{ creator_token: string | null }>(
        `SELECT creator_token FROM rooms
         WHERE id = $1 AND creator_participant_id = $2`,
        [roomId, row.id],
      );
      const creatorToken =
        ownerRes.rowCount && ownerRes.rows[0].creator_token
          ? ownerRes.rows[0].creator_token
          : undefined;

      return {
        participantId: Number(row.id),
        clientToken: row.client_token, // 기존 토큰 그대로 — 다른 기기 client_token 무효화 X
        nickname: row.nickname,
        creatorToken,
      };
    }

    if (matches.length > 1 && !nickname) {
      // 같은 방에 같은 PIN 가입자 여러 명 — 모호. 닉네임으로 다시 시도하라고 클라이언트에 알림.
      // 이 응답 자체가 "이 PIN 은 맞다" 는 신호라 시도 1회로 센다 (안 세면 무료 오라클).
      // 예약이 이미 실패로 세어 둔 상태 그대로 둔다 (환불 없음).
      throw new HttpException(
        'multiple matches — provide nickname',
        HttpStatus.CONFLICT,
      );
    }

    // 0 매칭 → 예약이 이미 실패로 세어 둔 상태 그대로 둔다.
    throw new ForbiddenException('pin does not match');
  }

  async updateAvailabilities(
    roomId: string,
    clientToken: string | undefined,
    dateIds: number[],
  ): Promise<{ dateIds: number[] }> {
    if (!clientToken) {
      throw new ForbiddenException('client token required');
    }

    // 마감 가드 — 기획서 8장 423 Locked
    const roomRes = await this.pool.query<{
      deadline: Date | null;
      confirmed_date_id: string | null;
    }>(`SELECT deadline, confirmed_date_id::text FROM rooms WHERE id = $1`, [
      roomId,
    ]);
    if (roomRes.rowCount === 0) {
      throw new NotFoundException('room not found');
    }
    const deadline = roomRes.rows[0].deadline;
    if (deadline && deadline.getTime() <= Date.now()) {
      throw new HttpException('room is locked', HttpStatus.LOCKED);
    }
    // 확정된 방은 투표/불참 잠금 (방장이 해제하면 다시 열림).
    if (roomRes.rows[0].confirmed_date_id != null) {
      throw new HttpException('room is confirmed', HttpStatus.LOCKED);
    }

    // 본인 검증
    const me = await this.pool.query<{ id: string; nickname: string }>(
      `SELECT id::text, nickname FROM participants WHERE room_id = $1 AND client_token = $2`,
      [roomId, clientToken],
    );
    if (me.rowCount === 0) {
      throw new ForbiddenException('not a participant');
    }
    const participantId = Number(me.rows[0].id);
    const nickname = me.rows[0].nickname;

    // 후보 날짜만 인정 (다른 방의 dateId, 임의 id 차단)
    const allowed = await this.pool.query<{ id: string }>(
      `SELECT id::text FROM room_dates WHERE room_id = $1`,
      [roomId],
    );
    const allowedSet = new Set(allowed.rows.map((r) => Number(r.id)));
    const filtered = Array.from(new Set(dateIds)).filter((id) =>
      allowedSet.has(id),
    );

    // 가능 날짜를 고르는 건 곧 "참석하겠다"는 뜻 → 불참 플래그를 자동으로 해제한다.
    await withTransaction(this.pool, async (c) => {
      // race 가드 — 확정/마감을 rooms row 잠금(FOR UPDATE) 후 재확인. 트랜잭션
      // 밖 사전 체크만으로는 체크→write 사이에 확정 UPDATE 가 커밋되면 잠금이
      // 새서(확정 후에도 투표가 커밋), 여기서 confirm 과 직렬화해 막는다.
      await assertRoomWritable(c, roomId);
      await c.query(`UPDATE participants SET declined = false WHERE id = $1`, [
        participantId,
      ]);
      // 전체 삭제 후 재삽입이 아니라 diff 로 — 유지되는 표의 created_at 이
      // 보존돼 어드민 일별/요일별 투표 추이가 재투표 때마다 왜곡되지 않는다.
      await c.query(
        `DELETE FROM availabilities
          WHERE participant_id = $1
            AND NOT (room_date_id = ANY($2::bigint[]))`,
        [participantId, filtered],
      );
      if (filtered.length > 0) {
        await c.query(
          `INSERT INTO availabilities (participant_id, room_date_id)
           SELECT $1, unnest($2::bigint[])
           ON CONFLICT DO NOTHING`,
          [participantId, filtered],
        );
      }
    });

    this.realtime.emitResultsUpdated(roomId);
    // 실제 선택이 있을 때만 "투표" 이벤트 — 전체 해제(0개)는 피드에 안 남긴다.
    if (filtered.length > 0) {
      this.realtime.emitAdminEvent('voted', {
        roomId,
        nickname,
        count: filtered.length,
      });
    }
    return { dateIds: filtered };
  }

  // 사람 단위 불참 토글. declined=true 면 가능 날짜를 전부 비운다(참석 안 하니까).
  async setDeclined(
    roomId: string,
    clientToken: string | undefined,
    declined: boolean,
  ): Promise<{ declined: boolean }> {
    if (!clientToken) {
      throw new ForbiddenException('client token required');
    }
    const roomRes = await this.pool.query<{
      deadline: Date | null;
      confirmed_date_id: string | null;
      confirmed_place_id: string | null;
    }>(
      `SELECT deadline, confirmed_date_id::text, confirmed_place_id::text
         FROM rooms WHERE id = $1`,
      [roomId],
    );
    if (roomRes.rowCount === 0) throw new NotFoundException('room not found');
    const blocked = declineBlockReason(roomRes.rows[0], declined);
    if (blocked) throw new HttpException(blocked, HttpStatus.LOCKED);
    const me = await this.pool.query<{ id: string; nickname: string }>(
      `SELECT id::text, nickname FROM participants WHERE room_id = $1 AND client_token = $2`,
      [roomId, clientToken],
    );
    if (me.rowCount === 0) throw new ForbiddenException('not a participant');
    const participantId = Number(me.rows[0].id);
    const nickname = me.rows[0].nickname;

    await withTransaction(this.pool, async (c) => {
      // race 가드 — updateAvailabilities 와 동일. 확정 UPDATE 와 직렬화.
      await assertDeclineWritable(c, roomId, declined);
      // declined_at: 불참 처리 순간을 기록(활동 피드용). 참여로 되돌리면 NULL.
      await c.query(
        `UPDATE participants
            SET declined = $2,
                declined_at = CASE WHEN $2 THEN now() ELSE NULL END
          WHERE id = $1`,
        [participantId, declined],
      );
      if (declined) {
        // 불참이면 가능 날짜는 의미 없으니 비운다.
        await c.query(`DELETE FROM availabilities WHERE participant_id = $1`, [
          participantId,
        ]);
      }
    });

    this.realtime.emitResultsUpdated(roomId);
    this.realtime.emitAdminEvent(declined ? 'declined' : 'undeclined', {
      roomId,
      nickname,
    });
    return { declined };
  }

  async removeByCreator(
    roomId: string,
    creatorToken: string | undefined,
    participantId: number,
  ): Promise<{ deleted: boolean }> {
    if (!creatorToken) {
      throw new ForbiddenException('creator token required');
    }
    const roomRes = await this.pool.query<{
      creator_token: string | null;
      confirmed_date_id: string | null;
    }>(
      `SELECT creator_token, confirmed_date_id::text FROM rooms WHERE id = $1`,
      [roomId],
    );
    if (roomRes.rowCount === 0) throw new NotFoundException('room not found');
    if (!secureEquals(roomRes.rows[0].creator_token, creatorToken)) {
      throw new ForbiddenException('not the creator');
    }
    // 확정된 방은 강퇴 금지 — 강퇴하면 그 사람 표가 cascade 삭제돼 확정 후 표수가
    // 바뀐다. 방장이 확정을 해제하면 다시 강퇴할 수 있다.
    if (roomRes.rows[0].confirmed_date_id != null) {
      throw new HttpException('room is confirmed', HttpStatus.LOCKED);
    }
    // 삭제는 rooms 행 잠금 안에서 — 장소 추가·투표 트랜잭션(같은 행을 먼저 잠근다)과
    // 직렬화해, 그쪽이 참여자를 확인한 직후 강퇴가 끼어들어 표 INSERT 가 FK 오류(500)로
    // 터지는 경쟁을 막는다. 확정 여부도 잠금 안에서 다시 본다.
    const deleted = await withTransaction(this.pool, async (c) => {
      const r = await c.query<{ confirmed_date_id: string | null }>(
        `SELECT confirmed_date_id::text FROM rooms WHERE id = $1 FOR UPDATE`,
        [roomId],
      );
      if (r.rowCount === 0) throw new NotFoundException('room not found');
      if (r.rows[0].confirmed_date_id != null) {
        throw new HttpException('room is confirmed', HttpStatus.LOCKED);
      }
      const del = await c.query(
        `DELETE FROM participants WHERE id = $1 AND room_id = $2`,
        [participantId, roomId],
      );
      return del.rowCount ?? 0;
    });
    if (deleted === 0) throw new NotFoundException('participant not found');
    this.realtime.emitResultsUpdated(roomId);
    return { deleted: true };
  }

  async getMine(roomId: string, clientToken: string | undefined) {
    if (!clientToken) {
      return null;
    }
    const me = await this.pool.query<{
      id: string;
      nickname: string;
      declined: boolean;
    }>(
      `SELECT id::text, nickname, declined FROM participants
       WHERE room_id = $1 AND client_token = $2`,
      [roomId, clientToken],
    );
    if (me.rowCount === 0) {
      return null;
    }
    // 장소표는 불참 중에도 보존된다(집계에서만 빠짐) — 공개 결과의 voters 로는
    // 역산할 수 없으니 본인 것은 여기서 따로 준다.
    const [av, pv] = await Promise.all([
      this.pool.query<{ room_date_id: string }>(
        `SELECT room_date_id::text FROM availabilities WHERE participant_id = $1`,
        [me.rows[0].id],
      ),
      this.pool.query<{ place_id: string }>(
        `SELECT place_id::text FROM place_votes WHERE participant_id = $1`,
        [me.rows[0].id],
      ),
    ]);
    return {
      participantId: Number(me.rows[0].id),
      nickname: me.rows[0].nickname,
      dateIds: av.rows.map((r) => Number(r.room_date_id)),
      placeIds: pv.rows.map((r) => Number(r.place_id)),
      declined: me.rows[0].declined,
    };
  }
}
