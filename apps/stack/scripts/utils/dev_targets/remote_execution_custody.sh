#!/bin/bash
# Remote command custody uses the existing execution PID file. Noninteractive
# controllers keep stdin open as a lifetime pipe; payload stdin remains closed
# unless the admitted runtime-build control channel explicitly forwards it.
# Parse before execution: source synchronization must not change a running
# command's remaining cleanup or status handling. Keep the same shell scope.
{

set -u
lifetime_stdin=${HAPPIER_REMOTE_EXEC_LIFELINE-0}
control_stdin=${HAPPIER_REMOTE_EXEC_CONTROL_STDIN-0}
unset HAPPIER_REMOTE_EXEC_LIFELINE
. "${BASH_SOURCE[0]%/*}/../proc/native_process_identity.sh"
. "${BASH_SOURCE[0]%/*}/../proc/native_process_priority.sh" || exit 1
. "${BASH_SOURCE[0]%/*}/native_execution_signals.sh" || exit 1
mode=$1
pid_file=$2
execution_id=$3
initiating_execution_id=$execution_id
shift 3
exec_worker_payload() {
  # All Linux worker payloads share scheduling, including controlled QA browsers.
  case "$(uname -s)" in
    Linux) exec_in_jobs_slice "$@" ;;
    *) exec "$@" ;;
  esac
}

group_identities() {
  local member token
  for member in $(ps -eo pid=,pgid= | awk -v group="$1" '$2 == group {print $1}'); do
    token=$(native_process_token "$member")
    [ "$token" = - ] || printf '%s:%s ' "$member" "$token"
  done
}

group_has_current_member() {
  local identity member token current_group
  for identity in $2; do
    member=${identity%%:*}; token=${identity#*:}
    native_process_is_current "$member" "$token" || continue
    current_group=$(native_process_field "$member" pgid)
    [ "$current_group" = "$1" ] && return 0
  done
  return 1
}

signal_member() {
  native_execution_signal "$execution_id" "$initiating_execution_id" "$@"
  return "$native_signal_result"
}

publish_record() {
  # Publish one complete identity before the payload starts. Readers must never
  # observe a truncated rewrite of the execution's sole custody record.
  printf '%s\n%s\n%s\n%s\n' "$1" "$2" "$3" "$4" > "$pid_file.next" &&
    mv -f -- "$pid_file.next" "$pid_file"
}

claim_record() {
  # Initial launch and early cancellation compete for the same path. A hard
  # link publishes the complete record atomically and cannot replace its owner.
  local candidate="$pid_file.claim.$$" status=0
  (umask 077; printf '%s\n%s\n%s\n%s\n' "$1" "$2" "$3" "$4" > "$candidate") || return 1
  if [ -d "$pid_file" ] || ! ln -- "$candidate" "$pid_file" 2>/dev/null; then status=1; fi
  rm -f -- "$candidate"
  return "$status"
}

if [ "$mode" = payload ]; then
  wrapper_pid=$1
  wrapper_token=$2
  shift 2
  publish_record "$wrapper_pid" "$$" "$wrapper_token" "$(native_process_token "$$")" || exit 1
  jobs_scope_owner_pid=$wrapper_pid
  jobs_scope_owner_token=$wrapper_token
  # A routed payload (a typecheck, a test run) consumes the installed tree for
  # its whole run: keep the dependency generation it starts on until this
  # process (the payload, after exec) exits, so a refresh never retires it
  # underneath. Only generation-managed checkouts have one to keep.
  custody_checkout=${BASH_SOURCE[0]%/apps/stack/scripts/utils/dev_targets/*}
  if [ -L "$custody_checkout/node_modules/.happier-dependency-generation" ]; then
    { [ -n "${HAPPIER_REMOTE_EXEC_NODE-}" ] &&
      "$HAPPIER_REMOTE_EXEC_NODE" "$custody_checkout/apps/stack/scripts/utils/proc/retain_dependency_generation.mjs" "$custody_checkout" "$$"; } \
      || printf '%s\n' '[hstack-exec] dependency generation retention failed; this payload may lose its installed tree to a concurrent refresh' >&2
  fi
  unset HAPPIER_REMOTE_EXEC_NODE
  exec_worker_payload "$@"
fi

finish_group_cancellation() {
  if group_has_current_member "$1" "$2"; then
    signal_member "$3" KILL pgid "$1" "$2"
  elif kill -0 -- "-$1" 2>/dev/null; then
    printf '[hstack-exec] cancellation incomplete for remote process group %s of %s: original process identity unavailable; skipping delayed KILL\n' "$1" "$execution_id" >&2
    return 1
  fi
}

# A job group misses descendants that changed their session (including an
# admitted foreground launcher). Collect them before TERM can reparent them.
descendant_identities() {
  local member token
  for member in $(ps -eo pid=,ppid=,pgid= | awk -v root="$1" -v group="$2" '
    { parent[$1]=$2; pgid[$1]=$3 }
    END {
      for (pid in parent) {
        if (pid == root || pgid[pid] == group) continue
        for (ancestor=parent[pid]; ancestor > 1 && ancestor in parent; ancestor=parent[ancestor]) {
          if (ancestor == root) { print pid; break }
        }
      }
    }'); do
    token=$(native_process_token "$member")
    if [ "$token" != - ]; then printf '%s:%s ' "$member" "$token"; fi
  done
}

signal_current_descendants() {
  local reason=$1 signal=$2 identity member token result=0
  for identity in $3; do
    member=${identity%%:*}; token=${identity#*:}
    if native_process_is_current "$member" "$token"; then
      if ! signal_member "$reason" "$signal" pid "$member" "$identity" &&
          [ "$signal" = KILL ] && native_process_is_current "$member" "$token"; then
        result=1
      fi
    fi
  done
  return "$result"
}

owned_jobs_scope() {
  local unit control_group
  [ -d /proc/self ] || return 1
  case "$1:$2" in *[!0-9:]*|:*|*:) return 1 ;; esac
  unit=$(jobs_scope_unit "$1" "$2")
  control_group=$(systemctl --user show "$unit" --property=ControlGroup --value 2>/dev/null) || return 1
  case "$control_group" in /*/"$unit") printf '%s' "$control_group" ;; *) return 1 ;; esac
}

