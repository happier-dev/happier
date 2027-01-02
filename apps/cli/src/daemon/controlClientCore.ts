/**
 * Minimal daemon lifecycle, presence, status, stop, and restart control client.
 *
 * Kept free of heavy protocol/Zod, plugin, skill-store, and session-domain graphs
 * so lightweight daemon status/list/ping/stop commands stay fast on cold Node startup.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { readCliProcessReleaseRing, readCliToolName } from '@/cli/runtime/publicReleaseChannel';
import { resolveCliHappyHomeDirForLightweightRead } from '@/configuration/resolveCliHappyHomeDir';
import { CANONICAL_DAEMON_STATE_BASENAME, resolveDaemonStateCandidatePaths } from '@/daemon/ownership/daemonOwnershipPaths';
import {
  isPidPresent,
  isPidProvablyAbsent,
  parseDaemonLockSnapshot,
  probeProcessLiveness,
  type DaemonLockSnapshot,
} from '@happier-dev/cli-common/process';
import type { readDaemonState as readDaemonStateFn } from '@/persistence';
import type { ProcessOwnerRef } from '@/processes/ownerTag';
import type { StopSessionResult } from './sessions/stopSessionContract';
import { daemonPost, resolveDaemonStopAcknowledgementTimeoutMs, type DaemonControlRequestOptions } from './controlHttp';
import { inspectPublishedDaemonPresence } from './controlLiveness';
import { legacyDaemonLockProvesPidReuse } from './ownership/legacyDaemonLock';
import {
  readLightweightDaemonStateSync,
  resolveLightweightActiveServerContext,
} from './lightweightLocalState';

export type { DaemonControlRequestOptions } from './controlHttp';

export const unregisteredMachineMessage = 'not registered — this daemon cannot serve machine RPCs';

const readDaemonLockFileSnapshot = async (path: string) =>
  await (await import('@/utils/fs/jsonOwnerFileLock')).readJsonOwnerFileLockSnapshot(path);

const DEFAULT_DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_MS = 12_000;
const DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_ENV_KEY = 'HAPPIER_DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_MS';

function resolvePositiveIntValue(
  raw: string | number | undefined,
  fallback: number,
  bounds: { min: number; max: number },
): number {
  if (raw === undefined) return fallback;
  const parsed =
    typeof raw === 'number'
      ? raw
      : raw.trim().length > 0
        ? Number.parseInt(raw, 10)
        : Number.NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(bounds.max, Math.max(bounds.min, Math.trunc(parsed)));
}

export function resolveDaemonStopWaitForDeathTimeoutMs(): number | null {
  const rawExplicit = process.env[DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_ENV_KEY];
  if (rawExplicit !== undefined && String(rawExplicit).trim().length > 0) {
    return resolvePositiveIntValue(rawExplicit, DEFAULT_DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_MS, {
      min: 0,
      max: 300_000,
    });
  }

  // Accepted shutdown owns draining and final lock release. Elapsed time does not
  // prove exit; only an explicit caller deadline bounds this observation.
  return null;
}

function readDaemonLockSnapshotStrict(lockPath: string): DaemonLockSnapshot | null {
  let raw: string;
  try {
    raw = readFileSync(lockPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw error;
  }
  return parseDaemonLockSnapshot(raw);
}

/**
 * Cheap pre-check for whether this Happier home contains any daemon state or
 * lifecycle lock file on disk. When false, no published daemon state or startup
 * lock exists anywhere under `servers/`, avoiding heavy configuration/persistence
 * module loads on cold status/stop commands.
 */
