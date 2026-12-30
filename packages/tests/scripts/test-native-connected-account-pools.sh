#!/usr/bin/env bash
set -euo pipefail

skip() {
  printf 'Skipped native connected-account pools: %s\n' "$1"
  exit 0
}

[[ $(uname -s) == Linux ]] || skip 'requires Linux'
for tool in unshare bwrap ip openssl node; do
  command -v "$tool" >/dev/null || skip "requires $tool"
done
bwrap_help=$(bwrap --help)
[[ $bwrap_help == *--overlay-src* ]] || skip 'requires bubblewrap with overlay mounts'
unshare --user --map-root-user --net --cgroup bwrap --unshare-user --unshare-pid \
  --ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib64 /lib64 /usr/bin/true \
  2>/dev/null || skip 'user and network namespaces or bubblewrap are unavailable'

root=$(cd -- "$(dirname -- "$0")/../../.." && pwd -P)
# A detached source worktree may use the primary checkout's already prepared runtime assets.
assets=$root
if [[ ! -d $root/node_modules ]]; then
  common=$(git -C "$root" rev-parse --path-format=absolute --git-common-dir)
  assets=$(dirname -- "$common")
fi
custody=apps/cli/tools/unpacked/happier-process-custody
native=packages/iroh-native/native
[[ -x $assets/$native/happier-session-holder.linux-$(node -p 'process.arch') ]] ||
  skip 'the staged native Session holder is missing'
[[ -x $assets/$custody ]] || skip 'the staged native process-custody helper is missing'
[[ -d $assets/apps/server/generated && -f $assets/node_modules/vitest/vitest.mjs ]] ||
  skip 'requires workspace dependencies and generated server clients'

claude=${CLAUDE_BIN:-$(command -v claude || true)}
codex=${CODEX_BIN:-$(command -v codex || true)}
[[ -x $claude && -x $codex ]] || skip 'set CLAUDE_BIN and CODEX_BIN to the installed native programs'
claude=$(realpath -- "$claude")
codex=$(realpath -- "$codex")
node=$(realpath -- "$(command -v node)")

work=$(mktemp -d)
trap 'chmod -R u+rwX -- "$work"; rm -rf -- "$work"' EXIT
mkdir "$work"/{etc,upper,overlay}
hosts=(api.anthropic.com console.anthropic.com platform.claude.com claude.ai mcp-proxy.anthropic.com
       statsig.anthropic.com api.openai.com chatgpt.com auth.openai.com ab.chatgpt.com openrouter.ai)
printf '127.0.0.1 localhost\n160.79.104.10 %s\n' "${hosts[*]}" > "$work/etc/hosts"
printf 'hosts: files\n' > "$work/etc/nsswitch.conf"
printf 'box:x:1001:1001::/home/box:/bin/bash\n' > "$work/etc/passwd"
printf -v sans 'DNS:%s,' "${hosts[@]}"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=Pool Test CA' \
  -addext basicConstraints=critical,CA:TRUE -keyout "$work/etc/ca.key" -out "$work/etc/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj '/CN=api.anthropic.com' \
  -keyout "$work/etc/vendor.key" -out "$work/etc/vendor.csr" 2>/dev/null
openssl x509 -req -in "$work/etc/vendor.csr" -CA "$work/etc/ca.pem" -CAkey "$work/etc/ca.key" \
  -CAcreateserial -days 1 -extfile <(printf 'subjectAltName=%s\n' "${sans%,}") -out "$work/etc/vendor.pem" 2>/dev/null
cat /etc/ssl/certs/ca-certificates.crt "$work/etc/ca.pem" > "$work/etc/ca-bundle.pem"

mounts=(--ro-bind "$assets/node_modules" "$root/node_modules"
        --ro-bind "$assets/apps/server/generated" "$root/apps/server/generated"
        --ro-bind "$assets/$custody" "$root/$custody"
        --ro-bind "$assets/$native" "$root/$native")
# Worker checkouts link external packages into the prepared dependency cache.
# Mount only that installation, and create Vite's mount points in the worker's own checkout.
if [[ -L $assets/node_modules/.installed ]]; then
  installation=$(realpath -- "$assets/node_modules/.installed")
  mounts+=(--ro-bind "$installation" "$installation")
  mkdir -p "$assets/packages/tests/node_modules/.vite-temp" "$assets/node_modules/.vite"