scope_has_members() {
  local field value
  [ -n "$1" ] || return 1
  # Keep the existing TERM grace when cgroup population cannot be observed.
  [ -f /sys/fs/cgroup/cgroup.controllers ] || return 0
  [ -d "/sys/fs/cgroup$1" ] || return 1
  while read -r field value; do
    if [ "$field" = populated ]; then [ "$value" != 0 ]; return $?; fi
  done 2>/dev/null < "/sys/fs/cgroup$1/cgroup.events"
  return 0
}

stop_owned_jobs_scope() {
  local unit=${2##*/}
  signal_member "$1" KILL scope "$unit" '' || true
  if systemctl --user stop "$unit" >/dev/null 2>&1; then return 0; fi
  case "$(systemctl --user show "$unit" --property=ActiveState --value 2>/dev/null)" in
    inactive|failed) return 0 ;;
  esac
  (printf '[hstack-exec] cleanup incomplete for remote job scope %s of %s (reason=%s)\n' "$unit" "$execution_id" "$1" >&2) || true
  return 1
}

cancel_owned_group() {
  local reason=$1 group=$2 group_token=$3 scope=$4 members identities result=0
  members=$(group_identities "$group")
  identities=$(descendant_identities "$group" "$group")
  if [ -n "$group_token" ] && ! native_process_is_current "$group" "$group_token"; then return 1; fi
  if [ -n "$scope" ]; then signal_member "$reason" TERM scope "${scope##*/}" '' || true; fi
  signal_current_descendants "$reason" TERM "$identities"
  signal_member "$reason" TERM pgid "$group" "$members"
  sleep 2
  signal_current_descendants "$reason" KILL "$identities" || result=$?
  finish_group_cancellation "$group" "$members" "$reason" || result=$?
  if [ -n "$scope" ]; then stop_owned_jobs_scope "$reason" "$scope" || result=$?; fi
  return "$result"
}

