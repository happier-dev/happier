FROM debian:13.8-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS builder

RUN apt-get update \
    && apt-get install --yes --no-install-recommends sqlite3 \
    && mkdir -p /rootfs/usr/bin /rootfs/usr/share/doc \
    && cp /usr/bin/sqlite3 /rootfs/usr/bin/sqlite3 \
    && ldd /usr/bin/sqlite3 > /tmp/sqlite3-libraries \
    && awk '{ for (i = 1; i <= NF; i++) if ($i ~ /^\//) print $i }' /tmp/sqlite3-libraries \
        | xargs -r cp --parents --dereference --target-directory=/rootfs \
    && cp --parents /usr/share/doc/sqlite3/copyright /rootfs

FROM scratch
COPY --from=builder /rootfs/ /
ENTRYPOINT ["/usr/bin/sqlite3"]
