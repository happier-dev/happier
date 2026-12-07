# The 1.1.0 crates are published before an upstream 1.1.0 container image.
# Build the published relay source against its lock with the rustls security update.
FROM rust:1.94.0-bookworm@sha256:365468470075493dc4583f47387001854321c5a8583ea9604b297e67f01c5a4f AS builder
ARG IROH_RELAY_VERSION=1.1.0
RUN cargo info "iroh-relay@${IROH_RELAY_VERSION}" --registry crates-io \
    && cp -R "${CARGO_HOME}"/registry/src/*/"iroh-relay-${IROH_RELAY_VERSION}" /tmp/iroh-relay \
    && cd /tmp/iroh-relay \
    && cargo update -p rustls --precise 0.23.46 \
    && cargo install --path . --locked --features server \
    && mkdir -p /licenses \
    && cp LICENSE-BSD3 /licenses/THIRD-PARTY-NOTICES \
    && cp README.md /licenses/UPSTREAM-README.md

FROM debian:bookworm-slim@sha256:88200866dfff7ea7f5cbcb6ec7c8a701889efe6fe859fe64d6990e4b07ea4171
RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0555 /etc/iroh
COPY --from=builder /usr/local/cargo/bin/iroh-relay /usr/local/bin/iroh-relay
COPY LICENSE-MIT /usr/share/doc/iroh-relay/LICENSE-MIT
COPY --from=builder /licenses/THIRD-PARTY-NOTICES /usr/share/doc/iroh-relay/THIRD-PARTY-NOTICES
COPY --from=builder /licenses/UPSTREAM-README.md /usr/share/doc/iroh-relay/UPSTREAM-README.md
COPY --chmod=0444 relay.toml /etc/iroh/relay.toml
COPY --chmod=0555 configure-and-run.sh /usr/local/bin/configure-and-run

USER 65532:65532
EXPOSE 80/tcp 443/tcp 7842/udp 9090/tcp
STOPSIGNAL SIGINT
ENTRYPOINT ["/usr/local/bin/configure-and-run"]
