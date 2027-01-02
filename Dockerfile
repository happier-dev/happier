# syntax=docker/dockerfile:1

ARG NODE_ALPINE_IMAGE=node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
ARG NODE_DEBIAN_IMAGE=node:26.15.1-bookworm@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be
ARG BUILDPLATFORM

# Shared deps (alpine) for website/docs/webapp builds
FROM ${NODE_ALPINE_IMAGE} AS deps-alpine
WORKDIR /repo
# Some workspace deps (e.g. node-pty) may not have prebuilt binaries for all architectures
# and will fall back to node-gyp. Install the minimal toolchain + Python for reliable builds.
RUN apk add --no-cache libc6-compat python3 build-base
ENV REDISMS_DISABLE_POSTINSTALL=1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY --parents apps/*/package.json packages/*/package.json packages/plugins/*/package.json ./
COPY apps/ui/tools/postinstall ./apps/ui/tools/postinstall
COPY scripts/workspaces ./scripts/workspaces
COPY scripts/testing/vitestForwardArgs.mjs ./scripts/testing/vitestForwardArgs.mjs
COPY scripts/ci/setup-pnpm.mjs ./scripts/ci/
COPY packages/cli-common/windowsCommandInvocation.mjs ./packages/cli-common/
COPY scripts/pipeline/expo/eas-postinstall.mjs scripts/pipeline/expo/
RUN node scripts/ci/setup-pnpm.mjs
RUN --mount=type=cache,target=/pnpm/store,sharing=locked \
    pnpm install --frozen-lockfile --store-dir /pnpm/store --prefer-offline
COPY apps/cli/scripts/build-owned/bundledPluginMembership.ts ./apps/cli/scripts/build-owned/bundledPluginMembership.ts
COPY scripts/plugins/publishable.mjs ./scripts/plugins/publishable.mjs
COPY apps/cli/scripts/build-owned/bundledPlugins/projectionPaths.mjs ./apps/cli/scripts/build-owned/bundledPlugins/projectionPaths.mjs
COPY apps/cli/scripts/buildPublication.mjs ./apps/cli/scripts/buildPublication.mjs
COPY apps/stack/bin/hstack-exec ./apps/stack/bin/hstack-exec
COPY apps/stack/scripts/utils ./apps/stack/scripts/utils
COPY apps/stack/scripts/build/sourceWebExportArgs.mjs ./apps/stack/scripts/build/sourceWebExportArgs.mjs
COPY apps/stack/scripts/provision/linux-inotify.mjs ./apps/stack/scripts/provision/linux-inotify.mjs

# Shared deps (alpine) for web UI export embeds.
# We build the web export on the BUILDPLATFORM because the output is architecture-agnostic, and
# running Node/pnpm under QEMU for linux/arm64 has proven unstable (SIGILL).
FROM --platform=$BUILDPLATFORM ${NODE_ALPINE_IMAGE} AS deps-alpine-build
WORKDIR /repo
RUN apk add --no-cache libc6-compat python3 build-base
ENV REDISMS_DISABLE_POSTINSTALL=1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY --parents apps/*/package.json packages/*/package.json packages/plugins/*/package.json ./
COPY apps/ui/tools/postinstall ./apps/ui/tools/postinstall
COPY scripts/workspaces ./scripts/workspaces
COPY scripts/testing/vitestForwardArgs.mjs ./scripts/testing/vitestForwardArgs.mjs
COPY scripts/ci/setup-pnpm.mjs ./scripts/ci/
COPY packages/cli-common/windowsCommandInvocation.mjs ./packages/cli-common/
COPY scripts/pipeline/expo/eas-postinstall.mjs scripts/pipeline/expo/
RUN node scripts/ci/setup-pnpm.mjs
RUN --mount=type=cache,target=/pnpm/store,sharing=locked \
    pnpm install --frozen-lockfile --store-dir /pnpm/store --prefer-offline

