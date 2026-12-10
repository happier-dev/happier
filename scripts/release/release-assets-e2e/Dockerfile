FROM node:26.14.0-bookworm@sha256:9f86aa4ebc43c4d83c6c53ed61ec5b969a5204c6c59af9ff36a1d566b9b6218f

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    git \
    openssh-client \
    procps \
    python3 \
    make \
    g++ \
  && rm -rf /var/lib/apt/lists/*

# Released Stack installers under test still bootstrap Yarn-based checkouts.
# Current source checkouts provision their pinned pnpm through setup-pnpm.mjs.
RUN test "$(yarn --version)" = "1.22.22"

WORKDIR /work

COPY bin/ /opt/happier-npm-e2e/bin/