cancel_record() {
  local reason=${1:-custody_cancel} identities scope result=0
  [ -f "$pid_file" ] || return 0
  pid=$(sed -n '1p' "$pid_file")
  case "$pid" in ''|*[!0-9]*) return 0 ;; esac
  recorded_token=$(sed -n '3p' "$pid_file")
  group=$(sed -n '2p' "$pid_file")
  group_token=$(sed -n '4p' "$pid_file")
  if native_process_is_provably_retired "$pid" "${recorded_token:--}"; then
    # The birth token still identifies a live process group or an owned Linux
    # scope when its original wrapper has been retired.
    scope=$(owned_jobs_scope "$pid" "${recorded_token:--}") || scope=
    if [ "$group_token" != - ] && native_process_is_current "$group" "$group_token" &&
        [ "$(native_process_field "$group" pgid)" = "$group" ]; then
      cancel_owned_group "$reason" "$group" "$group_token" "$scope" || return $?
    elif [ -n "$scope" ]; then
      stop_owned_jobs_scope "$reason" "$scope" || return $?
    fi
    rm -f -- "$pid_file"
    return 0
  fi
  command=$(ps -p "$pid" -o command= 2>/dev/null || true)
  case "$command" in *"$execution_id"*) ;; *) rm -f -- "$pid_file"; return 0 ;; esac
  recorded_token=$(sed -n '3p' "$pid_file")
  if [ -n "$recorded_token" ] && [ "$recorded_token" != - ] && ! native_process_is_current "$pid" "$recorded_token"; then
    rm -f -- "$pid_file"
    return 0
  fi
  root_token=$(native_process_token "$pid")
  scope=$(owned_jobs_scope "$pid" "$root_token") || scope=
  case "$group" in
    ''|*[!0-9]*) ;;
    *)
      group_parent=$(native_process_field "$group" ppid)
      group_id=$(native_process_field "$group" pgid)
      if [ "$group_parent" = "$pid" ] && [ "$group_id" = "$group" ] &&
          { [ -z "$group_token" ] || native_process_is_current "$group" "$group_token"; }; then
        if ! native_process_is_current "$pid" "$root_token"; then return 1; fi
        cancel_owned_group "$reason" "$group" "$group_token" "$scope" || result=$?
        if native_process_is_current "$pid" "$root_token"; then
          signal_member "$reason" TERM pid "$pid" "$pid:$root_token" || true
        fi
        return "$result"
      fi
      ;;
  esac
  # An interactive wrapper can defer TERM in fg. When there is no dedicated
  # PGID, snapshot the same command's descendants and signal them directly.
  identities=$(descendant_identities "$pid" '')
  if ! native_process_is_current "$pid" "$root_token"; then return 1; fi
  if [ -n "$scope" ]; then signal_member "$reason" TERM scope "${scope##*/}" '' || true; fi
  signal_current_descendants "$reason" TERM "$identities"
  sleep 2
  signal_current_descendants "$reason" KILL "$identities" || result=$?
  if [ -n "$scope" ]; then stop_owned_jobs_scope "$reason" "$scope" || result=$?; fi
  if native_process_is_current "$pid" "$root_token"; then
    signal_member "$reason" TERM pid "$pid" "$pid:$root_token" || true
  fi
  [ "$result" -ne 0 ] || rm -f -- "$pid_file"
  return "$result"
}

read_test_temp_root_users() {
  # One owner observes native and historical custody. Query only bindings for
  # native teardown; same-UID denial reuses its read-only privileged observer.
  # The probe is not a consumer and must not publish inherited temp bindings.
  # Only abandoned-root reclamation has a group census to reuse. Normal Linux
  # teardown lets the same observer enumerate procfs directly.
  test_temp_root_users=$(TMPDIR= HAPPIER_TEST_TEMP_ROOTS= node "${BASH_SOURCE[0]%/*}/historical_temp_roots.mjs" --test-temp-users "$@")
}

