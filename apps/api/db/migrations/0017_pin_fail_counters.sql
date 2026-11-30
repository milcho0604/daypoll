-- PIN 복원 대입 차단의 "재시작해도 안 지워지는" 누적 상한 (30일 롤링 창).
--
-- 메모리 카운터(IP 잠금·시간당 상한)는 배포·재시작 때마다 0 으로 돌아간다. 배포가 잦으면
-- 그 틈마다 공격자가 처음부터 다시 시도할 수 있으니, 실패 횟수를 DB 에도 남긴다.
--   participants.pin_fail_count / pin_fail_since
--       : (방, 닉네임) 경로의 창 안 누적 실패와 창 시작 시각. 성공하면 이번 예약 1회만 환불.
--   rooms.pin_only_fail_count / pin_only_fail_since
--       : PIN 만 넣는 경로의 방 단위 누적 실패와 창 시작 시각. 성공하면 1회 환불.
-- 창(30일)이 지나면 다음 시도가 카운트를 1 로 되돌리며 새 창을 연다 — 남이 상한을 태워도
-- 잠금은 길어야 30일이다. 상한값과 계산 근거는 participants.service.ts 의 PIN_*_WINDOW_MAX 주석 참고.
--
-- 기본값이 상수(NULL 포함)라 ADD COLUMN 은 테이블을 다시 쓰지 않고 즉시 끝난다.
SET LOCAL lock_timeout = '5s';

ALTER TABLE participants
  ADD COLUMN IF NOT EXISTS pin_fail_count INT NOT NULL DEFAULT 0;
ALTER TABLE participants
  ADD COLUMN IF NOT EXISTS pin_fail_since TIMESTAMPTZ NULL;
ALTER TABLE rooms
  ADD COLUMN IF NOT EXISTS pin_only_fail_count INT NOT NULL DEFAULT 0;
ALTER TABLE rooms
  ADD COLUMN IF NOT EXISTS pin_only_fail_since TIMESTAMPTZ NULL;
