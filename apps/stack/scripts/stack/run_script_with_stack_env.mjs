import { readRunningStackIdentityDaemons, restartStackIdentityDaemons } from './identity_daemon_reload.mjs';
import { spawnChildWithLauncherLifeline } from '../utils/execution_host/foreground_child.mjs';
import { open } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { buildConfigureServerLinks } from '@happier-dev/cli-common/links';
import { withWorkspaceBundleLock } from '../../../../packages/cli-common/workspaceBundleLock.mjs';

import { checkDaemonStatePingAware } from '../daemon.mjs';
import { findExistingStackCredentialPath } from '../utils/auth/credentials_paths.mjs';
import {
  daemonStartGate,
  isAuthFlowEnabled,
  resolveStackDaemonStartRequested,
} from '../utils/auth/daemon_gate.mjs';
import { ensureDir } from '../utils/fs/ops.mjs';
import { readLastLines } from '../utils/fs/tail.mjs';
import { isTcpPortFree, pickNextFreeTcpPort } from '../utils/net/ports.mjs';
import { readStackPortAllocations, selectStackServicePort } from '../utils/stack/runtime_ports.mjs';
export { selectStackServicePort as allocateFreshEphemeralServerPort } from '../utils/stack/runtime_ports.mjs';
import { getComponentDir, getRepoDir, resolveStackEnvPath } from '../utils/paths/paths.mjs';
import { resolveLocalhostHost } from '../utils/paths/localhost_host.mjs';
import { killProcessTree, redactFailureDiagnostic, run, runCaptureResult } from '../utils/proc/proc.mjs';
import { createWorkspaceBuildWaitNotifier } from '../utils/proc/workspaceBuildWaitNotifier.mjs';
import {
  DEFAULT_CLI_DIST_BUILD_LOCK_TIMEOUT_MS,
  observeCliDistBuildLock,
  resolveCliDistBuildLockPath,
} from '../utils/proc/cliDistBuildLock.mjs';
import { coercePort } from '../utils/server/port.mjs';
import { resolveStackServerEndpoint } from '../utils/server/urls.mjs';
import { getServerComponentName, waitForServerReady } from '../utils/server/server.mjs';
import { resolveStackOwnedListenPid } from '../utils/server/listener_ownership.mjs';
import { parseArgs } from '../utils/cli/args.mjs';
import { isDevServerRequested, resolveDevServerConnection } from '../utils/dev/resolveDevServerConnection.mjs';
import { getCliHomeDirFromEnvOrDefault } from '../utils/stack/dirs.mjs';
import { pruneStackRunnerLogs } from '../utils/stack/runner_log_retention.mjs';
import { resolveVerifiedStackServerEndpoint, resolveVerifiedStackUiEndpoint } from '../utils/stack/verified_endpoints.mjs';
import { resolveExpoTailscaleEnabled } from '../utils/dev/expo_dev_tailscale.mjs';
import {
  finalizeStackRuntimeOwnerShutdown,
  getStackRuntimeProcessInstanceFingerprint,
  getStackRuntimeProcessEntries,
  getStackRuntimeStatePath,
  isPidAlive,
  isStackRuntimeProcessTrusted,
  readStackRuntimeStateFile,
  waitForStackRuntimeDependencies,
  withStackRuntimeStartClaim,
} from '../utils/stack/runtime_state.mjs';
import { normalizeStackRuntimeOwnerStartedAt } from '../utils/stack/runtime_owner_incarnation.mjs';
import { listAllStackNames } from '../utils/stack/stacks.mjs';
import { completeInterruptedStackStopBeforeStart, createStackRuntimeCleanupIncompleteError, retireStackQaBrowsersAfterStop, stopStackWithEnv } from '../utils/stack/stop.mjs';
import { openUrlInBrowser } from '../utils/ui/browser.mjs';

import { collectReservedStackPorts, getDefaultPortStart } from './port_reservation.mjs';
import { withStackEnv } from './stack_environment.mjs';
import { readBackgroundServicePublication } from './background_server_publication.mjs';
import { parseSourceReloadRefusalLine } from '../runtime/shared/source_reload_refusal.mjs';
import { failureLine } from '../utils/proc/childErrorLine.mjs';
import { spawnBackgroundStackRunner } from './background_runner.mjs';
import { resolveStackRuntimeLaunchContext } from '../runtime/launch/resolveStackRuntimeLaunchContext.mjs';
import { prepareSourceRuntimeReload, resolveSourceRuntimeReloadArguments } from '../runtime/launch/prepareSourceRuntimeReload.mjs';
import { beginPendingSourceStart, isSourceRestartAwaitingReadiness, readPendingSourceRestart, SOURCE_START_SUPERSEDED_MARKER, supersededError } from '../runtime/shared/pending_source_start.mjs';
import { isRepoStackIdentityName } from '../utils/stack/repo_stack_identity.mjs';
import { isCommittedSourceMode } from '../runtime/shared/runtime_mode.mjs';
import { resolveRuntimeBuildAuthority } from '../runtime/shared/runtime_build_authority.mjs';
import { recordSourceSelectionRollback, restoreSourceSelectionRollback, settleSourceSelectionRollback } from '../runtime/shared/source_selection_rollback.mjs';
import { isBorrowedExpoConsumer, projectBorrowedExpoWebappEnv, resolveSourceQaUiMode } from '../runtime/shared/borrowed_expo.mjs';
import { resolveRuntimeRemoteServiceObservation } from '../utils/tui/runtime_placement_summary.mjs';
import { loadDevTargetsConfig, resolveDevTargetExecutionPolicy } from '../utils/dev_targets/config.mjs';
import { resolveControlledRuntimePlacement, resolveDevTargetServicePlans } from '../utils/dev_targets/service_placement.mjs';
import { ensureDevTargetSyncProject, flushDevTargetSync, runDevTargetControlProcess } from '../utils/dev_targets/sync_project.mjs';
import { repairRecoverableDevTargetSyncConflicts } from '../utils/dev_targets/sync_service.mjs';

const DEFAULT_BACKGROUND_READY_TIMEOUT_MS = 600_000;

/** The start's readiness budget: how long a started Stack may take to answer once preparation settled.
 * `--verify` runs its post-start probes inside the same budget. */
export function resolveBackgroundReadyTimeoutMs(env = process.env) {
  const configured = Number(String(env.HAPPIER_STACK_STACK_BACKGROUND_READY_TIMEOUT_MS ?? '').trim());
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_BACKGROUND_READY_TIMEOUT_MS;
}


const STACK_START_RETIRED = 'ESTACKSTARTRETIRED';

function createStackStartRetiredError() {
  return Object.assign(new Error('[stack] start retired by an explicit stack stop before readiness'), {
    code: STACK_START_RETIRED,
  });
}

async function readBackgroundRunnerFailure(error, { logPath, sourceSnapshot, env }) {
  // Keep the original outcome on its own line before attaching a runner tail.
  console.error(`[stack] readiness failed${error?.code ? ` reason=${error.code}` : ''}${error?.phase ? ` phase=${error.phase}` : ''}`);
  console.error(`[stack] readiness error: ${
    redactFailureDiagnostic(error instanceof Error ? error.message : String(error), env)
  }`);
  try {
    const tail = await readLastLines(logPath, 160);
    // A background runner writes its terminal result to its own log. Restore
    // the typed refusal before the CLI emits it across the worker transport.
    if (sourceSnapshot && tail) {
      const lines = tail.split(/\r?\n/);
      if (lines.includes(SOURCE_START_SUPERSEDED_MARKER)) return supersededError();
      // Stop clears the runtime stop request once teardown finishes. The
      // launched runner's own log keeps the receipt, including placed runners
      // whose supervisor forwards the shutdown request with a target prefix.
      if (lines.some(line => /^(?:\[remote:[^\]]+\] )?\[local\] shutdown request: requestedBy=stack stop reason=explicit stack stop(?: \([^()]+\))?(?: preserveDaemon=true)? requestedAt=\d{4}-\d{2}-\d{2}T\S+Z$/.test(line))) {
        return createStackStartRetiredError();
      }
      const refusal = lines.map(line => parseSourceReloadRefusalLine(line, env)).findLast(Boolean);
      if (refusal) Object.assign(error, refusal);
    }
    if (tail && error instanceof Error) error.message = `${error.message}\n\n[stack] last runner log lines:\n${tail}`;
  } catch {
    // Diagnostic I/O must not replace the runner's original failure.
  }
  return error;
}

function createStackReadinessPendingError(message) {
  const error = new Error(message);
  error.code = 'ESTACKREADINESSPENDING';
  return error;
}

const DAEMON_STOPPED_NOT_RESTARTED = 'daemon_stopped_not_restarted';

export function shouldPreserveBackgroundRunnerAfterReadinessFailure(
  error,
  { runnerAlive = false } = {},
) {
  return error?.code === 'ESTACKREADINESSPENDING' && runnerAlive === true;
}

export function shouldAttachToLiveBackgroundRuntime({
  background = false,
  wantsRestart = false,
  existingRuntimeStatus = null,
} = {}) {
  return Boolean(background && !wantsRestart && existingRuntimeStatus?.ownerRunning === true);
}

function shouldAwaitRequestedDaemonForBackgroundStart({
  stackName,
  daemonRequested,
  env = {},
  internalServerUrl = '',
  runtimeState = null,
  serverReadiness = null,
} = {}) {
  if (!daemonRequested) return false;
  // A separate native host must publish its connection before login can use
  // it. Its sign-in requirement settles readiness without a running daemon.
  if (resolveRuntimeRemoteServiceObservation(runtimeState, 'daemon').target) return true;
  if (serverReadiness?.status === 'sign-in-required' || isAuthFlowEnabled(env)) return false;
  const stackBaseDir = resolveStackEnvPath(stackName, env).baseDir;
  const cliHomeDir = getCliHomeDirFromEnvOrDefault({ stackBaseDir, env });
  return daemonStartGate({ env, cliHomeDir, serverUrl: internalServerUrl }).ok;
}

// The child may have ended while its start was being recorded. Its 'exit' event is gone then.
function onChildEnd(child, onExit, onError) {
  if (child.exitCode != null || child.signalCode != null) return onExit(child.exitCode, child.signalCode);
  child.once('exit', onExit);
  child.once('error', onError);
}

async function waitForCanonicalServerReadiness(baseUrl, options = {}) {
  try {
    return await waitForServerReady(baseUrl, options);
  } catch (error) {
    // Preserve the background launcher's existing pending result for an
    // exhausted readiness budget; identity refusals stay terminal.
    if (error?.message === `Timed out waiting for server at ${baseUrl}`) {
      throw createStackReadinessPendingError(error.message);
    }
    throw error;
  }
}

function isSourceDaemonPreparationActive({ env = {} } = {}) {
  const repoDir = String(env.HAPPIER_STACK_REPO_DIR ?? '').trim();
  if (!repoDir) return { active: false, ownerId: null };
  return observeCliDistBuildLock(resolveCliDistBuildLockPath(repoDir), {
    staleAfterMs: DEFAULT_CLI_DIST_BUILD_LOCK_TIMEOUT_MS,
  });
}

