import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { killProcessTree, runCaptureResult, spawnProc } from '../proc/proc.mjs';
import { inspectDevTargetSync, runDevTargetCommand } from './executor.mjs';
import { DEV_TARGET_DISPOSABLE_REPLICA_ARTIFACT_ROOTS } from './mutagen_ignore_paths.mjs';
import { resolveMutagenRepositoryKey, isMutagenProjectOwnedBy, resolveMutagenSessionName } from './mutagen_project.mjs';
import {
  buildMutagenMonitorArgs,
  createMutagenMonitorLineFilter,
} from './mutagen_monitor.mjs';
import {
  resolveDevTargetMutagenRuntime,
  resolveRecoverableReplicaArtifactConflictRoots,
} from './mutagen_runtime.mjs';
import {
  ensureDevTargetSyncProject,
  flushDevTargetSync,
  INDEPENDENT_DEV_TARGET_SYNC_OWNER,
  readDevTargetSyncProjectSession,
  releaseIndependentDevTargetSyncProject,
  resumeDevTargetSync,
  runDevTargetControlProcess,
  withDevTargetSyncProjectLifecycleLock,
} from './sync_project.mjs';
import { startDevTargetRuntime } from './managed_runtime.mjs';
import { buildRemoteEnsureDirectoriesCommand } from './remote_commands.mjs';

function defaultSpawnMonitor({ command, args, env, lineFilter }) {
  return spawnProc('mutagen', command, args, env, { lineFilter });
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function defaultWritePreparationState({ stackBaseDir, state, env }) {
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir, env });
  const temporary = `${runtime.syncServiceStateFile}.${process.pid}.tmp`;
  await mkdir(dirname(runtime.syncServiceStateFile), { recursive: true });
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await rename(temporary, runtime.syncServiceStateFile);
}

async function defaultReadPreparationState({ stackBaseDir, env }) {
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir, env });
  const raw = await readFile(runtime.syncServiceStateFile, 'utf8').catch(() => null);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed?.version === 1 ? parsed : null;
  } catch {
    return null;
  }
}

function assertUsableStatus(target, status) {
  if (status.state === 'ready' || status.state === 'synchronizing' || status.state === 'needs-flush') return;
  const detail = status.lastError || status.error;
  throw new Error(
    `[dev-targets] ${target.name} synchronization is ${status.state}`
      + (detail ? `: ${detail}` : ''),
  );
}

async function defaultEnsureReplicaRoots({ targets, env }) {
  await Promise.all(targets.map(async (target) => {
    const result = await runDevTargetControlProcess({
      label: `remote:${target.name}`,
      command: 'ssh',
      args: [
        ...(target.sshConfigFile ? ['-F', target.sshConfigFile] : []),
        '-o',
        'BatchMode=yes',
        target.ssh,
        buildRemoteEnsureDirectoriesCommand(target),
      ],
      env,
    });
    if (result?.code !== 0) {
      throw new Error(`[dev-targets] ${target.name} replica directory bootstrap failed`);
    }
  }));
}

// Generated folders that keep a deleted source root alive on the replica, by root.
// One conflict that is anything else leaves the whole session to a person.
function strandedReplicaArtifacts(session) {
  const roots = new Set(resolveRecoverableReplicaArtifactConflictRoots(session));
  if (!roots.size || session.excludedConflicts > 0
    || !session.conflicts.every(conflict => roots.has(conflict.root))) return new Map();
  return new Map(session.conflicts.map(({ root, betaChanges }) => [root,
    DEV_TARGET_DISPOSABLE_REPLICA_ARTIFACT_ROOTS.includes(basename(root)) ? [root]
      : [...new Set(betaChanges.map(({ path }) => `${root}/${path.slice(root.length + 1).split('/', 1)[0]}`))]]));
}

async function sourcePackageIsAbsent({ sourceDir, root, signal }) {
  const tracked = await runCaptureResult('git', ['--literal-pathspecs', '-C', sourceDir, 'ls-tree', '--full-tree', '--name-only', 'HEAD', '--', root], { signal });
  signal?.throwIfAborted();
  if (!tracked.ok) throw new Error(`[dev-targets] could not verify ${root} is absent from HEAD`);
  if (tracked.out.trim()) return false;
  try { await lstat(join(sourceDir, root)); return false; }
  catch (error) { if (error.code === 'ENOENT') return true; throw error; }
}