fi
while IFS= read -r -d '' directory; do
  relative=${directory#"$assets"/}
  if [[ -d $root/${relative%/node_modules} ]]; then
    mounts+=(--ro-bind "$directory" "$root/$relative")
  fi
done < <(find "$assets/apps" "$assets/packages" -name node_modules -type d -prune -print0)
# Only mount the selected programs and Codex's adjacent runtime executables.
programs=(--ro-bind "$claude" /fixture/bin/claude
          --ro-bind "$codex" /fixture/bin/codex
          --ro-bind "$node" /fixture/bin/node)
pi_env=()
if [[ -n ${PI_ENTRYPOINT:-} ]]; then
  pi=$(realpath -- "$PI_ENTRYPOINT")
  [[ -f $pi && $pi == */node_modules/* ]] || skip 'PI_ENTRYPOINT must point into an installed Pi workspace'
  pi_workspace=${pi%%/node_modules/*}
  programs+=(--ro-bind "$pi_workspace" /fixture/pi)
  pi_env+=(--setenv HAPPIER_PI_PATH "/fixture/pi/${pi#"$pi_workspace"/}")
fi
for companion in codex-code-mode-host codex-exec-server; do
  if [[ -x ${codex%/*}/$companion ]]; then
    programs+=(--ro-bind "${codex%/*}/$companion" "/fixture/bin/$companion")
  fi
done
# Allow a scenario to refuse a cold gateway start inside the isolated box.
managed_gateway=apps/cli/tools/unpacked/happier-cliproxyapi-managed
if [[ -x $assets/$managed_gateway ]]; then
  cat > "$work/gateway-launch" <<'GATEWAY'
#!/bin/bash
if [[ -f /fixture/logs/refuse-managed-gateway ]]; then
  touch /fixture/logs/refused-managed-gateway
  exit 2
fi
exec /fixture/bin/happier-cliproxyapi-managed "$@"
GATEWAY
  chmod +x "$work/gateway-launch"
  programs+=(--ro-bind "$assets/$managed_gateway" /fixture/bin/happier-cliproxyapi-managed
             --ro-bind "$work/gateway-launch" "$root/$managed_gateway")
fi
# Keep the fixture's isolated source overlay separate from installed binaries and dependencies.
mask=()
[[ ! -d $root/.project ]] || mask+=(--tmpfs "$root/.project")

# The cgroup namespace keeps the worker's resource limits while presenting a
# self-contained host to the boxed daemon, which has no host systemd bus.
vite_mounts=()
for relative in packages/tests/node_modules/.vite-temp node_modules/.vite; do
  [[ ! -d $assets/$relative ]] || vite_mounts+=(--tmpfs "$root/$relative")
done

unshare --user --map-root-user --net --cgroup --kill-child bash -eu -c '
  ip link set lo up
  ip addr add 160.79.104.10/32 dev lo
  echo 0 > /proc/sys/net/ipv4/ip_unprivileged_port_start
  exec "$@"
' _ bwrap --die-with-parent --unshare-user --uid 1001 --gid 1001 --unshare-pid \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --ro-bind /etc/ssl /etc/ssl --ro-bind-try /etc/alternatives /etc/alternatives \
  --ro-bind "$work/etc/ca-bundle.pem" /etc/ssl/certs/ca-certificates.crt \
  --ro-bind "$work/etc/hosts" /etc/hosts --ro-bind "$work/etc/nsswitch.conf" /etc/nsswitch.conf \
  --ro-bind "$work/etc/passwd" /etc/passwd --proc /proc --dev /dev \
  --tmpfs /home --dir /home/box --tmpfs /tmp --tmpfs /fixture/logs \
  --ro-bind "$work/etc/vendor.key" /fixture/tls/vendor.key --ro-bind "$work/etc/vendor.pem" /fixture/tls/vendor.pem \
  --ro-bind "$work/etc/ca.pem" /fixture/tls/ca.pem \
  --overlay-src "$root" --overlay "$work/upper" "$work/overlay" "$root" "${mounts[@]}" "${programs[@]}" "${mask[@]}" \
  "${vite_mounts[@]}" "${pi_env[@]}" \
  --chdir "$root/packages/tests" --clearenv --setenv HOME /home/box --setenv TERM dumb --setenv LANG C.UTF-8 \
  --setenv PATH "/fixture/bin:$root/node_modules/.bin:/usr/bin:/bin" \
  --setenv VITEST_FS_MODULE_CACHE 0 --setenv NODE_EXTRA_CA_CERTS /fixture/tls/ca.pem --setenv SSL_CERT_FILE /etc/ssl/certs/ca-certificates.crt \
  --setenv HAPPIER_E2E_POOL_VENDOR_TLS_DIR /fixture/tls --setenv HAPPIER_E2E_LOGS_DIR /fixture/logs \
  --setenv HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR /tmp/server-light-templates \
  --setenv HAPPIER_CLI_TEST_SKIP_BUILD 1 --setenv HAPPIER_E2E_PROVIDER_SKIP_SERVER_GENERATE 1 \
  --setenv HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT 1 --setenv HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD 1 \
  bash -eu -c '
    if ! claude --version || ! codex --version; then
      printf "%s\n" "Skipped native connected-account pools: CLAUDE_BIN and CODEX_BIN must point to working native programs."
      exit 0
    fi
    node ../../packages/protocol/scripts/generate-embedded-feature-policies.mjs
    # Prepare the standard blank SQLite template from installed source, with no package-manager launch.
    (
      cd ../../apps/server
      node ./scripts/runTsx.mjs --tsconfig ./tsconfig.exec.json ./scripts/schemaSync.ts --quiet
      TSX_TSCONFIG_PATH=./tsconfig.exec.json node --conditions=happier-source --import tsx --input-type=module <<"JS"
import { resolve } from "node:path";
import { runSqliteMigrationDeploy } from "./scripts/migrate.sqlite.deploy.ts";
import {
  createServerLightTemplateCacheKey, prepareCachedDataDir, resolveServerLightTemplateCacheRoot,
} from "../../packages/tests/src/testkit/process/serverLightTemplateCache.mjs";

const rootDir = resolve("../..");
await prepareCachedDataDir({
  cacheRootDir: resolveServerLightTemplateCacheRoot(rootDir),
  templateKey: await createServerLightTemplateCacheKey({ rootDir, provider: "sqlite" }),
  targetDir: "/tmp/server-light-template-check",
  buildTemplateInto: dataDir => runSqliteMigrationDeploy({
    env: { ...process.env, HAPPIER_SERVER_LIGHT_DATA_DIR: dataDir, HAPPIER_DB_PROVIDER: "sqlite" },
    runSchemaSync: async () => {}, // The source sync above also establishes the cache key.
  }),
});
JS
    )
    exec node ../../node_modules/vitest/vitest.mjs run --config vitest.core.slow.config.ts \
      suites/core-e2e/connectedServices.nativePools.slow.e2e.test.ts "$@"
  ' _ "$@"
