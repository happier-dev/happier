#!/usr/bin/env bash
# Controller-side launcher for exact-revision App-only QA on nl4.
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }

worker() {
  local label=$1 revision=$2 home_origin=$3 reuse_label=$4 home_wait=$5
  local target_home="$HOME/.happier/dev-targets/nl4"
  local seat="$target_home/app-seats/$label" checkout="$target_home/app-seats/$label/checkout"
  local repo="$target_home/app-seats/source.git" stack="app-seat-$label"
  local unit="app-seat-$label-metro.service" https_port metro_port cgroup pid found response
  local report="$seat/install.log" status_route warning=none port_selected=false

  if [[ $reuse_label == - ]]; then reuse_label=; fi
  umask 077
  export PATH="$target_home/cache/pnpm-toolchain/bin:$PATH"
  export HAPPIER_STACK_STORAGE_DIR="$target_home/stack-state"
  if [[ -f "$seat/source.bundle" ]]; then
    git -C "$repo" -c gc.auto=0 fetch --no-tags "$seat/source.bundle" "refs/heads/seat:refs/app-seats/revisions/$revision"
    rm "$seat/source.bundle"
  fi
  if [[ -n "$reuse_label" ]]; then
    checkout="$target_home/app-seats/$reuse_label/checkout"
    [[ -d "$checkout/node_modules/.pnpm" && $(git -C "$checkout" rev-parse HEAD) == "$revision" ]] ||
      fail "Seat $reuse_label has no installed checkout at $revision"
    warning="reused $reuse_label (see $target_home/app-seats/$reuse_label/install.log)"
  else
    git -C "$repo" worktree add --detach "$checkout" "$revision" >&2
  fi
  cd "$checkout"
  local pinned_pnpm
  pinned_pnpm=$(node -p "require('./package.json').packageManager.match(/^pnpm@([^+]+)\\+/)[1]")
  if [[ $(cd / && pnpm --version) != "$pinned_pnpm" ]]; then
    export npm_config_prefix="$seat/pnpm"
    export PATH="$npm_config_prefix/bin:$PATH"
    node scripts/ci/setup-pnpm.mjs >&2
  fi

  if [[ -n "$reuse_label" ]]; then
    printf 'Using checkout and dependencies from %s\n' "$reuse_label" >&2
  elif systemd-run --user --unit="app-seat-$label-install" --wait --pipe --collect \
      -p "WorkingDirectory=$checkout" --setenv="PATH=$PATH" --setenv="HOME=$HOME" --setenv=CI=1 \
      --setenv=HAPPIER_INSTALL_SCOPE=agents,cli-common,connection-supervisor,model-packs,peer-mediation,plugin-sdk,protocol,release-runtime,session-core,transfers \
      pnpm --filter '@happier-dev/app...' --filter '@happier-dev/stack...' install --frozen-lockfile \
      2>&1 | tee "$report" >&2; then
    :
  else
    local install_exit=$?
    [[ -d node_modules/.pnpm ]] &&
      node -e "for (const name of ['expo', 'react-native', 'react-dom']) require.resolve(name, { paths: ['./apps/ui'] })" &&
      grep -Eq 'ELIFECYCLE|ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL|ERR_PNPM_EXECUTOR_LIFECYCLE_SCRIPT_FAILED' "$report" &&
      ! grep -Eq 'ERR_PNPM_(FETCH|NO_MATCHING_VERSION|LOCKFILE|OUTDATED_LOCKFILE)|ENOSPC' "$report" ||
      fail "Install failed before a usable App dependency tree was established (exit $install_exit). See $report."
    warning="postinstall exit $install_exit ($report)"
    printf 'Warning: %s\n' "$warning" >&2
  fi

  # PDFJS-GEN-DRIFT-1218: Stack preparation can regenerate this tracked output
  # after the scoped install, so apply the exception before starting Stack.
  local pdf_bundle=apps/ui/sources/components/ui/media/pdf/pdfjsWebViewBundle.generated.ts
  if [[ -z "$reuse_label" ]] && git ls-files --error-unmatch -- "$pdf_bundle" >/dev/null 2>&1; then
    git update-index --assume-unchanged -- "$pdf_bundle"
  fi
  [[ $(git rev-parse HEAD) == "$revision" && -z $(git status --porcelain) ]] ||
    fail "App checkout must be clean at $revision"

  # Hold the selected pair until Metro has bound and Serve has claimed HTTPS.
  # Each lane can prepare independently and only contends for a candidate pair.
  local serve_config
  # The pair range is only an ingress namespace; each candidate is checked for a
  # listener and an existing Serve claim, so a wider range cannot collide.
  for https_port in {9480..9599}; do
    metro_port=$((https_port + 10000))
    exec 9>"$target_home/app-seats/port-$https_port.lock"
    flock -n 9 || continue
    [[ -z $(ss -ltnH "( sport = :$https_port or sport = :$metro_port )") ]] || continue
    serve_config=$(sudo -n tailscale serve status --json)
    if node -e 'const c = JSON.parse(process.argv[1]); process.exit(c?.TCP?.[process.argv[2]] ? 0 : 1)' "$serve_config" "$https_port"; then
      continue
    fi
    port_selected=true
    break
  done
  "$port_selected" || fail 'No free App seat port pair on nl4'

  local hstack="$checkout/apps/stack/bin/hstack.mjs"
  node "$hstack" stack new "$stack" --repo="$checkout" --server=happier-server-light --db-provider=sqlite --no-copy-auth --non-interactive >&2
  node "$hstack" stack env "$stack" set HAPPIER_STACK_RUNTIME_MODE=source \
    "HAPPIER_STACK_EXPO_PINNED_REVISION=$revision" "HAPPIER_STACK_EXPO_DEV_PORT=$metro_port" HAPPIER_STACK_EXPO_HOST=localhost >&2
  if [[ $home_wait != default ]]; then
    node "$hstack" stack env "$stack" set "HAPPIER_STACK_SERVER_READY_TIMEOUT_MS=$home_wait" >&2
  fi
  systemd-run --user --unit="$unit" -p KillMode=control-group -p "WorkingDirectory=$checkout" \
    --setenv="PATH=$PATH" --setenv="HOME=$HOME" --setenv="HAPPIER_STACK_STORAGE_DIR=$HAPPIER_STACK_STORAGE_DIR" \
    "$(command -v node)" "$hstack" stack dev "$stack" --no-server "--server-url=$home_origin" \
    --no-daemon --no-dev-targets --no-browser --no-watch >&2
  printf 'Waiting for %s on port %s\n' "$unit" "$metro_port" >&2
  status_route="http://127.0.0.1:$metro_port/status"
  while :; do
    systemctl --user is-active --quiet "$unit" ||
      fail "Metro exited. On nl4 run journalctl --user -u $unit --invocation=0."
    response=$(curl -fsS --max-time 2 "$status_route" 2>/dev/null || true)
    if [[ $response == packager-status:running ]]; then break; fi
    sleep 2
  done
  cgroup=$(systemctl --user show "$unit" --property=ControlGroup --value)
  found=false
  while read -r pid; do
    [[ -n "$pid" ]] || continue
    [[ -n "$cgroup" ]] && awk -F: -v unit="$cgroup" '$3 == unit || index($3, unit "/") == 1 { found = 1 } END { exit !found }' "/proc/$pid/cgroup" ||
      fail "Listener PID $pid on port $metro_port is outside $unit"
    found=true
  done < <(ss -ltnpH "sport = :$metro_port" | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u)
  "$found" || fail "No listener PID identified on Metro port $metro_port"

  sudo -n tailscale serve --bg "--https=$https_port" "http://127.0.0.1:$metro_port" >&2
  printf 'https://nldw3-5-36-32.tailfce179.ts.net:%s\n%s\n' "$https_port" "$metro_port"
  printf '%s\n' "$warning"
}

