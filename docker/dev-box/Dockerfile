# syntax=docker/dockerfile:1

FROM debian:13.8-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS devbox-artifacts
ARG TARGETARCH
ARG HAPPIER_RELEASE_BASE_URL="https://github.com/happier-dev/happier/releases/download"
ARG HAPPIER_DEVBOX_CLI_RELEASE_TAG=""
ARG HAPPIER_DEVBOX_CLI_VERSION=""

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl tar nodejs \
  && rm -rf /var/lib/apt/lists/*

COPY scripts/pipeline/docker/fetch-verified-release-artifact.sh /usr/local/bin/fetch-verified-release-artifact
COPY .github/actions/bootstrap-minisign/bootstrap-minisign.sh /tmp/bootstrap-minisign.sh
RUN install "$(bash /tmp/bootstrap-minisign.sh)/minisign" /usr/local/bin/minisign
COPY scripts/release/installers/happier-release.pub scripts/release/installers/happier-release2.pub /tmp/
COPY packages/cli-common/cliDistBuildManifest.cjs /tmp/cliDistBuildManifest.cjs
RUN chmod +x /usr/local/bin/fetch-verified-release-artifact

RUN set -eux; \
  case "$TARGETARCH" in \
    amd64) artifact_arch="x64" ;; \
    arm64) artifact_arch="arm64" ;; \
    *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
  esac; \
  fetch-verified-release-artifact \
    --base-url "$HAPPIER_RELEASE_BASE_URL" \
    --release-tag "$HAPPIER_DEVBOX_CLI_RELEASE_TAG" \
    --product happier \
    --version "$HAPPIER_DEVBOX_CLI_VERSION" \
    --os linux \
    --arch "$artifact_arch" \
    --dest /opt/happier/cli \
    --pubkey /tmp/happier-release.pub \
    --pubkey2 /tmp/happier-release2.pub; \
  tools=/opt/happier/cli/tools/unpacked; \
  mkdir -p "$tools"; \
  for product in happier-difftastic happier-cliproxyapi-managed; do \
    case "$product" in \
      happier-difftastic) binary=difft ;; \
      *) binary="$product" ;; \
    esac; \
    if [ -x "$tools/$binary" ]; then continue; fi; \
    fetch-verified-release-artifact \
      --base-url "$HAPPIER_RELEASE_BASE_URL" \
      --release-tag "$HAPPIER_DEVBOX_CLI_RELEASE_TAG" \
      --product "$product" \
      --version "$HAPPIER_DEVBOX_CLI_VERSION" \
      --os linux \
      --arch "$artifact_arch" \
      --dest /tmp/cli-tool \
      --pubkey /tmp/happier-release.pub \
      --pubkey2 /tmp/happier-release2.pub; \
    test -x "/tmp/cli-tool/$binary"; \
    cp /tmp/cli-tool/* "$tools/"; \
    if [ "$product" = happier-cliproxyapi-managed ]; then \
      node -e 'require("/tmp/cliDistBuildManifest.cjs").writeCliRuntimeAssetBuildManifest({runtimeRoot:"/opt/happier/cli",entrypoint:"/opt/happier/cli/package-dist/index.mjs",relativePath:"tools/unpacked/happier-cliproxyapi-managed"})'; \
    fi; \
  done

FROM debian:13.8-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS devbox

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    ffmpeg \
    git \
    libatomic1 \
    openssh-client \
    python3 \
    tar \
  && rm -rf /var/lib/apt/lists/*

RUN useradd -m -s /bin/bash happier \
  && mkdir -p /opt/happier/cli /home/happier/.local/bin /home/happier/.npm-global /workspace \
  && chown -R happier:happier /home/happier /opt/happier /workspace

ENV NPM_CONFIG_PREFIX=/home/happier/.npm-global
ENV PATH=/opt/happier/cli:/home/happier/.local/bin:/home/happier/.npm-global/bin:$PATH

COPY --from=devbox-artifacts --chown=happier:happier /opt/happier/cli /opt/happier/cli
RUN chmod +x /opt/happier/cli/happier \
  && ln -sf /opt/happier/cli/happier /usr/local/bin/happier

COPY docker/dev-box/entrypoint.sh /usr/local/bin/happier-dev-box-entrypoint
RUN chmod +x /usr/local/bin/happier-dev-box-entrypoint

USER happier
WORKDIR /workspace

ENTRYPOINT ["happier-dev-box-entrypoint"]
CMD ["bash"]
