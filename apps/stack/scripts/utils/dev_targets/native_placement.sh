# Shared eligibility for dispatch and pre-dispatch clients that need a worker
# before they ship a payload to it. The native projection owns the command pool.
execution_target_is_automatic() {
  eval '[ "${target_'"$1"'_automatic-1}" = 1 ]'
}

execution_target_accepts_resource_class() {
  # Quick-test slots sit beside a host's other work and its class list.
  if [ "${HSTACK_EXEC_FOCUSED_WORKTREE-}" = direct ]; then
    case "$2" in focused-validation|focused-validation-ui|focused-validation-cli) ;; *) return 1 ;; esac
    [ -n "$(value_for_target focused_slots "$1")" ]
    return
  fi
  eval 'candidate_role_name=${target_'"$1"'_name-}'
  if [ -n "${focused_primary_name-}" ] && [ "$candidate_role_name" = "$focused_primary_name" ]; then
    case "${3-}:${HSTACK_EXEC_FOCUSED_WORKTREE-}:$2" in
      3:1:focused-validation-ui|3:1:focused-validation-cli) ;;
      *)
        # The rolling type check compares one HEAD at a time, at low CPU priority.
        # It may use a class that this host lists beside its quick tests.
        [ "${HSTACK_EXEC_ROLLING_TYPES-}" = 1 ] || return 1
        eval 'primary_classes=${target_'"$1"'_auto_resource_classes-}'
        case " $primary_classes " in *" $2 "*) ;; *) return 1 ;; esac ;;
    esac
  fi
  [ "${command_mode-}" = auto ] || return 0
  if [ -n "${3-}" ] && [ -z "$2" ]; then return 0; fi
  eval 'allowed_classes=${target_'"$1"'_auto_resource_classes-*}'
  [ "$allowed_classes" != '*' ] || return 0
  case " $allowed_classes " in
    *" $2 "*) return 0 ;;
    *) return 1 ;;
  esac
}

execution_target_is_excluded() {
  case " ${HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS-} " in
    *" $1 "*) return 0 ;;
    *) return 1 ;;
  esac
}

value_for_target() {
  eval "printf '%s' \"\${target_${2}_${1}-}\""
}

execution_target_ssh_config() {
  if [ -n "${projection_mutagen_ssh_path-}" ] && [ -f "$projection_mutagen_ssh_path/config" ]; then
    printf '%s' "$projection_mutagen_ssh_path/config"
  else
    value_for_target ssh_config "$1"
  fi
}

print_execution_worker_connections() (
  [ "${command_mode-}" != local ] || return 0
  worker_number=1
  while [ "$worker_number" -le "${target_count-0}" ]; do
    if execution_target_is_automatic "$worker_number" &&
      execution_target_accepts_resource_class "$worker_number" "${1-}" "${2-0}"; then
      worker_name=$(value_for_target name "$worker_number")
      if ! execution_target_is_excluded "$worker_name"; then
        printf '%s\0%s\0%s\0%s\0%s\0' "$worker_name" "$(value_for_target ssh "$worker_number")" \
          "$(execution_target_ssh_config "$worker_number")" "$(value_for_target cli_home "$worker_number")" \
          "$(value_for_target remote_path "$worker_number")"
        # Keep the retired memory field at the existing wire position for
        # readers deployed separately from this launcher.
        case "${2-0}" in
          1) printf '0\0' ;;
          2)
            disk_floor=$(value_for_target host_disk_floor_bytes "$worker_number")
            printf '0\0%s\0' "${disk_floor:-0}" ;;
          3)
            # The retired memory field keeps the eight-field endpoint layout.
            role=
            if [ "$worker_name" = "${focused_primary_name-}" ]; then role=focused-primary; fi
            if [ "${HSTACK_EXEC_FOCUSED_WORKTREE-}" = direct ]; then role=focused-slots:$(value_for_target focused_slots "$worker_number"); fi
            printf '%s\0%s\0%s\0' "$role" "$(value_for_target host_disk_floor_bytes "$worker_number")" \
              "$(value_for_target executor_repo_dir "$worker_number")" ;;
        esac
      fi
    fi
    worker_number=$((worker_number + 1))
  done
)

# Serialize the host-local decision with publication of its existing active
# record. Probing, synchronization, worker admission and payloads stay outside.
acquire_placement_decision() {
  placement_decision_held=0
  # The native Darwin controller retains its existing PID-based reservation
  # path when flock is absent; Linux controllers already require flock for
  # lifetime-locked dispatch records across sandbox PID namespaces.
  command -v flock >/dev/null 2>&1 || return 0
  exec 7>>"$1/placement-decision.lock" || return 1
  if ! flock 7; then
    exec 7>&-
    return 1
  fi
  placement_decision_held=1
}

release_placement_decision() {
  if [ "${placement_decision_held-0}" = 1 ]; then
    flock -u 7 2>/dev/null || true
    exec 7>&-
    placement_decision_held=0
  fi
}
