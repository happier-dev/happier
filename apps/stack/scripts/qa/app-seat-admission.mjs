import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The controller streams this entry with -e for both placement and startup.
// The executor mirror owns filesystem inspection and the host admission client.
const [executorDir, diskFloor, program, targetHome, ...args] = process.argv.slice(1);
const workerModule = name => import(pathToFileURL(join(executorDir, 'apps/stack/scripts/utils', name)));
const { applyPackageManagerCachePaths } = await workerModule('proc/package_manager_cache.mjs');

const env = { ...process.env };
applyPackageManagerCachePaths(env);
env.HAPPIER_QA_SEAT_STACK_REPO = executorDir;
if (diskFloor !== '-') env.HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES = diskFloor;

// Largest measured installed nl3 checkout (dhf-home-1219, Dec 19).
const diskRequest = {
  className: 'runtime-build',
  repoDir: join(targetHome, 'app-seats'),
  cacheBaseDir: env.pnpm_config_store_dir,
  requiredAdditionalBytes: 7_757_864_960,
};

if (program === '--check') {
  const { runWorkerDiskBudgetCommand } = await workerModule('dev_targets/worker_disk_budget.mjs');
  await runWorkerDiskBudgetCommand([
    '--check', `--class=${diskRequest.className}`,
    `--repo=${diskRequest.repoDir}`, `--cache=${diskRequest.cacheBaseDir}`,
    `--required-additional-bytes=${diskRequest.requiredAdditionalBytes}`,
    ...(diskFloor === '-' ? [] : [`--minimum-free-bytes=${diskFloor}`]),
  ]);
} else {
  const [{ runHostAdmittedTask }, { exitWithCommandResult, runCommand }] = await Promise.all([
    workerModule('proc/admission_client.mjs'),
    workerModule('proc/proc.mjs'),
  ]);
  const [, mode, label] = args;
  // Refresh reinstalls a running seat under the same startup grant as start.
  const operation = env.HAPPIER_QA_SEAT_OPERATION === 'refresh' ? 'refresh' : 'start';
  const appSeatUnit = `app-seat-${label}-${mode === 'app' ? 'metro' : 'server'}.service`;
  // SSH's output reader disappears with the session. Observe that write end
  // without writing to it or consuming the bundle / Home-cut reply on stdin.
  // The observer's private stdin also closes when this Node process exits.
  const watcher = spawn('python3', ['-I', '-c', `
import select
import sys

poller = select.poll()
poller.register(0, 0)
poller.register(3, 0)
events = dict(poller.poll())
if 0 in events:
    sys.exit(2)
sys.exit(0 if events[3] & (select.POLLERR | select.POLLHUP) else 1)
`], { stdio: ['pipe', 'ignore', 'inherit', 1] });
  const controller = new AbortController();
  const disconnected = Object.assign(new Error('App seat SSH output channel closed'), {
    code: 'HSTACK_SEAT_CONTROLLER_DISCONNECTED',
  });
  const watchFailed = cause => controller.abort(Object.assign(new Error('App seat SSH connection watcher failed', { cause }), {
    code: 'HSTACK_SEAT_CONNECTION_WATCH_FAILED',
  }));
  watcher.once('error', watchFailed);
  watcher.once('exit', (status, signal) => {
    if (status === 0) controller.abort(disconnected);
    else if (status !== 2) watchFailed(signal ?? status);
  });
  const watcherClosed = new Promise(resolve => watcher.once('close', resolve));

  let result;
  try {
    result = await runHostAdmittedTask({
      ...diskRequest, appSeatUnit, env, signal: controller.signal,
      queueFirst: env.HAPPIER_QA_SEAT_QUEUE_FIRST === '1',
    }, (admittedEnv, signal) => runCommand('bash', ['-c', program, 'app-seat', operation, targetHome, ...args], {
      env: admittedEnv, signal, stdio: 'inherit', ownedProcessGroup: true, forwardParentSignals: false,
    }));
    if (result.error) throw result.error;
  } catch (error) {
    const reason = controller.signal.reason;
    if (!reason || (error !== reason && error.cause !== reason)) throw error;
    console.error(`[app-seat] ${reason.code}: ${reason.message}`);
    process.exitCode = reason === disconnected ? 130 : 1;
  } finally {
    watcher.stdin.destroy();
    await watcherClosed;
  }
  if (result && !result.error) exitWithCommandResult(result);
}
