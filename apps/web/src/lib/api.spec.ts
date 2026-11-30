import { describe, expect, it, vi, afterEach } from 'vitest';
import { api, ApiError, ApiTimeoutError } from './api';

// 실패 응답의 본문은 딱 한 번만 읽어야 한다.
// res.json() 이 실패한 뒤 res.text() 를 부르면 스트림이 이미 소비돼
// "Body is unusable" TypeError 가 ApiError 대신 새어나가고, 호출부의
// `err instanceof ApiError` 판정이 전부 무너진다.
// 백엔드가 Cloudflare Tunnel 뒤라 터널이 끊기면 502/530 에 HTML 이 온다.
function mockFetch(status: number, body: string, contentType = 'text/plain') {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(body, { status, headers: { 'content-type': contentType } }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api() 실패 응답', () => {
  it('JSON 이 아닌 본문(터널 502 HTML)에도 ApiError 를 던진다', async () => {
    mockFetch(502, '<html>Bad gateway</html>', 'text/html');
    const err = await api('/rooms/x').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).not.toBeInstanceOf(TypeError);
    expect((err as ApiError).status).toBe(502);
    expect((err as ApiError).payload).toBe('<html>Bad gateway</html>');
  });

  it('404 의 JSON 본문은 객체로 넘긴다 — 방 페이지의 404 판정이 여기 걸려 있다', async () => {
    mockFetch(404, '{"message":"not found"}', 'application/json');
    const err = await api('/rooms/x').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(404);
    expect((err as ApiError).payload).toEqual({ message: 'not found' });
  });

  it('본문이 비어 있어도 터지지 않는다', async () => {
    mockFetch(503, '');
    const err = await api('/rooms/x').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(503);
    expect((err as ApiError).payload).toBeNull();
  });
});

// 시간 제한: 서버(SSR)는 기본 4초, 브라우저는 호출부가 timeoutMs 를 명시한 멱등 쓰기만.
// 입장·방 생성·후보 추가/삭제·강퇴는 다시 보내면 중복·404 가 생기므로 제한을 안 건다.
// 시간 초과는 에러 이름이 아니라 직접 둔 타이머 플래그로 판단해 ApiTimeoutError 로 바꾼다.
describe('api() 시간 제한', () => {
  const browser = () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true) });
    vi.stubGlobal('CustomEvent', class {});
  };
  const json = () =>
    new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });

  // signal 이 abort 되면 reject 하는, 영영 안 끝나는 fetch
  function hangingFetch() {
    return vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      (_url, init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          );
        }),
    );
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('서버에서 signal 없이 부르면 4초 제한이 붙고, 초과하면 ApiTimeoutError', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const p = api('/rooms/x').catch((e) => e);
    await vi.advanceTimersByTimeAsync(3999);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(2);
    const err = await p;
    expect(err).toBeInstanceOf(ApiTimeoutError);
    expect(err).not.toBeInstanceOf(ApiError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('브라우저에서는 timeoutMs 를 명시한 호출만 제한한다 (join·create 같은 쓰기·조회는 무제한)', async () => {
    browser();
    const f = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => json());
    vi.stubGlobal('fetch', f);
    await api('/rooms', { method: 'POST', body: {} }); // 방 생성·입장 — 제한 없음
    await api('/rooms/x/participants', { method: 'POST', body: {} });
    await api('/rooms/x/places/1', { method: 'DELETE' });
    await api('/rooms/x/results'); // 조회
    for (const call of f.mock.calls) expect(call[1]?.signal).toBeUndefined();

    await api('/rooms/x/participants/me/availabilities', {
      method: 'PUT',
      body: {},
      timeoutMs: 10000,
    });
    expect(f.mock.calls[4][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('timeoutMs 를 주면 10초 뒤 ApiTimeoutError (한국어, 영어 문구·ApiError 아님)', async () => {
    browser();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const p = api('/rooms/x', { method: 'PUT', body: {}, timeoutMs: 10000 }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(10001);
    const err = (await p) as Error;
    expect(err).toBeInstanceOf(ApiTimeoutError);
    expect(err).not.toBeInstanceOf(ApiError);
    expect(err.name).toBe('TimeoutError');
    expect(err.message).toMatch(/[가-힣]/);
    expect(err.message).not.toMatch(/signal|timed out|abort/i);
  });

  it('AbortSignal.timeout 이 없는 환경(Safari 15 등)에서도 같은 오류로 매핑된다', async () => {
    browser();
    vi.useFakeTimers();
    const original = AbortSignal.timeout;
    Object.defineProperty(AbortSignal, 'timeout', { value: undefined, configurable: true });
    try {
      expect((AbortSignal as unknown as { timeout?: unknown }).timeout).toBeUndefined();
      vi.stubGlobal('fetch', hangingFetch());
      const p = api('/rooms/x', { method: 'PUT', body: {}, timeoutMs: 10000 }).catch((e) => e);
      await vi.advanceTimersByTimeAsync(10001);
      expect(await p).toBeInstanceOf(ApiTimeoutError);
    } finally {
      Object.defineProperty(AbortSignal, 'timeout', { value: original, configurable: true });
    }
  });

  it('본문을 읽는 중에 시간이 지나도 ApiTimeoutError', async () => {
    browser();
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_u: string, init?: RequestInit) => ({
        ok: true,
        status: 200,
        json: () =>
          new Promise((_, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          }),
      })),
    );
    const p = api('/rooms/x', { method: 'PUT', body: {}, timeoutMs: 10000 }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(10001);
    expect(await p).toBeInstanceOf(ApiTimeoutError);
  });

  it('시간 안에 끝나면 타이머를 정리하고, 서버 오류 응답은 ApiError 그대로', async () => {
    browser();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"message":"x"}', { status: 404 })));
    const err = await api('/rooms/x', { method: 'PUT', body: {}, timeoutMs: 10000 }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('호출자가 준 signal 이 끊으면 시간 제한이 있어도 AbortError (화면을 떠난 것)', async () => {
    browser();
    vi.stubGlobal('fetch', hangingFetch());
    const ctrl = new AbortController();
    const p = api('/rooms/x', { signal: ctrl.signal, timeoutMs: 10000 }).catch((e) => e);
    ctrl.abort();
    const err = (await p) as Error;
    expect(err.name).toBe('AbortError');
    expect(err).not.toBeInstanceOf(ApiTimeoutError);
  });
});