reap_test_temp_roots() {
  # Marked producer teardown does not use an age deadline. The separately
  # requested historical sweep also checks cwd, descriptors and mappings.
  [ -r /proc/sys/kernel/random/boot_id ] || return 0
  local temp_parent boot_id directory marker owner_boot owner_pid owner_token owner_group snapshot test_temp_root_users index
  local -a candidates=() candidate_pids=() candidate_tokens=() candidate_groups=()
  temp_parent=${TMPDIR:-/tmp}
  boot_id=$(cat /proc/sys/kernel/random/boot_id) || return 0
  # The marker is the producer's authority; the name families are the ones the
  # historical owner may remove (knownRoot), so unrelated marked scratch stays.
  for directory in "$temp_parent"/happier-* "$temp_parent"/hstack-* "$temp_parent"/docs-check-*; do
    case "$directory" in *$'\n'*|*$'\r'*) continue ;; esac
    [ -d "$directory" ] && [ ! -L "$directory" ] && [ -O "$directory" ] || continue
    marker=$directory/.happier-test-temp-owner
    [ -f "$marker" ] && [ ! -L "$marker" ] && [ -O "$marker" ] || continue
    [ "$(sed -n '1p' "$marker")" = happier-test-temp-v1 ] || continue
    owner_boot=$(sed -n '2p' "$marker")
    owner_pid=$(sed -n '3p' "$marker")
    owner_token=$(sed -n '4p' "$marker")
    owner_group=$(sed -n '5p' "$marker")
    case "$owner_pid:$owner_token:$owner_group" in *[!0-9:]*|:*|*::*|*:) continue ;; esac
    [ "$owner_pid" -gt 1 ] && [ "$owner_group" -gt 1 ] || continue
    [ "$owner_boot" = "$boot_id" ] || continue
    native_process_is_current "$owner_pid" "$owner_token" && continue
    candidates+=("$directory"); candidate_pids+=("$owner_pid"); candidate_tokens+=("$owner_token"); candidate_groups+=("$owner_group")
  done
  [ "${#candidates[@]}" -gt 0 ] || return 0
  # A live descendant remains an owner after its creator dies; shared or
  # recycled groups are retained conservatively; no process is signaled. That
  # retention needs only the process snapshot, so it is decided first and the
  # census runs only when some candidate is still undecided (every top-level
  # test producer runs this pass at exit; a full census costs seconds of CPU).
  snapshot=$(ps -eo pid=,pgid=,stat=,uid=) || return 0
  local -a undecided=()
  for index in "${!candidates[@]}"; do
    printf '%s\n' "$snapshot" | awk -v group="${candidate_groups[$index]}" '$2 == group && $3 !~ /^Z/ {found=1} END {exit !found}' && continue
    undecided+=("$index")
  done
  if [ "$mode" = list-abandoned-test-temp-roots ]; then
    for index in "${undecided[@]}"; do printf '%s\0' "${candidates[$index]}"; done
    return 0
  fi
  [ "${#undecided[@]}" -gt 0 ] || return 0
  # One fresh observation of every remaining candidate, taken after discovery
  # and immediately before removal (a per-root census scales with the abandoned
  # set). It includes cwd, descriptors and mappings: a process working in a
  # root uses it even after dropping the binding.
  read_test_temp_root_users --census --references <<< "$snapshot" || return 0
  for index in "${undecided[@]}"; do
    directory=${candidates[$index]}
    printf '%s\n' "$test_temp_root_users" | grep -Fx -- "$directory" >/dev/null && continue
    native_process_is_current "${candidate_pids[$index]}" "${candidate_tokens[$index]}" && continue
    printf '[hstack-exec] removing abandoned test temporary root %s\n' "$directory" >&2
    rm -rf -- "$directory" 2>/dev/null || node "${BASH_SOURCE[0]%/*}/historical_temp_roots.mjs" --remove-owned-temp-root "$directory"
  done
}

if [ "$mode" = reap-temp-roots ]; then
  # Explicit maintenance shares the custody owner, never its process-cancel
  # path. Unknown UID or same-UID visibility retains historical candidates.
  exec node "${BASH_SOURCE[0]%/*}/historical_temp_roots.mjs" "${TMPDIR:-/tmp}"
fi

if [ "$mode" = reap-test-temp-roots ] || [ "$mode" = list-abandoned-test-temp-roots ]; then
  reap_test_temp_roots
  exit 0
fi

if [ "$mode" = cancel ]; then
  # A reconnect has already observed this execution waiting. Its PID can
  # retire in transit. An early-cancel claim would cancel the replacement.
  if [ "${1-}" = --existing-only ]; then
    cancel_record
    exit $?
  fi
  initiating_execution_id=${2:-$execution_id}
  if [ ! -f "$pid_file" ]; then
    mkdir -p -- "${pid_file%/*}" || exit 1
    # A payload SSH can be in flight before it publishes a PID. A successful
    # cancel in that gap must leave a decision the delayed launch consumes.
    if claim_record cancelled '' '' ''; then exit 0; fi
    [ -f "$pid_file" ] || exit 1
  fi
  cancel_record "${1:-custody_cancel}"
  exit $?
