import { describe, expect, it } from 'vitest';
import type { RoomDetail } from '@whenever/shared';
import {
  canSkipInitialRefetch,
  dataAgeMs,
  deepEqual,
  mergeResultsIntoRoom,
  nextDeadlineTickDelay,
  sameNumberSet,
} from './results-sync';
import type { RoomResults } from './rooms';

function room(over: Partial<RoomDetail> = {}): RoomDetail {
  return {
    id: 'abcd1234',
    title: '모임',
    deadline: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    dates: [{ id: 1, date: '2026-12-01' }],
    participantCount: 1,
    results: [
      { dateId: 1, date: '2026-12-01', votes: 1, voters: [{ id: 7, nickname: '민수' }] },
    ],
    declined: [],
    region: null,
    confirmedDateId: null,
    confirmedDate: null,
    confirmedAt: null,
    places: [],
    confirmedPlaceId: null,
    confirmedPlaceAt: null,
    ...over,
  } as RoomDetail;
}

function resultsOf(r: RoomDetail): RoomResults {
  return {
    results: r.results,
    participantCount: r.participantCount,
    deadline: r.deadline,
    region: r.region ?? null,
    declined: r.declined,
    confirmedDateId: r.confirmedDateId,
    confirmedDate: r.confirmedDate,
    confirmedAt: r.confirmedAt,
    places: r.places,
    confirmedPlaceId: r.confirmedPlaceId,
    confirmedPlaceAt: r.confirmedPlaceAt,
  };
}

const open = { keepDates: false, keepPlaces: false };