export async function waitForBackgroundStackReadiness({
  stackName,
  scriptPath,
  args = [],
  env,
  runtimeStatePath,
  expectedRuntimeState = null,
  internalServerUrl,
  expectedDaemonDistClosureFingerprint = null,
  sourceDaemonLaunchAttempt = null,
  stoppedDaemonForRestart = false,
  timeoutMs = DEFAULT_BACKGROUND_READY_TIMEOUT_MS,
  checkDaemonStateImpl = checkDaemonStatePingAware,
  isRunnerAlive = null,
  waitForServerReadyImpl = waitForCanonicalServerReadiness,
  isDaemonPreparationActiveImpl = isSourceDaemonPreparationActive,
} = {}) {
  const readyTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Number(timeoutMs)
    : DEFAULT_BACKGROUND_READY_TIMEOUT_MS;
  const readinessServerUrl = resolveBackgroundReadinessServerUrl({
    scriptPath,
    args,
    env,
    localServerUrl: internalServerUrl,
  });
  const serverReadyDeadline = Date.now() + readyTimeoutMs;
  const stackBaseDir = resolveStackEnvPath(stackName, env).baseDir;
  const cliHomeDir = getCliHomeDirFromEnvOrDefault({ stackBaseDir, env });
  const withoutDaemon = readiness => stoppedDaemonForRestart
    ? { ...readiness, daemonRestart: DAEMON_STOPPED_NOT_RESTARTED } : readiness;
  const serverConnection = scriptPath === 'dev.mjs' || scriptPath === 'run.mjs'
    ? resolveDevServerConnection({ ...parseArgs(args), env, resolvedLocalUrls: {
      internalServerUrl: readinessServerUrl, publicServerUrl: readinessServerUrl,
      defaultPublicUrl: readinessServerUrl,
    } })
    : { startServer: true };
  const daemonRequested = (scriptPath === 'dev.mjs' || scriptPath === 'run.mjs')
    && resolveStackDaemonStartRequested({ env, noDaemon: args.includes('--no-daemon') });
  const externalServer = !serverConnection.startServer;
  // An external Home can already answer before the runner has admitted the
  // launch and published the daemon's placement with its server connection.
  let serverPublished = !expectedRuntimeState || (externalServer && !daemonRequested);
  let serverReadiness;
  if (serverPublished) {
    serverReadiness = await waitForServerReadyImpl(readinessServerUrl, {
      timeoutMs: readyTimeoutMs, intervalMs: 300, env, cliHomeDir,
    });
    if (!shouldAwaitRequestedDaemonForBackgroundStart({
      stackName, daemonRequested, env, internalServerUrl: readinessServerUrl,
      runtimeState: daemonRequested ? await readStackRuntimeStateFile(runtimeStatePath) : null,
      serverReadiness,
    })) return withoutDaemon(serverReadiness);
  }

  // Build admission owns preparation's lifetime. Only begin the daemon
  // publication window after preparation settles; its lock acquisition
  // timeout is not a deadline for an admitted build.
  let daemonReadyStartedAt = Date.now();
  let preparationObserved = false;
  let preparationCompleted = false;
  const expectedFingerprint = String(expectedDaemonDistClosureFingerprint ?? '').trim().toLowerCase();
  const observesSourcePreparation = !expectedFingerprint;
  // Runtime-backed launches bring an immutable expected fingerprint. Source launches instead
  // correlate the authenticated daemon process incarnation with this runner's
  // runtime publication, and a true restart must retire the captured incumbent incarnation.
  const sourceLaunchAdmission =
    observesSourcePreparation && sourceDaemonLaunchAttempt && typeof sourceDaemonLaunchAttempt === 'object'
      ? {
          ownerPid: Number(sourceDaemonLaunchAttempt.ownerPid),
          ownerStartedAt: normalizeStackRuntimeOwnerStartedAt(sourceDaemonLaunchAttempt.ownerStartedAt),
          incumbentDaemonPid: Number(sourceDaemonLaunchAttempt.incumbentDaemonPid),
          incumbentDaemonProcessInstanceFingerprint:
            String(sourceDaemonLaunchAttempt.incumbentDaemonProcessInstanceFingerprint ?? '').trim(),
        }
      : null;
  const sourceOwnerAuthenticated = runtime => {
    if (!sourceLaunchAdmission) return true;
    const admittedAt = Date.parse(String(sourceLaunchAdmission.ownerStartedAt ?? ''));
    const startedAt = Date.parse(String(normalizeStackRuntimeOwnerStartedAt(runtime?.startedAt) ?? ''));
    return Number.isFinite(sourceLaunchAdmission.ownerPid) && sourceLaunchAdmission.ownerPid > 1
      && Number(runtime?.ownerPid) === sourceLaunchAdmission.ownerPid
      && Number.isFinite(admittedAt) && Number.isFinite(startedAt) && startedAt >= admittedAt;
  };
  let lastObservation = null;
  while (true) {
    if (typeof isRunnerAlive === 'function' && !isRunnerAlive()) {
      const awaiting = serverPublished ? 'requested daemon readiness' : externalServer ? 'runtime placement' : 'server ownership';
      throw new Error(`[stack] ${stackName}: runner exited before ${awaiting} was published.`);
    }

    const now = Date.now();
    let runtimeState = await readStackRuntimeStateFile(runtimeStatePath);
    if (runtimeState?.stopRequest?.requestedBy === 'stack stop'
      && runtimeState.ownerPid === expectedRuntimeState?.ownerPid
      && normalizeStackRuntimeOwnerStartedAt(runtimeState.startedAt) === normalizeStackRuntimeOwnerStartedAt(expectedRuntimeState.startedAt)) {
      throw createStackStartRetiredError();
    }
    if (!serverPublished) {
      // The native supervisor owns remote authentication and loaded identity.
      // Consume that publication instead of probing with the controller's home.
      const publication = readBackgroundServicePublication(runtimeState, expectedRuntimeState, 'server', { externalServer });
      if (publication.status === 'failed') throw publication.error;
      if (publication.status === 'pending') {
        const remainingMs = observesSourcePreparation
          && resolveRuntimeRemoteServiceObservation(runtimeState, 'server').status === 'starting'
          ? readyTimeoutMs : serverReadyDeadline - Date.now();
        if (remainingMs <= 0) throw createStackReadinessPendingError(
          `[stack] ${stackName}: ${externalServer ? 'runtime placement' : 'owned-server readiness'} publication is still pending.`,
        );
        await delay(Math.min(250, remainingMs));
        continue;
      }
      serverPublished = true;
      if (!publication.remote) serverReadiness = await waitForServerReadyImpl(readinessServerUrl, {
        timeoutMs: Math.max(1, serverReadyDeadline - Date.now()), intervalMs: 300, env, cliHomeDir,
      });
      if (!shouldAwaitRequestedDaemonForBackgroundStart({
        stackName, daemonRequested, env, internalServerUrl: readinessServerUrl, runtimeState,
        serverReadiness,
      })) return withoutDaemon(serverReadiness);
      daemonReadyStartedAt = Date.now();
    }
    const remoteDaemon = resolveRuntimeRemoteServiceObservation(runtimeState, 'daemon');
    const remoteDaemonTarget = runtimeState?.remoteTargets?.[remoteDaemon.target];
    // The native supervisor still publishes "starting" while it waits for
    // daemon attestation after preparation. That wait uses the ready budget.
    const preparationObservation =
      observesSourcePreparation
      && !preparationCompleted
      && (remoteDaemon.target
        ? remoteDaemon.status === 'starting' && remoteDaemonTarget?.phase !== 'daemon-readiness'
        : await isDaemonPreparationActiveImpl({ env }));
    const preparationActive = typeof preparationObservation === 'object'
      ? preparationObservation?.active === true
      : preparationObservation === true;
    if (preparationActive) {
      preparationObserved = true;
      daemonReadyStartedAt = now;
    } else if (preparationObserved && !preparationCompleted) {
      preparationCompleted = true;
      daemonReadyStartedAt = now;
    } else if (now - daemonReadyStartedAt >= readyTimeoutMs) {
      break;
    }

    const remainingMs = Math.max(
      100,
      readyTimeoutMs - (now - daemonReadyStartedAt),
    );
    if (remoteDaemon.target) {
      const publication = readBackgroundServicePublication(runtimeState, expectedRuntimeState, 'daemon');
      if (publication.status === 'failed') throw publication.error;
      if (publication.status === 'published' && publication.readiness === 'sign-in-required') {
        return withoutDaemon({ status: publication.readiness });
      }
      const identity = runtimeState.sourceRuntimeIdentities?.daemon;
      const remoteIdentity = remoteDaemonTarget?.sourceRuntimeIdentities?.daemon;
      // The supervisor publishes per-service readiness after the native probe.
      // Source starts also require its loaded identity in the new lifecycle's
      // publication; inherited target status alone cannot admit a replacement.
      const sourceLoaded = runtimeState.runtimeMode !== 'source-snapshot' || Boolean(
        identity?.selected && identity.loaded === identity.selected
        && remoteIdentity?.selected === identity.selected && remoteIdentity.loaded === identity.selected);
      const ownerAuthenticated = sourceOwnerAuthenticated(runtimeState);
      if (!runtimeState.stopRequest && ownerAuthenticated && sourceLoaded
        && remoteDaemon.running && remoteDaemonTarget?.serviceStatus?.daemon === 'running') return;
      lastObservation = { target: remoteDaemon.target, status: remoteDaemon.status, sourceLoaded, ownerAuthenticated };
      await delay(Math.min(250, remainingMs));
      continue;
    }
    const daemonState = await checkDaemonStateImpl(cliHomeDir, {
      serverUrl: readinessServerUrl,
      env,
      stackName,
      pingTimeoutMs: Math.min(1_000, remainingMs),
    });
    runtimeState = await readStackRuntimeStateFile(runtimeStatePath);
    const daemonPid = Number(daemonState?.pid);
    const runtimeDaemonPid = Number(runtimeState?.processes?.daemonPid);
    const observedFingerprint = String(daemonState?.distClosureFingerprint ?? '').trim().toLowerCase();
    const observedProcessInstanceFingerprint =
      String(daemonState?.processInstanceFingerprint ?? '').trim();
    const runtimeDaemonProcessInstanceFingerprint =
      getStackRuntimeProcessInstanceFingerprint(runtimeState, 'daemonPid', runtimeDaemonPid)
      ?? getStackRuntimeProcessInstanceFingerprint(runtimeState, 'daemonPids', runtimeDaemonPid);
    const runtimeDaemonDistClosureFingerprint =
      String(runtimeState?.daemon?.distClosureFingerprint ?? '').trim().toLowerCase();
    const runtimeOwnerPid = Number(runtimeState?.ownerPid);
    const runtimeOwnerStartedAt = normalizeStackRuntimeOwnerStartedAt(runtimeState?.startedAt);
    const incumbentStillObserved = sourceLaunchAdmission
      ? sourceLaunchAdmission.incumbentDaemonProcessInstanceFingerprint
        ? runtimeDaemonProcessInstanceFingerprint ===
          sourceLaunchAdmission.incumbentDaemonProcessInstanceFingerprint
        : Number.isFinite(sourceLaunchAdmission.incumbentDaemonPid)
          && sourceLaunchAdmission.incumbentDaemonPid > 1
          && daemonPid === sourceLaunchAdmission.incumbentDaemonPid
      : false;
    const sourceLaunchAuthenticated = !sourceLaunchAdmission || (
      sourceOwnerAuthenticated(runtimeState)
      && Boolean(runtimeDaemonProcessInstanceFingerprint)
      && (
        !observedProcessInstanceFingerprint
        || observedProcessInstanceFingerprint === runtimeDaemonProcessInstanceFingerprint
      )
      // Source daemons authenticate their new owned process incarnation.
      // An explicitly expected immutable build is checked separately below.
      && !incumbentStillObserved
    );
    lastObservation = {
      status: daemonState?.status ?? null,
      daemonPid: Number.isFinite(daemonPid) ? daemonPid : null,
      runtimeDaemonPid: Number.isFinite(runtimeDaemonPid) ? runtimeDaemonPid : null,
      distClosureFingerprint: observedFingerprint || null,
      runtimeDistClosureFingerprint: runtimeDaemonDistClosureFingerprint || null,
      processInstanceFingerprint: observedProcessInstanceFingerprint || null,
      runtimeProcessInstanceFingerprint: runtimeDaemonProcessInstanceFingerprint || null,
      runtimeOwnerPid: Number.isFinite(runtimeOwnerPid) ? runtimeOwnerPid : null,
      runtimeOwnerStartedAt,
      incumbentStillObserved,
    };
    if (
      daemonState?.status === 'running'
      && daemonPid > 1
      && runtimeDaemonPid === daemonPid
      && (!expectedFingerprint || observedFingerprint === expectedFingerprint)
      && sourceLaunchAuthenticated
      && (runtimeState?.runtimeMode !== 'source-snapshot' || Boolean(
        runtimeState.sourceRuntimeIdentities?.daemon?.selected
        && runtimeState.sourceRuntimeIdentities.daemon.loaded === runtimeState.sourceRuntimeIdentities.daemon.selected))
    ) {
      return;
    }
    await delay(Math.min(250, remainingMs));
  }

  throw createStackReadinessPendingError(
    `[stack] ${stackName}: server became healthy but requested daemon readiness was not authenticated ` +
      `and published before timeout (${JSON.stringify(lastObservation)}).`,
  );
}

