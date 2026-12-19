#!/usr/bin/env bash
# Controller launcher for exact-revision App and Home QA seats.
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
  printf '%s\n' "Usage: $0 [app|home] [--target=NAME] [--owner=LANE] LABEL FULL_COMMIT PEER_ORIGIN" \
    "       home also accepts --with-ui, --home-env=HAPPIER_FEATURE_NAME=VALUE, and peer origin self" \
    "       $0 list --owner=LANE [--target=NAME]" \
    "       $0 stop --owner=LANE --target=NAME LABEL" \
    "       $0 placement [--target=NAME]"
}
valid_label() { [[ $1 =~ ^[a-z0-9]+(-[a-z0-9]+)*$ && ${#1} -le 40 ]]; }

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
placement="$here/app-seat-placement.mjs"
worker=$(<"$here/app-seat-worker.sh")
mode=app target_override= owner=
case "${1-}" in
  -h|--help) usage; exit 0 ;;
  app|home|list|stop|placement) mode=$1; shift ;;
esac
args=()
home_ui=false
home_env=()
while (($#)); do
  case "$1" in
    --target=*) target_override=${1#*=} ;;
    --target) shift; [[ $# -gt 0 ]] || fail 'Missing target'; target_override=$1 ;;
    --owner=*) owner=${1#*=} ;;
    --owner) shift; [[ $# -gt 0 ]] || fail 'Missing owner'; owner=$1 ;;
    --with-ui) [[ $mode == home ]] || fail 'Only Home seats have --with-ui'; home_ui=true ;;
    --home-env=*)
      [[ $mode == home && ${1#*=} =~ ^HAPPIER_FEATURE_[A-Z0-9_]+=[a-zA-Z0-9_-]+$ ]] || fail 'Use --home-env=HAPPIER_FEATURE_NAME=VALUE'
      home_env+=("${1#*=}")
      ;;
    --*) fail "Unknown option $1" ;;
    *) args+=("$1") ;;
  esac
  shift
done
[[ -z "$target_override" || $target_override =~ ^[a-z0-9][a-z0-9._-]*$ ]] || fail 'Invalid target'
set -- "${args[@]}"

shell_quote() {
  local value=$1
  printf "'%s'" "${value//\'/\'"\'"\'}"
}

remote() {
  local -a ssh_args=(-T -o BatchMode=yes -o ControlMaster=no -o ControlPath=none)
  if [[ $ssh_config != - ]]; then ssh_args+=(-F "$ssh_config"); fi
  local command arg
  command="bash -c $(shell_quote "$worker") app-seat"
  for arg; do command+=" $(shell_quote "$arg")"; done
  ssh "${ssh_args[@]}" "$ssh_host" "$command"
}

if [[ $mode == placement ]]; then
  [[ $# == 0 ]] || fail 'placement takes no positional arguments'
  selection=$(node "$placement" select "$target_override")
  printf '%s\n' "${selection%%$'\t'*}"
  exit
fi
if [[ $mode == list || $mode == stop ]]; then
  valid_label "$owner" || fail 'Pass your lane as --owner'
  if [[ $mode == stop ]]; then
    [[ $# == 1 && -n "$target_override" ]] && valid_label "$1" || fail 'Pass one owned label and its --target'
  else
    [[ $# == 0 ]] || fail 'list takes no positional arguments'
    printf 'TARGET\tLABEL\tKIND\tSTATE\tIDLE (JOURNAL)\n'
  fi
  targets=$(node "$placement" configured "$target_override")
  [[ -n "$targets" ]] || fail 'No configured seat workers'
  code=0
  while IFS=$'\t' read -r target ssh_host ssh_config target_home; do
    if output=$(remote "$mode" "$target_home" "$owner" "$@"); then
      if [[ -n "$output" ]]; then printf '%s\n' "$output" | sed "s/^/$target\t/"; fi
    else
      printf 'Seat %s failed on %s\n' "$mode" "$target" >&2
      code=1
    fi
  done <<< "$targets"
  exit "$code"
fi

[[ $# == 3 ]] || { usage >&2; exit 1; }
label=$1
revision=$2
home_origin=$3
owner=${owner:-$label}
reuse_label=${HAPPIER_QA_APP_REUSE_LABEL:--}
home_wait=${HAPPIER_STACK_SERVER_READY_TIMEOUT_MS:-default}
valid_label "$label" && valid_label "$owner" || fail 'Use lowercase alphanumeric label and owner with optional hyphens (up to 40 characters)'
[[ $reuse_label == - ]] || { [[ $mode == app ]] && valid_label "$reuse_label"; } || fail 'Reuse requires an existing App seat label'
[[ $home_wait == default || $home_wait =~ ^[0-9]+$ ]] || fail 'Pass the Stack Home readiness timeout in milliseconds'
[[ $revision =~ ^[0-9a-f]{40}$ && $(git cat-file -t "$revision") == commit ]] || fail 'Pass a full commit SHA present in this checkout'
[[ $home_origin =~ ^https?://[a-zA-Z0-9][a-zA-Z0-9.-]*(:[0-9]+)?$ || ( $mode == home && $home_origin == self ) ]] || fail 'Pass the HTTP(S) peer origin without a path'

selection=$(node "$placement" select "$target_override" "$reuse_label")
IFS=$'\t' read -r target ssh_host ssh_config target_home dns <<< "$selection"
printf 'Seat %s owned by %s on %s\n' "$label" "$owner" "$target" >&2
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
base=$(remote prepare "$target_home" "$owner" "$mode" "$label" "$revision")
if [[ -n "$base" ]]; then
  # The worker fetches an independently available public prerequisite before
  # the controller transfers unpublished commits.
  if [[ $base == public ]]; then base=refs/remotes/origin/v0.3; fi
  base=$(git merge-base "$base" "$revision")
  remote fetch-base "$target_home" "$base"
  if [[ $base != "$revision" ]]; then
    git init --quiet --bare "$scratch/source.git"
    export GIT_ALTERNATE_OBJECT_DIRECTORIES
    GIT_ALTERNATE_OBJECT_DIRECTORIES=$(git rev-parse --path-format=absolute --git-path objects)
    git -C "$scratch/source.git" update-ref refs/heads/seat "$revision"
    git -C "$scratch/source.git" bundle create "$scratch/source.bundle" refs/heads/seat "^$base"
    printf 'Transferring source bundle (%s bytes) from %s\n' "$(wc -c < "$scratch/source.bundle")" "$base" >&2
    remote store-bundle "$target_home" "$owner" "$label" < "$scratch/source.bundle"
  fi
fi
result=$(remote start "$target_home" "$owner" "$mode" "$label" "$revision" "$home_origin" "$reuse_label" "$home_wait" "$dns" "$home_ui" "${home_env[@]}")
mapfile -t seat_result <<< "$result"
app_url=${seat_result[0]}
metro_port=${seat_result[1]}
warning=${seat_result[2]}
if [[ $mode == home ]]; then
  curl -fsS "$app_url/health" >/dev/null
  printf 'OWNED_HOME %s\nHOME_PORT %s\nHOME_REVISION %s\nTARGET %s\n' "$app_url" "$metro_port" "$revision" "$target"
  exit
fi
# Check the HTTPS route from the controller, including the actual web bundle.
curl -fsS "$app_url/" -o "$scratch/index.html"
bundle_route='/apps/ui/index.ts.bundle?platform=web&dev=true&hot=false&lazy=true&transform.engine=hermes&transform.routerRoot=.%2Fsources%2Fapp&unstable_transformProfile=hermes-stable'
printf 'Fetching web bundle from %s\n' "$app_url" >&2
metrics=$(curl -fsS "$app_url$bundle_route" -o "$scratch/app.js" -w 'HTTP %{http_code}, %{size_download} bytes, %{time_total}s, %{content_type}')
[[ $metrics == 'HTTP 200,'*application/javascript* ]] || fail "$metrics"
grep -aFq -- "$home_origin" "$scratch/app.js" || fail "Served bundle lacks configured Home: $home_origin"
witness=${HAPPIER_QA_APP_WITNESS:-__d(}
grep -aFq -- "$witness" "$scratch/app.js" || fail "Served bundle lacks witness: $witness"
printf 'READY %s\nTarget %s\nMetro port %s\nCommit %s\nHome %s\nBundle %s\nWitness %s\nInstall warning %s\n' \
  "$app_url" "$target" "$metro_port" "$revision" "$home_origin" "$metrics" "$witness" "$warning"
