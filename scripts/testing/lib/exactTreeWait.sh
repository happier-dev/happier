#!/bin/bash
# Keep just the controller end of the worker's lifetime pipe while SSH owns the job.
# The request can exceed ARG_MAX per argument and must never appear in ps.
frame=$1 worker=$2 count=$3
shift 3
transport=( "${@:1:count}" )
shift "$count"
cancelled=0 status=126 phase= retire=1 logger_pid=
trap 'cancelled=1; exec 3>&-' HUP INT TERM
trap 'rm -f -- "$frame"' EXIT
if [[ ${HAPPIER_EXACT_TREE_SERVICE:-} == 1 ]]; then
  exec 4> >(exec "$HAPPIER_EXACT_NODE" "$HAPPIER_EXACT_OUTPUT_SCRIPT")
  logger_pid=$!
fi
while (( !cancelled )) && IFS= read -r request < "$frame"; do
  write_failed=0
  if [[ -n ${logger_pid:-} ]]; then
    exec 3> >(exec ssh "${transport[@]}" >&4 2>&1)
  else
    exec 3> >(exec ssh "${transport[@]}")
  fi
  pid=$!
  trap '' PIPE
  if (( !cancelled )); then printf '%s%s\n' "${phase:+$phase }" "$request" >&3 || write_failed=1; fi
  unset request
  if (( cancelled )); then exec 3>&-; fi
  wait "$pid"
  status=$?
  exec 3>&-
  # A trapped signal interrupts wait. Reap SSH before retiring the isolated ref.
  if (( cancelled )); then wait "$pid" 2>/dev/null; fi
  if (( write_failed && !status )); then status=126; fi
  if (( cancelled || status != 255 )) || [[ -n $phase ]]; then break; fi
  echo "[exact-tree] SSH connection to $worker dropped. Waiting before checking whether validation can resume." >&2
  # Stagger the single recovery over the fleet's one-minute resubmission window.
  sleep "$((1 + RANDOM % 60))" &
  delay=$!
  wait "$delay"
  if (( cancelled )); then kill "$delay" 2>/dev/null; break; fi
  # Only the worker can distinguish a queued phase from a lost result.
  exec 4< <(exec ssh "$@" <<<recover 2>/dev/null)
  probe=$!
  # Drain the marker while SSH is running. Named failure evidence can exceed
  # the pipe capacity, and the marker is useful only after SSH confirms it.
  if (( !cancelled )); then IFS= read -r phase <&4 || phase=; fi
  exec 4<&-
  if (( !cancelled )); then wait "$probe"; probe_status=$?; fi
  if (( cancelled )); then
    kill "$probe" 2>/dev/null
    wait "$probe" 2>/dev/null
    break
  fi
  if (( probe_status == 255 )); then break; fi
  retire=0
  if (( probe_status != 0 )); then
    echo "[exact-tree] could not retire isolated turn on $worker" >&2
    break
  fi
  [[ $phase == RED || $phase == GREEN || $phase =~ ^GREEN:[0-9]+(:[A-Za-z0-9_-]+)?$ || $phase =~ ^BASELINE:[0-9]+:[0-9]+:[A-Za-z0-9_-]+$ ]] || break
  retire=1
  echo "[exact-tree] resuming waiting ${phase%%:*} on $worker at original arrival" >&2
done
if [[ -n ${logger_pid:-} ]]; then
  exec 4>&-
  wait "$logger_pid" || echo '[exact-tree] outputError=exact-tree-output-unavailable cause=logger-exit' >&2
fi
if (( retire && (cancelled || status >= 126) )); then
  ssh "$@" </dev/null >/dev/null 2>&1 || echo "[exact-tree] could not retire isolated turn on $worker" >&2
fi
if (( cancelled )); then exit 130; fi
if (( status == 255 )); then
  echo "[exact-tree] Lost the SSH connection to $worker" >&2
elif (( status != 0 )); then
  echo "[exact-tree] Exact tree validation failed on $worker ($status)" >&2
else
  exit 0
fi
exit 1