// This command runs on the replica after a fresh conflict read. It removes only
// the generated folders that read named. Replicated source beside them came from
// the controller, so Mutagen deletes it on the flush that follows; a file changed
// on the worker would have made the conflict unrecoverable.
const removeStrandedArtifacts = [
  'cd -P -- "$1"',
  'base=$(pwd -P)',
  'shift',
  'for artifact do',
  '  parent="$base/$artifact"',
  '  parent=${parent%/*}',
  '  if [ ! -d "$parent" ]; then continue; fi',
  '  cd -P -- "$parent"',
  '  [ "$(pwd -P)" = "$parent" ]',
  '  name=${artifact##*/}',
  '  if [ -e "$name" ] || [ -L "$name" ]; then',
  '    rm -rf -- "$name"',
  '    printf "removed %s\\n" "$artifact"',
  '  fi',
  'done',
].join('\n');

export async function repairRecoverableDevTargetSyncConflicts(
  { target, status, sourceDir, stackBaseDir, env, signal, onWait },
  { runCommand = runDevTargetCommand, runControl = runDevTargetControlProcess } = {},
) {
  if (target.platform !== 'posix' || (status && !strandedReplicaArtifacts(status.session).size)) {
    return { repaired: false, roots: [] };
  }
  return await withDevTargetSyncProjectLifecycleLock({ stackBaseDir, sourceDir, env, signal }, async () => {
    const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir, sourceDir, env });
    const readSession = () => readDevTargetSyncProjectSession({ target, mutagenRuntime: runtime, signal }, { runProcess: runControl });
    const current = await readSession();
    const stranded = current.conflictRoots?.length ? strandedReplicaArtifacts(current.session) : new Map();
    if (!stranded.size) return { repaired: false, roots: [] };
    const wait = { status: 'wait', code: 'stranded_replica_artifacts', target: target.name, paths: [...stranded.values()].flat() };
    process.stderr.write(`[dev-targets] ${target.name} waiting for mirror repair: ${wait.paths.join(', ')}\n`);
    try {
      if (onWait) await onWait(wait);
      const repaired = [];
      for (const [root, artifacts] of stranded) {
        if (!await sourcePackageIsAbsent({ sourceDir, root, signal })) continue;
        const result = await runCommand({ target, stackBaseDir,
          commandArgs: ['sh', '-ceu', removeStrandedArtifacts, 'hstack-sync-repair', target.repoDir, ...artifacts],
          syncAlreadyVerified: true,
          silent: true, signal, env });
        if (result?.code !== 0) throw new Error(`[dev-targets] ${target.name} refused stale replica artifact repair for ${root}`);
        for (const line of String(result.stdout ?? result.out ?? '').split(/\r?\n/)) {
          if (line.startsWith('removed ')) process.stderr.write(`[dev-targets] ${target.name} ${line}\n`);
        }
        repaired.push(root);
      }
      await flushDevTargetSync({ target, env: runtime.env, signal }, { runProcess: runControl });
      const updated = await readSession();
      assertUsableStatus(target, updated);
      process.stderr.write(`[dev-targets] ${target.name} mirror repair wait ended after synchronization resumed\n`);
      return { repaired: repaired.length > 0, roots: repaired };
    } catch (error) {
      process.stderr.write(`[dev-targets] ${target.name} mirror repair wait ended: ${error.message}\n`);
      throw error;
    }
  });
}