fi
# Linux uses the disk-backed root already swept by worker disk maintenance.
# Explicit TMPDIR remains caller-owned; never relocate an active scratch tree.
command_temp=
command_temp_parent=
command_temp_token=
command_temp_group=
if [ -d /proc/self ]; then
  command_temp_parent=/var/tmp
elif [ -z "${TMPDIR-}" ]; then
  TMPDIR="${pid_file%/remote-exec/*}/tmp"
  mkdir -p -m 700 -- "$TMPDIR" || exit 1
  export TMPDIR
fi
# Shared historical/test scratch is explicit maintenance, not launch work.

# Legacy native records lack a lifetime pipe. Reap only a positively identified
# execution whose remote controller has been reparented to init; live SSH jobs
# and mismatched/reused PIDs never qualify.
requested_pid_file=$pid_file
requested_execution_id=$execution_id
for pid_file in "${requested_pid_file%/*}"/native-*.pid; do
  [ -f "$pid_file" ] || continue
  execution_id=${pid_file##*/}; execution_id=${execution_id%.pid}
  IFS= read -r pid 2>/dev/null < "$pid_file" || continue
  case "$pid" in ''|*[!0-9]*) continue ;; esac
  if [ -d /proc/self ]; then
    # No per-record subshell on the native startup sweep.
    native_read_process_token "$pid"
    parent=${native_process_parent-}
  else
    parent=$(native_process_field "$pid" ppid)
  fi
  if [ "$parent" = 1 ]; then
    printf '[hstack-exec] reaping orphaned remote execution %s\n' "$execution_id" >&2
    cancel_record reaper_orphan
  elif [ -z "$parent" ]; then
    # Wrapper loss does not prove its recorded worker group has finished.
    cancel_record reaper_orphan
  fi
done
pid_file=$requested_pid_file
execution_id=$requested_execution_id
HAPPIER_REMOTE_EXECUTION_ID=$execution_id
export HAPPIER_REMOTE_EXECUTION_ID
mkdir -p -- "${pid_file%/*}"
wrapper_token=$(native_process_token "$$")
if ! claim_record "$$" '' "$wrapper_token" ''; then
  IFS= read -r existing < "$pid_file" || exit 1
  if [ "$existing" = cancelled ]; then
    rm -f -- "$pid_file"
    exit 130
  fi
  exit 1
