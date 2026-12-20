import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The controller streams this entry with -e. The worker's executor mirror
// owns the admission client and the host package-manager store.
const [executorDir, diskFloor, program, targetHome, ...args] = process.argv.slice(1);
const procModule = name => import(pathToFileURL(join(executorDir, 'apps/stack/scripts/utils/proc', name)));
const [
  { runHostAdmittedTask },
  { applyPackageManagerCachePaths },
  { exitWithCommandResult, runCommand },
] = await Promise.all([
  procModule('admission_client.mjs'),
  procModule('package_manager_cache.mjs'),
  procModule('proc.mjs'),
]);

const env = { ...process.env };
applyPackageManagerCachePaths(env);
env.HAPPIER_QA_SEAT_STACK_REPO = executorDir;
if (diskFloor !== '-') env.HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES = diskFloor;

// Largest measured installed nl3 checkout (dhf-home-1219, Dec 19).
const requiredAdditionalBytes = 7_757_864_960;
const [, mode, label] = args;
const appSeatUnit = `app-seat-${label}-${mode === 'app' ? 'metro' : 'server'}.service`;
const result = await runHostAdmittedTask({
  className: 'runtime-build',
  appSeatUnit,
  repoDir: join(targetHome, 'app-seats'),
  cacheBaseDir: env.pnpm_config_store_dir,
  requiredAdditionalBytes,
  env,
}, (admittedEnv, signal) => runCommand('bash', ['-c', program, 'app-seat', 'start', targetHome, ...args], {
  env: admittedEnv, signal, stdio: 'inherit', ownedProcessGroup: true, forwardParentSignals: false,
}));
exitWithCommandResult(result);
