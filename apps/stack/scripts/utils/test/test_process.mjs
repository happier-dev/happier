import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { sanitizeDefinedEnv } from './test_env.mjs';
import { runManagedChildCommand } from '../../../../../scripts/testing/process/managedChildLifecycle.mjs';
import { resolveWorkspaceBuildInvocation } from '../proc/workspace_build_admission.mjs';

export function buildNodeTestArgs(testFiles, { serial = false } = {}) {
  const args = ['--test'];
  if (serial) args.push('--test-concurrency=1');
  args.push(...testFiles);
  return args;
}

export function runCommandSync(command, args, {
  cwd,
  env = process.env,
  stdio = 'inherit',
  encoding,
  timeout,
  sanitizeEnv = true,
} = {}) {
  return spawnSync(command, args, {
    cwd,
    env: sanitizeEnv ? sanitizeDefinedEnv(env) : env,
    stdio,
    encoding,
    timeout,
  });
}

export async function runNodeTestFiles(testFiles, {
  cwd,
  env = process.env,
  serial = false,
  stdio = 'inherit',
  placement,
} = {}) {
  const payload = { command: process.execPath, args: buildNodeTestArgs(testFiles, { serial }) };
  const invocation = placement ? resolveWorkspaceBuildInvocation({ ...payload, env }) : { ...payload, env };
  return await runManagedChildCommand({
    command: invocation.command, args: invocation.args,
    // Remain in the test lane's group so remote custody can also cover abrupt
    // controller death. The managed child owner handles ordinary cancellation.
    spawnOptions: { cwd, env: sanitizeDefinedEnv(invocation.env), stdio, detached: false },
  });
}

/** Reads the workspace packages from their sources, in the test and in every Node program it starts. */
export function withPackageSources(env) {
  const loader = new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url);
  return { ...env,
    NODE_OPTIONS: [env.NODE_OPTIONS, '--conditions=happier-source', `--import=${loader.href}`].filter(Boolean).join(' '),
    TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../../cli/tsconfig.json', import.meta.url)) };
}

export async function runStackTestFiles(testFiles, { env, ...options } = {}) {
  const root = env?.HAPPIER_STACK_TEST_ISOLATED_ROOT;
  return await runNodeTestFiles(testFiles, {
    ...options,
    // Existing mkdtemp(tmpdir()) fixtures must be below the runner's root.
    env: root ? { ...env, TMPDIR: root, TMP: root, TEMP: root } : env,
    serial: true,
    // Let the launcher place the suite once, including builds owned by individual tests.
    placement: true,
  });
}