fi
remote_child_pid=
lifetime_pid=
lifetime_token=
termination_reason=completed
control_pipe=
cleanup() {
  [ -z "$control_pipe" ] || { exec 4>&-; rm -f -- "$control_pipe"; }
  if [ -n "$lifetime_pid" ] && native_process_is_current "$lifetime_pid" "$lifetime_token"; then
    if [ "$termination_reason" = completed ]; then
      # Reap the helper we started and already verified. Record actual
      # cancellation and descendant cleanup through signal_member below.
      kill -TERM "$lifetime_pid" 2>/dev/null ||
        (printf '[hstack-exec] could not stop completed lifeline %s\n' "$lifetime_pid" >&2) || true
    else
      signal_member "$termination_reason" TERM pid "$lifetime_pid" "$lifetime_pid:$lifetime_token"
    fi
  fi
  [ -z "$lifetime_pid" ] || wait "$lifetime_pid" 2>/dev/null || true
  rm -f -- "$pid_file"
  if [ -n "$command_temp" ] && [ -d "$command_temp" ]; then
    # Producer custody owns lifetime. Detached descendants can drop TMPDIR;
    # the canonical reaper also checks cwd, descriptors, mappings and inodes.
    local snapshot
    case "$command_temp_token" in ''|*[!0-9]*) return ;; esac
    case "$command_temp" in *$'\n'*|*$'\r'*) return ;; esac
    snapshot=$(ps -eo pid=,pgid=,stat=,uid=) || return
    printf '%s\n' "$snapshot" | awk -v group="$command_temp_group" '$2 == group && $3 !~ /^Z/ {found=1} END {exit !found}' && return
    [ -d "$command_temp" ] && [ ! -L "$command_temp" ] && [ -O "$command_temp" ] || return
    TMPDIR= HAPPIER_TEST_TEMP_ROOTS= HAPPIER_REMOTE_EXEC_COMMAND_TEMP= \
      node "${BASH_SOURCE[0]%/*}/registered_scratch.mjs" --retire-command-temp-root "$command_temp" <<< "$snapshot"
  fi
}
terminate_command() {
  local reason=${1:-completed}
  local members owned_scope= detached= recorded_wrapper recorded_child recorded_wrapper_token recorded_child_token
  [ -n "$remote_child_pid" ] || return 0
  if [ "$reason" != completed ] &&
      [ "${HAPPIER_STACK_PROCESS_KIND-}:$control_stdin" != browser:1 ] &&
      { IFS= read -r recorded_wrapper && IFS= read -r recorded_child &&
        IFS= read -r recorded_wrapper_token && IFS= read -r recorded_child_token; } 2>/dev/null < "$pid_file" &&
      [ "$recorded_wrapper:$recorded_wrapper_token:$recorded_child" = "$$:$wrapper_token:$remote_child_pid" ] &&
      native_process_is_current "$remote_child_pid" "$recorded_child_token"; then
    # Snapshot before any TERM can reparent a detached shard. This also covers
    # workers that have no per-execution scope, including inherited Linux scopes.
    detached=$(descendant_identities "$remote_child_pid" "$remote_child_pid")
    native_process_is_current "$remote_child_pid" "$recorded_child_token" || detached=
  fi
  if [ "$reason" = lifeline_eof ] && native_process_is_current "$$" "$wrapper_token"; then
    signal_member "$reason" TERM pid "$$" "$$:$wrapper_token"
  fi
  if [ "${HAPPIER_STACK_PROCESS_KIND-}" = browser ] && [ "$control_stdin" = 1 ]; then
    # Browser close owns detached Chromium and may outlive the generic group
    # grace. Reuse its control channel: repeated TERM could also interrupt the
    # worker's close subprocess via ordinary foreground signal forwarding.
    # The original parent reaps it; the lifeline reader is not its wait owner.
    # A reaped child must not authorize a recycled PID. The existing parent
    # edge identifies this still-owned worker without another custody record.
    if [ "$(native_process_field "$remote_child_pid" ppid)" = "$$" ]; then
      printf 'close\n' > "$control_pipe" || return 1
    fi
    # In the reader subshell this is not our child and wait returns immediately;
    # only the original parent can reap it. No Bash-4-only BASHPID is required.
    wait "$remote_child_pid" 2>/dev/null || true
    return 0
  fi
  # The scope, unlike a process group, retains detached workers.
  # Name only the scope this wrapper could have created; inherited scopes
  # belong to their containing executor and are never cancelled here.
  if owned_scope=$(owned_jobs_scope "$$" "$wrapper_token") && scope_has_members "$owned_scope"; then
    (printf '[hstack-exec] stopping owned job scope %s (reason=%s)\n' "${owned_scope##*/}" "$reason" >&2) || true
    signal_member "$reason" TERM scope "${owned_scope##*/}" '' || true
  else
    owned_scope=
  fi
  # After wait, an empty process group cannot have descendants left to
  # signal in that group. Keep detached and owned-scope cleanup independent.
  if [ "$reason" = completed ] && [ -z "$owned_scope" ] && ! kill -0 -- "-$remote_child_pid" 2>/dev/null; then
    return 0
  fi
  members=$(group_identities "$remote_child_pid")
  signal_current_descendants "$reason" TERM "$detached"
  # Detached shards can still need cancellation after the main group exits.
  if kill -0 -- "-$remote_child_pid" 2>/dev/null; then
    signal_member "$reason" TERM pgid "$remote_child_pid" "$members"
  elif [ -z "$owned_scope$detached" ]; then
    return 0
  fi
  for ((attempt=0; attempt<20; attempt++)); do
    kill -0 -- "-$remote_child_pid" 2>/dev/null || [ -n "$detached" ] || scope_has_members "$owned_scope" || break
    sleep 0.1
  done
  signal_current_descendants "$reason" KILL "$detached"
  # The command leader may already have exited. An original member's positive
  # start identity plus its current PGID prevents signaling a recycled group.
  finish_group_cancellation "$remote_child_pid" "$members" "$reason"
  if [ -n "$owned_scope" ]; then
    # Reuse custody's existing TERM grace above, including when the group
    # leader departed before its detached workers.
    stop_owned_jobs_scope "$reason" "$owned_scope"
  fi
}
# Teardown outlives the controller's output readers: a dead SSH dispatcher
# closes stdout/stderr with the lifeline, and the first diagnostic write would
# otherwise SIGPIPE custody before it stops the payload. Ignore PIPE only here,
# never before the payload starts, so the payload keeps the default disposition.
cancel() { trap '' HUP INT TERM PIPE; termination_reason=signal; terminate_command "$termination_reason"; exit 130; }
trap cleanup EXIT
trap cancel HUP INT TERM
if [ -n "$command_temp_parent" ]; then
  # Acquire scratch after installing the teardown traps. The 45-byte Chromium
  # socket suffix leaves 62 bytes of the 107-byte Linux limit for TMPDIR.
  # /var/tmp/hstack-XXXXXX is 22 bytes, independent of the target name.
  command_temp=$(mktemp -d "$command_temp_parent/hstack-XXXXXX") || exit 1
  command_temp_token=$(native_process_token "$$")
  export HAPPIER_REMOTE_EXEC_COMMAND_TEMP="$command_temp"
  if [ -z "${TMPDIR-}" ]; then
    export TMPDIR="$command_temp"
  fi
