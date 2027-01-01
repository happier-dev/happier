import { existsSync, readFileSync } from 'node:fs';
import { COMMITTED_MIGRATIONS_DESCRIPTOR } from '../../build/committed_migrations.mjs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveServerMigrationsEnabled } from '@happier-dev/cli-common/firstPartyRuntime/selfHostServerEnv';

import { ensureDepsInstalled, hasUsableWorkspaceLastGreen, pmExecScript, pmSpawnScript, readWorkspaceComponentDependencyGraph } from '../proc/pm.mjs';
import { readSourcePublicViewerInputs, resolveWorkspaceBuildInputWatchPaths } from '../fs/workspaceBuildInputs.mjs';
import { killProcessTree, markSpawnedProcessPlannedExit, runCapture, spawnProc } from '../proc/proc.mjs';
import { sourceBuildNodeArgs } from '../proc/sourceBuildNodeArgs.mjs';
import { applyHappyServerMigrations, ensureHappyServerManagedInfra } from '../server/infra/happy_server_infra.mjs';
import { applyServerLightEnvDefaults } from '../server/apply_server_light_env_defaults.mjs';
import { applyRuntimeServerDatabaseEnv, applyServerHostDatabaseProviderEnv, applySharedDatabaseSourceEnv } from '../server/apply_runtime_server_database_env.mjs';
import { resolveEffectiveDbProvider } from '../server/effective_db_provider.mjs';
import { resolveServerDevScript } from '../server/flavor_scripts.mjs';
import { coerceHappyMonorepoRootFromPath } from '../paths/paths.mjs';
import { resolveServerShutdownGraceMs } from '../server/shutdown_grace.mjs';
import {
  createListenerOwnershipObservationScope,
  STACK_LISTENER_OBSERVATION_TIMEOUT_MS,
  resolveSpawnedProcessGroupListenPid,
  resolveStackOwnedListenPid,
} from '../server/listener_ownership.mjs';
import {
  createServerReadinessDeadline,
  resolveServerMigrationTimeoutMs,
  resolveServerReadyTimeoutMs,
  waitForServerReady,
} from '../server/server.mjs';
import {
  listListenPids,
  listListenPidsWithStatus,
  observeTcpPortAvailability,
  pickNextFreeTcpPort,
  waitForTcpPortFree,
} from '../net/ports.mjs';
import { planDevServerBackendPortSearch } from './devProxy.mjs';
import {
  isPidAlive,
  readStackRuntimeStateFile,
  recordStackRuntimeServerActivation,
  recordStackRuntimeServerLifecycle,
} from '../stack/runtime_state.mjs';
import { getProcessGroupId, isPidOwnedByStack, killProcessGroupOwnedByStack } from '../proc/ownership.mjs';
import { waitForPgliteDirLockRelease } from '../pglite_lock.mjs';
import { buildServerRuntimeEnv } from '../server/server_env.mjs';
import { ensureSourceServerWorkspacePackagesBuilt } from '../server/source_server_workspace_deps.mjs';
import { resolveServerRuntimeLaunchSpec } from '../../runtime/launch/resolveServerRuntimeLaunchSpec.mjs';
import { directSourceEditsReach, isDirectSourceRuntimeMode, prepareDirectSourceServerDatabase, refuseUndefinedServerNames, resolveDirectSourceRuntimeLaunch } from '../../runtime/launch/directSourceRuntime.mjs';
import { runServerRuntimeMigration } from '../../runtime/launch/runServerRuntimeMigration.mjs';
import { preflightSourceRuntimeMigrations } from '../../runtime/launch/preflightSourceRuntimeMigrations.mjs';
import { formatSourceCaptureIdentity, readSelectedSourceRuntimeRecord } from '../../runtime/shared/source_bundle_record.mjs';
import { assertSharedDatabaseMigrationsApplied } from '../server/shared_database_migration_gate.mjs';
import {
  readDevReloadWatchChangeSignature as readDevServerWatchChangeSignature,
  readDevReloadWatchChangeSignatureAsync as readDevServerWatchChangeSignatureAsync,
} from './watchSignature.mjs';

function readPackageScripts(dir) {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8'));
    return pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  } catch {
    return {};
  }
}

function hasPackageScript(dir, scriptName) {
  const script = readPackageScripts(dir)?.[scriptName];
  return typeof script === 'string' && script.trim().length > 0;
}

const DEFAULT_SERVER_RESTART_FAILURE_POLICY = {
  maxFailures: 3,
  windowMs: 60_000,
  backoffMs: 30_000,
  recentLineLimit: 8,
};
const POST_STOP_RELEASE_RETRY_MS = 250;

function normalizeServerRestartFailurePolicy(policy = {}) {
  const readPositive = (name) => {
    const value = Number(policy?.[name] ?? DEFAULT_SERVER_RESTART_FAILURE_POLICY[name]);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : DEFAULT_SERVER_RESTART_FAILURE_POLICY[name];
  };

  return {
    maxFailures: readPositive('maxFailures'),
    windowMs: readPositive('windowMs'),
    backoffMs: readPositive('backoffMs'),
    recentLineLimit: readPositive('recentLineLimit'),
  };
}

function createRecentLineBuffer(limit) {
  const max = Math.max(0, Number(limit) || 0);
  const lines = [];
  return {
    onLine({ stream, line } = {}) {
      if (max <= 0) return;
      const normalizedLine = String(line ?? '').trimEnd();
      if (!normalizedLine) return;
      lines.push({ stream: stream === 'stdout' ? 'stdout' : 'stderr', line: normalizedLine });
      while (lines.length > max) lines.shift();
    },
    snapshot() {
      return lines.slice();
    },
  };
}

function formatRecentServerOutput(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return '';
  return [
    '[local] recent server output:',
    ...lines.map((entry) => `[local]   [${entry.stream}] ${entry.line}`),
  ].join('\n');
}

function createServerRestartFailureTracker({ policy, nowImpl }) {
  const normalizedPolicy = normalizeServerRestartFailurePolicy(policy);
  let failures = [];
  let backoffUntilMs = 0;

  const now = () => {
    const value = Number(nowImpl?.());
    return Number.isFinite(value) ? value : Date.now();
  };

  return {
    policy: normalizedPolicy,
    getBackoffRemainingMs() {
      return Math.max(0, backoffUntilMs - now());
    },
    reset() {
      failures = [];
      backoffUntilMs = 0;
    },
    record(failure) {
      if (!failure?.countsTowardBackoff) {
        return { count: failures.length, thresholdReached: false, backoffMs: 0 };
      }

      const currentTime = now();
      const windowStart = currentTime - normalizedPolicy.windowMs;
      failures = failures.filter((timestamp) => timestamp >= windowStart);
      failures.push(currentTime);

      if (failures.length < normalizedPolicy.maxFailures) {
        return { count: failures.length, thresholdReached: false, backoffMs: 0 };
      }

      backoffUntilMs = currentTime + normalizedPolicy.backoffMs;
      failures = [];
      return {
        count: normalizedPolicy.maxFailures,
        thresholdReached: true,
        backoffMs: normalizedPolicy.backoffMs,
      };
    },
  };
}

function classifyServerRestartFailure({
  error,
  stage,
  child,
  oldServerStopped,
  recentLines,
  transportCommitted = false,
  serviceRestored = false,
  directReplacementActive = false,
}) {
  const message = error instanceof Error ? error.message : String(error);
  const exitCode = child?.exitCode;
  const signalCode = child?.signalCode;
  let kind = stage || 'restart';
  if (exitCode === 1) {
    kind = 'early_exit';
  } else if (stage === 'spawn') {
    kind = 'spawn';
  } else if (stage === 'readiness' || stage === 'ownership') {
    kind = 'readiness';
  }

  return {
    kind,
    message,
    oldServerStopped: Boolean(oldServerStopped),
    transportCommitted: Boolean(transportCommitted),
    serviceRestored: Boolean(serviceRestored),
    directReplacementActive: Boolean(directReplacementActive),
    exitCode,
    signalCode,
    recentLines: Array.isArray(recentLines) ? recentLines : [],
    countsTowardBackoff: kind === 'spawn' || kind === 'readiness' || kind === 'early_exit',
  };
}

function annotateServerRestartError(error, failure) {
  const annotated = error instanceof Error ? error : new Error(String(error));
  Object.defineProperty(annotated, 'serverRestartFailure', {
    value: failure,
    enumerable: false,
    configurable: true,
  });
  return annotated;
}

function requestTransientListenerDiscoveryRetry(error) {
  const observation = error?.observation;
  if (
    error?.code !== 'ELISTENERDISCOVERYINCONCLUSIVE'
    || observation?.supported !== true
    || (observation.status !== 'timeout' && observation.status !== 'error')
  ) return error;
  if (error.reloadRetryAfterMs == null) {
    error.reloadRetryAfterMs = POST_STOP_RELEASE_RETRY_MS;
  }
  return error;
}

function hasChildExited(child) {
  return (
    (child?.exitCode !== null && child?.exitCode !== undefined) ||
    (child?.signalCode !== null && child?.signalCode !== undefined)
  );
}

function getDbProviderFromServerEnv(serverEnv = {}, serverComponentName = 'happier-server-light') {
  const effective = resolveEffectiveDbProvider({ serverComponentName, env: serverEnv });
  return effective.ok ? effective.provider : '';
}

export function createDevServerReloadPlan({ changedDescriptors, descriptorEvidenceConclusive, generation } = {}) {
  const hasGenerationEvidence = Number.isInteger(generation) && generation >= 0;
  // The reload coordinator can carry daemon/build descriptors alongside a shared server change.
  // Prisma inputs have one canonical descriptor; every other known descriptor leaves them unchanged.
  const isKnownReloadDescriptor = (descriptor) => (
    descriptor === 'server:app'
    || descriptor === 'server:prisma'
    || ['shared:', 'daemon:', 'build:'].some((prefix) => (
      descriptor.startsWith(prefix) && descriptor.length > prefix.length
    ))
  );
  const hasDescriptorEvidence = Array.isArray(changedDescriptors)
    && changedDescriptors.length > 0
    && descriptorEvidenceConclusive !== false
    && changedDescriptors.every((descriptor) => (
      typeof descriptor === 'string' && isKnownReloadDescriptor(descriptor)
    ));
  const prismaChanged = hasDescriptorEvidence && changedDescriptors.includes('server:prisma');
  const migrationInputsUnchanged = hasGenerationEvidence
    && hasDescriptorEvidence
    && !prismaChanged;
  return {
    mode: 'exclusiveDb',
    migrationMode: migrationInputsUnchanged ? 'skip' : 'apply',
    generation: hasGenerationEvidence ? generation : 0,
    reason: prismaChanged
      ? 'prisma_changed'
      : migrationInputsUnchanged
        ? 'app_only_descriptor_unchanged'
        : 'migration_evidence_inconclusive',
  };
}

function serverReloadMigrationEnv(reloadPlan) {
  return {
    HAPPIER_STACK_MIGRATE_MODE: reloadPlan.migrationMode === 'skip' ? 'skip' : 'always',
  };
}

function getPgliteDbDirFromServerEnv(serverEnv = {}) {
  return String(serverEnv.HAPPIER_SERVER_LIGHT_DB_DIR ?? serverEnv.HAPPY_SERVER_LIGHT_DB_DIR ?? '').trim();
}

async function waitForProviderDbReleaseIfNeeded(
  serverEnv,
  { waitForPgliteDirLockReleaseImpl = waitForPgliteDirLockRelease } = {},
) {
  if (getDbProviderFromServerEnv(serverEnv) !== 'pglite') return;
  const dbDir = getPgliteDbDirFromServerEnv(serverEnv);
  if (!dbDir) return;
  const released = await waitForPgliteDirLockReleaseImpl(dbDir, { timeoutMs: 5_000, intervalMs: 100 });
  if (released === false) {
    throw new Error(`[local] restart refused: pglite DB lock did not release for ${dbDir}.`);
  }
}

function assertTcpPortReleased(availability, { port, pid, scope }) {
  if (availability?.status === 'free') return;
  const inconclusive = availability?.status === 'inconclusive';
  const reason = availability?.reason ?? 'unknown';
  const error = new Error(
    `[local] watch restart refused: ${scope} ${port} release is ` +
      `${inconclusive ? 'inconclusive' : 'still occupied'} after stopping pid=${pid} (${reason}).`,
  );
  error.code = inconclusive
    ? 'ESERVERBACKENDPORTRELEASEINCONCLUSIVE'
    : 'ESERVERBACKENDPORTOCCUPIED';
  if (inconclusive) error.reloadRetryAfterMs = POST_STOP_RELEASE_RETRY_MS;
  throw error;
}

function requestSafePostStopRetry(error) {
  if (error?.code === 'ELISTENERDISCOVERYINCONCLUSIVE') {
    return requestTransientListenerDiscoveryRetry(error);
  }
  if (
    error?.reloadRetryAfterMs != null
    || error?.code === 'ESERVERPROVISIONALCLEANUPINCOMPLETE'
    || error?.code === 'ESERVERBACKENDPORTOCCUPIED'
  ) return error;
  error.code = error?.code ?? 'ESERVERPOSTSTOPRECOVERYFAILED';
  error.reloadRetryAfterMs = POST_STOP_RELEASE_RETRY_MS;
  return error;
}

