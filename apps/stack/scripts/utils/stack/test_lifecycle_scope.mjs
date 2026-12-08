import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { expandHome, getCanonicalHomeDirFromEnv } from '../paths/canonical_home.mjs';

export const STACK_TEST_ISOLATED_ROOT_MARKER = 'HAPPIER_STACK_TEST_ISOLATED_ROOT';

// Capture the runner's authority before test fixtures and Stack env files patch process.env.
const runnerRoot = process.env[STACK_TEST_ISOLATED_ROOT_MARKER];
const runningUnderNodeTest = Boolean(process.env.NODE_TEST_CONTEXT);

const lifecyclePathKeys = [
  'HOME',
  'USERPROFILE',
  'HAPPIER_HOME_DIR',
  'HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR',
  'HAPPIER_DAEMON_SERVICE_USER_HOME_DIR',
  'HAPPIER_STACK_HOME_DIR',
  'HAPPIER_STACK_STORAGE_DIR',
  'HAPPIER_STACK_RUNTIME_DIR',
  'HAPPIER_STACK_RUNTIME_STATE_PATH',
  'HAPPIER_STACK_CLI_HOME_DIR',
  'HAPPIER_STACK_ENV_FILE',
  'HAPPIER_STACK_LOG_TEE_DIR',
  'HAPPIER_STACK_RUNNER_LOG_PATH',
];

function canonicalPath(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    // Check existing ancestors even when the lifecycle operation is about to
    // create the target. An unresolved link cannot establish fixture ownership.
    if (error.code !== 'ENOENT' || lstatSync(path, { throwIfNoEntry: false })) throw error;
    return join(canonicalPath(dirname(path)), basename(path));
  }
}

function containsPath(root, path) {
  if (!isAbsolute(root) || !isAbsolute(path)) return false;
  try {
    const rel = relative(canonicalPath(resolve(root)), canonicalPath(resolve(path)));
    return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  } catch {
    return false;
  }
}

function refuseScope(label) {
  throw Object.assign(new Error(
    `[stack test] Lifecycle refused: ${label}. Use the routed Stack test runner and an isolated fixture env.`,
  ), { code: 'HAPPIER_STACK_TEST_SCOPE' });
}

export function assertStackTestLifecycleScope(env = process.env, { baseDir, cliHomeDir, runtimeStatePath, mutatesOsService = false } = {}) {
  const fixtureRoot = env[STACK_TEST_ISOLATED_ROOT_MARKER];
  if (!runningUnderNodeTest && !runnerRoot && !fixtureRoot) return;
  // The host service manager identifies jobs by label, even with a fixture HOME.
  if (mutatesOsService) refuseScope('the OS service manager has no isolated root');
  const root = fixtureRoot || runnerRoot;
  if (!root || !isAbsolute(root) || (runnerRoot && !containsPath(runnerRoot, root))) {
    refuseScope('invalid or missing isolated root');
  }

  const paths = {
    stackBaseDir: baseDir,
    cliHomeDir,
    runtimeStatePath,
    canonicalHome: getCanonicalHomeDirFromEnv(env),
    ...Object.fromEntries(lifecyclePathKeys.map(key => [key, env[key]])),
  };
  for (const [label, raw] of Object.entries(paths)) {
    const path = expandHome(String(raw ?? '').trim(), env);
    if (path && !containsPath(root, path)) refuseScope(`${label} is outside the isolated root`);
  }
}
