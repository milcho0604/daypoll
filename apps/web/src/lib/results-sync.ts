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
  guards: { keepDates: boolean; keepPlaces: boolean },
): RoomDetail {
  const next: RoomDetail = {
    ...prev,
    participantCount: r.participantCount,
    deadline: r.deadline,
    region: r.region,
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
    confirmedDateId: r.confirmedDateId,
    confirmedDate: r.confirmedDate,
    confirmedAt: r.confirmedAt,
  };
  return deepEqual(prev, next) ? prev : next;
}

// 첫 화면(SSR)이 충분히 신선하면 마운트 직후의 결과 재조회를 건너뛴다.
// dataAgeMs: 페이지를 만들 때 데이터의 나이(서버 시계끼리 뺀 값) — 모르면 null.
// sinceNavMs: 그 뒤 브라우저에서 흐른 시간의 상한(performance.now()). 하드 로드는
// 탐색 시작부터의 시간이라 실제보다 크게 잡히고(보수적), 앱 안 이동(소프트 내비)은
// 앱을 연 뒤 시간이라 커서 자연히 재조회한다.
export const FRESH_SSR_MAX_AGE_MS = 5000;
export function canSkipInitialRefetch(
  dataAgeMs: number | null | undefined,
  sinceNavMs: number,
  maxAgeMs = FRESH_SSR_MAX_AGE_MS,
): boolean {
  if (dataAgeMs == null || !Number.isFinite(dataAgeMs) || dataAgeMs < 0) {
    return false;
  }
  if (!Number.isFinite(sinceNavMs) || sinceNavMs < 0) return false;
  return dataAgeMs + sinceNavMs < maxAgeMs;
}

// 서버가 RoomDetail.generatedAt 으로 알려준 시각 → 데이터 나이(ms). 값이 없거나
// 이상하면 null (= 모르니 재조회).
export function dataAgeMs(
  generatedAt: string | undefined,
  nowMs: number = Date.now(),
) {
  if (!generatedAt) return null;
  const t = Date.parse(generatedAt);
  if (Number.isNaN(t)) return null;
  return Math.max(0, nowMs - t);
}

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
