export const MANAGED_SSH_REPAIR_USERNAME = 'happier-repair';
export const REPAIR_COMMAND_PATH = '/usr/local/libexec/happier-repair';
export const REPAIR_COMMAND_HEADER = '#!/bin/sh\n# Happier managed SSH repair command\n';
export const REPAIR_COMMANDS = ['status', 'restart', 'reboot'] as const;

const serviceUnitName = /^(?!-)[a-zA-Z0-9@_.-]+\.service(?![\s\S])/;
const serviceUserName = /^[a-z_][a-z0-9_-]*\$?(?![\s\S])/i;

type RepairService = Readonly<{ unit: string; uid: number; username: string }>;

/** Resolve the service from the root process's kernel ancestry, including through sudo's session scopes. */
export async function readRepairService(
  pid: number,
  readHostFile: (path: string) => Promise<string>,
  readPasswd: (uid: string) => Promise<string[] | null>,
): Promise<RepairService | null> {
  while (pid > 1) {
    const status = await readHostFile(`/proc/${pid}/status`);
    const realUid = /^Uid:[ \t]+(\d+)[ \t]+(\d+)[ \t]/m.exec(status);
    if (realUid && realUid[1] !== '0' && realUid[1] === realUid[2]) {
      const cgroup = await readHostFile(`/proc/${pid}/cgroup`);
      const service = /^0::\/user\.slice\/user-([1-9]\d*)\.slice\/user@\1\.service\/(?:[A-Za-z0-9._@-]+\.slice\/)*([A-Za-z0-9._@-]+\.service)(?:\/[^\n]*)?$/m.exec(cgroup);
      if (service?.[1] === realUid[1] && serviceUnitName.test(service[2])) {
        const account = await readPasswd(service[1]);
        if (account && account[2] === realUid[1] && serviceUserName.test(account[0])) {
          return { unit: service[2], uid: Number(service[1]), username: account[0] };
        }
        return null;
      }
    }
    pid = Number(/^PPid:[ \t]+(\d+)$/m.exec(status)?.[1] ?? 0);
  }
  return null;
}

export function renderRepairCommand({ unit, uid, username }: RepairService): string {
  if (!serviceUnitName.test(unit) || !serviceUserName.test(username) || !Number.isSafeInteger(uid) || uid <= 0) {
    throw new Error('Expected the installed systemd user service');
  }
  return `${REPAIR_COMMAND_HEADER}export LC_ALL=C PATH=/usr/sbin:/usr/bin:/sbin:/bin
unit='${unit}'
service_user='${username}'
service_uid='${uid}'

manager() {
  [ "$(/usr/bin/id -u -- "$service_user")" = "$service_uid" ] || return 1
  /usr/bin/env -i LC_ALL=C /usr/sbin/runuser -u "$service_user" -- /usr/bin/env -i LC_ALL=C \\
    XDG_RUNTIME_DIR=/run/user/$service_uid DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$service_uid/bus \\
    /usr/bin/systemctl --user --no-ask-password "$@"
}

read_state() {
  state=$(manager show --no-pager --property=LoadState,ActiveState,InvocationID -- "$unit") || return 1
  load= active= invocation=
  while IFS='=' read -r property value; do
    case "$property" in
      LoadState) load=$value ;;
      ActiveState) active=$value ;;
      InvocationID) invocation=$value ;;
    esac
  done <<HAPPIER_UNIT_STATE
$state
HAPPIER_UNIT_STATE
  [ "$load" = loaded ]
}

boot_baseline() {
  while read -r property value remainder; do
    [ "$property" = btime ] || continue
    case "$value" in
      ''|0|*[!0-9]*) return 1 ;;
    esac
    printf 'BOOTED_AT=%s000\\n' "$value"
    return 0
  done < /proc/stat
  return 1
}

if [ "$#" -eq 2 ] && [ "$1" = -c ] && [ "$2" = '${REPAIR_COMMAND_PATH}' ]; then
  case "\${SSH_ORIGINAL_COMMAND-}" in
    status|restart|reboot) exec /usr/bin/env -i /usr/bin/sudo -n -- ${REPAIR_COMMAND_PATH} "$SSH_ORIGINAL_COMMAND" ;;
    *) exit 126 ;;
  esac
fi

[ "$#" -eq 1 ] && [ "$(/usr/bin/id -u)" = 0 ] || exit 126
case "$1" in
  status)
    read_state || exit 1
    case "$active" in
      active) exit 0 ;;
      failed) exit 42 ;;
      inactive) exit 43 ;;
      *) exit 1 ;;
    esac ;;
  restart)
    read_state || exit 1
    baseline=$(boot_baseline) || exit 1
    before=$invocation
    if manager restart -- "$unit" >/dev/null; then
      read_state || exit 1
      if [ "$active" = active ]; then
        printf '%s\\n' "$baseline"
        exit 0
      fi
    else
      read_state || exit 1
    fi
    [ "$active" = failed ] && [ "$invocation" != "$before" ] || exit 1
    case "$invocation" in
      *[!0-9a-f]*|00000000000000000000000000000000) exit 1 ;;
    esac
    [ "\${#invocation}" -eq 32 ] || exit 1
    printf '%s\\n' "$baseline"
    exit 40 ;;
  reboot)
    baseline=$(boot_baseline) || exit 1
    /usr/bin/env -i LC_ALL=C /usr/bin/systemctl --system --no-ask-password reboot || exit 1
    printf '%s\\n' "$baseline"
    exit 0 ;;
  *) exit 126 ;;
esac
`;
}
