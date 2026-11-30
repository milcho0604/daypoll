import { describe, expect, it } from 'vitest';
import type { RoomDetail } from '@whenever/shared';
import {
  deepEqual,
  judgeResultsSeq,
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

describe('judgeResultsSeq — 서버 순번으로 신선도 판단 (시계 비교 없음)', () => {
  const st = (applied: number, ackDates = 0, ackPlaces = 0) => ({
    applied,
    ackDates,
    ackPlaces,
  });

  it('seq 가 없으면(구버전 서버) 아무것도 막지 않는다', () => {
    expect(judgeResultsSeq(undefined, st(100, 100, 100))).toEqual({
      drop: false,
      staleDates: false,
      stalePlaces: false,
    });
  });

  it('이미 반영한 것보다 낡은 스냅샷은 통째로 버린다 (같은 seq 는 허용)', () => {
    expect(judgeResultsSeq(99, st(100)).drop).toBe(true);
    expect(judgeResultsSeq(100, st(100)).drop).toBe(false);
    expect(judgeResultsSeq(101, st(100)).drop).toBe(false);
  });

  it('내 쓰기 ack(T) 보다 먼저 계산된 결과는 그 부분만 건너뛰고, T 이상이면 정상 반영', () => {
    const T = 500;
    expect(judgeResultsSeq(T - 1, st(0, T, 0))).toMatchObject({
      drop: false,
      staleDates: true,
      stalePlaces: false,
    });
    expect(judgeResultsSeq(T, st(0, T, 0)).staleDates).toBe(false);
    expect(judgeResultsSeq(T - 1, st(0, 0, T))).toMatchObject({
      staleDates: false,
      stalePlaces: true,
    });
  });

  it('시나리오: 내 표 저장 ack(T) 뒤에 T-ε 로 계산된 push 가 늦게 와도 내 표가 안 되돌아간다', () => {
    const T = 1000;
    // 내가 3번 날짜에 표를 던진 낙관적 화면
    const mine = { id: 7, nickname: '나' };
    const prev = room({
      results: [
        { dateId: 1, date: '2026-12-01', votes: 1, voters: [mine] },
      ],
    });
    // T-ε 에 계산된 낡은 push — 내 표가 없다
    const stale = resultsOf(
      room({ results: [{ dateId: 1, date: '2026-12-01', votes: 0, voters: [] }] }),
    );
    stale.seq = T - 1;
    const sv = judgeResultsSeq(stale.seq, st(0, T, 0));
    const kept = mergeResultsIntoRoom(prev, stale, {
      keepDates: sv.staleDates,
      keepPlaces: sv.stalePlaces,
    });
    expect(kept.results[0].votes).toBe(1); // 되돌아가지 않음
    // T 이후에 계산된 push 는 정상 반영
    const fresh = resultsOf(
      room({
        results: [{ dateId: 1, date: '2026-12-01', votes: 2, voters: [mine, { id: 8, nickname: '친구' }] }],
      }),
    );
    fresh.seq = T + 3;
    const fv = judgeResultsSeq(fresh.seq, st(0, T, 0));
    const applied = mergeResultsIntoRoom(prev, fresh, {
      keepDates: fv.staleDates,
      keepPlaces: fv.stalePlaces,
    });
    expect(applied.results[0].votes).toBe(2);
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