function publicRendererPrepPath(serverDir) {
  return join(serverDir, 'scripts', 'preparePublicRendererAssets.mjs');
}

export async function createDevServerReloadDescriptors({ serverDir, existsSyncImpl = existsSync } = {}) {
  const repoRoot = resolve(serverDir, '..', '..');
  let graph;
  try {
    graph = await readWorkspaceComponentDependencyGraph(serverDir, { monorepoRoot: repoRoot });
  } catch (error) {
    console.warn(`[local] server input discovery failed; observing workspace corrections. ${error.message}`);
  }
  const serverAppPaths = resolveWorkspaceBuildInputWatchPaths(serverDir, { existsSyncImpl });
  try {
    serverAppPaths.push(...await readSourcePublicViewerInputs({ repoDir: repoRoot }));
  } catch (error) {
    console.warn(`[local] public viewer input discovery failed. ${error.message}`);
  }
  const serverPrismaPaths = [join(serverDir, 'prisma'), join(repoRoot, COMMITTED_MIGRATIONS_DESCRIPTOR)];
  const makeDescriptor = (id, target, paths) => {
    const existingPaths = paths.filter((p) => existsSyncImpl(p));
    return {
      id,
      target,
      paths: existingPaths,
      readSignature: () => readDevServerWatchChangeSignature(existingPaths),
      readSignatureAsync: (_descriptor, options) => readDevServerWatchChangeSignatureAsync(existingPaths, options),
    };
  };

  return [
    makeDescriptor('server:app', 'server', [...new Set(serverAppPaths)]),
    // The app-only migration plan was admitted before capture. Unlike ordinary
    // source edits, Prisma drift can invalidate its permission to skip migration.
    { ...makeDescriptor('server:prisma', 'server', serverPrismaPaths), invalidatesGeneration: true },
    ...(!graph ? [makeDescriptor('shared:workspace-observation', 'shared', [join(repoRoot, 'packages')])] : []),
    ...[...(graph?.closure ?? [])].map((packageName) => makeDescriptor(
      `shared:${packageName.split('/')[1] ?? packageName}`,
      'shared',
      resolveWorkspaceBuildInputWatchPaths(graph.packageDirsByName.get(packageName), { existsSyncImpl }),
    )),
  ].filter((descriptor) => descriptor.paths.length > 0);
}

export async function resolveStackOwnedServerListenPid(
  { serverPort, stackName, envPath },
  {
    listListenPidsImpl = listListenPids,
    listListenPidsWithStatusImpl = listListenPidsWithStatus,
    isPidOwnedByStackImpl = isPidOwnedByStack,
    getProcessGroupIdImpl = getProcessGroupId,
    observationScope,
  } = {},
) {
  return await resolveStackOwnedListenPid(
    { port: serverPort, stackName, envPath },
    { listListenPidsImpl, listListenPidsWithStatusImpl, isPidOwnedByStackImpl, getProcessGroupIdImpl, observationScope },
  );
}

async function assertServerPortOwnedBySpawnedProcessGroup({
  serverPort,
  spawnedPid,
  listenerObservationScope,
  ...options
}) {
  return await resolveSpawnedProcessGroupListenPid(
    { port: serverPort, spawnedPid },
    { ...options, observationScope: listenerObservationScope },
  );
}

async function resolveServerPortListenerPidInProcessGroup({
  serverPort,
  rootPid,
  listListenPidsImpl = listListenPids,
  listListenPidsWithStatusImpl = listListenPidsWithStatus,
  getProcessGroupIdImpl = getProcessGroupId,
  listenerObservationScope,
}) {
  try {
    const listenerPid = await assertServerPortOwnedBySpawnedProcessGroup({
      serverPort,
      spawnedPid: rootPid,
      listListenPidsImpl,
      listListenPidsWithStatusImpl,
      getProcessGroupIdImpl,
      listenerObservationScope,
    });
    if (Number.isFinite(Number(listenerPid)) && Number(listenerPid) > 1) return Number(listenerPid);
    // Unlike provisioning, every caller here is about to stop or adopt a process, so an unproven
    // listener must stay a refusal. Re-read the scope's memoized observation (no second discovery)
    // so the refusal keeps the transient-vs-permanent classification its caller retries on.
    const observation = await listenerObservationScope?.observe(serverPort, {}, { requireListener: true });
    if (observation && observation.status !== 'ok') {
      const error = new Error(
        `[local] server listener ownership could not be proven on port ${serverPort}: ` +
          `${observation.reason ?? observation.status}`,
      );
      error.code = 'ELISTENERDISCOVERYINCONCLUSIVE';
      error.observation = observation;
      throw error;
    }
    return null;
  } catch (error) {
    if (error?.code === 'ELISTENERDISCOVERYINCONCLUSIVE') throw error;
    return null;
  }
}

export async function cleanupProvisionalServerChild({
  child,
  children,
  stackName,
  envPath,
  env = process.env,
  killProcessGroupOwnedByStackImpl = killProcessGroupOwnedByStack,
  killSpawnedChildImpl = killProcessTree,
}) {
  if (!child) return true;

  const pid = Number(child.pid);
  let terminationConfirmed = hasChildExited(child);
  if (Number.isFinite(pid) && pid > 1) {
    const result = await killProcessGroupOwnedByStackImpl(
      pid,
      {
        stackName,
        envPath,
        label: 'server',
        json: false,
        graceMs: resolveServerShutdownGraceMs(env),
      },
    ).catch(() => null);
    terminationConfirmed = terminationConfirmed || Boolean(
      result?.killed && result?.reason !== 'killed_pid_only',
    );
  }
  if (!terminationConfirmed) {
    const fallback = await killSpawnedChildImpl(child, 'SIGTERM', {
      graceMs: resolveServerShutdownGraceMs(env),
    }).catch(() => null);
    terminationConfirmed = fallback?.ok === true;
  }

  if (terminationConfirmed) {
    const index = children.indexOf(child);
    if (index >= 0) children.splice(index, 1);
  }
  return terminationConfirmed;
}

function createServerProvisioningCleanupIncompleteError(error, child) {
  const cleanupError = new Error(
    `[local] server provisioning failed and termination of provisional pid=${child?.pid ?? 'unknown'} remains unconfirmed.`,
    { cause: error },
  );
  cleanupError.code = 'ESERVERPROVISIONINGCLEANUPINCOMPLETE';
  cleanupError.provisionalPid = Number(child?.pid) || null;
  return cleanupError;
}

/** Settles when the replacement has loaded its code (apps/server waitForActivation) or exited. */
async function waitForServerCodeLoaded(child) {
  await new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('exit', (code, signal) => reject(Object.assign(new Error(
      `[local] the replacement server stopped while loading its code (code=${code ?? 'null'}, signal=${signal ?? 'null'})`),
    { code: 'ESERVERREPLACEMENTLOADFAILED' })));
  });
}

async function killServerProcessGroupForPlannedReload({
  child,
  pid,
  terminationPid = pid,
  stackName,
  envPath,
  serverEnv,
  killProcessGroupOwnedByStackImpl,
  onTerminationRequested,
}) {
  const clearPlannedExit = markSpawnedProcessPlannedExit(child, 'dev-reload');
  let result = null;
  try {
    onTerminationRequested?.();
    result = await killProcessGroupOwnedByStackImpl(terminationPid, {
      stackName,
      envPath,
      label: 'server',
      json: false,
      graceMs: resolveServerShutdownGraceMs(serverEnv),
    });
  } catch (error) {
    clearPlannedExit();
    throw error;
  }
  if (!result?.killed) {
    clearPlannedExit();
  }
  return result;
}

export async function resolveStackOwnedServerRuntimePid(
  { runtimeStatePath, runtimeServerPid, serverPort, stackName, envPath },
  {
    readStackRuntimeStateFileImpl = readStackRuntimeStateFile,
    isPidAliveImpl = isPidAlive,
    isPidOwnedByStackImpl = isPidOwnedByStack,
    resolveStackOwnedServerListenPidImpl = resolveStackOwnedServerListenPid,
    listListenPidsImpl = listListenPids,
    listListenPidsWithStatusImpl = listListenPidsWithStatus,
    getProcessGroupIdImpl = getProcessGroupId,
    observationScope,
  } = {},
) {
  const ownershipScope = observationScope ?? createListenerOwnershipObservationScope({ listListenPidsImpl, listListenPidsWithStatusImpl });
  const state = runtimeStatePath ? await readStackRuntimeStateFileImpl(runtimeStatePath) : null;
  const candidatePid = Number(runtimeServerPid ?? state?.processes?.serverPid);
  if (Number.isFinite(candidatePid) && candidatePid > 1 && isPidAliveImpl(candidatePid)) {
    const owned = await isPidOwnedByStackImpl(candidatePid, { stackName, envPath }).catch(() => false);
    if (owned) {
      const listenerPid = await resolveServerPortListenerPidInProcessGroup({
        serverPort,
        rootPid: candidatePid,
        listListenPidsImpl,
        listListenPidsWithStatusImpl,
        getProcessGroupIdImpl,
        listenerObservationScope: ownershipScope,
      });
      if (Number.isFinite(Number(listenerPid)) && Number(listenerPid) > 1) {
        return Number(listenerPid);
      }
    }
  }

  const listenPid = await resolveStackOwnedServerListenPidImpl(
    { serverPort, stackName, envPath },
    { listListenPidsImpl, listListenPidsWithStatusImpl, isPidOwnedByStackImpl, getProcessGroupIdImpl, observationScope: ownershipScope },
  );
  return Number.isFinite(Number(listenPid)) && Number(listenPid) > 1 ? Number(listenPid) : null;
}

export async function stopStackOwnedServerForRestart(
  { pid, serverPort, runtimeStatePath, stackName, envPath, label = 'server', serverEnv = {} },
  {
    readStackRuntimeStateFileImpl = readStackRuntimeStateFile,
    killProcessGroupOwnedByStackImpl = killProcessGroupOwnedByStack,
    isPidAliveImpl = isPidAlive,
    isPidOwnedByStackImpl = isPidOwnedByStack,
    resolveStackOwnedServerListenPidImpl = resolveStackOwnedServerListenPid,
    waitForTcpPortFreeImpl = waitForTcpPortFree,
    listListenPidsImpl = listListenPids,
    listListenPidsWithStatusImpl = listListenPidsWithStatus,
    getProcessGroupIdImpl = getProcessGroupId,
    observeTcpPortAvailabilityImpl = observeTcpPortAvailability,
    listenerObservationScope,
  } = {},
) {
  const observationScope = listenerObservationScope ?? createListenerOwnershipObservationScope({
    listListenPidsImpl,
    listListenPidsWithStatusImpl,
  });
  const state = runtimeStatePath ? await readStackRuntimeStateFileImpl(runtimeStatePath) : null;
  const recordedPid = Number(pid ?? state?.processes?.serverPid);
  let stopPid = null;
  let recordedPidAliveAndOwned = false;

  if (Number.isFinite(recordedPid) && recordedPid > 1 && isPidAliveImpl(recordedPid)) {
    recordedPidAliveAndOwned = await isPidOwnedByStackImpl(recordedPid, { stackName, envPath }).catch(() => false);
    if (recordedPidAliveAndOwned) {
      const listenerPid = await resolveServerPortListenerPidInProcessGroup({
        serverPort,
        rootPid: recordedPid,
        listListenPidsImpl,
        listListenPidsWithStatusImpl,
        getProcessGroupIdImpl,
        listenerObservationScope: observationScope,
      });
      if (Number.isFinite(Number(listenerPid)) && Number(listenerPid) > 1) {
        stopPid = Number(listenerPid);
      }
    }
  }

  if (!stopPid) {
    const availability = await observeTcpPortAvailabilityImpl(serverPort, {
      host: '127.0.0.1',
      timeoutMs: STACK_LISTENER_OBSERVATION_TIMEOUT_MS,
    });
    if (availability?.status === 'inconclusive') {
      assertTcpPortReleased(availability, { port: serverPort, pid: recordedPid, scope: 'server port' });
    }
    if (availability?.status !== 'free') {
      const listenPid = await resolveStackOwnedServerListenPidImpl(
        { serverPort, stackName, envPath },
        { listListenPidsImpl, listListenPidsWithStatusImpl, isPidOwnedByStackImpl, getProcessGroupIdImpl, observationScope },
      );
      if (!(Number.isFinite(Number(listenPid)) && Number(listenPid) > 1)) {
        throw new Error(
          `[local] restart refused: server port ${serverPort} is occupied and the PID is not provably stack-owned.\n` +
            `[local] Fix: run 'hstack stack stop ${stackName}' then re-run, or re-run without --restart.`
        );
      }
      stopPid = Number(listenPid);
    } else if (recordedPidAliveAndOwned) {
      throw new Error(
        `[local] restart refused: recorded server pid ${recordedPid} is still alive, but server port ${serverPort} has no listener proof for it.\n` +
          `[local] Fix: run 'hstack stack stop ${stackName}' then re-run, or re-run without --restart.`
      );
    }
  }

  if (stopPid) {
    const res = await killProcessGroupOwnedByStackImpl(stopPid, {
      stackName,
      envPath,
      label,
      json: true,
      graceMs: resolveServerShutdownGraceMs(serverEnv),
    });
    if (!res?.killed) {
      throw new Error(
        `[local] restart refused: server port ${serverPort} is occupied by a process that could not be stopped safely.\n` +
          `[local] Fix: run 'hstack stack stop ${stackName}' then re-run, or re-run without --restart.`
      );
    }
  }

  const released = await waitForTcpPortFreeImpl(serverPort, { host: '127.0.0.1', timeoutMs: 5_000, intervalMs: 100 });
  assertTcpPortReleased(released, { port: serverPort, pid: recordedPid, scope: 'server port' });

  return { stopped: Boolean(stopPid), pid: recordedPid };
}