function createSourceDaemonLaunchAttempt({
  runtimeSnapshotId = null,
  startedRuntime = null,
  incumbentRuntime = null,
  requireDaemonReplacement = false,
} = {}) {
  if (String(runtimeSnapshotId ?? '').trim()) return null;
  const ownerPid = Number(startedRuntime?.ownerPid);
  const incumbentDaemonPid = requireDaemonReplacement
    ? Number(incumbentRuntime?.processes?.daemonPid)
    : null;
  return {
    ownerPid,
    ownerStartedAt: normalizeStackRuntimeOwnerStartedAt(startedRuntime?.startedAt),
    incumbentDaemonPid: Number.isFinite(incumbentDaemonPid) && incumbentDaemonPid > 1
      ? incumbentDaemonPid
      : null,
    incumbentDaemonProcessInstanceFingerprint:
      requireDaemonReplacement
        ? (
            getStackRuntimeProcessInstanceFingerprint(
              incumbentRuntime,
              'daemonPid',
              incumbentDaemonPid,
            )
            ?? getStackRuntimeProcessInstanceFingerprint(
              incumbentRuntime,
              'daemonPids',
              incumbentDaemonPid,
            )
          )
        : null,
  };
}

export function hasRecordedRuntimePortsForRestart(runtimeState = null) {
  const ports = runtimeState?.ports && typeof runtimeState.ports === 'object' ? runtimeState.ports : null;
  return Number(ports?.server) > 0;
}

export function shouldReuseRuntimePortsOnRestart({ wantsRestart = false, runtimeState = null, wasRunning = false } = {}) {
  return Boolean(wantsRestart && (wasRunning || hasRecordedRuntimePortsForRestart(runtimeState)));
}

export function resolveRequestedStackServeUi({ args = [], env = {} } = {}) {
  return !args.includes('--no-ui') && String(env.HAPPIER_STACK_SERVE_UI ?? '1').trim() !== '0';
}

function resolveBackgroundReadinessServerUrl({
  scriptPath,
  args = [],
  env = {},
  localServerUrl,
} = {}) {
  if (scriptPath !== 'dev.mjs' && scriptPath !== 'run.mjs') return localServerUrl;
  const { flags, kv } = parseArgs(args);
  return resolveDevServerConnection({
    flags,
    kv,
    env,
    resolvedLocalUrls: {
      internalServerUrl: localServerUrl,
      publicServerUrl: localServerUrl,
      defaultPublicUrl: localServerUrl,
    },
  }).internalServerUrl;
}

export function createOuterStackRuntimeStartPublication({
  stackName,
  scriptPath,
  ephemeral,
  ownerPid,
  ports,
  portAllocations,
  runtimeSnapshotId,
  args = [],
  env = {},
  logs,
} = {}) {
  return {
    stackName,
    script: scriptPath,
    ephemeral: Boolean(ephemeral),
    ownerPid,
    ports,
    serverConnection: null,
    ...(portAllocations ? { portAllocations } : {}),
    runtimeSnapshotId,
    serveUi: resolveRequestedStackServeUi({ args, env }),
    // Recovery must carry the prior execution evidence through this outer
    // claim so run.mjs can attest adoption through its normal health checks.
    ...(scriptPath === 'run.mjs' && args.includes('--reuse-source-runtime')
      ? { sourceRuntimeIdentities: {}, adoptedSourceRoles: ['daemon', 'server'] }
      : {}),
    ...(logs ? { logs } : {}),
  };
}

export async function terminateSpawnedRunnerForBootFailure(
  child,
  {
    runtimeStatePath,
    expectedRuntimeState = null,
    preserveRuntimeState = false,
    killProcessTreeImpl = killProcessTree,
    finalizeStackRuntimeOwnerShutdownImpl = finalizeStackRuntimeOwnerShutdown,
  } = {},
) {
  const termination = await killProcessTreeImpl(child, 'SIGTERM');
  if (
    termination?.ok === true
    && !preserveRuntimeState
    && runtimeStatePath
    && child?.pid
    && Number(expectedRuntimeState?.ownerPid) === Number(child.pid)
  ) {
    await finalizeStackRuntimeOwnerShutdownImpl(runtimeStatePath, expectedRuntimeState);
  }
  return termination;
}

function isMobileRequestedForDevScript({ args = [], env = process.env } = {}) {
  if (!Array.isArray(args)) return false;
  if (args.includes('--mobile') || args.includes('--with-mobile')) return true;
  return resolveExpoTailscaleEnabled({ env, expoTailscale: args.includes('--expo-tailscale') });
}

export async function inspectExistingStartLikeRuntime({
  stackName = '',
  envPath = '',
  baseDir = '',
  expectedUiDir = '',
  scriptPath,
  args = [],
  env = process.env,
  runtimeState = null,
} = {}) {
  const existingOwnerPid = Number(runtimeState?.ownerPid);
  const existingServerPid = Number(runtimeState?.processes?.serverPid);
  const existingExpoPid = Number(runtimeState?.processes?.expoPid);
  const existingForwarderPid = Number(runtimeState?.processes?.expoTailscaleForwarderPid);
  const existingServerPort = Number(runtimeState?.ports?.server);

  const wantsUi = scriptPath === 'dev.mjs' && !args.includes('--no-ui');
  const wantsMobile = scriptPath === 'dev.mjs' && isMobileRequestedForDevScript({ args, env });
  const runtimeProcessTrustContext = { stackName, envPath };

  const ownerRunning = await isStackRuntimeProcessTrusted(
    existingOwnerPid,
    { ...runtimeProcessTrustContext, key: 'ownerPid' },
  );
  const serverPidRunning = await isStackRuntimeProcessTrusted(
    existingServerPid,
    { ...runtimeProcessTrustContext, key: 'serverPid' },
  );
  const expoPidRunning = await isStackRuntimeProcessTrusted(
    existingExpoPid,
    { ...runtimeProcessTrustContext, key: 'expoPid' },
  );
  const forwarderRunning =
    await isStackRuntimeProcessTrusted(
      existingForwarderPid,
      { ...runtimeProcessTrustContext, key: 'expoTailscaleForwarderPid' },
    );
  const { runtimePort: trustedServerPort } = await resolveStackServerEndpoint({
    env: {
      ...env,
      HAPPIER_STACK_STACK: stackName,
      HAPPIER_STACK_ENV_FILE: envPath,
      ...(baseDir ? { HAPPIER_STACK_CLI_HOME_DIR: join(baseDir, 'cli') } : {}),
    },
    stackName, runtimeState, defaultPort: null,
  });
  const serverEndpoint = await resolveVerifiedStackServerEndpoint({ port: trustedServerPort });
  const hasRecordedServerPort = Number.isFinite(existingServerPort) && existingServerPort > 0;
  const serverRunning =
    hasRecordedServerPort
      ? trustedServerPort !== null && serverEndpoint.running
      : serverPidRunning;

  let uiRunning = false;
  let uiPort = null;
  if (wantsUi || wantsMobile) {
    const uiEndpoint = await resolveVerifiedStackUiEndpoint({
      stackName,
      baseDir,
      runtimeState,
      expectedProjectDir: expectedUiDir,
      serverPort: trustedServerPort,
      serverRunning,
      serveUiWanted: wantsUi,
      acceptExpoState: wantsUi || wantsMobile,
      requireWeb: wantsUi,
      runtimeBackedStart: Boolean(String(runtimeState?.runtimeSnapshotId ?? '').trim()),
    });
    uiRunning = uiEndpoint.running;
    uiPort = uiEndpoint.port;
  }

  const wasRunning = ownerRunning || serverRunning || uiRunning || serverPidRunning || expoPidRunning || forwarderRunning;
  const nonDevReadyOrOwned = ownerRunning || serverRunning;
  const canShortCircuit =
    scriptPath === 'dev.mjs'
      ? serverRunning && (!wantsUi || uiRunning) && (!wantsMobile || uiRunning)
      : nonDevReadyOrOwned;

  return {
    ownerRunning,
    serverRunning,
    uiRunning,
    uiPort,
    wasRunning,
    canShortCircuit,
    wantsUi,
    wantsMobile,
  };
}

export function shouldAdoptOccupiedRuntimePortsForRecovery(existingRuntimeStatus = null) {
  return Boolean(
    existingRuntimeStatus &&
      existingRuntimeStatus.serverRunning &&
      !existingRuntimeStatus.canShortCircuit &&
      (existingRuntimeStatus.wantsUi || existingRuntimeStatus.wantsMobile)
  );
}

export function buildAlreadyRunningMobileMetroArgs(args = []) {
  const out = ['--metro'];
  if (Array.isArray(args) && args.includes('--expo-tailscale')) {
    out.push('--expo-tailscale');
  }
  return out;
}

export async function cleanupFailedRestartAttempt({
  rootDir,
  stackName,
  baseDir,
  env,
  runtimeStatePath,
  expectedRuntimeState = null,
  wantsJson = false,
}) {
  const expectedOwnerPid = Number(expectedRuntimeState?.ownerPid);
  const expectedOwnerStartedAt = normalizeStackRuntimeOwnerStartedAt(expectedRuntimeState?.startedAt);
  if (!Number.isFinite(expectedOwnerPid) || expectedOwnerPid <= 1 || !expectedOwnerStartedAt) {
    return { cleaned: false, reason: 'invalid_owner_identity' };
  }
  let stopResult = null;
  try {
    stopResult = await stopStackWithEnv({
      rootDir,
      stackName,
      baseDir,
      env,
      json: wantsJson,
      noDocker: false,
      aggressive: false,
      sweepOwned: true,
      autoSweep: true,
      preserveDaemon: false,
      expectedOwnerPid,
      expectedOwnerStartedAt,
    });
  } catch {
    // Best-effort cleanup; preserve the original restart failure.
  }
  if (stopResult?.stopAuthorization?.authorized !== true) {
    return {
      cleaned: false,
      reason: stopResult?.stopAuthorization?.reason ?? 'stop_authorization_unconfirmed',
    };
  }
  if (stopResult?.finalization?.finalized === true) {
    return { cleaned: true, reason: stopResult.finalization.reason ?? 'finalized' };
  }
  return { cleaned: false, reason: stopResult?.finalization?.reason ?? 'cleanup_incomplete' };
}

// Hold the producer's publication lease through retirement so admitting a
// build cannot race the restart. Release it before the replacement starts.
async function withDevRestartProducerLease({ rootDir, stackName, baseDir, env, signal }, stop) {
  if (isCommittedSourceMode(env)) return await stop();
  const authority = resolveRuntimeBuildAuthority({ rootDir, consumerStackName: stackName, env,
    createRepoIdentityIfMissing: false });
  if (authority.producerStackName !== stackName) return await stop();
  const { sourceRuntimeProducerBuildLockPath } = await import('../build/build_source_runtime.mjs');
  return await withWorkspaceBundleLock(stop, {
    lockPath: sourceRuntimeProducerBuildLockPath(baseDir),
    env,
    signal,
    // The lock owner's ordinary wait keeps its priority through publication contention.
    timeoutMs: null,
    staleAfterMs: Infinity,
    onWait: createWorkspaceBuildWaitNotifier({ env, label: 'restart source-bundle producer', kind: 'lock' }),
  });
}