export function hasAnyDaemonLifecycleArtifactSync(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): boolean {
  try {
    const publicReleaseRing = readCliProcessReleaseRing(env, argv);
    const happyHomeDir = resolveCliHappyHomeDirForLightweightRead(env, publicReleaseRing);
    if (happyHomeDir === null) return true;
    const serversDir = join(happyHomeDir, 'servers');
    let entries;
    try {
      entries = readdirSync(serversDir, { withFileTypes: true });
    } catch (error) {
      return (error as NodeJS.ErrnoException | null)?.code !== 'ENOENT';
    }
    const lockName = `${CANONICAL_DAEMON_STATE_BASENAME}.lock`;
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const serverDir = join(serversDir, entry.name);
      if (existsSync(join(serverDir, lockName))) return true;
      for (const candidatePath of resolveDaemonStateCandidatePaths({ serverDir, preferredRing: publicReleaseRing })) {
        if (existsSync(candidatePath)) return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

export type DaemonRunningInspection =
  | { status: 'not-running' }
  | { status: 'starting'; pid: number }
  | { status: 'starting'; state: NonNullable<Awaited<ReturnType<typeof readDaemonStateFn>>>; processPresent?: true }
  | {
    status: 'running';
    state: NonNullable<Awaited<ReturnType<typeof readDaemonStateFn>>>;
    machineControlReady?: boolean;
    controlVerified?: true;
  };

async function inspectDaemonLockStartupProgress(): Promise<{ status: 'starting'; pid: number } | null> {
  const { inspectDaemonLockOwner } = await import('@/persistence');
  const owner = await inspectDaemonLockOwner();
  if (owner.status === 'starting') {
    const { logger } = await import('@/ui/logger');
    if (owner.evidence === 'live-unclassified') {
      logger.debug('[DAEMON RUN] Daemon lock is held by a live process whose incarnation cannot be classified safely, treating startup as in progress');
    } else {
      logger.debug('[DAEMON RUN] Daemon lock is held by a live daemon before state was written, treating startup as in progress');
    }
    return { status: 'starting', pid: owner.pid };
  }
  return null;
}

export async function inspectDaemonRunningStateAndCleanupStaleState(): Promise<DaemonRunningInspection> {
  if (!hasAnyDaemonLifecycleArtifactSync()) {
    return { status: 'not-running' };
  }
  const lightCtx = resolveLightweightActiveServerContext();
  if (lightCtx) {
    const lightState = readLightweightDaemonStateSync(lightCtx);
    if (lightState.ok && lightState.state) {
      const state = lightState.state;
      if (!state.controlToken || (typeof state.httpPort === 'number' && state.httpPort > 0)) {
        const presence = await inspectPublishedDaemonPresence(state, lightCtx.daemonLockFile);
        if (presence.status === 'running') {
          return state.httpPort === 0
            ? { status: 'starting', state, processPresent: true }
            : {
              status: 'running', state, machineControlReady: presence.machineControlReady,
              ...(presence.controlVerified ? { controlVerified: true } : {}),
            };
        }
        if (presence.status === 'unverified') return { status: 'starting', state };
      }
    }
  }
  const [{ readDaemonState, reclaimDeadDaemonPublication }, { configuration }] = await Promise.all([
    import('@/persistence'),
    import('@/configuration'),
  ]);
  const state = await readDaemonState();
  if (!state) {
    const lockStartup = await inspectDaemonLockStartupProgress();
    if (lockStartup) return lockStartup;
    return { status: 'not-running' };
  }

  if (state.controlToken && (!state.httpPort || typeof state.httpPort !== 'number')) {
    const { logger } = await import('@/ui/logger');
    logger.debug('[DAEMON RUN] Daemon state missing httpPort, cleaning up state');
    await cleanupDaemonState();
    return { status: 'not-running' };
  }

  const observedLock = await readDaemonLockFileSnapshot(configuration.daemonLockFile);
  const presence = await inspectPublishedDaemonPresence(state, observedLock);
  if (presence.status === 'running') {
    return state.httpPort === 0
      ? { status: 'starting', state, processPresent: true }
      : {
          status: 'running', state, machineControlReady: presence.machineControlReady,
          ...(presence.controlVerified ? { controlVerified: true } : {}),
        };
  }
  if (presence.status === 'unverified') return { status: 'starting', state };
  // A different successor may own the lock before publishing. The stale PID's
  // own lock cannot override the presence owner's foreign-endpoint evidence.
  const startup = await inspectDaemonLockStartupProgress();
  if (startup && startup.pid !== state.pid) return startup;
  await reclaimDeadDaemonPublication({ expectedState: state, expectedLock: observedLock });
  return { status: 'not-running' };
}

export async function restartDaemonHttp(): Promise<{ status: 'restarting' | 'already_restarting' }> {
  const result = await daemonPost('/restart', {});
  if (result?.error) {
    throw new Error(String(result.error));
  }
  if (
    result &&
    typeof result === 'object' &&
    ((result as { status?: unknown }).status === 'restarting'
      || (result as { status?: unknown }).status === 'already_restarting')
  ) {
    return { status: (result as { status: 'restarting' | 'already_restarting' }).status };
  }
  throw new Error('Invalid daemon restart response');
}

type DaemonStopRequest = Readonly<{
  logout?: boolean;
  stopSessions?: boolean;
  signal?: AbortSignal;
  target?: DaemonControlRequestOptions['target'];
}>;

async function postDaemonStop(params: DaemonStopRequest): Promise<Readonly<{ status?: unknown; sessionResults?: unknown }> | undefined> {
  const result = await daemonPost('/stop', {
    ...(params.logout === true ? { logout: true } : {}),
    ...(params.stopSessions === true ? { stopSessions: true } : {}),
  }, { signal: params.signal, ...(params.target ? { target: params.target } : {}) });
  if (result?.error) {
    throw new Error(result.error);
  }
  const reply = result && typeof result === 'object'
    ? result as Readonly<{ status?: unknown; sessionResults?: unknown }>
    : undefined;
  await throwIfDaemonStopRefused(reply, params.target?.pid);
  return reply;
}

export async function throwIfDaemonStopRefused(reply: unknown, pid?: number): Promise<void> {
  if (!reply || typeof reply !== 'object' || !('status' in reply) || reply.status !== 'session_cleanup_incomplete') return;
  const { StopSessionResultSchema } = await import('./sessions/stopSessionContract');
  const incompleteSessions: DaemonStopIncompleteSession[] = [];
  if ('sessionResults' in reply && Array.isArray(reply.sessionResults)) {
    for (const entry of reply.sessionResults) {
      if (typeof entry?.sessionId !== 'string') continue;
      const parsed = StopSessionResultSchema.safeParse(entry.result);
      if (parsed.success && (parsed.data.status === 'incomplete' || parsed.data.status === 'requested')) {
        incompleteSessions.push({ sessionId: entry.sessionId, result: parsed.data });
      }
    }
  }
  throw new DaemonStopIncompleteError({ reason: 'session_cleanup_incomplete', pid, incompleteSessions });
}

export async function stopDaemonHttp(params: DaemonStopRequest = {}): Promise<void> {
  await postDaemonStop(params);
}

/** Removing a service requires its exact daemon to acknowledge physical Session cleanup. */
export async function stopPublishedDaemonWithSessions(
  target: NonNullable<Awaited<ReturnType<typeof readDaemonStateFn>>>,
  lockFile: string,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const observation = createPublishedDaemonOwnerObservation(target, lockFile);
  if (!await observation.isPresent()) {
    await observation.reclaimIfDead();
    return;
  }
  if (!target.controlToken) {
    throw new DaemonStopIncompleteError({ reason: 'graceful_stop_unconfirmed', pid: target.pid });
  }

  const reply = await postDaemonStop({ stopSessions: true, target, signal });
  if (reply?.status !== 'stopping' || !Array.isArray(reply.sessionResults)) {
    throw new DaemonStopIncompleteError({ reason: 'graceful_stop_unconfirmed', pid: target.pid });
  }

  await waitForAcceptedDaemonStop(target.pid, observation, signal);
}

/**
 * Best-effort health check for a running daemon.
 * Returns false for busy/unknown daemons, rejected control tokens, or stale dead-PID state.
 * Client health checks must not remove daemon-owned state while the recorded PID is alive.
 */
export async function checkIfDaemonRunningAndCleanupStaleState(): Promise<boolean> {
  const inspection = await inspectDaemonRunningStateAndCleanupStaleState();
  return inspection.status === 'running';
}

export async function cleanupDaemonState(): Promise<void> {
  const [{ clearReplaceableDaemonLock }, { logger }] = await Promise.all([
    import('@/persistence'),
    import('@/ui/logger'),
  ]);
  try {
    await clearReplaceableDaemonLock();
    logger.debug('[DAEMON RUN] Replaceable daemon lock removed');
  } catch (error) {
    logger.debug('[DAEMON RUN] Error cleaning up daemon lock metadata', error);
  }
}

export type DaemonStopSessionProcess = Readonly<{ pid: number; owner: ProcessOwnerRef }>;
export type DaemonStopSessionSurvivor = DaemonStopSessionProcess & Readonly<{ reasonCode: string }>;
type DaemonStopIncompleteSession = Readonly<{
  sessionId: string;
  result: Extract<StopSessionResult, { status: 'incomplete' | 'requested' }>;
}>;

export type DaemonStopResult = Readonly<
  | { status: 'not_running'; endedSessionProcesses?: readonly DaemonStopSessionProcess[] }
  | { status: 'stopped'; method: 'graceful' | 'force' }
>;

export type DaemonStopIncompleteReason =
  | 'startup_in_progress'
  | 'process_identity_unavailable'
  | 'process_identity_unverified'
  | 'graceful_stop_unconfirmed'
  | 'session_cleanup_incomplete'
  | 'force_kill_unconfirmed'
  | 'control_client_failure';

/** A daemon may still hold process-local custody, so callers must surface this result. */
export class DaemonStopIncompleteError extends Error {
  readonly code = 'daemon_stop_incomplete';
  readonly reason: DaemonStopIncompleteReason;
  readonly pid: number | undefined;
  /** Session processes that outlived a no-daemon `--kill-sessions` stop. */
  readonly survivors: readonly DaemonStopSessionSurvivor[] | undefined;
  readonly incompleteSessions: readonly DaemonStopIncompleteSession[] | undefined;

  constructor(input: Readonly<{
    reason: DaemonStopIncompleteReason;
    pid?: number;
    survivors?: readonly DaemonStopSessionSurvivor[];
    incompleteSessions?: readonly DaemonStopIncompleteSession[];
  }>) {
    const survivors = input.survivors?.length
      ? `; Session processes still running: ${input.survivors.map(survivor => `PID ${survivor.pid}`).join(', ')}`
      : '';
    const sessions = input.incompleteSessions?.length
      ? `; Sessions with incomplete cleanup: ${input.incompleteSessions.map(({ sessionId, result }) => `${sessionId} (${result.status === 'requested' ? 'still stopping' : result.reason})`).join(', ')}`
      : '';
    const recovery = input.incompleteSessions
      ? `. The daemon is still running. Check the Sessions and retry, or run \`${readCliToolName()} daemon stop\` to stop only the daemon.`
      : '';
    super(
      input.pid === undefined
        ? `Daemon stop is incomplete (${input.reason})${survivors}${sessions}${recovery}`
        : `Daemon stop is incomplete for PID ${input.pid} (${input.reason})${survivors}${sessions}${recovery}`,
    );
    this.name = 'DaemonStopIncompleteError';
    this.reason = input.reason;
    this.pid = input.pid;
    this.survivors = input.survivors;
    this.incompleteSessions = input.incompleteSessions;
  }
}

export function isDaemonStopIncompleteError(error: unknown): error is DaemonStopIncompleteError {
  return (
    error instanceof DaemonStopIncompleteError
    || (
      typeof error === 'object'
      && error !== null
      && (error as { code?: unknown }).code === 'daemon_stop_incomplete'
    )
  );
}

function isProcessNotFound(error: unknown): boolean {
  const errno = error as NodeJS.ErrnoException | undefined;
  return errno?.code === 'ESRCH' || /\bESRCH\b/u.test(errno?.message ?? '');
}

async function confirmedForceStop(pid: number, observation?: PublishedDaemonOwnerObservation): Promise<DaemonStopResult> {
  if (observation) await observation.reclaimIfDead();
  else {
    const { readDaemonState, reclaimDeadDaemonPublication } = await import('@/persistence');
    const state = await readDaemonState();
    if (!state || state.pid === pid) await reclaimDeadDaemonPublication({ expectedState: state, expectedPid: pid });
  }
  const { logger } = await import('@/ui/logger');
  logger.debug('Force killed daemon (SIGTERM/SIGKILL)');
  return { status: 'stopped', method: 'force' };
}

async function readForceStopProcessIdentity(
  pid: number,
): Promise<NonNullable<Awaited<ReturnType<typeof import('@/daemon/processIdentity').readProcessIdentityByPid>>>> {
  try {
    const { readProcessIdentityByPid } = await import('@/daemon/processIdentity');
    const processIdentity = await readProcessIdentityByPid(pid);
    if (processIdentity) return processIdentity;
  } catch (error) {
    const { logger } = await import('@/ui/logger');
    logger.debug('[CONTROL CLIENT] Could not read process identity before force stop', error);
  }
  throw new DaemonStopIncompleteError({ reason: 'process_identity_unavailable', pid });
}

async function assertForceStopIdentity(
  pid: number,
  expectedState?: Awaited<ReturnType<typeof readDaemonStateFn>>,
): Promise<NonNullable<Awaited<ReturnType<typeof readDaemonStateFn>>>> {
  const [
    {
      daemonStateMatchesOwner,
      readDaemonLockOwnerIdentity,
      readDaemonState,
    },
    { logger },
  ] = await Promise.all([
    import('@/persistence'),
    import('@/ui/logger'),
  ]);

  let recordedState: NonNullable<Awaited<ReturnType<typeof readDaemonStateFn>>>;
  let lockIdentity: NonNullable<ReturnType<typeof readDaemonLockOwnerIdentity>>;
  try {
    const state = expectedState ?? await readDaemonState();
    if (!state || state.pid !== pid) {
      throw new DaemonStopIncompleteError({ reason: 'process_identity_unverified', pid });
    }
    const currentState = await readDaemonState();
    if (!currentState || !daemonStateMatchesOwner(currentState, state)) {
      throw new DaemonStopIncompleteError({ reason: 'process_identity_unverified', pid });
    }
    const currentLockIdentity = readDaemonLockOwnerIdentity();
    if (!currentLockIdentity || currentLockIdentity.pid !== pid) {
      throw new DaemonStopIncompleteError({ reason: 'process_identity_unverified', pid });
    }
    recordedState = state;
    lockIdentity = currentLockIdentity;
  } catch (error) {
    if (isDaemonStopIncompleteError(error)) throw error;
    logger.debug('[CONTROL CLIENT] Could not read daemon lifecycle identity before force stop', error);
    throw new DaemonStopIncompleteError({ reason: 'process_identity_unavailable', pid });
  }

  let proc: Awaited<ReturnType<typeof import('@/daemon/doctor').findHappyProcessByPid>>;
  try {
    const { findHappyProcessByPid } = await import('@/daemon/doctor');
    proc = await findHappyProcessByPid(pid);
  } catch (error) {
    logger.debug('[CONTROL CLIENT] Could not verify daemon process identity before force stop', error);
    throw new DaemonStopIncompleteError({ reason: 'process_identity_unavailable', pid });
  }
  const [
    { projectPath, projectPathFromModuleUrl },
    {
      daemonProcessMatchesCurrentScope,
      isDaemonCommandForCurrentRuntimeRoot,
      isDaemonProcessForCurrentRuntimeRoot,
    },
    {
      processGenerationMatches,
      readProcessInstanceFingerprintSync,
    },
  ] = await Promise.all([
    import('@/projectPath'),
    import('@/daemon/ownership/daemonProcessScopeIdentity'),
    import('@happier-dev/cli-common/processInstance'),
  ]);
  const isDaemonProcess = proc?.type === 'daemon' || proc?.type === 'dev-daemon';
  // Stop follows the published owner across CLI upgrades and immutable runner
  // snapshots. The caller's runtime root is not the daemon's process identity.
  // Scope, lifecycle lock and OS birth checks below remain mandatory.
  const ownerRuntimeRoot = recordedState.startedWithRuntimeEntrypoint
    ? projectPathFromModuleUrl(pathToFileURL(recordedState.startedWithRuntimeEntrypoint).href)
    : projectPath();
  const matchesRecordedScope = !!proc
    && daemonProcessMatchesCurrentScope(proc, { requireRecordedScopeFacts: true });
  // Windows' supported CIM inventory provides an exact PID, command and
  // creation time but cannot read a process environment. State + structured
  // lifecycle lock + the exact process birth below establish the current
  // lifecycle owner there; the long-lived recorded-runtime command excludes
  // arbitrary Happy processes and transient wrappers without inventing a
  // parallel process registry.
  const matchesWindowsExactRuntime = !!proc
    && process.platform === 'win32'
    // A present record remains authoritative: Windows may compensate only for
    // its inventory's documented inability to read any process environment,
    // never for a recorded mismatch or missing required scope fact.
    && !proc.daemonOwnershipEnvironmentVariables
    && isDaemonProcessForCurrentRuntimeRoot(proc, ownerRuntimeRoot);
  if (
    !proc
    || proc.pid !== pid
    || !isDaemonProcess
    || (!matchesRecordedScope && !matchesWindowsExactRuntime)
  ) {
    logger.warn(`[CONTROL CLIENT] Refusing to force-kill PID ${pid} (daemon identity does not match the active lifecycle owner)`);
    throw new DaemonStopIncompleteError({ reason: 'process_identity_unverified', pid });
  }

  const processIdentity = await readForceStopProcessIdentity(pid);
  const processStartedAtMs = processIdentity.processStartTimeMs;
  const lockFingerprint = lockIdentity.processInstanceFingerprint;
  const currentFingerprint = lockFingerprint
    ? readProcessInstanceFingerprintSync(pid, { expectedFingerprint: lockFingerprint })
    : null;
  if (
    processIdentity.pid !== pid
    || typeof processStartedAtMs !== 'number'
    || !Number.isSafeInteger(processStartedAtMs)
    || processStartedAtMs < 0
    || !isDaemonCommandForCurrentRuntimeRoot(processIdentity.command, ownerRuntimeRoot)
    || !processGenerationMatches(lockIdentity.processStartedAtMs, processStartedAtMs)
    || (lockFingerprint !== undefined && currentFingerprint !== lockFingerprint)
  ) {
    throw new DaemonStopIncompleteError({ reason: 'process_identity_unverified', pid });
  }

  try {
    const settledState = await readDaemonState();
    const settledLockIdentity = readDaemonLockOwnerIdentity();
    if (
      !settledState
      || !daemonStateMatchesOwner(settledState, recordedState)
      || !settledLockIdentity
      || settledLockIdentity.pid !== lockIdentity.pid
      || settledLockIdentity.processStartedAtMs !== lockIdentity.processStartedAtMs
      || settledLockIdentity.processInstanceFingerprint !== lockIdentity.processInstanceFingerprint
    ) {
      throw new DaemonStopIncompleteError({ reason: 'process_identity_unverified', pid });
    }
  } catch (error) {
    if (isDaemonStopIncompleteError(error)) throw error;
    logger.debug('[CONTROL CLIENT] Daemon lifecycle identity changed before force stop', error);
    throw new DaemonStopIncompleteError({ reason: 'process_identity_unavailable', pid });
  }

  // Keep the exact process-identity recheck as the final awaited boundary
  // before a signal. It binds the current daemon command/type and birth to
  // one live observation, rather than combining an earlier inventory command
  // with a later, unrelated PID observation.
  const recheckedProcessIdentity = await readForceStopProcessIdentity(pid);
  if (
    recheckedProcessIdentity.pid !== pid
    || recheckedProcessIdentity.processStartTimeMs !== processStartedAtMs
    || !isDaemonCommandForCurrentRuntimeRoot(recheckedProcessIdentity.command, ownerRuntimeRoot)
  ) {
    throw new DaemonStopIncompleteError({ reason: 'process_identity_unverified', pid });
  }
  return recordedState;
}

async function forceKillKnownDaemonPid(
  pid: number,
  expectedState?: Awaited<ReturnType<typeof readDaemonStateFn>>,
  observation?: PublishedDaemonOwnerObservation,
): Promise<DaemonStopResult> {
  if (observation && !isPidPresent(pid)) {
    if (await observation.isPresent()) throw new DaemonStopIncompleteError({ reason: 'process_identity_unverified', pid });
    await observation.reclaimIfDead();
    return { status: 'stopped', method: 'graceful' };
  }
  // A recorded lifecycle owner that is PROVABLY gone is a completed stop, not an identity
  // mismatch: there is no process left to signal and nothing left to protect. The identity gate
  // below reads a process inventory, and an inventory that finds nothing cannot tell "the pid
  // exited" apart from "the pid is not ours" or "the inventory failed" — so it refused all three
  // and left `happier daemon restart` reporting a failed stop for a daemon it had already
  // stopped. Only proven absence short-circuits here: `isPidProvablyAbsent` requires ESRCH, so
  // access-denied and unreadable-inventory verdicts stay inconclusive and still refuse below.
  // Departed-publication cleanup is exact-owner guarded, so a replacement state or lock survives.
  if (isPidProvablyAbsent(pid)) {
    const { logger } = await import('@/ui/logger');
    logger.debug(`[CONTROL CLIENT] Daemon PID ${pid} has already exited; recording the stop as complete`);
    return await confirmedForceStop(pid, observation);
  }

  const forceState = await assertForceStopIdentity(pid, expectedState);
  const { logger } = await import('@/ui/logger');

  try {
    process.kill(pid, 'SIGTERM');
  } catch (error) {
    if (isProcessNotFound(error)) {
      return await confirmedForceStop(pid, observation);
    }
    logger.debug('[CONTROL CLIENT] SIGTERM could not stop daemon', error);
    throw new DaemonStopIncompleteError({ reason: 'force_kill_unconfirmed', pid });
  }

  try {
    await waitForProcessDeath(pid, 2000);
    return await confirmedForceStop(pid, observation);
  } catch (error) {
    logger.debug('[CONTROL CLIENT] Daemon remained live after SIGTERM; escalating to SIGKILL', error);
  }

  // SIGTERM may still be draining when the death wait expires; a daemon that exits in that gap is
  // stopped, and re-asserting identity against a vanished process would report the same false
  // refusal this function opens by rejecting.
  if (isPidProvablyAbsent(pid)) {
    logger.debug(`[CONTROL CLIENT] Daemon PID ${pid} exited after SIGTERM; recording the stop as complete`);
    return await confirmedForceStop(pid, observation);
  }

  await assertForceStopIdentity(pid, forceState);

  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if (isProcessNotFound(error)) {
      return await confirmedForceStop(pid, observation);
    }
    logger.debug('[CONTROL CLIENT] SIGKILL could not stop daemon', error);
    throw new DaemonStopIncompleteError({ reason: 'force_kill_unconfirmed', pid });
  }

  try {
    await waitForProcessDeath(pid, 2000);
    return await confirmedForceStop(pid, observation);
  } catch (error) {
    logger.debug('[CONTROL CLIENT] Daemon remained live after SIGKILL', error);
    throw new DaemonStopIncompleteError({ reason: 'force_kill_unconfirmed', pid });
  }
}

export async function forceStopKnownDaemonPid(pid: number): Promise<DaemonStopResult> {
  return await forceKillKnownDaemonPid(pid);
}

async function requestDaemonStopAcknowledgement(params: NonNullable<Parameters<typeof stopDaemonHttp>[0]>): Promise<void> {
  const timeoutMs = resolveDaemonStopAcknowledgementTimeoutMs(params);
  if (timeoutMs === null) return await stopDaemonHttp(params);
  const acknowledgementDeadline = AbortSignal.timeout(timeoutMs);
  const signal = params.signal ? AbortSignal.any([params.signal, acknowledgementDeadline]) : acknowledgementDeadline;
  try {
    await stopDaemonHttp({ ...params, signal });
  } catch (error) {
    if (acknowledgementDeadline.aborted && !params.signal?.aborted) {
      const { logger } = await import('@/ui/logger');
      logger.warn(`[CONTROL CLIENT] Daemon stop acknowledgement timed out after ${timeoutMs} ms; checking process identity before force stop`);
    }
    throw error;
  }
}

export async function waitForAcceptedDaemonStop(pid: number, observation: PublishedDaemonOwnerObservation, signal?: AbortSignal): Promise<void> {
  observation.acknowledgeStop();
  await waitForProcessDeath(pid, resolveDaemonStopWaitForDeathTimeoutMs(), observation, signal);
  await observation.reclaimIfDead();
}

async function stopObservedDaemon(
  state: NonNullable<Awaited<ReturnType<typeof readDaemonStateFn>>>,
  observation: PublishedDaemonOwnerObservation,
  params: DaemonStopRequest,
): Promise<DaemonStopResult> {
  try {
    await requestDaemonStopAcknowledgement({ ...params, target: state });
    await waitForAcceptedDaemonStop(state.pid, observation, params.signal);
    return { status: 'stopped', method: 'graceful' };
  } catch (error) {
    if (isDaemonStopIncompleteError(error)) throw error;
    params.signal?.throwIfAborted();
    const { logger } = await import('@/ui/logger');
    logger.debug('HTTP stop failed, will force kill', error);
    return await forceKillKnownDaemonPid(state.pid, state, observation);
  }
}

/**
 * With no daemon, its Session processes have no live owner left to stop them.
 * The left-behind owner ends what remains; anything it cannot end is reported.
 */
async function notRunning(stopSessions: boolean): Promise<DaemonStopResult> {
  if (!stopSessions) return { status: 'not_running' };
  const [{ endHomeLeftBehindProcesses }, { listSessionMarkers }, { configuration }] = await Promise.all([
    import('@/daemon/processes/leftBehind/endHomeLeftBehind'),
    import('@/daemon/sessionRegistry'),
    import('@/configuration'),
  ]);
  const result = await endHomeLeftBehindProcesses({ happierHomeDir: configuration.happyHomeDir, markers: await listSessionMarkers() });
  if (result.status === 'incomplete') {
    throw new DaemonStopIncompleteError({ reason: 'session_cleanup_incomplete', survivors: result.survivors });
  }
  return { status: 'not_running', endedSessionProcesses: result.ended };
}

export async function stopDaemon(params: {
  logout?: boolean;
  stopSessions?: boolean;
  signal?: AbortSignal;
} = {}): Promise<DaemonStopResult> {
  params.signal?.throwIfAborted();
  if (!hasAnyDaemonLifecycleArtifactSync()) {
    return await notRunning(params.stopSessions === true);
  }
  const lightCtx = resolveLightweightActiveServerContext();
  if (lightCtx) {
    const lightRead = readLightweightDaemonStateSync(lightCtx);
    if (lightRead.ok && lightRead.state && lightRead.state.httpPort > 0) {
      const state = lightRead.state;
      const observation = createPublishedDaemonOwnerObservation(state, lightCtx.daemonLockFile);
      if (!await observation.isPresent()) {
        await observation.reclaimIfDead();
        return await notRunning(params.stopSessions === true);
      }
      return await stopObservedDaemon(state, observation, params);
    }
  }
  const [{ readDaemonLockPid, readDaemonState, reclaimDeadDaemonPublication }, { configuration }, { logger }] = await Promise.all([
    import('@/persistence'),
    import('@/configuration'),
    import('@/ui/logger'),
  ]);
  try {
    params.signal?.throwIfAborted();
    const state = await readDaemonState();
    if (!state) {
      const lockStartup = await inspectDaemonLockStartupProgress();
      if (lockStartup) {
        logger.debug('[CONTROL CLIENT] Daemon is still starting without state; refusing to stop startup lock PID');
        throw new DaemonStopIncompleteError({ reason: 'startup_in_progress', pid: lockStartup.pid });
      }

      const lockPid = readDaemonLockPid();
      if (!lockPid) {
        logger.debug('No daemon state found');
        return await notRunning(params.stopSessions === true);
      }

      const observedLock = await readDaemonLockFileSnapshot(configuration.daemonLockFile);
      if (await legacyDaemonLockProvesPidReuse(lockPid, observedLock)) {
        await reclaimDeadDaemonPublication({ expectedPid: lockPid, expectedLock: observedLock });
        return await notRunning(params.stopSessions === true);
      }

      logger.debug(`No daemon state found; falling back to daemon lock PID ${lockPid}`);
      return await forceKillKnownDaemonPid(lockPid);
    }

    const observation = createPublishedDaemonOwnerObservation(state, configuration.daemonLockFile);
    if (!await observation.isPresent()) {
      await observation.reclaimIfDead();
      return await notRunning(params.stopSessions === true);
    }
    logger.debug(`Stopping daemon with PID ${state.pid}`);

    return await stopObservedDaemon(state, observation, params);
  } catch (error) {
    params.signal?.throwIfAborted();
    if (isDaemonStopIncompleteError(error)) throw error;
    logger.debug('Error stopping daemon', error);
    throw new DaemonStopIncompleteError({ reason: 'control_client_failure' });
  }
}

export type PublishedDaemonOwnerObservation = Readonly<{
  isPresent: () => Promise<boolean>;
  hasHiddenPid: () => boolean;
  acknowledgeStop: () => void;
  reclaimIfDead: () => Promise<void>;
}>;

/** Stop captures exact publication ownership before requesting shutdown. */
export function createPublishedDaemonOwnerObservation(
  state: Readonly<{ pid: number; httpPort: number; startedAt?: number; controlToken?: string }>,
  lockFile: string,
  options: Readonly<{ unobservablePidIsUnverified?: boolean }> = {},
): PublishedDaemonOwnerObservation {
  const observedLock = readDaemonLockFileSnapshot(lockFile);
  const observedOwner = observedLock.then((lock) =>
    lock && parseDaemonLockSnapshot(lock.raw).pid === state.pid ? lock : null,
  );
  let hiddenPid = false;
  let unobservablePid = false;
  let shutdownAcknowledged = false;
  return {
    hasHiddenPid: () => hiddenPid,
    acknowledgeStop: () => {
      shutdownAcknowledged = true;
      if (unobservablePid) hiddenPid = true;
    },
    async reclaimIfDead() {
      if (hiddenPid || options.unobservablePidIsUnverified) return;
      const stateFile = lockFile.slice(0, -'.lock'.length);
      if (!existsSync(stateFile) && !existsSync(lockFile)) return;
      const { reclaimDeadDaemonPublication } = await import('@/persistence');
      await reclaimDeadDaemonPublication({
        stateFile: lockFile.slice(0, -'.lock'.length),
        expectedState: state,
        expectedLock: await observedLock,
      });
    },
    async isPresent() {
      const owner = await observedOwner;
      // A replacement can still discover the departing PID after its lock is gone.
      if (shutdownAcknowledged && !hiddenPid) return !isPidProvablyAbsent(state.pid);
      const inspection = await inspectPublishedDaemonPresence(state, owner);
      if (inspection.status === 'running') {
        if (inspection.hiddenPid) hiddenPid = true;
        return true;
      }
      if (inspection.status === 'unverified') {
        unobservablePid = true;
        return true;
      }
      if (!hiddenPid) return options.unobservablePidIsUnverified === true;
      if (!owner) return true;
      // For a hidden PID, release of the observed lock confirms final cleanup.
      try {
        const snapshot = readDaemonLockSnapshotStrict(lockFile);
        return snapshot !== null && (snapshot.pid === null || snapshot.raw === owner.raw);
      } catch {
        return true;
      }
    },
  };
}

export async function waitForProcessDeath(
  pid: number,
  timeout: number | null,
  observation?: PublishedDaemonOwnerObservation,
  signal?: AbortSignal,
): Promise<void> {
  if (observation) {
    const started = Date.now();
    while (timeout === null || Date.now() - started < timeout) {
      signal?.throwIfAborted();
      if (!await observation.isPresent()) return;
      await delay(100, undefined, { signal });
    }
    if (!await observation.isPresent()) return;
    throw new Error('Daemon lifecycle did not finish within timeout');
  }
  const start = Date.now();
  while (timeout === null || Date.now() - start < timeout) {
    signal?.throwIfAborted();
    const liveness = probeProcessLiveness(pid);
    if (liveness === 'absent') return;
    // A pid we may not signal cannot be watched to its death here; fail as before rather than wait.
    if (liveness === 'access_denied') throw new Error(`Process ${pid} cannot be observed by this user`);
    await delay(100, undefined, { signal });
  }
  throw new Error('Process did not die within timeout');
}
