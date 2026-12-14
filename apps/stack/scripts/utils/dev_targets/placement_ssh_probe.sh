#!/usr/bin/env bash
# Read-only SSH probes can retry a broken mux channel once. Automatic placement
# gives the whole exchange one deadline while explicitly placed probes wait.
budget=$1
completion=$2
config=$3
target=$4
probe=$5
shift 5

ssh_options=(-T)
if [[ -n "$config" ]]; then
  ssh_options+=(-F "$config")
fi

run_ssh() {
  if [[ "$budget" == 0 ]]; then
    ssh "$@"
  else
    ssh "$@" 8>&- &
    ssh_pid=$!
    wait "$ssh_pid"
    local status=$?
    ssh_pid=
    return "$status"
  fi
}

run_probe() {
  local status=0
  run_ssh "${ssh_options[@]}" -o BatchMode=yes "$@" "$target" "$probe" || status=$?
  if [[ "$status" == 255 ]]; then
    run_ssh "${ssh_options[@]}" -o ControlMaster=no -o ControlPath=none -o BatchMode=yes "$@" "$target" "$probe"
    return $?
  fi
  return "$status"
}

if [[ "$budget" == 0 ]]; then
  run_probe "$@"
  exit $?
fi

mkfifo "$completion" || exit 1
exec 8<>"$completion" || exit 1
rm -f -- "$completion" || exit 1
(
  # Only this job's direct SSH client belongs to the watchdog. The control
  # master, remote work and other requests have their own lifecycles.
  ssh_pid=
  trap 'if [[ -n "$ssh_pid" ]]; then kill -KILL "$ssh_pid" 2>/dev/null; wait "$ssh_pid"; fi; exit 124' TERM
  status=0
  run_probe "$@" || status=$?
  printf '%s\n' "$status" >&8
) &
probe_pid=$!
if IFS= read -r -t "$budget" status <&8; then
  wait "$probe_pid"
  exit "$status"
fi
kill -TERM "$probe_pid" 2>/dev/null
wait "$probe_pid"
exit 124
