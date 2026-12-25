# syntax=docker/dockerfile:1

FROM node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS builder
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY packages/voice-realtime-bridge/package.json ./packages/voice-realtime-bridge/
COPY packages/protocol/package.json ./packages/protocol/
COPY scripts/ci/setup-pnpm.mjs ./scripts/ci/
COPY scripts/workspaces/execPnpmCommand.mjs ./scripts/workspaces/
COPY packages/cli-common/windowsCommandInvocation.mjs ./packages/cli-common/
RUN node scripts/ci/setup-pnpm.mjs
RUN --mount=type=cache,target=/pnpm/store,sharing=locked \
    pnpm --filter @happier-dev/voice-realtime-bridge... install --frozen-lockfile --ignore-scripts --store-dir /pnpm/store --prefer-offline
COPY packages/protocol/src ./packages/protocol/src
COPY packages/protocol/scripts/generate-embedded-feature-policies.mjs ./packages/protocol/scripts/
COPY .github/feature-policy ./.github/feature-policy
# Git does not carry this Protocol source.
RUN HAPPIER_REQUIRE_FEATURE_POLICY=1 node packages/protocol/scripts/generate-embedded-feature-policies.mjs
COPY packages/voice-realtime-bridge/src ./packages/voice-realtime-bridge/src
RUN pnpm --filter @happier-dev/protocol exec esbuild ../voice-realtime-bridge/src/serve.ts \
      --bundle --platform=node --target=node24 --format=esm --conditions=happier-source \
      --external:ws --outfile=/runtime/serve.mjs
WORKDIR /repo/packages/voice-realtime-bridge
RUN mkdir -p /runtime/node_modules \
    && cp -RL "$(dirname "$(node -p "require.resolve('ws/package.json')")")" /runtime/node_modules/ws

FROM node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c
ENV NODE_ENV=production
WORKDIR /app
COPY --from=builder /runtime/ ./
USER 65532:65532
EXPOSE 3090
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/local/bin/node", "/app/serve.mjs"]
