FROM node:26.15.1-bookworm@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be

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
