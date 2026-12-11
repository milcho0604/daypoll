# 변경 이력 (Changelog)

모일까(moilga.com)의 버전별 변경 사항. 최신이 위.
형식은 [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/), 버전은 [유의적 버전](https://semver.org/lang/ko/)을 따른다.

- **추가** 새 기능 · **개선** 기존 기능이 나아짐 · **수정** 버그 · **보안** · **성능** · **운영** 인프라·배포·CI
- 사용자용 요약은 [moilga.com/updates](https://moilga.com/updates) (`apps/web/src/lib/updates.ts`)
- 새 버전을 내는 방법은 `CLAUDE.md` §9 릴리스 절차

## [Unreleased]

## [2.3.2] - 2026-12-11

### 수정
- 카톡·슬랙에 링크를 공유할 때 뜨는 미리보기 카드(홈·방·블로그)의 글씨가 사이트와 다른 가는 기본 글꼴로 나오던 것을, 사이트와 같은 계열의 Pretendard 로 바꿈 ([#131](https://github.com/milcho0604/daypoll/pull/131))

## [2.3.1] - 2026-11-30

### 수정
- 지도 앱 공유 글을 붙여넣을 때 가게 이름과 링크를 더 정확히 뽑아요 — 네이버지도·카카오맵 앱의 실제 공유 문구(여러 줄·한 줄로 뭉개진 것·`[지도]` 카드·`| 카카오맵` 같은 제목 꼬리), "스타벅스 을지로3가점"·"미도리스시"·"2층 카페"·"카페 제로 9" 같은 이름을 주소·안내로 착각하던 문제, 대괄호 이름, 상세 주소·전화번호, 스킴 없는 `naver.me/…`·`kko.to/…` 링크, 링크 뒤에 붙은 조사·구두점·중복 링크를 처리하고 `applink.map.kakao.com` 등 카카오 주소를 카카오맵으로 알아봐요 ([#127](https://github.com/milcho0604/daypoll/pull/127))

## [2.3.0] - 2026-11-30

### 보안
- PIN 복원 동시 요청 우회 차단 — 실패 횟수를 검증 전에 먼저 예약해, 한꺼번에 쏜 요청이 전부 통과하던 구멍을 막음. 방당 동시 처리 3개 제한 ([#124](https://github.com/milcho0604/daypoll/pull/124))
- PIN 복원 누적 상한을 DB 에 저장(배포·재시작에도 안 지워짐) — 방마다 30일에 PIN 검증 150회(닉네임·PIN만 두 방식 합산, 후보 수만큼 셈), 한 사람을 겨냥하는 닉네임 복원은 30일에 20회. 방 전체로 90일간 450회 이하라 4자리 PIN 을 맞힐 확률이 4.5% 이하. 30일이 지나면 풀리고, 이미 들어온 기기는 계속 쓸 수 있음. 성공하면 이번 시도만 되돌리고, PIN 만 넣는 복원은 PIN 보유자가 20명을 넘으면 닉네임을 요구 ([#124](https://github.com/milcho0604/daypoll/pull/124))
- 방 하나에 참여자 최대 100명 (꽉 차면 안내 문구) ([#124](https://github.com/milcho0604/daypoll/pull/124))
- 닉네임·방 제목·장소 링크에서 보이지 않는 글자(폭 없는 공백, 한글·점자 빈칸, 홀로 붙은 변형 선택자, 숨은 태그 문자 등) 금지. 이모지 결합(ZWJ)은 이모지 사이에서만 허용 ([#124](https://github.com/milcho0604/daypoll/pull/124))
- 서버 오류(5xx)를 Sentry 로 보고하고, 보고 주소의 방 id 는 지움 ([#124](https://github.com/milcho0604/daypoll/pull/124))
- 거대한 숫자 id 는 500 대신 400 으로 응답 ([#124](https://github.com/milcho0604/daypoll/pull/124))

### 성능
- 투표하면 친구 화면에 더 빨리 반영돼요 — 변경이 생길 때마다 열려 있는 화면이 서버에 결과를 다시 물어보던 걸, 서버가 한 번 계산해 소켓으로 바로 밀어주는 방식으로 바꿔 왕복을 없앴어요(투표 1번당 요청 6건 → 1건). 한꺼번에 몰리는 투표는 묶어서 한 번만 계산해요 ([#125](https://github.com/milcho0604/daypoll/pull/125))
- 마감 카운트다운이 매초 화면 전체를 다시 그리지 않고, 표시가 바뀌는 순간(분·시간·일 경계와 마감 순간)에만 갱신해요. 숨은 탭은 주기 조회를 쉬고, 방에 들어오면 서버가 현재 결과를 바로 보내줘서 첫 화면 직후 다시 조회하지 않으며, 내가 방금 저장한 표가 늦게 도착한 옛 결과 때문에 잠깐 되돌아 보이는 일이 없고, 실시간 연결 코드는 첫 화면 번들에서 빼 첫 로딩이 가벼워졌어요 ([#125](https://github.com/milcho0604/daypoll/pull/125))
- 서버가 멈췄을 때 방 화면이 빈 채로 매달리지 않고 4초 안에 "서버 점검 중" 안내가 떠요. 브라우저 사전 확인(CORS preflight) 캐시는 10분 → 2시간 ([#125](https://github.com/milcho0604/daypoll/pull/125))

### 운영
- CI/배포·컨테이너 보강 — 배포 키를 정해진 명령 3개로만 묶는 ssh 관문, 서드파티 액션을 커밋 SHA 로 고정, 워크플로 토큰 권한 최소화(`contents: read`), 배포 SSH 호스트 키 검증(`SSH_KNOWN_HOSTS`)과 실패 로그를 공개 Actions 대신 맥미니 파일로, API 컨테이너 읽기 전용 파일시스템·메모리/프로세스 상한, 이미지(postgres·backup·node) 다이제스트 고정 + Dependabot docker 갱신, API 이미지 앱 파일 root 소유, `.gitignore` 에 `.env.*`·`*.bak` 추가 ([#116](https://github.com/milcho0604/daypoll/pull/116))
- 실행 이미지·CI 갱신 — API Node 24.22.1 → 24.22.3, Postgres 16.14 → 16.16, GitHub 액션(checkout·setup-node·pnpm·github-script·tailscale) 최신 메이저 ([#117](https://github.com/milcho0604/daypoll/pull/117)~[#123](https://github.com/milcho0604/daypoll/pull/123))

## [2.2.0] - 2026-11-21

입장 화면에서 바로 날짜를 고르는 기능, 그리고 PIN 복원 대입 차단 등 보안 보강.

### 개선
- 입장 화면의 후보 날짜 칩을 눌러 미리 고를 수 있게 — 눌리는 것처럼 보이는데 안 눌려 헷갈리던 문제. 고른 날은 들어가기와 함께 바로 저장, "외 N일 더 보기"로 전체 펼치기, 닉네임 없이 들어가기를 누르면 입력칸 아래에 안내 ([#110](https://github.com/milcho0604/daypoll/pull/110))

### 보안
- next·eslint-config-next 16.4.3 → 16.4.5 (moderate 7건: 이미지 최적화 SVG 거부 우회 등), @sentry/nextjs 10.75 → 10.78. 남은 moderate 2건(glob·minimatch)은 Sentry 빌드 플러그인 안쪽이라 빌드 때만 쓰임, Sentry 11 메이저 업데이트 때 해소 ([#112](https://github.com/milcho0604/daypoll/pull/112))
- PIN 복원 대입 차단 강화 — IP 와 무관한 상한 추가(PIN 만 넣는 복원은 방당 1시간 30회, 닉네임 복원은 닉네임당 1시간 20회). IP 잠금은 (방, 닉네임, IP) 로 좁혀 남이 내 복원을 잠그기 어렵게. IPv6 는 /64 대역 단위로 셈. "같은 PIN 이 여러 명" 응답도 시도 1회로 셈 ([#111](https://github.com/milcho0604/daypoll/pull/111))
- 방 제목·닉네임·개설자 이름에 보이지 않는 제어문자·방향 제어 문자(U+202E 등) 금지, 캘린더(.ics) 내보내기에서 CR 이스케이프 ([#111](https://github.com/milcho0604/daypoll/pull/111))
- 어드민 토큰: 틀린 시도 IP 당 10분 10회 제한, 최소 길이 8 → 32자, 실시간 소켓은 5번 틀리면 연결 끊기 ([#111](https://github.com/milcho0604/daypoll/pull/111))
- 실시간 소켓 하나당 구독 방 20개 상한 ([#111](https://github.com/milcho0604/daypoll/pull/111))
- 웹 응답에 HSTS 와 CSP(base-uri·object-src·frame-ancestors·form-action) 헤더 추가 ([#111](https://github.com/milcho0604/daypoll/pull/111))

### 수정
- 문의 메일을 공식 주소 admin@moilga.com 으로 변경 (footer·개인정보처리방침·이용약관) ([#106](https://github.com/milcho0604/daypoll/pull/106))

### 운영
- 통합 테스트(`scripts/test.sh`)가 운영 API 포트(:3001)를 죽이지 않게 테스트 전용 포트 사용, 스모크 문구 현행화 ([#113](https://github.com/milcho0604/daypoll/pull/113))
- API e2e 가 가끔 엉뚱한 404 로 실패하던 원인 제거 — 테스트 서버를 127.0.0.1 에 고정(다른 프로세스 포트와 겹침), 같은 테스트 DB 동시 실행은 advisory lock 으로 줄 세움 ([#114](https://github.com/milcho0604/daypoll/pull/114))

## [2.1.0] - 2026-10-27

공지를 한 번만 띄우고 바로 볼 곳으로 보내는 기능, 그리고 Node 24·의존성 보안 업데이트.

### 추가
- 공지 팝업 "한 번만 보여주기" — 한 번 보면 그 기기에서 다시 안 뜸 (새 기능 안내용). 버튼 링크(사이트 안 경로만, 예: `/updates`)와 문구 지정 ([#94](https://github.com/milcho0604/daypoll/pull/94))

### 보안
- 의존성 업데이트: next 16.3.1 → 16.3.3 (+ eslint-config-next), js-yaml 4.3.2, sanitize-html 2.17.7, vitest 4.1.11 ([#93](https://github.com/milcho0604/daypoll/pull/93))
- API 서버 Node.js 20 → 24 — 20은 지원 종료로 2026-10-21 보안 릴리스(Brotli 메모리 오류 등 High 4건)를 못 받는다. API 이미지·CI·`.nvmrc`·engines 를 Vercel(웹)과 같은 24로 통일 ([#101](https://github.com/milcho0604/daypoll/pull/101))
- Dependabot 경고 74건 해소 (`pnpm audit` 0건) — 직접: next·eslint-config-next 16.3.3 → 16.4.3, @sentry/nextjs·@sentry/node 10.57 → 10.76, sanitize-html 2.17.7 → 2.18.1, vitest 4.1.11 → 4.1.12 · 전이: handlebars, proxy-addr, body-parser, multer, engine.io, fast-uri, brace-expansion, sharp, vite, zod, qs 등을 패치 버전으로. 루트 `pnpm.overrides` 의 정확 버전 고정(fast-uri 3.1.5 등)이 취약 버전에 묶고 있어 같은 메이저 안 범위(`^`)로 바꿈 ([#104](https://github.com/milcho0604/daypoll/pull/104))

### 운영
- DB 마이그레이션 `0016_notice_once_link` (notices 컬럼 3개 + 링크·문구 CHECK) ([#94](https://github.com/milcho0604/daypoll/pull/94))

## [2.0.0] - 2026-09-27

날짜만 정하고 끝나 장소·식당·메뉴는 단톡방에서 다시 정하던 문제를 한 방에서 끝낸다.

### 추가
- **장소·메뉴 투표** — 날짜 투표와 같은 방에서 동시에. 입장한 누구나 후보(이름 + 링크·메모)를 올리고 여러 곳을 고른다. 방장이 확정하면 확정 카드·단톡방 알림 문구·캘린더(.ics) 장소 칸에 반영 ([#86](https://github.com/milcho0604/daypoll/pull/86))
- 지도 링크 붙여넣기 — 네이버 지도·카카오맵 공유 글이나 "이름 + 링크"를 한 칸에 넣으면 링크를 알아서 떼어낸다. 링크 없는 후보도 "지도에서 찾기" ([#86](https://github.com/milcho0604/daypoll/pull/86), [#88](https://github.com/milcho0604/daypoll/pull/88))
- 방 만들 때 장소 후보 미리 넣기(선택), 후보 수정(표 유지) ([#86](https://github.com/milcho0604/daypoll/pull/86))
- 투표 달력·날씨 접기 — 방별로 기억해서 다시 들어와도 접힌 채 ([#91](https://github.com/milcho0604/daypoll/pull/91))

### 개선
- 마감 시각 고르기를 앱 달력 + 시간 목록으로 교체 (폰마다 깨져 보이던 기본 날짜 입력칸 제거) ([#88](https://github.com/milcho0604/daypoll/pull/88))
- 장소 카드를 한 줄로, 3곳 미리보기 + 더 보기, 날짜 순위 아래로 이동 — 방 페이지 길이 단축 ([#90](https://github.com/milcho0604/daypoll/pull/90))
- 카드 아무 데나 눌러 투표, 메모 칸 ✕, 폼 열 때 키패드 자동 표시 제거 ([#88](https://github.com/milcho0604/daypoll/pull/88), [#89](https://github.com/milcho0604/daypoll/pull/89))
- 내가 고른 날짜·장소를 초록색으로 (검정 → emerald), 달력 안내문 여백 ([#91](https://github.com/milcho0604/daypoll/pull/91))

### 수정
- 달력 화살표·오늘 날짜·체크박스가 파란색으로 나오던 것, 다크모드 달력 색 규칙이 동작하지 않던 것 ([#87](https://github.com/milcho0604/daypoll/pull/87), [#88](https://github.com/milcho0604/daypoll/pull/88))
- 어드민 화면에서 서버 오류 응답을 두 번 읽어 에러 안내가 사라지던 것 ([#85](https://github.com/milcho0604/daypoll/pull/85))
- 결과 동기화 중 늦게 온 옛 응답이 최신 확정 상태를 되돌리던 경쟁 ([#86](https://github.com/milcho0604/daypoll/pull/86))

### 운영
- DB 마이그레이션 `0015_room_places` (장소 테이블 2 + rooms 컬럼 2, FK 역인덱스, `lock_timeout`)

## [1.6.0] - 2026-09-20

### 성능
- 방 페이지 ISR 복구 + 홈 ISR, Vercel 함수 서울 리전(icn1), FK 역인덱스, 조회 병렬화 ([#77](https://github.com/milcho0604/daypoll/pull/77))
- API 호출마다 붙던 CORS preflight 제거 — 투표 한 번에 OPTIONS 3→1 ([#78](https://github.com/milcho0604/daypoll/pull/78))

### 수정
- 첫 방문자에게 후보 날짜가 안 보이던 것, 방 만들기 hydration mismatch ([#73](https://github.com/milcho0604/daypoll/pull/73))
- 모달 안의 실패가 안 보이던 것, 복사 실패 무반응 ([#74](https://github.com/milcho0604/daypoll/pull/74))
- 저장 후 동기화 실패를 "저장 실패"로 잘못 보여주던 것 ([#78](https://github.com/milcho0604/daypoll/pull/78))
- 서버가 복구돼도 "점검 중"이 계속 뜨던 것 ([#81](https://github.com/milcho0604/daypoll/pull/81))
- 홈 헤더 hydration mismatch (React #418) ([#84](https://github.com/milcho0604/daypoll/pull/84))
- 투표를 취소한 날짜가 순위에 회색으로 남던 것 ([#66](https://github.com/milcho0604/daypoll/pull/66))

### 운영
- 인증서 만료 현황 상시 이슈 + 모든 호스트 TLS 감시 ([#76](https://github.com/milcho0604/daypoll/pull/76), [#82](https://github.com/milcho0604/daypoll/pull/82))
- 배포용 Tailscale 키 만료일 갱신 ([#68](https://github.com/milcho0604/daypoll/pull/68))

## [1.5.0] - 2026-08-23

### 추가
- 서버가 끊기면 "점검 중" 팝업 ([#63](https://github.com/milcho0604/daypoll/pull/63))
- 마크다운 블로그 + 비공개 글, 목차 접기 ([#60](https://github.com/milcho0604/daypoll/pull/60), [#62](https://github.com/milcho0604/daypoll/pull/62))

### 보안
- 블로그 렌더 보안·접근성 검증 강화, 개발 도구 전이 의존성 패치 ([#60](https://github.com/milcho0604/daypoll/pull/60), [#61](https://github.com/milcho0604/daypoll/pull/61))

## [1.4.1] - 2026-08-01

### 수정
- 전체 코드 리뷰 후속 11건 — 확정 팝업이 안 열리던 것, 표 유실, 경로 탐색, sanitize, 집계 카디널리티 ([#52](https://github.com/milcho0604/daypoll/pull/52))

## [1.4.0] - 2026-07-21

### 추가
- **모임 확정** — 방장이 날짜를 못박으면 투표 잠금 + 전원에게 배너, 미투표자 넛지 ([#49](https://github.com/milcho0604/daypoll/pull/49))
- 확정 후 "단톡방에 확정 알리기" ([#51](https://github.com/milcho0604/daypoll/pull/51))
- **불참** — 이번 모임에 못 오는 사람 표시 (날짜별 "못 가요" → 사람 단위) ([#38](https://github.com/milcho0604/daypoll/pull/38), [#46](https://github.com/milcho0604/daypoll/pull/46))
- 어드민 공지 팝업 (메인 화면 · 다시 보지 않기) ([#43](https://github.com/milcho0604/daypoll/pull/43))
- 어드민 방문 집계·활동 피드·유입 경로(개인정보 없이 출처 라벨만) ([#46](https://github.com/milcho0604/daypoll/pull/46), [#47](https://github.com/milcho0604/daypoll/pull/47), [#48](https://github.com/milcho0604/daypoll/pull/48))

### 개선
- 순위 1위 표시에서 그라데이션·트로피 이모지 제거 (단색 + 왕관 아이콘) ([#40](https://github.com/milcho0604/daypoll/pull/40))
- 입장·PIN 문구를 비개발자 눈높이로 ([#41](https://github.com/milcho0604/daypoll/pull/41))

### 수정
- 날씨 불러오기가 한 번 실패하면 영영 숨던 것 + 날씨 하드닝 ([#36](https://github.com/milcho0604/daypoll/pull/36), [#37](https://github.com/milcho0604/daypoll/pull/37))
- 어드민 방 목록 모바일 깨짐, 지역 선택 화살표 잘림 ([#42](https://github.com/milcho0604/daypoll/pull/42), [#44](https://github.com/milcho0604/daypoll/pull/44))

### 운영
- 배포를 작업 트리가 아니라 커밋된 origin/main 으로 clean 빌드 ([#45](https://github.com/milcho0604/daypoll/pull/45))
- API e2e 를 스펙별 독립 프로세스로 — 간헐 실패 제거 ([#50](https://github.com/milcho0604/daypoll/pull/50))

## [1.3.0] - 2026-06-27

### 추가
- **언제모여 → 모일까** 리브랜딩 (도메인 moilga.com 과 일치)
- 후보 날짜 날씨 (지역 선택 + Open-Meteo)
- 블로그 `/blog` + 첫 글

### 성능
- 비밀번호 해시(scrypt) 비동기화로 서버 멈춤 해소, 배치 INSERT, 어드민 집계 범위 제한

### 수정
- 동시 입장 시 같은 닉네임이 두 번 생기던 경쟁, PIN 실패 기록 메모리 누수
- 어드민 일별 통계 한국 시간 기준, 방 정리 일수 입력 버그, 공유 카드 ✓ 깨짐

## [1.2.0] - 2026-06-21

### 추가
- 방장 권한을 다른 기기에서 PIN 으로 복원, 한 사람 = 한 토큰(폰·PC 동시 사용)

### 개선
- 마감일 수정·방 종료를 "방 관리" 한 버튼으로 통합
- 디자인 톤 정리 — amber 는 1등·확정에만, 나머지는 차분한 zinc. 확정 1위 카드·투표자 팝업

### 보안
- 의존성 취약점 5건 일괄 해소

## [1.1.0] - 2026-06-16

### 추가
- 투표 자동저장, 링크 공유·결과 복사, 투표자 펼쳐보기 ([#23](https://github.com/milcho0604/daypoll/pull/23))
- 마감 확정 화면 + 1위가 보이는 공유 이미지 ([#24](https://github.com/milcho0604/daypoll/pull/24))
- **내 방 목록** — 가입 없이도 들어갔던 방을 다시 찾기 ([#25](https://github.com/milcho0604/daypoll/pull/25), [#27](https://github.com/milcho0604/daypoll/pull/27))
- 순위 사람별 보기, 전체 펼치기 ([#30](https://github.com/milcho0604/daypoll/pull/30), [#31](https://github.com/milcho0604/daypoll/pull/31), [#32](https://github.com/milcho0604/daypoll/pull/32))
- 캘린더 빠른 선택(주말만·평일만·다 가능), 결과 이미지 저장, 만든 사람 표시
- PIN 만으로 복원, 움직임 줄이기 설정 존중

### 개선
- 미응답자 표시·공동 1위·방 종료·모달 통일 ([#33](https://github.com/milcho0604/daypoll/pull/33))
- 글로벌 헤더, 브랜드 파비콘 ([#22](https://github.com/milcho0604/daypoll/pull/22), [#26](https://github.com/milcho0604/daypoll/pull/26))

### 운영
- daypoll.vercel.app → moilga.com 영구 이동, Cloudflare Tunnel 전환 ([#19](https://github.com/milcho0604/daypoll/pull/19), [#21](https://github.com/milcho0604/daypoll/pull/21))
- 백업·정리를 Docker 컨테이너로, Sentry 에러 추적

## [1.0.0] - 2026-06-08

정식 오픈 — moilga.com.

### 추가
- 이용약관·개인정보처리방침, 홈 화면에 추가(PWA), 방문 분석, 보안 헤더, 공유 카드 ([#12](https://github.com/milcho0604/daypoll/pull/12))
- 어드민 대시보드 차트·액션 로그·CSV 내보내기·실시간 피드
- 검색 노출(robots·sitemap), 백엔드 가동 감시 ([#7](https://github.com/milcho0604/daypoll/pull/7))

### 개선
- UI 리프레시 — 친근한 말투 ([#6](https://github.com/milcho0604/daypoll/pull/6))
- 투표 선택 표시가 안 보이던 것, 후보 칩·더 보기 정리 ([#9](https://github.com/milcho0604/daypoll/pull/9)~[#17](https://github.com/milcho0604/daypoll/pull/17))

### 운영
- 도메인 moilga.com 전환 ([#18](https://github.com/milcho0604/daypoll/pull/18)), 인증서 만료 자동 점검

## [0.3.0] - 2026-06-06

### 추가
- 달력으로 후보 날짜 고르기 (개별 · 기간 · 달 전체) + 참여자 캘린더
- 실시간 순위 상위만 보이고 더 보기

### 운영
- 첫 운영 배포 (맥미니 API + Vercel 웹)

## [0.2.0] - 2026-06-02

### 보안
- 방 생성·입장·투표·PIN 복원 레이트리밋, 토큰 상수 시간 비교, 입력 상한 ([#1](https://github.com/milcho0604/daypoll/pull/1), [#3](https://github.com/milcho0604/daypoll/pull/3))

### 운영
- 운영 Docker 구성 + CI/CD + Cloudflare Tunnel ([#2](https://github.com/milcho0604/daypoll/pull/2))
- DB 백업·오래된 방 정리 자동화 ([#3](https://github.com/milcho0604/daypoll/pull/3))

## [0.1.0] - 2026-06-01

첫 동작 버전.

### 추가
- 방 만들기 → 링크 공유 → 닉네임으로 입장 → 가능한 날짜 투표 → 실시간 순위
- 마감일, 방장 강퇴, PIN 으로 다른 기기 복원, 결과 캘린더(.ics), 공유 이미지(OG)
- Socket.IO 실시간 반영, 어드민 페이지

[Unreleased]: https://github.com/milcho0604/daypoll/compare/v2.3.2...HEAD
[2.3.2]: https://github.com/milcho0604/daypoll/compare/v2.3.1...v2.3.2
[2.3.1]: https://github.com/milcho0604/daypoll/compare/v2.3.0...v2.3.1
[2.3.0]: https://github.com/milcho0604/daypoll/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/milcho0604/daypoll/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/milcho0604/daypoll/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/milcho0604/daypoll/compare/v1.6.0...v2.0.0
[1.6.0]: https://github.com/milcho0604/daypoll/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/milcho0604/daypoll/compare/v1.4.1...v1.5.0
[1.4.1]: https://github.com/milcho0604/daypoll/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/milcho0604/daypoll/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/milcho0604/daypoll/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/milcho0604/daypoll/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/milcho0604/daypoll/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/milcho0604/daypoll/compare/v0.3.0...v1.0.0
[0.3.0]: https://github.com/milcho0604/daypoll/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/milcho0604/daypoll/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/milcho0604/daypoll/releases/tag/v0.1.0
