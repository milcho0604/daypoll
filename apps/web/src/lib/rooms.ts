import {
  AddPlaceRequest,
  CreateRoomRequest,
  CreateRoomResponse,
  DateResult,
  HEADER_CLIENT_TOKEN,
  HEADER_CREATOR_TOKEN,
  JoinRoomRequest,
  JoinRoomResponse,
  PlaceResult,
  RecoverParticipantRequest,
  RegionCode,
  RoomDetail,
  RoomWeather,
  UpdateAvailabilitiesRequest,
  UpdateDeadlineRequest,
  UpdateRegionRequest,
  Voter,
} from '@whenever/shared';
import { api, IDEMPOTENT_WRITE_TIMEOUT_MS } from './api';

export function createRoom(body: CreateRoomRequest) {
  return api<CreateRoomResponse>('/rooms', { method: 'POST', body });
}

export function getRoom(
  roomId: string,
  signal?: AbortSignal,
  revalidate?: number,
) {
  return api<RoomDetail>(`/rooms/${roomId}`, { signal, revalidate });
}

// 공개 GET /results 응답 — 소켓 `room:results_updated` 의 `results` 도 같은 모양이다.
export interface RoomResults {
  // 서버가 이 결과를 계산하기 시작한 시점의 변경 순번. 쓰기 응답의 seq 와 같은 줄에
  // 있는 서버 값이라 시계 비교 없이 "내 저장보다 먼저 계산된 결과" 를 가릴 수 있다.
  // 구버전 서버엔 없다.
  seq?: number;
  // 서버 프로세스 식별자 — 바뀌면(재시작·배포) seq 상태를 버리고 새 스냅샷을 받아들인다.
  bootId?: string;
  results: DateResult[];
  participantCount: number;
  deadline: string | null;
  region: RegionCode | null;
  declined: Voter[];
  confirmedDateId: number | null;
  confirmedDate: string | null;
  confirmedAt: string | null;
  // 구버전 API(배포 순서가 어긋난 몇 분)엔 없다 — 호출부가 ?? 로 받는다.
  places?: PlaceResult[];
  confirmedPlaceId?: number | null;
  confirmedPlaceAt?: string | null;
}

export function getResults(roomId: string, signal?: AbortSignal) {
  return api<RoomResults>(`/rooms/${roomId}/results`, { signal });
}

export function joinRoom(roomId: string, body: JoinRoomRequest) {
  return api<JoinRoomResponse>(`/rooms/${roomId}/participants`, {
    method: 'POST',
    body,
  });
}

export function recoverParticipant(
  roomId: string,
  body: RecoverParticipantRequest,
) {
  return api<JoinRoomResponse>(`/rooms/${roomId}/participants/recover`, {
    method: 'POST',
    body,
    // PIN 복원은 같은 요청을 다시 보내도 같은 토큰을 돌려준다
    timeoutMs: IDEMPOTENT_WRITE_TIMEOUT_MS,
  });
}

export async function getMe(
  roomId: string,
  clientToken: string,
  signal?: AbortSignal,
) {
  const res = await api<{
    me: null | {
      participantId: number;
      nickname: string;
      dateIds: number[];
      placeIds?: number[]; // 불참 중에도 보존된 내 장소표
      declined: boolean;
    };
  }>(`/rooms/${roomId}/participants/me`, {
    headers: { [HEADER_CLIENT_TOKEN]: clientToken },
    signal,
  });
  return res.me;
}

export function updateAvailabilities(
  roomId: string,
  clientToken: string,
  body: UpdateAvailabilitiesRequest,
) {
  return api<{ dateIds: number[]; seq?: number; bootId?: string }>(
    `/rooms/${roomId}/participants/me/availabilities`,
    {
      method: 'PUT',
      timeoutMs: IDEMPOTENT_WRITE_TIMEOUT_MS,
      headers: { [HEADER_CLIENT_TOKEN]: clientToken },
      body,
    },
  );
}

// 사람 단위 불참 토글.
export function setDecline(
  roomId: string,
  clientToken: string,
  declined: boolean,
) {
  return api<{ declined: boolean; seq?: number; bootId?: string }>(
    `/rooms/${roomId}/participants/me/decline`,
    {
      method: 'PUT',
      timeoutMs: IDEMPOTENT_WRITE_TIMEOUT_MS,
      headers: { [HEADER_CLIENT_TOKEN]: clientToken },
      body: { declined },
    },
  );
}

export function updateDeadline(
  roomId: string,
  creatorToken: string,
  body: UpdateDeadlineRequest,
) {
  return api<{ deadline: string | null; seq?: number; bootId?: string }>(`/rooms/${roomId}/deadline`, {
    method: 'PATCH',
    timeoutMs: IDEMPOTENT_WRITE_TIMEOUT_MS,
    headers: { [HEADER_CREATOR_TOKEN]: creatorToken },
    body,
  });
}