export async function stopObservedStackForRestart({
  rootDir,
  stackName,
  baseDir,
  env,
  incumbentRuntimeState = null,
  scriptPath,
  json = false,
  preserveDaemon = true,
  preparationSignal,
  beforeRetirement,
} = {}) {
  const expectedOwnerPid = incumbentRuntimeState?.ownerPid == null ? null : Number(incumbentRuntimeState.ownerPid);
  const expectedOwnerStartedAt = normalizeStackRuntimeOwnerStartedAt(incumbentRuntimeState?.startedAt);
  if ((expectedOwnerPid !== null && (!Number.isFinite(expectedOwnerPid) || expectedOwnerPid <= 1)) || !expectedOwnerStartedAt) {
    return {
      stopAuthorization: {
        authorized: false,
        reason: 'invalid_observed_owner_identity',
      },
    };
  }

  const input = {
    rootDir,
    stackName,
    baseDir,
    env,
    json,
    noDocker: false,
    aggressive: false,
    sweepOwned: true,
    preserveDaemon,
    expectedOwnerPid,
    expectedOwnerStartedAt,
    // The restart owner retires browsers after it launched the replacement.
    deferBrowserCleanup: true,
  };
  // Restart depends on terminal cleanup, not the standalone Stop command's
  // lock-acquisition deadline. Reuse the executor's file-change completion signal.
  const dependencies = { cleanupExecutorLockOptions: { timeoutMs: Number.POSITIVE_INFINITY } };
  const stop = async () => {
    preparationSignal?.throwIfAborted();
    const stopped = await stopStackWithEnv({ ...input, beforeRetirement }, dependencies);
    if (stopped.stopAuthorization?.authorized === true && stopped.finalization?.finalized !== true) {
      const reusePreparedSource = env?.HAPPIER_STACK_PREPARED_SOURCE_RELOAD === '1';
      // A confirmed cleanup failure is not a late lifecycle projection. Retain
      // incumbent custody and prepared source; only an explicit recovery retries it.
      if (['session_cleanup_incomplete', 'remote_cleanup_incomplete', 'browser_cleanup_incomplete'].includes(stopped.finalization?.reason)) {
        throw createStackRuntimeCleanupIncompleteError(stopped, { stackName, restart: reusePreparedSource });
      }
      // Shutdown projections can advance after Stop captures its snapshot. Continue
      // that same incarnation; a successor's stop marker must remain fenced.
      try {
        const completion = await completeInterruptedStackStopBeforeStart(input, dependencies);
        if (completion.finalization) return completion;
      } catch (error) {
        if (error?.code !== 'ESTACKRUNTIMECLEANUPINCOMPLETE') throw error;
        throw createStackRuntimeCleanupIncompleteError(error.actions, { stackName, restart: reusePreparedSource });
      }
    }
    return stopped;
  };
  return scriptPath === 'dev.mjs' ? await withDevRestartProducerLease({ ...input, signal: preparationSignal }, stop) : await stop();
}

export function shouldPreserveDaemonForRestart({
  args = [],
  env = {},
  preparedSourceRuntimeReload = null,
  incumbentRuntimeState = null,
} = {}) {
  if (!resolveStackDaemonStartRequested({ env, noDaemon: args.includes('--no-daemon') })) return true;
  const incumbentHasRemoteDaemon = Object.values(incumbentRuntimeState?.remoteTargets ?? {}).some(state =>
    state?.services?.daemon === true && (state.serviceStatus?.daemon ?? state.status) !== 'stopped');
  return preparedSourceRuntimeReload?.remoteDaemon !== true && !incumbentHasRemoteDaemon;
}

async function assertOccupiedRecoveryAuxiliaryPortOwnedByStack({
  stackName,
  envPath,
  portName,
  port,
}) {
  let listenerPid = null;
  try {
    listenerPid = await resolveStackOwnedListenPid({ port, stackName, envPath });
  } catch {
    // Listener/process discovery is not sufficient evidence to adopt this port.
  }
  if (Number.isFinite(Number(listenerPid)) && Number(listenerPid) > 1) return;

  throw new Error(
    `[stack] ${stackName}: cannot recover with recorded ${portName} port ${port}; ` +
      'its listener is not proven stack-owned.\n' +
      '[stack] Fix: stop the process using it, or retry after stack process identity can be observed.',
  );
}

async function preflightRestartDevTargets({ rootDir, stackName, baseDir, scriptPath, args, env, runtimeMode, prepareLocalDev },
  { runCaptureResult: capture, runProcess }) {
  const targetsEnabled = !args.includes('--no-dev-targets');
  const sourceDir = getRepoDir(rootDir, env);
  const flushRequiredTargets = async (targets, requiredTargets) => {
    if (!requiredTargets.length) return;
    const sync = await ensureDevTargetSyncProject({ stackBaseDir: baseDir, stackName, sourceDir,
      targets, requiredTargets, ownerId: process.pid,
      allowIndependentBorrow: true, borrowOnly: true, env }, { runProcess });
    for (const target of requiredTargets) {
      if (scriptPath === 'run.mjs' && runtimeMode?.mode === 'source-snapshot'
        && sync.unhealthyTargets.get(target.name) === 'unhealthy') {
        const recovery = await repairRecoverableDevTargetSyncConflicts({ target, stackBaseDir: baseDir,
          sourceDir, env: sync.env }, { runControl: runProcess });
        if (recovery.repaired) continue;
      }
      await flushDevTargetSync({ target, env: sync.env }, { runProcess });
    }
  };
  if (scriptPath === 'run.mjs') {
    if (!targetsEnabled) return;
    if (runtimeMode?.mode !== 'source') {
      // Source preparation may have finished hours ago. Probe the same current
      // placement/sync owner as run.mjs, even for an already-prepared reload.
      const placement = await resolveControlledRuntimePlacement({ stackName, stackBaseDir: baseDir, sourceDir, env,
        serverRequested: isDevServerRequested(parseArgs(args)) },
        { runCaptureResult: capture });
      if (runtimeMode?.mode === 'source-snapshot') {
        // The replacement's supervisor flushes these targets before it can
        // start; do that wait while the incumbent still serves (reload 201
        // waited ~10 min here after retirement). Its own flush then converges.
        await flushRequiredTargets(placement.syncTargets, (placement.targetPlans ?? [])
          .filter(plan => Object.values(plan.services ?? {}).some(Boolean)).map(plan => plan.target));
      }
    }
    return;
  }
  const { flags, kv } = parseArgs(args);
  const connection = resolveDevServerConnection({ flags, kv, env,
    resolvedLocalUrls: { internalServerUrl: '', publicServerUrl: '' } });
  const borrowedExpo = isBorrowedExpoConsumer({ consumerStackName: stackName,
    producerStackName: env.HAPPIER_STACK_EXPO_SOURCE_STACK });
  const requested = { server: connection.startServer,
    daemon: resolveStackDaemonStartRequested({ env, noDaemon: flags.has('--no-daemon') }),
    expo: !borrowedExpo && (!flags.has('--no-ui') || isMobileRequestedForDevScript({ args, env })) };
  if (!targetsEnabled) {
    await prepareLocalDev(requested, kv);
    return;
  }
  const { config } = await loadDevTargetsConfig({ stackName, env, allowMissing: true });
  const policy = resolveDevTargetExecutionPolicy(config, { serverRequested: connection.startServer });
  const plans = resolveDevTargetServicePlans({ targets: config.targets, policy, requested });
  await prepareLocalDev(plans.local, kv);
  await flushRequiredTargets(config.targets,
    plans.targets.filter(plan => Object.values(plan.services).some(Boolean)).map(plan => plan.target));
}

/**
 * Start-like scripts through the restart owner. A source reload whose prepared
 * replacement fails start or readiness after the incumbent's retirement
 * restarts the incumbent's revision once (still prepared: its selection was
 * recorded before activation), then reports the reload's failure.
 */
export async function runStackScriptWithStackEnv(input, dependencies = {}) {
  try {
    const outcome = await runStackScriptWithStackEnvOnce(input, dependencies);
    if (outcome?.daemonRestart === DAEMON_STOPPED_NOT_RESTARTED) {
      console.warn(`[stack] ${input.stackName}: daemon stopped, not restarted (${outcome.daemonRestart})`);
    }
    return outcome;
  } catch (error) {
    const rollback = error?.sourceReloadRollback;
    if (!rollback) {
      if (error?.daemonRestart === DAEMON_STOPPED_NOT_RESTARTED) {
        console.warn(`[stack] ${input.stackName}: daemon stopped, not restarted (${error.daemonRestart})`);
      }
      throw error;
    }
    delete error.sourceReloadRollback;
    const reason = failureLine(error);
    console.error(`[reload] replacement failed after the incumbent was retired (${reason}); restarting the incumbent revision`);
    let restored;
    try {
      await restoreSourceSelectionRollback({ stackBaseDir: rollback.baseDir, error });
      restored = await runStackScriptWithStackEnvOnce({ ...input, args: rollback.args,
        stoppedDaemonForRollback: error.daemonRestart === DAEMON_STOPPED_NOT_RESTARTED,
        extraEnv: { ...input.extraEnv, HAPPIER_STACK_PREPARED_SOURCE_RELOAD: '1', HAPPIER_STACK_SOURCE_SELECTION_ROLLBACK: '1' } },
      dependencies);
      if (restored?.readiness === 'pending') {
        throw createStackReadinessPendingError(`The incumbent runner (pid=${restored.runnerPid}) is still waiting for readiness.`);
      }
      if (restored?.readiness !== 'ready') {
        throw new Error('The incumbent restart returned without a readiness result.');
      }
    } catch (rollbackError) {
      throw Object.assign(new Error(`[reload] replacement failed after retirement and the incumbent revision did not reach readiness: ${
        rollbackError instanceof Error ? rollbackError.message.split('\n')[0] : String(rollbackError)}`, { cause: error }),
      { code: 'ESOURCERELOADROLLBACKFAILED', reason: rollbackError?.code ?? null,
        ...(error.daemonRestart ? { daemonRestart: error.daemonRestart } : {}) });
    }
    if (error.daemonRestart && restored.daemonRestart) {
      throw Object.assign(new Error(`[reload] replacement failed after retirement and the incumbent daemon has not restarted: ${reason}`,
        { cause: error }), { code: 'ESOURCERELOADROLLEDBACK', reason: error?.code ?? null, daemonRestart: error.daemonRestart });
    }
    throw Object.assign(new Error(`[reload] replacement failed after retirement; the incumbent revision is serving again: ${reason}`,
      { cause: error }), { code: 'ESOURCERELOADROLLEDBACK', reason: error?.code ?? null });
  }
}