export async function prepareDevServerRestartSource({ repoDir, stackBaseDir, serverComponentName, serverDir, env, pending, prepared }) {
  const serverEnv = { ...env, HAPPIER_STACK_DEV_AUTO_REFRESH_DEPS: '1' };
  const dbProvider = applyServerHostDatabaseProviderEnv({ serverComponentName, env: serverEnv });
  applyDevServerLightDatabaseEnv({ serverComponentName, baseDir: stackBaseDir, serverDir, serverEnv, dbProvider });
  const { buildSourceRuntimeBundle } = await import('../../build/build_source_runtime.mjs');
  const built = prepared ?? await buildSourceRuntimeBundle({ repoDir, stackBaseDir, pending, component: 'server',
    serverComponent: serverComponentName, dbProvider, env: serverEnv, devStartup: true });
  return {
    built,
    async preflightMigrations() {
      // PGlite's data lock and full-server managed infrastructure are released
      // and reacquired by the lifecycle owner during cutover.
      if (dbProvider === 'pglite'
        || (serverComponentName === 'happier-server' && serverEnv.HAPPIER_STACK_MANAGED_INFRA !== '0')) return false;
      await preflightSourceRuntimeMigrations({ server: built, env: serverEnv, stackBaseDir, signal: pending.signal,
        currentServerDir: serverDir });
      return true;
    },
  };
}

function applyDevServerLightDatabaseEnv({ serverComponentName, baseDir, serverDir, serverEnv, dbProvider }) {
  if (serverComponentName !== 'happier-server-light') return;
  applyServerLightEnvDefaults({ baseEnv: serverEnv, serverEnv, baseDir });
  if (dbProvider === 'postgres') applyRuntimeServerDatabaseEnv({ env: serverEnv, serverDir });
}

async function prepareCapturedDevServer({ sourceRuntimeOptions, serverComponentName, serverEnv, reuseSelected = false,
  currentServerDir, preparedIdentity, preparedMigrations, trial = false }) {
  const { activatePreparedSourceRuntimeSelection, admitSourceRuntimeReload, buildSourceRuntimeBundle, readCommittedServerSourceCapture } =
    await import('../../build/build_source_runtime.mjs');
  const dbProvider = applyServerHostDatabaseProviderEnv({ serverComponentName, env: serverEnv });
  const logger = sourceRuntimeOptions.logger ?? console;
  if (isDirectSourceRuntimeMode(serverEnv)) {
    // The checkout itself is the generation. No bundle build runs, so this start deploys the committed
    // migrations and refreshes the Prisma clients before the incumbent is replaced.
    const { launch } = resolveDirectSourceRuntimeLaunch({ repoDir: sourceRuntimeOptions.repoDir, component: 'server',
      stackBaseDir: sourceRuntimeOptions.stackBaseDir, serverComponent: serverComponentName, dbProvider, env: serverEnv });
    const rendererPrep = publicRendererPrepPath(launch.serverDir);
    if (existsSync(rendererPrep)) {
      try {
        const code = `const { preparePublicRendererAssets } = await import(${JSON.stringify(pathToFileURL(rendererPrep).href)});
          await preparePublicRendererAssets({ incremental: true });`;
        await runCapture(process.execPath, sourceBuildNodeArgs({
          repoDir: sourceRuntimeOptions.repoDir, scriptPath: '--input-type=module', args: ['-e', code],
        }), { cwd: launch.serverDir, env: serverEnv, signal: sourceRuntimeOptions.signal });
      } catch (error) {
        sourceRuntimeOptions.signal?.throwIfAborted();
        logger.warn(`[local] server: public renderer preparation failed. ${error.message}`);
      }
    }
    if (resolveServerMigrationsEnabled(serverEnv)) {
      const databaseEnv = { ...serverEnv };
      applyServerLightEnvDefaults({ baseEnv: databaseEnv, serverEnv: databaseEnv, baseDir: sourceRuntimeOptions.stackBaseDir });
      if (await prepareDirectSourceServerDatabase({ repoDir: sourceRuntimeOptions.repoDir, serverDir: launch.serverDir,
        dbProvider, env: databaseEnv, signal: sourceRuntimeOptions.signal })) {
        logger.log('[local] server: deployed committed migrations and refreshed the Prisma clients');
      }
    }
    logger.log(`[local] server: running checkout source directly (${launch.identity})`);
    return { ...resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch: launch,
      migrationsEnabled: resolveServerMigrationsEnabled(serverEnv), env: serverEnv,
      stackBaseDir: sourceRuntimeOptions.stackBaseDir }), source: 'runtime' };
  }
  if (!preparedIdentity) logger.log(`[local] server: preparing ${reuseSelected ? 'retained' : 'current'} source generation (${serverComponentName}/${dbProvider})`);
  const { committed, stackBaseDir, signal } = sourceRuntimeOptions;
  let built;
  let activate;
  if (preparedIdentity) {
    built = await readSelectedSourceRuntimeRecord({ stackBaseDir, component: 'server', expectedIdentity: preparedIdentity });
  } else if (committed) {
    const { prepareCommittedSourceRuntimeComponents } = await import('../../build/source_revision_tree.mjs');
    const components = await prepareCommittedSourceRuntimeComponents({ ...sourceRuntimeOptions, env: serverEnv,
      components: [{ component: 'server', serverComponent: serverComponentName, dbProvider }] });
    built = components.server;
    if (trial && built.env.HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR) {
      await admitSourceRuntimeReload({ stackBaseDir, components, signal, env: serverEnv, logger });
    }
    activate = () => activatePreparedSourceRuntimeSelection({ stackBaseDir, components, signal });
  } else {
    built = await buildSourceRuntimeBundle({ ...sourceRuntimeOptions, component: 'server', serverComponent: serverComponentName,
      dbProvider, env: serverEnv, devStartup: true, reuseSelected });
  }
  if (preparedIdentity && (built.serverComponent !== serverComponentName || built.dbProvider !== dbProvider)) {
    throw Object.assign(new Error('[local] selected server source changed after restart preparation'),
      { code: 'source_bundle_unavailable' });
  }
  logger.log(`[local] server: ${built.lastGreen ? 'retained' : 'captured'} source generation ${built.identity} selected`);
  const sourceCapture = await readCommittedServerSourceCapture({ repoDir: sourceRuntimeOptions.repoDir, built, env: serverEnv });
  const launchSpec = { ...resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch: { ...built, sourceCapture },
    migrationsEnabled: !preparedMigrations && resolveServerMigrationsEnabled(serverEnv), env: serverEnv,
    stackBaseDir }), source: 'runtime', ...(activate ? { activate } : {}) };
  if (preparedMigrations) return launchSpec;
  const appliedCapturedMigrations = await preflightSourceRuntimeMigrations({ server: built, env: serverEnv,
    stackBaseDir: sourceRuntimeOptions.stackBaseDir, signal: sourceRuntimeOptions.signal, currentServerDir });
  return appliedCapturedMigrations ? { ...launchSpec, migration: { mode: 'disabled' } } : launchSpec;
}

export async function preflightDevServerRestart(
  { serverDir, serverComponentName, serverEnv = {}, consoleImpl = console, sourceRuntimeOptions },
  {
    ensureSourceServerWorkspacePackagesBuiltImpl = ensureSourceServerWorkspacePackagesBuilt,
    pmExecScriptImpl = pmExecScript,
  } = {},
) {
  const parentPreflightAlreadyDone = String(
    serverEnv.HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE ?? '',
  ).trim() === '1';
  delete serverEnv.HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE;
  if (sourceRuntimeOptions) {
    return { ran: true, reason: 'captured-source', sourceRuntimeLaunchSpec: await prepareCapturedDevServer({
      sourceRuntimeOptions, serverComponentName, serverEnv, currentServerDir: serverDir, trial: true,
    }) };
  }
  const enabled = String(serverEnv.HAPPIER_STACK_SERVER_RESTART_PREFLIGHT ?? '').trim() !== '0';
  if (!enabled) return { ran: false, reason: 'disabled' };
  if (parentPreflightAlreadyDone) {
    return { ran: false, reason: 'already-done' };
  }
  const runtimeTypecheckScript = hasPackageScript(serverDir, 'typecheck:runtime')
    ? 'typecheck:runtime'
    : hasPackageScript(serverDir, 'build')
      ? 'build'
      : null;
  if (!runtimeTypecheckScript) return { ran: false, reason: 'missing-build-script' };

  consoleImpl.log('[local] watch: server changed → preflight build...');
  await ensureSourceServerWorkspacePackagesBuiltImpl({
    runtimeBackedStart: false,
    serverDir,
    env: serverEnv,
    quiet: false,
  });
  if (runtimeTypecheckScript === 'typecheck:runtime' && hasPackageScript(serverDir, 'generate:providers')) {
    await pmExecScriptImpl({
      dir: serverDir,
      script: 'generate:providers',
      args: [],
      env: {
        ...serverEnv,
        HAPPIER_STACK_SKIP_REFRESH_DEPS: serverEnv.HAPPIER_STACK_SKIP_REFRESH_DEPS ?? '1',
      },
      quiet: false,
    });
  }
  await pmExecScriptImpl({
    dir: serverDir,
    script: runtimeTypecheckScript,
    args: [],
    env: {
      ...serverEnv,
      HAPPIER_STACK_SKIP_REFRESH_DEPS: serverEnv.HAPPIER_STACK_SKIP_REFRESH_DEPS ?? '1',
    },
    quiet: false,
  });
  return {
    ran: true,
    reason: runtimeTypecheckScript === 'typecheck:runtime' ? 'runtime-typecheck-ok' : 'build-ok',
  };
}