// 모임 확정 (방장 전용) — 후보 dateId 를 최종 날짜로.
export function confirmDate(
  roomId: string,
  creatorToken: string,
  dateId: number,
) {
  return api<{ confirmedDateId: number; confirmedDate: string; seq?: number; bootId?: string }>(
    `/rooms/${roomId}/confirm`,
    {
      method: 'POST',
      timeoutMs: IDEMPOTENT_WRITE_TIMEOUT_MS,
      headers: { [HEADER_CREATOR_TOKEN]: creatorToken },
      body: { dateId },
    },
  );
}

// 확정 해제 (방장 전용).
export function unconfirmDate(roomId: string, creatorToken: string) {
  return api<{ confirmedDateId: null; seq?: number; bootId?: string }>(`/rooms/${roomId}/confirm`, {
    method: 'DELETE',
    timeoutMs: IDEMPOTENT_WRITE_TIMEOUT_MS,
    headers: { [HEADER_CREATOR_TOKEN]: creatorToken },
  });
}

export function getRoomWeather(roomId: string, signal?: AbortSignal) {
  return api<RoomWeather>(`/rooms/${roomId}/weather`, { signal });
}

export function updateRegion(
  roomId: string,
  creatorToken: string,
  region: RegionCode | null,
) {
  const body: UpdateRegionRequest = { region };
  return api<{ region: RegionCode | null; seq?: number; bootId?: string }>(`/rooms/${roomId}/region`, {
    method: 'PATCH',
    timeoutMs: IDEMPOTENT_WRITE_TIMEOUT_MS,
    headers: { [HEADER_CREATOR_TOKEN]: creatorToken },
    body,
  });
}

export function kickParticipant(
  roomId: string,
  creatorToken: string,
  participantId: number,
) {
  return api<{ deleted: true }>(
    `/rooms/${roomId}/participants/${participantId}`,
    {
      method: 'DELETE',
      headers: { [HEADER_CREATOR_TOKEN]: creatorToken },
    },
  );
}

// ─── 장소·메뉴 투표 ─────────────────────────────────────────
export function addPlace(
  roomId: string,
  clientToken: string,
  body: AddPlaceRequest,
) {
  return api<{ placeId: number; seq?: number; bootId?: string }>(`/rooms/${roomId}/places`, {
    method: 'POST',
    headers: { [HEADER_CLIENT_TOKEN]: clientToken },
    body,
  });
}

// 등록자 본인(client token) 또는 방장(creator token).
export function deletePlace(
  roomId: string,
  placeId: number,
  tokens: { clientToken?: string; creatorToken?: string },
) {
  return api<{ deleted: true; seq?: number; bootId?: string }>(`/rooms/${roomId}/places/${placeId}`, {
    method: 'DELETE',
    headers: {
      ...(tokens.clientToken ? { [HEADER_CLIENT_TOKEN]: tokens.clientToken } : {}),
      ...(tokens.creatorToken
        ? { [HEADER_CREATOR_TOKEN]: tokens.creatorToken }
        : {}),
    },
  });
}

// PUT = 👍 있음, DELETE = 👍 없음 (멱등).
export function setPlaceVote(
  roomId: string,
  clientToken: string,
  placeId: number,
  on: boolean,
) {
  return api<{ placeId: number; voted: boolean; seq?: number; bootId?: string }>(
    `/rooms/${roomId}/places/${placeId}/vote`,
    {
      method: on ? 'PUT' : 'DELETE',
      timeoutMs: IDEMPOTENT_WRITE_TIMEOUT_MS,
      headers: { [HEADER_CLIENT_TOKEN]: clientToken },
    },
  );
}

export function confirmPlace(
  roomId: string,
  creatorToken: string,
  placeId: number,
) {
  return api<{ confirmedPlaceId: number; seq?: number; bootId?: string }>(`/rooms/${roomId}/place-confirm`, {
    method: 'POST',
    timeoutMs: IDEMPOTENT_WRITE_TIMEOUT_MS,
    headers: { [HEADER_CREATOR_TOKEN]: creatorToken },
    body: { placeId },
  });
}

export function unconfirmPlace(roomId: string, creatorToken: string) {
  return api<{ confirmedPlaceId: null; seq?: number; bootId?: string }>(`/rooms/${roomId}/place-confirm`, {
    method: 'DELETE',
    timeoutMs: IDEMPOTENT_WRITE_TIMEOUT_MS,
    headers: { [HEADER_CREATOR_TOKEN]: creatorToken },
  });
}

// 후보 수정 (등록자 본인 또는 방장). 전체 교체 — 빈 칸은 없음으로.
export function updatePlace(
  roomId: string,
  placeId: number,
  tokens: { clientToken?: string; creatorToken?: string },
  body: AddPlaceRequest,
) {
  return api<{ placeId: number; seq?: number; bootId?: string }>(`/rooms/${roomId}/places/${placeId}`, {
    method: 'PATCH',
    headers: {
      ...(tokens.clientToken ? { [HEADER_CLIENT_TOKEN]: tokens.clientToken } : {}),
      ...(tokens.creatorToken
        ? { [HEADER_CREATOR_TOKEN]: tokens.creatorToken }
        : {}),
    },
    body,
  });
}