async function runStackScriptWithStackEnvOnce({ rootDir, stackName, scriptPath, args, extraEnv = {}, background = false,
  stoppedDaemonForRollback = false },
  { runCaptureResult: capture = runCaptureResult, runProcess = runDevTargetControlProcess } = {}) {
  const isStartLikeScript = scriptPath === 'dev.mjs' || scriptPath === 'run.mjs';
  const isStartLikeJsonDryRun = isStartLikeScript && args.includes('--json');
  return await withStackEnv({
    stackName,
    extraEnv,
    reconcileDaemonRuntimeState: !isStartLikeJsonDryRun,
    beforeRuntimeReconcile: isStartLikeScript && !isStartLikeJsonDryRun
      ? async ({ env, initialRuntimeState }) => {
          const input = {
            rootDir,
            stackName,
            baseDir: resolveStackEnvPath(stackName, env).baseDir,
            env,
            json: args.includes('--json'),
          };
          const complete = () => completeInterruptedStackStopBeforeStart(input);
          if (scriptPath === 'dev.mjs' && args.includes('--restart') && initialRuntimeState?.stopRequest) {
            await withDevRestartProducerLease(input, complete);
          } else {
            await complete();
          }
        }
      : null,
    fn: async ({ env, envPath, stackEnv, runtimeStatePath, runtimeState }) => {
      const isStartLike = scriptPath === 'dev.mjs' || scriptPath === 'run.mjs';
      const wantsRestart = args.includes('--restart');
      const wantsJson = args.includes('--json');
      if (args.includes('--prepared-source-reload')) {
        if (env.HAPPIER_DEV_TARGET_EXECUTION !== '1' || !args.includes('--reuse-source-runtime')) {
          throw new Error('[reload] prepared activation is restricted to the remote source restart owner');
        }
        env.HAPPIER_STACK_PREPARED_SOURCE_RELOAD = '1';
      }
      if (args.includes('--source-selection-rollback')) {
        if (env.HAPPIER_STACK_PREPARED_SOURCE_RELOAD !== '1') {
          throw new Error('[reload] an incumbent revision restart is restricted to the source restart owner');
        }
        // The controller is restarting the incumbent revision after its
        // replacement failed: this host selects it again before starting.
        await restoreSourceSelectionRollback({ stackBaseDir: resolveStackEnvPath(stackName, env).baseDir });
        env.HAPPIER_STACK_SOURCE_SELECTION_ROLLBACK = '1';
        args = args.filter(arg => arg !== '--source-selection-rollback');
      }
      if (isStartLikeJsonDryRun) {
        // Dry-run JSON must never allocate ports, write runtime state, or wait for readiness.
        await run(process.execPath, [join(rootDir, 'scripts', scriptPath), ...args], { cwd: rootDir, env });
        return;
      }
      const { baseDir } = resolveStackEnvPath(stackName, env);
      const expectedUiDir = getComponentDir(rootDir, 'happier-ui', env);
      let restartCleanupExpectedRuntimeState = runtimeState ?? null;

      let runtimeLaunchContext = { snapshot: null };
      let preparedBorrowedWebappOrigin = '';
      if (scriptPath === 'run.mjs') {
        // No replacement has been dispatched yet. An admission error cannot
        // authorize cleanup of the incumbent lifecycle.
        runtimeLaunchContext = await resolveStackRuntimeLaunchContext({ argv: args, env, purpose: 'deployment' });
        if (runtimeLaunchContext.runtimeMode?.mode === 'source-snapshot') {
          const { flags, kv } = parseArgs(args);
          const sourceUi = resolveSourceQaUiMode({
            uiMode: kv.get('--ui') ?? (flags.has('--ui') ? '' : undefined),
            noUi: flags.has('--no-ui'),
            consumerStackName: stackName,
            producerStackName: env.HAPPIER_STACK_EXPO_SOURCE_STACK,
          });
          if (sourceUi === 'borrowed') {
            env = await projectBorrowedExpoWebappEnv({
              rootDir,
              consumerStackName: stackName,
              producerStackName: env.HAPPIER_STACK_EXPO_SOURCE_STACK,
              env,
            });
            preparedBorrowedWebappOrigin = String(env.HAPPIER_WEBAPP_URL ?? '').trim();
          }
        }
      }
      const resolveChildArgs = () => preparedBorrowedWebappOrigin
        ? [...args, `--prepared-borrowed-webapp-origin=${preparedBorrowedWebappOrigin}`]
        : args;
      const runtimeSnapshotId = runtimeLaunchContext.snapshot?.snapshotId ?? null;
      if (!isStartLike) {
        await run(process.execPath, [join(rootDir, 'scripts', scriptPath), ...args], { cwd: rootDir, env });
        return;
      }

      const serverRequested = isDevServerRequested(parseArgs(args));
      const pinnedServerPort = Boolean((stackEnv.HAPPIER_STACK_SERVER_PORT ?? '').trim());
      const serverComponent = (stackEnv.HAPPIER_STACK_SERVER_COMPONENT ?? '').toString().trim() || 'happier-server-light';
      const managedInfra =
        serverComponent === 'happier-server'
          ? (stackEnv.HAPPIER_STACK_MANAGED_INFRA ?? '1').toString().trim() !== '0'
          : false;
      // A background start reports a readiness budget it left pending on a live runner.
      let startOutcome = { readiness: 'ready' };
      // Set when a source reload retires its incumbent: from then on a failure
      // restarts the incumbent's revision (see runStackScriptWithStackEnv). On
      // an execution host the controller's restart owner decides both: a host
      // keeps its record (released by its next reload) for that restart.
      let retiredForSourceReload = false;
      let retiredBrowserOwnerStartedAt;
      const ownsSourceReloadRollback = env.HAPPIER_DEV_TARGET_EXECUTION !== '1';
      const settleSourceReload = async readyOwnerPid => {
        const sourceRun = scriptPath === 'run.mjs' && env.HAPPIER_STACK_PREPARED_SOURCE_RELOAD === '1';
        const sourceDev = scriptPath === 'dev.mjs' && isCommittedSourceMode(env)
          && (retiredForSourceReload || env.HAPPIER_STACK_SOURCE_SELECTION_ROLLBACK === '1');
        if ((!sourceRun && !sourceDev) || startOutcome.readiness !== 'ready') return;
        try {
          const repoDir = getRepoDir(rootDir, env);
          if (ownsSourceReloadRollback) await settleSourceSelectionRollback({ stackBaseDir: baseDir, repoDir });
          const { releaseStackSourceTrees } = await import('../build/source_revision_tree.mjs');
          await releaseStackSourceTrees({ stackBaseDir: baseDir, repoDir, readyOwnerPid });
        } catch (error) {
          // The replacement already serves. A cleanup error must not undo it.
          console.error(`[reload] ${stackName}: source tree retirement failed: ${redactFailureDiagnostic(error.message, env)}`);
        }
      };
      let preservedDaemonForRestart = false;
      let preserveDaemonForRestart = true;
      let stoppedDaemonForRestart = stoppedDaemonForRollback;
      const daemonStopConfirmed = result => {
        if (!background || result?.stopAuthorization?.authorized !== true) return false;
        const remote = resolveRuntimeRemoteServiceObservation(runtimeState, 'daemon');
        return remote.target
          ? remote.running && result.remoteDaemonStopped === true
          : Number(runtimeState?.processes?.daemonPid) > 1 && result.daemonStopped === true;
      };
      let pendingDevSource;
      let returnCommittedWorktree;
      let preparedRestartRunner;
      let preparedRestartLogPath;
      delete env.HAPPIER_STACK_DEV_PREPARED_RESTART;
      let restartIdentityDaemons = [];
      const skippedIdentityDaemons = [];

      try {
        // If this is an ephemeral-port stack and it's already running, avoid spawning a second copy.
        const existingOwnerPid = Number(runtimeState?.ownerPid);
        const existingPort = Number(runtimeState?.ports?.server);
        const existingPorts = runtimeState?.ports && typeof runtimeState.ports === 'object' ? runtimeState.ports : null;
        const existingRuntimeStatus = await inspectExistingStartLikeRuntime({
          stackName,
          envPath,
          baseDir,
          expectedUiDir,
          scriptPath,
          args,
          env,
          runtimeState,
        });
        const wasRunning = existingRuntimeStatus.wasRunning;
        // A restart keeps a recorded runtime port even when its previous owner has already exited;
        // without a recorded port, it behaves like a normal fresh allocation.
        const isTrueRestart = shouldReuseRuntimePortsOnRestart({ wantsRestart, runtimeState, wasRunning });

        // Restart semantics (stack mode):
        // - Non-watch source starts preflight before stopping the old stack.
        // - The local repo-dev producer prepares its requested components before retirement.
        // - Recheck current placement/sync readiness after preparation, before retiring the incumbent.
        // - Stop only stack-owned processes (runner, daemon, Expo, etc.)
        // - Never kill arbitrary port listeners
        // - Preserve previous runtime ports in memory so a true restart can reuse them
        // A plain start of a stopped Stack that names `--rev`/`--overlay`, or that has
        // never selected source (its first start), selects source exactly like a
        // restart: the controller resolves the committed revision plus the declared
        // overlay and ships its description to execution hosts, whose mirrors carry no
        // Git objects. A stopped Stack with prior source refuses an implicit new
        // selection: the inner run owner otherwise prepares from moving source.
        const requestedSource = resolveSourceRuntimeReloadArguments({ args });
        const recordedSourceSelection = ['server', 'daemon'].some(component =>
          existsSync(join(baseDir, 'source-runtime', `selected-${component}.json`)))
          // Placed reloads keep component selections on their execution hosts.
          || existsSync(join(baseDir, 'source-runtime', 'reload.json'));
        const explicitSourceSelection = Boolean(requestedSource.rev || requestedSource.revisionDescriptorPath
          || requestedSource.overlay !== undefined);
        if (scriptPath === 'run.mjs' && runtimeLaunchContext.runtimeMode?.mode === 'source-snapshot'
          && !wasRunning && !wantsRestart && !wantsJson && recordedSourceSelection
          && !explicitSourceSelection && !args.includes('--reuse-source-runtime')
          && env.HAPPIER_STACK_PREPARED_SOURCE_RELOAD !== '1') {
          throw Object.assign(new Error(`[stack] ${stackName}: retained source selection requires explicit recovery or selection; use --rev=<sha> with --overlay=<paths>, or stack reload to select source again`),
          { code: 'source_start_requires_explicit_selection' });
        }
        const selectsSource = wantsRestart || (!wasRunning
          && (explicitSourceSelection || requestedSource.kv.get('--ui') === 'export' || !recordedSourceSelection));
        if (selectsSource && !wantsJson) {
          // Recovery explicitly selects the already-recorded source. Only an
          // owner-requested fresh selection may capture and select current source.
          if (scriptPath === 'run.mjs' && !args.includes('--reuse-source-runtime') && runtimeLaunchContext.runtimeMode?.mode === 'source-snapshot'
              && env.HAPPIER_STACK_PREPARED_SOURCE_RELOAD !== '1') {
            const prepared = await prepareSourceRuntimeReload({ stackName, stackBaseDir: baseDir,
              repoDir: env.HAPPIER_STACK_REPO_DIR, args, env, incumbentWasRunning: wasRunning });
            preserveDaemonForRestart = shouldPreserveDaemonForRestart({
              args,
              env,
              preparedSourceRuntimeReload: prepared,
              incumbentRuntimeState: runtimeState,
            });
            args = [...args, ...(!prepared.remote ? ['--reuse-source-runtime', '--no-dev-targets'] : []),
              ...(prepared.ui ? [`--source-ui-dir=${prepared.ui.uiDir}`] : [])];
            env.HAPPIER_STACK_PREPARED_SOURCE_RELOAD = '1';
          }
        }
        if (wantsRestart && !wantsJson) {
          if (isTrueRestart) {
            // Keep the incumbent serving through dependency, source and target preparation.
            await waitForStackRuntimeDependencies(runtimeStatePath, { env });
            let preparedLocalDev;
            const ownsDevRestart = scriptPath === 'dev.mjs' && env.HAPPIER_STACK_SOURCE_SELECTION_ROLLBACK !== '1'
              && isRepoStackIdentityName(stackName)
              && resolveRuntimeBuildAuthority({ rootDir, consumerStackName: stackName, env,
                createRepoIdentityIfMissing: false }).producerStackName === stackName;
            const committed = isCommittedSourceMode(env);
            const prepareLocalDev = async (local, kv) => {
              if (!ownsDevRestart) return;
              const repoDir = getRepoDir(rootDir, env);
              // Committed mode: a restart serves the followed ref's newest commit. Move the
              // clean serving worktree before anything builds or syncs; the successor
              // consumes that revision and does not move it again.
              const { prepareCommittedStackWorktree, resolveCommittedServingRevision } = committed
                ? await import('../runtime/launch/committed_head_follower.mjs') : {};
              const servingRevision = committed && (local.server || local.daemon)
                ? await resolveCommittedServingRevision({ repoDir, stackName }) : null;
              if (committed) {
                returnCommittedWorktree = () => prepareCommittedStackWorktree({ worktreeDir: repoDir, stackName, goBack: true, env });
                await prepareCommittedStackWorktree({ worktreeDir: repoDir, stackName, advance: true, env });
              }
              if (!Object.values(local).some(Boolean)) return;
              pendingDevSource = await beginPendingSourceStart({ stackBaseDir: baseDir, env, repoDir });
              const { signal } = pendingDevSource;
              const preparationEnv = { ...env, HAPPIER_STACK_DEV_AUTO_REFRESH_DEPS: '1' };
              const { ensureDepsInstalled } = await import('../utils/proc/pm.mjs');
              await ensureDepsInstalled(repoDir, 'development stack', { env: preparationEnv, signal,
                prepareComponentOutputs: false });
              let components = {};
              let server;
              const { buildSourceRuntimeBundle, admitSourceRuntimeReload, activatePreparedSourceRuntimeSelection } =
                await import('../build/build_source_runtime.mjs');
              if (local.expo) {
                const { prepareDevExpoRestartWorkspace } = await import('../utils/dev/expo_dev.mjs');
                await prepareDevExpoRestartWorkspace({ uiDir: expectedUiDir, stackBaseDir: baseDir, env: preparationEnv, signal });
              }
              // Dependency and Expo preparation write into the checkout. Refuse a serving
              // worktree they dirtied now, while the incumbent still serves.
              if (committed) await prepareCommittedStackWorktree({ worktreeDir: repoDir, env });
              const serverComponentName = getServerComponentName({ kv, env });
              if (committed && (local.server || local.daemon)) {
                const { applyServerHostDatabaseProviderEnv } = await import('../utils/server/apply_runtime_server_database_env.mjs');
                const { prepareCommittedSourceRuntimeComponents } = await import('../build/source_revision_tree.mjs');
                components = await prepareCommittedSourceRuntimeComponents({ repoDir, stackBaseDir: baseDir, env: preparationEnv,
                  signal, ...(servingRevision ? { sourceRevision: { rev: servingRevision.rev } } : {}), components: [
                    ...(local.server ? [{ component: 'server', serverComponent: serverComponentName,
                      dbProvider: applyServerHostDatabaseProviderEnv({ serverComponentName, env: { ...preparationEnv } }) }] : []),
                    ...(local.daemon ? [{ component: 'daemon' }] : []),
                  ] });
              } else if (local.daemon) {
                components.daemon = await buildSourceRuntimeBundle({ repoDir, stackBaseDir: baseDir,
                  component: 'daemon', env: preparationEnv, devStartup: true, pending: pendingDevSource });
              }
              if (local.server) {
                const { prepareDevServerRestartSource } = await import('../utils/dev/server.mjs');
                server = await prepareDevServerRestartSource({ repoDir, stackBaseDir: baseDir,
                  serverComponentName, serverDir: getComponentDir(rootDir, serverComponentName, env),
                  env: preparationEnv, pending: pendingDevSource, prepared: components.server });
                components.server = server.built;
              }
              // The scratch health check has no MySQL backend. Its bundle and
              // migration preparation still use the same restart boundary.
              const checkedComponents = components.server?.dbProvider === 'mysql' ? { daemon: components.daemon } : components;
              await pendingDevSource.setPhase({ phase: 'checking' });
              const admitted = await admitSourceRuntimeReload({ stackBaseDir: baseDir,
                components: checkedComponents, pending: pendingDevSource, env: { ...preparationEnv, HAPPIER_STACK_REPO_DIR: repoDir } });
              const serverMigrations = await server?.preflightMigrations();
              preparedLocalDev = { components, expo: local.expo, serverMigrations,
                sourceTrees: committed && (local.server || local.daemon),
                activate: checkedComponents === components ? admitted.activate
                  : () => activatePreparedSourceRuntimeSelection({ stackBaseDir: baseDir, components, pending: pendingDevSource }) };
            };
            await preflightRestartDevTargets({ rootDir, stackName, baseDir, scriptPath, args, env,
              runtimeMode: runtimeLaunchContext.runtimeMode, prepareLocalDev }, { runCaptureResult: capture, runProcess });
            if (ownsDevRestart) {
              pendingDevSource ??= await beginPendingSourceStart({ stackBaseDir: baseDir, env, repoDir: getRepoDir(rootDir, env) });
              // Attach the actual successor before retirement. Its existing
              // launcher IPC publishes controller loss even in the selected gap.
              const logsDir = join(baseDir, 'logs');
              preparedRestartLogPath = join(logsDir, `${scriptPath.replace(/\.mjs$/, '')}.${Date.now()}.log`);
              if (background) await ensureDir(logsDir);
              const handle = background ? await open(preparedRestartLogPath, 'a') : null;
              try {
                preparedRestartRunner = spawnBackgroundStackRunner(join(rootDir, 'scripts', scriptPath), resolveChildArgs(), {
                  rootDir, env, background, logFd: handle?.fd ?? 'inherit',
                  restart: { stackBaseDir: baseDir, requestId: pendingDevSource.requestId,
                    ...(!background && ownsSourceReloadRollback ? { settlesRollback: true } : {}) },
                });
                await preparedRestartRunner.ready;
              } finally { await handle?.close(); }
            }
            const identityEndpoint = await resolveStackServerEndpoint({ env, stackName, runtimeState });
            // The source run owner refreshes preserved identities with its exact
            // selected launch, including retained-runtime adoption. Other paths
            // still capture before retirement and restore after readiness here.
            const runnerRefreshesIdentities = scriptPath === 'run.mjs'
              && runtimeLaunchContext.runtimeMode?.mode === 'source-snapshot'
              && preserveDaemonForRestart;
            restartIdentityDaemons = runnerRefreshesIdentities ? [] : await readRunningStackIdentityDaemons({
              skipped: skippedIdentityDaemons,
              runtimeState,
              cliHomeDir: getCliHomeDirFromEnvOrDefault({ stackBaseDir: baseDir, env }),
              stackName,
              serverUrl: identityEndpoint.internalServerUrl,
              env,
            });
            retiredForSourceReload = scriptPath === 'run.mjs' && env.HAPPIER_STACK_PREPARED_SOURCE_RELOAD === '1';
            const stopResult = await stopObservedStackForRestart({
              rootDir,
              stackName,
              baseDir,
              env,
              incumbentRuntimeState: runtimeState,
              scriptPath,
              preserveDaemon: preserveDaemonForRestart,
              preparationSignal: pendingDevSource?.signal,
              beforeRetirement: preparedLocalDev && (async () => {
                if (preparedLocalDev.sourceTrees) {
                  await pendingDevSource.publishPreparation(() => recordSourceSelectionRollback({ stackBaseDir: baseDir }));
                }
                await preparedLocalDev.activate();
                console.log(`[stack] ${stackName}: selected prepared local development components; retiring incumbent`);
              }),
            });
            retiredBrowserOwnerStartedAt = stopResult?.browsers?.ownerStartedAt;
            stoppedDaemonForRestart ||= daemonStopConfirmed(stopResult);
            preservedDaemonForRestart = preserveDaemonForRestart
              && stopResult?.stopAuthorization?.authorized === true;
            if (preparedLocalDev) {
              if (stopResult?.stopAuthorization?.authorized !== true) {
                throw supersededError('Dev restart lost its incumbent');
              }
              if (preparedLocalDev.sourceTrees) retiredForSourceReload = true;
              const { components, expo, serverMigrations } = preparedLocalDev;
              env.HAPPIER_STACK_DEV_PREPARED_RESTART = JSON.stringify({ requestId: pendingDevSource.requestId,
                serverIdentity: components.server?.identity, serverMigrations,
                daemonIdentity: components.daemon?.identity, expo });
            }
          }
        }
        if (shouldAttachToLiveBackgroundRuntime({ background, wantsRestart, existingRuntimeStatus })) {
          const runnerLog = String(runtimeState?.logs?.runner ?? '').trim();
          console.log(`[stack] ${stackName}: detached runtime owner is active (pid=${existingOwnerPid}); reusing it`);
          if (runnerLog) console.log(`[stack] ${stackName}: runner log: ${runnerLog}`);
          return;
        }
        if (existingRuntimeStatus.canShortCircuit) {
          if (!wantsRestart) {
            const verifiedUiPort = Number(existingRuntimeStatus.uiPort);
            const serverPart = Number.isFinite(existingPort) && existingPort > 0 ? ` server=${existingPort}` : '';
            const uiPart =
              scriptPath === 'dev.mjs' && existingRuntimeStatus.wantsUi && Number.isFinite(verifiedUiPort) && verifiedUiPort > 0
                ? ` ui=${verifiedUiPort}`
                : '';
            console.log(`[stack] ${stackName}: already running (pid=${existingOwnerPid}${serverPart}${uiPart})`);

            const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
            const noBrowser = args.includes('--no-browser') || (env.HAPPIER_STACK_NO_BROWSER ?? '').toString().trim() === '1';
            const openBrowser = isInteractive && !wantsJson && !noBrowser;

            const host = resolveLocalhostHost({ stackMode: true, stackName });
            const uiUrl =
              scriptPath === 'dev.mjs'
                ? existingRuntimeStatus.wantsUi && Number.isFinite(verifiedUiPort) && verifiedUiPort > 0
                  ? `http://${host}:${verifiedUiPort}`
                  : null
                : Number.isFinite(existingPort) && existingPort > 0
                  ? `http://${host}:${existingPort}`
                  : null;

            if (uiUrl) {
              const serverUrlForUi = Number.isFinite(existingPort) && existingPort > 0 ? `http://localhost:${existingPort}` : '';
              const uiOpenUrl = serverUrlForUi ? buildConfigureServerLinks({ webappUrl: uiUrl, serverUrl: serverUrlForUi }).webUrl : uiUrl;
              console.log(`[stack] ${stackName}: ui: ${uiOpenUrl}`);
              if (openBrowser) {
                await openUrlInBrowser(uiOpenUrl);
              }
            } else if (scriptPath === 'dev.mjs' && existingRuntimeStatus.wantsUi) {
              console.log(`[stack] ${stackName}: ui: unknown (missing expo.webPort in stack.runtime.json)`);
            }

            // Opt-in: allow starting mobile Metro alongside an already-running stack without restarting the runner.
            // This is important for workflows like re-running `setup-pr` with --mobile after the stack is already up.
            const wantsMobile = isMobileRequestedForDevScript({ args, env });
            if (wantsMobile) {
              await run(process.execPath, [join(rootDir, 'scripts', 'mobile.mjs'), ...buildAlreadyRunningMobileMetroArgs(args)], {
                cwd: rootDir,
                env,
              });
            }
            return;
          }
          // Restart: already handled above (stopStackWithEnv is ownership-gated).
        }

        // External Homes still use the runner lifecycle, without allocating local service ports.
        if (!pinnedServerPort || !serverRequested) {
        const ports = {};
        let controllerAllocation = readStackPortAllocations(runtimeState)?.controller ?? null;
        if (serverRequested) {
          const reserved = await collectReservedStackPorts({ excludeStackName: stackName });

          // Also avoid ports held by other *running* ephemeral stacks.
          const names = await listAllStackNames();
          for (const n of names) {
            if (n === stackName) continue;
            const p = getStackRuntimeStatePath(n);
            // eslint-disable-next-line no-await-in-loop
            const st = await readStackRuntimeStateFile(p);
            const pid = Number(st?.ownerPid);
            if (!isPidAlive(pid)) continue;
            const ports = st?.ports && typeof st.ports === 'object' ? st.ports : {};
            for (const v of Object.values(ports)) {
              const num = Number(v);
              if (Number.isFinite(num) && num > 0) reserved.add(num);
            }
          }

          const startPort = getDefaultPortStart(stackName);

          const parsePortOrNull = (v) => {
            const n = Number(v);
            return Number.isFinite(n) && n > 0 ? n : null;
          };
          // Port reuse:
          // - Restart keeps auxiliary ports fail closed; automatic controller ports may move around a foreign listener.
          // - Recovery reuse: retain a proven stack-owned server while only its requested UI/mobile
          //   companion is missing. Remembered choices are preferences, never ownership.
          const wantsHardReuse = isTrueRestart;
          const adoptOccupiedRuntimePorts = shouldAdoptOccupiedRuntimePortsForRecovery(existingRuntimeStatus);
          const wantsRecoveryReuse = !wantsRestart && adoptOccupiedRuntimePorts;
          const selectControllerPort = preferredServerPort => selectStackServicePort({
            startPort, preferredServerPort, reservedPorts: reserved,
            onPortChange: allocation => { controllerAllocation = allocation; },
          });

          const candidatePorts =
            (wantsHardReuse || wantsRecoveryReuse) && existingPorts
              ? {
                  server: parsePortOrNull(existingPorts.server),
                  backend: parsePortOrNull(existingPorts.backend),
                  pg: parsePortOrNull(existingPorts.pg),
                  redis: parsePortOrNull(existingPorts.redis),
                }
              : null;

          const canReuse =
            candidatePorts &&
            candidatePorts.server &&
            (serverComponent !== 'happier-server' || candidatePorts.backend) &&
            (!managedInfra || (candidatePorts.pg && candidatePorts.redis));

          if (canReuse) {
            ports.server = candidatePorts.server;
            if (serverComponent === 'happier-server') {
              ports.backend = candidatePorts.backend;
              if (managedInfra) {
                ports.pg = candidatePorts.pg;
                ports.redis = candidatePorts.redis;
              }
            }

            // A replacement controller must not take one of this same stack's
            // retained auxiliary ports while its services are stopped.
            for (const [portName, port] of Object.entries(ports)) {
              if (portName !== 'server') reserved.add(port);
            }

            // Fail-closed if any of the reused ports are unexpectedly occupied (prevents cross-stack collisions).
            const toCheck = Object.entries(ports)
              .map(([portName, value]) => ({ portName, port: Number(value) }))
              .filter(({ port }) => Number.isFinite(port) && port > 0);
            for (const { portName, port: p } of toCheck) {
              // eslint-disable-next-line no-await-in-loop
              if (!(await isTcpPortFree(p))) {
                if (adoptOccupiedRuntimePorts) {
                  if (portName !== 'server') {
                    // eslint-disable-next-line no-await-in-loop
                    await assertOccupiedRecoveryAuxiliaryPortOwnedByStack({
                      stackName,
                      envPath,
                      portName,
                      port: p,
                    });
                  }
                  continue;
                }
                if (portName === 'server') {
                  ports.server = await selectControllerPort(p);
                  continue;
                }
                if (isTrueRestart && !wantsJson) {
                  // Try one more safe cleanup of stack-owned processes and re-check.
                  const stopResult = await stopObservedStackForRestart({
                    rootDir,
                    stackName,
                    baseDir,
                    env,
                    incumbentRuntimeState: runtimeState,
                    scriptPath,
                    preserveDaemon: preserveDaemonForRestart,
                  });
                  retiredBrowserOwnerStartedAt ??= stopResult?.browsers?.ownerStartedAt;
                  preservedDaemonForRestart = preservedDaemonForRestart || (preserveDaemonForRestart
                    && stopResult?.stopAuthorization?.authorized === true);
                  // eslint-disable-next-line no-await-in-loop
                  if (await isTcpPortFree(p)) {
                    continue;
                  }

                }
                throw new Error(
                  `[stack] ${stackName}: cannot reuse port ${p} on restart (port is not free).\n` +
                    `[stack] Fix: stop the process using it, or re-run without --restart to allocate new ports.`
                );
              }
            }
          } else {
            ports.server = await selectControllerPort(controllerAllocation?.port ?? existingPorts?.server);
            reserved.add(ports.server);

            if (serverComponent === 'happier-server') {
              ports.backend = await pickNextFreeTcpPort(ports.server + 10, { reservedPorts: reserved });
              reserved.add(ports.backend);
              if (managedInfra) {
                ports.pg = await pickNextFreeTcpPort(ports.server + 1000, { reservedPorts: reserved });
                reserved.add(ports.pg);
                ports.redis = await pickNextFreeTcpPort(ports.pg + 1, { reservedPorts: reserved });
                reserved.add(ports.redis);
              }
            }
          }
        }

        const childEnv = {
          ...env,
          ...(!pinnedServerPort ? { HAPPIER_STACK_EPHEMERAL_PORTS: '1' } : {}),
          ...(ports.server ? { HAPPIER_STACK_SERVER_PORT: String(ports.server) } : {}),
          ...(ports.backend ? { HAPPIER_STACK_SERVER_BACKEND_PORT: String(ports.backend) } : {}),
          ...(ports.pg ? {
            HAPPIER_STACK_PG_PORT: String(ports.pg),
            HAPPIER_STACK_REDIS_PORT: String(ports.redis),
          } : {}),
        };

        // Background dev auth flow (automatic):
        // If we're starting `dev.mjs` in background and the stack is not authenticated yet,
        // keep the stack alive for guided login by marking this as an auth-flow so URL resolution
        // fails closed (never opens server port as "UI").
        //
        // IMPORTANT:
        // We must NOT start the daemon before credentials exist in orchestrated flows (setup-pr/review-pr),
        // because the daemon can enter its own auth flow and become stranded (lock held, no machine registration).
        if (background && scriptPath === 'dev.mjs' && !pinnedServerPort) {
          const startUi = resolveRequestedStackServeUi({ args, env });
          const startDaemon = resolveStackDaemonStartRequested({
            env,
            noDaemon: args.includes('--no-daemon'),
          });
          if (startUi && startDaemon) {
            try {
              const stackBaseDir = resolveStackEnvPath(stackName).baseDir;
              const cliHomeDir = getCliHomeDirFromEnvOrDefault({ stackBaseDir, env });
              const serverUrl = (childEnv.HAPPIER_SERVER_URL ?? env.HAPPIER_SERVER_URL ?? '').toString().trim();
              const hasCreds = Boolean(findExistingStackCredentialPath({ cliHomeDir, serverUrl, env: childEnv }));
              if (!hasCreds) {
                childEnv.HAPPIER_STACK_AUTH_FLOW = '1';
              }
            } catch {
              // If we can't resolve CLI home dir, skip auto auth-flow markers (best-effort).
            }
          }
        }

        // Background mode: send runner output to a stack-scoped log file so quiet flows can
        // remain clean while still providing actionable error logs.
        const stackBaseDir = resolveStackEnvPath(stackName).baseDir;
        const logsDir = join(stackBaseDir, 'logs');
        const launched = await withStackRuntimeStartClaim(
          runtimeStatePath,
          { stackName },
          async ({ recordStart }) => {
            const logPath = preparedRestartLogPath ?? join(logsDir, `${scriptPath.replace(/\.mjs$/, '')}.${Date.now()}.log`);
            if (background) {
              await ensureDir(logsDir);
              await pruneStackRunnerLogs({
                logsDir,
                preservePaths: [runtimeState?.logs?.runner],
              }).catch(() => null);
            }
            const logHandle = background && !preparedRestartRunner ? await open(logPath, 'a') : null;
            const runner = preparedRestartRunner ?? (background ? spawnBackgroundStackRunner(join(rootDir, 'scripts', scriptPath), resolveChildArgs(), {
              rootDir,
              env: { ...childEnv, HAPPIER_STACK_RUNNER_LOG_PATH: logPath },
              logFd: logHandle.fd,
            }) : null);
            const child = runner?.child ?? spawnChildWithLauncherLifeline(process.execPath, [join(rootDir, 'scripts', scriptPath), ...resolveChildArgs()], {
              cwd: rootDir,
              env: childEnv,
              stdio: 'inherit',
              shell: false,
            });
            let startedRuntime = null;
            try {
              startedRuntime = await recordStart(createOuterStackRuntimeStartPublication({
                stackName,
                scriptPath,
                ephemeral: !pinnedServerPort,
                ownerPid: child.pid,
                ports,
                portAllocations: controllerAllocation ? { controller: controllerAllocation } : null,
                runtimeSnapshotId,
                args,
                env: childEnv,
                logs: background ? { runner: logPath } : null,
              }));
              await runner?.activate?.({ ...childEnv, ...(background ? { HAPPIER_STACK_RUNNER_LOG_PATH: logPath } : {}) },
                { stackName, envPath, runtimeStatePath, ownerStartedAt: startedRuntime.startedAt });
            } catch (error) {
              await terminateSpawnedRunnerForBootFailure(child, { preserveRuntimeState: true })
                .catch(() => ({ ok: false }));
              throw error;
            } finally {
              await logHandle?.close().catch(() => {});
            }
            return { child, release: runner?.release, logPath, expectedRuntimeState: startedRuntime };
          },
        );
        const { child, release, logPath, expectedRuntimeState } = launched;
        restartCleanupExpectedRuntimeState = expectedRuntimeState;

        if (background) {
          // Keep stack.runtime.json so stack-scoped stop/restart can manage this runner.
          // This mode is used by higher-level commands that want to run guided auth steps
          // without mixing them into server logs.
          const internalServerUrl = resolveBackgroundReadinessServerUrl({
            scriptPath,
            args,
            env: childEnv,
            localServerUrl: ports.server ? `http://127.0.0.1:${ports.server}` : undefined,
          });

          // Fail fast if the runner dies immediately or never exposes HTTP.
          // IMPORTANT: do not treat "some process answered /health" as success unless our runner
          // is still alive. Otherwise, if the chosen port is already in use, the runner can exit
          // and a different stack/process could satisfy the health check (leading to confusing
          // follow-on behavior like auth using the wrong port).
          try {
            let exited = null;
            const exitPromise = new Promise((resolvePromise) => {
              onChildEnd(child, (code, sig) => {
                exited = { kind: 'exit', code: code ?? 0, sig: sig ?? null };
                resolvePromise(exited);
              }, (err) => {
                exited = { kind: 'error', error: err instanceof Error ? err.message : String(err) };
                resolvePromise(exited);
              });
            });
            const readyPromise = (async () => {
              const timeoutMs = resolveBackgroundReadyTimeoutMs(process.env);
              const readiness = await waitForBackgroundStackReadiness({
                stackName,
                scriptPath,
                args,
                env: childEnv,
                runtimeStatePath,
                expectedRuntimeState,
                internalServerUrl,
                expectedDaemonDistClosureFingerprint: runtimeLaunchContext.snapshot?.daemonDistClosureFingerprint ?? null,
                stoppedDaemonForRestart,
                sourceDaemonLaunchAttempt: createSourceDaemonLaunchAttempt({
                  runtimeSnapshotId,
                  startedRuntime: expectedRuntimeState,
                  incumbentRuntime: runtimeState,
                  requireDaemonReplacement: isTrueRestart,
                }),
                timeoutMs,
                isRunnerAlive: () => isPidAlive(child.pid),
              });
              return { kind: 'ready', readiness };
            })();

            const first = await Promise.race([exitPromise, readyPromise]);
            if (first.kind !== 'ready') {
              throw new Error(`[stack] ${stackName}: runner exited before becoming ready. log: ${logPath}`);
            }
            // Even if /health responded, ensure our runner is still alive.
            // (Prevents false positives when another process owns the port.)
            if (exited && exited.kind !== 'ready') {
              throw new Error(`[stack] ${stackName}: runner reported ready but exited immediately. log: ${logPath}`);
            }
            if (!isPidAlive(child.pid)) {
              throw new Error(
                `[stack] ${stackName}: runner health check passed, but runner is not running.\n` +
                  (ports.server ? `[stack] The chosen port (${ports.server}) may be in use by another process.\n` : '') +
                  `[stack] log: ${logPath}`
              );
            }
            stoppedDaemonForRestart = first.readiness?.daemonRestart === DAEMON_STOPPED_NOT_RESTARTED;
            if (first.readiness?.status === 'sign-in-required') startOutcome.readinessDetail = first.readiness.status;
            await restartStackIdentityDaemons({ rootDir, stackName, identities: restartIdentityDaemons, skipped: skippedIdentityDaemons, stackBaseDir: baseDir, env: childEnv });
          } catch (e) {
            if (e?.code === STACK_START_RETIRED) throw e;
            // Attach some log context so failures are debuggable even when a higher-level
            // command cleans up the sandbox directory afterwards.
            e = await readBackgroundRunnerFailure(e, { logPath, env: childEnv,
              sourceSnapshot: runtimeLaunchContext.runtimeMode?.mode === 'source-snapshot' });
            if (e?.code === STACK_START_RETIRED) throw e;
            if (shouldPreserveBackgroundRunnerAfterReadinessFailure(e, {
              runnerAlive: isPidAlive(child.pid),
            })) {
              console.warn(
                `[stack] ${stackName}: readiness is still pending; leaving live runner pid=${child.pid} active. log: ${logPath}`,
              );
              startOutcome = { readiness: 'pending', runnerPid: child.pid };
            } else {
              await terminateSpawnedRunnerForBootFailure(child, {
                runtimeStatePath,
                expectedRuntimeState,
                preserveRuntimeState: preservedDaemonForRestart,
              }).catch(() => ({ ok: false }));
              throw e;
            }
          }

          if (!wantsJson) {
            console.log(`[stack] ${stackName}: logs: ${logPath}`);
          }
          if (startOutcome.readiness === 'ready') await preparedRestartRunner?.completeRestart();
          release();
          await settleSourceReload(child.pid);
          return { ...startOutcome, ...(stoppedDaemonForRestart ? { daemonRestart: DAEMON_STOPPED_NOT_RESTARTED } : {}) };
        }

        let exit = { code: null, sig: null, ok: false };
        try {
          await new Promise((resolvePromise, rejectPromise) => {
            onChildEnd(child, (code, sig) => {
              exit = { code: code ?? null, sig: sig ?? null, ok: code === 0 };
              if (code === 0) return resolvePromise();
              return rejectPromise(new Error(`stack ${scriptPath} exited (code=${code ?? 'null'}, sig=${sig ?? 'null'})`));
            }, rejectPromise);
          });
        } finally {
          const cur = await readStackRuntimeStateFile(runtimeStatePath);
          if (Number(expectedRuntimeState?.ownerPid) === Number(child.pid)) {
            // Only delete runtime state when we're confident no child processes are left behind.
            // If the runner crashes but a child (server/expo/daemon) stays alive, keeping stack.runtime.json
            // allows `hstack stack stop --aggressive` to kill the recorded PIDs safely.
            const anyAlive = getStackRuntimeProcessEntries(cur).some(({ pid }) => isPidAlive(pid));
            const portRaw = cur?.ports && typeof cur.ports === 'object' ? cur.ports.server : null;
            const port = Number(portRaw);
            const portOccupied = Number.isFinite(port) && port > 0 ? !(await isTcpPortFree(port, { host: '127.0.0.1' }).catch(() => true)) : false;

            if (!anyAlive && !portOccupied) {
              await finalizeStackRuntimeOwnerShutdown(runtimeStatePath, expectedRuntimeState);
            } else if (!wantsJson) {
              console.warn(
                `[stack] ${stackName}: preserving ${runtimeStatePath} after runner exit (child processes still alive). ` +
                  `Run: hstack stack stop ${stackName} --yes --aggressive`
              );
            }
          }
        }
          return;
        }

        // Pinned port stack: run normally under the pinned env.
        if (background && wantsJson) {
        // Background mode is meaningless for a dry-run. Run the script normally so callers
        // can still use `--background --json` as a config probe.
        await run(process.execPath, [join(rootDir, 'scripts', scriptPath), ...resolveChildArgs()], { cwd: rootDir, env });
        return;
        }
        if (background) {
        const pinnedPort = coercePort(env.HAPPIER_STACK_SERVER_PORT);
        if (!pinnedPort) {
          throw new Error(`[stack] ${stackName}: cannot start in background (missing HAPPIER_STACK_SERVER_PORT)`);
        }

        const stackBaseDir = resolveStackEnvPath(stackName).baseDir;
        const logsDir = join(stackBaseDir, 'logs');
        const { child, release, logPath, expectedRuntimeState } = await withStackRuntimeStartClaim(
          runtimeStatePath,
          { stackName },
          async ({ recordStart }) => {
            const logPath = preparedRestartLogPath ?? join(logsDir, `${scriptPath.replace(/\.mjs$/, '')}.${Date.now()}.log`);
            await ensureDir(logsDir);
            await pruneStackRunnerLogs({
              logsDir,
              preservePaths: [runtimeState?.logs?.runner],
            }).catch(() => null);
            const logHandle = preparedRestartRunner ? null : await open(logPath, 'a');
            const runner = preparedRestartRunner ?? spawnBackgroundStackRunner(join(rootDir, 'scripts', scriptPath), resolveChildArgs(), {
              rootDir,
              env: { ...env, HAPPIER_STACK_RUNNER_LOG_PATH: logPath },
              logFd: logHandle.fd,
            });
            const { child, release } = runner;
            let startedRuntime = null;
            try {
              startedRuntime = await recordStart(createOuterStackRuntimeStartPublication({
                stackName,
                scriptPath,
                ephemeral: false,
                ownerPid: child.pid,
                ports: { server: pinnedPort },
                runtimeSnapshotId,
                args,
                env,
                logs: { runner: logPath },
              }));
              await runner.activate?.({ ...env, HAPPIER_STACK_RUNNER_LOG_PATH: logPath },
                { stackName, envPath, runtimeStatePath, ownerStartedAt: startedRuntime.startedAt });
            } catch (error) {
              await terminateSpawnedRunnerForBootFailure(child, { preserveRuntimeState: true })
                .catch(() => ({ ok: false }));
              throw error;
            } finally {
              await logHandle?.close().catch(() => {});
            }
            return { child, release, logPath, expectedRuntimeState: startedRuntime };
          },
        );
        restartCleanupExpectedRuntimeState = expectedRuntimeState;

        const internalServerUrl = resolveBackgroundReadinessServerUrl({
          scriptPath,
          args,
          env,
          localServerUrl: `http://127.0.0.1:${pinnedPort}`,
        });
        try {
          let exited = null;
          const exitPromise = new Promise((resolvePromise) => {
            onChildEnd(child, (code, sig) => {
              exited = { kind: 'exit', code: code ?? 0, sig: sig ?? null };
              resolvePromise(exited);
            }, (err) => {
              exited = { kind: 'error', error: err instanceof Error ? err.message : String(err) };
              resolvePromise(exited);
            });
          });
          const readyPromise = (async () => {
            const timeoutMsRaw = (
              process.env.HAPPIER_STACK_STACK_BACKGROUND_READY_TIMEOUT_MS
              ?? String(DEFAULT_BACKGROUND_READY_TIMEOUT_MS)
            ).toString().trim();
            const timeoutMs = timeoutMsRaw
              ? Number(timeoutMsRaw)
              : DEFAULT_BACKGROUND_READY_TIMEOUT_MS;
            const readiness = await waitForBackgroundStackReadiness({
              stackName,
              scriptPath,
              args,
              env,
              runtimeStatePath,
              expectedRuntimeState,
              internalServerUrl,
              expectedDaemonDistClosureFingerprint: runtimeLaunchContext.snapshot?.daemonDistClosureFingerprint ?? null,
              stoppedDaemonForRestart,
              sourceDaemonLaunchAttempt: createSourceDaemonLaunchAttempt({
                runtimeSnapshotId,
                startedRuntime: expectedRuntimeState,
                incumbentRuntime: runtimeState,
                requireDaemonReplacement: isTrueRestart,
              }),
              timeoutMs,
              isRunnerAlive: () => isPidAlive(child.pid),
            });
            return { kind: 'ready', readiness };
          })();

          const first = await Promise.race([exitPromise, readyPromise]);
          if (first.kind !== 'ready') {
            throw new Error(`[stack] ${stackName}: runner exited before becoming ready. log: ${logPath}`);
          }
          if (exited && exited.kind !== 'ready') {
            throw new Error(`[stack] ${stackName}: runner reported ready but exited immediately. log: ${logPath}`);
          }
          if (!isPidAlive(child.pid)) {
            throw new Error(
              `[stack] ${stackName}: runner health check passed, but runner is not running.\n` +
                `[stack] This usually means the chosen port (${pinnedPort}) is already in use by another process.\n` +
                `[stack] log: ${logPath}`
            );
          }
          stoppedDaemonForRestart = first.readiness?.daemonRestart === DAEMON_STOPPED_NOT_RESTARTED;
          if (first.readiness?.status === 'sign-in-required') startOutcome.readinessDetail = first.readiness.status;
          await restartStackIdentityDaemons({ rootDir, stackName, identities: restartIdentityDaemons, skipped: skippedIdentityDaemons, stackBaseDir: baseDir, env });
        } catch (e) {
          if (e?.code === STACK_START_RETIRED) throw e;
          e = await readBackgroundRunnerFailure(e, { logPath, env,
            sourceSnapshot: runtimeLaunchContext.runtimeMode?.mode === 'source-snapshot' });
          if (e?.code === STACK_START_RETIRED) throw e;
          if (shouldPreserveBackgroundRunnerAfterReadinessFailure(e, {
            runnerAlive: isPidAlive(child.pid),
          })) {
            console.warn(
              `[stack] ${stackName}: readiness is still pending; leaving live runner pid=${child.pid} active. log: ${logPath}`,
            );
            startOutcome = { readiness: 'pending', runnerPid: child.pid };
          } else {
            await terminateSpawnedRunnerForBootFailure(child, {
              runtimeStatePath,
              expectedRuntimeState,
              preserveRuntimeState: preservedDaemonForRestart,
            }).catch(() => ({ ok: false }));
            throw e;
          }
        }

        if (!wantsJson) {
          console.log(`[stack] ${stackName}: logs: ${logPath}`);
        }
        if (startOutcome.readiness === 'ready') await preparedRestartRunner?.completeRestart();
        release();
        await settleSourceReload(child.pid);
        return { ...startOutcome, ...(stoppedDaemonForRestart ? { daemonRestart: DAEMON_STOPPED_NOT_RESTARTED } : {}) };
        }
        if (isTrueRestart && !wantsJson) {
        const pinnedPort = coercePort(env.HAPPIER_STACK_SERVER_PORT);
        if (pinnedPort && !(await isTcpPortFree(pinnedPort))) {
          throw new Error(
            `[stack] ${stackName}: server port ${pinnedPort} is not free on restart.\n` +
              `[stack] Refusing to kill listeners selected by port. Stop the process using it, or change the pinned port.`
          );
        }
        }
        if (preparedRestartRunner) {
          await preparedRestartRunner.activate(env);
          await new Promise((resolve, reject) => {
            onChildEnd(preparedRestartRunner.child, (code, signal) => code === 0 ? resolve()
              : reject(new Error(`stack ${scriptPath} exited (code=${code}, sig=${signal})`)), reject);
          });
          await preparedRestartRunner.completeRestart();
        } else {
          await run(process.execPath, [join(rootDir, 'scripts', scriptPath), ...resolveChildArgs()], { cwd: rootDir, env, followLauncher: true });
        }
      } catch (error) {
        if (error?.code === STACK_START_RETIRED) throw error;
        if (error && typeof error === 'object' && (stoppedDaemonForRestart || daemonStopConfirmed(error.actions))) {
          error.daemonRestart = DAEMON_STOPPED_NOT_RESTARTED;
        }
        if (preparedRestartRunner) {
          await preparedRestartRunner.failRestart({ code: error.code ?? 'ESOURCERESTARTFAILED', reason: 'restart_failed' })
            .catch(publicationError => console.error('[stack] restart failure publication failed:', publicationError));
          // The replacement published its Server's own error before it exited.
          const { failure } = await readPendingSourceRestart({ stackBaseDir: baseDir }).catch(() => null) ?? {};
          if (failure?.serverError && error && typeof error === 'object') error.serverError ??= failure.serverError;
          await terminateSpawnedRunnerForBootFailure(preparedRestartRunner.child, { preserveRuntimeState: true })
            .catch(cleanupError => console.error('[stack] replacement cleanup failed:', cleanupError));
        }
        if (preservedDaemonForRestart) {
          await cleanupFailedRestartAttempt({
            rootDir,
            stackName,
            baseDir,
            env,
            runtimeStatePath,
            expectedRuntimeState: restartCleanupExpectedRuntimeState,
            wantsJson,
          });
        }
        // A newer start already moved the worktree to what it serves.
        if (returnCommittedWorktree && error?.code !== 'ESOURCESTARTSUPERSEDED') {
          await returnCommittedWorktree().catch(returnError =>
            console.error(`[stack] ${stackName}: the serving worktree stays at the ordered revision: ${returnError.message}`));
        }
        // A foreground child that reached readiness, or was retired by a newer
        // start, ends after its replacement settled: that exit is not a failed reload.
        const foregroundReplacementSettled = !background && preparedRestartRunner && pendingDevSource
          && !await isSourceRestartAwaitingReadiness({ stackBaseDir: baseDir, requestId: pendingDevSource.requestId });
        if (retiredForSourceReload && ownsSourceReloadRollback && env.HAPPIER_STACK_SOURCE_SELECTION_ROLLBACK !== '1'
          && !foregroundReplacementSettled
          && error?.code !== 'ESOURCESTARTSUPERSEDED' && error && typeof error === 'object') {
          // The incumbent revision restarts with the same reuse arguments; the
          // replacement's prepared UI directory is not the incumbent's.
          error.sourceReloadRollback = { baseDir, args: args.filter(arg => !arg.startsWith('--source-ui-dir=')) };
        }
        throw error;
      } finally {
        await pendingDevSource?.dispose();
        // The child can run indefinitely. Retire only the owner captured by
        // the authorized stop, even if a successor admitted browsers since then.
        if (retiredBrowserOwnerStartedAt) {
          await retireStackQaBrowsersAfterStop({ rootDir, stackName, baseDir, env, ownerStartedAt: retiredBrowserOwnerStartedAt });
        }
      }
    },
  });
}