async function inspectAndRepairSync({
  target,
  sourceDir,
  stackBaseDir,
  env,
  inspectSync,
  repairSync,
}) {
  let status = await inspectSync({ target, stackBaseDir, env });
  // With both endpoints unwatched, Mutagen waits for a flush even for the
  // first scan. Seed it here so normal command admission can require a scan.
  // A scoped Stack borrows this mirror immediately. Join an active first
  // scan at the same barrier, without waiting on offline routing targets.
  const scopedScan = status.state === 'synchronizing' && resolveMutagenRepositoryKey(sourceDir)
    && status.session?.alpha?.connected === true && status.session?.beta?.connected === true;
  if (scopedScan || status.state === 'needs-flush' || status.recovery === 'rescan') {
    await flushDevTargetSync({ target, env });
    status = await inspectSync({ target, stackBaseDir, env });
  }
  const repair = await repairSync({ target, status, sourceDir, stackBaseDir, env });
  if (!repair?.repaired) return status;
  return {
    state: 'synchronizing',
    sessionName: status.sessionName,
    repairedRoots: repair.roots,
  };
}

export async function startDevTargetSyncService(
  {
    stackBaseDir,
    sourceDir,
    targets,
    config,
    detached = false,
    env = process.env,
  },
  {
    ensureProject = ensureDevTargetSyncProject,
    inspectSync = inspectDevTargetSync,
    resumeSync = resumeDevTargetSync,
    spawnMonitor = defaultSpawnMonitor,
    repairSync = repairRecoverableDevTargetSyncConflicts,
    startTargetRuntime = startDevTargetRuntime,
    ensureReplicaRoots = defaultEnsureReplicaRoots,
    writePreparationState = defaultWritePreparationState,
  } = {},
) {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new Error('[dev-targets] no targets are configured for synchronization');
  }
  if (basename(stackBaseDir).startsWith('agent-qa')) {
    throw new Error('[dev-targets] QA stacks consume shared synchronization; start sync-service through the routing producer');
  }
  env = { ...env, HAPPIER_STACK_SYNC_SOURCE_DIR: sourceDir };
  const preparationResults = await Promise.allSettled(targets.map(async (target) => {
    await startTargetRuntime({ target, env });
    await ensureReplicaRoots({ targets: [target], env });
  }));
  const preparedTargets = targets.filter((_, index) => preparationResults[index].status === 'fulfilled');
  if (preparedTargets.length === 0) throw preparationResults[0].reason;
  const project = await ensureProject({
    stackBaseDir,
    sourceDir,
    targets: preparedTargets,
    config,
    ownerId: INDEPENDENT_DEV_TARGET_SYNC_OWNER,
    allowIndependentBorrow: false,
    preserveExistingTargets: true,
    env,
  });
  const startedAt = new Date().toISOString();
  await writePreparationState({
    stackBaseDir,
    env,
    state: {
      version: 1,
      state: 'preparing',
      startedAt,
      updatedAt: startedAt,
      targets: Object.fromEntries(targets.map((target) => [target.name, { state: 'pending' }])),
    },
  });
  await Promise.allSettled(preparedTargets.map(async (target) => {
    await resumeSync({ target, env: project.env });
  }));
  const statusResults = await Promise.allSettled(targets.map(async (target, index) => {
    const preparation = preparationResults[index];
    if (preparation.status === 'rejected') throw preparation.reason;
    const status = await inspectAndRepairSync({
      target,
      sourceDir,
      stackBaseDir,
      env: project.env,
      inspectSync,
      repairSync,
    });
    assertUsableStatus(target, status);
    return { target: target.name, status };
  }));
  const targetPreparation = Object.fromEntries(statusResults.map((result, index) => [
    targets[index].name,
    result.status === 'fulfilled'
      ? { state: 'ready' }
      : { state: 'failed', error: errorMessage(result.reason) },
  ]));
  const failedPreparation = statusResults.findIndex((result) => result.status === 'rejected');
  const updatedAt = new Date().toISOString();
  await writePreparationState({
    stackBaseDir,
    env,
    state: {
      version: 1,
      state: failedPreparation === -1 ? 'ready' : 'failed',
      startedAt,
      updatedAt,
      targets: targetPreparation,
    },
  });
  if (statusResults.every((result) => result.status === 'rejected')) throw statusResults[failedPreparation].reason;
  const statuses = statusResults.map((result, index) => result.status === 'fulfilled'
    ? result.value
    : {
        target: targets[index].name,
        status: {
          state: 'unhealthy',
          sessionName: resolveMutagenSessionName(targets[index].name, sourceDir),
          error: errorMessage(result.reason),
        },
      });
  const targetBySession = new Map(
    preparedTargets.map((target) => [resolveMutagenSessionName(target.name, sourceDir), target]),
  );
  const recoveryByTarget = new Map();
  const scheduleConflictRecovery = ({ sessionName, conflictCount }) => {
    if (!Number.isFinite(conflictCount) || conflictCount <= 0) return;
    const target = targetBySession.get(sessionName);
    if (!target) return;
    const prior = recoveryByTarget.get(target.name) ?? Promise.resolve();
    const recovery = prior
      .catch(() => null)
      .then(async () => {
        const status = await inspectSync({ target, stackBaseDir, env });
        const result = await repairSync({ target, status, sourceDir, stackBaseDir, env });
        if (result?.repaired) {
          process.stderr.write(
            `[dev-targets] ${target.name} removed stale ignored artifacts for deleted source ${result.roots.join(', ')}\n`,
          );
        }
      })
      .catch((error) => {
        process.stderr.write(
          `[dev-targets] ${target.name} synchronization conflict requires manual resolution: ${errorMessage(error)}\n`,
        );
      });
    recoveryByTarget.set(target.name, recovery);
  };
  const monitor = detached
    ? null
    : spawnMonitor({
        command: 'mutagen',
        args: buildMutagenMonitorArgs(
          preparedTargets.map((target) => resolveMutagenSessionName(target.name, sourceDir)),
        ),
        lineFilter: createMutagenMonitorLineFilter({ onStateChange: scheduleConflictRecovery }),
        env: project.env,
      });
  return { project, statuses, monitor };
}

