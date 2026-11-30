import type { ErrorEvent } from '@sentry/node';

// 방 id 는 방에 들어가는 "열쇠"(링크를 아는 사람 = 참여 가능)라서, Sentry 로 나가는
// 경로에서 지운다. /rooms/Ab3dE... → /rooms/:id
export function scrubRoomId(text: string): string {
  return text.replace(/\/rooms\/[^/?#\s"']+/g, '/rooms/:id');
}

// Sentry beforeSend 용 — 헤더·쿠키·본문(닉네임·PIN·토큰이 들어갈 수 있음)과
// URL 속 방 id 를 제거한다. 예외 객체 자체는 건드리지 않는다.
export function scrubSentryEvent(event: ErrorEvent): ErrorEvent {
  if (event.request) {
    delete event.request.headers;
    delete event.request.cookies;
    delete event.request.data;
    delete event.request.query_string;
    if (event.request.url) event.request.url = scrubRoomId(event.request.url);
  }
  if (event.transaction) event.transaction = scrubRoomId(event.transaction);
  if (event.breadcrumbs) {
    for (const b of event.breadcrumbs) {
      if (b.message) b.message = scrubRoomId(b.message);
      const d = b.data;
      if (d) {
        for (const k of Object.keys(d)) {
          if (typeof d[k] === 'string') d[k] = scrubRoomId(d[k]);
        }
      }
    }
  }
  return event;
}
