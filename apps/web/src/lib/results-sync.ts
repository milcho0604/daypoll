// 방 화면의 결과 동기화에 쓰는 순수 함수들 — 소켓 push·폴링·조회가 같은 길로 반영한다.
import type { RoomDetail } from '@whenever/shared';
import type { RoomResults } from './rooms';

// JSON 으로 오가는 값(객체·배열·원시값)끼리 구조 비교.
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  if (ak.length !== Object.keys(bo).length) return false;
  return ak.every((k) => k in bo && deepEqual(ao[k], bo[k]));
}

export function sameNumberSet(a: ReadonlySet<number>, b: ReadonlySet<number>) {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

// 조회/push 결과를 방 상태에 합친다. 바뀐 게 없으면 **같은 객체(prev)** 를 돌려줘
// setState 가 리렌더 없이 끝나게 한다.
// - keepDates: 날짜 저장 확정 전 — 날짜 순위·불참은 낙관적 표시를 유지
// - keepPlaces: 장소 변경 진행 중 — 장소 부분(목록·확정)은 낙관적 표시를 유지
// 잠금·확정 같은 방 상태는 항상 반영한다.
export function mergeResultsIntoRoom(
  prev: RoomDetail,
  r: RoomResults,
  guards: { keepDates: boolean; keepPlaces: boolean; keepRoomState?: boolean },
): RoomDetail {
  const next: RoomDetail = {
    ...prev,
    participantCount: r.participantCount,
    // 마감·지역·확정은 내가(또는 방 이벤트로) 방금 바꾼 값을 낡은 결과가 되돌리지 못하게
    ...(guards.keepRoomState
      ? {}
      : {
          deadline: r.deadline,
          region: r.region,
          confirmedDateId: r.confirmedDateId,
          confirmedDate: r.confirmedDate,
          confirmedAt: r.confirmedAt,
        }),
    ...(guards.keepDates
      ? {}
      : {
          results: r.results,
          // declined 도 반영 — 빠뜨리면 남이 불참해도 "불참 N명" 배지가
          // 새로고침 전까지 안 뜬다.
          declined: r.declined,
        }),
    // 구버전 API 는 places 를 안 준다 — undefined 로 둬서 "기능 미지원" 을 유지.
    ...(guards.keepPlaces
      ? {}
      : {
          places: r.places ?? prev.places,
          confirmedPlaceId: r.confirmedPlaceId ?? null,
          confirmedPlaceAt: r.confirmedPlaceAt ?? null,
        }),
  };
  return deepEqual(prev, next) ? prev : next;
}

// 서버 순번(seq)으로 결과의 신선도를 판단한다 — 클라이언트·서버 시계는 비교하지 않는다.
// - 내 쓰기 응답(또는 방 상태 이벤트)이 준 seq(ack) 보다 작은 seq 의 결과는 그 쓰기를
//   담고 있지 않다. 그 결과로 방금 바꾼 부분을 덮으면 되돌아 보이므로 그 부분은 건너뛴다
//   (그 쓰기의 push 가 곧 더 큰 seq 로 따라온다).
// - 이미 반영한 결과보다 작은 seq 는 더 낡은 스냅샷이라 통째로 버린다.
// - bootId(서버 프로세스)가 바뀌면 seq 는 서로 비교할 수 없다 — 상태를 비우고 받아들인다.
// seq 가 없으면(구버전 서버) 판단하지 않는다.
export interface SeqState {
  boot: string | null;
  applied: number;
  ackDates: number;
  ackPlaces: number;
  ackRoom: number;
}

export function newSeqState(): SeqState {
  return { boot: null, applied: 0, ackDates: 0, ackPlaces: 0, ackRoom: 0 };
}

export function resetSeqState(state: SeqState, boot: string | null = null) {
  state.boot = boot;
  state.applied = 0;
  state.ackDates = 0;
  state.ackPlaces = 0;
  state.ackRoom = 0;
}

function adoptBoot(state: SeqState, bootId: string | undefined) {
  if (bootId && state.boot !== bootId) resetSeqState(state, bootId);
}

export type AckKind = 'dates' | 'places' | 'room';

// 내 쓰기 응답(또는 방 상태 이벤트)의 seq 를 기록한다.
export function recordAck(
  state: SeqState,
  kind: AckKind,
  stamp: { seq?: number; bootId?: string },
) {
  if (stamp.seq == null) return;
  adoptBoot(state, stamp.bootId);
  const key =
    kind === 'dates' ? 'ackDates' : kind === 'places' ? 'ackPlaces' : 'ackRoom';
  state[key] = Math.max(state[key], stamp.seq);
}

export function judgeResultsSeq(
  seq: number | undefined,
  bootId: string | undefined,
  state: SeqState,
): { drop: boolean; staleDates: boolean; stalePlaces: boolean; staleRoom: boolean } {
  if (seq == null) {
    return { drop: false, staleDates: false, stalePlaces: false, staleRoom: false };
  }
  adoptBoot(state, bootId);
  return {
    drop: seq < state.applied,
    staleDates: seq < state.ackDates,
    stalePlaces: seq < state.ackPlaces,
    staleRoom: seq < state.ackRoom,
  };
}

// 소켓 스냅샷이 오지 않을 때(소켓 실패·지연) 첫 결과를 직접 조회하기까지 기다리는 시간.
export const SNAPSHOT_FALLBACK_MS = 3000;

// 마감 라벨(D-n / n시간 / n분)이 바뀌는 다음 순간까지 남은 ms.
// 라벨은 일·시·분 단위로만 바뀌므로 매초 갱신할 필요 없이 그 경계에 맞춰 깨운다.
// 마감이 이미 지났으면 null (더 깨울 필요 없음). 경계보다 1ms 늦게 깨워 내림 계산이
// 확실히 한 단계 내려간 값을 보게 한다.
export function nextDeadlineTickDelay(
  deadlineMs: number,
  nowMs: number,
): number | null {
  const ms = deadlineMs - nowMs;
  if (!(ms > 0)) return null;
  const unit = ms < 3_600_000 ? 60_000 : ms < 86_400_000 ? 3_600_000 : 86_400_000;
  // 남은 시간을 unit 으로 내림한 값이 한 단계 줄어드는 순간 = 남은 ms 가 unit 배수 아래로.
  const toBoundary = (ms % unit) + 1;
  // 마감 자체(잠금 전환)보다 늦게 깨지 않는다.
  return Math.min(toBoundary, ms);
}

// 공개 결과(voters·declined)에서 내 선택을 역산한다 — 같은 사람이 연 다른 탭·기기의
// 투표·불참을 /me 요청 없이 이 탭에 반영하는 데 쓴다. 불참하면 서버가 날짜표를 비우므로
// 날짜·불참은 공개 결과만으로 정확히 복원된다(장소 👍 는 불참 중에도 보존돼 /me 가 필요).
export function mySelectionFromResults(
  r: Pick<RoomResults, 'results' | 'declined'>,
  myParticipantId: number,
): { dateIds: Set<number>; declined: boolean } {
  const dateIds = new Set<number>();
  for (const d of r.results) {
    if ((d.voters ?? []).some((v) => v.id === myParticipantId)) {
      dateIds.add(d.dateId);
    }
  }
  return {
    dateIds,
    declined: (r.declined ?? []).some((v) => v.id === myParticipantId),
  };
}
