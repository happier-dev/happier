import { pathToFileURL } from 'node:url';
import { publishSourceRestartFailure } from './pending_source_start.mjs';

export const SOURCE_RESTART_RUNNER_READY = 'happier:source-restart-runner-ready';
export const SOURCE_RESTART_RUNNER_ACTIVATE = 'happier:source-restart-runner-activate';
export const SOURCE_RESTART_RUNNER_ACTIVATED = 'happier:source-restart-runner-activated';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { registerLauncherDisconnectCleanup } = await import('../../utils/execution_host/launcher_lifeline.mjs');
  const { stackBaseDir, requestId, scriptPath, args } = JSON.parse(process.argv[2]);
  registerLauncherDisconnectCleanup(() => publishSourceRestartFailure({ stackBaseDir, requestId, runnerPid: process.pid,
    failure: { code: 'ESOURCERESTARTCONTROLLEREXITED', reason: 'controller_exited' } }));
  const activation = new Promise(resolve => {
    process.on('message', function activate(message) {
      if (message?.type !== SOURCE_RESTART_RUNNER_ACTIVATE) return;
      process.off('message', activate);
      resolve(message);
    });
  });
  // This is the actual replacement runner. It imports the runtime only after
  // the existing controller has selected source, ports and runtime ownership.
  process.channel.ref();
  process.send(SOURCE_RESTART_RUNNER_READY);
  const selected = await activation;
  Object.assign(process.env, selected.env);
  let observer = null;
  if (selected.owner) {
    const { spawnStackOwnerDeathWatchdog } = await import('../../utils/stack/owner_death_watchdog.mjs');
    observer = spawnStackOwnerDeathWatchdog({ ...selected.owner, baseDir: stackBaseDir,
      ownerPid: process.pid, env: process.env });
    if (!observer) throw new Error('Replacement runtime owner observer could not be adopted');
    await observer.ready;
  }
  process.send({ type: SOURCE_RESTART_RUNNER_ACTIVATED, observerPid: observer?.pid ?? null });
  process.channel?.unref();
  process.argv = [process.execPath, scriptPath, ...args];
  await import(pathToFileURL(scriptPath).href);
}
