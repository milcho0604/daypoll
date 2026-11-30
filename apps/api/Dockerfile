# 운영용 NestJS API 이미지. 빌드 컨텍스트는 모노레포 루트.
#   docker build -f apps/api/Dockerfile .
#
# NOTE: `# syntax=docker/dockerfile:1` 라인을 의도적으로 안 둠.
#   self-hosted runner(launchd 세션) 가 docker.io 의 syntax 이미지를 풀할 때
#   credential helper(keychain) 호출에서 실패하기 때문.
#   classic builder 만으로 충분한 단순 Dockerfile 이라 syntax 명시 불필요.

# 베이스 이미지는 다이제스트로 고정(2026-11-30 운영 = node 24.22.1).
# 올릴 때는 `docker buildx imagetools inspect node:24-slim` 의 새 다이제스트로 교체 (Dependabot docker 항목이 제안).

# ---------- builder ----------
FROM node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS builder
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /repo

# 워크스페이스 매니페스트만 먼저 복사 → 의존성 설치 레이어 캐시 최대화
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json .npmrc ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

# api와 그 의존성(@whenever/shared)만 설치 (web 제외).
# --ignore-scripts: 이 단계엔 packages/shared 의 소스/tsconfig 가 없어
# prepare 훅(tsc) 이 실패한다. 아래에서 명시적으로 빌드하므로 안전.
RUN pnpm install --frozen-lockfile --filter @whenever/api... --ignore-scripts

# 소스 복사 후 shared → api 순서로 빌드
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @whenever/shared build \
 && pnpm --filter @whenever/api build

# ---------- runner ----------
FROM node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS runner
ENV NODE_ENV=production
RUN corepack enable
WORKDIR /repo

# 빌드 산출물 + node_modules(pnpm isolated 심링크 구조 포함) 통째로 복사
COPY --from=builder /repo ./

# node:24-slim 이미지에 내장된 비-root 유저(node, uid=1000) 사용.
# 앱 파일은 root 소유 그대로 둔다(755/644) — node 유저는 읽고 실행만 하고 못 고친다.
# 마이그레이션·서버 모두 /repo 에 쓰지 않으므로 chown 불필요 (compose 에서 read_only 로 확인).
USER node

WORKDIR /repo/apps/api
EXPOSE 3001

# 기동 시 마이그레이션 적용 후 서버 시작.
# migrate.mjs 는 _migrations 테이블로 이미 적용된 건 건너뛰므로 멱등.
CMD ["sh", "-c", "node scripts/migrate.mjs && node dist/main.js"]
