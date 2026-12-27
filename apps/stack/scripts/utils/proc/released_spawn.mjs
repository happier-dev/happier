import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const userRun = ['--user', '--quiet', '--expand-environment=no'];
const readOwnCgroup = () => /^0::(.*)$/mu.exec(readFileSync('/proc/self/cgroup', 'utf8'))?.[1] ?? '';

// Job scope cleanup and transient user service exit both reap detached
// descendants. Only callers releasing an independent child use this spawn.
export function resolveReleasedSpawn() {
  if (process.platform !== 'linux') return spawn;
  try {
    const cgroup = readOwnCgroup();
    if (!cgroup.includes('/happier-jobs.slice/')) {
      if (!process.env.INVOCATION_ID) return spawn;
      const unit = /\/user@\d+\.service\/(?:[^/]+\/)*([^/]+\.service)$/u.exec(cgroup)?.[1];
      if (!unit) return spawn;
      const properties = new Set(execFileSync('systemctl', ['--user', 'show',
        '--property=Transient,ExitType,KillMode', '--', unit], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n'));
      if (!properties.has('Transient=yes') || !properties.has('ExitType=main')
        || !(properties.has('KillMode=control-group') || properties.has('KillMode=mixed'))) return spawn;
    }
  } catch {
    return spawn;
  }
  // The scope exec preserves the child PID and IPC lifeline, so the caller
  // still owns readiness, cancellation and explicit teardown.
  return (command, args, options) => spawn('systemd-run',
    [...userRun, '--scope', '--', command, ...args], options);
}
