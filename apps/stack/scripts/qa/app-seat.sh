#!/usr/bin/env bash
# Controller launcher for exact-revision App and Home QA seats.
set -euo pipefail

# Parse the whole launcher before SSH can block on admission. Keep the final
# exit on the call line so Bash has nothing left to read after main returns.
main() {
fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
  printf '%s\n' "Usage: $0 start --owner=LANE [--target=NAME] [--only=home|app] [--home=URL|--app=URL] LABEL" \
    "       App-only start accepts --home-stack=STACK to follow that Home's loaded source cut" \
    "       HAPPIER_QA_SEAT_SLICE selects an existing active user slice for seat units on the target" \
    "       $0 [app|home] [--target=NAME] [--owner=LANE] LABEL FULL_COMMIT PEER_ORIGIN" \
    "       home also accepts --with-ui and peer origin self" \
    "       Home seats accept --home-env=HAPPIER_FEATURE_NAME=VALUE or --home-env=HAPPIER_PUBLIC_SERVER_URL=URL" \
    "       Add --home-env=HAPPIER_DEV_GUEST_CLI_EXPORT=1 to offer guest packages" \
    "       $0 list --owner=LANE [--target=NAME]" \
    "       $0 stop --owner=LANE [--target=NAME] [--keep-checkout|--retire-legacy] LABEL" \
    "       $0 refresh --owner=LANE --target=NAME [--revision=FULL_COMMIT] LABEL" \
    "       $0 reclaim-ports --target=NAME [--orphan-stack=LABEL] PORT..." \
    "       $0 placement [--target=NAME] [--only=home|app]" \
    "       Home owner: on the seat's target, HAPPIER_STACK_STORAGE_DIR=<target home>/stack-state" \
    "       hstack stack home app-seat-LABEL claim-owner --account=ACCOUNT_ID (or print-claim-code)"
}
valid_label() { [[ $1 =~ ^[a-z0-9]+(-[a-z0-9]+)*$ && ${#1} -le 40 ]]; }

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
placement="$here/app-seat-placement.mjs"
worker=$(<"$here/app-seat-worker.sh")
mode=app target_override= owner= scratch=
trap '[[ -z ${scratch-} ]] || rm -rf -- "$scratch"' EXIT
case "${1-}" in
  -h|--help) usage; exit 0 ;;
  start|app|home|list|stop|refresh|placement|reclaim-ports) mode=$1; shift ;;
esac
args=()
home_ui=false
home_env=()
http_origin='https?://[a-zA-Z0-9][a-zA-Z0-9.-]*(:[0-9]+)?'
orphan_stacks=()
only=both home_peer= app_peer= home_stack= checkout_action= refresh_revision=
while (($#)); do
  case "$1" in
    --target=*) target_override=${1#*=} ;;
    --target) shift; [[ $# -gt 0 ]] || fail 'Missing target'; target_override=$1 ;;
    --owner=*) owner=${1#*=} ;;
    --owner) shift; [[ $# -gt 0 ]] || fail 'Missing owner'; owner=$1 ;;
    --queue-first) ;; # Written in many notes. There is no queue any more.
    --revision=*)
      [[ $mode == refresh && ${1#*=} =~ ^[0-9a-f]{40}$ ]] || fail 'Use --revision=FULL_COMMIT with refresh'
      refresh_revision=${1#*=} ;;
    --only=home|--only=app) [[ $mode == start || $mode == placement ]] || fail 'Use --only with start or placement'; only=${1#*=} ;;
    --home=*) [[ $mode == start ]] || fail 'Use --home with start'; home_peer=${1#*=} ;;
    --home-stack=*) [[ $mode == start ]] && valid_label "${1#*=}" || fail 'Pass a named Home Stack with --home-stack'; home_stack=${1#*=} ;;
    --app=*) [[ $mode == start ]] || fail 'Use --app with start'; app_peer=${1#*=} ;;
    --keep-checkout|--retire-legacy)
      [[ $mode == stop && -z "$checkout_action" ]] || fail 'Choose one checkout option with stop'
      checkout_action=$1 ;;
    --with-ui) [[ $mode == home ]] || fail 'Only Home seats have --with-ui'; home_ui=true ;;
    --orphan-stack=*)
      [[ $mode == reclaim-ports ]] && valid_label "${1#*=}" || fail 'Pass a valid orphan Stack label with reclaim-ports'
      orphan_stacks+=("${1#*=}") ;;
    --home-env=*)
      [[ $mode == home || $mode == start ]] || fail 'Only Home seats accept --home-env'
      setting=${1#*=}
      if [[ $setting == HAPPIER_PUBLIC_SERVER_URL=* ]]; then
        [[ ${setting#*=} =~ ^${http_origin}$ ]] || fail 'Pass the HTTP(S) public Home origin without a path'
      elif [[ $setting != HAPPIER_DEV_GUEST_CLI_EXPORT=1 ]]; then
        # Hostnames and URLs are allowed; quotes, whitespace and shell syntax are not.
        [[ $setting =~ ^HAPPIER_FEATURE_[A-Z0-9_]+=[a-zA-Z0-9_.:/-]+$ ]] || fail 'Use --home-env=HAPPIER_FEATURE_NAME=VALUE or --home-env=HAPPIER_PUBLIC_SERVER_URL=URL'
      fi
      home_env+=("$setting")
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
  local command arg program=$worker
  if [[ $1 == start || $1 == stop || $1 == refresh ]]; then
    printf -v program 'HAPPIER_QA_CHECKOUT_PATHNAMES=%s\nHAPPIER_QA_SEAT_CONSUMERS=%s\n%s' \
      "$(shell_quote "$(<"$here/../utils/proc/process_pathnames.mjs")")" \
      "$(shell_quote "$(<"$here/app-seat-consumers.mjs")")" "$worker"
  fi
  if [[ $1 == start ]]; then
    printf -v program 'HAPPIER_QA_SEAT_SLICE=%s\n%s' \
      "$(shell_quote "${HAPPIER_QA_SEAT_SLICE-}")" "$program"
  fi
  if [[ $1 == start || $1 == refresh ]]; then
    local operation_env=
    if [[ $1 == refresh ]]; then operation_env='HAPPIER_QA_SEAT_OPERATION=refresh '; fi
    command="${operation_env}node --input-type=module -e $(shell_quote "$(<"$here/app-seat-admission.mjs")") -- $(shell_quote "$executor_dir") $(shell_quote "$disk_floor") $(shell_quote "$program")"
    shift
  else
    ssh_args+=(-n)
    command="bash -c $(shell_quote "$program") app-seat"
    if [[ $1 == stop || $1 == reclaim-ports ]]; then
      command="HAPPIER_QA_SEAT_STACK_REPO=$(shell_quote "$executor_dir") $command"
    fi
  fi
  for arg; do command+=" $(shell_quote "$arg")"; done
  ssh "${ssh_args[@]}" "$ssh_host" "$command"
}

start_at_source_cut() {
  local expected=$1 selector=$2 operation=start
  shift 2
  if [[ $1 == refresh ]]; then operation=refresh; shift; fi
  coproc SEAT_CUT { remote "$operation" "$@"; }
  local worker_pid=$SEAT_CUT_PID reply=${SEAT_CUT[1]} output=${SEAT_CUT[0]} marker cut
  if ! IFS= read -r -u "$output" marker || [[ $marker != "$expected" ]]; then
    exec {reply}>&-
    cat <&"$output" >/dev/null
    wait "$worker_pid" || return
    fail 'Seat worker did not request its source cut'
  fi
  if cut=$(node "$here/app-seat-home-cut.mjs" "$selector"); then
    printf '%s\n' "$cut" >&"$reply"
  fi
  exec {reply}>&-
  cat <&"$output"
  wait "$worker_pid"
}

check_app() {
  scratch=${scratch:-$(mktemp -d)}
  curl -fsS "$app_url/" >/dev/null
  local bundle_route='/apps/ui/index.ts.bundle?platform=web&dev=true&hot=false&lazy=true&transform.engine=hermes&transform.routerRoot=.%2Fsources%2Fapp&unstable_transformProfile=hermes-stable'
  printf 'Fetching web bundle from %s\n' "$app_url" >&2
  metrics=$(curl -fsS "$app_url$bundle_route" -o "$scratch/app.js" -w 'HTTP %{http_code}, %{size_download} bytes, %{time_total}s, %{content_type}')
  [[ $metrics == 'HTTP 200,'*application/javascript* ]] || fail "$metrics"
  grep -aFq -- "$1" "$scratch/app.js" || fail "Served bundle lacks configured Home: $1"
  witness=${HAPPIER_QA_APP_WITNESS:-__d(}
  grep -aFq -- "$witness" "$scratch/app.js" || fail "Served bundle lacks witness: $witness"
  printf 'App bundle ready after %ss\n' "$SECONDS" >&2
}

report_ready() {
  printf 'Seat command took %ss\n' "$SECONDS" >&2
  if [[ $home_url != - ]]; then curl -fsS "$home_url/health" >/dev/null; fi
  if [[ $app_url != - ]]; then check_app "$1"; fi
  if [[ $home_url != - ]]; then printf 'HOME %s\n' "$home_url"; fi
  if [[ $app_url != - ]]; then printf 'APP %s\n' "$app_url"; fi
  printf 'TARGET %s\nSOURCE %s overlay=none\n' "$target" "$revision"
}

if [[ $mode == placement ]]; then
  [[ $# == 0 ]] || fail 'placement takes no positional arguments'
  selection=$(node "$placement" select "$target_override" "$only")
  printf '%s\n' "${selection%%$'\t'*}"
  exit
fi
if [[ $mode == reclaim-ports ]]; then
  [[ -n "$target_override" && -z "$owner" && $# -gt 0 ]] || fail 'Pass one target and the exact ingress ports to reclaim'
  target=$(node "$placement" registered "$target_override")
  IFS=$'\t' read -r target ssh_host ssh_config target_home executor_dir <<< "$target"
  remote reclaim-ports "$target_home" "${orphan_stacks[@]}" -- "$@"
  exit
fi
if [[ $mode == refresh ]]; then
  [[ $# == 1 && -n "$target_override" ]] && valid_label "$owner" && valid_label "$1" ||
    fail 'Use refresh --owner=LANE --target=NAME [--revision=FULL_COMMIT] LABEL'
  selection=$(node "$placement" registered "$target_override")
  IFS=$'\t' read -r target ssh_host ssh_config target_home executor_dir <<< "$selection"
  disk_floor=-
  seat=$(remote list "$target_home" "$owner" "$1") || fail "Could not read seat $1 on $target"
  [[ -n "$seat" ]] || fail "No seat $1 owned by $owner on $target"
  IFS=$'\t' read -r _ seat_mode _ _ home_url app_url _ <<< "$seat"
  refresh_args=("$target_home" "$owner" "$seat_mode" "$1" "${refresh_revision:-current}")
  [[ -z "$refresh_revision" ]] || node "$here/../build/report_generated_mismatch.mjs" . "$refresh_revision" || true
  if [[ -z "$refresh_revision" ]]; then
    result=$(start_at_source_cut HSTACK_SEAT_GENERATED_CUT --generated-current refresh "${refresh_args[@]}")
  else
    result=$(remote refresh "${refresh_args[@]}" < /dev/null)
  fi
  read -r source_marker revision <<< "${result##*$'\n'}"
  [[ $source_marker == SOURCE && $revision =~ ^[0-9a-f]{40}$ ]] || fail 'Seat worker returned no refreshed revision'
  report_ready "${result%%$'\n'*}"; exit
fi
if [[ $mode == list || $mode == stop ]]; then
  valid_label "$owner" || fail 'Pass your lane as --owner'
  if [[ $mode == stop ]]; then
    [[ $# == 1 ]] && valid_label "$1" || fail 'Pass one owned label'
  else
    [[ $# == 0 ]] || fail 'list takes no positional arguments'
    printf 'TARGET\tLABEL\tKIND\tSTATE\tIDLE (JOURNAL)\tHOME\tAPP\n'
  fi
  targets=$(node "$placement" registered "$target_override")
  [[ -n "$targets" ]] || fail 'No configured seat workers'
  if [[ $mode == stop && -z "$target_override" ]]; then
    found=
    while IFS=$'\t' read -r target ssh_host ssh_config target_home executor_dir; do
      output=$(remote list "$target_home" "$owner" "$1") || fail "Could not check $target. Retry with --target for a known seat."
      [[ -n "$output" ]] || continue
      [[ -z "$found" ]] || fail 'This lane has that label on multiple workers. Pass --target.'
      found="$target"$'\t'"$ssh_host"$'\t'"$ssh_config"$'\t'"$target_home"$'\t'"$executor_dir"
    done <<< "$targets"
    [[ -n "$found" ]] || fail "No seat $1 owned by $owner"
    targets=$found
  fi
  if [[ -n "$checkout_action" ]]; then set -- "$@" "$checkout_action"; fi
  code=0
  while IFS=$'\t' read -r target ssh_host ssh_config target_home executor_dir; do
    if output=$(remote "$mode" "$target_home" "$owner" "$@"); then
      if [[ -n "$output" ]]; then printf '%s\n' "$output" | sed "s/^/$target\t/"; fi
    else
      printf 'Seat %s failed on %s\n' "$mode" "$target" >&2
      code=1
    fi
  done <<< "$targets"
  exit "$code"
fi

current_source=false
if [[ $mode == start ]]; then
  [[ $# == 1 ]] && valid_label "$owner" || fail 'Use start --owner=LANE LABEL'
  current_source=true
  mode=$only
  [[ -z "$home_stack" || $mode == app ]] || fail '--home-stack requires --only=app'
  case "$mode" in
    both)
      [[ -z "$home_peer$app_peer" ]] || fail 'A paired bed supplies both origins'
      home_origin=self ;;
    home)
      [[ -z "$home_peer" ]] || fail 'Use --app for a Home-only bed'
      home_origin=${app_peer:-self} ;;
    app)
      [[ -n "$home_peer" && -z "$app_peer" && ${#home_env[@]} == 0 ]] || fail 'An App-only bed requires --home=URL'
      home_origin=$home_peer ;;
  esac
  revision=current
  if [[ -n "$home_stack" ]]; then revision=home-cut; fi
else
  [[ $# == 3 ]] || { usage >&2; exit 1; }
  revision=$2
  home_origin=$3
fi
label=$1
owner=${owner:-$label}
home_wait=${HAPPIER_STACK_SERVER_READY_TIMEOUT_MS:-default}
valid_label "$label" && valid_label "$owner" || fail 'Use lowercase alphanumeric label and owner with optional hyphens (up to 40 characters)'
[[ $home_wait == default || $home_wait =~ ^[0-9]+$ ]] || fail 'Pass the Stack Home readiness timeout in milliseconds'
if [[ $current_source == false ]]; then
  [[ $revision =~ ^[0-9a-f]{40}$ ]] || fail 'Expected a full commit SHA'
  [[ $(git cat-file -t "$revision") == commit ]] || fail 'Pass a full commit SHA present in this checkout'
  node "$here/../build/report_generated_mismatch.mjs" . "$revision" || true
fi
[[ $home_origin =~ ^${http_origin}$ || ( $mode != app && $home_origin == self ) ]] || fail 'Pass the HTTP(S) peer origin without a path'

placement_mode=$mode
if [[ $home_ui == true ]]; then placement_mode=both; fi
# One seat starts on a computer at a time and keeps that turn until it answers, so the memory check
# of the next one sees what this one really uses. Once it has the turn, it reads that computer's memory again.
turns=${HAPPIER_STACK_STORAGE_DIR:-$HOME/.happier/stacks}/app-seat-starts
mkdir -p "$turns"
while :; do
  selection=$(node "$placement" select "$target_override" "$placement_mode")
  IFS=$'\t' read -r target ssh_host ssh_config target_home dns executor_dir disk_floor <<< "$selection"
  exec {turn}>"$turns/$target.lock"
  flock -n "$turn" || { printf 'Waiting until the seat starting on %s answers\n' "$target" >&2; flock "$turn"; }
  if selection=$(node "$placement" select "$target" "$placement_mode"); then
    IFS=$'\t' read -r target ssh_host ssh_config target_home dns executor_dir disk_floor <<< "$selection"
    break
  fi
  exec {turn}>&-
done
printf 'Seat %s owned by %s on %s\n' "$label" "$owner" "$target" >&2
base=$revision bundle=
if [[ $current_source == false ]]; then
  scratch=$(mktemp -d)
  # The worker fetches the base alone, without its history. A commit made on refs/p03/generated-current, which lies beside
  # v0.3, needs that one as its base.
  base=$(git merge-base "$revision" refs/remotes/origin/v0.3 $(git rev-parse --verify --quiet refs/p03/generated-current))
  if [[ $base != "$revision" ]]; then
    git init --quiet --bare "$scratch/source.git"
    alternates=$(git rev-parse --path-format=absolute --git-path objects)
    bundle="$scratch/source.bundle"
    GIT_ALTERNATE_OBJECT_DIRECTORIES=$alternates git -C "$scratch/source.git" update-ref refs/heads/seat "$revision"
    GIT_ALTERNATE_OBJECT_DIRECTORIES=$alternates git -C "$scratch/source.git" bundle create "$bundle" refs/heads/seat "^$base"
    printf 'Source bundle ready (%s bytes) from %s\n' "$(wc -c < "$bundle")" "$base" >&2
  fi
fi
start_args=("$target_home" "$owner" "$mode" "$label" "$revision" "$home_origin" "$home_wait" "$dns" "$home_ui" "$base" "${home_env[@]}")
if [[ -n "$home_stack" ]]; then
  result=$(start_at_source_cut HSTACK_SEAT_HOME_CUT "$home_stack" "${start_args[@]}")
elif [[ $current_source == true ]]; then
  result=$(start_at_source_cut HSTACK_SEAT_GENERATED_CUT --generated-current "${start_args[@]}")
else
  result=$(remote start "${start_args[@]}" < "${bundle:-/dev/null}")
fi
mapfile -t seat_result <<< "$result"
if [[ $current_source == true ]]; then
  read -r source_marker revision <<< "${seat_result[${#seat_result[@]}-1]}"
  [[ $source_marker == SOURCE && $revision =~ ^[0-9a-f]{40}$ ]] || fail 'Seat worker returned no acquired revision'
  home_url=${seat_result[0]} app_url=-
  if [[ $mode == app ]]; then app_url=$home_url home_url=-; fi
  if [[ $mode == both ]]; then app_url=${seat_result[3]} home_origin=${seat_result[5]}; fi
  report_ready "$home_origin"; exit
fi
app_url=${seat_result[0]}
metro_port=${seat_result[1]}
warning=${seat_result[2]}
if [[ $mode == home ]]; then
  curl -fsS "$app_url/health" >/dev/null
  printf 'OWNED_HOME %s\nHOME_PORT %s\nHOME_REVISION %s overlay=none\nTARGET %s\n' "$app_url" "$metro_port" "$revision" "$target"
  exit
fi
check_app "$home_origin"
printf 'READY %s\nTarget %s\nMetro port %s\nCommit %s overlay=none\nHome %s\nBundle %s\nWitness %s\nInstall warning %s\n' \
  "$app_url" "$target" "$metro_port" "$revision" "$home_origin" "$metrics" "$witness" "$warning"
}
main "$@"; exit
