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
  const appSeatUnit = `app-seat-${label}-${mode === 'app' ? 'metro' : 'server'}.service`;
  const controller = new AbortController();
  const disconnect = () => controller.abort(new Error('App seat controller disconnected during admission'));
  process.stdin.once('end', disconnect);
  process.stdin.resume();
  const result = await runHostAdmittedTask({
    ...diskRequest, appSeatUnit, env, signal: controller.signal,
  }, (admittedEnv, signal) => {
    process.stdin.pause();
    process.stdin.off('end', disconnect);
    process.stdout.write('HSTACK_SEAT_ADMITTED\n');
    return runCommand('bash', ['-c', program, 'app-seat', 'start', targetHome, ...args], {
      env: admittedEnv, signal, stdio: 'inherit', ownedProcessGroup: true, forwardParentSignals: false,
    });
  });
  exitWithCommandResult(result);
}
