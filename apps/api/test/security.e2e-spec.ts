import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import * as pinModule from '../src/common/pin';
import { ParticipantsService } from '../src/participants/participants.service';
import { closeTestPool, getTestPool, resetDb } from './setup';

// 보안 보강 e2e — PIN 복원 동시성·30일 롤링 상한, 방 인원 상한, 보이지 않는 글자, 거대한 id.
describe('security hardening e2e', () => {
  let app: INestApplication;
  let baseUrl: string;
  let svc: ParticipantsService;
  let verifySpy: jest.SpyInstance;
  const S = ParticipantsService as unknown as Record<string, number>;
  const MAX_IN_FLIGHT = S.PIN_ROOM_MAX_IN_FLIGHT;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    app.enableShutdownHooks();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
    svc = app.get(ParticipantsService);
  });

  beforeEach(async () => {
    await resetDb();
    // 메모리 카운터는 테스트마다 비운다 (재시작 효과)
    const priv = svc as unknown as {
      pinFailures: Map<string, unknown>;
      pinWindows: Map<string, unknown>;
    };
    priv.pinFailures.clear();
    priv.pinWindows.clear();
    S.PIN_ROOM_MAX_IN_FLIGHT = MAX_IN_FLIGHT;
    verifySpy = jest.spyOn(pinModule, 'verifyPin');
  });

  afterEach(() => {
    verifySpy.mockRestore();
    S.PIN_ROOM_MAX_IN_FLIGHT = MAX_IN_FLIGHT;
  });

  afterAll(async () => {
    await app.close();
    await closeTestPool();
  });

  const server = () => baseUrl;
  const pool = () => getTestPool();

  async function newRoom(title = 'sec') {
    const r = await request(server())
      .post('/rooms')
      .send({ title, dates: ['2026-05-15', '2026-05-16'] });
    return r.body.roomId as string;
  }
  async function join(id: string, nickname: string, pin?: string) {
    return request(server())
      .post(`/rooms/${id}/participants`)
      .send({ nickname, ...(pin ? { pin } : {}) });
  }
  const recover = (
    id: string,
    body: { pin: string; nickname?: string },
    ip?: string,
  ) => {
    const r = request(server()).post(`/rooms/${id}/participants/recover`);
    if (ip) r.set('cf-connecting-ip', ip);
    return r.send(body);
  };
  const pinFailCount = async (id: string, nickname: string) =>
    (
      await pool().query<{ n: number }>(
        'SELECT pin_fail_count AS n FROM participants WHERE room_id=$1 AND nickname=$2',
        [id, nickname],
      )
    ).rows[0].n;
  const roomTestCount = async (id: string) =>
    (
      await pool().query<{ n: number }>(
        'SELECT pin_test_count AS n FROM rooms WHERE id=$1',
        [id],
      )
    ).rows[0].n;
  const clearMemory = () => {
    const priv = svc as unknown as {
      pinFailures: Map<string, unknown>;
      pinWindows: Map<string, unknown>;
    };
    priv.pinFailures.clear();
    priv.pinWindows.clear();
  };

  // ---------- 1a. 동시 대입 ----------
  describe('PIN recover — 동시 요청', () => {
    it('한 IP 에서 15개를 동시에 틀려도 검증은 최대 5번 — 나머지 429, 잠금 유지', async () => {
      // 동시 처리 상한(3)이 먼저 걸러 내지 않게 풀고, "예약" 만 따로 검증한다.
      S.PIN_ROOM_MAX_IN_FLIGHT = 100;
      const id = await newRoom();
      await join(id, 'memo', '1234');
      verifySpy.mockClear();

      const results = await Promise.all(
        Array.from({ length: 15 }, (_, i) =>
          recover(id, { pin: String(2000 + i) }, '203.0.113.9'),
        ),
      );
      const codes = results.map((r) => r.status);
      expect(codes.filter((c) => c === 403)).toHaveLength(5);
      expect(codes.filter((c) => c === 429)).toHaveLength(10);
      expect(verifySpy).toHaveBeenCalledTimes(5);

      // 잠금 유지 — 맞는 PIN 도 같은 IP 에서는 429, 검증 자체를 안 한다
      const locked = await recover(id, { pin: '1234' }, '203.0.113.9');
      expect(locked.status).toBe(429);
      expect(verifySpy).toHaveBeenCalledTimes(5);
      // 다른 IP 의 본인은 복원된다
      const owner = await recover(id, { pin: '1234' }, '198.51.100.7');
      expect(owner.status).toBe(201);
    });

    it('닉네임 경로도 동시 15개 중 검증은 5번', async () => {
      S.PIN_ROOM_MAX_IN_FLIGHT = 100;
      const id = await newRoom();
      await join(id, 'memo', '1234');
      verifySpy.mockClear();
      const results = await Promise.all(
        Array.from({ length: 15 }, (_, i) =>
          recover(
            id,
            { nickname: 'memo', pin: String(2000 + i) },
            '203.0.113.9',
          ),
        ),
      );
      expect(results.filter((r) => r.status === 403)).toHaveLength(5);
      expect(results.filter((r) => r.status === 429)).toHaveLength(10);
      expect(verifySpy).toHaveBeenCalledTimes(5);
    });

    it('방당 동시 처리는 3개 — 넘치면 즉시 429, 끝나면 슬롯이 돌아온다', async () => {
      const id = await newRoom();
      await join(id, 'memo', '1234');
      let active = 0;
      let maxActive = 0;
      verifySpy.mockImplementation(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 300));
        active--;
        return false;
      });
      // IP 를 전부 달리해 IP 잠금이 아니라 동시 처리 상한만 보게 한다
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          recover(id, { pin: String(3000 + i) }, `203.0.113.${10 + i}`),
        ),
      );
      const busy = results.filter(
        (r) =>
          r.status === 429 && /concurrent/.test(String(r.body.message ?? '')),
      );
      expect(busy.length).toBeGreaterThanOrEqual(1);
      expect(maxActive).toBeLessThanOrEqual(MAX_IN_FLIGHT);
      expect(
        results.filter((r) => r.status === 403).length,
      ).toBeGreaterThanOrEqual(1);

      verifySpy.mockRestore();
      verifySpy = jest.spyOn(pinModule, 'verifyPin');
      const after = await recover(id, { pin: '1234' }, '198.51.100.50');
      expect(after.status).toBe(201); // 슬롯 누수 없음
    });
  });

  // ---------- 1c. 30일 롤링 상한 ----------
  describe('PIN recover — 30일 롤링 상한(DB)', () => {
    const setNick = (id: string, count: number, daysAgo: number) =>
      pool().query(
        `UPDATE participants SET pin_fail_count = $2,
           pin_fail_since = now() - make_interval(days => $3)
         WHERE room_id=$1`,
        [id, count, daysAgo],
      );
    const setRoom = (id: string, count: number, daysAgo: number) =>
      pool().query(
        `UPDATE rooms SET pin_test_count = $2,
           pin_test_since = now() - make_interval(days => $3)
         WHERE id=$1`,
        [id, count, daysAgo],
      );

    it('닉네임 경로: 19 → 한 번 더 틀리면 잠기고, 메모리를 비우거나 다른 IP 여도 scrypt 없이 429', async () => {
      const id = await newRoom();
      await join(id, 'memo', '1234');
      await setNick(id, 19, 1);
      const wrong = await recover(id, { nickname: 'memo', pin: '9999' });
      expect(wrong.status).toBe(403);
      expect(await pinFailCount(id, 'memo')).toBe(20);

      clearMemory(); // 재시작 흉내
      verifySpy.mockClear();
      const locked = await recover(
        id,
        { nickname: 'memo', pin: '9999' },
        '198.51.100.99',
      );
      expect(locked.status).toBe(429);
      expect(locked.body.message).toBe('pin recovery locked');
      // 맞는 PIN 도 막힌다 — 그리고 scrypt 는 돌지 않는다
      const right = await recover(
        id,
        { nickname: 'memo', pin: '1234' },
        '198.51.100.100',
      );
      expect(right.status).toBe(429);
      expect(verifySpy).not.toHaveBeenCalled();
      expect(await pinFailCount(id, 'memo')).toBe(20);
    });

    it('창(30일)이 지나면 잠금이 풀리고 카운트가 새로 시작된다', async () => {
      const id = await newRoom();
      await join(id, 'memo', '1234');
      await setNick(id, 20, 31);
      const right = await recover(id, { nickname: 'memo', pin: '1234' });
      expect(right.status).toBe(201);
      // 새 창: 1 로 리셋 → 성공 환불 → 0
      expect(await pinFailCount(id, 'memo')).toBe(0);
      await setNick(id, 20, 31);
      const wrong = await recover(
        id,
        { nickname: 'memo', pin: '9999' },
        '198.51.100.8',
      );
      expect(wrong.status).toBe(403);
      expect(await pinFailCount(id, 'memo')).toBe(1);
      const since = await pool().query<{ fresh: boolean }>(
        `SELECT pin_fail_since > now() - interval '1 minute' AS fresh
           FROM participants WHERE room_id=$1`,
        [id],
      );
      expect(since.rows[0].fresh).toBe(true);
    });

    it('존재하지 않는 닉네임은 평범한 403 (잠김 신호를 주지 않는다)', async () => {
      const id = await newRoom();
      await join(id, 'memo', '1234');
      const r = await recover(id, { nickname: 'nobody', pin: '1234' });
      expect(r.status).toBe(403);
    });

    it('성공하면 이번 예약 1회만 환불 — 공격자가 쌓은 실패 기록은 남는다', async () => {
      const id = await newRoom();
      await join(id, 'memo', '1234');
      await setNick(id, 10, 1);
      await setRoom(id, 5, 1);
      const ok = await recover(id, { nickname: 'memo', pin: '1234' });
      expect(ok.status).toBe(201);
      expect(await pinFailCount(id, 'memo')).toBe(10); // +1 예약, -1 환불
      expect(await roomTestCount(id)).toBe(5); // 방 예산도 +1, -1
    });

    it('방 예산 150 은 두 경로 합산 — 바닥나면 PIN-only·닉네임 모두 scrypt 없이 429, 창이 지나면 다시 열림', async () => {
      const id = await newRoom();
      await join(id, 'memo', '1234');
      await setRoom(id, 10, 1);
      const ok = await recover(id, { pin: '1234' });
      expect(ok.status).toBe(201);
      expect(await roomTestCount(id)).toBe(10); // +1 예약, -1 환불

      await setRoom(id, 149, 1);
      const wrong = await recover(id, { pin: '9999' });
      expect(wrong.status).toBe(403);
      expect(await roomTestCount(id)).toBe(150);

      clearMemory();
      verifySpy.mockClear();
      const lockedPinOnly = await recover(id, { pin: '1234' }, '198.51.100.77');
      expect(lockedPinOnly.status).toBe(429);
      expect(lockedPinOnly.body.message).toBe('pin recovery locked');
      const lockedNick = await recover(
        id,
        { nickname: 'memo', pin: '1234' },
        '198.51.100.78',
      );
      expect(lockedNick.status).toBe(429);
      expect(lockedNick.body.message).toBe('pin recovery locked');
      expect(verifySpy).not.toHaveBeenCalled();
      expect(await roomTestCount(id)).toBe(150);
      expect(await pinFailCount(id, 'memo')).toBe(0); // 참여자 예산은 건드리지 않음

      // 창이 지나면 두 경로 모두 다시 열린다
      await setRoom(id, 150, 31);
      clearMemory();
      const reopened = await recover(id, { pin: '1234' }, '198.51.100.79');
      expect(reopened.status).toBe(201);
      expect(await roomTestCount(id)).toBe(0); // 1 로 리셋 후 환불
    });

    it('닉네임 경로도 방 예산을 1 쓰고, 틀린 시도는 남고 성공은 환불된다', async () => {
      const id = await newRoom();
      await join(id, 'memo', '1234');
      await setRoom(id, 100, 1);
      const wrong = await recover(id, { nickname: 'memo', pin: '9999' });
      expect(wrong.status).toBe(403);
      expect(await roomTestCount(id)).toBe(101);
      const ok = await recover(
        id,
        { nickname: 'memo', pin: '1234' },
        '198.51.100.40',
      );
      expect(ok.status).toBe(201);
      expect(await roomTestCount(id)).toBe(101); // +1 예약, -1 환불
    });

    it('참여자 예산(20)이 바닥나 막히면 방금 잡은 방 예산은 돌려준다', async () => {
      const id = await newRoom();
      await join(id, 'memo', '1234');
      await setNick(id, 20, 1);
      await setRoom(id, 7, 1);
      const r = await recover(id, { nickname: 'memo', pin: '1234' });
      expect(r.status).toBe(429);
      expect(r.body.message).toBe('pin recovery locked');
      expect(await roomTestCount(id)).toBe(7);
      // 없는 닉네임도 방 예산을 돌려준다
      const none = await recover(
        id,
        { nickname: 'nobody', pin: '1234' },
        '198.51.100.41',
      );
      expect(none.status).toBe(403);
      expect(await roomTestCount(id)).toBe(7);
    });

    it('동시 요청이 방 예산·참여자 예산을 넘겨 통과하지 못한다', async () => {
      S.PIN_ROOM_MAX_IN_FLIGHT = 100;
      const id = await newRoom();
      await join(id, 'memo', '1234');
      await setNick(id, 17, 1); // 참여자 예산 3 남음
      verifySpy.mockClear();
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          recover(
            id,
            { nickname: 'memo', pin: String(4000 + i) },
            `203.0.113.${100 + i}`,
          ),
        ),
      );
      expect(results.filter((r) => r.status === 403)).toHaveLength(3);
      expect(results.filter((r) => r.status === 429)).toHaveLength(9);
      expect(verifySpy).toHaveBeenCalledTimes(3);
      expect(await pinFailCount(id, 'memo')).toBe(20);
      expect(await roomTestCount(id)).toBe(3); // 막힌 9건은 방 예산을 돌려줌

      // 방 예산 쪽: 남은 2 만 허용
      await setRoom(id, 148, 1);
      await setNick(id, 0, 1);
      clearMemory();
      verifySpy.mockClear();
      const r2 = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          recover(
            id,
            { nickname: 'memo', pin: String(5000 + i) },
            `203.0.114.${100 + i}`,
          ),
        ),
      );
      expect(r2.filter((r) => r.status === 403)).toHaveLength(2);
      expect(verifySpy).toHaveBeenCalledTimes(2);
      expect(await roomTestCount(id)).toBe(150);
    });

    it('PIN 만 넣는 경로는 후보 수만큼(PIN 검증 횟수) 방 카운터를 올리고, 성공하면 같은 만큼 환불', async () => {
      const id = await newRoom();
      await join(id, 'a', '1234');
      await join(id, 'b', '5678');
      await join(id, 'c', '9012');
      await setRoom(id, 10, 1);
      const wrong = await recover(id, { pin: '0000' });
      expect(wrong.status).toBe(403);
      expect(await roomTestCount(id)).toBe(13); // 후보 3명 → +3
      const ok = await recover(id, { pin: '5678' }, '198.51.100.31');
      expect(ok.status).toBe(201);
      expect(ok.body.nickname).toBe('b');
      expect(await roomTestCount(id)).toBe(13); // +3 예약, -3 환불

      await setRoom(id, 148, 1);
      const w2 = await recover(id, { pin: '0001' }, '198.51.100.32');
      expect(w2.status).toBe(403); // 148 < 150 이라 통과, 151 로 넘어감
      expect(await roomTestCount(id)).toBe(151);
      const locked = await recover(id, { pin: '5678' }, '198.51.100.33');
      expect(locked.status).toBe(429);
    });

    it('정답인데 DB 환불이 실패해도 500 이 아니라 복원된다 (메모리는 이중 청구 없음)', async () => {
      const id = await newRoom();
      await join(id, 'memo', '1234');
      await setNick(id, 5, 1);
      const real = (
        svc as unknown as {
          pool: { query: (...a: unknown[]) => Promise<unknown> };
        }
      ).pool;
      const orig = real.query.bind(real);
      const spy = jest
        .spyOn(real, 'query')
        .mockImplementation((...args: unknown[]) => {
          if (typeof args[0] === 'string' && args[0].includes('GREATEST')) {
            return Promise.reject(new Error('db down'));
          }
          return orig(...args);
        });
      try {
        const ok = await recover(
          id,
          { nickname: 'memo', pin: '1234' },
          '203.0.113.60',
        );
        expect(ok.status).toBe(201);
      } finally {
        spy.mockRestore();
      }
      expect(await pinFailCount(id, 'memo')).toBe(6); // 환불 실패 → 예약분이 남음(이중 청구는 아님)
      // 메모리 쪽은 환불돼 이 IP 의 실패 기록이 0 — 5번 틀려야 잠긴다
      for (let i = 0; i < 4; i++) {
        const r = await recover(
          id,
          { nickname: 'memo', pin: '900' + i },
          '203.0.113.60',
        );
        expect(r.status).toBe(403);
      }
    });

    it('4번 틀린 멤버가 자기 PIN 으로 성공해도 IP 잠금 카운트는 안 지워진다', async () => {
      const id = await newRoom();
      await join(id, 'memo', '1234');
      const ip = '203.0.113.40';
      for (let i = 0; i < 4; i++) {
        const r = await recover(id, { nickname: 'memo', pin: '900' + i }, ip);
        expect(r.status).toBe(403);
      }
      const ok = await recover(id, { nickname: 'memo', pin: '1234' }, ip);
      expect(ok.status).toBe(201);
      // 성공이 4회 기록을 지웠다면 여기서 4번을 더 틀릴 수 있다. 실제로는 1번째 오답이 5번째 → 잠금.
      const fifth = await recover(id, { nickname: 'memo', pin: '9009' }, ip);
      expect(fifth.status).toBe(403);
      const locked = await recover(id, { nickname: 'memo', pin: '1234' }, ip);
      expect(locked.status).toBe(429);
    });
  });

  // ---------- 1d. 후보 과다 ----------
  describe('PIN recover — PIN 만 넣는 경로의 후보 상한', () => {
    async function seedPinned(id: string, n: number) {
      const hash = await pinModule.hashPin('1234');
      await pool().query(
        `INSERT INTO participants (room_id, nickname, client_token, pin_hash)
         SELECT $1, 'p' || g, 'tok' || g, $2 FROM generate_series(1, $3) g`,
        [id, hash, n],
      );
    }

    it('21명이면 검증 없이 409(닉네임 요구) — 예약은 환불되어 몇 번을 눌러도 잠기지 않는다', async () => {
      const id = await newRoom();
      await seedPinned(id, 21);
      verifySpy.mockClear();
      for (let i = 0; i < 8; i++) {
        const r = await recover(id, { pin: '1234' }, '203.0.113.5');
        expect(r.status).toBe(409);
        expect(r.body.message).toBe('multiple matches — provide nickname');
      }
      expect(verifySpy).not.toHaveBeenCalled();
      expect(await roomTestCount(id)).toBe(0);
      // 닉네임을 넣으면 복원된다
      const r = await recover(
        id,
        { pin: '1234', nickname: 'p7' },
        '203.0.113.5',
      );
      expect(r.status).toBe(201);
      expect(r.body.nickname).toBe('p7');
    });

    it('20명까지는 검증한다(전부 같은 PIN 이면 409, 시도로 센다)', async () => {
      const id = await newRoom();
      await seedPinned(id, 20);
      verifySpy.mockClear();
      const r = await recover(id, { pin: '1234' });
      expect(r.status).toBe(409);
      expect(verifySpy).toHaveBeenCalledTimes(20);
    });
  });

  // ---------- 2. 인원 상한 ----------
  describe('방 인원 상한', () => {
    async function seedParticipants(id: string, n: number) {
      await pool().query(
        `INSERT INTO participants (room_id, nickname, client_token)
         SELECT $1, 'u' || g, 'seed' || g FROM generate_series(1, $2) g`,
        [id, n],
      );
    }
    const count = async (id: string) =>
      (
        await pool().query<{ n: number }>(
          'SELECT count(*)::int AS n FROM participants WHERE room_id=$1',
          [id],
        )
      ).rows[0].n;

    it('100명이 차 있으면 101번째 입장은 409 room is full', async () => {
      const id = await newRoom();
      await seedParticipants(id, 100);
      const r = await join(id, '새친구');
      expect(r.status).toBe(409);
      expect(r.body.message).toBe('room is full');
      expect(await count(id)).toBe(100);
    });

    it('99명이면 100번째는 들어간다', async () => {
      const id = await newRoom();
      await seedParticipants(id, 99);
      const r = await join(id, '마지막');
      expect(r.status).toBe(201);
      expect(await count(id)).toBe(100);
    });

    it('동시에 입장해도 100명을 넘지 않는다', async () => {
      const id = await newRoom();
      await seedParticipants(id, 97);
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) => join(id, `동시${i}`)),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(3);
      expect(results.filter((r) => r.status === 409)).toHaveLength(5);
      expect(await count(id)).toBe(100);
    });
  });

  // ---------- 3. 보이지 않는 글자 ----------
  describe('보이지 않는 글자', () => {
    it.each([
      ['ZWSP', 'a\u200Bb'],
      ['ZWNJ', 'a\u200Cb'],
      ['WORD JOINER', 'ab\u2060'],
      ['BOM', 'a\uFEFFb'],
      ['소프트 하이픈', 'a\u00ADb'],
      ['한글 채움 U+3164', '\u3164'],
      ['한글 초성 채움 U+115F', 'ab\u115F'],
      ['한글 중성 채움 U+1160', 'ab\u1160'],
      ['반각 한글 채움 U+FFA0', '\uFFA0'],
      ['홀로 박힌 ZWJ', '지\u200D수'],
      ['점자 빈칸 U+2800', '\u2800'],
      ['줄 구분 U+2028', 'a\u2028b'],
      ['문단 구분 U+2029', 'a\u2029b'],
      ['결합 문자 접합기 U+034F', 'a\u034Fb'],
      ['몽골어 구분자 U+180E', 'a\u180Eb'],
      ['홀로 붙은 변형 선택자', '지수\uFE0F'],
      ['변형 선택자 보충 U+E0100', 'a\u{E0100}b'],
      ['아랍 문자 표시 U+061C', 'a\u061Cb'],
      ['개체 대체 U+FFFC', 'a\uFFFCb'],
      ['결합 문자로 시작', '\u0301a'],
      ['숨은 태그 문자', '지수\u{E0061}\u{E0062}'],
    ])('닉네임에 %s 가 있으면 400', async (_n, nickname) => {
      const id = await newRoom();
      const r = await join(id, nickname);
      expect(r.status).toBe(400);
    });

    it('한글·이모지(ZWJ 결합 포함)는 그대로 입장', async () => {
      const id = await newRoom();
      expect((await join(id, '지수')).status).toBe(201);
      expect((await join(id, '👨\u200D👩\u200D👧')).status).toBe(201);
      expect((await join(id, '😀 민수')).status).toBe(201);
      expect((await join(id, '\u2764\uFE0F')).status).toBe(201);
      expect((await join(id, 'e\u0301')).status).toBe(201);
      // 잉글랜드 깃발(🏴 + gbeng 태그 + 취소 태그)
      expect(
        (
          await join(
            id,
            '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}',
          )
        ).status,
      ).toBe(201);
    });

    it('방 제목에도 같은 규칙', async () => {
      const r = await request(server())
        .post('/rooms')
        .send({ title: '모임\u3164', dates: ['2026-05-15'] });
      expect(r.status).toBe(400);
    });
  });

  // ---------- 4. 거대한 id ----------
  describe('거대한 id 는 500 이 아니라 400', () => {
    it('dateIds 에 1e300 → 400', async () => {
      const id = await newRoom();
      const me = await join(id, 'alice');
      const r = await request(server())
        .put(`/rooms/${id}/participants/me/availabilities`)
        .set('x-client-token', me.body.clientToken)
        .send({ dateIds: [1e300] });
      expect(r.status).toBe(400);
    });

    it('confirm dateId 1e300 → 400', async () => {
      const created = await request(server())
        .post('/rooms')
        .send({ title: 'c', dates: ['2026-05-15'] });
      const r = await request(server())
        .post(`/rooms/${created.body.roomId}/confirm`)
        .set('x-creator-token', created.body.creatorToken)
        .send({ dateId: 1e300 });
      expect(r.status).toBe(400);
    });

    it('경로의 참여자 id 가 bigint 범위를 넘으면 400', async () => {
      const id = await newRoom();
      const r = await request(server()).delete(
        `/rooms/${id}/participants/99999999999999999999999`,
      );
      expect(r.status).toBe(400);
    });
  });
});
