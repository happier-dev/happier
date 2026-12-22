import { randomUUID } from 'node:crypto';
import { recordExactOutput } from './exactTreeOutput.mjs';
import { open } from 'node:fs/promises';
import { join, win32 } from 'node:path';

import { loadDevTargetExecutionConfig } from '../../../apps/stack/scripts/utils/dev_targets/config.mjs';
import { runDevTargetCommand } from '../../../apps/stack/scripts/utils/dev_targets/executor.mjs';
import { allocateRegisteredScratch, removeRegisteredScratch } from '../../../apps/stack/scripts/utils/dev_targets/registered_scratch.mjs';
import { redactFailureDiagnostic, run } from '../../../apps/stack/scripts/utils/proc/proc.mjs';

const remotePath = (...parts) => win32.join(...parts).replaceAll('\\', '/');
const checkoutTree = [
  "const { execFileSync } = require('node:child_process')",
  "const { closeSync, openSync, unlinkSync } = require('node:fs')",
  "if (process.platform !== 'win32') process.exit(1)",
  "const git = (args, stdio = 'inherit') => execFileSync('git', args, { stdio })",
  "git(['init', '--quiet', '--template='])",
  "const pack = openSync('source.pack', 'r')",
  "try { git(['index-pack', '--stdin'], [pack, 'ignore', 'inherit']) } finally { closeSync(pack) }",
  "git(['read-tree', process.argv[1]])",
  "git(['-c', 'core.longpaths=true', '-c', 'core.autocrlf=false', '-c', 'core.symlinks=false', 'checkout-index', '--all'])",
  "unlinkSync('source.pack')",
  "console.log(JSON.stringify({ platform: process.platform, arch: process.arch, node: process.version }))",
].join('; ');
// Linux workers prepare this through remote_validation_workspace; a CLI source run needs this
// Machine's process-custody helper and Session holder (placed-Session targets stay Linux-only).
const prepareHostNativeCustody = [
  "const { pathToFileURL } = await import('node:url')",
  "const { resolve } = await import('node:path')",
  "const { prepareCliSourceNativeCustody } = await import(pathToFileURL(resolve('apps/stack/scripts/utils/dev_targets/native_custody_preparation.mjs')).href)",
  "await prepareCliSourceNativeCustody(process.cwd(), process.env, { sessionTargets: false })",
].join('; ');

