'use client';

import type {
  DateResult,
  PlaceResult,
  RegionCode,
  RoomDetail,
} from '@whenever/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiBaseUrl, ApiError } from '@/lib/api';
import { koServerMsgs } from '@/lib/server-messages';
import {
  addPlace,
  confirmDate,
  confirmPlace,
  deletePlace,
  getMe,
  getResults,
  type RoomResults,
  joinRoom,
  kickParticipant,
  recoverParticipant,
  setPlaceVote,
  unconfirmDate,
  unconfirmPlace,
  updatePlace,
  updateAvailabilities,
  setDecline,
  updateDeadline,
  updateRegion,
} from '@/lib/rooms';
import {
  judgeResultsSeq,
  mergeResultsIntoRoom,
  newSeqState,
  nextDeadlineTickDelay,
  mySelectionFromResults,
  recordAck,
  sameNumberSet,
  SNAPSHOT_FALLBACK_MS,
} from '@/lib/results-sync';
import { readTokens, writeTokens } from '@/lib/tokens';
import { recordRoom } from '@/lib/recent-rooms';
import { formatDateKR } from '@/lib/format';
import { safeHref } from '@/lib/place-share';
import { useFoldState } from '@/lib/fold-state';
import FoldToggle from '@/components/fold-toggle';
import DateAvailabilityPicker from '@/components/date-availability-picker';
import CrownIcon from '@/components/icons/crown';
import EmptyState from '@/components/empty-state';
import ConfirmModal from '@/components/confirm-modal';
import RecoverModal from '@/components/room/recover-modal';
import DeadlineModal from '@/components/room/deadline-modal';
import RankList from '@/components/room/rank-list';
import PersonList from '@/components/room/person-list';
import VotersModal from '@/components/room/voters-modal';
import WeatherStrip from '@/components/room/weather-strip';
import PlaceSection, { type PlaceInput } from '@/components/room/place-section';

const POLL_INTERVAL_MS_DEFAULT = 4000;
const POLL_INTERVAL_MS_WHEN_LIVE = 30000; // 소켓 살아있으면 백업용 폴링은 느리게
const JOIN_PREVIEW = 6; // 입장 전 후보 날짜 칩 — 모바일에서 2줄

type Me = {
  participantId: number;
  nickname: string;
  dateIds: number[];
  placeIds?: number[];
  declined: boolean;
};

