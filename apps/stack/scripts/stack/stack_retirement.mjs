import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';

import { withWorkspaceBundleLock, isWorkspaceBundleLockActive } from '@happier-dev/cli-common/workspaceBundleLock';
import { assertRuntimeProducerCanBeRemoved } from '../build/runtime_retention.mjs';
import { revisionReclaimableBytes } from '../build/source_revision_install.mjs';
import { observeSourceRuntimePaths, readSourceRuntimeProcessCommands } from '../build/source_runtime_processes.mjs';
import { resolvePendingSourceStartPath } from '../runtime/shared/pending_source_start.mjs';
import {
  resolveStackArtifactsDir, resolveStackDefaultUiBuildDir, resolveStackRuntimePaths, resolveStackSourceRuntimeDir,
} from '../runtime/shared/runtime_paths.mjs';
import { readSourceSelectionPaths, readSourceSelectionRollbackPaths } from '../runtime/shared/source_selection_rollback.mjs';
import { isHistoricalTreeReferenced } from '../utils/dev_targets/historical_temp_roots.mjs';
import { parseEnvToObject } from '../utils/env/dotenv.mjs';
import { listStackExpoTmpDirs } from '../utils/expo/expo.mjs';
import { removeOwnedDirectorySync } from '../utils/fs/fs.mjs';
import { expandHome } from '../utils/paths/canonical_home.mjs';
import { getStacksStorageRoot } from '../utils/paths/paths.mjs';
import { isJsonOwnerFileLockActive, withJsonOwnerFileLock } from '../utils/proc/jsonOwnerFileLock.mjs';
import { listPidsWithEnvNeedles } from '../utils/proc/ownership.mjs';
import { observePidLiveness } from '../utils/proc/pids.mjs';
import { getCliHomeDirFromEnvOrDefault } from '../utils/stack/dirs.mjs';
import { assertCanonicalManagedStackName } from '../utils/stack/names.mjs';
import {
  getStackRuntimePendingRemoteTargets, hasTrustedStackRuntimeLifecycle, readStackRuntimeStateFile,
  resolveStackRuntimeStateLockPath, resolveStackRuntimeStatePath,
} from '../utils/stack/runtime_state.mjs';
import { resolveArchivedStackDir } from '../utils/stack/stacks.mjs';

const lockOptions = { wait: false, staleAfterMs: Infinity };

function missingAsNull(error) {
  if (error.code === 'ENOENT') return null;
  throw error;
}

function isWithin(parent, path) {
  return path === parent || path.startsWith(parent + sep);
}

function refuseLive(reason) {
  throw new Error(`[stack] retire: Stack is live or its exit is unconfirmed (${reason}). Stop it and retry.`);
}

async function assertStackEnded({ stackName, envPath, launchDir, env, statePath, pendingPath }) {
  const stateEntry = await lstat(statePath).catch(missingAsNull);
  const state = stateEntry?.isFile() ? await readStackRuntimeStateFile(statePath) : null;
  if (stateEntry && (!state || Array.isArray(state) || (state.stackName && state.stackName !== stackName))) {
    refuseLive('runtime state is unreadable or belongs to a different Stack');
  }
  const pendingEntry = await lstat(pendingPath).catch(missingAsNull);
  if (pendingEntry) {
    if (!pendingEntry.isFile()) refuseLive('pending source state is unreadable');
    const pending = JSON.parse(await readFile(pendingPath, 'utf8'));
    if ([pending?.pid, pending?.restart?.runnerPid].some(pid =>
      Number(pid) > 1 && observePidLiveness(pid).status !== 'dead')) refuseLive('source preparation is active');
  }

  // Archived state preserves the process binding from before the directory moved.
  const context = { stackName, envPath: join(launchDir, 'env'),
    cliHomeDir: getCliHomeDirFromEnvOrDefault({ stackBaseDir: launchDir, env }) };
  if (getStackRuntimePendingRemoteTargets(state).length || await hasTrustedStackRuntimeLifecycle(state, context)) {
    refuseLive('runtime state still has local or remote processes');
  }
  const bound = await listPidsWithEnvNeedles([`HAPPIER_STACK_STACK=${stackName}`, `HAPPIER_STACK_ENV_FILE=${envPath}`]);
  if (bound.some(pid => pid !== process.pid)) refuseLive('a process still has this Stack environment');
}

