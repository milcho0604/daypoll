-- PIN 복원 대입 차단의 "재시작해도 안 지워지는" 평생 상한.
--
-- 메모리 카운터(IP 잠금·시간당 상한)는 배포·재시작 때마다 0 으로 돌아간다. 배포가 잦으면
-- 그 틈마다 공격자가 처음부터 다시 시도할 수 있으니, 실패 횟수를 DB 에도 남긴다.
--   participants.pin_fail_count : (방, 닉네임) 경로의 누적 실패. 복원 성공 시 0 으로.
--   rooms.pin_only_fail_count   : PIN 만 넣는 경로의 방 단위 누적 실패. 성공 시 1 감소(환불).
-- 상한값과 계산 근거는 participants.service.ts 의 PIN_*_LIFETIME_MAX 주석 참고.
--
-- 기본값이 상수라 ADD COLUMN 은 테이블을 다시 쓰지 않고 즉시 끝난다.
SET LOCAL lock_timeout = '5s';

ALTER TABLE participants
  ADD COLUMN IF NOT EXISTS pin_fail_count INT NOT NULL DEFAULT 0;
ALTER TABLE rooms
  ADD COLUMN IF NOT EXISTS pin_only_fail_count INT NOT NULL DEFAULT 0;
