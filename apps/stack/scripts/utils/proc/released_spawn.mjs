import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const userRun = ['--user', '--quiet', '--expand-environment=no'];
const readOwnCgroup = () => /^0::(.*)$/mu.exec(readFileSync('/proc/self/cgroup', 'utf8'))?.[1] ?? '';

/** Prepare a service started by the user manager when the caller belongs to
 * its per-user slice, including logind SSH sessions beside the user manager. */
export function resolveReleasedUserService(command, args, { cwd, unsetEnvironment }) {
  if (process.platform !== 'linux') return null;
  const uid = process.getuid();
  let cgroup;
  try { cgroup = readOwnCgroup(); } catch { return null; }
  if (!cgroup.startsWith(`/user.slice/user-${uid}.slice/`)) return null;

  // A scope preserves the caller's ancestry. Custody can still cancel a
  // released child by PID, so the manager itself must start this service.
  const env = { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${uid}` };
  const path = env.PATH === undefined ? [] : ['--setenv=PATH'];
  return { args: [...userRun, '--collect', '--no-ask-password', '--service-type=notify',
    '--property=NotifyAccess=all', '--property=TimeoutStartSec=infinity',
    `--property=UnsetEnvironment=${unsetEnvironment.join(' ')}`, `--working-directory=${cwd}`,
    ...path, '--', command, ...args], env };
}

// A transient user service reaps its entire cgroup on main-process exit.
// Only callers releasing an independent child should select this spawn.
export function resolveReleasedSpawn() {
  if (process.platform !== 'linux' || !process.env.INVOCATION_ID) return spawn;
  try {
    const unit = /\/user@\d+\.service\/(?:[^/]+\/)*([^/]+\.service)$/u.exec(readOwnCgroup())?.[1];
    if (!unit) return spawn;
    const properties = new Set(execFileSync('systemctl', ['--user', 'show',
      '--property=Transient,ExitType,KillMode', '--', unit], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n'));
    if (!properties.has('Transient=yes') || !properties.has('ExitType=main')
      || !(properties.has('KillMode=control-group') || properties.has('KillMode=mixed'))) return spawn;
  } catch {
    return spawn;
  }
  // The transient service kills its cgroup when its command exits. A sibling
  // scope lets the released controller keep serving. The scope exec preserves
  // the runner PID and IPC lifeline, so pre-readiness cancellation still works.
  return (command, args, options) => spawn('systemd-run',
    [...userRun, '--scope', '--', command, ...args], options);
}