[[ $# == 3 ]] || fail "Usage: $0 <label> <full commit> <home origin>"
label=$1
revision=$2
home_origin=$3
reuse_label=${HAPPIER_QA_APP_REUSE_LABEL:--}
home_wait=${HAPPIER_STACK_SERVER_READY_TIMEOUT_MS:-default}
[[ $label =~ ^[a-z0-9]+(-[a-z0-9]+)*$ && ${#label} -le 40 ]] || fail 'Use a fresh lowercase alphanumeric label with optional hyphens (up to 40 characters)'
[[ $reuse_label == - || $reuse_label =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || fail 'Use the label of an existing App seat for reuse'
[[ $home_wait == default || $home_wait =~ ^[0-9]+$ ]] || fail 'Pass the Stack Home readiness timeout in milliseconds'
[[ $revision =~ ^[0-9a-f]{40}$ && $(git cat-file -t "$revision") == commit ]] || fail 'Pass a full commit SHA present in this checkout'
[[ $home_origin =~ ^https?://[a-zA-Z0-9][a-zA-Z0-9.-]*(:[0-9]+)?$ ]] || fail 'Pass the HTTP(S) Home origin without a path'

ssh_config="$HOME/.happier/stacks/repo-dev-a1cc5e0671/dev-target-ssh/nl4/ssh.config"
target=happier-dev-target-nl4
remote() { ssh -F "$ssh_config" -o BatchMode=yes -o ControlPath=none "$target" "$@"; }

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
base=$(remote bash -s -- "$label" "$revision" <<'REMOTE'
set -euo pipefail
umask 077
state="$HOME/.happier/dev-targets/nl4/app-seats"
repo="$state/source.git"
git -C "$repo" rev-parse --is-bare-repository >/dev/null
mkdir "$state/$1"
if ! git -C "$repo" cat-file -e "$2^{commit}" 2>/dev/null; then
  git -C "$repo" rev-parse refs/app-seats/base
fi
REMOTE
)
if [[ -n "$base" ]]; then
  # The merge base is a public prerequisite for lanes branched before the seed.
  base=$(git merge-base "$base" "$revision")
  remote bash -s -- "$base" <<'REMOTE'
set -euo pipefail
repo="$HOME/.happier/dev-targets/nl4/app-seats/source.git"
# Shallow fetches update one shared shallow file. Serialize only that operation.
flock "$repo/app-seat-shallow.lock" bash -c '
  if ! git -C "$1" cat-file -e "$2^{commit}" 2>/dev/null; then
    GIT_TERMINAL_PROMPT=0 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null \
      git -C "$1" -c credential.helper= fetch --no-tags --depth=1 \
      https://github.com/happier-dev/happier.git "$2:refs/app-seats/bases/$2"
  fi
' bash "$repo" "$1"
REMOTE
  if [[ $base != "$revision" ]]; then
    git init --quiet --bare "$scratch/source.git"
    export GIT_ALTERNATE_OBJECT_DIRECTORIES
    GIT_ALTERNATE_OBJECT_DIRECTORIES=$(git rev-parse --path-format=absolute --git-path objects)
    git -C "$scratch/source.git" update-ref refs/heads/seat "$revision"
    git -C "$scratch/source.git" bundle create "$scratch/source.bundle" refs/heads/seat "^$base"
    printf 'Transferring source bundle (%s bytes) from %s\n' "$(wc -c < "$scratch/source.bundle")" "$base" >&2
    remote "umask 077; cat >\"\$HOME/.happier/dev-targets/nl4/app-seats/$label/source.bundle\"" < "$scratch/source.bundle"
  fi
fi

result=$(remote bash -s -- "$label" "$revision" "$home_origin" "$reuse_label" "$home_wait" < <(
  declare -f fail worker
  printf '%s\n' 'set -euo pipefail' 'worker "$@"'
))
mapfile -t seat_result <<< "$result"
app_url=${seat_result[0]}
metro_port=${seat_result[1]}
warning=${seat_result[2]}
# Check the HTTPS route from the controller, including the actual web bundle.
curl -fsS "$app_url/" -o "$scratch/index.html"
bundle_route='/apps/ui/index.ts.bundle?platform=web&dev=true&hot=false&lazy=true&transform.engine=hermes&transform.routerRoot=.%2Fsources%2Fapp&unstable_transformProfile=hermes-stable'
printf 'Fetching web bundle from %s\n' "$app_url" >&2
metrics=$(curl -fsS "$app_url$bundle_route" -o "$scratch/app.js" -w 'HTTP %{http_code}, %{size_download} bytes, %{time_total}s, %{content_type}')
[[ $metrics == 'HTTP 200,'*application/javascript* ]] || fail "$metrics"
grep -aFq -- "$home_origin" "$scratch/app.js" || fail "Served bundle lacks configured Home: $home_origin"
witness=${HAPPIER_QA_APP_WITNESS:-__d(}
grep -aFq -- "$witness" "$scratch/app.js" || fail "Served bundle lacks witness: $witness"
printf 'READY %s\nMetro port %s\nCommit %s\nHome %s\nBundle %s\nWitness %s\nInstall warning %s\n' \
  "$app_url" "$metro_port" "$revision" "$home_origin" "$metrics" "$witness" "$warning"
