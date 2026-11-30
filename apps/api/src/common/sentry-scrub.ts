import type { ErrorEvent } from '@sentry/node';

// 방 id 는 방에 들어가는 "열쇠"(링크를 아는 사람 = 참여 가능)라서, Sentry 로 나가는
// 경로에서 지운다. /rooms/Ab3dE... → /rooms/:id
export function scrubRoomId(text: string): string {
  return text.replace(/\/rooms\/[^/?#\s"']+/g, '/rooms/:id');
}

// 문자열·배열·객체 안의 모든 문자열에서 방 id 를 지운다 (깊이 제한 — 순환 참조 방어).
function scrubDeep(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubRoomId(value);
  if (depth >= 5 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v, depth + 1);
  return out;
}

// Sentry beforeSend 용 — 헤더·쿠키·본문(닉네임·PIN·토큰이 들어갈 수 있음)과
// URL·메시지 속 방 id 를 제거한다. 예외 객체 자체는 건드리지 않는다.
function scrubInPlace(event: ErrorEvent): ErrorEvent {
  if (event.request) {
    delete event.request.headers;
    delete event.request.cookies;
    delete event.request.data;
    delete event.request.query_string;
    if (event.request.url) event.request.url = scrubRoomId(event.request.url);
  }
  if (event.transaction) event.transaction = scrubRoomId(event.transaction);
  if (event.message) event.message = scrubRoomId(event.message);
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = scrubRoomId(ex.value);
  }
  for (const b of event.breadcrumbs ?? []) {
    if (b.message) b.message = scrubRoomId(b.message);
    if (b.data) b.data = scrubDeep(b.data) as typeof b.data;
  }
  return event;
}

// 스크럽 도중 예외가 나면 이벤트를 버리지 않고(오류 보고가 사라진다) URL·요청·breadcrumb 이
// 들어 있는 부분을 통째로 지운 채 보낸다 — 방 id 가 남아서 나가는 것보다 낫다.
export function scrubSentryEvent(event: ErrorEvent): ErrorEvent {
  try {
    return scrubInPlace(event);
  } catch {
    delete event.request;
    delete event.breadcrumbs;
    delete event.transaction;
    delete event.message;
    for (const ex of event.exception?.values ?? []) {
      if (ex.value) ex.value = '[scrub failed]';
    }
    return event;
  }
}