export async function startDevServer({
  serverComponentName,
  serverDir,
  autostart,
  baseEnv,
  cliHomeDir,
  serverPort,
  serverBindPort = serverPort,
  internalServerUrl,
  canonicalServerUrl = '',
  publicServerUrl,
  envPath,
  stackMode,
  runtimeStatePath,
  serverAlreadyRunning,
  restart,
  admitPriorBuildsImmediately = false,
  priorRuntimeServerLaunchSpec = null,
  sourceRuntimeOptions = null,
  preparedSourceIdentity,
  preparedSourceMigrations = false,
  children,
  spawnOptions = {},
  quiet = false,
  serverProxyRuntime = null,
}, {
  ensureDepsInstalledImpl = ensureDepsInstalled,
  ensureSourceServerWorkspacePackagesBuiltImpl = ensureSourceServerWorkspacePackagesBuilt,
  preflightDevServerRestartImpl = preflightDevServerRestart,
  stopStackOwnedServerForRestartImpl = stopStackOwnedServerForRestart,
  pmSpawnScriptImpl = pmSpawnScript,
  waitForServerReadyImpl = waitForServerReady,
  assertServerPortOwnedBySpawnedProcessGroupImpl = assertServerPortOwnedBySpawnedProcessGroup,
  recordStackRuntimeServerActivationImpl = recordStackRuntimeServerActivation,
  waitForPgliteDirLockReleaseImpl = waitForPgliteDirLockRelease,
  ensureHappyServerManagedInfraImpl = ensureHappyServerManagedInfra,
  applyHappyServerMigrationsImpl = applyHappyServerMigrations,
  killProcessGroupOwnedByStackImpl = killProcessGroupOwnedByStack,
  killSpawnedChildImpl = killProcessTree,
  spawnPriorRuntimeServerImpl = async ({ launchSpec, env, options }) => {
    if (!preparedSourceMigrations) {
      await runServerRuntimeMigration({ serverLaunchSpec: launchSpec, sourceServerDir: serverDir, env, children,
        isCancellationRequested: () => sourceRuntimeOptions?.signal?.aborted === true });
    }
    return spawnProc('server', launchSpec.command, Array.isArray(launchSpec.args) ? launchSpec.args : [],
      env, { ...options, cwd: launchSpec.serverDir });
  },
} = {}) {
  if (!sourceRuntimeOptions) {
    const repoDir = coerceHappyMonorepoRootFromPath(serverDir);
    if (repoDir && autostart?.baseDir) sourceRuntimeOptions = { repoDir, stackBaseDir: autostart.baseDir };
  }
  const bindPort = Number(serverBindPort || serverPort);
  const backendInternalServerUrl = `http://127.0.0.1:${bindPort}`;
  const serverEnv = buildServerRuntimeEnv({
    baseEnv,
    serverPort: bindPort,
    canonicalServerUrl,
    publicServerUrl,
    development: true,
  });
  delete baseEnv.HAPPIER_STACK_SERVER_RESTART_PREFLIGHT_ALREADY_DONE;
  const dbProvider = applyServerHostDatabaseProviderEnv({ serverComponentName, env: serverEnv });
  const explicitDatabaseUrl = serverEnv.DATABASE_URL;
  if (dbProvider === 'mysql' && !String(explicitDatabaseUrl ?? '').trim()) {
    throw new Error('[local] mysql requires an explicit DATABASE_URL before managed infra startup');
  }

  applyDevServerLightDatabaseEnv({ serverComponentName, baseDir: autostart.baseDir, serverDir, serverEnv, dbProvider });
  let usePriorRuntime = Boolean(
    !preparedSourceIdentity && priorRuntimeServerLaunchSpec?.source === 'runtime'
    && serverEnv.HAPPIER_STACK_SERVER_CPU_PROF !== '1'
    && String(priorRuntimeServerLaunchSpec?.command ?? '').trim(),
  );
  let sourceRuntimeLaunchSpec = null;

  // Dependency preparation owns the tools used by infrastructure and migrations.
  // Keep it after provider/topology admission so invalid configurations remain side-effect free.
  const prepareDependencies = async ({ admitPrior }) => {
    await ensureDepsInstalledImpl(serverDir, serverComponentName, {
      quiet,
      env: serverEnv,
      ...(admitPrior
        ? { refreshExisting: false, prepareComponentOutputs: false }
        : {}),
    });
  };
  if (!usePriorRuntime && !sourceRuntimeOptions) {
    await prepareDependencies({ admitPrior: admitPriorBuildsImmediately });
  }

  if (serverComponentName === 'happier-server') {
    const managed = (baseEnv.HAPPIER_STACK_MANAGED_INFRA ?? '1') !== '0';
    if (managed) {
      const infra = await ensureHappyServerManagedInfraImpl({
        stackName: autostart.stackName,
        baseDir: autostart.baseDir,
        serverPort,
        envPath,
        env: serverEnv,
        dbProvider,
      });
      Object.assign(serverEnv, infra.env);
      if (dbProvider === 'mysql') serverEnv.DATABASE_URL = explicitDatabaseUrl;
    }

    const autoMigrate = resolveServerMigrationsEnabled(serverEnv);
    if (autoMigrate && !usePriorRuntime && !sourceRuntimeOptions) {
      await applyHappyServerMigrationsImpl({ serverDir, env: serverEnv, dbProvider });
    }
  }

  const prismaPush = (baseEnv.HAPPIER_STACK_PRISMA_PUSH ?? '1').toString().trim() !== '0';
  const serverScript = resolveServerDevScript({ serverComponentName, serverDir, prismaPush });

  const ensureWorkspacePackagesBuiltBeforeSpawn = async () => {
    if (sourceRuntimeOptions) {
      sourceRuntimeLaunchSpec = await prepareCapturedDevServer({ sourceRuntimeOptions, serverComponentName, serverEnv,
        reuseSelected: admitPriorBuildsImmediately ? 'if-available' : false, currentServerDir: restart ? serverDir : undefined,
        preparedIdentity: preparedSourceIdentity, preparedMigrations: preparedSourceMigrations });
      return;
    }
    try {
      await ensureSourceServerWorkspacePackagesBuiltImpl({
        runtimeBackedStart: false,
        serverDir,
        quiet,
        env: serverEnv,
        ...(admitPriorBuildsImmediately ? { startup: true, refresh: null } : {}),
      });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      if (failure.code !== 'EEXIT') throw failure;
      Object.defineProperty(failure, 'devServerWorkspaceAdmissionFailure', {
        value: {
          stage: 'workspace-admission',
          serverEnv,
          serverScript,
        },
        enumerable: false,
        configurable: true,
      });
      throw failure;
    }
  };

  // Restart behavior (stack-safe): only kill when we can prove ownership via runtime state
  // or a stale listener that is still bound to this stack.
  if (restart && stackMode && runtimeStatePath) {
    if (!usePriorRuntime) {
      if (admitPriorBuildsImmediately || sourceRuntimeOptions) {
        // Prepare the captured server graph, or admit a retained legacy closure.
        // The existing reload coordinator refreshes it after startup and owns
        // the restart; it must not compete with another background publisher.
        await ensureWorkspacePackagesBuiltBeforeSpawn();
      } else {
        const preflightResult = await preflightDevServerRestartImpl({ serverDir, serverComponentName, serverEnv, consoleImpl: console });
        if (preflightResult?.ran !== true) {
          await ensureWorkspacePackagesBuiltBeforeSpawn();
        }
      }
    }
  }

  if (restart && stackMode && runtimeStatePath && serverAlreadyRunning) {
    await stopStackOwnedServerForRestartImpl({
      serverPort,
      runtimeStatePath,
      stackName: autostart.stackName,
      envPath,
      serverEnv,
    });
    await waitForProviderDbReleaseIfNeeded(serverEnv, { waitForPgliteDirLockReleaseImpl });
  }

  if (serverAlreadyRunning && !restart) {
    await waitForServerReadyImpl(internalServerUrl, {
      timeoutMs: resolveServerReadyTimeoutMs({ serverComponentName, env: serverEnv }),
      env: baseEnv,
      cliHomeDir,
    });
    return { serverEnv, serverScript, serverProc: null };
  }

  if (!usePriorRuntime && !(restart && stackMode && runtimeStatePath)) {
    await ensureWorkspacePackagesBuiltBeforeSpawn();
  }

  const provisionServer = async () => {
    const launchEnv = usePriorRuntime || sourceRuntimeLaunchSpec
      ? { ...serverEnv, ...(!usePriorRuntime ? sourceRuntimeLaunchSpec.env : {}) } : serverEnv;
    if (usePriorRuntime) {
      applyRuntimeServerDatabaseEnv({
        env: launchEnv,
        serverDir: priorRuntimeServerLaunchSpec.serverDir,
      });
      // A last-known-good runtime must not replay its older migration ledger against a database
      // that may already have advanced. The current source refresh remains the migration owner.
      launchEnv.HAPPIER_SQLITE_AUTO_MIGRATE = '0';
      launchEnv.RUN_MIGRATIONS = 'false';
    } else if (sourceRuntimeLaunchSpec) {
      applyRuntimeServerDatabaseEnv({ env: launchEnv, serverDir: sourceRuntimeLaunchSpec.serverDir });
      if (sourceRuntimeLaunchSpec.migration.mode === 'disabled') {
        launchEnv.HAPPIER_SQLITE_AUTO_MIGRATE = '0';
        launchEnv.RUN_MIGRATIONS = 'false';
      }
    }
    const readinessTimeoutMs = resolveServerReadyTimeoutMs({ serverComponentName, env: launchEnv });
    const startupDeadline = createServerReadinessDeadline({
      readinessTimeoutMs,
      migrationTimeoutMs: resolveServerMigrationTimeoutMs({ env: launchEnv }),
    });
    const existingOnLine = spawnOptions?.onLine;
    const options = {
      ...spawnOptions,
      onLine(lineEvent) {
        startupDeadline.observeLine(lineEvent);
        existingOnLine?.(lineEvent);
      },
    };
    if (!usePriorRuntime && !sourceRuntimeLaunchSpec) {
      await assertSharedDatabaseMigrationsApplied({ serverDir, env: launchEnv });
    }
    const server = usePriorRuntime || sourceRuntimeLaunchSpec
      ? await spawnPriorRuntimeServerImpl({
          launchSpec: usePriorRuntime ? priorRuntimeServerLaunchSpec : sourceRuntimeLaunchSpec,
          env: launchEnv,
          options,
        })
      : await pmSpawnScriptImpl({
        label: 'server',
        dir: serverDir,
        script: serverScript,
        env: launchEnv,
        options: {
          ...spawnOptions,
          onLine(lineEvent) {
            startupDeadline.observeLine(lineEvent);
            existingOnLine?.(lineEvent);
          },
        },
        quiet,
      });
    children.push(server);
    let listenerPid = null;
    try {
      startupDeadline.startReadiness();
      await waitForServerReadyImpl(backendInternalServerUrl, {
        timeoutMs: readinessTimeoutMs,
        childProcess: server,
        startupDeadline,
        env: baseEnv,
        cliHomeDir,
      });
      if (backendInternalServerUrl !== internalServerUrl) {
        await waitForServerReadyImpl(internalServerUrl, {
          timeoutMs: readinessTimeoutMs,
          childProcess: server,
          env: baseEnv,
          cliHomeDir,
        });
      }
      listenerPid = await assertServerPortOwnedBySpawnedProcessGroupImpl({
        serverPort: bindPort,
        spawnedPid: server.pid,
      });
      if (!(Number(listenerPid) > 1) && !quiet) {
        console.warn(
          `[local] server listener ownership on port ${bindPort} could not be proven ` +
            `(listener discovery inconclusive); keeping the ready server (pid=${server.pid}) ` +
            'and recording no listener PID.',
        );
      }
      if (hasChildExited(server)) {
        throw new Error(`[local] server process exited after readiness check (pid=${server.pid}, code=${server.exitCode})`);
      }
      return { server, listenerPid };
    } catch (error) {
      const cleanupConfirmed = await cleanupProvisionalServerChild({
        child: server,
        children,
        stackName: autostart.stackName,
        envPath,
        killProcessGroupOwnedByStackImpl,
        killSpawnedChildImpl,
      });
      if (!cleanupConfirmed) {
        throw createServerProvisioningCleanupIncompleteError(error, server);
      }
      throw error;
    }
  };

  const attemptedPriorRuntime = usePriorRuntime;
  let provisioned;
  try {
    provisioned = await provisionServer();
  } catch (error) {
    if (preparedSourceIdentity || !admitPriorBuildsImmediately || error?.code === 'ESERVERPROVISIONINGCLEANUPINCOMPLETE') {
      throw error;
    }
    const failureMessage = error instanceof Error ? error.message : String(error);
    if (attemptedPriorRuntime) {
      if (!quiet) {
        console.warn(`[local] prior runtime server could not start (${failureMessage}); preparing current source outputs.`);
      }
      usePriorRuntime = false;
      if (!sourceRuntimeOptions) await prepareDependencies({ admitPrior: true });
      await ensureWorkspacePackagesBuiltBeforeSpawn();
      try {
        provisioned = await provisionServer();
      } catch (sourceError) {
        if (sourceError?.code === 'ESERVERPROVISIONINGCLEANUPINCOMPLETE') {
          throw sourceError;
        }
        const sourceFailureMessage = sourceError instanceof Error ? sourceError.message : String(sourceError);
        if (!quiet) {
          console.warn(`[local] current source server could not start (${sourceFailureMessage}); refreshing once before retrying.`);
        }
      }
    } else if (!quiet) {
      console.warn(`[local] prior server generation could not start (${failureMessage}); refreshing once before retrying.`);
    }
    if (!provisioned) {
      if (!sourceRuntimeOptions) await prepareDependencies({ admitPrior: false });
      if (sourceRuntimeOptions) {
        sourceRuntimeLaunchSpec = await prepareCapturedDevServer({ sourceRuntimeOptions, serverComponentName, serverEnv });
      } else {
        await ensureWorkspacePackagesBuiltBeforeSpawn();
      }
      usePriorRuntime = false;
      provisioned = await provisionServer();
    }
  }
  const { server, listenerPid } = provisioned;
  if (stackMode && runtimeStatePath) {
    const activationMode = serverProxyRuntime?.mode === 'proxy'
      ? 'proxy'
      : serverProxyRuntime?.mode === 'directFallback'
        ? 'directFallback'
        : 'direct';
    await recordStackRuntimeServerActivationImpl(runtimeStatePath, {
      listenerPid,
      wrapperPid: server.pid,
      stablePort: serverPort,
      backendPort: activationMode === 'proxy' ? bindPort : null,
      proxyPid: activationMode === 'proxy' ? serverProxyRuntime?.proxyPid : null,
      drainingPid: null,
      mode: activationMode,
      restartMode: serverProxyRuntime?.restartMode ?? null,
      reloadGeneration: serverProxyRuntime?.reloadGeneration ?? null,
      fallbackReason: serverProxyRuntime?.fallbackReason ?? null,
      clearProxyState: activationMode === 'direct',
    });
  }
  return {
    serverEnv,
    serverScript,
    serverProc: server,
    bootstrapSource: usePriorRuntime ? 'runtime' : sourceRuntimeLaunchSpec ? 'source-bundle' : 'source',
    ...(sourceRuntimeLaunchSpec ? { sourceRuntimeLaunchSpec } : {}),
  };
}

function localServerUrlForPort(port) {
  return `http://127.0.0.1:${Number(port)}`;
}

function resolveDevProxyDrainMs(serverEnv = {}) {
  const rawValue = serverEnv.HAPPIER_STACK_DEV_PROXY_DRAIN_MS;
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') return 2000;
  const raw = Number(rawValue);
  return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : 2000;
}

function sleepMs(ms) {
  const delayMs = Math.max(0, Number(ms) || 0);
  return delayMs > 0 ? new Promise((resolvePromise) => setTimeout(resolvePromise, delayMs)) : Promise.resolve();
}

