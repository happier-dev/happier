import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withWorkspaceBundleLock } from '../../../../../packages/cli-common/workspaceBundleLock.mjs';

/** The environment of a build inside a run: it takes only its locks, and none are inherited. */
export function buildRunEnv(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith('HAPPIER_WORKSPACE_')
    && key !== 'NODE_TEST_CONTEXT'));
  // Children read workspace packages from source, however this test was started.
  const source = `--conditions=happier-source --import=${new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href}`;
  if (!env.NODE_OPTIONS?.includes('registerSourceRuntime.mjs')) env.NODE_OPTIONS = [env.NODE_OPTIONS, source].filter(Boolean).join(' ');
  return { ...env, HSTACK_RUNNING: 'here', ...extra };
}

/** The environment of a computer without free memory: a build that asks hstack-exec for a turn waits for ever. */
export function fullComputerEnv(extra = {}) {
  // Last, because a test on a worker is itself inside a run, and builds inside a run never wait.
  return { ...buildRunEnv(extra), HSTACK_RUNNING: '', CI: '', HAPPIER_DEV_TARGET_EXECUTION: '',
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'happier.directTests', GIT_CONFIG_VALUE_0: 'true',
    GIT_CONFIG_KEY_1: 'happier.directTestFreeMemory', GIT_CONFIG_VALUE_1: '1000000' };
}

/** Another build that holds an output folder until release() is called. */
export async function holdBuildLock(t, lockPath) {
  let release;
  const released = new Promise(resolve => { release = resolve; });
  let holder;
  await new Promise((entered, failed) => {
    holder = withWorkspaceBundleLock(async () => { entered(); await released; }, { lockPath, env: {} });
    holder.catch(failed);
  });
  const finish = async () => { release(); await holder; };
  t.after(finish);
  return finish;
}

/** A real child in its own process group, with its output so far and a wait for one text on stderr or stdout. */
export function startBuildProcess(t, command, args, options) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, ...options });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({ status, signal }));
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGTERM');
    await exited;
  });
  const saw = text => new Promise((resolve, reject) => {
    const check = () => { if ((stdout + stderr).includes(text)) resolve(); };
    child.stdout.on('data', check);
    child.stderr.on('data', check);
    child.once('close', () => { check(); reject(new Error(`The build ended before "${text}": ${stdout}${stderr}`)); });
    check();
  });
  return { child, exited, saw, stdout: () => stdout, stderr: () => stderr };
}

/** A simulated physical worker cannot inherit the runner's custody or CPU budget.
 * Layer intentional fixture worker settings onto the returned environment.
 */
export function buildWorkerFixtureEnv(env = process.env) {
  const fixtureEnv = Object.fromEntries(Object.entries(env).filter(([key]) =>
    // The test runner's worker scope is not the simulated host's. Preserve explicit fixture workers.
    !(env === process.env && key === 'HAPPIER_DEV_TARGET_EXECUTION')
    && !key.startsWith('HAPPIER_WORKSPACE_DIST_BUILD_LOCK_')
    && !key.startsWith('HSTACK_EXEC_CONTROLLER_')
    && key !== 'control_input_pid'
    && !['VITEST_MAX_WORKERS', 'VITEST_MAX_THREADS', 'VITEST_MIN_THREADS',
      'VITEST_MAX_FORKS', 'VITEST_MIN_FORKS', 'HAPPIER_VITEST_GOVERNOR_MAX_WORKERS',
      'HAPPIER_VITEST_MAX_WORKERS', 'VITEST_UI_MAX_FORKS', 'GOMAXPROCS'].includes(key)));
  // CLI --import affects only the test runner. Fixture Node children also
  // consume authored workspace exports, before any dist has been published.
  const sourceRuntime = `--import=${new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href}`;
  if (!String(fixtureEnv.NODE_OPTIONS ?? '').includes(sourceRuntime)) {
    fixtureEnv.NODE_OPTIONS = [fixtureEnv.NODE_OPTIONS, sourceRuntime].filter(Boolean).join(' ');
  }
  return fixtureEnv;
}

/** A checkout as a worker has it. Builds in it start at once: HAPPIER_DEV_TARGET_EXECUTION says the run already has its place. */
export async function installWorkspaceBuildProcessFixture(_t, root, { env = process.env } = {}) {
  const checkout = join(root, 'native-owner');
  const binDir = join(checkout, 'node_modules/.bin');
  await mkdir(binDir, { recursive: true });
  await writeFile(join(checkout, 'package.json'), JSON.stringify({ private: true }));
  return { binDir, env: { ...buildWorkerFixtureEnv(env), PATH: `${binDir}:${env.PATH ?? ''}`,
    HAPPIER_DEV_TARGET_EXECUTION: '1' } };
}
