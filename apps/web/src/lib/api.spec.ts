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

// 서버(SSR)에서 백엔드가 멈추면 페이지가 매달리지 않게 4초 타임아웃을 건다.
// 실패하면 호출부 catch 가 기존 "서버 점검 중" 화면을 그린다 (라우트가 동적이라 캐시되지 않음).
describe('api() 서버 타임아웃', () => {
  function captureSignal() {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () =>
        new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('서버에서 signal 없이 부르면 타임아웃 signal 이 붙는다', async () => {
    const fetchMock = captureSignal();
    await api('/rooms/x');
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal?.aborted).toBe(false);
  });

  it('호출자가 준 signal 은 그대로 쓴다', async () => {
    const fetchMock = captureSignal();
    const ctrl = new AbortController();
    await api('/rooms/x', { signal: ctrl.signal });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBe(ctrl.signal);
  });

  it('브라우저(window 있음)에서는 타임아웃을 걸지 않는다', async () => {
    const fetchMock = captureSignal();
    vi.stubGlobal('window', { dispatchEvent: () => true });
    vi.stubGlobal('CustomEvent', class {});
    await api('/rooms/x');
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeUndefined();
  });

  it('브라우저의 쓰기(PUT/POST/PATCH/DELETE)에는 10초 타임아웃 signal 이 붙는다', async () => {
    for (const method of ['PUT', 'POST', 'PATCH', 'DELETE'] as const) {
      const fetchMock = captureSignal();
      vi.stubGlobal('window', { dispatchEvent: () => true });
      vi.stubGlobal('CustomEvent', class {});
      await api('/rooms/x', { method, body: {} });
      const init = fetchMock.mock.calls[0][1] as RequestInit;
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.signal?.aborted).toBe(false);
    }
  });

  it('브라우저에서도 호출자가 준 signal 은 그대로 쓴다', async () => {
    const fetchMock = captureSignal();
    vi.stubGlobal('window', { dispatchEvent: () => true });
    vi.stubGlobal('CustomEvent', class {});
    const ctrl = new AbortController();
    await api('/rooms/x', { method: 'PUT', body: {}, signal: ctrl.signal });
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal).toBe(ctrl.signal);
  });

  it('쓰기 타임아웃은 한국어 ApiTimeoutError 로 바뀌어 던져진다 (영어 문구·ApiError 아님)', async () => {
    vi.stubGlobal('window', { dispatchEvent: vi.fn(() => true) });
    vi.stubGlobal('CustomEvent', class {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('signal timed out', 'TimeoutError');
      }),
    );
    const err = await api('/rooms/x', { method: 'PUT', body: {} }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiTimeoutError);
    expect(err).not.toBeInstanceOf(ApiError);
    expect((err as Error).name).toBe('TimeoutError');
    expect((err as Error).message).toMatch(/[가-힣]/);
    expect((err as Error).message).not.toMatch(/signal|timed out/i);
  });

  it('호출자가 준 signal 이 끊은 AbortError 는 그대로 던진다 (화면을 떠난 것)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('aborted', 'AbortError');
      }),
    );
    const err = await api('/rooms/x', { signal: new AbortController().signal }).catch((e) => e);
    expect((err as Error).name).toBe('AbortError');
  });

  it('서버(SSR)에서의 타임아웃도 같은 오류 — 호출부 catch 는 ApiError 가 아니면 점검 화면', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('timeout', 'TimeoutError');
      }),
    );
    const err = await api('/rooms/x').catch((e) => e);
    expect(err).toBeInstanceOf(ApiTimeoutError);
    expect(err).not.toBeInstanceOf(ApiError);
  });
});
