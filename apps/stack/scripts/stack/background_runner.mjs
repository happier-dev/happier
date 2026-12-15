import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { releaseChildFromLauncher, spawnChildWithLauncherLifeline } from '../utils/execution_host/foreground_child.mjs';
import { completeSourceRestart, publishSourceRestartFailure, registerSourceRestartRunner } from '../runtime/shared/pending_source_start.mjs';
import { SOURCE_RESTART_RUNNER_READY, SOURCE_RESTART_RUNNER_ACTIVATE, SOURCE_RESTART_RUNNER_ACTIVATED } from '../runtime/shared/source_restart_runner.mjs';

import { killProcessTree } from '../utils/proc/proc.mjs';

function resolvePreparedReloadSpawn({ background, env }) {
  if (!background || env.HAPPIER_DEV_TARGET_EXECUTION === '1' || env.HAPPIER_STACK_PREPARED_SOURCE_RELOAD !== '1'
    || process.platform !== 'linux' || !process.env.INVOCATION_ID) return spawn;
  try {
    const cgroup = /^0::(.*)$/mu.exec(readFileSync('/proc/self/cgroup', 'utf8'))?.[1];
    const unit = /\/user@\d+\.service\/(?:[^/]+\/)*([^/]+\.service)$/u.exec(cgroup ?? '')?.[1];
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
    ['--user', '--scope', '--quiet', '--expand-environment=no', '--', command, ...args], options);
}

// A background runner outlives start, but Ctrl-C must still cancel it while
// start owns readiness. Both pinned and allocated ports share this handoff.
export function spawnBackgroundStackRunner(scriptPath, args, { rootDir, env, logFd, restart, background = true }) {
  // A worker's remote observer transports readiness for the durable Stack.
  // Losing that transport must not stop the recorded owner.
  const start = !restart && env.HAPPIER_DEV_TARGET_EXECUTION === '1' ? spawn : spawnChildWithLauncherLifeline;
  // The incumbent's stop sweep must not acquire its waiting successor. Stack
  // bindings enter this process with activation, after that stop has finished.
  const waitingEnv = restart ? Object.fromEntries(Object.entries(env).filter(([key]) =>
    !key.startsWith('HAPPIER_STACK_') && key !== 'HAPPIER_DEV_TARGET_EXECUTION')) : env;
  const runnerArgs = restart
    ? [fileURLToPath(new URL('../runtime/shared/source_restart_runner.mjs', import.meta.url)), JSON.stringify({ ...restart, scriptPath, args })]
    : [scriptPath, ...args];
  const child = start(process.execPath, runnerArgs, {
    cwd: rootDir,
    env: waitingEnv,
    stdio: [background ? 'ignore' : 'inherit', logFd, logFd],
    shell: false,
    // POSIX creates a new session/group. Windows gives the runner its own
    // console; hide it while retaining independence from the starter's console.
    detached: background,
    windowsHide: true,
  }, resolvePreparedReloadSpawn({ background, env }));
  const handlers = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => [signal, () => {
    if (!child.pid || child.exitCode != null || child.signalCode != null) return;
    if (process.platform === 'win32') {
      // Windows signals terminate one process abruptly; reuse owned-tree cleanup.
      void killProcessTree(child, signal).then(result => {
        if (!result.ok) console.error('[stack] background runner cancellation failed');
      }, () => console.error('[stack] background runner cancellation failed'));
    } else {
      child.kill(signal);
    }
  }]));
  const dispose = () => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  };
  for (const [signal, handler] of handlers) process.on(signal, handler);
  child.once('error', dispose);
  child.once('exit', dispose);
  const failRestart = failure => restart ? publishSourceRestartFailure({ ...restart, runnerPid: child.pid, failure }) : Promise.resolve();
  const ready = restart ? new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      const failure = { code: 'ESOURCERESTARTRUNNEREXITED', reason: signal ?? `exit_${code}` };
      const terminal = code === 0 ? completeSourceRestart({ ...restart, runnerPid: child.pid }) : failRestart(failure);
      void terminal.catch(error => console.error('[stack] restart exit publication failed:', error)).then(() => {
        reject(Object.assign(new Error('Replacement runner exited before activation'), failure));
      });
    });
    child.on('message', function onReady(message) {
      if (message !== SOURCE_RESTART_RUNNER_READY) return;
      child.off('message', onReady);
      registerSourceRestartRunner({ ...restart, runnerPid: child.pid }).then(resolve, reject);
    });
  }) : undefined;
  ready?.catch(() => {});
  return {
    child,
    ...(restart ? {
      ready,
      async activate(activationEnv, owner) {
        await ready;
        return new Promise((resolve, reject) => {
          const onExit = (exitCode, signal) => reject(Object.assign(new Error('Replacement runner exited during activation'),
            { code: 'ESOURCERESTARTRUNNEREXITED', exitCode, signal }));
          child.once('exit', onExit);
          child.on('message', function onActivated(message) {
            if (message?.type !== SOURCE_RESTART_RUNNER_ACTIVATED) return;
            child.off('message', onActivated);
            child.off('exit', onExit);
            resolve(message);
          });
          child.send({ type: SOURCE_RESTART_RUNNER_ACTIVATE, env: activationEnv, owner: owner ? { ...owner, rootDir } : null },
            error => { if (error) reject(error); });
        });
      },
      async completeRestart() { await completeSourceRestart({ ...restart, runnerPid: child.pid }); },
      failRestart,
    } : {}),
    release() {
      dispose();
      releaseChildFromLauncher(child);
      child.unref();
    },
  };
}
