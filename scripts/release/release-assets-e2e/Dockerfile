FROM node:24.23.0-bookworm@sha256:9a870218441ce75f25e49dff2ab2a8eefd47004b77da810b4b51986adf4cffcc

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