function removeChildFromChildren(children, child) {
  const index = Array.isArray(children) ? children.indexOf(child) : -1;
  if (index >= 0) children.splice(index, 1);
}

export function createDevServerReloadExecutor({
  enabled,
  stackMode,
  serverComponentName,
  serverDir,
  serverPort,
  serverBindPort = serverPort,
  internalServerUrl,
  serverScript,
  serverEnv,
  cliHomeDir,
  runtimeStatePath,
  stackName,
  envPath,
  children,
  serverProcRef,
  isShuttingDown,
  proxyController = null,
  priorRuntimeServerLaunchSpec = null,
  sourceRuntimeOptions = null,
  sourceRuntimeLaunchSpec = null,
}, {
  preflightDevServerRestartImpl = preflightDevServerRestart,
  killProcessGroupOwnedByStackImpl = killProcessGroupOwnedByStack,
  killSpawnedChildImpl = killProcessTree,
  waitForTcpPortFreeImpl = waitForTcpPortFree,
  waitForPgliteDirLockReleaseImpl = waitForPgliteDirLockRelease,
  pickNextFreeTcpPortImpl = pickNextFreeTcpPort,
  pmSpawnScriptImpl = pmSpawnScript,
  spawnPriorRuntimeServerImpl = async ({ launchSpec, env, options }) => {
    await runServerRuntimeMigration({ serverLaunchSpec: launchSpec, sourceServerDir: serverDir, env, children, isCancellationRequested: isShuttingDown });
    return spawnProc('server', launchSpec.command, Array.isArray(launchSpec.args) ? launchSpec.args : [],
      env, { ...options, cwd: launchSpec.serverDir });
  },
  waitForServerReadyImpl = waitForServerReady,
  listListenPidsImpl = listListenPids,
  listListenPidsWithStatusImpl = listListenPidsWithStatus,
  getProcessGroupIdImpl = getProcessGroupId,
  isPidAliveImpl = isPidAlive,
  recordStackRuntimeServerActivationImpl = recordStackRuntimeServerActivation,
  recordStackRuntimeServerLifecycleImpl = recordStackRuntimeServerLifecycle,
  nowImpl = Date.now,
  monotonicNowImpl = () => performance.now(),
  restartFailurePolicy,
  logger = console,
  sleepImpl = sleepMs,
} = {}) {
  let activeBackendPort = Number(serverBindPort || serverPort);
  let preparedSourceRuntimeLaunchSpec = sourceRuntimeLaunchSpec;
  if (sourceRuntimeLaunchSpec) priorRuntimeServerLaunchSpec = sourceRuntimeLaunchSpec;
  let activeReloadGeneration = null;
  let availabilityRecoveryPromise = null;
  let unresolvedProvisional = null;
  const restartFailureTracker = createServerRestartFailureTracker({ policy: restartFailurePolicy, nowImpl });
  let unexpectedExitHandler = null;
  let observedActiveChild = null;
  let observedActiveExitListener = null;
  const disarmActiveChildExit = (child = observedActiveChild) => {
    if (!child || child !== observedActiveChild) return;
    if (observedActiveExitListener) {
      child.off?.('exit', observedActiveExitListener);
      child.removeListener?.('exit', observedActiveExitListener);
    }
    observedActiveChild = null;
    observedActiveExitListener = null;
  };
  const reportUnexpectedActiveExit = (child, code, signal) => {
    const handler = unexpectedExitHandler;
    if (typeof handler !== 'function' || isShuttingDown?.()) return;
    Promise.resolve(handler({
      child,
      pid: Number(child?.pid) || null,
      code: code ?? child?.exitCode ?? null,
      signal: signal ?? child?.signalCode ?? null,
    })).catch((error) => {
      logger.error?.(`[local] watch: active server exit recovery request failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  const observeActiveChildExit = (child) => {
    disarmActiveChildExit();
    if (!child || typeof unexpectedExitHandler !== 'function') return;
    observedActiveChild = child;
    observedActiveExitListener = (code, signal) => {
      if (observedActiveChild !== child) return;
      observedActiveChild = null;
      observedActiveExitListener = null;
      reportUnexpectedActiveExit(child, code, signal);
    };
    if (hasChildExited(child)) {
      queueMicrotask(() => observedActiveExitListener?.(child.exitCode, child.signalCode));
      return;
    }
    child.once?.('exit', observedActiveExitListener);
  };
  const createReloadPlanForContext = (context = {}) => context.reloadPlans?.server ?? createDevServerReloadPlan({
    dbProvider: getDbProviderFromServerEnv(serverEnv, serverComponentName),
    changedDescriptors: context.changedDescriptors,
    descriptorEvidenceConclusive: context.descriptorEvidenceConclusive,
    generation: context.generation,
  });
  const publishLifecycle = async (transition) => {
    if (!(stackMode && runtimeStatePath)) return null;
    return await recordStackRuntimeServerLifecycleImpl(runtimeStatePath, transition);
  };
  const activeBackendIsProvablyUnavailable = async () => {
    const activeChild = serverProcRef?.current;
    const activePid = Number(activeChild?.pid);
    if (!Number.isInteger(activePid) || activePid <= 1) return false;
    if (!hasChildExited(activeChild) && isPidAliveImpl(activePid)) return false;
    try {
      const observation = await listListenPidsWithStatusImpl(
        proxyController ? activeBackendPort : serverPort,
        { timeoutMs: STACK_LISTENER_OBSERVATION_TIMEOUT_MS },
      );
      return observation?.status === 'ok' && observation.pids.length === 0;
    } catch {
      return false;
    }
  };
  const publishFailureDisposition = async ({ error, plan, retryScheduled, retryAfterMs }) => {
    const failure = error?.serverRestartFailure;
    const annotatedUnavailable = failure?.oldServerStopped === true
      && failure?.serviceRestored !== true
      && failure?.transportCommitted !== true
      && failure?.activationCommitUnknown !== true
      && failure?.kind !== 'cleanup_incomplete'
      && error?.code !== 'ESERVERPROVISIONALCLEANUPINCOMPLETE';
    const observedUnavailable = failure?.serviceRestored !== true
      && failure?.transportCommitted !== true
      && failure?.activationCommitUnknown !== true
      && failure?.kind !== 'cleanup_incomplete'
      && error?.code !== 'ESERVERPROVISIONALCLEANUPINCOMPLETE'
      && await activeBackendIsProvablyUnavailable();
    const unavailable = annotatedUnavailable || observedUnavailable;
    const transition = {
      phase: retryScheduled ? 'retry-scheduled' : unavailable ? 'unavailable' : 'blocked',
      plan,
      ...(retryScheduled ? { retryAfterMs } : {
        disposition: { code: String(failure?.stage ?? failure?.kind ?? error?.code ?? 'restart_failed') },
      }),
    };
    let projectionError = null;
    try {
      await publishLifecycle(transition);
    } catch (caught) {
      projectionError = caught;
    }

    const activationAmbiguous = failure?.activationCommitUnknown === true
      && failure?.activationTargetObserved === 'other';
    if (proxyController && (unavailable || activationAmbiguous)) {
      try {
        await proxyController.enterMaintenance?.(retryScheduled ? {
          retryAfterMs,
          retryable: true,
          message: 'Server reload recovery pending',
        } : {
          retryAfterMs: 0,
          retryable: false,
          message: activationAmbiguous
            ? 'Server activation outcome is unresolved; operator attention is required.'
            : 'Server unavailable; edit or restart the stack.',
        });
      } catch (caught) {
        if (!projectionError) projectionError = caught;
        else projectionError.message += `; proxy maintenance projection failed: ${caught instanceof Error ? caught.message : String(caught)}`;
      }
    }
    if (projectionError) throw projectionError;
    return transition;
  };
  const emitTransitionEvent = (event, details = {}) => {
    try {
      const nowMs = Number(nowImpl?.());
      const monotonicMs = Number(monotonicNowImpl?.());
      const timestamp = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
      const payload = Object.fromEntries(Object.entries({
        event,
        timestamp,
        monotonicMs: Number.isFinite(monotonicMs) ? monotonicMs : null,
        ...details,
      }).filter(([, value]) => value !== null && value !== undefined));
      logger.log(JSON.stringify(payload));
    } catch {
      // Observability must not become lifecycle authority.
    }
  };

  const cleanupSpawnedChild = async (child) => {
    return await cleanupProvisionalServerChild({
      child,
      children,
      stackName,
      envPath,
      killProcessGroupOwnedByStackImpl,
      killSpawnedChildImpl,
    });
  };

  const retainUnresolvedChild = (child, details = {}) => {
    unresolvedProvisional = { child, ...details };
  };

  const spawnServerBackend = async ({
    port,
    recentLineBuffer,
    envOverrides = {},
    reloadPlan,
    purpose = 'replacement',
    launchSource = 'source',
    beforeActivation = null,
  }) => {
    const nextEnv = { ...serverEnv, ...envOverrides, PORT: String(port) };
    applySharedDatabaseSourceEnv({ env: nextEnv });
    const usePriorRuntime = launchSource === 'prior-runtime';
    const capturedLaunch = usePriorRuntime ? priorRuntimeServerLaunchSpec : preparedSourceRuntimeLaunchSpec;
    if (capturedLaunch) Object.assign(nextEnv, capturedLaunch.env);
    if (usePriorRuntime) {
      applyRuntimeServerDatabaseEnv({
        env: nextEnv,
        serverDir: priorRuntimeServerLaunchSpec.serverDir,
      });
      nextEnv.HAPPIER_SQLITE_AUTO_MIGRATE = '0';
    } else if (capturedLaunch) {
      applyRuntimeServerDatabaseEnv({ env: nextEnv, serverDir: capturedLaunch.serverDir });
    }
    if (!capturedLaunch) await assertSharedDatabaseMigrationsApplied({ serverDir, env: nextEnv });
    if (beforeActivation) nextEnv.HAPPIER_SERVER_WAITS_FOR_ACTIVATION = '1';
    let next = null;
    const transition = {
      generation: reloadPlan?.generation,
      mode: reloadPlan?.mode,
      migrationMode: reloadPlan?.migrationMode,
      targetPort: port,
      purpose,
    };
    let migrationStarted = false;
    let migrationCompleted = false;
    const startupDeadline = createServerReadinessDeadline({
      readinessTimeoutMs: resolveServerReadyTimeoutMs({ serverComponentName, env: nextEnv }),
      migrationTimeoutMs: resolveServerMigrationTimeoutMs({ env: nextEnv }),
    });
    if (reloadPlan?.migrationMode === 'skip') emitTransitionEvent('migration_skipped', transition);
    // The port is probed free before the spawn; another process can bind it first.
    const bindConflict = new RegExp(`listen EADDRINUSE: address already in use \\S*:${port}(?!\\d)`);
    let portTaken = false;
    const onLine = (lineEvent) => {
      recentLineBuffer.onLine(lineEvent);
      if (lineEvent?.stream === 'stderr' && bindConflict.test(String(lineEvent.line ?? ''))) portTaken = true;
      const signal = startupDeadline.observeLine(lineEvent);
      if (reloadPlan?.migrationMode === 'skip') return;
      if (signal === 'migration_started' && !migrationStarted) {
        migrationStarted = true;
        emitTransitionEvent('migration_started', transition);
      } else if (signal === 'migration_completed' && migrationStarted && !migrationCompleted) {
        migrationCompleted = true;
        emitTransitionEvent('migration_completed', { ...transition, disposition: 'succeeded' });
      }
    };
    try {
      next = capturedLaunch
        ? await spawnPriorRuntimeServerImpl({
            launchSpec: { ...capturedLaunch, ...(usePriorRuntime || reloadPlan?.migrationMode === 'skip'
              ? { migration: { mode: 'disabled' } } : {}) },
            env: nextEnv,
            options: { onLine, ...(beforeActivation ? { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] } : {}) },
          })
        : await pmSpawnScriptImpl({
            label: 'server',
            dir: serverDir,
            script: serverScript,
            env: nextEnv,
            options: { onLine },
          });
      children.push(next);
      emitTransitionEvent('replacement_spawned', { ...transition, pid: next.pid });
      if (beforeActivation) {
        await waitForServerCodeLoaded(next);
        emitTransitionEvent('replacement_loaded', { ...transition, pid: next.pid });
        await beforeActivation();
        next.send({ type: 'activate' });
      }
      const readyUrl = localServerUrlForPort(port);
      startupDeadline.startReadiness();
      await waitForServerReadyImpl(readyUrl, {
        timeoutMs: resolveServerReadyTimeoutMs({ serverComponentName, env: nextEnv }),
        childProcess: next,
        startupDeadline,
        env: nextEnv,
        cliHomeDir,
      });
      const listenerPid = await assertServerPortOwnedBySpawnedProcessGroup({
        serverPort: port,
        spawnedPid: next.pid,
        listListenPidsImpl,
        listListenPidsWithStatusImpl,
        getProcessGroupIdImpl,
      });
      if (hasChildExited(next)) {
        throw new Error(
          `[local] server process exited after readiness check ` +
            `(pid=${next.pid}, code=${next.exitCode ?? 'null'}, signal=${next.signalCode ?? 'null'})`
        );
      }
      emitTransitionEvent('replacement_ready', { ...transition, pid: next.pid, listenerPid });
      return { child: next, listenerPid };
    } catch (error) {
      if (migrationStarted && !migrationCompleted) {
        emitTransitionEvent('migration_completed', { ...transition, pid: next?.pid, disposition: 'failed' });
      }
      if (next) emitTransitionEvent('replacement_readiness_failed', { ...transition, pid: next.pid });
      const cleanupConfirmed = await cleanupSpawnedChild(next);
      if (next && !cleanupConfirmed) {
        const cleanupError = new Error(
          `[local] provisional server termination was not confirmed after startup failure ` +
            `(pid=${next.pid ?? 'unknown'}, port=${port}): ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
        cleanupError.code = 'ESERVERPROVISIONALCLEANUPINCOMPLETE';
        cleanupError.provisionalChild = next;
        throw cleanupError;
      }
      if (portTaken) {
        const takenError = new Error(`[local] server port ${port} was taken before the server bound it`, { cause: error });
        takenError.code = 'ESERVERBACKENDPORTTAKEN';
        throw takenError;
      }
      throw error;
    }
  };

  const observePortAndDatabaseRelease = async ({ port, pid, scope, reloadPlan }) => {
    const transition = {
      generation: reloadPlan?.generation,
      mode: reloadPlan?.mode,
      currentPort: port,
      purpose: 'replacement',
    };
    let portDisposition = 'inconclusive';
    let databaseDisposition = getDbProviderFromServerEnv(serverEnv, serverComponentName) === 'pglite'
      ? 'pending'
      : 'not_applicable';
    try {
      const availability = await waitForTcpPortFreeImpl(port, { host: '127.0.0.1', timeoutMs: 5_000, intervalMs: 100 });
      portDisposition = availability?.status === 'free' ? 'free' : String(availability?.status ?? 'inconclusive');
      assertTcpPortReleased(availability, { port, pid, scope });
      await waitForProviderDbReleaseIfNeeded(serverEnv, { waitForPgliteDirLockReleaseImpl });
      if (databaseDisposition === 'pending') databaseDisposition = 'released';
      emitTransitionEvent('port_database_release_result', {
        ...transition,
        disposition: 'released',
        portDisposition,
        databaseDisposition,
      });
    } catch (error) {
      if (error?.code === 'ESERVERBACKENDPORTOCCUPIED') portDisposition = 'occupied';
      if (error?.code === 'ESERVERBACKENDPORTRELEASEINCONCLUSIVE') portDisposition = 'inconclusive';
      if (portDisposition === 'free' && databaseDisposition === 'pending') databaseDisposition = 'blocked';
      emitTransitionEvent('port_database_release_result', {
        ...transition,
        disposition: portDisposition === 'occupied'
          ? 'occupied'
          : portDisposition === 'inconclusive'
            ? 'inconclusive'
            : 'blocked',
        portDisposition,
        databaseDisposition,
      });
      throw error;
    }
  };

  const recordProxyBackend = async ({ backendPort, listenerPid, wrapperPid, reloadPlan, drainingPid = null }) => {
    if (!(stackMode && runtimeStatePath)) return;
    await recordStackRuntimeServerActivationImpl(runtimeStatePath, {
      listenerPid,
      wrapperPid,
      stablePort: serverPort,
      backendPort,
      proxyPid: proxyController?.pid,
      drainingPid,
      mode: 'proxy',
      restartMode: reloadPlan.mode,
      reloadGeneration: reloadPlan.generation,
    });
    if (Number.isInteger(reloadPlan.generation) && reloadPlan.generation >= 0) {
      activeReloadGeneration = reloadPlan.generation;
    }
  };

  const recoverUnexpectedExit = async (event = {}) => {
    const recoverySupported = Boolean(
      proxyController
      && serverComponentName === 'happier-server-light'
      && priorRuntimeServerLaunchSpec?.source === 'runtime'
      && String(priorRuntimeServerLaunchSpec?.command ?? '').trim(),
    );
    if (!recoverySupported || isShuttingDown?.()) return { recovered: false, reason: 'unavailable' };
    if (availabilityRecoveryPromise) return await availabilityRecoveryPromise;

    const exitedChild = event?.child ?? serverProcRef?.current;
    if (serverProcRef?.current && serverProcRef.current !== exitedChild && !hasChildExited(serverProcRef.current)) {
      return { recovered: false, reason: 'replacement-active' };
    }

    availabilityRecoveryPromise = (async () => {
      const exitedPid = Number(event?.pid ?? exitedChild?.pid);
      const reloadPlan = {
        mode: 'exclusiveDb',
        migrationMode: 'skip',
        generation: activeReloadGeneration,
        reason: 'prior_runtime_availability_recovery',
      };
      removeChildFromChildren(children, exitedChild);
      await observePortAndDatabaseRelease({
        port: activeBackendPort,
        pid: exitedPid,
        scope: 'exited server backend port',
        reloadPlan,
      });
      const fallbackSearch = planDevServerBackendPortSearch({ env: serverEnv, publicPort: serverPort, previousPort: activeBackendPort });
      const fallbackPort = await pickNextFreeTcpPortImpl(fallbackSearch.startPort, { host: '127.0.0.1', reservedPorts: fallbackSearch.reservedPorts });
      const fallback = await spawnServerBackend({
        port: fallbackPort,
        recentLineBuffer: createRecentLineBuffer(restartFailureTracker.policy.recentLineLimit),
        envOverrides: { HAPPIER_SQLITE_AUTO_MIGRATE: '0' },
        reloadPlan,
        purpose: 'prior-runtime-fallback',
        launchSource: 'prior-runtime',
      });
      await proxyController.flipUpstream?.({ targetPort: fallbackPort });
      serverProcRef.current = fallback.child;
      activeBackendPort = fallbackPort;
      observeActiveChildExit(fallback.child);
      await recordProxyBackend({
        backendPort: fallbackPort,
        listenerPid: fallback.listenerPid,
        wrapperPid: fallback.child.pid,
        reloadPlan,
      });
      logger.warn?.(
        `[local] watch: restored prior runtime after active server exit ` +
          `(pid=${fallback.child.pid}, backendPort=${fallbackPort}); refreshing source in the background.`,
      );
      return { recovered: true, pid: fallback.child.pid, backendPort: fallbackPort };
    })();
    try {
      return await availabilityRecoveryPromise;
    } finally {
      availabilityRecoveryPromise = null;
    }
  };

  const backendDrainTarget = (port) => ({
    targetHost: '127.0.0.1',
    targetPort: Number(port),
  });

  const normalizeDrainTarget = (target) => {
    if (!target) return null;
    const targetPort = Number(target.targetPort ?? target.port);
    if (!Number.isInteger(targetPort) || targetPort <= 0) return null;
    return {
      targetHost: String(target.targetHost ?? target.host ?? '127.0.0.1'),
      targetPort,
    };
  };

  const drainProxyTargets = async (targets, { graceMs = 0 } = {}) => {
    const normalizedTargets = targets
      .map((target) => normalizeDrainTarget(target))
      .filter(Boolean);

    if (typeof proxyController?.drainConnections === 'function') {
      for (const target of normalizedTargets) {
        await proxyController.drainConnections({ ...target, graceMs });
      }
      return;
    }

    if (normalizedTargets.length === 0 && typeof proxyController?.drainOldConnections === 'function') {
      await proxyController.drainOldConnections({ graceMs });
    }
  };

  const flipProxyUpstreamAndDrainTargets = async ({
    targetPort,
    drainTargets,
    graceMs = resolveDevProxyDrainMs(serverEnv),
    transition = {},
  }) => {
    emitTransitionEvent('backend_activation_requested', { targetPort, ...transition });
    await proxyController.flipUpstream?.({ targetPort });
    emitTransitionEvent('backend_activation_acknowledged', { targetPort, ...transition });
    emitTransitionEvent('maintenance_exited', { targetPort, ...transition });
    await drainProxyTargets(drainTargets, { graceMs });
  };

  const restartWithExclusiveDbProxy = async (reloadPlan, context = {}) => {
    const currentServerProc = serverProcRef?.current;
    const pid = Number(currentServerProc?.pid);
    const hasCurrentServer = Number.isFinite(pid) && pid > 1;

    const recentLineBuffer = createRecentLineBuffer(restartFailureTracker.policy.recentLineLimit);
    const oldBackendPort = activeBackendPort;
    const oldBackendTarget = backendDrainTarget(oldBackendPort);
    let oldServerStopped = false;
    let replacement = null;
    let replacementTransportCommitted = false;
    let maintenanceTarget = null;
    let attemptedReplacementTarget = null;

    // From maintenance until the replacement serves, the Home is away.
    const stopIncumbent = async () => {
      const currentPidWasAlive = hasCurrentServer && !hasChildExited(currentServerProc) && isPidAliveImpl(pid);
      const precheckObservationScope = currentPidWasAlive
        ? createListenerOwnershipObservationScope({
            listListenPidsImpl,
            listListenPidsWithStatusImpl,
          })
        : null;
      const currentListenerPid = currentPidWasAlive
        ? await resolveServerPortListenerPidInProcessGroup({
            serverPort: oldBackendPort,
            rootPid: pid,
            listListenPidsImpl,
            listListenPidsWithStatusImpl,
            getProcessGroupIdImpl,
            listenerObservationScope: precheckObservationScope,
          })
        : null;
      const ownsCurrentListener = Number.isFinite(Number(currentListenerPid)) && Number(currentListenerPid) > 1;
      if (
        hasCurrentServer
        && context.allowSupersededActivation !== true
        && typeof context.revalidateGeneration === 'function'
        && !await context.revalidateGeneration()
      ) return false;
      if (!ownsCurrentListener && currentPidWasAlive) {
        const availability = await waitForTcpPortFreeImpl(oldBackendPort, {
          host: '127.0.0.1',
          timeoutMs: 5_000,
          intervalMs: 100,
        });
        const currentPidStillAlive = !hasChildExited(currentServerProc) && isPidAliveImpl(pid);
        if (!currentPidStillAlive && availability?.status !== 'free') {
          assertTcpPortReleased(availability, {
            port: oldBackendPort,
            pid,
            scope: 'server backend port',
          });
        }
        if (currentPidStillAlive || availability?.status !== 'free') {
          throw new Error(
            `[local] watch restart refused: server backend port ${oldBackendPort} is not provably stack-owned.\n` +
              `[local] Fix: run 'hstack stack stop ${stackName}' then re-run.`
          );
        }
        oldServerStopped = true;
      } else if (!ownsCurrentListener) {
        oldServerStopped = true;
      }

      maintenanceTarget = normalizeDrainTarget(await proxyController.enterMaintenance?.({
        retryAfterMs: Math.max(1, resolveDevProxyDrainMs(serverEnv)),
        message: 'Server reload in progress',
      }));
      emitTransitionEvent('maintenance_entered', {
        generation: reloadPlan.generation,
        pid,
        currentPort: oldBackendPort,
        mode: reloadPlan.mode,
        purpose: 'replacement',
      });
      try {
        await publishLifecycle({ phase: 'maintenance', plan: reloadPlan });
      } catch (error) {
        if (hasCurrentServer) {
          await flipProxyUpstreamAndDrainTargets({
            targetPort: oldBackendPort,
            drainTargets: [maintenanceTarget],
            transition: {
              generation: reloadPlan.generation,
              pid,
              mode: reloadPlan.mode,
              purpose: 'maintenance_restore',
            },
          });
        }
        throw error;
      }
      if (
        hasCurrentServer
        && context.allowSupersededActivation !== true
        && typeof context.revalidateGeneration === 'function'
        && !await context.revalidateGeneration()
      ) {
        await flipProxyUpstreamAndDrainTargets({
          targetPort: oldBackendPort,
          drainTargets: [maintenanceTarget],
          transition: {
            generation: reloadPlan.generation,
            pid,
            mode: reloadPlan.mode,
            purpose: 'maintenance_restore',
          },
        });
        return false;
      }
      if (ownsCurrentListener) {
        disarmActiveChildExit(currentServerProc);
        const killResult = await killServerProcessGroupForPlannedReload({
          child: currentServerProc,
          pid,
          terminationPid: Number(currentListenerPid),
          stackName,
          envPath,
          serverEnv,
          killProcessGroupOwnedByStackImpl,
          onTerminationRequested: () => emitTransitionEvent('old_server_shutdown_requested', {
            generation: reloadPlan.generation,
            pid,
            currentPort: oldBackendPort,
            mode: reloadPlan.mode,
            purpose: 'replacement',
          }),
        });
        if (!killResult?.killed) {
          const release = await waitForTcpPortFreeImpl(oldBackendPort, {
            host: '127.0.0.1',
            timeoutMs: 5_000,
            intervalMs: 100,
          });
          const exitedConcurrently = (
            hasChildExited(currentServerProc)
            || !isPidAliveImpl(pid)
          ) && release?.status === 'free';
          if (!exitedConcurrently) {
            observeActiveChildExit(currentServerProc);
            await flipProxyUpstreamAndDrainTargets({
              targetPort: oldBackendPort,
              drainTargets: [maintenanceTarget],
              transition: {
                generation: reloadPlan.generation,
                pid,
                mode: reloadPlan.mode,
                purpose: 'maintenance_restore',
              },
            });
            throw new Error(
              `[local] watch restart refused: server pid ${pid} owns backend port ${oldBackendPort} but could not be stopped safely ` +
                `(reason=${killResult?.reason ?? 'unknown'}).\n` +
                `[local] Fix: run 'hstack stack stop ${stackName}' then re-run.`
            );
          }
        }
        oldServerStopped = true;
        removeChildFromChildren(children, currentServerProc);
        emitTransitionEvent('old_server_exited', {
          generation: reloadPlan.generation,
          pid,
          currentPort: oldBackendPort,
          mode: reloadPlan.mode,
          purpose: 'replacement',
          disposition: 'exited',
        });
      } else {
        emitTransitionEvent('old_server_exited', {
          generation: reloadPlan.generation,
          pid,
          currentPort: oldBackendPort,
          mode: reloadPlan.mode,
          purpose: 'replacement',
          disposition: 'already_exited',
        });
      }
      return true;
    };
    const awaitIncumbentRelease = async () => {
      await observePortAndDatabaseRelease({
        port: oldBackendPort,
        pid: hasCurrentServer ? pid : null,
        scope: hasCurrentServer ? 'server backend port' : 'unavailable server backend port',
        reloadPlan,
      });
    };
    // A Home that loads its code before it takes the database and port lets the incumbent serve
    // meanwhile, and a replacement that cannot load never costs the incumbent.
    const superseded = new Error('[local] watch: reload superseded before the replacement took over');
    const activateAfterLoad = preparedSourceRuntimeLaunchSpec?.loadsBeforeActivation === true && hasCurrentServer
      && !hasChildExited(currentServerProc) && (async () => {
      if (!await stopIncumbent()) throw superseded;
      context.onIncumbentStopped?.();
      await awaitIncumbentRelease();
    });

    if (!activateAfterLoad && !await stopIncumbent()) return false;
    try {
      if (!activateAfterLoad) await awaitIncumbentRelease();
      const replacementSearch = planDevServerBackendPortSearch({ env: serverEnv, publicPort: serverPort, previousPort: oldBackendPort });
      let nextBackendPort = hasCurrentServer
        ? await pickNextFreeTcpPortImpl(replacementSearch.startPort, { host: '127.0.0.1', reservedPorts: replacementSearch.reservedPorts })
        : oldBackendPort;
      for (;;) {
        attemptedReplacementTarget = backendDrainTarget(nextBackendPort);
        try {
          replacement = await spawnServerBackend({
            port: nextBackendPort,
            recentLineBuffer,
            envOverrides: serverReloadMigrationEnv(reloadPlan),
            reloadPlan,
            purpose: 'replacement',
            // A second attempt (port taken) comes after the incumbent is gone.
            ...(activateAfterLoad && !oldServerStopped ? { beforeActivation: activateAfterLoad } : {}),
          });
          break;
        } catch (error) {
          // Same as the trial start: a port taken between probe and bind moves to the next free one.
          if (!hasCurrentServer || error?.code !== 'ESERVERBACKENDPORTTAKEN') throw error;
          logger.warn?.(`[local] watch: ${error.message}; starting the replacement on the next free port.`);
          nextBackendPort = await pickNextFreeTcpPortImpl(nextBackendPort + 1, {
            host: '127.0.0.1',
            reservedPorts: replacementSearch.reservedPorts,
          });
        }
      }
      emitTransitionEvent('backend_activation_requested', {
        generation: reloadPlan.generation,
        pid: replacement.child.pid,
        currentPort: oldBackendPort,
        targetPort: nextBackendPort,
        mode: reloadPlan.mode,
        purpose: 'replacement',
      });
      await proxyController.flipUpstream?.({ targetPort: nextBackendPort });
      emitTransitionEvent('backend_activation_acknowledged', {
        generation: reloadPlan.generation,
        pid: replacement.child.pid,
        currentPort: oldBackendPort,
        targetPort: nextBackendPort,
        mode: reloadPlan.mode,
        purpose: 'replacement',
      });
      emitTransitionEvent('maintenance_exited', {
        generation: reloadPlan.generation,
        pid: replacement.child.pid,
        targetPort: nextBackendPort,
        mode: reloadPlan.mode,
        purpose: 'replacement',
      });
      replacementTransportCommitted = true;
      serverProcRef.current = replacement.child;
      observeActiveChildExit(replacement.child);
      activeBackendPort = nextBackendPort;
      await drainProxyTargets([maintenanceTarget, oldBackendTarget], {
        graceMs: resolveDevProxyDrainMs(serverEnv),
      });
      await recordProxyBackend({
        backendPort: nextBackendPort,
        listenerPid: replacement.listenerPid,
        wrapperPid: replacement.child.pid,
        reloadPlan,
      }).catch((error) => {
        throw annotateServerRestartError(
          error,
          classifyServerRestartFailure({
            error,
            stage: 'post_commit',
            child: replacement.child,
            oldServerStopped,
            transportCommitted: true,
            serviceRestored: true,
            recentLines: recentLineBuffer.snapshot(),
          }),
        );
      });
      logger.log(`[local] watch: server restarted behind proxy (pid=${replacement.child.pid}, backendPort=${nextBackendPort})`);
      return true;
    } catch (error) {
      if (error === superseded) return false;
      if (error?.serverRestartFailure?.serviceRestored === true) throw error;
      let observedUpstream = null;
      if (replacement && !replacementTransportCommitted) {
        try {
          observedUpstream = await proxyController?.getUpstream?.();
          if (Number(observedUpstream?.targetPort) === Number(attemptedReplacementTarget?.targetPort)) {
            replacementTransportCommitted = true;
          }
        } catch {
          observedUpstream = null;
        }
      }
      if (replacement && !replacementTransportCommitted && observedUpstream) {
        const observedTarget = normalizeDrainTarget(observedUpstream);
        const isKnownNonCandidateTarget = [maintenanceTarget, oldBackendTarget]
          .filter(Boolean)
          .some((target) => (
            Number(target.targetPort) === Number(observedTarget?.targetPort)
            && String(target.targetHost ?? '127.0.0.1') === String(observedTarget?.targetHost ?? '127.0.0.1')
          ));
        if (isKnownNonCandidateTarget) {
          const provisionalChild = replacement.child;
          if (!await cleanupSpawnedChild(provisionalChild)) {
            retainUnresolvedChild(provisionalChild, {
              oldServerStopped: true,
              activationCommitUnknown: false,
              cleanupIncomplete: true,
            });
            const cleanupError = new Error(
              `[local] provisional server termination was not confirmed after authoritative non-candidate activation ` +
                `(pid=${provisionalChild?.pid ?? 'unknown'}).`,
              { cause: error },
            );
            cleanupError.code = 'ESERVERPROVISIONALCLEANUPINCOMPLETE';
            throw cleanupError;
          }
          replacement = null;
        }
      }
      if (replacement && replacementTransportCommitted) {
        serverProcRef.current = replacement.child;
        observeActiveChildExit(replacement.child);
        activeBackendPort = Number(attemptedReplacementTarget?.targetPort);
        try {
          await recordProxyBackend({
            backendPort: activeBackendPort,
            listenerPid: replacement.listenerPid,
            wrapperPid: replacement.child.pid,
            reloadPlan,
          });
        } catch (projectionError) {
          error.message += `; failed to record transport-committed replacement: ` +
            `${projectionError instanceof Error ? projectionError.message : String(projectionError)}`;
        }
        throw annotateServerRestartError(
          error,
          classifyServerRestartFailure({
            error,
            stage: 'post_commit',
            child: replacement.child,
            oldServerStopped,
            transportCommitted: true,
            serviceRestored: true,
            recentLines: recentLineBuffer.snapshot(),
          }),
        );
      }
      if (replacement) {
        retainUnresolvedChild(replacement.child, { oldServerStopped: true, activationCommitUnknown: true });
        const annotated = annotateServerRestartError(error, classifyServerRestartFailure({
          error,
          stage: 'activation_commit_unknown',
          child: replacement.child,
          oldServerStopped: true,
          recentLines: recentLineBuffer.snapshot(),
        }));
        annotated.serverRestartFailure.activationCommitUnknown = true;
        annotated.serverRestartFailure.activationTargetObserved = observedUpstream ? 'other' : 'inconclusive';
        delete annotated.reloadRetryAfterMs;
        throw annotated;
      }
      if (
        oldServerStopped &&
        error?.code !== 'ESERVERBACKENDPORTRELEASEINCONCLUSIVE' &&
        error?.code !== 'ESERVERBACKENDPORTOCCUPIED'
      ) {
        await drainProxyTargets([attemptedReplacementTarget], {
          graceMs: resolveDevProxyDrainMs(serverEnv),
        }).catch((drainError) => {
          logger.error(
            `[local] watch: failed to drain the attempted replacement while maintenance remains active: ` +
              `${drainError instanceof Error ? drainError.message : String(drainError)}`
          );
        });
      }
      let priorRuntimeRestored = false;
      if (
        oldServerStopped
        && error?.code !== 'ESERVERBACKENDPORTRELEASEINCONCLUSIVE'
        && error?.code !== 'ESERVERBACKENDPORTOCCUPIED'
      ) {
        try {
          const recovery = await recoverUnexpectedExit({
            child: currentServerProc,
            pid,
            code: currentServerProc?.exitCode,
            signal: currentServerProc?.signalCode,
          });
          priorRuntimeRestored = recovery?.recovered === true;
          if (priorRuntimeRestored) {
            await drainProxyTargets([maintenanceTarget, attemptedReplacementTarget], {
              graceMs: resolveDevProxyDrainMs(serverEnv),
            });
          }
        } catch (recoveryError) {
          logger.error?.(
            `[local] watch: prior-runtime recovery after replacement failure was unavailable: ` +
              `${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`,
          );
        }
      }
      if (oldServerStopped) requestSafePostStopRetry(error);
      throw annotateServerRestartError(
        error,
        classifyServerRestartFailure({
          error,
          stage: oldServerStopped ? 'readiness' : 'restart',
          child: replacement?.child ?? null,
          oldServerStopped,
          serviceRestored: priorRuntimeRestored,
          recentLines: recentLineBuffer.snapshot(),
        }),
      );
    }
  };

  const restartDirect = async (reloadPlan, context = {}) => {
    const currentServerProc = serverProcRef?.current;
    const pid = Number(currentServerProc?.pid);
    const recentLineBuffer = createRecentLineBuffer(restartFailureTracker.policy.recentLineLimit);
    if (!Number.isFinite(pid) || pid <= 1) {
      let next = null;
      try {
        await observePortAndDatabaseRelease({
          port: serverPort,
          pid: null,
          scope: 'unavailable server port',
          reloadPlan,
        });
        next = await spawnServerBackend({
          port: serverPort,
          recentLineBuffer,
          envOverrides: serverReloadMigrationEnv(reloadPlan),
          reloadPlan,
          purpose: 'initial-recovery',
        });
        serverProcRef.current = next.child;
        observeActiveChildExit(next.child);
        if (stackMode && runtimeStatePath) {
          await recordStackRuntimeServerActivationImpl(runtimeStatePath, {
            listenerPid: next.listenerPid,
            wrapperPid: next.child.pid,
            stablePort: serverPort,
            mode: 'direct',
            restartMode: reloadPlan.mode,
            reloadGeneration: reloadPlan.generation,
            clearProxyState: true,
          }).catch((error) => {
            throw annotateServerRestartError(
              error,
              classifyServerRestartFailure({
                error,
                stage: 'post_commit',
                child: next.child,
                oldServerStopped: false,
                serviceRestored: true,
                directReplacementActive: true,
                recentLines: recentLineBuffer.snapshot(),
              }),
            );
          });
        }
        logger.log(`[local] watch: server started after unavailable admission (pid=${next.child.pid}, port=${serverPort})`);
        return true;
      } catch (error) {
        if (error?.serverRestartFailure?.serviceRestored === true) throw error;
        throw annotateServerRestartError(
          error,
          classifyServerRestartFailure({
            error,
            stage: 'spawn',
            child: next?.child ?? null,
            oldServerStopped: false,
            recentLines: recentLineBuffer.snapshot(),
          }),
        );
      }
    }

    let oldServerStopped = false;
    const currentPidWasAlive = !hasChildExited(currentServerProc) && isPidAliveImpl(pid);
    const precheckObservationScope = currentPidWasAlive
      ? createListenerOwnershipObservationScope({
          listListenPidsImpl,
          listListenPidsWithStatusImpl,
        })
      : null;
    const currentListenerPid = currentPidWasAlive
      ? await resolveServerPortListenerPidInProcessGroup({
          serverPort,
          rootPid: pid,
          listListenPidsImpl,
          listListenPidsWithStatusImpl,
          getProcessGroupIdImpl,
          listenerObservationScope: precheckObservationScope,
        })
      : null;
    const ownsCurrentListener = Number.isFinite(Number(currentListenerPid)) && Number(currentListenerPid) > 1;
    if (
      context.allowSupersededActivation !== true
      && typeof context.revalidateGeneration === 'function'
      && !await context.revalidateGeneration()
    ) return false;
    if (ownsCurrentListener) {
      disarmActiveChildExit(currentServerProc);
      const killResult = await killServerProcessGroupForPlannedReload({
        child: currentServerProc,
        pid,
        terminationPid: Number(currentListenerPid),
        stackName,
        envPath,
        serverEnv,
        killProcessGroupOwnedByStackImpl,
        onTerminationRequested: () => emitTransitionEvent('old_server_shutdown_requested', {
          generation: reloadPlan.generation,
          pid,
          currentPort: serverPort,
          mode: reloadPlan.mode,
          purpose: 'replacement',
        }),
      });
      if (!killResult?.killed) {
        observeActiveChildExit(currentServerProc);
        throw new Error(
          `[local] watch restart refused: server pid ${pid} owns port ${serverPort} but could not be stopped safely.\n` +
            `[local] Fix: run 'hstack stack stop ${stackName}' then re-run.`
        );
      }
      oldServerStopped = true;
      removeChildFromChildren(children, currentServerProc);
      emitTransitionEvent('old_server_exited', {
        generation: reloadPlan.generation,
        pid,
        currentPort: serverPort,
        mode: reloadPlan.mode,
        purpose: 'replacement',
        disposition: 'exited',
      });
    } else if (currentPidWasAlive) {
      const availability = await waitForTcpPortFreeImpl(serverPort, {
        host: '127.0.0.1',
        timeoutMs: 5_000,
        intervalMs: 100,
      });
      const currentPidStillAlive = !hasChildExited(currentServerProc) && isPidAliveImpl(pid);
      if (!currentPidStillAlive && availability?.status !== 'free') {
        assertTcpPortReleased(availability, {
          port: serverPort,
          pid,
          scope: 'server port',
        });
      }
      if (currentPidStillAlive || availability?.status !== 'free') {
        throw new Error(
          `[local] watch restart refused: server port ${serverPort} is occupied and the running PID does not own it.\n` +
            `[local] Fix: run 'hstack stack stop ${stackName}' then re-run.`
        );
      }
      oldServerStopped = true;
      emitTransitionEvent('old_server_exited', {
        generation: reloadPlan.generation,
        pid,
        currentPort: serverPort,
        mode: reloadPlan.mode,
        purpose: 'replacement',
        disposition: 'already_exited',
      });
    } else {
      oldServerStopped = true;
      emitTransitionEvent('old_server_exited', {
        generation: reloadPlan.generation,
        pid,
        currentPort: serverPort,
        mode: reloadPlan.mode,
        purpose: 'replacement',
        disposition: 'already_exited',
      });
    }
    try {
      await observePortAndDatabaseRelease({
        port: serverPort,
        pid,
        scope: 'server port',
        reloadPlan,
      });
    } catch (error) {
      if (oldServerStopped) requestSafePostStopRetry(error);
      throw annotateServerRestartError(
        error,
        classifyServerRestartFailure({ error, stage: 'post-stop', child: null, oldServerStopped, recentLines: recentLineBuffer.snapshot() }),
      );
    }
    let next = null;
    try {
      next = await spawnServerBackend({
        port: serverPort,
        recentLineBuffer,
        envOverrides: serverReloadMigrationEnv(reloadPlan),
        reloadPlan,
        purpose: 'replacement',
      });
      serverProcRef.current = next.child;
      observeActiveChildExit(next.child);
      if (stackMode && runtimeStatePath) {
        await recordStackRuntimeServerActivationImpl(runtimeStatePath, {
          listenerPid: next.listenerPid,
          wrapperPid: next.child.pid,
          stablePort: serverPort,
          mode: 'direct',
          restartMode: reloadPlan.mode,
          reloadGeneration: reloadPlan.generation,
          clearProxyState: true,
        }).catch((error) => {
          throw annotateServerRestartError(
            error,
            classifyServerRestartFailure({
              error,
              stage: 'post_commit',
              child: next.child,
              oldServerStopped,
              serviceRestored: true,
              directReplacementActive: true,
              recentLines: recentLineBuffer.snapshot(),
            }),
          );
        });
      }
      logger.log(`[local] watch: server restarted (pid=${next.child.pid}, port=${serverPort})`);
      return true;
    } catch (error) {
      if (error?.serverRestartFailure?.serviceRestored === true) throw error;
      if (oldServerStopped) requestSafePostStopRetry(error);
      throw annotateServerRestartError(
        error,
        classifyServerRestartFailure({ error, stage: 'readiness', child: next?.child ?? null, oldServerStopped, recentLines: recentLineBuffer.snapshot() }),
      );
    }
  };

  const restartOnce = async (reloadPlan, context = {}) => {
    if (unresolvedProvisional?.child) {
      if (hasChildExited(unresolvedProvisional.child)) {
        removeChildFromChildren(children, unresolvedProvisional.child);
        unresolvedProvisional = null;
      } else {
        const error = new Error(
          `[local] watch restart refused: provisional server activation remains unresolved ` +
            `(pid=${unresolvedProvisional.child.pid ?? 'unknown'}); no competing server will be started.`,
        );
        error.code = 'ESERVERPROVISIONALCLEANUPINCOMPLETE';
        error.provisionalChild = unresolvedProvisional.child;
        const annotated = annotateServerRestartError(error, classifyServerRestartFailure({
          error,
          stage: 'cleanup_incomplete',
          child: unresolvedProvisional.child,
          oldServerStopped: unresolvedProvisional.oldServerStopped,
          recentLines: [],
        }));
        annotated.serverRestartFailure.activationCommitUnknown = true;
        throw annotated;
      }
    }
    if (proxyController) return await restartWithExclusiveDbProxy(reloadPlan, context);
    return await restartDirect(reloadPlan, context);
  };

  return {
    target: 'server',
    async needsExplicitReload() {
      if (!enabled || isShuttingDown?.() || !isDirectSourceRuntimeMode(serverEnv)) return false;
      const rendererPrep = publicRendererPrepPath(serverDir);
      if (!existsSync(rendererPrep)) return false;
      // The process retains its loaded renderer modules. Let explicit refresh load new ones.
      return await import(pathToFileURL(rendererPrep).href)
        .then(async ({ publicRendererAssetsAreCurrent }) => !await publicRendererAssetsAreCurrent(serverDir))
        .catch(() => true); // Preflight reports the actual preparation error.
    },
    async recoverUnexpectedExit(event) {
      return await recoverUnexpectedExit(event);
    },
    setUnexpectedExitHandler(handler) {
      disarmActiveChildExit();
      unexpectedExitHandler = typeof handler === 'function' ? handler : null;
      if (unexpectedExitHandler) observeActiveChildExit(serverProcRef?.current);
    },
    createPlan(context = {}) {
      return createReloadPlanForContext(context);
    },
    emitTransitionEvent(event, details) {
      emitTransitionEvent(event, details);
    },
    async publishLifecycle(transition) {
      return await publishLifecycle(transition);
    },
    async publishFailureDisposition(disposition) {
      return await publishFailureDisposition(disposition);
    },
    getBackoffRemainingMs() {
      return restartFailureTracker.getBackoffRemainingMs();
    },
    async recoverBuildFailure(error) {
      if (!enabled || isShuttingDown?.() || error?.signal || error?.name === 'AbortError'
        || error?.code !== 'BUILD_INPUTS_CHANGED'
        || !await hasUsableWorkspaceLastGreen(serverDir)) return null;
      const activeServer = serverProcRef?.current;
      return {
        ok: true,
        retainedBuildError: error,
        ...(!activeServer || hasChildExited(activeServer)
          ? { allowSupersededActivation: true }
          : {}),
      };
    },
    async build(context = {}) {
      if (!enabled || isShuttingDown?.()) return { skipped: true };
      const running = serverProcRef?.current;
      if (running && !hasChildExited(running) && !context.forced && !context.changedDescriptors?.includes('server:prisma')
        && !await directSourceEditsReach(priorRuntimeServerLaunchSpec, context.readChangedFiles)) {
        logger.log('[local] watch: the running server does not run the changed source; skipping restart.');
        return { ok: true, skipped: true, runsCheckout: true, reason: 'server-does-not-run-changed-source' };
      }
      const reloadPlan = createReloadPlanForContext(context);
      const transition = {
        generation: reloadPlan.generation,
        mode: reloadPlan.mode,
        migrationMode: reloadPlan.migrationMode,
        purpose: 'replacement',
      };
      emitTransitionEvent('preflight_started', transition);
      try {
        if (running && !hasChildExited(running) && sourceRuntimeOptions && isDirectSourceRuntimeMode(serverEnv)) {
          await refuseUndefinedServerNames({ repoDir: sourceRuntimeOptions.repoDir, stackName, env: serverEnv,
            signal: sourceRuntimeOptions.signal, logger });
        }
        const prepared = await preflightDevServerRestartImpl({
          serverDir,
          serverComponentName,
          serverEnv,
          ...(sourceRuntimeOptions ? { sourceRuntimeOptions: { ...sourceRuntimeOptions,
            ...(context.sourceRevision ? { sourceRevision: context.sourceRevision } : {}) } } : {}),
          reloadMigrationMode: reloadPlan.migrationMode,
          consoleImpl: logger,
          logger,
        });
        if (prepared?.sourceRuntimeLaunchSpec) preparedSourceRuntimeLaunchSpec = prepared.sourceRuntimeLaunchSpec;
        emitTransitionEvent('preflight_completed', { ...transition, disposition: 'succeeded' });
        const activeServer = serverProcRef?.current;
        // A change outside the server graph prepares the generation already serving.
        const servingIdentity = priorRuntimeServerLaunchSpec?.identity;
        if (servingIdentity && prepared?.sourceRuntimeLaunchSpec?.identity === servingIdentity
          && activeServer && !hasChildExited(activeServer)) {
          logger.log(`[local] watch: the running server already serves source generation ${servingIdentity}; skipping restart.`);
          return { ok: true, skipped: true, reason: 'server-source-already-active' };
        }
        return {
          ok: true,
          ...(preparedSourceRuntimeLaunchSpec?.loadedSource ? { runsCheckout: true } : {}),
          ...(!activeServer || hasChildExited(activeServer)
            ? { allowSupersededActivation: true }
            : {}),
        };
      } catch (error) {
        emitTransitionEvent('preflight_completed', { ...transition, disposition: 'failed' });
        throw error;
      }
    },
    async restart(context = {}) {
      if (!enabled || isShuttingDown?.()) return { skipped: true };
      const backoffRemainingMs = restartFailureTracker.getBackoffRemainingMs();
      if (backoffRemainingMs > 0) {
        logger.error(
          `[local] watch: server restart suppressed; backing off for ${backoffRemainingMs}ms after repeated startup failures.`
        );
        return {
          skipped: true,
          reason: 'backoff',
          retryAfterMs: Math.ceil(backoffRemainingMs) + 1,
        };
      }
      const reloadPlan = createReloadPlanForContext(context);
      try {
        await publishLifecycle({ phase: 'replacing', plan: reloadPlan });
        const restarted = await restartOnce(reloadPlan, context);
        if (restarted) {
          restartFailureTracker.reset();
          if (preparedSourceRuntimeLaunchSpec) {
            priorRuntimeServerLaunchSpec = preparedSourceRuntimeLaunchSpec;
            await preparedSourceRuntimeLaunchSpec.activate?.().catch(error => {
              logger.error(`[local] server replaced; source selection publication failed (${error.code ?? error.name})`);
            });
            logger.log(`[local] server: source generation ${preparedSourceRuntimeLaunchSpec.identity} activated (pid=${serverProcRef.current.pid}) ${formatSourceCaptureIdentity(preparedSourceRuntimeLaunchSpec.sourceCapture)}`);
            // Direct mode publishes no source generation, so there is none to clean up after.
            if (sourceRuntimeOptions && !isDirectSourceRuntimeMode(serverEnv)) {
              const { retainAfterSourcePublication } = await import('../../build/build_source_runtime.mjs');
              await retainAfterSourcePublication(sourceRuntimeOptions);
            }
          }
        }
        return { restarted };
      } catch (error) {
        requestTransientListenerDiscoveryRetry(error);
        const failure = error?.serverRestartFailure;
        if (failure?.serviceRestored === true) {
          logger.error(
            `[local] watch: server replacement remains active, but restart completion could not be published ` +
              `(will retry on next change).`
          );
        } else if (failure?.oldServerStopped) {
          logger.error(
            `[local] watch: server restart failed after stopping the previous process; ` +
              `no server is running on port ${serverPort} (will retry on next change).`
          );
        } else {
          logger.error('[local] watch: server restart failed; keeping existing process as-is (will retry on next change).');
        }
        const recentOutput = formatRecentServerOutput(failure?.recentLines);
        if (recentOutput) logger.error(recentOutput);
        const backoff = restartFailureTracker.record(failure);
        if (backoff.thresholdReached) {
          logger.error(
            `[local] watch: server failed to start ${backoff.count} times within ` +
              `${restartFailureTracker.policy.windowMs}ms; backing off for ${backoff.backoffMs}ms.`
          );
        }
        throw error;
      }
    },
  };
}