fi
# The dispatcher has already projected the worker's login PATH. Select Node
# from that same environment before handing off to the non-login payload.
HAPPIER_REMOTE_EXEC_NODE=$(command -v node)
export HAPPIER_REMOTE_EXEC_NODE
set -m
if [ "$lifetime_stdin" = 1 ]; then
  exec 3<&0
  if [ "$control_stdin" = 1 ]; then
    control_pipe="$pid_file.stdin"
    mkfifo -m 600 "$control_pipe" || exit 1
    exec 4<> "$control_pipe"
    (exec 3<&- 4>&-; exec bash "${BASH_SOURCE[0]}" payload "$pid_file" "$execution_id" "$$" "$wrapper_token" "$@" < "$control_pipe") &
  else
    # The lifeline belongs only to the custody reader. A payload's descendant
    # tree must not inherit this private descriptor as it launches more work.
    (exec 3<&-; exec bash "${BASH_SOURCE[0]}" payload "$pid_file" "$execution_id" "$$" "$wrapper_token" "$@" </dev/null) &
  fi
else
  (exec bash "${BASH_SOURCE[0]}" payload "$pid_file" "$execution_id" "$$" "$wrapper_token" "$@" <&0) &
fi
remote_child_pid=$!
command_temp_group=$remote_child_pid
register_command_temp() {
  local owner_record
  if owner_record=$(print_native_temp_owner "$$" "$command_temp_token" "$command_temp_group") &&
    (umask 077; set -C; printf '%s\n' "$owner_record" > "$command_temp/.happier-test-temp-owner"); then
    return 0
  fi
  printf '[hstack-exec] command temporary root registration failed: %s\n' "$command_temp" >&2
  return 1
}
if [ -n "$command_temp" ]; then register_command_temp; fi
if [ "$lifetime_stdin" = 1 ]; then
  (
    [ -z "$control_pipe" ] || exec 4>&-
    # Read until the controller-owned writer disappears. No heartbeat, timeout,
    # external registry, or process-name scan supplies execution authority.
    while IFS= read -r line; do
      if [ "$control_stdin" = 1 ]; then
        printf '%s\n' "$line" > "$control_pipe"
      fi
    done
    # Leader exit can make the wrapper's wait finish during TERM. Once EOF is
    # observed, cleanup must not interrupt the final KILL of stubborn children.
    trap '' HUP INT TERM PIPE
    terminate_command lifeline_eof
    rm -f -- "$pid_file"
  ) <&3 &
  lifetime_pid=$!
  lifetime_token=$(native_process_token "$lifetime_pid")
  exec 3<&-
fi
if [ -t 0 ]; then fg %1; else wait "$remote_child_pid"; fi
command_status=$?
# Only the owning systemd unit can distinguish a scope OOM from a signal exit.
if [ "$command_status" = 143 ] || [ "$command_status" = 137 ] || [ "$command_status" = 130 ]; then
  unit=$(jobs_scope_unit "$$" "$wrapper_token")
  if [ "$(systemctl --user show "$unit" --property=Result --value 2>/dev/null)" = oom-kill ]; then
    printf '[hstack-exec] HSTACK_SCOPE_OOM: %s\n' "$unit" >&2
  fi
fi
terminate_command || true
remote_child_pid=
exit "$command_status"
}
