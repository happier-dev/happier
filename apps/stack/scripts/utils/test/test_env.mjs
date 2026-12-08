import { join } from 'node:path';
import { STACK_TEST_ISOLATED_ROOT_MARKER } from '../stack/test_lifecycle_scope.mjs';
import { applyTestHomeEnvironment } from '../../../../../scripts/testing/testHomeEnvironment.mjs';

export function readBooleanEnvFlag(env, name, fallback = false) {
  const raw = env && typeof env === 'object' ? env[name] : undefined;
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!value) return fallback;
  if (['1', 'true', 'yes', 'y', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'n', 'off'].includes(value)) return false;
  return fallback;
}

export function sanitizeDefinedEnv(env = {}) {
  const cleanEnv = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    if (value == null) continue;
    cleanEnv[key] = String(value);
  }
  return cleanEnv;
}

const STACK_TEST_RUNNER_ENV_DENY_LIST = new Set([
  'HAPPIER_ACTIVE_SERVER_ID',
  'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID',
  'HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR',
  'HAPPIER_DAEMON_SERVICE_LABEL',
  'HAPPIER_DAEMON_SERVICE_USER_HOME_DIR',
  'HAPPIER_DAEMON_STARTUP_SOURCE',
  'HAPPIER_EXEC_CONFIG_PATH',
  'HAPPIER_HOME_DIR',
  'HAPPIER_HSTACK_DISPATCH_CONTROL',
  'HAPPIER_HSTACK_EXECUTION',
  'HAPPIER_PREFERRED_EXECUTION',
  'HAPPIER_LOCAL_SERVER_URL',
  'HAPPIER_PUBLIC_SERVER_URL',
  'HAPPIER_SERVER_ID',
  'HAPPIER_SERVER_URL',
  'HAPPIER_WEBAPP_URL',
  'NPM_CONFIG_CACHE',
  'YARN_CACHE_FOLDER',
  'npm_config_cache',
  // The suite's Yarn launcher is not a fixture's package-manager boundary.
  // Inherited executable hints otherwise bypass its PATH-selected stubs.
  'npm_execpath',
  'npm_node_execpath',
]);
const STACK_TEST_REPO_DIR_MARKER = 'HAPPIER_STACK_TEST_REPO_DIR';

export function sanitizeStackTestRunnerEnv(env = {}, { isolatedStackRoot = '', repoDir = '' } = {}) {
  const cleanEnv = sanitizeDefinedEnv(env);
  // Stack/server scope is fixture-owned; placement and authenticated admission
  // still belong to the actual executor. Scrubbing them makes compiler children
  // queue a second reservation behind their own parent. Native admission remains
  // responsible for validating every inherited identity before reentry.
  const inheritedIsolatedStackRoot = String(cleanEnv[STACK_TEST_ISOLATED_ROOT_MARKER] ?? '').trim();
  const inheritedRepoDir = String(cleanEnv[STACK_TEST_REPO_DIR_MARKER] ?? '').trim();

  for (const key of Object.keys(cleanEnv)) {
    if (STACK_TEST_RUNNER_ENV_DENY_LIST.has(key) || key.startsWith('HAPPIER_STACK_')) {
      delete cleanEnv[key];
    }
  }

  // Test subprocesses must stay on the checkout that owns the test lane. Without this,
  // hstack can follow the user's persisted CLI-root pointer and execute another checkout.
  cleanEnv.HAPPIER_STACK_CLI_ROOT_DISABLE = '1';
  cleanEnv.HAPPIER_IROH_RELAY_POLICY = 'disabled';

  const root = String(isolatedStackRoot ?? '').trim() || inheritedIsolatedStackRoot;
  if (root) {
    applyTestHomeEnvironment(cleanEnv, root);
    cleanEnv[STACK_TEST_ISOLATED_ROOT_MARKER] = root;
    cleanEnv.HAPPIER_STACK_CANONICAL_HOME_DIR = join(root, 'canonical-home');
    cleanEnv.HAPPIER_STACK_HOME_DIR = join(root, 'home');
    cleanEnv.HAPPIER_STACK_STORAGE_DIR = join(root, 'stacks');
    cleanEnv.HAPPIER_STACK_WORKSPACE_DIR = join(root, 'workspace');
    cleanEnv.HAPPIER_STACK_RUNTIME_DIR = join(root, 'runtime');
    cleanEnv.YARN_CACHE_FOLDER = join(root, 'cache', 'yarn');
    cleanEnv.npm_config_cache = join(root, 'cache', 'npm');
  }

  const repo = String(repoDir ?? '').trim() || inheritedRepoDir;
  if (repo) {
    cleanEnv[STACK_TEST_REPO_DIR_MARKER] = repo;
    cleanEnv.HAPPIER_STACK_REPO_DIR = repo;
  }

  return cleanEnv;
}
