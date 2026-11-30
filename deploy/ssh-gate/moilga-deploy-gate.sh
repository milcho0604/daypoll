#!/bin/bash
# 모일까 배포 키 전용 관문 (맥미니 ~/.local/bin/moilga-deploy-gate.sh 에 설치).
#
# GitHub Actions 배포 키는 authorized_keys 에서 이 스크립트로만 묶는다:
#   restrict,command="/Users/<user>/.local/bin/moilga-deploy-gate.sh" ssh-ed25519 AAAA... github-actions-deploy
# 그러면 키가 새어도 할 수 있는 일은 아래 세 가지뿐이다 — 셸·포트 포워딩·임의 명령 불가.
#   moilga-deploy          origin/main 을 깨끗한 스냅샷으로 받아 운영 스택을 다시 빌드
#   moilga-health          운영 API /health 확인 (성공 0 / 실패 1)
#   moilga-save-failure-log  API 로그 최근 200줄을 맥미니 파일로 저장하고 경로만 출력
# 배포 절차를 바꾸면 이 파일을 고치고 맥미니에 다시 설치한다(레포 사본이 원본).
set -euo pipefail
export PATH=/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin

REPO=/Volumes/milcho_ex/project/whenever

case "${SSH_ORIGINAL_COMMAND:-}" in
  moilga-deploy)
    # 같은 시각 배포 두 개가 한 폴더를 덮어쓰지 않게 잠근다(mkdir 은 원자적; macOS 엔 flock 없음).
    # 키가 새어 배포를 연달아 부르는 경우도 여기서 하나씩만 돈다.
    LOCK="$HOME/.moilga-deploy.lock"   # 막히면: rm -f ~/.moilga-deploy.lock
    # 잠금 = 주인 PID 를 가리키는 심볼릭 링크 하나. ln -s 는 원자적이라 "잠금은 생겼는데 PID 는
    # 아직 안 적힌" 틈이 없다. 주인이 죽었으면(SIGKILL·재부팅) 이름 바꾸기(원자적)로 한 프로세스만 회수.
    if ! ln -s "$$" "$LOCK" 2>/dev/null; then
      owner=$(readlink "$LOCK" 2>/dev/null || true)
      if [ -n "$owner" ] && kill -0 "$owner" 2>/dev/null; then
        echo "moilga-deploy-gate: 다른 배포가 진행 중 (pid $owner)" >&2; exit 75
      fi
      if mv "$LOCK" "$LOCK.stale.$$" 2>/dev/null && ln -s "$$" "$LOCK" 2>/dev/null; then
        rm -rf "$LOCK.stale.$$"
      else
        echo "moilga-deploy-gate: 잠금 회수 실패 — 막히면 rm -f $LOCK" >&2; exit 75
      fi
    fi
    SRC="$HOME/.moilga-deploy-src"
    # 어디서 실패해도(git fetch 포함) .env.prod 사본이 든 임시 폴더와 잠금을 남기지 않는다
    trap 'cd "$HOME"; rm -rf "$SRC"; rm -f "$LOCK"' EXIT
    cd "$REPO"
    git fetch origin main --prune
    # 운영자 작업 체크아웃도 최대한 origin/main 으로 맞춘다 — 실패해도 배포엔 영향 없음
    git merge --ff-only origin/main \
      || echo "[deploy] checkout ff 스킵 (working tree dirty) — 빌드는 clean archive 사용"
    # 커밋된 것만 빌드한다(2026-07-19 작업 트리 오타 사건). compose 의 name: moilga 덕에
    # 다른 디렉터리에서 up 해도 같은 컨테이너/볼륨을 타겟한다.
    rm -rf "$SRC"; mkdir -p "$SRC"
    git archive origin/main | tar -x -C "$SRC"
    cp "$REPO/.env.prod" "$SRC/.env.prod"   # gitignore 라 archive 에 없는 운영 시크릿
    cd "$SRC"
    docker-compose --env-file .env.prod -f docker-compose.prod.yml up -d --build
    ;;
  moilga-health)
    curl -fsS -m 5 http://127.0.0.1:3001/health >/dev/null
    ;;
  moilga-save-failure-log)
    # 컨테이너 로그에는 요청 경로·IP 가 섞일 수 있고 레포가 공개라 Actions 로그로 내보내지 않는다
    umask 077
    d="$HOME/Library/Logs/moilga"; mkdir -p "$d"
    f="$d/deploy-failure-$(date +%Y%m%d-%H%M%S).log"
    docker logs --tail 200 moilga-api > "$f" 2>&1 || true
    echo "$f"
    ;;
  *)
    echo "moilga-deploy-gate: 허용되지 않은 명령" >&2
    exit 126
    ;;
esac