export async function runExactWindowsTree({ repo, green: tree, command, windowsTarget }, { signal, env = process.env } = {}) {
  const base = { target: windowsTarget, tree };
  const failure = (phase, error) => ({
    ...base, phase, code: signal?.aborted ? 130 : (error.exitCode ?? 1),
    cause: error.code ?? error.name, detail: redactFailureDiagnostic(error.message, env),
  });
  let target;
  try {
    const { config } = await loadDevTargetExecutionConfig({ stackName: env.HAPPIER_STACK_STACK || 'main', env });
    target = config.targets.find(candidate => candidate.name === windowsTarget);
  } catch (error) { return failure('target', error); }
  if (target?.platform !== 'windows' || !win32.isAbsolute(target.repoDir)) {
    return { ...base, phase: 'target', code: 1, cause: 'exact-tree-windows-target-unavailable',
      detail: `Configure ${windowsTarget} as a Windows dev target with an absolute repoDir` };
  }
  console.log(`[exact-tree] Windows target=${windowsTarget} tree=${tree}`);

  const root = remotePath(target.repoDir, `hstack-${randomUUID()}`);
  const checkout = { ...target, repoDir: root };
  const environment = {
    HAPPIER_HOME_DIR: remotePath(root, '.happier-qa'),
    HAPPIER_STACK_PM_CACHE_BASE_DIR: remotePath(target.cliHomeDir, 'cache'),
    HAPPIER_DEV_TARGET_EXECUTION: '1',
  };
  const invoke = (worker, commandArgs, options = {}) => runDevTargetCommand({
    // The pinned Git tree does not use a Mutagen session or its SSH projection.
    target: worker, sourceDir: repo, commandArgs,
    sourceAdmission: 'skip', dependencyAdmission: 'skip', workspacePreparation: 'skip', provenance: 'skip',
    env, signal, environment, ...options,
    ...(env.HAPPIER_EXACT_TREE_SERVICE === '1' ? {
      silent: true, persistOutput: false,
      onLine: ({ stream, line }) => recordExactOutput({ stream, data: Buffer.from(line + '\n') }),
    } : {}),
  });

  let scratch;
  let owned = false;
  let disconnected = false;
  let phase = 'prepare-transfer';
  const step = async (stage, worker, args, options) => {
    phase = stage;
    console.log(`[exact-tree] Windows phase=${phase}`);
    const { code, signal: childSignal, diagnosticReason } = await invoke(worker, args, options);
    if (code === 255 || childSignal) disconnected = true;
    return { code: code ?? (signal?.aborted ? 130 : 1), signal: childSignal, ...(diagnosticReason ? { cause: diagnosticReason } : {}) };
  };
  try {
    const { transferRuntimeFile } = await import('../../../apps/stack/scripts/utils/dev_targets/runtime_artifact_transfer.mjs');
    phase = 'pack';
    console.log(`[exact-tree] Windows phase=${phase}`);
    scratch = allocateRegisteredScratch('commit-scratch');
    const localPath = join(scratch, 'source.pack');
    const pack = await open(localPath, 'wx', 0o600);
    try {
      // A Git tree pack carries the index inputs without repository history,
      // refs, uncommitted edits or links that would require Windows developer mode.
      const gitEnv = { ...env };
      for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete gitEnv[key];
      await run('git', ['pack-objects', '--stdout', '--revs'], {
        cwd: repo, env: gitEnv, signal, input: tree + '\n', stdio: ['pipe', pack.fd, 'inherit'],
      });
    } finally { await pack.close(); }
    let result = await step('allocate', target, ['node', '-e', "require('node:fs').mkdirSync(process.argv[1])", root]);
    if (result.code !== 0) return { ...base, phase, ...result };
    owned = true;

    phase = 'transfer';
    console.log(`[exact-tree] Windows phase=${phase}`);
    await transferRuntimeFile({ target, direction: 'upload', localPath, remotePath: remotePath(root, 'source.pack'), signal });

    result = await step('checkout', checkout, ['node', '-e', checkoutTree, tree]);
    if (result.code !== 0) return { ...base, phase, ...result };
    result = await step('dependency-bootstrap', checkout, ['node', './apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs',
      '--execution-placement=remote', '--validation-kind=source-test', '--component-relative-dir=apps/cli']);
    if (result.code !== 0) return { ...base, phase, ...result };
    result = await step('feature-policies', checkout, ['node', './packages/protocol/scripts/generate-embedded-feature-policies.mjs']);
    if (result.code !== 0) return { ...base, phase, ...result };
    result = await step('native-custody', checkout, ['node', '--input-type=module', '-e', prepareHostNativeCustody]);
    if (result.code !== 0) return { ...base, phase, ...result };
    result = await step('payload', checkout, command, { cwd: 'apps/cli' });
    return { ...base, phase, ...result };
  } catch (error) {
    return failure(phase, error);
  } finally {
    try { if (scratch) removeRegisteredScratch(scratch); }
    catch (error) { console.error(`[exact-tree] local scratch cleanup failed (${error.code ?? error.name})`); }
    if (owned && (disconnected || signal?.aborted)) {
      console.error(`[exact-tree] retained Windows scratch at ${root} because remote completion could not be confirmed`);
    } else if (owned) {
      try {
        const result = await invoke(target, ['node', '-e',
          "require('node:fs').rmSync(process.argv[1], { recursive: true, force: true })", root]);
        if (result.code !== 0) console.error(`[exact-tree] Windows scratch cleanup failed at ${root} (exit ${result.code})`);
      } catch (error) {
        console.error(`[exact-tree] Windows scratch cleanup failed at ${root} (${error.code ?? error.name})`);
      }
    }
  }
}
