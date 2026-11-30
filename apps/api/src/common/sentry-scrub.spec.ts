import type { ErrorEvent } from '@sentry/node';
import { scrubRoomId, scrubSentryEvent } from './sentry-scrub';

describe('scrubRoomId', () => {
  it('방 id 구간만 :id 로 바꾼다', () => {
    expect(scrubRoomId('/rooms/AbC123xyz789/participants/recover')).toBe(
      '/rooms/:id/participants/recover',
    );
    expect(scrubRoomId('https://api.moilga.com/rooms/AbC123xyz789?x=1')).toBe(
      'https://api.moilga.com/rooms/:id?x=1',
    );
    expect(scrubRoomId('/health')).toBe('/health');
  });
});

describe('scrubSentryEvent', () => {
  it('헤더·쿠키·본문·쿼리를 지우고 URL 의 방 id 를 가린다', () => {
    const event = {
      type: undefined,
      request: {
        url: 'https://api.moilga.com/rooms/SECRETroom12/results',
        headers: { 'x-client-token': 't' },
        cookies: { a: 'b' },
        data: { pin: '1234' },
        query_string: 'a=1',
      },
      transaction: 'POST /rooms/SECRETroom12/participants',
      breadcrumbs: [
        {
          message: 'GET /rooms/SECRETroom12',
          data: { url: '/rooms/SECRETroom12/x', status: 200 },
        },
      ],
    } as unknown as ErrorEvent;
    const out = scrubSentryEvent(event);
    expect(out.request?.headers).toBeUndefined();
    expect(out.request?.cookies).toBeUndefined();
    expect(out.request?.data).toBeUndefined();
    expect(out.request?.query_string).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('SECRETroom12');
    expect(out.request?.url).toBe('https://api.moilga.com/rooms/:id/results');
    expect(out.breadcrumbs?.[0].data?.status).toBe(200);
  });

  it('예외 메시지·breadcrumb 의 배열/중첩 데이터 속 방 id 도 가린다', () => {
    const event = {
      type: undefined,
      message: 'fail /rooms/SECRETroom12/x',
      exception: {
        values: [{ type: 'Error', value: 'GET /rooms/SECRETroom12 failed' }],
      },
      breadcrumbs: [
        {
          data: {
            urls: ['/rooms/SECRETroom12/a', '/health'],
            nested: { to: 'https://x/rooms/SECRETroom12?y=1' },
            status: 500,
          },
        },
      ],
    } as unknown as ErrorEvent;
    const out = scrubSentryEvent(event);
    expect(JSON.stringify(out)).not.toContain('SECRETroom12');
    expect(out.breadcrumbs?.[0].data).toEqual({
      urls: ['/rooms/:id/a', '/health'],
      nested: { to: 'https://x/rooms/:id?y=1' },
      status: 500,
    });
  });

  it('request 가 없는 이벤트도 그대로 통과', () => {
    const event = { type: undefined } as unknown as ErrorEvent;
    expect(scrubSentryEvent(event)).toBe(event);
  });

  it('스크럽 중 예외가 나면 이벤트는 보내되 request·breadcrumb 은 통째로 지운다', () => {
    const event = {
      type: undefined,
      request: {
        get url(): string {
          throw new Error('boom');
        },
      },
      breadcrumbs: [{ message: '/rooms/SECRETroom12' }],
      transaction: 'POST /rooms/SECRETroom12',
      exception: { values: [{ value: 'x /rooms/SECRETroom12' }] },
    } as unknown as ErrorEvent;
    const out = scrubSentryEvent(event);
    expect(out.request).toBeUndefined();
    expect(out.breadcrumbs).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('SECRETroom12');
  });
});