async function assertOtherStacksDoNotSelect({ stacksRoot, stackBaseDir, paths }) {
  for (const entry of await readdir(stacksRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const other = join(stacksRoot, entry.name);
    if (other === stackBaseDir) continue;
    for (const reference of [...readSourceSelectionPaths(other), ...readSourceSelectionRollbackPaths(other)]) {
      const actual = await realpath(reference).catch(missingAsNull);
      if (actual && paths.some(path => isWithin(path, actual))) {
        throw new Error(`[stack] retire: Stack "${entry.name}" still selects generated output here. Select another runtime for it and retry.`);
      }
    }
  }
}

export async function retireStack({ stackName, date, dryRun = false }) {
  assertCanonicalManagedStackName(stackName, 'retirement target');
  if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/u.test(date)) {
    throw new Error('[stack] retire: --date must be in YYYY-MM-DD format');
  }
  if (!['linux', 'darwin'].includes(process.platform)) refuseLive('process path observation is unavailable on this host');
  const storageDir = resolve(getStacksStorageRoot());
  const stacksRoot = await realpath(storageDir);
  const launchDir = join(storageDir, stackName);
  const originalDir = join(stacksRoot, stackName);
  const stackBaseDir = date ? resolveArchivedStackDir(stacksRoot, date, stackName) : originalDir;
  const envPath = join(stackBaseDir, 'env');
  if (await realpath(stackBaseDir).catch(missingAsNull) !== stackBaseDir
    || !(await lstat(envPath).catch(missingAsNull))?.isFile()) {
    throw new Error(`[stack] retire: no managed Stack at ${stackBaseDir}`);
  }
  const env = parseEnvToObject(await readFile(envPath, 'utf8'));
  const storageInfo = await lstat(stackBaseDir);
  const sourceRoot = resolveStackSourceRuntimeDir(stackBaseDir);
  const pendingPath = resolvePendingSourceStartPath(stackBaseDir);
  const statePath = resolveStackRuntimeStatePath(stackBaseDir);
  const pendingLock = `${pendingPath}.lock`;
  const stateLock = resolveStackRuntimeStateLockPath(statePath);
  const runtime = resolveStackRuntimePaths({ stackBaseDir });

  function validateEntry(path, info) {
    if (info.dev !== storageInfo.dev || (typeof process.getuid === 'function' && info.uid !== process.getuid())) {
      throw new Error(`[stack] retire: generated path is outside Stack filesystem ownership: ${path}`);
    }
  }

  for (const root of [sourceRoot, runtime.runtimeDir]) {
    const info = await lstat(root).catch(missingAsNull);
    if (!info) continue;
    if (!info.isDirectory()) throw new Error(`[stack] retire: expected a managed directory at ${root}`);
    validateEntry(root, info);
  }

  const applyOrPreview = async () => {
    await assertStackEnded({ stackName, envPath, launchDir, env, statePath, pendingPath });
    const children = await readdir(sourceRoot).catch(error => missingAsNull(error) ?? []);
    const candidates = [
      ...await listStackExpoTmpDirs(stackBaseDir),
      ...children.filter(name => !name.startsWith(basename(pendingLock))).map(name => join(sourceRoot, name)),
      runtime.currentPath, runtime.currentDir, runtime.buildsDir,
      resolveStackArtifactsDir({ stackBaseDir }), resolveStackDefaultUiBuildDir(stackBaseDir),
    ];
    const paths = [];
    for (const path of candidates.sort()) {
      if (await lstat(path).catch(missingAsNull)) paths.push(path);
    }

    // Overrides point to retained data even if someone configured them inside a generated root.
    for (const key of ['HAPPIER_STACK_CLI_HOME_DIR', 'HAPPIER_SERVER_LIGHT_DATA_DIR', 'HAPPY_SERVER_LIGHT_DATA_DIR',
      'HAPPIER_SERVER_LIGHT_DB_DIR', 'HAPPY_SERVER_LIGHT_DB_DIR', 'HAPPIER_SERVER_LIGHT_FILES_DIR',
      'HAPPIER_STACK_HANDY_MASTER_SECRET_FILE', 'HAPPIER_STACK_LOG_TEE_DIR', 'HAPPIER_STACK_REPO_DIR']) {
      const override = env[key]?.trim();
      if (!override) continue;
      const configured = resolve(expandHome(override));
      const physical = await realpath(configured).catch(missingAsNull);
      const originalParent = date && [launchDir, originalDir].find(parent => isWithin(parent, configured));
      // Archiving moves the directory without rewriting its env file.
      const moved = originalParent && join(stackBaseDir, relative(originalParent, configured));
      if ([configured, physical, moved].some(retained => retained && paths.some(path => isWithin(path, retained)))) {
        throw new Error(`[stack] retire: generated output overlaps retained configuration (${key})`);
      }
    }
    if (!date) await assertRuntimeProducerCanBeRemoved({
      producerStackBaseDir: stackBaseDir, stacksStorageRoot: stacksRoot, operation: 'retire',
    });
    if (paths.length) await assertOtherStacksDoNotSelect({ stacksRoot, stackBaseDir, paths });

    const bytes = paths.length ? await revisionReclaimableBytes(paths[0], paths.slice(1), { validateEntry }) : 0;
    // Do the existing process-path census after the disk walk. Detached readers
    // can hold a Stack path even after the recorded runner has exited.
    const commands = await readSourceRuntimeProcessCommands();
    const references = await observeSourceRuntimePaths();
    if (commands === null || !references) refuseLive('process path observation is unavailable on this host');
    // The publication lock is the open descriptor held by this retirement.
    const observedPaths = dryRun ? references.paths : references.paths.filter(path => path !== runtime.lockPath);
    if (commands.includes(stackBaseDir + sep) || isHistoricalTreeReferenced(stackBaseDir, { paths: observedPaths })) {
      refuseLive('a process still uses a Stack path');
    }
    if (!dryRun) for (const path of paths) removeOwnedDirectorySync(path);
    return { ok: true, dryRun, stackName, stackBaseDir, paths, bytes };
  };

  if (dryRun) {
    if ([pendingLock, stateLock].some(path => isJsonOwnerFileLockActive(path, lockOptions))
      || isWorkspaceBundleLockActive(runtime.lockPath, lockOptions)) refuseLive('runtime publication is active');
    return await applyOrPreview();
  }
  return await withJsonOwnerFileLock(() =>
    withJsonOwnerFileLock(() =>
      withWorkspaceBundleLock(applyOrPreview, { ...lockOptions, lockPath: runtime.lockPath }),
    { ...lockOptions, lockPath: stateLock }),
  { ...lockOptions, lockPath: pendingLock });
}
