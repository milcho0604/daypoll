-- PIN 복원 대입 차단의 "재시작해도 안 지워지는" 누적 상한 (30일 롤링 창).
--
-- 메모리 카운터(IP 잠금·시간당 상한)는 배포·재시작 때마다 0 으로 돌아간다. 배포가 잦으면
-- 그 틈마다 공격자가 처음부터 다시 시도할 수 있으니, 실패 횟수를 DB 에도 남긴다.
--   rooms.pin_test_count / pin_test_since
--       : 방 단위 "PIN 검증(scrypt) 횟수" 예산 — 닉네임 경로·PIN-only 경로 합산. 창 시작 시각 포함.
--   participants.pin_fail_count / pin_fail_since
--       : 닉네임 경로로 한 참여자를 겨냥한 횟수와 창 시작 시각.
-- 성공하면 이번 요청이 예약한 만큼만 되돌린다. 창(30일)이 지나면 다음 시도가 카운트를 새로
-- 시작한다 — 남이 상한을 태워도 잠금은 길어야 30일이다.
-- 상한값(방 150 / 참여자 20)과 계산 근거는 participants.service.ts 의 PIN_*_WINDOW_MAX 주석 참고.
--
-- 기본값이 상수(NULL 포함)라 ADD COLUMN 은 테이블을 다시 쓰지 않고 즉시 끝난다.
SET LOCAL lock_timeout = '5s';

ALTER TABLE participants
  ADD COLUMN IF NOT EXISTS pin_fail_count INT NOT NULL DEFAULT 0;
ALTER TABLE participants
  ADD COLUMN IF NOT EXISTS pin_fail_since TIMESTAMPTZ NULL;
ALTER TABLE rooms
  ADD COLUMN IF NOT EXISTS pin_test_count INT NOT NULL DEFAULT 0;
ALTER TABLE rooms
  ADD COLUMN IF NOT EXISTS pin_test_since TIMESTAMPTZ NULL;
