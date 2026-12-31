import { readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';

import type { TrackedSession } from '../types';
import { readProcessRunState as readProcessRunStateDefault, type ProcessRunState } from '../processRunState';
import {
  classifySessionRunnerProcessPresence,
  readSessionRunnerLockStatus,
  type SessionRunnerLockStatus,
  type SessionRunnerProcessInstanceFingerprintReader,
  type SessionRunnerProcessPresence,
} from '../sessionRunnerLock';

import { processGenerationProvesReuse, readProcessIdentityByPid } from '../processIdentity';
import { hashProcessCommand } from '../sessionRegistry';

function normalizeSessionId(raw: unknown): string {
  return String(raw ?? '').trim();
}

function trackedSessionMatchesSessionId(tracked: TrackedSession, sessionId: string): boolean {
  const trackedHappySessionId = typeof tracked.happySessionId === 'string' ? tracked.happySessionId.trim() : '';
  const trackedExistingSessionId =
    tracked.spawnOptions && typeof tracked.spawnOptions.existingSessionId === 'string'
      ? tracked.spawnOptions.existingSessionId.trim()
      : '';
  return trackedHappySessionId === sessionId || trackedExistingSessionId === sessionId;
}

type ReadProcessRunState = (pid: number) => Promise<ProcessRunState>;

async function classifyStoredProcessPresence(params: {
  readProcessRunState: ReadProcessRunState;
  storedProcessStartTimeMs?: number;
  storedProcessInstanceFingerprint?: string;
  storedProcessCommandHash?: string;
  pid: number;
  readProcessIdentityByPid: typeof readProcessIdentityByPid;
  readProcessInstanceFingerprint: SessionRunnerProcessInstanceFingerprintReader;
}): Promise<SessionRunnerProcessPresence> {
  const shouldReadIdentity = params.storedProcessStartTimeMs !== undefined || Boolean(params.storedProcessCommandHash);
  const currentIdentity = shouldReadIdentity ? await params.readProcessIdentityByPid(params.pid).catch(() => null) : null;
  const runState = await (params.readProcessRunState === readProcessRunStateDefault && shouldReadIdentity
    ? readProcessRunStateDefault(params.pid, { observedProcess: currentIdentity })
    : params.readProcessRunState(params.pid)).catch(() => null);
  const observedFingerprint = params.storedProcessInstanceFingerprint
    && runState !== 'dead' && runState !== 'zombie'
    ? params.readProcessInstanceFingerprint(params.pid, params.storedProcessInstanceFingerprint)
    : null;
  const observedCommandHash = runState === 'stopped' && currentIdentity?.command
    ? hashProcessCommand(currentIdentity.command)
    : undefined;
  return classifySessionRunnerProcessPresence({
    runState: runState,
    storedProcessStartTimeMs: params.storedProcessStartTimeMs,
    observedProcessStartTimeMs: currentIdentity?.processStartTimeMs,
    storedProcessInstanceFingerprint: params.storedProcessInstanceFingerprint,
    observedProcessInstanceFingerprint: observedFingerprint ?? undefined,
    storedProcessCommandHash: params.storedProcessCommandHash,
    observedProcessCommandHash: observedCommandHash,
  });
}

export async function classifySessionRunnerLockPresence(params: Readonly<{
  sessionId: string;
  readProcessRunState?: ReadProcessRunState;
  readProcessIdentityByPid?: typeof readProcessIdentityByPid;
  readProcessInstanceFingerprint?: SessionRunnerProcessInstanceFingerprintReader;
  readSessionRunnerLockStatus?: (args: { sessionId: string }) => Promise<SessionRunnerLockStatus>;
  expectedStoppedHolder?: Readonly<{ pid: number; processStartTimeMs?: number }>;
}>): Promise<SessionRunnerProcessPresence> {
  const status = await (params.readSessionRunnerLockStatus ?? readSessionRunnerLockStatus)({ sessionId: params.sessionId }).catch(() => null);
  if (!status) return 'unknown';
  if (!status.ok) return status.reason === 'not_found' ? 'absent' : 'unknown';

  const pid = status.lock.pid;
  const stoppedHolder = params.expectedStoppedHolder;
  if (stoppedHolder && (stoppedHolder.pid !== pid
    || processGenerationProvesReuse(stoppedHolder.processStartTimeMs, status.lock.processStartTimeMs))) return 'unknown';
  return await classifyStoredProcessPresence({
    readProcessRunState: params.readProcessRunState ?? readProcessRunStateDefault,
    storedProcessStartTimeMs: status.lock.processStartTimeMs,
    storedProcessInstanceFingerprint: status.lock.processInstanceFingerprint,
    storedProcessCommandHash: status.lock.processCommandHash,
    pid,
    readProcessIdentityByPid: params.readProcessIdentityByPid ?? readProcessIdentityByPid,
    readProcessInstanceFingerprint: params.readProcessInstanceFingerprint
      ?? ((pid, expectedFingerprint) => readProcessInstanceFingerprintSync(pid, { expectedFingerprint })),
  });
}

async function classifyTrackedSessionPresence(params: {
  sessionId: string;
  tracked: TrackedSession;
  readProcessRunState: ReadProcessRunState;
  readProcessIdentityByPid: typeof readProcessIdentityByPid;
  readProcessInstanceFingerprint: SessionRunnerProcessInstanceFingerprintReader;
}): Promise<SessionRunnerProcessPresence> {
  if (!trackedSessionMatchesSessionId(params.tracked, params.sessionId)) return 'absent';

  return await classifyTrackedSessionProcessPresence(params);
}

export async function classifyTrackedSessionProcessPresence(params: Readonly<{
  tracked: TrackedSession;
  readProcessRunState: ReadProcessRunState;
  readProcessIdentityByPid: typeof readProcessIdentityByPid;
  readProcessInstanceFingerprint?: SessionRunnerProcessInstanceFingerprintReader;
}>): Promise<SessionRunnerProcessPresence> {
  // The host PID can stay alive for other Sessions after this command ends.
  if (params.tracked.hostedSession?.hasReportedCommandEnd()) return 'absent';

  const childPid = typeof params.tracked.childProcess?.pid === 'number' ? params.tracked.childProcess.pid : null;
  const exactRunner = params.tracked.runnerProcessIdentity;
  const reportedRunnerPid = params.tracked.sessionRunnerPid;
  // A report records the runner PID before its OS generation read completes.
  // The wrapper's lifetime and generation cannot establish that runner's absence.
  if (params.tracked.sessionRunnerPid !== undefined
    && exactRunner?.pid !== params.tracked.sessionRunnerPid
    && params.tracked.sessionRunnerPid !== params.tracked.pid) return 'unknown';
  if (params.tracked.windowsTerminalLaunchCustody && !exactRunner
    && (params.tracked.startupCustody || params.tracked.cancelStartupLaunchBeforeAck)) {
    return 'unknown';
  }
  const pidToCheck = exactRunner?.pid ?? childPid ?? params.tracked.pid;
  const presence = await classifyStoredProcessPresence({
    readProcessRunState: params.readProcessRunState,
    storedProcessStartTimeMs: exactRunner?.processStartTimeMs ?? params.tracked.processStartTimeMs,
    storedProcessCommandHash: exactRunner?.processCommandHash ?? params.tracked.processCommandHash,
    pid: pidToCheck,
    readProcessIdentityByPid: params.readProcessIdentityByPid,
    readProcessInstanceFingerprint: params.readProcessInstanceFingerprint ?? ((pid, expectedFingerprint) => readProcessInstanceFingerprintSync(pid, { expectedFingerprint })),
  });
  if (params.tracked.hostedSession?.hasReportedCommandEnd()) return 'absent';
  // Reports can replace runner evidence while either OS read is awaiting.
  // A result for the previous runner cannot establish the latest one's absence.
  if (params.tracked.sessionRunnerPid !== reportedRunnerPid
    || params.tracked.runnerProcessIdentity !== exactRunner) return 'unknown';
  return presence;
}

export async function isSessionRunnerActive(params: Readonly<{
  sessionId: string;
  trackedSessions: Iterable<TrackedSession>;
  readProcessRunState?: ReadProcessRunState;
  readProcessIdentityByPid?: typeof readProcessIdentityByPid;
  readProcessInstanceFingerprint?: SessionRunnerProcessInstanceFingerprintReader;
  readSessionRunnerLockStatus?: (args: { sessionId: string }) => Promise<SessionRunnerLockStatus>;
}>): Promise<boolean> {
  const sessionId = normalizeSessionId(params.sessionId);
  if (!sessionId) return false;

  const readProcessRunState = params.readProcessRunState ?? readProcessRunStateDefault;
  const readProcessIdentity = params.readProcessIdentityByPid ?? readProcessIdentityByPid;
  const readProcessInstanceFingerprint = params.readProcessInstanceFingerprint
    ?? ((pid, expectedFingerprint) => readProcessInstanceFingerprintSync(pid, { expectedFingerprint }));
  const readLockStatus = params.readSessionRunnerLockStatus ?? readSessionRunnerLockStatus;

  for (const tracked of params.trackedSessions) {
    if (await classifyTrackedSessionPresence({
      sessionId,
      tracked,
      readProcessRunState,
      readProcessIdentityByPid: readProcessIdentity,
      readProcessInstanceFingerprint,
    }) === 'present') return true;
  }

  return await classifySessionRunnerLockPresence({
    sessionId,
    readProcessRunState,
    readProcessIdentityByPid: readProcessIdentity,
    readProcessInstanceFingerprint,
    readSessionRunnerLockStatus: readLockStatus,
  }) === 'present';
}

export type SessionRunnerServiceability =
  | Readonly<{ state: 'servable' }>
  | Readonly<{ state: 'recoverable_unservable'; reason: string }>
  | Readonly<{ state: 'unknown'; reason: string }>;

export type SessionRunnerServiceabilityProbe =
  | Readonly<{ state: 'runner_absent' }>
  | Readonly<{ state: 'runner_unknown'; reason: 'runner_presence_unproven' }>
  | Readonly<{ state: 'runner_present'; control: SessionRunnerServiceability }>;

export function resolveSessionRunnerResumeDecision(probe: SessionRunnerServiceabilityProbe):
  | Readonly<{ action: 'spawn' }>
  | Readonly<{ action: 'adopt' }>
  | Readonly<{ action: 'wait_for_exit'; reason: 'rpc_method_unavailable' | 'rpc_failed' }>
  | Readonly<{ action: 'fence'; reason: string }> {
  if (probe.state === 'runner_absent') return { action: 'spawn' };
  if (probe.state === 'runner_unknown') return { action: 'fence', reason: probe.reason };
  if (probe.control.state === 'servable') return { action: 'adopt' };
  if (probe.control.reason === 'rpc_method_unavailable' || probe.control.reason === 'rpc_failed') {
    return { action: 'wait_for_exit', reason: probe.control.reason };
  }
  return { action: 'fence', reason: probe.control.reason };
}

type SessionRunnerPresenceProbeParams = Readonly<{
  sessionId: string;
  trackedSessions: Iterable<TrackedSession>;
  readProcessRunState?: ReadProcessRunState;
  readProcessIdentityByPid?: typeof readProcessIdentityByPid;
  readProcessInstanceFingerprint?: SessionRunnerProcessInstanceFingerprintReader;
  readSessionRunnerLockStatus?: (args: { sessionId: string }) => Promise<SessionRunnerLockStatus>;
}>;

export type SessionRunnerPresenceProbe =
  | Readonly<{ state: 'runner_absent' }>
  | Readonly<{ state: 'runner_unknown'; reason: 'runner_presence_unproven' }>
  | Readonly<{ state: 'runner_present' }>;

export async function probeSessionRunnerPresence(params: SessionRunnerPresenceProbeParams): Promise<SessionRunnerPresenceProbe> {
  const sessionId = normalizeSessionId(params.sessionId);
  const trackedSessions = Array.from(params.trackedSessions);
  const readProcessRunState = params.readProcessRunState ?? readProcessRunStateDefault;
  const readLockStatus = params.readSessionRunnerLockStatus ?? readSessionRunnerLockStatus;
  const readProcessIdentity = params.readProcessIdentityByPid ?? readProcessIdentityByPid;
  const readProcessInstanceFingerprint = params.readProcessInstanceFingerprint
    ?? ((pid, expectedFingerprint) => readProcessInstanceFingerprintSync(pid, { expectedFingerprint }));

  let stoppedHolder: { pid: number; processStartTimeMs?: number } | undefined;
  for (const tracked of trackedSessions) {
    if (!trackedSessionMatchesSessionId(tracked, sessionId)) continue;
    const presence = await classifyTrackedSessionPresence({
      sessionId,
      tracked,
      readProcessRunState,
      readProcessIdentityByPid: readProcessIdentity,
      readProcessInstanceFingerprint,
    });
    if (presence === 'present') {
      return { state: 'runner_present' };
    }
    if (presence === 'recoverable_stopped' && !stoppedHolder) {
      stoppedHolder = {
        pid: tracked.runnerProcessIdentity?.pid ?? tracked.childProcess?.pid ?? tracked.pid,
        processStartTimeMs: tracked.runnerProcessIdentity?.processStartTimeMs ?? tracked.processStartTimeMs,
      };
    } else if (presence !== 'absent') {
      return { state: 'runner_unknown', reason: 'runner_presence_unproven' };
    }
  }

  const lockPresence = await classifySessionRunnerLockPresence({
    sessionId,
    readProcessRunState,
    readProcessIdentityByPid: readProcessIdentity,
    readProcessInstanceFingerprint,
    readSessionRunnerLockStatus: readLockStatus,
    expectedStoppedHolder: stoppedHolder,
  });
  if (lockPresence === 'present') {
    return { state: 'runner_present' };
  }
  if (lockPresence === 'recoverable_stopped' || (!stoppedHolder && lockPresence === 'absent')) {
    return { state: 'runner_absent' };
  }
  return { state: 'runner_unknown', reason: 'runner_presence_unproven' };
}

export async function probeSessionRunnerServiceability(params: SessionRunnerPresenceProbeParams & Readonly<{
  probeCapability: () => Promise<SessionRunnerServiceability>;
}>): Promise<SessionRunnerServiceabilityProbe> {
  const presence = await probeSessionRunnerPresence(params);
  return presence.state === 'runner_present'
    ? { ...presence, control: await params.probeCapability() }
    : presence;
}
