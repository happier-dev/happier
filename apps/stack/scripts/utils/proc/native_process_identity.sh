# Shared native process identity for admission and remote custody. The kernel
# start token guards PID reuse; '-' means no strong identity is available.
print_native_temp_owner() {
  local pid=$1 token=$2 group=$3 boot_id
  case "$pid:$token:$group" in *[!0-9:]*|:*|*::*|*:) return 1 ;; esac
  [ "$pid" -gt 1 ] && [ "$group" -gt 1 ] || return 1
  IFS= read -r boot_id </proc/sys/kernel/random/boot_id || return 1
  [ -n "$boot_id" ] || return 1
  printf 'happier-test-temp-v1\n%s\n%s\n%s\n%s\n' "$boot_id" "$pid" "$token" "$group"
}

native_read_process_token() {
  native_token_pid=$1
  native_process_parent=
  native_process_token_value=-
  native_process_state=-
  if [ -r "/proc/$native_token_pid/stat" ]; then
    # comm is parenthesized and can itself contain spaces or parentheses. The
    # state starts after its final closing delimiter; starttime is field 20
    # of that suffix, matching the cli-common process identity parser.
    native_stat=
    while IFS= read -r native_stat_line; do
      native_stat="$native_stat $native_stat_line"
    done 2>/dev/null < "/proc/$native_token_pid/stat" || return 0
    native_stat_fields=${native_stat##*) }
    [ "$native_stat_fields" != "$native_stat" ] || return 0
    # Kernel fields after comm contain no glob characters; split only those
    # numeric/state fields. Function positional parameters do not affect callers.
    set -- $native_stat_fields
    [ "$#" -ge 20 ] || return 0
    native_process_state=$1
    native_process_parent=$2
    native_process_group=$3
    native_process_nice=${17}
    shift 19
    case "$1" in ''|*[!0-9]*) ;; *) native_process_token_value=$1 ;; esac
  elif [ ! -d /proc/self ] && [ "$(uname -s)" = Darwin ]; then
    # The Darwin process table exposes birth time rather than Linux ticks.
    # Keep the numeric token format shared by custody records and signal events.
    set -- $(LC_ALL=C TZ=UTC ps -p "$native_token_pid" -o lstart=,stat= 2>/dev/null)
    [ "$#" -eq 6 ] || return 0
    native_process_state=${6%"${6#?}"}
    native_birth=$(LC_ALL=C date -j -u -f '%a %b %e %T %Y' "$1 $2 $3 $4 $5" +%s 2>/dev/null) || return 0
    case "$native_birth" in ''|*[!0-9]*) ;; *) native_process_token_value=$native_birth ;; esac
  fi
}

native_process_field() {
  # Linux ps -p scans the entire process table even for a single PID.
  # Read the same procfs record as the birth token, including unusual comm.
  if [ -d /proc/self ]; then
    native_read_process_token "$1"
    [ "$native_process_token_value" != - ] || return 1
    case "$2" in
      ppid) printf '%s\n' "$native_process_parent" ;;
      pgid) printf '%s\n' "$native_process_group" ;;
      ni) printf '%s\n' "$native_process_nice" ;;
    esac
  else
    ps -p "$1" -o "$2=" 2>/dev/null | tr -d ' '
  fi
}

native_process_token() {
  native_read_process_token "$1"
  printf '%s' "$native_process_token_value"
}

collect_descendants() (
  # Keep the iterator private to each recursive call in POSIX shells too.
  for child in $(ps -eo pid=,ppid= | awk -v parent="$1" '$2 == parent {print $1}'); do
    collect_descendants "$child"
  done
  printf '%s\n' "$1"
)

native_process_is_current() {
  native_current_pid=$1
  native_current_token=$2
  case "$native_current_pid" in ''|*[!0-9]*) return 1 ;; esac
  native_read_process_token "$native_current_pid"
  # PID existence and a matching start token also hold for an unreaped zombie.
  # Terminal tasks cannot execute work or retain a future resource envelope;
  # sleeping, blocked, stopped and orphaned live tasks still can.
  case "$native_process_state" in Z|X|x) return 1 ;; esac
  if [ "$native_current_token" = - ]; then
    kill -0 "$native_current_pid" 2>/dev/null
    return
  fi
  [ "$native_process_token_value" != - ] || return 1
  [ "$native_process_token_value" = "$native_current_token" ]
}

# Retirement is weaker than authenticated custody: an unreadable birth witness
# cannot authorize reuse, but also cannot prove that a reservation is gone.
# Keep parity with ownership.mjs#isRecordedStackProcessRetired: definite absence,
# birth mismatch retires; inconclusive observations retain custody. Native
# records carry boot-relative ticks, not a wall-clock birth/boot witness, so a
# reboot alone cannot prove retirement of a legacy record with matching ticks.
# Callers observe only their host's kernel PID space and host-local records.
native_process_is_provably_retired() {
  native_retired_pid=$1
  native_retired_token=$2
  native_process_state=-
  case "$native_retired_pid" in ''|*[!0-9]*|0) return 0 ;; esac
  [ "${#native_retired_pid}" -le 10 ] && [ "$native_retired_pid" -le 2147483647 ] || return 0
  native_read_process_token "$native_retired_pid"
  case "$native_process_state" in Z|X|x) return 0 ;; esac
  if [ "$native_retired_token" != - ] && [ "$native_process_token_value" != - ] \
    && [ "$native_retired_token" != "$native_process_token_value" ]; then return 0; fi
  kill -0 "$native_retired_pid" 2>/dev/null && return 1
  # POSIX shell kill has no errno API. Its C-locale ESRCH diagnostic is the
  # native boundary adapter; permission and every unknown error remain present.
  native_absence_error=$(LC_ALL=C kill -0 "$native_retired_pid" 2>&1) && return 1
  case "$native_absence_error" in *'No such process'*) return 0 ;; *) return 1 ;; esac
}