describe('deepEqual / sameNumberSet', () => {
  it('구조가 같으면 true, 값·길이·키가 다르면 false', () => {
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(deepEqual({ a: [1, 2] }, { a: [1, 3] })).toBe(false);
    expect(deepEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(deepEqual({ a: undefined }, { b: undefined })).toBe(false);
    expect(deepEqual(null, {})).toBe(false);
    expect(deepEqual([], {})).toBe(false);
  });
  it('집합 비교는 순서와 무관', () => {
    expect(sameNumberSet(new Set([1, 2]), new Set([2, 1]))).toBe(true);
    expect(sameNumberSet(new Set([1, 2]), new Set([1, 3]))).toBe(false);
    expect(sameNumberSet(new Set([1]), new Set([1, 2]))).toBe(false);
  });
});

describe('mergeResultsIntoRoom', () => {
  it('바뀐 게 없으면 같은 객체를 돌려준다 (리렌더 없음)', () => {
    const prev = room();
    expect(mergeResultsIntoRoom(prev, resultsOf(prev), open)).toBe(prev);
  });

  it('표가 달라지면 새 객체에 반영한다', () => {
    const prev = room();
    const r = resultsOf(prev);
    r.results = [{ dateId: 1, date: '2026-12-01', votes: 0, voters: [] }];
    const next = mergeResultsIntoRoom(prev, r, open);
    expect(next).not.toBe(prev);
    expect(next.results[0].votes).toBe(0);
    expect(next.title).toBe('모임'); // 결과에 없는 필드는 유지
  });

  it('keepDates 면 날짜 순위·불참은 낙관적 값을 유지하되 방 상태는 반영', () => {
    const prev = room();
    const r = resultsOf(prev);
    r.results = [{ dateId: 1, date: '2026-12-01', votes: 5, voters: [] }];
    r.declined = [{ id: 9, nickname: '철수' }];
    r.participantCount = 4;
    r.deadline = '2026-12-31T00:00:00.000Z';
    const next = mergeResultsIntoRoom(prev, r, { keepDates: true, keepPlaces: false });
    expect(next.results).toBe(prev.results);
    expect(next.declined).toBe(prev.declined);
    expect(next.participantCount).toBe(4);
    expect(next.deadline).toBe('2026-12-31T00:00:00.000Z');
  });

  it('keepPlaces 면 장소 목록·확정을 유지하되 날짜는 반영', () => {
    const prev = room({ places: [], confirmedPlaceId: null });
    const r = resultsOf(prev);
    r.places = [
      { placeId: 1, name: '식당', url: null, memo: null, createdBy: null, votes: 0, voters: [], createdAt: 'x' },
    ];
    r.confirmedPlaceId = 1;
    r.results = [{ dateId: 1, date: '2026-12-01', votes: 0, voters: [] }];
    const next = mergeResultsIntoRoom(prev, r, { keepDates: false, keepPlaces: true });
    expect(next.places).toBe(prev.places);
    expect(next.confirmedPlaceId).toBeNull();
    expect(next.results[0].votes).toBe(0);
  });

  it('구버전 API(places 없음)면 기존 places 를 그대로 둔다', () => {
    const prev = room({ places: undefined as unknown as RoomDetail['places'] });
    const r = resultsOf(prev);
    delete r.places;
    const next = mergeResultsIntoRoom(prev, r, open);
    expect(next.places).toBeUndefined();
  });
});

describe('canSkipInitialRefetch', () => {
  it('나이를 모르면 건너뛰지 않는다', () => {
    expect(canSkipInitialRefetch(null, 100)).toBe(false);
    expect(canSkipInitialRefetch(undefined, 100)).toBe(false);
    expect(canSkipInitialRefetch(Number.NaN, 100)).toBe(false);
    expect(canSkipInitialRefetch(-1, 100)).toBe(false);
  });
  it('데이터 나이 + 브라우저 경과가 5초 미만이면 건너뛴다', () => {
    expect(canSkipInitialRefetch(500, 1500)).toBe(true);
    expect(canSkipInitialRefetch(2000, 2999)).toBe(true);
    expect(canSkipInitialRefetch(2000, 3000)).toBe(false);
  });
  it('캐시에서 30초 묵은 데이터는 건너뛰지 않는다', () => {
    expect(canSkipInitialRefetch(29_000, 500)).toBe(false);
  });
  it('앱 안 이동(경과가 큼)이면 건너뛰지 않는다', () => {
    expect(canSkipInitialRefetch(100, 120_000)).toBe(false);
  });
});

describe('dataAgeMs', () => {
  it('generatedAt 이 없거나 이상하면 null, 미래면 0', () => {
    const now = Date.parse('2026-11-01T00:00:10.000Z');
    expect(dataAgeMs(undefined, now)).toBeNull();
    expect(dataAgeMs('not a date', now)).toBeNull();
    expect(dataAgeMs('2026-11-01T00:00:04.000Z', now)).toBe(6000);
    expect(dataAgeMs('2026-11-01T00:00:20.000Z', now)).toBe(0);
  });
});

describe('nextDeadlineTickDelay', () => {
  const min = 60_000;
  it('마감이 지났으면 null', () => {
    expect(nextDeadlineTickDelay(1000, 1000)).toBeNull();
    expect(nextDeadlineTickDelay(1000, 2000)).toBeNull();
  });
  it('마지막 1시간은 분 경계에 맞춰 깨운다 (2분5초 남음 → 5초 뒤 "1분")', () => {
    const d = nextDeadlineTickDelay(2 * min + 5000, 0);
    expect(d).toBe(5001);
    // 그 시점의 라벨은 한 단계 내려가 있다
    expect(Math.floor((2 * min + 5000 - d!) / min)).toBe(1);
  });
  it('마감 순간(잠금 전환)보다 늦게 깨지 않는다', () => {
    expect(nextDeadlineTickDelay(30_000, 0)).toBe(30_000);
    expect(nextDeadlineTickDelay(1, 0)).toBe(1);
  });
  it('1시간~1일은 시 경계, 1일 이상은 일 경계', () => {
    expect(nextDeadlineTickDelay(5 * 3_600_000 + 10 * min, 0)).toBe(10 * min + 1);
    expect(nextDeadlineTickDelay(3 * 86_400_000 + 3_600_000, 0)).toBe(3_600_001);
  });
  it('setTimeout 상한(2^31)을 넘지 않는다', () => {
    expect(nextDeadlineTickDelay(400 * 86_400_000, 0)!).toBeLessThanOrEqual(86_400_001);
  });
  it('경계를 따라가면 표시가 항상 실제 남은 시간과 같다', () => {
    const deadline = 2 * 3_600_000 + 30 * min + 17_000; // 2시간 30분 17초
    let now = 0;
    const shown = (t: number) => {
      const ms = deadline - t;
      return ms >= 3_600_000 ? `h${Math.floor(ms / 3_600_000)}` : `m${Math.floor(ms / min)}`;
    };
    let guard = 0;
    while (guard++ < 500) {
      const d = nextDeadlineTickDelay(deadline, now);
      if (d == null) break;
      const before = shown(now);
      now += d;
      if (now < deadline) expect(shown(now)).not.toBe(before); // 깨울 때마다 라벨이 실제로 바뀐다
    }
    expect(now).toBe(deadline);
  });
});