# Shared deps (debian) for server builds (needs toolchain for native deps)
FROM ${NODE_DEBIAN_IMAGE} AS deps-debian
RUN apt-get update && apt-get install -y python3 ffmpeg make g++ build-essential && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
ENV REDISMS_DISABLE_POSTINSTALL=1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY --parents apps/*/package.json packages/*/package.json packages/plugins/*/package.json ./
COPY apps/ui/tools/postinstall ./apps/ui/tools/postinstall
COPY scripts/workspaces ./scripts/workspaces
COPY scripts/testing/vitestForwardArgs.mjs ./scripts/testing/vitestForwardArgs.mjs
COPY scripts/ci/setup-pnpm.mjs ./scripts/ci/
COPY packages/cli-common/windowsCommandInvocation.mjs ./packages/cli-common/
COPY scripts/pipeline/expo/eas-postinstall.mjs scripts/pipeline/expo/

RUN node scripts/ci/setup-pnpm.mjs
RUN --mount=type=cache,target=/pnpm/store,sharing=locked \
    pnpm install --frozen-lockfile --store-dir /pnpm/store --prefer-offline
COPY apps/cli/scripts/build-owned/bundledPluginMembership.ts ./apps/cli/scripts/build-owned/bundledPluginMembership.ts
COPY scripts/plugins/publishable.mjs ./scripts/plugins/publishable.mjs
COPY apps/cli/scripts/build-owned/bundledPlugins/projectionPaths.mjs ./apps/cli/scripts/build-owned/bundledPlugins/projectionPaths.mjs
COPY apps/cli/scripts/buildPublication.mjs ./apps/cli/scripts/buildPublication.mjs
COPY apps/stack/bin/hstack-exec ./apps/stack/bin/hstack-exec
COPY apps/stack/scripts/utils ./apps/stack/scripts/utils
COPY apps/stack/scripts/build/sourceWebExportArgs.mjs ./apps/stack/scripts/build/sourceWebExportArgs.mjs
COPY apps/stack/scripts/provision/linux-inotify.mjs ./apps/stack/scripts/provision/linux-inotify.mjs

#
# Targets
#

# Website (Vite static)
FROM deps-alpine AS website-builder
ARG WEBSITE_VARIANT=prerelease
COPY apps/website ./apps/website
RUN test -f "apps/website/index.${WEBSITE_VARIANT}.html" && cp "apps/website/index.${WEBSITE_VARIANT}.html" "apps/website/index.html"
RUN pnpm --filter @happier-dev/website run build

FROM nginxinc/nginx-unprivileged:alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e AS website
USER root
RUN apk add --no-cache curl
COPY --from=website-builder /repo/apps/website/dist /usr/share/nginx/html
RUN rm /etc/nginx/conf.d/default.conf
RUN echo 'server { \
    listen 8080; \
    server_name _; \
    root /usr/share/nginx/html; \
    \
    location = /health { \
        return 200 "ok\n"; \
    } \
    \
    location /assets/ { \
        try_files $uri =404; \
    } \
    \
    location /.well-known/ { \
        try_files $uri =404; \
    } \
    \
    location / { \
        try_files $uri $uri/ /index.html; \
    } \
}' > /etc/nginx/conf.d/default.conf
USER 101
EXPOSE 8080

# Webapp (Expo export static)
FROM deps-alpine-build AS webapp-builder
ARG HAPPIER_EMBEDDED_POLICY_ENV=preview
ARG POSTHOG_API_KEY=""
ARG POSTHOG_HOST=""
ARG SENTRY_DSN=""
ARG SENTRY_RELEASE=""
ARG EXPO_PUBLIC_HAPPIER_SERVER_URL=""
ARG EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON=""
ARG EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL=""
ARG HAPPIER_CONTROLLER_BUILD_ORIGIN=""
ARG EXPO_PUBLIC_HAPPY_SERVER_URL=""
ARG EXPO_PUBLIC_SERVER_URL=""

ENV NODE_ENV=production
ENV APP_ENV=production
# BuildKit owns the isolated build job. Use the workspace compiler's CI execution path.
ENV CI=true
ENV EXPO_PUBLIC_HAPPIER_SERVER_URL=$EXPO_PUBLIC_HAPPIER_SERVER_URL
ENV EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON=$EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON
ENV EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL=$EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL
ENV HAPPIER_CONTROLLER_BUILD_ORIGIN=$HAPPIER_CONTROLLER_BUILD_ORIGIN
ENV EXPO_PUBLIC_HAPPY_SERVER_URL=$EXPO_PUBLIC_HAPPY_SERVER_URL
ENV EXPO_PUBLIC_SERVER_URL=$EXPO_PUBLIC_SERVER_URL
ENV EXPO_PUBLIC_POSTHOG_KEY=$POSTHOG_API_KEY
ENV EXPO_PUBLIC_POSTHOG_HOST=$POSTHOG_HOST
ENV EXPO_PUBLIC_SENTRY_DSN=$SENTRY_DSN
ENV EXPO_PUBLIC_SENTRY_RELEASE=$SENTRY_RELEASE
ENV EXPO_UNSTABLE_WEB_MODAL=1
ENV HAPPIER_EMBEDDED_POLICY_ENV=$HAPPIER_EMBEDDED_POLICY_ENV
# A release image never carries a source Runner key (an empty value also stops apps/ui/.env* supplying one).
ENV EXPO_PUBLIC_HAPPIER_SOURCE_RUNNER_PUBLIC_KEY=""

COPY .github/feature-policy ./.github/feature-policy
COPY apps/ui ./apps/ui
# Protocol postinstall follows the bundled plugin entry graphs into workspace packages.
COPY packages ./packages
# Workspace postinstall builds use the CLI and Stack build tools, including workspace compiler admission.
COPY scripts ./scripts
COPY apps/cli/scripts ./apps/cli/scripts
COPY apps/stack/bin ./apps/stack/bin
COPY apps/stack/scripts ./apps/stack/scripts

# Include the declaration producers and keep the workspace builds serial.
RUN pnpm --recursive --workspace-concurrency=1 \
    --filter @happier-dev/protocol... \
    --filter @happier-dev/release-runtime... \
    --filter @happier-dev/agents... \
    --filter @happier-dev/connection-supervisor... \
    --filter @happier-dev/transfers... \
    run postinstall:real
RUN pnpm --filter @happier-dev/app run postinstall:real
# Artifact viewer discovery reads CLI declaration assets through their source codec.
COPY apps/cli/src ./apps/cli/src
COPY apps/cli/assets/bundled-plugin-manifests ./apps/cli/assets/bundled-plugin-manifests
RUN node apps/ui/scripts/prepareUiBrowserBundles.mjs
# Use the finite source UI compiler to generate Metro's inventory and locale maps.
COPY apps/cli/tsconfig.json ./apps/cli/tsconfig.json
COPY apps/server/scripts/prismaInstallLayout.mjs ./apps/server/scripts/prismaInstallLayout.mjs
ENV HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY=/repo/apps/ui/.expo/hstack/docker-source-inputs/inputs/inventory.js
RUN node --conditions=happier-source --import=./packages/cli-common/registerSourceRuntime.mjs \
    apps/stack/scripts/build/build_source_web_ui.mjs \
    "{\"repoDir\":\"/repo\",\"outputDir\":\"/repo/apps/ui/.expo/hstack/docker-source-inputs\",\"inventoryPath\":\"$HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY\"}"
COPY apps/browser-extension/tabGroupStatus.js ./apps/browser-extension/tabGroupStatus.js
RUN rm -rf apps/ui/dist
RUN pnpm --filter @happier-dev/app exec expo export --platform web --output-dir dist --max-workers 4
RUN node apps/ui/tools/voice/webVadAssets.cjs apps/ui/dist
RUN node --conditions=happier-source --import=./packages/cli-common/registerSourceRuntime.mjs apps/ui/scripts/writeWebAppCsp.mjs apps/ui/dist /repo/webapp-csp.conf /repo/webapp-standalone.conf
RUN node scripts/pipeline/release/precompress-ui-web-assets.mjs --dir apps/ui/dist --gzip-only

FROM nginxinc/nginx-unprivileged:alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e AS webapp
USER root
RUN apk add --no-cache curl jq
# The image is generic: its server URL, analytics and Sentry settings are read at container start
# (HAPPIER_WEBAPP_*), so no operator's keys are baked in.
COPY docker/webapp-runtime.sh /opt/happier/webapp-runtime.sh
COPY docker/webapp-entrypoint.sh /docker-entrypoint.d/40-happier-runtime.sh
RUN chmod +x /docker-entrypoint.d/40-happier-runtime.sh
COPY --from=webapp-builder /repo/apps/ui/dist /usr/share/nginx/html
COPY --from=webapp-builder /repo/webapp-csp.conf /etc/nginx/conf.d/happier-csp.conf
COPY --from=webapp-builder /repo/webapp-standalone.conf /etc/nginx/happier-standalone.conf
# sub_filter injects the runtime config into HTML; precompressed HTML would bypass it.
RUN find /usr/share/nginx/html -name '*.html.gz' -delete
RUN rm /etc/nginx/conf.d/default.conf
RUN echo 'types { application/javascript bundle mjs; } \
server { \
    listen 8080; \
    gzip_static on; \
    gzip_vary on; \
    add_header Content-Security-Policy "$happier_webapp_csp" always; \
    add_header Content-Security-Policy-Report-Only "$happier_webapp_csp_report_only" always; \
    sub_filter "<head>" '\''<head><script src="/happier-runtime-config.js"></script>'\''; \
    location = /happier-runtime-config.js { \
        alias /tmp/happier-runtime-config.js; \
        default_type application/javascript; \
        add_header Cache-Control "no-store"; \
    } \
    \
    location = /health { \
        return 200 "ok\n"; \
    } \
    \
    include /etc/nginx/happier-standalone.conf; \
    \
    location /_expo/ { \
        root   /usr/share/nginx/html; \
        add_header Cache-Control "public, max-age=31536000, immutable"; \
        add_header Content-Security-Policy "$happier_webapp_csp" always; \
        add_header Content-Security-Policy-Report-Only "$happier_webapp_csp_report_only" always; \
        try_files $uri =404; \
    } \
    \
    location /assets/ { \
        root   /usr/share/nginx/html; \
        add_header Cache-Control "public, max-age=31536000, immutable"; \
        add_header Content-Security-Policy "$happier_webapp_csp" always; \
        add_header Content-Security-Policy-Report-Only "$happier_webapp_csp_report_only" always; \
        try_files $uri =404; \
    } \
    \
    location /.well-known/ { \
        root   /usr/share/nginx/html; \
        try_files $uri =404; \
    } \
    \
    location / { \
        root   /usr/share/nginx/html; \
        index  index.html index.htm; \
        add_header Cache-Control "no-store"; \
        add_header Content-Security-Policy "$happier_webapp_csp" always; \
        add_header Content-Security-Policy-Report-Only "$happier_webapp_csp_report_only" always; \
        try_files $uri $uri.html $uri/index.html $uri/index.htm $uri/ /index.html /index.htm =404; \
    } \
    \
    error_page 500 502 503 504 /50x.html; \
    location = /50x.html { \
        root /usr/share/nginx/html; \
        try_files $uri @redirect_to_index; \
        internal; \
    } \
    \
    error_page 404 = @handle_404; \
    \
    location @handle_404 { \
        root /usr/share/nginx/html; \
        try_files /404.html @redirect_to_index; \
        internal; \
    } \
    \
    location @redirect_to_index { \
        return 302 /; \
    } \
}' > /etc/nginx/conf.d/default.conf
USER 101
EXPOSE 8080

# Docs (Next.js)
FROM deps-alpine AS docs-builder
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
COPY apps/docs ./apps/docs
COPY apps/ui/sources/assets/fonts ./apps/ui/sources/assets/fonts
RUN pnpm --filter docs run build

FROM ${NODE_ALPINE_IMAGE} AS docs
WORKDIR /repo
RUN apk add --no-cache libc6-compat curl
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
COPY --from=docs-builder /repo/node_modules /repo/node_modules
COPY --from=docs-builder /repo/apps/docs /repo/apps/docs
EXPOSE 3000
WORKDIR /repo/apps/docs
CMD ["node", "/repo/node_modules/next/dist/bin/next", "start"]

# Server
FROM deps-debian AS server-builder
ENV HAPPIER_BUILD_GUEST_CLI_SOURCE=public-release
ARG HAPPIER_BUILD_GUEST_CLI_CHANNEL=publicdev
ENV HAPPIER_BUILD_GUEST_CLI_CHANNEL=$HAPPIER_BUILD_GUEST_CLI_CHANNEL
ARG HAPPIER_EMBEDDED_POLICY_ENV=preview
ARG HAPPIER_BUILD_DB_PROVIDERS=""
ENV HAPPIER_BUILD_DB_PROVIDERS=$HAPPIER_BUILD_DB_PROVIDERS
ENV HAPPIER_EMBEDDED_POLICY_ENV=$HAPPIER_EMBEDDED_POLICY_ENV
COPY .github/feature-policy ./.github/feature-policy
COPY apps/server ./apps/server
COPY packages ./packages
# The source-bundle owner imports stack, CLI and UI build scripts.
COPY scripts ./scripts
COPY apps/stack/bin ./apps/stack/bin
COPY apps/stack/scripts ./apps/stack/scripts
COPY apps/cli/scripts ./apps/cli/scripts
COPY apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs ./apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs
COPY apps/cli/tsconfig*.json ./apps/cli/
COPY apps/ui/scripts ./apps/ui/scripts
# The public viewer bundled with the server draws with the app's own presenters, themes and
# fonts, so it needs the app sources. Only the bundle leaves this builder stage.
COPY apps/ui/sources ./apps/ui/sources
# Generated sources the bundle consumes: Prisma clients for the selected providers
# (runtime and the migration step) and Protocol's embedded feature policy.
RUN pnpm --filter @happier-dev/server run generate:providers \
    && node packages/protocol/scripts/generate-embedded-feature-policies.mjs
# The server runs the stack source bundle (one bundler for stacks and images), not tsx.
# It inlines workspace sources, so no workspace dist build is needed. The owner compiles
# iroh-native with the pinned toolchain (packages/iroh-native/rust-toolchain.toml);
# Rust stays in this builder stage only.
RUN curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none
ENV PATH="/root/.cargo/bin:${PATH}"
RUN for flavor in full light; do \
      if [ "$flavor" = full ]; then component=happier-server; provider=postgres; else component=happier-server-light; provider=sqlite; fi; \
      node --conditions=happier-source --import=./apps/stack/bin/localSourceRuntimeBootstrap.mjs \
        --import=./packages/cli-common/registerSourceRuntime.mjs apps/stack/scripts/build/build_source_runtime.mjs \
        "{\"repoDir\":\"/repo\",\"outputDir\":\"/repo/.server-runtime/$flavor\",\"component\":\"server\",\"serverComponent\":\"$component\",\"dbProvider\":\"$provider\"}" \
        || exit 1; \
      test -f "/repo/.server-runtime/$flavor/apps/server/sources/main.mjs" || exit 1; \
    done \
    && rm -rf /repo/.server-runtime/iroh-cargo-target /root/.cargo/registry

# Share the existing production dependency projection between server image variants.
FROM server-builder AS server-runtime
RUN node <<'NODE'
const fs = require('fs');
const path = require('path');

const repoRootDir = process.cwd();
const nodeModulesDir = path.join(repoRootDir, 'node_modules');
// Prisma writes its generated default client next to the installed @prisma/client scope.
const keepEntries = new Set(['.bin', '.prisma']);
const visitedPackageJsonPaths = new Set();
const workspacePackageJsonPaths = new Map([
  ['@happier-dev/server', path.join(repoRootDir, 'apps/server/package.json')],
  ['@happier-dev/agents', path.join(repoRootDir, 'packages/agents/package.json')],
  ['@happier-dev/cli-common', path.join(repoRootDir, 'packages/cli-common/package.json')],
  ['@happier-dev/protocol', path.join(repoRootDir, 'packages/protocol/package.json')],
  ['@happier-dev/release-runtime', path.join(repoRootDir, 'packages/release-runtime/package.json')],
]);

function topLevelEntryForPackage(packageName) {
  if (packageName.startsWith('@')) {
    const [scope, entryName] = packageName.split('/');
    return `${scope}/${entryName}`;
  }
  return packageName;
}

function packageJsonPathCandidate(baseDir, packageName) {
  if (packageName.startsWith('@')) {
    const [scope, entryName] = packageName.split('/');
    return path.join(baseDir, 'node_modules', scope, entryName, 'package.json');
  }
  return path.join(baseDir, 'node_modules', packageName, 'package.json');
}

function packageJsonPathForPackage(fromDir, packageName) {
  if (workspacePackageJsonPaths.has(packageName)) {
    return workspacePackageJsonPaths.get(packageName);
  }

  let currentDir = fromDir;
  while (true) {
    const candidatePath = packageJsonPathCandidate(currentDir, packageName);
    if (fs.existsSync(candidatePath)) {
      return candidatePath;
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir || currentDir === repoRootDir) {
      break;
    }
    currentDir = parentDir;
  }

  const fallbackPath = packageJsonPathCandidate(repoRootDir, packageName);
  if (fs.existsSync(fallbackPath)) {
    return fallbackPath;
  }

  return null;
}

function addPackageClosure(fromDir, packageName) {
  const packageJsonPath = packageJsonPathForPackage(fromDir, packageName);
  if (!packageJsonPath || visitedPackageJsonPaths.has(packageJsonPath)) {
    return;
  }

  visitedPackageJsonPaths.add(packageJsonPath);
  keepEntries.add(topLevelEntryForPackage(packageName));

  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  const dependencyNames = new Set([
    ...Object.keys(packageJson.dependencies || {}),
    ...Object.keys(packageJson.optionalDependencies || {}),
    ...Object.keys(packageJson.peerDependencies || {}),
  ]);
  const packageDir = path.dirname(packageJsonPath);

  for (const dependencyName of dependencyNames) {
    addPackageClosure(packageDir, dependencyName);
  }
}

const serverPackageJson = JSON.parse(fs.readFileSync(path.join(repoRootDir, 'apps/server/package.json'), 'utf8'));
for (const dependencyName of [
  ...Object.keys(serverPackageJson.dependencies || {}),
  ...Object.keys(serverPackageJson.optionalDependencies || {}),
]) {
  addPackageClosure(path.join(repoRootDir, 'apps/server'), dependencyName);
}

for (const entryName of fs.readdirSync(nodeModulesDir)) {
  const absoluteEntryPath = path.join(nodeModulesDir, entryName);
  if (entryName.startsWith('@')) {
    for (const scopedEntryName of fs.readdirSync(absoluteEntryPath)) {
      const scopedPath = path.join(absoluteEntryPath, scopedEntryName);
      if (!keepEntries.has(`${entryName}/${scopedEntryName}`)) {
        fs.rmSync(scopedPath, { recursive: true, force: true });
      }
    }
    if (fs.readdirSync(absoluteEntryPath).length === 0) {
      fs.rmSync(absoluteEntryPath, { recursive: true, force: true });
    }
    continue;
  }

  if (!keepEntries.has(entryName)) {
    fs.rmSync(absoluteEntryPath, { recursive: true, force: true });
  }
}
NODE

# Compose-backed stress runs reuse the same prepared runtime without a second copy.
FROM server-runtime AS server-stress
ENV NODE_ENV=production
ENV PORT=3005
ENV RUN_MIGRATIONS=1
ENV HAPPIER_SERVER_BUNDLE_DIR=/repo/.server-runtime
RUN chmod +x /repo/apps/server/scripts/run-server.sh
RUN mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 3005
CMD ["/repo/apps/server/scripts/run-server.sh"]

FROM ${NODE_DEBIAN_IMAGE} AS server
WORKDIR /repo
RUN apt-get update \
    && apt-get install -y --no-install-recommends -o APT::Keep-Downloaded-Packages=false python3 ffmpeg curl openssl openssh-client \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
ENV PORT=3005
ENV RUN_MIGRATIONS=1
ENV HAPPIER_SERVER_BUNDLE_DIR=/repo/.server-runtime
ARG SENTRY_RELEASE=""
ENV SENTRY_RELEASE=$SENTRY_RELEASE
ENV HAPPIER_RELEASE_SOURCE_SHA=$SENTRY_RELEASE
COPY --from=server-runtime --chown=node:node /repo/node_modules /repo/node_modules
COPY --from=server-runtime --chown=node:node /repo/scripts/workspaces /repo/scripts/workspaces
COPY --from=server-runtime --chown=node:node /repo/packages/agent-session-host /repo/packages/agent-session-host
COPY --from=server-runtime --chown=node:node /repo/packages/analytics /repo/packages/analytics
COPY --from=server-runtime --chown=node:node /repo/packages/cli-common/windowsCommandInvocation.mjs /repo/packages/cli-common/windowsCommandInvocation.mjs
COPY --from=server-runtime --chown=node:node /repo/apps/server /repo/apps/server
COPY --from=server-runtime --chown=node:node /repo/.server-runtime /repo/.server-runtime
COPY --from=server-runtime --chown=node:node /repo/packages/agents /repo/packages/agents
COPY --from=server-runtime --chown=node:node /repo/packages/brand /repo/packages/brand
COPY --from=server-runtime --chown=node:node /repo/packages/channels-protocol /repo/packages/channels-protocol
COPY --from=server-runtime --chown=node:node /repo/packages/cli-common /repo/packages/cli-common
COPY --from=server-runtime --chown=node:node /repo/packages/database-protocol /repo/packages/database-protocol
COPY --from=server-runtime --chown=node:node /repo/packages/databases /repo/packages/databases
COPY --from=server-runtime --chown=node:node /repo/packages/deployment-protocol /repo/packages/deployment-protocol
COPY --from=server-runtime --chown=node:node /repo/packages/deployments /repo/packages/deployments
COPY --from=server-runtime --chown=node:node /repo/packages/email-transports-protocol /repo/packages/email-transports-protocol
COPY --from=server-runtime --chown=node:node /repo/packages/forge-ci /repo/packages/forge-ci
COPY --from=server-runtime --chown=node:node /repo/packages/iroh-native /repo/packages/iroh-native
COPY --from=server-runtime --chown=node:node /repo/packages/peer-mediation /repo/packages/peer-mediation
COPY --from=server-runtime --chown=node:node /repo/packages/peer-transport /repo/packages/peer-transport
COPY --from=server-runtime --chown=node:node /repo/packages/plugin-sdk /repo/packages/plugin-sdk
COPY --from=server-runtime --chown=node:node /repo/packages/plugin-ui /repo/packages/plugin-ui
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/analytics-views /repo/packages/plugins/analytics-views
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/antigravity /repo/packages/plugins/antigravity
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/channel-discord /repo/packages/plugins/channel-discord
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/channel-email /repo/packages/plugins/channel-email
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/channel-slack /repo/packages/plugins/channel-slack
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/channel-telegram /repo/packages/plugins/channel-telegram
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/channels /repo/packages/plugins/channels
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/claude /repo/packages/plugins/claude
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/codex /repo/packages/plugins/codex
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/cursor /repo/packages/plugins/cursor
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/database-workbench /repo/packages/plugins/database-workbench
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/deploy-cloudflare /repo/packages/plugins/deploy-cloudflare
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/deploy-railway /repo/packages/plugins/deploy-railway
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/deploy-vercel /repo/packages/plugins/deploy-vercel
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/design /repo/packages/plugins/design
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/devin /repo/packages/plugins/devin
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/droid /repo/packages/plugins/droid
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/kiro /repo/packages/plugins/kiro
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/klipy /repo/packages/plugins/klipy
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-agent37 /repo/packages/plugins/machine-agent37
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-boat /repo/packages/plugins/machine-boat
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-daytona /repo/packages/plugins/machine-daytona
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-digitalocean /repo/packages/plugins/machine-digitalocean
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-e2b /repo/packages/plugins/machine-e2b
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-fly /repo/packages/plugins/machine-fly
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-freestyle /repo/packages/plugins/machine-freestyle
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-hetzner /repo/packages/plugins/machine-hetzner
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-maritime /repo/packages/plugins/machine-maritime
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-railway /repo/packages/plugins/machine-railway
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-superserve /repo/packages/plugins/machine-superserve
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-upstash-box /repo/packages/plugins/machine-upstash-box
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/machine-vercel /repo/packages/plugins/machine-vercel
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/review-coderabbit /repo/packages/plugins/review-coderabbit
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/review-deepsec /repo/packages/plugins/review-deepsec
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/scm-github /repo/packages/plugins/scm-github
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/scm-gitlab /repo/packages/plugins/scm-gitlab
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/seo /repo/packages/plugins/seo
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/social /repo/packages/plugins/social
COPY --from=server-runtime --chown=node:node /repo/packages/plugins/telemetry /repo/packages/plugins/telemetry
COPY --from=server-runtime --chown=node:node /repo/packages/privacy-kit /repo/packages/privacy-kit
COPY --from=server-runtime --chown=node:node /repo/packages/protocol /repo/packages/protocol
COPY --from=server-runtime --chown=node:node /repo/packages/railway-api /repo/packages/railway-api
COPY --from=server-runtime --chown=node:node /repo/packages/release-runtime /repo/packages/release-runtime
COPY --from=server-runtime --chown=node:node /repo/packages/session-core /repo/packages/session-core
COPY --from=server-runtime --chown=node:node /repo/packages/seo-protocol /repo/packages/seo-protocol
COPY --from=server-runtime --chown=node:node /repo/packages/transfers /repo/packages/transfers
COPY --from=server-runtime --chown=node:node /repo/packages/triage-protocol /repo/packages/triage-protocol
COPY --from=server-runtime --chown=node:node /repo/packages/triage-sources /repo/packages/triage-sources
COPY --from=server-runtime --chown=node:node /repo/packages/vercel-api /repo/packages/vercel-api
COPY --from=server-runtime /repo/apps/server/scripts/run-server.sh /usr/local/bin/run-server
RUN chmod 0755 /usr/local/bin/run-server
# run-server's migration step uses pnpm; install the root packageManager pin (sha512-verified) at build time.
COPY --from=server-runtime --chown=node:node /repo/package.json /repo/package.json
COPY scripts/ci/setup-pnpm.mjs ./scripts/ci/
COPY scripts/workspaces/execPnpmCommand.mjs ./scripts/workspaces/
COPY packages/cli-common/windowsCommandInvocation.mjs ./packages/cli-common/
# The image carries a pruned production node_modules; pnpm must not try to reinstall before running scripts.
ENV pnpm_config_verify_deps_before_run=false
RUN node scripts/ci/setup-pnpm.mjs
RUN mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 3005
CMD ["run-server"]

# Convenience: worker image variant (same bits, different defaults)
FROM server AS server-worker
ENV SERVER_ROLE=worker

# Local relay server image for source-backed release candidate upgrade QA.
FROM server AS relay-server-local-source
USER root
RUN mkdir -p /opt/happier/ui-web \
    && chown -R node:node /opt/happier
COPY --from=webapp-builder --chown=node:node /repo/apps/ui/dist /opt/happier/ui-web
ENV HAPPIER_SERVER_FLAVOR=light
ENV HAPPY_SERVER_FLAVOR=light
ENV HAPPIER_DB_PROVIDER=sqlite
ENV HAPPY_DB_PROVIDER=sqlite
ENV HAPPIER_SERVER_LIGHT_DATA_DIR=/data
ENV HAPPY_SERVER_LIGHT_DATA_DIR=/data
ENV HAPPIER_SERVER_UI_DIR=/opt/happier/ui-web
ENV HAPPIER_SERVER_UI_PREFIX=/
ENV HAPPIER_SERVER_UI_REQUIRED=1
ENV HAPPIER_SQLITE_AUTO_MIGRATE=1
USER node

# Relay server (self-host default: light + sqlite)
FROM debian:13.8-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS relay-artifacts
ARG TARGETARCH
ARG HAPPIER_RELEASE_BASE_URL="https://github.com/happier-dev/happier/releases/download"
ARG HAPPIER_RELAY_SERVER_RELEASE_TAG=""
ARG HAPPIER_RELAY_SERVER_VERSION=""
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tar \
    && rm -rf /var/lib/apt/lists/*
COPY scripts/pipeline/docker/fetch-verified-release-artifact.sh /usr/local/bin/fetch-verified-release-artifact
COPY .github/actions/bootstrap-minisign/bootstrap-minisign.sh /tmp/bootstrap-minisign.sh
RUN install "$(bash /tmp/bootstrap-minisign.sh)/minisign" /usr/local/bin/minisign
COPY scripts/release/installers/happier-release.pub scripts/release/installers/happier-release2.pub /tmp/
RUN chmod +x /usr/local/bin/fetch-verified-release-artifact
RUN set -eux; \
    case "$TARGETARCH" in \
      amd64) artifact_arch="x64" ;; \
      arm64) artifact_arch="arm64" ;; \
      *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    fetch-verified-release-artifact \
      --base-url "$HAPPIER_RELEASE_BASE_URL" \
      --release-tag "$HAPPIER_RELAY_SERVER_RELEASE_TAG" \
      --product happier-server \
      --version "$HAPPIER_RELAY_SERVER_VERSION" \
      --os linux \
      --arch "$artifact_arch" \
      --dest /opt/happier/server \
      --pubkey /tmp/happier-release.pub \
      --pubkey2 /tmp/happier-release2.pub; \
    rm -rf /opt/happier/server/generated/mysql-client; \
    case "$TARGETARCH" in \
      amd64) \
        rm -rf /opt/happier/server/node_modules/@img/sharp-libvips-linuxmusl-x64 \
               /opt/happier/server/node_modules/@img/sharp-linuxmusl-x64 ;; \
      arm64) \
        rm -rf /opt/happier/server/node_modules/@img/sharp-libvips-linuxmusl-arm64 \
               /opt/happier/server/node_modules/@img/sharp-linuxmusl-arm64 ;; \
    esac

FROM debian:13.8-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS relay-server
WORKDIR /opt/happier/server
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl openssl sqlite3 \
    && rm -rf /var/lib/apt/lists/*
RUN useradd -m -s /bin/bash happier \
    && mkdir -p /data /opt/happier/server \
    && chown -R happier:happier /data /opt/happier
COPY --from=relay-artifacts --chown=happier:happier /opt/happier/server /opt/happier/server
COPY --from=server-builder /repo/apps/server/scripts/run-server.sh /usr/local/bin/run-server
RUN chmod +x /usr/local/bin/run-server
ARG SENTRY_RELEASE=""
ENV SENTRY_RELEASE=$SENTRY_RELEASE
ENV HAPPIER_RELEASE_SOURCE_SHA=$SENTRY_RELEASE
ARG SENTRY_SERVER_CENTRAL_DSN=""
ENV HAPPIER_SENTRY_CENTRAL_DSN=$SENTRY_SERVER_CENTRAL_DSN
# Central reporting is the operator's opt-in (HAPPIER_SENTRY_USE_CENTRAL_DSN=1); self-hosted images send nothing by default.
ENV NODE_ENV=production
ENV PORT=3005
ENV HAPPIER_SERVER_FLAVOR=light
ENV HAPPY_SERVER_FLAVOR=light
ENV HAPPIER_DB_PROVIDER=sqlite
ENV HAPPY_DB_PROVIDER=sqlite
ENV HAPPIER_SERVER_LIGHT_DATA_DIR=/data
ENV HAPPY_SERVER_LIGHT_DATA_DIR=/data
ENV HAPPIER_SERVER_UI_DIR=/opt/happier/server/ui-web/current
ENV HAPPIER_SERVER_UI_PREFIX=/
ENV HAPPIER_SERVER_UI_REQUIRED=1
ENV HAPPIER_SQLITE_AUTO_MIGRATE=1
ENV HAPPIER_SQLITE_MIGRATIONS_DIR=/opt/happier/server/prisma/sqlite/migrations
ENV HAPPY_SQLITE_MIGRATIONS_DIR=/opt/happier/server/prisma/sqlite/migrations
USER happier
EXPOSE 3005
VOLUME ["/data"]
CMD ["run-server", "/opt/happier/server/happier-server"]

# Default target when building without --target
FROM server AS default