export async function waitForDevTargetSyncMonitor(
  monitor,
  {
    signalSource = process,
    stopMonitor = async (child, signal) => await killProcessTree(child, signal),
  } = {},
) {
  let requestedSignal = null;
  let stopPromise = null;
  const requestStop = (signal) => {
    if (requestedSignal) return;
    requestedSignal = signal;
    stopPromise = Promise.resolve(stopMonitor(monitor, 'SIGTERM')).catch(() => null);
  };
  const onInterrupt = () => requestStop('SIGINT');
  const onTerminate = () => requestStop('SIGTERM');
  signalSource.once('SIGINT', onInterrupt);
  signalSource.once('SIGTERM', onTerminate);
  try {
    const completion = await monitor.completion;
    if (stopPromise) await stopPromise;
    if (requestedSignal) {
      return { code: requestedSignal === 'SIGINT' ? 130 : 143, signal: requestedSignal };
    }
    return completion;
  } finally {
    signalSource.removeListener('SIGINT', onInterrupt);
    signalSource.removeListener('SIGTERM', onTerminate);
  }
}

export async function stopDevTargetSyncService(
  { stackBaseDir, env = process.env },
  { releaseProject = releaseIndependentDevTargetSyncProject } = {},
) {
  if (basename(stackBaseDir).startsWith('agent-qa')) {
    throw new Error('[dev-targets] QA stacks cannot stop the shared routing-owned synchronization');
  }
  return {
    released: await releaseProject({ stackBaseDir, env }),
  };
}

export async function inspectDevTargetSyncService(
  { stackBaseDir, sourceDir, targets, env = process.env },
  {
    readProject = async () => {
      const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir, sourceDir, env });
      return await readFile(runtime.projectFile, 'utf8').catch(() => null);
    },
    inspectSync = inspectDevTargetSync,
    readPreparationState = defaultReadPreparationState,
  } = {},
) {
  const project = await readProject();
  if (sourceDir) env = { ...env, HAPPIER_STACK_SYNC_SOURCE_DIR: sourceDir };
  const preparation = await readPreparationState({ stackBaseDir, env });
  const statuses = await Promise.all(targets.map(async (target) => ({
    target: target.name,
    status: await inspectSync({ target, stackBaseDir, env }),
  })));
  const independent = isMutagenProjectOwnedBy(project, INDEPENDENT_DEV_TARGET_SYNC_OWNER);
  return {
    independent,
    state: independent && statuses.length > 0
      && statuses.every(({ status }) => status.state === 'ready' || status.state === 'synchronizing' || status.state === 'needs-flush')
      ? 'ready' : 'failed',
    preparation,
    statuses,
  };
}