export default function RoomView({
  roomId,
  initial,
}: {
  roomId: string;
  initial: RoomDetail;
}) {
  const [room, setRoom] = useState<RoomDetail>(initial);
  const [creatorToken, setCreatorToken] = useState<string | undefined>(undefined);
  const [clientToken, setClientToken] = useState<string | undefined>(undefined);
  const [me, setMe] = useState<Me | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  // 사람 단위 불참 — 이번 모임 자체를 못 감. 가능 날짜 선택과 상호배타적.
  const [declined, setDeclined] = useState(false);
  const [nickname, setNickname] = useState('');
  // 이전에 다른 방에서 쓴 닉네임을 자동 채워준다 (재방문 마찰 0).
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const last = window.localStorage.getItem('whenever_last_nickname');
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (last) setNickname(last);
  }, []);
  const [usePin, setUsePin] = useState(false);
  // 입장 전에 미리 눌러 둔 날짜 — 들어가기 성공 직후 바로 저장한다.
  const [preselected, setPreselected] = useState<Set<number>>(new Set());
  const [showAllJoinDates, setShowAllJoinDates] = useState(false);
  const [nicknameError, setNicknameError] = useState(false);
  const nicknameInputRef = useRef<HTMLInputElement>(null);
  const [pin, setPin] = useState('');
  const [showRecover, setShowRecover] = useState(false);
  const [recoverNeedsNickname, setRecoverNeedsNickname] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<
    'idle' | 'pending' | 'saving' | 'saved' | 'error'
  >('idle');
  const [showDeadlineModal, setShowDeadlineModal] = useState(false);
  // 지역(날씨) 저장 실패는 모달 안에 보여준다 — 메인 에러 박스는 모달(z-50)에 가려짐
  const [regionError, setRegionError] = useState<string | null>(null);
  // 모달 안에서 일어난 실패(PIN 복원·강퇴·마감 저장·확정·해제) 전용.
  // 메인 `error` 에 넣으면 오버레이 뒤에 그려져 사용자는 "눌렀는데 아무 일도 없네"만 겪는다.
  const [modalError, setModalError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [live, setLive] = useState(false);
  const [showAllResults, setShowAllResults] = useState(false);
  const [showAllWinners, setShowAllWinners] = useState(false);
  const [view, setView] = useState<'date' | 'person'>('date');
  const [meLoading, setMeLoading] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [resultsCopied, setResultsCopied] = useState(false);
  // 확정 소식(날짜 확정 알림)을 단톡방에 붙이려고 복사했을 때 잠깐 뜨는 피드백.
  const [announceCopied, setAnnounceCopied] = useState(false);
  const [expandedDates, setExpandedDates] = useState<Set<number>>(new Set());
  const [expandedPersons, setExpandedPersons] = useState<Set<number>>(new Set());
  const [kickTarget, setKickTarget] = useState<{
    id: number;
    nickname: string;
  } | null>(null);
  // 확정된 1위 날짜 탭 → 누가 가능한지 팝업. dateId 만 저장해 실시간 갱신 반영.
  const [winnerVoterDateId, setWinnerVoterDateId] = useState<number | null>(null);
  // 모임 확정 — 방장이 '이 날로 확정' 누르면 확인 모달, 해제는 별도 확인.
  const [confirmTarget, setConfirmTarget] = useState<{
    dateId: number;
    date: string;
  } | null>(null);
  const [showUnconfirm, setShowUnconfirm] = useState(false);
  // 장소 투표 — 내 👍 (불참 중에도 보존된 값, /me 기준), 확정·삭제 확인 모달 대상.
  const [myPlaceIds, setMyPlaceIds] = useState<Set<number>>(new Set());
  const [placeDeleteTarget, setPlaceDeleteTarget] = useState<PlaceResult | null>(
    null,
  );
  const [placeConfirmTarget, setPlaceConfirmTarget] =
    useState<PlaceResult | null>(null);
  const [showPlaceUnconfirm, setShowPlaceUnconfirm] = useState(false);
  // 👍 요청이 떠 있는 동안엔 폴링 응답이 낙관적 표시를 덮지 않게.
  const placeInflightRef = useRef(0);
  // 장소 변경 세대 — 내 쪽에서 장소를 바꿀 때마다 +1. 조회 시작 후 세대가 바뀌었으면
  // 그 응답의 장소 부분(목록·확정·내 👍)은 이미 낡았으니 버린다.
  const placeGenRef = useRef(0);
  // 조회 응답 순번 — 늦게 도착한 옛 응답이 더 새 응답을 되돌리지 않게.
  const fetchSeqRef = useRef(0);
  const appliedSeqRef = useRef(0);
  // tick 은 소켓 구독 effect 의 의존성이라 clientToken 을 ref 로 읽는다
  // (토큰이 바뀔 때마다 소켓을 재구독하지 않게).
  const clientTokenRef = useRef<string | undefined>(undefined);
  // 같은 후보의 켜기/끄기 요청은 순서대로 — 반대 요청이 뒤바뀌어 도착하지 않게.
  const placeChainRef = useRef(new Map<number, Promise<unknown>>());
  // 토글 직후 저장 확정 전까지 폴링이 낙관적 표시를 덮어쓰지 않게 막는 플래그
  const dirtyRef = useRef(false);
  // 저장이 실패해 서버에 없는 내 선택이 화면에 남아 있는 상태 — 이때는 서버 값으로 내
  // 선택을 맞추지 않는다(다른 사람 표·순위는 그대로 받는다). 다시 저장이 성공하면 풀린다.
  const unsavedRef = useRef(false);
  const meIdRef = useRef<number | null>(null);
  // dirty 중에 도착해 날짜 부분을 못 반영한 결과가 있는지 — 저장이 끝나면 한 번 맞춘다.
  const skippedDatesRef = useRef(false);
  // 서버 순번(seq) 기반 신선도 — 시계는 비교하지 않는다.
  // applied: 지금까지 반영한 결과의 seq, ack*: 내 쓰기 응답·방 상태 이벤트가 준 가장 큰 seq.
  // 서버 bootId 가 바뀌면(재시작) 비우고, 소켓이 다시 붙을 때도 비운다.
  const seqRef = useRef(newSeqState());
  // 소켓 join 스냅샷(또는 첫 push)을 받았는지 — 못 받으면 첫 결과를 직접 조회한다.
  const gotSnapshotRef = useRef(false);
  // 최신 방 상태·소켓 연결 여부를 콜백에서 읽기 위한 ref
  const roomRef = useRef(room);
  const liveRef = useRef(false);
  // /me 조회 순번 — 늦게 도착한 옛 /me 가 새 /me 를 덮지 않게
  const meSeqRef = useRef(0);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 저장 세대 — 진행 중 저장이 완료됐을 때 그 사이 새 토글이 있었는지 판별
  const saveSeqRef = useRef(0);

  const RESULTS_PREVIEW = 5;
  const PERSON_PREVIEW = 8; // 사람별 뷰 — 2줄(grid-cols-4) 미리보기
  const WINNERS_PREVIEW = 6; // 1위 확정 칩 — 6개 까지, 나머지는 더보기

  const isConfirmed = room.confirmedDateId != null;
  const deadlinePassed =
    !!room.deadline && new Date(room.deadline).getTime() <= now;
  // 날짜 투표 잠금 — 날짜 확정됐거나 마감 지남.
  const isLocked = isConfirmed || deadlinePassed;
  // 장소 투표 잠금 — 날짜와 독립. 장소 확정됐거나 마감 지남.
  // (날짜를 먼저 정하고 장소는 계속 고르는 흐름을 허용)
  // 구버전 API(배포 순서가 어긋난 몇 분, 또는 API 롤백)는 places 를 안 준다.
  // 그땐 장소 UI 를 숨기고 잠금도 예전 기준(날짜만)으로 판단한다 — 안 그러면
  // "장소 투표가 열린 방" 으로 오판해 입장 폼을 열고, 날짜는 423·장소는 404 가 난다.
  const placesSupported = room.places !== undefined;
  const places = room.places ?? [];
  const confirmedPlaceId = room.confirmedPlaceId ?? null;
  const confirmedPlace =
    confirmedPlaceId != null
      ? (places.find((p) => p.placeId === confirmedPlaceId) ?? null)
      : null;
  const placeLocked =
    !placesSupported || deadlinePassed || confirmedPlaceId != null;
  // 둘 다 잠겼을 때만 "끝난 모임" — 입장 폼을 걷고, 방 종료 버튼도 숨긴다.
  const allLocked = isLocked && placeLocked;
  // 불참 복귀: 날짜 확정 뒤에도 장소가 열려 있으면 돌아와서 장소를 고를 수 있다.
  const canUndecline = !deadlinePassed && (!isConfirmed || !placeLocked);
  const isCreator = !!creatorToken;
  // 투표 달력 접기 — 방별로 기억. 기억한 게 없으면: 잠긴 방이거나 이미 골라둔 채로
  // 다시 들어왔으면 접고, 처음 고르는 중이면 펼친다. (me 는 불러온 시점 값이라
  // 고르는 도중에 저절로 접히지 않는다)
  const [calOpen, setCalOpen] = useFoldState(
    roomId,
    'calendar',
    isLocked ? false : me == null ? null : me.dateIds.length === 0,
  );

  // '내 방' 목록에 기록 — 입장/재방문/이미 참여한 방까지 이 한 곳에서 커버.
  useEffect(() => {
    recordRoom(roomId, room.title);
  }, [roomId, room.title]);

  // 토큰 복원
  useEffect(() => {
    // 토큰은 localStorage(클라이언트 전용)라 마운트 시 동기화한다.
    const t = readTokens(roomId);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCreatorToken(t.creatorToken);
    setClientToken(t.clientToken);
    // 재방문 참여자 — getMe 로드 동안 가입 폼이 깜빡 보이지 않게 스켈레톤으로
    if (t.clientToken) setMeLoading(true);
  }, [roomId]);

  useEffect(() => {
    clientTokenRef.current = clientToken;
  }, [clientToken]);

  useEffect(() => {
    roomRef.current = room;
  }, [room]);

  useEffect(() => {
    meIdRef.current = me?.participantId ?? null;
  }, [me]);

  // 내 표 정보 로드
  useEffect(() => {
    if (!clientToken) return;
    let cancelled = false;
    (async () => {
      try {
        const m = await getMe(roomId, clientToken);
        if (cancelled) return;
        if (m) {
          setMe(m);
          setSelected(new Set(m.dateIds));
          setMyPlaceIds(new Set(m.placeIds ?? []));
          setDeclined(m.declined);
        } else {
          // 토큰이 서버에 없는 경우 (예: 방 초기화) → 닉네임 다시 받기
          setMe(null);
          setClientToken(undefined);
        }
      } catch (err) {
        console.warn('[room] me fetch failed', err);
      }
      if (!cancelled) setMeLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [clientToken, roomId]);

  // 결과를 방 상태에 반영 — 조회(tick)와 소켓 push 가 같은 길을 쓴다.
  // 낙관적 표시 보호: 저장 확정 전엔 그 부분(날짜 순위·불참 / 장소 표)만 유지하고,
  // 잠금·확정 같은 방 상태는 항상 반영한다. 바뀐 게 없으면 리렌더 자체를 안 한다.
  // 반환: 장소 부분을 유지했는지(true 면 내 👍 도 건드리지 않는다).
  const applyResults = useCallback((r: RoomResults, gen: number): boolean => {
    // 서버 순번으로 신선도 판단 — 이미 반영한 것보다 낡은 스냅샷은 통째로 버리고,
    // 내 쓰기보다 먼저 계산된 결과는 그 쓰기가 닿는 부분만 건너뛴다(내 표가 잠깐
    // 되돌아 보이는 것 방지). 건너뛴 부분은 내 쓰기의 push 가 더 큰 seq 로 채운다.
    const verdict = judgeResultsSeq(r.seq, r.bootId, seqRef.current);
    if (verdict.drop) return true;
    if (r.seq != null) seqRef.current.applied = r.seq;
    const keepDates = dirtyRef.current || verdict.staleDates;
    const keepPlaces =
      placeInflightRef.current > 0 ||
      gen !== placeGenRef.current ||
      verdict.stalePlaces;
    // 저장 중이라 건너뛴 경우만 표시 — 낡아서 건너뛴 건 곧 오는 push 가 채운다.
    skippedDatesRef.current = dirtyRef.current;
    if (!verdict.staleRoom && r.deadline !== roomRef.current.deadline) {
      setNow(Date.now());
    }
    setRoom((prev) =>
      mergeResultsIntoRoom(prev, r, {
        keepDates,
        keepPlaces,
        keepRoomState: verdict.staleRoom,
      }),
    );
    // 같은 사람이 연 다른 탭·기기의 투표·불참도 이 탭의 선택에 반영한다 — 안 그러면
    // 이 탭의 다음 토글이 낡은 전체 선택을 저장해 그쪽 변경을 덮는다. 공개 결과의
    // voters/declined 로 내 몫을 역산하므로 /me 요청이 따로 필요 없다.
    // 내가 저장 중이거나(dirty)·실패해 미저장이거나·결과가 낡았으면 건드리지 않는다.
    const myId = meIdRef.current;
    if (!keepDates && !unsavedRef.current && myId != null) {
      const mine = mySelectionFromResults(r, myId);
      setSelected((prev) =>
        sameNumberSet(prev, mine.dateIds) ? prev : mine.dateIds,
      );
      setDeclined((prev) => (prev === mine.declined ? prev : mine.declined));
    }
    return keepPlaces;
  }, []);

  // 쫓겨났거나 참여 정보가 서버에서 사라진 경우 — 입장 전 화면으로 돌린다
  // (처음 /me 가 null 일 때와 같은 처리).
  const clearMe = useCallback(() => {
    clientTokenRef.current = undefined;
    setMe(null);
    setClientToken(undefined);
    setSelected(new Set());
    setDeclined(false);
    setMyPlaceIds(new Set());
    setSaveState('idle');
  }, []);

  const applyMyPlaceIds = useCallback((ids: number[] | undefined) => {
    const next = new Set(ids ?? []);
    setMyPlaceIds((prev) => (sameNumberSet(prev, next) ? prev : next));
  }, []);

  // 내 쓰기가 서버에 반영됐다는 응답의 seq 를 기록 — 그보다 먼저 계산된 결과는 그 부분을 못 덮는다.
  const ackDates = (res: { seq?: number; bootId?: string }) =>
    recordAck(seqRef.current, 'dates', res);
  const ackPlaces = (res: { seq?: number; bootId?: string }) =>
    recordAck(seqRef.current, 'places', res);
  const ackRoom = (res: { seq?: number; bootId?: string }) =>
    recordAck(seqRef.current, 'room', res);

  // 방장 조작(마감·확정·강퇴) 직후 서버 기준으로 방 상태를 다시 맞춘다. getRoom 으로
  // 방 전체를 갈아끼우면 순번 판단을 건너뛰어 낡은 값이 섞일 수 있어, 결과 조회를
  // 다른 경로와 같은 applyResults 로 반영한다(후보 날짜·제목은 이 조작으로 안 바뀐다).
  const syncRoomState = async () => {
    const r = await getResults(roomId);
    applyResults(r, placeGenRef.current);
  };

  // 결과/마감 동기화 — 폴링 fallback·복귀·내 변경 직후가 쓴다 (소켓 push 는 아래 onResults).
  const tick = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    const gen = placeGenRef.current;
    const token = clientTokenRef.current;
    const meSeq = ++meSeqRef.current;
    try {
      // 내 👍 는 공개 voters 로 역산할 수 없다(불참 중 보존분, 다른 기기에서 누른 것).
      // 그래서 입장한 사람은 /me 도 같이 받아 버튼 상태를 서버에 맞춘다.
      const [r, m] = await Promise.all([
        getResults(roomId),
        token
          ? getMe(roomId, token).catch(() => undefined)
          : Promise.resolve(undefined),
      ]);
      if (seq < appliedSeqRef.current) return; // 더 새 응답이 이미 반영됨
      appliedSeqRef.current = seq;
      const keepPlaces = applyResults(r, gen);
      if (meSeq === meSeqRef.current && token === clientTokenRef.current) {
        if (m === null) clearMe();
        else if (m && !keepPlaces) applyMyPlaceIds(m.placeIds);
      }
    } catch {
      /* silent */
    }
  }, [roomId, applyResults, applyMyPlaceIds, clearMe]);

  // 내 정보(/me)만 다시 — 소켓 push 가 "내 것도 바뀔 수 있음" 이라고 알린 때만 쓴다.
  const refreshMine = useCallback(async () => {
    const token = clientTokenRef.current;
    if (!token) return;
    const gen = placeGenRef.current;
    const meSeq = ++meSeqRef.current;
    try {
      const m = await getMe(roomId, token);
      if (meSeq !== meSeqRef.current || token !== clientTokenRef.current) return;
      if (!m) {
        clearMe(); // 방장이 내보냄 등 — 입장 전 화면으로
        return;
      }
      if (placeInflightRef.current > 0 || gen !== placeGenRef.current) return;
      applyMyPlaceIds(m.placeIds);
    } catch {
      /* silent — 다음 폴링이 맞춘다 */
    }
  }, [roomId, applyMyPlaceIds, clearMe]);

  // 첫 화면이 데이터 캐시(최대 30초 묵음)일 수 있다. 소켓이 방에 들어오면 서버가
  // 현재 결과를 이 탭에만 한 번 보내 주므로 그걸로 맞춘다(조회 왕복 없음, SSR 과
  // 소켓 사이에 생긴 변경도 포함). 소켓이 안 붙거나 늦으면 몇 초 뒤 직접 조회한다.
  useEffect(() => {
    const t = setTimeout(() => {
      if (!gotSnapshotRef.current) void tick();
    }, SNAPSHOT_FALLBACK_MS);
    return () => clearTimeout(t);
  }, [tick]);

  // 탭으로 돌아오면 즉시 맞춘다 (숨은 탭은 폴링을 쉰다 — 아래 폴링 effect).
  useEffect(() => {
    const onVisible = () => {
      if (document.hidden) return;
      setNow(Date.now()); // 숨은 동안 타이머가 밀렸을 수 있다
      void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [tick]);

  // 소켓 구독 — roomId 당 1회 join/leave (연결 토글마다 재구독하지 않게 폴링과 분리)
  // socket.io-client 는 첫 하이드레이션 번들에서 빼려고 동적 import 한다.
  // import 가 끝나기 전에 언마운트되면 아무것도 붙이지 않는다.
  useEffect(() => {
    let cancelled = false;
    let detach: (() => void) | null = null;
    void import('@/lib/socket').then(
      ({ getSocket, joinRoomChannel, leaveRoomChannel }) => {
        if (cancelled) return;
        const socket = getSocket();
        const onConnect = () => {
          // 재연결 — 서버가 재시작했으면 bootId 가 달라 순번 상태가 알아서 비워진다.
          // 같은 서버면 ack 를 지우지 않는다(안 그러면 늦게 도착한 옛 조회가 내 표를 되돌린다).
          liveRef.current = true;
          setLive(true);
          joinRoomChannel(roomId);
        };
        const onDisconnect = () => {
          liveRef.current = false;
          setLive(false);
        };
        const onResults = (payload?: {
          results?: RoomResults;
          refreshMe?: boolean;
        }) => {
          const r = payload?.results;
          // 옛 서버/옛 형식 — 신호만 온다. 예전처럼 직접 조회.
          if (!r || !Array.isArray(r.results)) {
            void tick();
            return;
          }
          gotSnapshotRef.current = true;
          // 서버가 변경 뒤에 계산해 보낸 값이다. 신선도는 seq 로 가린다(applyResults).
          applyResults(r, placeGenRef.current);
          // 내 정보(내 장소 👍)가 달라질 수 있는 변경일 때만 /me.
          if (payload?.refreshMe) void refreshMine();
        };
        const onDeadline = (payload: {
          deadline: string | null;
          seq?: number;
          bootId?: string;
        }) => {
          recordAck(seqRef.current, 'room', payload);
          setRoom((prev) => ({ ...prev, deadline: payload.deadline }));
          setNow(Date.now());
        };
        const onRegion = (payload: {
          region: RegionCode | null;
          seq?: number;
          bootId?: string;
        }) => {
          recordAck(seqRef.current, 'room', payload);
          // 방장이 지역을 켜고/끄면 열려있는 참여자 화면에도 날씨 카드 즉시 반영
          setRoom((prev) => ({ ...prev, region: payload.region }));
        };
        const onDeleted = () => {
          // 방이 어드민에 의해 삭제됨 — 홈으로 보낼지, 토스트로 알릴지. 일단 페이지 새로고침.
          window.location.reload();
        };
        const onConfirmed = (payload: {
          confirmedDateId: number | null;
          confirmedDate: string | null;
          seq?: number;
          bootId?: string;
        }) => {
          recordAck(seqRef.current, 'room', payload);
          // 방장이 확정/해제하면 열려있는 참여자 화면에 즉시 배너 반영.
          setRoom((prev) => ({
            ...prev,
            confirmedDateId: payload.confirmedDateId,
            confirmedDate: payload.confirmedDate,
            confirmedAt:
              payload.confirmedDateId != null ? new Date().toISOString() : null,
          }));
          setNow(Date.now());
        };

        if (socket.connected) onConnect();
        socket.on('connect', onConnect);
        socket.on('disconnect', onDisconnect);
        socket.on('room:results_updated', onResults);
        socket.on('room:deadline_updated', onDeadline);
        socket.on('room:region_updated', onRegion);
        socket.on('room:deleted', onDeleted);
        socket.on('room:confirmed', onConfirmed);

        detach = () => {
          socket.off('connect', onConnect);
          socket.off('disconnect', onDisconnect);
          socket.off('room:results_updated', onResults);
          socket.off('room:deadline_updated', onDeadline);
          socket.off('room:region_updated', onRegion);
          socket.off('room:deleted', onDeleted);
          socket.off('room:confirmed', onConfirmed);
          leaveRoomChannel(roomId);
        };
      },
    );
    return () => {
      cancelled = true;
      detach?.();
      liveRef.current = false;
    };
  }, [roomId, tick, applyResults, refreshMine]);

  // 폴링 — 소켓 살아있으면 30초 백업, 끊기면 4초
  useEffect(() => {
    const id = setInterval(
      () => {
        // 숨은 탭은 쉰다 — 돌아오면 visibilitychange 가 바로 한 번 맞춘다.
        if (document.hidden) return;
        void tick();
      },
      live ? POLL_INTERVAL_MS_WHEN_LIVE : POLL_INTERVAL_MS_DEFAULT,
    );
    return () => clearInterval(id);
  }, [live, tick]);

  // 언마운트 시 대기 중인 자동 저장 타이머 정리
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  // 마감 표시용 시계. 라벨(D-n / n시간 / n분)은 분 단위로만 바뀌므로 매초 전체
  // 화면을 다시 그리지 않고, 라벨이 바뀌는 경계(마지막 1시간은 매분)와 마감 순간
  // (잠금 전환)에만 깨운다.
  useEffect(() => {
    if (!room.deadline) return;
    const deadlineMs = new Date(room.deadline).getTime();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      const delay = nextDeadlineTickDelay(deadlineMs, Date.now());
      if (delay == null) return;
      timer = setTimeout(() => {
        setNow(Date.now());
        schedule();
      }, delay);
    };
    schedule();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [room.deadline]);

  const sortedResults = useMemo<DateResult[]>(() => {
    return [...room.results].sort((a, b) => {
      if (b.votes !== a.votes) return b.votes - a.votes;
      return a.date.localeCompare(b.date);
    });
  }, [room.results]);

  // 실시간 순위에 실제로 그릴 목록 — 0표 날짜는 뺀다.
  // 0표인데 회색 순위 배지("3위")가 붙으면 "아직 순위에 들어있다" 처럼 읽혀
  // 투표를 취소한 사람이 취소가 안 된 줄 안다. 후보 날짜 자체는 위 캘린더에
  // 그대로 보이므로 정보 손실은 없다. (winnerIds/maxVotes 계산은 sortedResults 유지)
  const rankedResults = useMemo<DateResult[]>(
    () => sortedResults.filter((r) => r.votes > 0),
    [sortedResults],
  );

  // 입장 폼에 보여줄 후보 날짜 (날짜순). 너무 길면 칩이 카드를 잡아먹어서 앞쪽만.
  // '외 N일' 을 누르면 전부 펼친다.
  const joinPreviewDates = useMemo(() => {
    const sorted = [...room.dates].sort((a, b) => a.date.localeCompare(b.date));
    return showAllJoinDates ? sorted : sorted.slice(0, JOIN_PREVIEW);
  }, [room.dates, showAllJoinDates]);
  const joinPreviewHidden = room.dates.length - joinPreviewDates.length;
  const togglePreselect = (id: number) =>
    setPreselected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // 사람별 뷰 — 참여자 → 그 사람이 가능 표시한 날짜들 (날짜별의 역집계).
  const byPerson = useMemo(() => {
    const map = new Map<
      number,
      { id: number; nickname: string; dates: { dateId: number; date: string }[] }
    >();
    for (const r of room.results) {
      for (const v of r.voters ?? []) {
        let p = map.get(v.id);
        if (!p) {
          p = { id: v.id, nickname: v.nickname, dates: [] };
          map.set(v.id, p);
        }
        p.dates.push({ dateId: r.dateId, date: r.date });
      }
    }
    const arr = [...map.values()];
    for (const p of arr) p.dates.sort((a, b) => a.date.localeCompare(b.date));
    arr.sort(
      (a, b) =>
        b.dates.length - a.dates.length || a.nickname.localeCompare(b.nickname),
    );
    return arr;
  }, [room.results]);

  const maxVotes = sortedResults.reduce((m, r) => Math.max(m, r.votes), 0);

  // 1위(들) — 동표면 공동 1위. 순위 트로피/하이라이트 + 마감 확정 카드 공용.
  const winnerIds = new Set<number>(
    maxVotes > 0
      ? sortedResults.filter((r) => r.votes === maxVotes).map((r) => r.dateId)
      : [],
  );
  // 마감(deadline)으로 잠긴 경우의 1위(들). 명시적 확정은 아래 confirmedResult 로 별도 처리.
  const winners =
    isLocked && !isConfirmed && maxVotes > 0
      ? sortedResults.filter((r) => r.votes === maxVotes)
      : [];
  // 방장이 명시적으로 확정한 날짜 (있으면 전용 확정 카드로 강조).
  const confirmedResult = isConfirmed
    ? (sortedResults.find((r) => r.dateId === room.confirmedDateId) ?? null)
    : null;
  // 현재 1위 (방장 확정 CTA 의 기본 대상).
  const leader = sortedResults.length > 0 ? sortedResults[0] : null;

  // 사람별 뷰 하단 — 아직 응답 안 한 참여자 수 (독촉용).
  // 불참자는 "응답함"이니 미응답에서 뺀다.
  const declinedList = room.declined ?? [];
  const nonVoterCount = Math.max(
    0,
    room.participantCount - byPerson.length - declinedList.length,
  );

  // 순위 전체 펼치기/접기 — 행마다 탭하지 않고 누가 어느 날짜에 됐는지 한 번에.
  const expandableIds = sortedResults
    .filter((r) => r.votes > 0)
    .map((r) => r.dateId);
  const allExpanded =
    expandableIds.length > 0 &&
    expandableIds.every((id) => expandedDates.has(id));
  const toggleAllExpanded = () =>
    setExpandedDates(allExpanded ? new Set() : new Set(expandableIds));

  const togglePerson = (id: number) =>
    setExpandedPersons((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggle = (id: number) => {
    if (isLocked || !clientToken) return;
    const next = new Set(selected);
    const adding = !next.has(id);
    if (adding) next.add(id);
    else next.delete(id);
    setSelected(next);

    // 낙관적 순위 반영 — 토글 즉시 막대가 움직이고, 확정값은 저장 후 서버 동기화로 교정
    if (me) {
      const mine = { id: me.participantId, nickname: me.nickname };
      setRoom((prev) => ({
        ...prev,
        results: prev.results.map((r) => {
          if (r.dateId !== id) return r;
          const others = (r.voters ?? []).filter((v) => v.id !== mine.id);
          const voters = adding ? [...others, mine] : others;
          return { ...r, voters, votes: voters.length };
        }),
      }));
    }
    scheduleSave(next);
  };

  const toggleExpanded = (dateId: number) =>
    setExpandedDates((prev) => {
      const next = new Set(prev);
      if (next.has(dateId)) next.delete(dateId);
      else next.add(dateId);
      return next;
    });

  // 토글 후 600ms 디바운스 자동 저장 — "저장 버튼 누르기" 단계 제거
  const scheduleSave = (dateIds: Set<number>) => {
    dirtyRef.current = true;
    setSaveState('pending');
    const seq = ++saveSeqRef.current;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => void saveVotes(dateIds, seq), 600);
  };

  async function saveVotes(dateIds: Set<number>, seq: number) {
    if (!clientToken) return;
    setSaveState('saving');
    setError(null);
    try {
      ackDates(
        await updateAvailabilities(roomId, clientToken, {
          dateIds: Array.from(dateIds),
        }),
      );
      // 저장 도중 새 토글이 예약됐으면(더 새 seq) 이 응답으로
      // '저장됨'을 표시하거나 서버 스냅샷으로 낙관적 표시를 덮지 않는다.
      if (seq !== saveSeqRef.current) return;
      dirtyRef.current = false;
      unsavedRef.current = false;
      setSaveState('saved');
    } catch (err) {
      if (seq !== saveSeqRef.current) return; // 이미 새 저장이 예약됨
      setSaveState('error');
      setError(extractMsg(err));
      // 내 선택은 화면에 남기되(다시 시도 버튼) 미저장으로 표시하고, 다른 사람 표·순위는
      // 다시 받는다. dirty 를 계속 잡고 있으면 push·폴링이 날짜 부분을 영영 건너뛴다.
      unsavedRef.current = true;
      dirtyRef.current = false;
      void tick();
      return;
    }
    // 저장은 이미 끝났다. 순위는 서버가 방금 변경을 소켓으로 보내 주니(내 탭 포함)
    // 따로 다시 조회하지 않는다. 다만 소켓이 끊겨 있거나, 저장하는 동안 도착한 push 를
    // 날짜 부분만 못 반영했다면 한 번 직접 맞춘다. 실패해도 "저장 실패" 로 바꾸지
    // 않는다 — 표는 서버에 있고 낙관적 표시가 이미 맞는 값이다.
    syncAfterOwnWrite();
  }

  // 내 변경(날짜 표·불참)이 서버에 반영된 뒤의 결과 동기화.
  // 소켓이 살아 있으면 서버 push 가 곧 오므로 조회를 생략한다.
  function syncAfterOwnWrite() {
    if (!liveRef.current || skippedDatesRef.current) {
      skippedDatesRef.current = false;
      void tick();
    }
  }

  // 사람 단위 불참 토글. 불참하면 고른 날짜는 서버가 비우므로 로컬도 비운다.
  async function toggleDecline(next: boolean) {
    if (!clientToken) return;
    if (next ? isLocked : !canUndecline) return;
    const prevSelected = selected; // 실패 롤백용 스냅샷
    dirtyRef.current = true; // 서버 확정 전 폴링이 낙관적 표시를 덮지 않게
    setDeclined(next);
    if (next) setSelected(new Set()); // 불참이면 가능 날짜 해제
    // 낙관적: 내 이름을 불참 목록에 넣거나/빼고, 내 표를 결과에서 즉시 제거
    if (me) {
      const mine = { id: me.participantId, nickname: me.nickname };
      setRoom((prev) => ({
        ...prev,
        declined: next
          ? [...(prev.declined ?? []).filter((v) => v.id !== mine.id), mine]
          : (prev.declined ?? []).filter((v) => v.id !== mine.id),
        results: next
          ? prev.results.map((r) => {
              const voters = (r.voters ?? []).filter((v) => v.id !== mine.id);
              return { ...r, voters, votes: voters.length };
            })
          : prev.results,
      }));
    }
    try {
      ackDates(await setDecline(roomId, clientToken, next));
      dirtyRef.current = false;
      syncAfterOwnWrite();
    } catch (err) {
      setError(extractMsg(err));
      // 롤백 — 낙관적으로 비운 선택까지 복원해야 이후 자동저장이
      // 빈 집합을 저장해 기존 표를 지우는 사고가 안 난다.
      setDeclined(!next);
      if (next) setSelected(prevSelected);
      dirtyRef.current = false;
      void tick(); // 서버 기준으로 결과/불참 목록 재동기화
    }
  }

  async function onJoin(e: React.FormEvent) {
    e.preventDefault();
    if (!nickname.trim()) {
      setNicknameError(true);
      nicknameInputRef.current?.focus();
      return;
    }
    if (usePin && !/^\d{4}$/.test(pin)) {
      setError('비밀번호는 숫자 4자리로 정해주세요.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // 방 만든 사람이 첫 입장 시 — localStorage 의 creator_token 같이 보내면
      // 백엔드가 이 participant 를 방 주인으로 link → 다른 기기 PIN 복원 시 회수.
      const localCreatorToken = creatorToken;
      const r = await joinRoom(roomId, {
        nickname: nickname.trim(),
        pin: usePin ? pin : undefined,
        creatorToken: localCreatorToken,
      });
      writeTokens(roomId, {
        clientToken: r.clientToken,
        // 백엔드가 link 했으면 응답에 같이 돌려준 creator_token 저장.
        // 첫 입장 시엔 이미 localStorage 에 있는 거랑 같음 (변화 없음).
        ...(r.creatorToken ? { creatorToken: r.creatorToken } : {}),
      });
      // 다음 방 진입 때 자동 채워주기
      window.localStorage.setItem('whenever_last_nickname', nickname.trim());
      // 미리 눌러 둔 날짜 — 그사이 방장이 지운 후보는 뺀다.
      const validIds = new Set(room.dates.map((d) => d.id));
      const picked = new Set([...preselected].filter((id) => validIds.has(id)));
      setClientToken(r.clientToken);
      setMe({
        participantId: r.participantId,
        nickname: r.nickname ?? nickname.trim(),
        dateIds: [...picked],
        declined: false,
      });
      setSelected(picked);
      setMyPlaceIds(new Set());
      setDeclined(false);
      setPreselected(new Set());
      if (picked.size > 0) {
        // 입장 = "이 날 돼요" — 들어가자마자 저장. 토큰 state 는 아직 반영 전이라 응답 토큰을 직접 쓴다.
        dirtyRef.current = true;
        setSaveState('saving');
        const seq = ++saveSeqRef.current;
        try {
          ackDates(
            await updateAvailabilities(roomId, r.clientToken, {
              dateIds: [...picked],
            }),
          );
          if (seq === saveSeqRef.current) {
            dirtyRef.current = false;
            unsavedRef.current = false;
            setSaveState('saved');
          }
        } catch (err) {
          // 선택은 화면에 남겨 둔다 — 아래 '다시 저장' 으로 재시도할 수 있다.
          if (seq === saveSeqRef.current) {
            setSaveState('error');
            setError(extractMsg(err));
            unsavedRef.current = true; // 서버 값으로 내 선택을 덮지 않게
            dirtyRef.current = false; // 다른 사람 표·순위는 계속 받는다
          }
        }
      }
      void tick(); // 참여자 수·순위 즉시 반영
    } catch (err) {
      setError(extractMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function onRecover(pin: string, nickname?: string) {
    setBusy(true);
    setModalError(null);
    try {
      const r = await recoverParticipant(roomId, { pin, nickname });
      writeTokens(roomId, {
        clientToken: r.clientToken,
        // 방 주인이 다른 기기에서 PIN 으로 복원 시 — creator_token 도 같이 와서
        // 그 기기에서도 방 종료 / 마감 수정 / 강퇴 가능.
        ...(r.creatorToken ? { creatorToken: r.creatorToken } : {}),
      });
      if (r.creatorToken) setCreatorToken(r.creatorToken);
      setClientToken(r.clientToken);
      setShowRecover(false);
      setRecoverNeedsNickname(false);
      const m = await getMe(roomId, r.clientToken);
      setMe(m);
      setSelected(new Set(m?.dateIds ?? []));
      setMyPlaceIds(new Set(m?.placeIds ?? []));
      setDeclined(m?.declined ?? false);
    } catch (err) {
      // 같은 PIN 충돌이면 닉네임 입력 모드로 전환 (모달 유지) — 모달 부제가 이유를 설명한다
      if (err instanceof ApiError && err.status === 409) {
        setRecoverNeedsNickname(true);
      } else {
        setModalError(recoverMsg(err));
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmKick() {
    if (!creatorToken || !kickTarget) return;
    setBusy(true);
    setModalError(null);
    try {
      await kickParticipant(roomId, creatorToken, kickTarget.id);
      setKickTarget(null);
      await syncRoomState();
    } catch (err) {
      setModalError(extractMsg(err));
    } finally {
      setBusy(false);
    }
  }

  // 방 화면에서 바로 재공유 — 단톡방 재전파 동선
  async function shareRoom() {
    const url = window.location.href;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: room.title, url });
        return;
      } catch {
        /* 공유 시트 취소 — 클립보드 fallback 으로 */
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      setError('링크 복사가 안 됐어요. 주소창에서 직접 복사해주세요.');
    }
  }

  // 단톡방에 붙여넣을 결과 요약 텍스트
  async function copyResults() {
    const lines = [`📊 ${room.title}`];
    sortedResults.slice(0, 3).forEach((r, i) => {
      if (r.votes === 0) return;
      lines.push(
        `${i === 0 ? '🏆 ' : ''}${i + 1}위 ${formatDateKR(r.date)} — ${r.votes}표`,
      );
    });
    const votedPlaces = places.filter((p) => p.votes > 0).slice(0, 3);
    if (votedPlaces.length > 0) {
      lines.push('', '📍 장소');
      votedPlaces.forEach((p, i) => lines.push(`${i + 1}위 ${p.name} — ${p.votes}표`));
    }
    lines.push(`참여 ${room.participantCount}명`, '', window.location.href.split('#')[0]);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setResultsCopied(true);
      setTimeout(() => setResultsCopied(false), 2000);
    } catch {
      setError('복사가 안 됐어요. 다시 시도해주세요.');
    }
  }

  // 확정 소식 알리기 — 방에 안 들어온 친구도 단톡방에서 바로 알게, "○/○로 확정!"
  // 문구를 만들어 공유(모바일 공유시트)하거나 클립보드에 복사한다.
  async function announceConfirmed() {
    if (!confirmedResult && !confirmedPlace) return;
    const url = window.location.href.split('#')[0];
    // 날짜·장소 중 정해진 것만 담는다. 장소 링크는 친구가 바로 지도를 열 수 있게.
    const what =
      confirmedResult && confirmedPlace
        ? '확정'
        : confirmedResult
          ? '날짜 확정'
          : '장소 확정';
    const lines = [`📅 ${room.title} ${what}!`];
    if (confirmedResult) lines.push(`👉 ${formatDateKR(confirmedResult.date)}`);
    if (confirmedPlace) {
      lines.push(`📍 ${confirmedPlace.name}`);
      const href = safeHref(confirmedPlace.url);
      if (href) lines.push(href);
    }
    lines.push('아직 못 본 친구들 확인해요');
    const text = lines.join('\n');
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: room.title, text, url });
        return;
      } catch {
        /* 공유 시트 취소 — 클립보드 fallback */
      }
    }
    try {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      setAnnounceCopied(true);
      setTimeout(() => setAnnounceCopied(false), 2000);
    } catch {
      setError('복사가 안 됐어요. 다시 시도해주세요.');
    }
  }

  async function onSaveDeadline(value: string | null) {
    if (!creatorToken) return;
    setBusy(true);
    setModalError(null);
    try {
      const r = await updateDeadline(roomId, creatorToken, { deadline: value });
      ackRoom(r);
      setRoom((prev) => ({ ...prev, deadline: r.deadline }));
      setNow(Date.now());
      setShowDeadlineModal(false);
      // 마감일 바뀐 직후 결과/방 정보 동기화
      await syncRoomState();
    } catch (err) {
      setModalError(extractMsg(err));
    } finally {
      setBusy(false);
    }
  }

  // 모임 확정 — 방장이 후보 중 하나를 최종 날짜로. 확정 즉시 투표 잠금.
  async function onConfirm() {
    if (!creatorToken || !confirmTarget) return;
    setBusy(true);
    setModalError(null);
    try {
      ackRoom(await confirmDate(roomId, creatorToken, confirmTarget.dateId));
      setConfirmTarget(null);
      await syncRoomState();
      setNow(Date.now());
    } catch (err) {
      setModalError(extractMsg(err));
    } finally {
      setBusy(false);
    }
  }

  // 확정 해제 — 투표를 다시 연다.
  async function onUnconfirm() {
    if (!creatorToken) return;
    setBusy(true);
    setModalError(null);
    try {
      ackRoom(await unconfirmDate(roomId, creatorToken));
      setShowUnconfirm(false);
      await syncRoomState();
      setNow(Date.now());
    } catch (err) {
      setModalError(extractMsg(err));
    } finally {
      setBusy(false);
    }
  }

  // ─── 장소 투표 ───────────────────────────────────────────
  // 장소 변경 후 서버 기준으로 다시 맞춘다. tick 이 순번·세대 검사를 하므로
  // 여기서 따로 경쟁을 막을 필요가 없다 (변경 세대는 호출 전에 올려 둔다).
  const syncPlaces = () => tick();

  async function onAddPlace(input: PlaceInput): Promise<string | null> {
    if (!clientToken) return '먼저 이름을 적고 들어와 주세요.';
    placeGenRef.current += 1;
    try {
      const added = await addPlace(roomId, clientToken, {
        name: input.name.trim(),
        url: input.url.trim() || null,
        memo: input.memo.trim() || null,
      });
      ackPlaces(added);
      const { placeId } = added;
      // 서버가 올린 사람 👍 를 같이 켠다 — 로컬도 맞춘다.
      setMyPlaceIds((prev) => new Set(prev).add(placeId));
      await syncPlaces();
      return null;
    } catch (err) {
      return placeMsg(err);
    }
  }

  async function onEditPlace(
    placeId: number,
    input: PlaceInput,
  ): Promise<string | null> {
    placeGenRef.current += 1;
    try {
      ackPlaces(
        await updatePlace(
          roomId,
          placeId,
          { clientToken, creatorToken },
          {
            name: input.name.trim(),
            url: input.url.trim() || null,
            memo: input.memo.trim() || null,
          },
        ),
      );
      await syncPlaces();
      return null;
    } catch (err) {
      return placeMsg(err);
    }
  }

  function onTogglePlaceVote(placeId: number) {
    if (!clientToken || !me || placeLocked || declined) return;
    const on = !myPlaceIds.has(placeId);
    placeGenRef.current += 1;
    const mine = { id: me.participantId, nickname: me.nickname };
    // 낙관적 반영 — 버튼·표수·이름이 즉시 바뀐다.
    setMyPlaceIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(placeId);
      else next.delete(placeId);
      return next;
    });
    setRoom((prev) => ({
      ...prev,
      places: (prev.places ?? []).map((p) => {
        if (p.placeId !== placeId) return p;
        const others = p.voters.filter((v) => v.id !== mine.id);
        const voters = on ? [...others, mine] : others;
        return { ...p, voters, votes: voters.length };
      }),
    }));
    placeInflightRef.current += 1;
    const token = clientToken;
    const prevOp = placeChainRef.current.get(placeId) ?? Promise.resolve();
    const op = prevOp
      .catch(() => {})
      .then(async () => ackPlaces(await setPlaceVote(roomId, token, placeId, on)))
      .catch((err: unknown) => {
        // 복구는 따로 /me 를 부르지 않는다 — 그 응답이 뒤이은 성공보다 늦게 오면
        // 최신 선택을 덮는다. 요청이 전부 끝난 뒤의 syncPlaces(tick) 가 서버 기준으로
        // 목록과 내 👍 를 함께 맞춘다.
        setError(placeMsg(err));
      })
      .finally(() => {
        placeInflightRef.current -= 1;
        if (placeChainRef.current.get(placeId) === op) {
          placeChainRef.current.delete(placeId);
        }
        if (placeInflightRef.current === 0) void syncPlaces();
      });
    placeChainRef.current.set(placeId, op);
  }

  async function onDeletePlace() {
    if (!placeDeleteTarget) return;
    placeGenRef.current += 1;
    setBusy(true);
    setModalError(null);
    try {
      ackPlaces(
        await deletePlace(roomId, placeDeleteTarget.placeId, {
          clientToken,
          creatorToken,
        }),
      );
      setMyPlaceIds((prev) => {
        const next = new Set(prev);
        next.delete(placeDeleteTarget.placeId);
        return next;
      });
      setPlaceDeleteTarget(null);
      await syncPlaces();
    } catch (err) {
      setModalError(placeMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function onConfirmPlace() {
    if (!creatorToken || !placeConfirmTarget) return;
    placeGenRef.current += 1;
    setBusy(true);
    setModalError(null);
    try {
      ackPlaces(
        await confirmPlace(roomId, creatorToken, placeConfirmTarget.placeId),
      );
      setPlaceConfirmTarget(null);
      await syncPlaces();
    } catch (err) {
      setModalError(placeMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function onUnconfirmPlace() {
    if (!creatorToken) return;
    placeGenRef.current += 1;
    setBusy(true);
    setModalError(null);
    try {
      ackPlaces(await unconfirmPlace(roomId, creatorToken));
      setShowPlaceUnconfirm(false);
      await syncPlaces();
    } catch (err) {
      setModalError(placeMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function onSaveRegion(value: RegionCode | null) {
    if (!creatorToken) return;
    setBusy(true);
    setRegionError(null);
    try {
      const r = await updateRegion(roomId, creatorToken, value);
      ackRoom(r);
      setRoom((prev) => ({ ...prev, region: r.region }));
    } catch {
      // 셀렉트는 room.region(서버값) 기준 controlled 라 실패 시 자동으로 되돌아간다
      setRegionError('지역 저장이 안 됐어요. 잠시 후 다시 시도해주세요.');
    } finally {
      setBusy(false);
    }
  }

  // 방 종료 = 지금 즉시 마감(deadline=now). 기존 잠금 로직 재사용 → 투표 차단 + 확정 카드.
  // 모달 통합 후엔 closeRoomFromModal 이 모달도 같이 닫음.
  async function closeRoomFromModal() {
    if (!creatorToken) return;
    setBusy(true);
    setModalError(null);
    try {
      const r = await updateDeadline(roomId, creatorToken, {
        deadline: new Date().toISOString(),
      });
      ackRoom(r);
      setRoom((prev) => ({ ...prev, deadline: r.deadline }));
      setNow(Date.now());
      setShowDeadlineModal(false);
    } catch (err) {
      setModalError(extractMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col px-5 pb-32 pt-6 sm:pt-10">
      <header className="mb-4">
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-2xl font-bold tracking-tight">{room.title}</h1>
          <div className="flex shrink-0 items-center gap-1.5">
            {isCreator && (
              <button
                type="button"
                onClick={() => setShowDeadlineModal(true)}
                className="press inline-flex h-9 items-center gap-1 rounded-full bg-zinc-100 px-3.5 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                aria-label="방 관리 — 마감일 수정 / 종료"
              >
                ⚙️ 방 관리
              </button>
            )}
            <button
              type="button"
              onClick={() => void shareRoom()}
              className="press inline-flex h-9 items-center gap-1 rounded-full bg-zinc-100 px-3.5 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            >
              {linkCopied ? '복사됨 ✓' : '🔗 링크 복사'}
            </button>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-zinc-500 dark:text-zinc-400">
          <span className="inline-flex items-center gap-1">
            <span
              aria-hidden
              className={`inline-block h-1.5 w-1.5 rounded-full ${
                live ? 'bg-emerald-500' : 'bg-zinc-400'
              }`}
            />
            <span className="text-xs">{live ? 'LIVE' : 'polling'}</span>
          </span>
          {room.createdBy && (
            <>
              <span aria-hidden>·</span>
              <span>by {room.createdBy}</span>
            </>
          )}
          <span aria-hidden>·</span>
          <span>참여자 {room.participantCount}명</span>
          <span aria-hidden>·</span>
          {/* 장소 투표는 날짜 아래에 있어 스크롤해야 보인다 — 있다는 걸 위에서 알린다 */}
          {placesSupported && (
          <a
            href="#places"
            className="press underline underline-offset-2 hover:text-zinc-700 dark:hover:text-zinc-300"
          >
            {confirmedPlace
              ? `📍 ${confirmedPlace.name}`
              : places.length > 0
                ? `📍 장소 후보 ${places.length}곳`
                : '📍 장소 정하기'}
          </a>
          )}
          {placesSupported && <span aria-hidden>·</span>}
          {/* ISR(30s) HTML 과 클라이언트 시각이 분 단위로 어긋날 수 있어 경고 억제 */}
          <span suppressHydrationWarning>
            <DeadlineLabel deadline={room.deadline} now={now} />
          </span>
        </div>
      </header>

      {confirmedResult && (
        <section className="fade-up mt-4 rounded-2xl border border-amber-300 bg-white p-5 ring-1 ring-amber-200/60 dark:border-amber-700 dark:bg-zinc-900 dark:ring-amber-900/60">
          <span className="inline-flex h-9 items-center gap-1.5 rounded-full bg-amber-500 px-3.5 text-xs font-semibold text-white shadow-sm dark:bg-amber-600">
            <CrownIcon className="h-3.5 w-3.5" />
            모임 확정!
          </span>
          <button
            type="button"
            onClick={() => setWinnerVoterDateId(confirmedResult.dateId)}
            aria-label={`${formatDateKR(confirmedResult.date)} 가능한 친구 보기`}
            className="press mt-3 flex h-20 w-full items-center justify-center rounded-2xl bg-amber-500 px-4 text-2xl font-bold text-white shadow-sm hover:bg-amber-600 hover:shadow-md sm:h-24 sm:text-3xl dark:bg-amber-600 dark:hover:bg-amber-500"
          >
            {formatDateKR(confirmedResult.date)}
          </button>
          {confirmedPlace ? (
            <p className="mt-2 break-words text-sm text-zinc-700 dark:text-zinc-300">
              📍 <span className="font-semibold">{confirmedPlace.name}</span>
              <span className="text-zinc-500 dark:text-zinc-400"> 에서 모여요!</span>
            </p>
          ) : (
            <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
              이 날로 모여요!{' '}
              <a href="#places" className="underline underline-offset-2">
                장소는 아래에서 같이 골라요
              </a>{' '}
              🙂
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            {/* 주 액션 — 방에 안 들어온 친구도 알게 단톡방에 확정 소식 뿌리기 */}
            <button
              type="button"
              onClick={() => void announceConfirmed()}
              className="press inline-flex h-10 items-center gap-1.5 rounded-full bg-zinc-900 px-4 text-sm font-medium text-white dark:bg-white dark:text-zinc-900"
            >
              {announceCopied ? '복사됨 ✓' : '📢 단톡방에 확정 알리기'}
            </button>
            <a
              href={`${apiBaseUrl}/rooms/${roomId}/winner.ics`}
              className="press inline-flex h-10 items-center gap-1.5 rounded-full bg-zinc-100 px-4 text-sm font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            >
              📅 캘린더에 담기
            </a>
            <button
              type="button"
              onClick={() => void copyResults()}
              className="press inline-flex h-10 items-center gap-1.5 rounded-full bg-zinc-100 px-4 text-sm font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            >
              {resultsCopied ? '복사됨 ✓' : '결과 복사'}
            </button>
          </div>
          {isCreator && (
            <button
              type="button"
              onClick={() => setShowUnconfirm(true)}
              className="press mt-3 text-xs text-zinc-500 underline underline-offset-2 hover:text-zinc-700 dark:hover:text-zinc-300"
            >
              확정 해제 (다시 투표 열기)
            </button>
          )}
        </section>
      )}

      {winners.length > 0 && (
        <section className="fade-up mt-4 rounded-2xl border border-amber-300 bg-white p-5 ring-1 ring-amber-200/60 dark:border-amber-700 dark:bg-zinc-900 dark:ring-amber-900/60">
          <span className="inline-flex h-9 items-center gap-1.5 rounded-full bg-amber-500 px-3.5 text-xs font-semibold text-white shadow-sm dark:bg-amber-600">
            <CrownIcon className="h-3.5 w-3.5" />
            투표 마감 — {winners.length > 1 ? '공동 1위!' : '날짜 확정!'}
          </span>
          {/* 확정 칩 grid — 단일은 full width + 큰 임팩트, 다중은 균형. 6개 까지, 나머지는 더보기.
              그라데이션 → 단색 amber-500. 축하는 여기(진짜 확정된 뒤) 한 곳에만 남긴다. */}
          {(() => {
            const visibleWinners = showAllWinners
              ? winners
              : winners.slice(0, WINNERS_PREVIEW);
            const hidden = winners.length - WINNERS_PREVIEW;
            return (
              <>
                <div
                  className={`mt-3 grid gap-2 ${
                    winners.length === 1
                      ? 'grid-cols-1'
                      : winners.length === 2
                        ? 'grid-cols-2'
                        : 'grid-cols-2 sm:grid-cols-3'
                  }`}
                >
                  {visibleWinners.map((w) => (
                    <button
                      key={w.dateId}
                      type="button"
                      onClick={() => setWinnerVoterDateId(w.dateId)}
                      aria-label={`${formatDateKR(w.date)} 가능한 친구 보기`}
                      className={`press flex items-center justify-center rounded-2xl bg-amber-500 px-4 font-bold text-white shadow-sm transition-shadow hover:bg-amber-600 hover:shadow-md dark:bg-amber-600 dark:hover:bg-amber-500 ${
                        winners.length === 1
                          ? 'h-20 text-2xl sm:h-24 sm:text-3xl'
                          : 'h-16 text-xl sm:text-2xl'
                      }`}
                    >
                      {formatDateKR(w.date)}
                    </button>
                  ))}
                </div>
                {hidden > 0 && (
                  <div className="mt-3 flex justify-center">
                    <button
                      type="button"
                      onClick={() => setShowAllWinners((v) => !v)}
                      aria-expanded={showAllWinners}
                      className="press inline-flex h-9 items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-4 text-xs font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-950/60"
                    >
                      <span>
                        {showAllWinners ? '접기' : `더 보기 (+${hidden})`}
                      </span>
                      <span
                        aria-hidden
                        className={`text-[10px] transition-transform ${
                          showAllWinners ? 'rotate-180' : ''
                        }`}
                      >
                        ▾
                      </span>
                    </button>
                  </div>
                )}
              </>
            );
          })()}
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {winners[0].votes}표
            {winners.length > 1 ? ` · ${winners.length}일 동률` : ''} · 참여자{' '}
            {room.participantCount}명
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <a
              href={`${apiBaseUrl}/rooms/${roomId}/winner.ics`}
              className="press inline-flex h-10 items-center gap-1.5 rounded-full bg-zinc-900 px-4 text-sm font-medium text-white dark:bg-white dark:text-zinc-900"
            >
              📅 캘린더에 담기
            </a>
            <button
              type="button"
              onClick={() => void copyResults()}
              className="press inline-flex h-10 items-center gap-1.5 rounded-full bg-zinc-100 px-4 text-sm font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            >
              {resultsCopied ? '복사됨 ✓' : '결과 복사'}
            </button>
            <a
              href={`/rooms/${roomId}/opengraph-image`}
              download={`${room.title}-결과.png`}
              className="press inline-flex h-10 items-center gap-1.5 rounded-full bg-zinc-100 px-4 text-sm font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            >
              📥 이미지 저장
            </a>
          </div>
        </section>
      )}

      <WeatherStrip roomId={roomId} region={room.region} />

      {meLoading ? (
        /* 재방문 참여자 — 내 표 로드 중 가입 폼이 깜빡 보이지 않게 스켈레톤 */
        <section className="mt-4 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex animate-pulse flex-col gap-3">
            <div className="h-5 w-44 rounded bg-zinc-100 dark:bg-zinc-800" />
            <div className="h-12 rounded-xl bg-zinc-100 dark:bg-zinc-800" />
            <div className="h-12 rounded-xl bg-zinc-100 dark:bg-zinc-800" />
          </div>
        </section>
      ) : !clientToken && allLocked ? (
        /* 마감·확정된 방에 뒤늦게 들어온 친구.
           백엔드 join() 엔 마감 가드가 없어 입장 자체는 되지만 투표는 423 으로 막힌다.
           그래서 닉네임부터 받으면 "골라주세요" 라고 해놓고 못 고르게 하는 꼴이 된다.
           위 확정/마감 카드와 아래 순위가 이미 결과를 말해주므로 입장 폼은 걷어낸다. */
        <section className="fade-up mt-4 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-base font-semibold">
            {deadlinePassed ? '투표가 마감된 모임이에요' : '날짜·장소가 확정된 모임이에요'}
          </h2>
          <p className="mt-1 text-sm text-zinc-500">
            {deadlinePassed
              ? '투표는 끝났어요. 결과는 아래에서 볼 수 있어요.'
              : '투표는 끝났어요. 정해진 날짜와 장소는 위에서 볼 수 있어요.'}
          </p>
          <button
            type="button"
            onClick={() => setShowRecover(true)}
            className="press mt-3 text-xs text-zinc-500 underline underline-offset-2 hover:text-zinc-700 dark:hover:text-zinc-300"
          >
            전에 다른 폰에서 투표했어요
          </button>
        </section>
      ) : !clientToken ? (
        <section className="fade-up mt-4 rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-base font-semibold">반가워요 👋</h2>
          <p className="mt-1 text-sm text-zinc-500">
            친구들이 당신을 뭐라고 부를까요?
          </p>
          {isCreator ? (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-3 py-1 text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              <span aria-hidden>👑</span>
              방 만든 분이죠? 비밀번호 4자리를 정해두면 다른 폰에서도 이 방을 관리할 수 있어요
            </p>
          ) : (
            <p className="mt-2 text-xs text-zinc-500">
              ✨ 지금 이 폰에선 다음에 다시 와도 투표한 게 그대로 있어요.
            </p>
          )}
          {room.participantCount > 0 && (
            <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              <span aria-hidden>✨</span>
              이미 {room.participantCount}명이 답했어요
            </p>
          )}
          {/* 입장 전 후보 날짜 미리보기 — 뭘 고르는 모임인지 모르는 채로
              닉네임부터 적게 하면 이탈한다. 아무도 아직 투표 안 한 방에선
              아래 '실시간 순위'가 비어 있어 여기가 유일한 단서다. */}
          {isLocked && (
            <p className="mt-3 rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              날짜는 정해졌어요! 장소는 아직 같이 고를 수 있어요.
            </p>
          )}
          {!isLocked && joinPreviewDates.length > 0 && (
            <div className="mt-3">
              <p className="text-xs text-zinc-500">
                {preselected.size > 0
                  ? `✓ ${preselected.size}일 골랐어요 · 들어가면 바로 저장돼요`
                  : '되는 날을 눌러 두면 들어갈 때 같이 저장돼요'}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {joinPreviewDates.map((d) => {
                  const on = preselected.has(d.id);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => togglePreselect(d.id)}
                      className={
                        on
                          ? 'press inline-flex h-9 items-center rounded-full border border-emerald-500 bg-emerald-50 px-3 text-xs font-medium text-emerald-700 dark:border-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : 'press inline-flex h-9 items-center rounded-full border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-500'
                      }
                    >
                      {on && <span aria-hidden className="mr-1">✓</span>}
                      {formatDateKR(d.date)}
                    </button>
                  );
                })}
                {joinPreviewHidden > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAllJoinDates(true)}
                    className="press inline-flex h-9 items-center rounded-full bg-zinc-100 px-3 text-xs font-medium text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
                  >
                    외 {joinPreviewHidden}일 더 보기
                  </button>
                )}
                {showAllJoinDates && room.dates.length > JOIN_PREVIEW && (
                  <button
                    type="button"
                    onClick={() => setShowAllJoinDates(false)}
                    className="press inline-flex h-9 items-center rounded-full bg-zinc-100 px-3 text-xs font-medium text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
                  >
                    접기
                  </button>
                )}
              </div>
            </div>
          )}
          <form onSubmit={onJoin} className="mt-4 flex flex-col gap-3">
            <input
              ref={nicknameInputRef}
              type="text"
              value={nickname}
              onChange={(e) => {
                setNickname(e.target.value);
                if (nicknameError) setNicknameError(false);
              }}
              placeholder="예: 민철"
              maxLength={20}
              aria-invalid={nicknameError}
              aria-describedby={nicknameError ? 'nickname-error' : undefined}
              className={`h-12 rounded-xl border bg-white px-4 text-base outline-none focus:border-zinc-900 dark:bg-zinc-950 dark:focus:border-zinc-100 ${
                nicknameError ? 'border-rose-400 dark:border-rose-500' : 'border-zinc-200 dark:border-zinc-800'
              }`}
            />
            {nicknameError && (
              <p id="nickname-error" role="alert" className="-mt-1 text-xs text-rose-600 dark:text-rose-400">
                닉네임을 먼저 적어주세요
              </p>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={usePin}
                onChange={(e) => setUsePin(e.target.checked)}
                className="h-5 w-5 rounded border-zinc-300"
              />
              비밀번호 4자리 정하기 (다른 폰에서도 이어서 투표하려면)
            </label>
            <p className="-mt-1 ml-7 text-[11px] leading-5 text-zinc-400">
              이 폰에선 자동 저장 ✓ &nbsp;·&nbsp; 다른 폰에선 비밀번호로 불러오기
            </p>
            {usePin && (
              <input
                type="text"
                inputMode="numeric"
                pattern="\d{4}"
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="0000"
                className="h-12 w-32 rounded-xl border border-zinc-200 bg-white px-4 text-base tracking-widest outline-none focus:border-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:focus:border-zinc-100"
              />
            )}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowRecover(true)}
                className="text-xs text-zinc-500 underline underline-offset-2 hover:text-zinc-700 dark:hover:text-zinc-300"
              >
                전에 다른 폰에서 투표했어요
              </button>
              <button
                type="submit"
                disabled={busy || (usePin && pin.length !== 4)}
                className="press h-12 rounded-xl bg-zinc-900 px-5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:bg-zinc-300 dark:bg-white dark:text-zinc-900 dark:disabled:bg-zinc-700 dark:disabled:text-zinc-500"
              >
                들어가기
              </button>
            </div>
          </form>
        </section>
      ) : (
        <section className="mt-4 fade-up">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">가능한 날짜를 골라주세요</h2>
            <span className="flex items-center gap-1">
              {me && (
                <span className="inline-flex items-center gap-1 rounded-full bg-zinc-900 px-2 py-0.5 text-xs font-medium text-white dark:bg-white dark:text-zinc-900">
                  <span aria-hidden>·</span>
                  {me.nickname}
                </span>
              )}
              {!declined && room.dates.length > 0 && (
                <FoldToggle
                  open={calOpen}
                  onToggle={() => setCalOpen(!calOpen)}
                  label="투표 달력"
                />
              )}
            </span>
          </div>
          {isLocked && (
            <p className="mt-2 rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              {isConfirmed
                ? '이 모임은 날짜가 확정됐어요. 결과만 확인할 수 있어요.'
                : '투표가 마감되었습니다. 결과만 확인할 수 있어요.'}
            </p>
          )}
          {declined ? (
            // 불참 상태 — 캘린더 대신 안내 + 다시 참여 버튼
            <div className="mt-3 rounded-2xl border border-rose-200 bg-rose-50 p-5 text-center dark:border-rose-900 dark:bg-rose-950/40">
              <p className="text-sm font-medium text-rose-700 dark:text-rose-300">
                🙅 이번 모임엔 참석이 어렵다고 표시했어요.
              </p>
              <button
                type="button"
                onClick={() => void toggleDecline(false)}
                disabled={!canUndecline}
                className="press mt-3 inline-flex h-10 items-center rounded-full bg-white px-4 text-sm font-medium text-zinc-700 shadow-sm disabled:opacity-50 dark:bg-zinc-900 dark:text-zinc-200"
              >
                다시 참여할래요
              </button>
            </div>
          ) : !calOpen ? (
            // 접힌 달력 — 내가 고른 날만 한 줄 요약. 누르면 펼친다.
            <button
              type="button"
              onClick={() => setCalOpen(true)}
              className="press mt-3 flex w-full flex-col gap-2 rounded-2xl border border-zinc-200 bg-white p-4 text-left dark:border-zinc-800 dark:bg-zinc-900"
            >
              <span className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                {selected.size > 0
                  ? `✓ ${selected.size}일 골랐어요`
                  : isLocked
                    ? '고른 날짜가 없어요'
                    : '아직 안 골랐어요 — 눌러서 골라요'}
              </span>
              {selected.size > 0 && (
                <span className="flex flex-wrap gap-1.5">
                  {room.dates
                    .filter((d) => selected.has(d.id))
                    .sort((a, b) => a.date.localeCompare(b.date))
                    .slice(0, 8)
                    .map((d) => (
                      <span
                        key={d.id}
                        className="inline-flex h-9 items-center rounded-full bg-emerald-50 px-2.5 text-xs font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                      >
                        {formatDateKR(d.date)}
                      </span>
                    ))}
                  {selected.size > 8 && (
                    <span className="inline-flex h-9 items-center rounded-full bg-zinc-100 px-2.5 text-xs text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                      외 {selected.size - 8}일
                    </span>
                  )}
                </span>
              )}
            </button>
          ) : (
            <>
              <DateAvailabilityPicker
                candidates={room.dates}
                selectedIds={selected}
                onToggle={toggle}
                onBulkSet={(ids) => {
                  if (isLocked || !clientToken) return;
                  const next = new Set(ids);
                  setSelected(next);
                  scheduleSave(next);
                }}
                disabled={isLocked}
              />
              {!isLocked && (
                <div className="mt-3 flex justify-center">
                  <button
                    type="button"
                    onClick={() => void toggleDecline(true)}
                    className="press text-xs font-medium text-zinc-500 underline underline-offset-2 hover:text-rose-600 dark:hover:text-rose-400"
                  >
                    이번엔 참석이 어려워요 (불참)
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {isCreator && !isConfirmed && !isLocked && leader && leader.votes > 0 && (
        <section className="fade-up mt-6 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                이 날로 모임 정할까요?
              </p>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                현재 1위{' '}
                <span className="font-medium text-zinc-700 dark:text-zinc-300">
                  {formatDateKR(leader.date)}
                </span>{' '}
                · {leader.votes}표
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                setConfirmTarget({ dateId: leader.dateId, date: leader.date })
              }
              className="press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-amber-500 px-4 text-sm font-semibold text-white hover:bg-amber-600 dark:bg-amber-600 dark:hover:bg-amber-500"
            >
              <CrownIcon className="h-4 w-4" />이 날로 확정하기
            </button>
          </div>
          <p className="mt-2 text-[11px] text-zinc-400">
            다른 날로 정하려면 아래 순위에서 날짜를 펼쳐 &lsquo;이 날로 확정&rsquo; 을
            눌러요.
          </p>
        </section>
      )}


      <section className="mt-8">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h2 className="text-base font-semibold">
            {view === 'date' ? '실시간 순위' : '참여자별 가능 날짜'}
          </h2>
          {sortedResults.length > 0 && sortedResults[0].votes > 0 && (
            <div className="flex items-center gap-3">
              {view === 'date' && (
                <button
                  type="button"
                  onClick={toggleAllExpanded}
                  className="press text-xs text-zinc-500 underline underline-offset-2 hover:text-zinc-700 dark:hover:text-zinc-300"
                >
                  {allExpanded ? '전체 접기' : '전체 펼치기'}
                </button>
              )}
              <button
                type="button"
                onClick={() => void copyResults()}
                className="press text-xs text-zinc-500 underline underline-offset-2 hover:text-zinc-700 dark:hover:text-zinc-300"
              >
                {resultsCopied ? '복사됨 ✓' : '결과 복사'}
              </button>
              <a
                href={`${apiBaseUrl}/rooms/${roomId}/winner.ics`}
                className="press text-xs text-zinc-500 underline underline-offset-2 hover:text-zinc-700 dark:hover:text-zinc-300"
              >
                1위 캘린더에 담기 (.ics)
              </a>
            </div>
          )}
        </div>
        {rankedResults.length > 0 && (
          <div className="mt-3 inline-flex rounded-full border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
            <button
              type="button"
              onClick={() => setView('date')}
              className={`press h-8 rounded-full px-3.5 text-xs font-medium transition-colors ${
                view === 'date'
                  ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
                  : 'text-zinc-500 dark:text-zinc-400'
              }`}
            >
              날짜별
            </button>
            <button
              type="button"
              onClick={() => setView('person')}
              className={`press h-8 rounded-full px-3.5 text-xs font-medium transition-colors ${
                view === 'person'
                  ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
                  : 'text-zinc-500 dark:text-zinc-400'
              }`}
            >
              사람별
            </button>
          </div>
        )}
        {rankedResults.length === 0 ? (
          <EmptyState emoji="🌱" message="아직 첫 표를 기다리는 중이에요" />
        ) : view === 'person' ? (
          <PersonList
            people={byPerson}
            mePid={me?.participantId}
            expanded={expandedPersons}
            onToggle={togglePerson}
            preview={PERSON_PREVIEW}
            nonVoterCount={nonVoterCount}
          />
        ) : (
          <RankList
            results={rankedResults}
            maxVotes={maxVotes}
            winnerIds={winnerIds}
            expandedDates={expandedDates}
            onToggleExpanded={toggleExpanded}
            selected={selected}
            hasToken={!!clientToken}
            // 잠금/확정되면 강퇴 숨김 — 강퇴는 표수를 바꿔 확정 결과를 흔든다.
            isCreator={isCreator && !isLocked}
            onKick={(id, nickname) => setKickTarget({ id, nickname })}
            showAll={showAllResults}
            onToggleShowAll={() => setShowAllResults((v) => !v)}
            preview={RESULTS_PREVIEW}
            onConfirm={
              isCreator && !isLocked
                ? (dateId, date) => setConfirmTarget({ dateId, date })
                : undefined
            }
          />
        )}
        {/* 미투표자 넛지 — 조용한 숫자를 행동(재공유)으로. 마감/확정 전에만. */}
        {nonVoterCount > 0 && !isLocked && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900">
            <p className="text-xs text-zinc-600 dark:text-zinc-300">
              아직{' '}
              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                {nonVoterCount}명
              </span>
              이 안 골랐어요
            </p>
            <button
              type="button"
              onClick={() => void shareRoom()}
              className="press inline-flex h-9 shrink-0 items-center gap-1 rounded-full bg-zinc-900 px-3.5 text-xs font-medium text-white dark:bg-white dark:text-zinc-900"
            >
              {linkCopied ? '복사됨 ✓' : '🔗 안 고른 친구 재촉하기'}
            </button>
          </div>
        )}
        {declinedList.length > 0 && (
          <div className="mt-3 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <span className="font-medium text-rose-600 dark:text-rose-400">
                🙅 이번 모임 불참 {declinedList.length}명
              </span>
              <span className="text-zinc-500 dark:text-zinc-400">
                {declinedList.map((v) => v.nickname).join(' · ')}
              </span>
            </p>
          </div>
        )}
      </section>

      {/* 장소는 날짜 순위 아래 — 날짜 흐름(고르기 → 순위)이 중간에 끊기지 않게.
          위쪽 헤더 링크·하단 바 "장소도 골라요" 가 여기로 데려온다. */}
      {placesSupported && (
      <PlaceSection
        places={places}
        confirmedPlaceId={confirmedPlaceId}
        myPlaceIds={myPlaceIds}
        meId={me?.participantId ?? null}
        joined={!!clientToken && !!me}
        declined={declined}
        locked={placeLocked}
        deadlinePassed={deadlinePassed}
        isCreator={isCreator}
        onAdd={onAddPlace}
        onEdit={onEditPlace}
        onToggleVote={onTogglePlaceVote}
        onDelete={(p) => setPlaceDeleteTarget(p)}
        onConfirm={(p) => setPlaceConfirmTarget(p)}
        onUnconfirm={() => setShowPlaceUnconfirm(true)}
        onAnnounce={() => void announceConfirmed()}
        announceCopied={announceCopied}
        onShare={() => void shareRoom()}
        linkCopied={linkCopied}
      />
      )}

      {error && (
        <p
          role="alert"
          aria-live="assertive"
          className="mt-4 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-950/40 dark:text-rose-300"
        >
          {error}
        </p>
      )}

      {clientToken && !isLocked && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-zinc-200 bg-white/95 px-5 py-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/95">
          <div
            className="mx-auto flex h-10 w-full max-w-2xl items-center justify-between gap-3"
            aria-live="polite"
          >
            <span className="flex items-center gap-2 text-xs text-zinc-500">
              {selected.size}개 선택
              {/* 날짜만 고르고 떠나지 않게 — 장소 후보가 있는데 아직 하나도 안 골랐으면 */}
              {placesSupported &&
                places.length > 0 &&
                myPlaceIds.size === 0 &&
                !placeLocked &&
                !declined && (
                  <a
                    href="#places"
                    className="press font-medium text-zinc-900 underline underline-offset-2 dark:text-zinc-100"
                  >
                    📍 장소도 골라요
                  </a>
                )}
            </span>
            {saveState === 'error' ? (
              <button
                type="button"
                onClick={() => void saveVotes(selected, ++saveSeqRef.current)}
                className="press h-10 rounded-full bg-rose-50 px-4 text-sm font-medium text-rose-700 dark:bg-rose-950/40 dark:text-rose-300"
              >
                저장 실패 — 다시 시도
              </button>
            ) : (
              <span
                className={`text-sm ${
                  saveState === 'saved'
                    ? 'font-medium text-emerald-600 dark:text-emerald-400'
                    : 'text-zinc-500'
                }`}
              >
                {saveState === 'pending' || saveState === 'saving'
                  ? '저장 중…'
                  : saveState === 'saved'
                    ? '저장됨 ✓'
                    : '날짜를 누르면 바로 저장돼요'}
              </span>
            )}
          </div>
        </div>
      )}

      {showDeadlineModal && (
        <DeadlineModal
          current={room.deadline}
          currentRegion={room.region ?? null}
          regionError={regionError}
          error={modalError}
          isLocked={allLocked}
          busy={busy}
          onClose={() => {
            setShowDeadlineModal(false);
            setRegionError(null);
            setModalError(null);
          }}
          onSave={onSaveDeadline}
          onSaveRegion={(v) => void onSaveRegion(v)}
          onCloseNow={() => void closeRoomFromModal()}
        />
      )}

      <ConfirmModal
        open={confirmTarget !== null}
        title="이 날로 확정할까요?"
        message={
          confirmTarget
            ? `${formatDateKR(confirmTarget.date)} 로 모임을 확정해요.\n확정하면 투표가 잠겨요 (나중에 해제할 수 있어요).`
            : ''
        }
        confirmLabel="확정하기"
        busy={busy}
        error={modalError}
        onConfirm={() => void onConfirm()}
        onCancel={() => {
          setConfirmTarget(null);
          setModalError(null);
        }}
      />

      <ConfirmModal
        open={showUnconfirm}
        title="확정을 해제할까요?"
        message={'투표를 다시 열어요.\n확정된 날짜 표시는 사라져요.'}
        confirmLabel="확정 해제"
        busy={busy}
        error={modalError}
        onConfirm={() => void onUnconfirm()}
        onCancel={() => {
          setShowUnconfirm(false);
          setModalError(null);
        }}
      />

      <ConfirmModal
        open={placeConfirmTarget !== null}
        title="이 곳으로 정할까요?"
        message={
          placeConfirmTarget
            ? `${placeConfirmTarget.name} 로 장소를 정해요.\n정하면 장소 투표가 잠겨요 (나중에 해제할 수 있어요).`
            : ''
        }
        confirmLabel="확정하기"
        busy={busy}
        error={modalError}
        onConfirm={() => void onConfirmPlace()}
        onCancel={() => {
          setPlaceConfirmTarget(null);
          setModalError(null);
        }}
      />

      <ConfirmModal
        open={showPlaceUnconfirm}
        title="장소 확정을 해제할까요?"
        message={'장소 투표를 다시 열어요.'}
        confirmLabel="확정 해제"
        busy={busy}
        error={modalError}
        onConfirm={() => void onUnconfirmPlace()}
        onCancel={() => {
          setShowPlaceUnconfirm(false);
          setModalError(null);
        }}
      />

      <ConfirmModal
        open={placeDeleteTarget !== null}
        title={placeDeleteTarget ? `${placeDeleteTarget.name} 지우기` : ''}
        message={
          placeDeleteTarget
            ? placeDeleteTarget.votes > 1
              ? `${placeDeleteTarget.votes}명이 고른 후보예요. 지우면 그 표도 같이 사라져요.`
              : '후보에서 빼요. 되돌릴 수 없어요.'
            : undefined
        }
        confirmLabel="지우기"
        danger
        busy={busy}
        error={modalError}
        onConfirm={() => void onDeletePlace()}
        onCancel={() => {
          setPlaceDeleteTarget(null);
          setModalError(null);
        }}
      />

      {showRecover && (
        <RecoverModal
          onClose={() => {
            setShowRecover(false);
            setRecoverNeedsNickname(false);
            setModalError(null);
          }}
          onSubmit={onRecover}
          busy={busy}
          needsNickname={recoverNeedsNickname}
          error={modalError}
        />
      )}

      {(() => {
        // 확정 카드/1위 칩 어느 쪽에서 열려도 찾도록 전체 결과에서 조회
        // (winners 는 마감·미확정일 때만 채워져서 확정 상태에선 빈 배열).
        const opened =
          winnerVoterDateId != null
            ? sortedResults.find((w) => w.dateId === winnerVoterDateId) ?? null
            : null;
        return (
          <VotersModal
            open={!!opened}
            date={opened?.date ?? null}
            voters={opened?.voters ?? []}
            onClose={() => setWinnerVoterDateId(null)}
          />
        );
      })()}

      <ConfirmModal
        open={!!kickTarget}
        title={kickTarget ? `${kickTarget.nickname} 내보내기` : ''}
        message={
          kickTarget
            ? `방에서 내보내면 ${kickTarget.nickname}의 표도 같이 사라져요. 되돌릴 수 없어요.`
            : undefined
        }
        confirmLabel="내보내기"
        danger
        busy={busy}
        error={modalError}
        onConfirm={() => void confirmKick()}
        onCancel={() => {
          setKickTarget(null);
          setModalError(null);
        }}
      />

    </main>
  );
}

function DeadlineLabel({ deadline, now }: { deadline: string | null; now: number }) {
  if (!deadline) return <span>마감 없음</span>;
  const ms = new Date(deadline).getTime() - now;
  if (ms <= 0)
    return <span className="font-medium text-zinc-500">마감됨</span>;
  const days = Math.floor(ms / 86400000);
  const hours = Math.floor((ms % 86400000) / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  // 마감 임박 단계: D-3 이내는 옅은 위험 톤(rose-500), D-1 이내는 진한 위험 톤(rose-600)
  const urgent = ms < 86400000;
  const cls = urgent
    ? 'font-semibold text-rose-600 dark:text-rose-400'
    : days <= 2
      ? 'font-medium text-rose-500 dark:text-rose-400'
      : '';
  if (days > 0) return <span className={cls}>D-{days}</span>;
  if (hours > 0) return <span className={cls}>{hours}시간 후 마감 ⏰</span>;
  return <span className={cls}>{minutes}분 후 마감 ⏰</span>;
}

// PIN 복원 실패 — 서버 메시지("pin does not match")를 그대로 보여주면 영어인 데다
// 정보가 없다. 흔한 두 경우(틀림 / 5회 잠금)는 친근한 말로 바꾼다.
function recoverMsg(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403) return '비밀번호가 맞지 않아요. 다시 확인해주세요.';
    if (err.status === 429) {
      const text = serverText(err);
      if (text.startsWith('pin recovery locked')) {
        return '복원이 한동안 잠겼어요. 처음 들어왔던 기기에서는 그대로 쓸 수 있어요.';
      }
      if (text.startsWith('too many concurrent')) {
        return '지금 시도가 몰렸어요. 잠깐 뒤에 다시 해주세요.';
      }
      return '시도가 너무 많아요. 잠시 뒤에 다시 해주세요.';
    }
  }
  return extractMsg(err);
}

// 서버가 준 message(영문) 한 줄. 없으면 빈 문자열.
function serverText(err: ApiError): string {
  if (typeof err.payload === 'object' && err.payload && 'message' in err.payload) {
    const m = (err.payload as { message: unknown }).message;
    return Array.isArray(m) ? m.join(', ') : String(m);
  }
  return '';
}

// 서버 영어 message → 한국어 변환은 lib/server-messages.ts (권한·인원 상한·입력 검증 문구).
function extractMsg(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 423) return '투표가 마감되었습니다.';
    if (typeof err.payload === 'object' && err.payload && 'message' in err.payload) {
      return koServerMsgs((err.payload as { message: unknown }).message);
    }
    return `API ${err.status}`;
  }
  return (err as Error).message;
}

// 장소 투표 실패 → 뭘 하면 되는지 말해주는 문구. 서버 message 로 구분한다
// (같은 423 이라도 마감인지 장소 확정인지 다르다).
const PLACE_MSG_KO: [RegExp, string][] = [
  [/duplicate place/, '이미 같은 이름의 후보가 있어요.'],
  [/too many places/, '후보는 20개까지예요. 안 되는 곳을 지우고 올려주세요.'],
  [/participant declined/, '불참으로 표시돼 있어서 장소는 못 골라요.'],
  [/place is confirmed/, '장소가 이미 정해졌어요.'],
  [/room is locked/, '투표가 마감됐어요.'],
  [/place not found/, '그 후보는 이미 지워졌어요.'],
  [/not allowed/, '올린 사람이나 방장만 지울 수 있어요.'],
  [/^url/, '링크가 이상해요. https:// 로 시작하는 주소를 넣어주세요.'],
  [/^name/, '이름을 확인해주세요. 40자까지, 특수 기호 일부는 못 써요.'],
  [/^memo/, '메모를 확인해주세요. 60자까지 적을 수 있어요.'],
];

function placeMsg(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return '너무 빨리 눌렀어요. 잠깐 뒤에 다시 해주세요.';
    const payload = err.payload as { message?: unknown } | null;
    const raw = payload && typeof payload === 'object' ? payload.message : null;
    const texts = Array.isArray(raw) ? raw.map(String) : raw != null ? [String(raw)] : [];
    for (const t of texts) {
      const hit = PLACE_MSG_KO.find(([re]) => re.test(t));
      if (hit) return hit[1];
    }
  }
  return extractMsg(err);
}
