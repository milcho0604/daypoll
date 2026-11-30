import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { BOOT_ID } from '../src/realtime/realtime.gateway';
import { RoomsService } from '../src/rooms/rooms.service';
import { closeTestPool, resetDb } from './setup';

// 소켓 `room:results_updated` — 변경마다 서버가 한 번 계산한 공개 결과를 실어 보낸다.
// (탭마다 GET /results 를 다시 부르던 걸 없애는 변경. 이벤트 이름과 roomId 는 그대로.)
interface ResultsEvent {
  roomId: string;
  results?: {
    seq: number;
    bootId: string;
    results: { votes: number }[];
  } & Record<string, unknown>;
  refreshMe?: boolean;
}

// seq(계산 시작 시점의 변경 순번)는 계산 때마다 다르다 — 값 비교에서는 뺀다.
const withoutSeq = (r: unknown) => {
  const { seq: _seq, ...rest } = r as Record<string, unknown>;
  void _seq;
  return rest;
};

describe('realtime results push e2e', () => {
  let app: INestApplication;
  let baseUrl: string;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    const ref = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = ref.createNestApplication();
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
  });

  beforeEach(async () => {
    await resetDb();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    while (sockets.length) sockets.pop()?.close();
  });

  afterAll(async () => {
    await app.close();
    await closeTestPool();
  });

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function makeRoom() {
    const r = await request(baseUrl)
      .post('/rooms')
      .send({ title: '회식', dates: ['2026-10-01', '2026-10-02'] })
      .expect(201);
    const roomId = r.body.roomId as string;
    const detail = await request(baseUrl).get(`/rooms/${roomId}`).expect(200);
    return {
      roomId,
      creator: r.body.creatorToken as string,
      dateIds: (detail.body.dates as { id: number }[]).map((d) => d.id),
    };
  }
  async function join(roomId: string, nickname: string) {
    const r = await request(baseUrl)
      .post(`/rooms/${roomId}/participants`)
      .send({ nickname })
      .expect(201);
    return {
      token: r.body.clientToken as string,
      id: r.body.participantId as number,
    };
  }
  const putVotes = (roomId: string, token: string, dateIds: number[]) =>
    request(baseUrl)
      .put(`/rooms/${roomId}/participants/me/availabilities`)
      .set('x-client-token', token)
      .send({ dateIds });
  const getResults = async (roomId: string) =>
    (await request(baseUrl).get(`/rooms/${roomId}/results`).expect(200)).body;

  async function listen(roomId: string, keepSnapshot = false) {
    const events: ResultsEvent[] = [];
    const s = io(baseUrl, { transports: ['websocket'], forceNew: true });
    sockets.push(s);
    s.on('room:results_updated', (p: ResultsEvent) => events.push(p));
    await new Promise<void>((resolve, reject) => {
      s.once('connect', () => resolve());
      s.once('connect_error', reject);
    });
    const ack = (await s.emitWithAck('room:join', { roomId })) as {
      ok: boolean;
    };
    expect(ack.ok).toBe(true);
    if (!keepSnapshot && roomId !== 'NoSuchRoom1') {
      // join 직후 이 소켓에만 오는 현재 결과 스냅샷은 걸러낸다(따로 검사).
      await waitFor(() => events.length > 0);
      events.length = 0;
    }
    return events;
  }

  async function waitFor(cond: () => boolean, ms = 3000) {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error('timeout waiting for event');
      await sleep(20);
    }
  }

  it('투표하면 이벤트에 GET /results 와 똑같은 결과가 실려 온다 (roomId 도 유지)', async () => {
    const { roomId, dateIds } = await makeRoom();
    const a = await join(roomId, '민수');
    const events = await listen(roomId);

    await putVotes(roomId, a.token, [dateIds[0]]).expect(200);
    await waitFor(() => events.some((e) => e.results));

    const last = events[events.length - 1];
    expect(last.roomId).toBe(roomId); // 옛 클라이언트는 roomId 만 보고 다시 조회한다
    expect(last.refreshMe).toBe(false); // 날짜 표는 /me 에 영향 없음
    expect(withoutSeq(last.results)).toEqual(
      withoutSeq(await getResults(roomId)),
    );
    // 공개 GET /results 와 같은 모양 — 토큰 같은 비공개 값이 없다
    const raw = JSON.stringify(last);
    expect(raw).not.toContain(a.token);
    expect(raw).not.toMatch(/token|pin/i);
  });

  it('연달아 투표해도 계산·전송은 묶인다 (마지막 값이 실린다)', async () => {
    const { roomId, dateIds } = await makeRoom();
    const people = [] as { token: string }[];
    for (let i = 0; i < 8; i++) people.push(await join(roomId, `친구${i}`));
    const events = await listen(roomId);
    await sleep(400); // 입장 때 쌓인 push 가 먼저 흘러가게
    events.length = 0;

    const spy = jest.spyOn(RoomsService.prototype, 'getResults');
    for (const p of people)
      await putVotes(roomId, p.token, dateIds).expect(200);
    await waitFor(() => events.some((e) => e.results));
    await sleep(800); // 늦게 오는 추가 push 가 없는지 본다

    const withResults = events.filter((e) => e.results);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(2); // 8번 투표 → 많아야 2번 계산
    expect(withResults.length).toBeLessThanOrEqual(2);
    const lastResults = withResults[withResults.length - 1].results;
    expect(withoutSeq(lastResults)).toEqual(
      withoutSeq(await getResults(roomId)),
    );
    const top = (lastResults as { results: { votes: number }[] }).results[0];
    expect(top.votes).toBe(8);
  });

  it('계속 몰려도 첫 변경 후 1초 안에는 한 번 간다 (max wait)', async () => {
    const { roomId, dateIds } = await makeRoom();
    const a = await join(roomId, '민수');
    const events = await listen(roomId);
    await sleep(400);
    events.length = 0;

    const t0 = Date.now();
    let firstAt = 0;
    const stop = Date.now() + 2300;
    let i = 0;
    while (Date.now() < stop) {
      // 변경 간격(~120ms)이 디바운스(250ms)보다 짧아 trailing 만으로는 계속 밀린다
      await putVotes(roomId, a.token, i++ % 2 ? [dateIds[0]] : [dateIds[1]]);
      await sleep(100);
      if (!firstAt && events.some((e) => e.results)) firstAt = Date.now() - t0;
    }
    await waitFor(() => events.length > 0);
    expect(firstAt).toBeGreaterThan(0);
    expect(firstAt).toBeLessThan(1500); // max wait 1초 + 여유
    expect(events.filter((e) => e.results).length).toBeGreaterThanOrEqual(2);
  }, 15000);

  it('방을 보는 소켓이 없으면 계산하지 않는다', async () => {
    const { roomId, dateIds } = await makeRoom();
    const a = await join(roomId, '민수');
    await sleep(400);
    const spy = jest.spyOn(RoomsService.prototype, 'getResults');
    await putVotes(roomId, a.token, [dateIds[0]]).expect(200);
    await sleep(600);
    expect(spy).not.toHaveBeenCalled();
  });

  it('다른 방 소켓에는 가지 않는다', async () => {
    const r1 = await makeRoom();
    const r2 = await makeRoom();
    const a = await join(r1.roomId, '민수');
    const other = await listen(r2.roomId);
    await putVotes(r1.roomId, a.token, [r1.dateIds[0]]).expect(200);
    await sleep(700);
    expect(other).toHaveLength(0);
  });

  it('refreshMe: 장소 👍·후보 추가/삭제·강퇴만 true, 입장·날짜·불참은 false', async () => {
    const { roomId, creator, dateIds } = await makeRoom();
    const a = await join(roomId, '민수');
    const b = await join(roomId, '지수');
    const events = await listen(roomId);
    await sleep(400);

    const next = async (action: () => Promise<unknown>) => {
      events.length = 0;
      await action();
      await waitFor(() => events.length > 0);
      await sleep(350); // 같은 변경이 두 번 오는지(분리됐는지) 여유
      return events[events.length - 1];
    };

    const addRes = await request(baseUrl)
      .post(`/rooms/${roomId}/places`)
      .set('x-client-token', a.token)
      .send({ name: '곱창' })
      .expect(201);
    const placeId = addRes.body.placeId as number;
    await sleep(400);

    expect(
      (
        await next(() =>
          request(baseUrl)
            .put(`/rooms/${roomId}/places/${placeId}/vote`)
            .set('x-client-token', b.token),
        )
      ).refreshMe,
    ).toBe(true);
    expect(
      (await next(() => putVotes(roomId, a.token, [dateIds[0]]))).refreshMe,
    ).toBe(false);
    expect(
      (
        await next(() =>
          request(baseUrl)
            .put(`/rooms/${roomId}/participants/me/decline`)
            .set('x-client-token', b.token)
            .send({ declined: true }),
        )
      ).refreshMe,
    ).toBe(false);
    expect((await next(() => join(roomId, '새친구'))).refreshMe).toBe(false);
    expect(
      (
        await next(() =>
          request(baseUrl)
            .post(`/rooms/${roomId}/places`)
            .set('x-client-token', a.token)
            .send({ name: '회' }),
        )
      ).refreshMe,
    ).toBe(true);
    expect(
      (
        await next(() =>
          request(baseUrl)
            .delete(`/rooms/${roomId}/places/${placeId}`)
            .set('x-client-token', a.token),
        )
      ).refreshMe,
    ).toBe(true);
    expect(
      (
        await next(() =>
          request(baseUrl)
            .delete(`/rooms/${roomId}/participants/${b.id}`)
            .set('x-creator-token', creator),
        )
      ).refreshMe,
    ).toBe(true);

    // 매번 실린 결과가 그 시점 GET /results 와 같다
    const last = events[events.length - 1];
    expect(withoutSeq(last.results)).toEqual(
      withoutSeq(await getResults(roomId)),
    );
  }, 20000);

  it('계산이 실패하면 예전처럼 roomId 만 보낸다 (클라이언트가 직접 조회)', async () => {
    const { roomId, dateIds } = await makeRoom();
    const a = await join(roomId, '민수');
    const events = await listen(roomId);
    await sleep(400);
    events.length = 0;
    jest
      .spyOn(RoomsService.prototype, 'getResults')
      .mockRejectedValueOnce(new Error('db down'));
    await putVotes(roomId, a.token, [dateIds[0]]).expect(200);
    await waitFor(() => events.length > 0);
    expect(events[0]).toEqual({ roomId });
  });

  it('쓰기 응답의 seq 이상으로 계산된 push 만 그 쓰기를 담는다 (계산 중에 낀 쓰기는 다음 push 로)', async () => {
    const { roomId, dateIds } = await makeRoom();
    const a = await join(roomId, '민수');
    const b = await join(roomId, '지수');
    const events = await listen(roomId);
    await sleep(500);
    events.length = 0;

    // 계산을 일부러 늦게 끝낸다 — 쿼리는 즉시 시작(순번·스냅샷 확정)하고 결과만 지연.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = RoomsService.prototype.getResults;
    jest
      .spyOn(RoomsService.prototype, 'getResults')
      .mockImplementation(async function (this: RoomsService, id: string) {
        const r = await original.call(this, id);
        await sleep(400);
        return r;
      });

    const w1 = await putVotes(roomId, a.token, [dateIds[0]]).expect(200);
    expect(typeof w1.body.seq).toBe('number');
    await sleep(300); // 250ms 묶음이 끝나 계산이 시작된 뒤(지연 구간 안)
    const w2 = await putVotes(roomId, b.token, [dateIds[0]]).expect(200);
    expect(w2.body.seq).toBeGreaterThan(w1.body.seq);

    await waitFor(() => events.filter((e) => e.results).length >= 2, 5000);
    const [first, second] = events.filter((e) => e.results);
    // 첫 push 는 두 번째 쓰기 전에 계산이 시작 → seq 가 w2 보다 작고 w2 표가 없다
    expect(first.results!.seq).toBeGreaterThanOrEqual(w1.body.seq);
    expect(first.results!.seq).toBeLessThan(w2.body.seq);
    const votesOf = (e: ResultsEvent) =>
      (e.results as { results: { votes: number }[] }).results.find(
        (r) => r.votes > 0,
      )?.votes;
    expect(votesOf(first)).toBe(1);
    // 둘째는 w2 커밋 뒤에 시작 → seq ≥ w2.seq 이고 w2 를 담는다
    expect(second.results!.seq).toBeGreaterThanOrEqual(w2.body.seq);
    expect(votesOf(second)).toBe(2);
  }, 15000);

  it('모든 쓰기 응답에 seq 가 있고, 이후 push·GET 의 seq 는 그 이상이다', async () => {
    const { roomId, creator, dateIds } = await makeRoom();
    const a = await join(roomId, '민수');
    const events = await listen(roomId);
    await sleep(400);
    events.length = 0;
    const place = await request(baseUrl)
      .post(`/rooms/${roomId}/places`)
      .set('x-client-token', a.token)
      .send({ name: '곱창' })
      .expect(201);
    expect(typeof place.body.seq).toBe('number');
    const pv = await request(baseUrl)
      .delete(`/rooms/${roomId}/places/${place.body.placeId}/vote`)
      .set('x-client-token', a.token)
      .expect(200);
    const dec = await request(baseUrl)
      .put(`/rooms/${roomId}/participants/me/decline`)
      .set('x-client-token', a.token)
      .send({ declined: true })
      .expect(200);
    const conf = await request(baseUrl)
      .post(`/rooms/${roomId}/place-confirm`)
      .set('x-creator-token', creator)
      .send({ placeId: place.body.placeId })
      .expect(201);
    for (const r of [pv, dec, conf]) expect(typeof r.body.seq).toBe('number');
    expect(conf.body.seq).toBeGreaterThan(dec.body.seq);
    expect((await getResults(roomId)).seq).toBeGreaterThanOrEqual(
      conf.body.seq,
    );
    await waitFor(() =>
      events.some((e) => (e.results?.seq ?? 0) >= conf.body.seq),
    );
    void dateIds;
  });

  it('room:join 하면 그 소켓에만 현재 결과를 한 번 보낸다', async () => {
    const { roomId, dateIds } = await makeRoom();
    const a = await join(roomId, '민수');
    await putVotes(roomId, a.token, [dateIds[0]]).expect(200);
    await sleep(100);

    const early = await listen(roomId); // 먼저 와 있던 소켓(스냅샷은 걸러짐)
    await sleep(500);
    const earlyBefore = early.length;

    const late = await listen(roomId, true); // 나중에 들어온 소켓
    await waitFor(() => late.some((e) => e.results));
    expect(late).toHaveLength(1);
    expect(late[0].roomId).toBe(roomId);
    expect(late[0].refreshMe).toBe(false);
    expect(withoutSeq(late[0].results)).toEqual(
      withoutSeq(await getResults(roomId)),
    );
    expect(typeof late[0].results!.seq).toBe('number');
    await sleep(400);
    expect(early).toHaveLength(earlyBefore); // 기존 소켓에는 안 간다
  });

  it('join 전에 일어난 변경도 join 스냅샷에 들어 있다 (SSR 과 소켓 사이 틈)', async () => {
    const { roomId, dateIds } = await makeRoom();
    const a = await join(roomId, '민수');
    await sleep(100);
    // 아직 소켓이 없을 때의 변경
    await putVotes(roomId, a.token, [dateIds[0], dateIds[1]]).expect(200);
    const events = await listen(roomId, true);
    await waitFor(() => events.some((e) => e.results));
    const top = (events[0].results as { results: { votes: number }[] }).results;
    expect(top.filter((r) => r.votes === 1)).toHaveLength(2);
  });

  it('없는 방에 join 해도 조용하다', async () => {
    const events = await listen('NoSuchRoom1');
    await sleep(500);
    expect(events).toHaveLength(0);
  });

  it('bootId: 결과·스냅샷·쓰기 응답이 같은 값을 쓴다 (재시작 감지용)', async () => {
    const { roomId, dateIds } = await makeRoom();
    const a = await join(roomId, '민수');
    const events = await listen(roomId, true);
    await waitFor(() => events.some((e) => e.results));
    const boot = events[0].results!.bootId;
    expect(typeof boot).toBe('string');
    expect(boot.length).toBeGreaterThan(8);
    const w = await putVotes(roomId, a.token, [dateIds[0]]).expect(200);
    expect(w.body.bootId).toBe(boot);
    expect((await getResults(roomId)).bootId).toBe(boot);
  });

  it('확정·해제·마감·지역 변경도 seq 를 올리고 결과 push 를 예약한다 (응답·이벤트에 seq)', async () => {
    const { roomId, creator, dateIds } = await makeRoom();
    await join(roomId, '민수');
    const events = await listen(roomId);
    const roomEvents: Record<string, { seq?: number; bootId?: string }[]> = {};
    for (const name of [
      'room:confirmed',
      'room:deadline_updated',
      'room:region_updated',
    ]) {
      roomEvents[name] = [];
      sockets[sockets.length - 1].on(name, (p) => roomEvents[name].push(p));
    }
    await sleep(300);
    events.length = 0;

    const check = async (
      label: string,
      res: { body: { seq: number; bootId: string } },
      eventName: string,
    ) => {
      expect(typeof res.body.seq).toBe('number');
      expect(res.body.bootId).toBe(BOOT_ID);
      void label;
      await waitFor(() =>
        roomEvents[eventName].some((e) => e.seq === res.body.seq),
      );
      // 이어서 오는 push 는 이 변경 이후에 계산돼 seq 가 같거나 크고, 변경을 담고 있다
      await waitFor(() =>
        events.some((e) => (e.results?.seq ?? 0) >= res.body.seq),
      );
      return events.find((e) => (e.results?.seq ?? 0) >= res.body.seq)!
        .results!;
    };

    const c = await request(baseUrl)
      .post(`/rooms/${roomId}/confirm`)
      .set('x-creator-token', creator)
      .send({ dateId: dateIds[0] })
      .expect(201);
    let snap = await check('confirm', c, 'room:confirmed');
    expect((snap as { confirmedDateId?: number }).confirmedDateId).toBe(
      dateIds[0],
    );

    events.length = 0;
    const u = await request(baseUrl)
      .delete(`/rooms/${roomId}/confirm`)
      .set('x-creator-token', creator)
      .expect(200);
    expect(u.body.seq).toBeGreaterThan(c.body.seq);
    snap = await check('unconfirm', u, 'room:confirmed');
    expect(
      (snap as { confirmedDateId?: number | null }).confirmedDateId,
    ).toBeNull();

    events.length = 0;
    const dl = new Date(Date.now() + 86_400_000).toISOString();
    const d = await request(baseUrl)
      .patch(`/rooms/${roomId}/deadline`)
      .set('x-creator-token', creator)
      .send({ deadline: dl })
      .expect(200);
    expect(d.body.seq).toBeGreaterThan(u.body.seq);
    snap = await check('deadline', d, 'room:deadline_updated');
    expect((snap as { deadline?: string }).deadline).toBe(dl);

    events.length = 0;
    const ad = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const a = await request(baseUrl)
      .patch(`/admin/rooms/${roomId}/deadline`)
      .set('x-admin-token', process.env.ADMIN_TOKEN as string)
      .send({ deadline: ad })
      .expect(200);
    expect(a.body.seq).toBeGreaterThan(d.body.seq);
    snap = await check('admin deadline', a, 'room:deadline_updated');
    expect((snap as { deadline?: string }).deadline).toBe(ad);

    events.length = 0;
    const rg = await request(baseUrl)
      .patch(`/rooms/${roomId}/region`)
      .set('x-creator-token', creator)
      .send({ region: 'seoul' })
      .expect(200);
    expect(rg.body.seq).toBeGreaterThan(a.body.seq);
    await check('region', rg, 'room:region_updated');
  }, 20000);

  it('같은 소켓·방의 join 반복은 2초에 스냅샷 한 번 (첫 join 은 항상)', async () => {
    const { roomId } = await makeRoom();
    const events = await listen(roomId, true);
    await waitFor(() => events.length >= 1);
    const s = sockets[sockets.length - 1];
    await s.emitWithAck('room:join', { roomId });
    await s.emitWithAck('room:join', { roomId });
    await sleep(500);
    expect(events).toHaveLength(1); // 연달아 join 해도 추가 스냅샷 없음
    await sleep(1700);
    await s.emitWithAck('room:join', { roomId });
    await waitFor(() => events.length >= 2);
    expect(events).toHaveLength(2); // 2초 뒤 join 은 다시 받는다
  }, 15000);

  it('계산이 멈춰도 5초 뒤 roomId 신호만 보내고, 이후 push 는 다시 돈다', async () => {
    const { roomId, dateIds } = await makeRoom();
    const a = await join(roomId, '민수');
    const events = await listen(roomId);
    await sleep(400);
    events.length = 0;
    jest
      .spyOn(RoomsService.prototype, 'getResults')
      .mockImplementationOnce(() => new Promise(() => undefined)); // 영영 안 끝남
    await putVotes(roomId, a.token, [dateIds[0]]).expect(200);
    await waitFor(() => events.length > 0, 8000);
    expect(events[0]).toEqual({ roomId }); // 타임아웃 폴백
    // running 이 풀렸으니 다음 변경은 정상 push
    events.length = 0;
    await putVotes(roomId, a.token, [dateIds[1]]).expect(200);
    await waitFor(() => events.some((e) => e.results));
  }, 20000);
});
