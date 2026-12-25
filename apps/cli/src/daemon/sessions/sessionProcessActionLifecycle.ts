import type { ProcessStartIdentity } from '@/processes/census/processCensus';
import type { SessionRunnerRespawnManager } from '../processSupervision/sessionRunnerRespawn';
import type { TrackedSession } from '../types';
import type { ExactTrackedRunnerStopWitness, StopSessionOptions } from './stopSession';
import type { StopSessionResult } from './stopSessionContract';
import type { ProcessActionExecution } from '../processes/actions/processActionExecutor';
import { readSessionStopRequestSource } from './stopSessionDiagnostics';
import type { SessionStopIntent } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { isCurrentTrackedSession, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';
import { isCustodianMachineAdmission } from '../lifecycle/requesterWorkAttribution';
import { isAnotherAccountsSession } from '../sessionEncryption/requesterSessionAccountContextCustody';

type ExactTarget = Readonly<{ pid: number; start: ProcessStartIdentity }>;
type Execution = Readonly<{ signal?: AbortSignal;
  actionContext?: ProcessActionExecution['actionContext']; rpcContext?: ProcessActionExecution['rpcContext'];
  physicalStopEffect?: ProcessActionExecution['physicalStopEffect'] }>;
type BoundRunner = ExactTrackedRunnerStopWitness & Readonly<{
  trackedPid: number;
  sessionId: string | undefined;
  runnerIdentity: TrackedSession['runnerProcessIdentity'];
}>;
export type SessionProcessActionLifecycle = Readonly<{
  prepareKill(input: Readonly<{ targets: readonly ExactTarget[] }> & Execution): Promise<(() => Promise<boolean>) | null>;
  stopExactSession(input: ExactTarget & Readonly<{ sessionId: string }> & Execution): Promise<StopSessionResult>;
}>;

/** Action intent lives on the existing tracked generation and stop/respawn owners. */
export function createSessionProcessActionLifecycle(params: Readonly<{
  trackedSessionsByKey: TrackedSessionMap;
  markStopRequested: SessionRunnerRespawnManager['markStopRequested'];
  prepareStopIntent(sessionId: string, execution: Execution, stopIntent: SessionStopIntent): Promise<void>;
  /** Best effort: a start that was asked for before this Stop is given up at its Home. */
  endWaitingStart(sessionId: string, tracked: TrackedSession): Promise<void>;
  registerPhysicalStopEffect(sessionId: string, completion: Promise<void>): void;
  stopSession(sessionId: string, options?: StopSessionOptions, physicalEffect?: Promise<void>): Promise<StopSessionResult>;
}>): SessionProcessActionLifecycle {
  const executionCurrent = async (input: Execution) => !input.signal?.aborted;
  const isAutomaticHostCleanup = (input: Execution) => input.actionContext?.authority === 'account_automation'
    && input.actionContext.actionCaller?.kind !== 'session';
  const isCleanup = (input: Execution, witness: BoundRunner) => {
    if (isAutomaticHostCleanup(input)) return true;
    const admission = input.rpcContext?.machineAdmission;
    // The Machine custodian may retire a guest process. That physical right
    // does not grant the guest Account's metadata mutation authority.
    return !!admission && isCustodianMachineAdmission(admission)
      && isAnotherAccountsSession(witness.tracked, admission.custodianAccountId);
  };
  /** Only a recorded hold keeps an earlier Resume from starting the Session again. Where none is written, that Resume ends here. */
  const recordStop = async (input: Execution, witness: BoundRunner, sessionId: string, stopIntent: SessionStopIntent) => {
    if (!isCleanup(input, witness)) await params.prepareStopIntent(sessionId, input, stopIntent);
    if (!isAutomaticHostCleanup(input) && (isCleanup(input, witness) || stopIntent === 'lifecycle_control')) {
      await params.endWaitingStart(sessionId, witness.tracked);
    }
  };
  function bind(target: ExactTarget, sessionId?: string): BoundRunner[] | null {
    const matches = [...params.trackedSessionsByKey.values()].filter(row =>
      (row.pid === target.pid || row.sessionRunnerPid === target.pid)
      && (sessionId === undefined || row.happySessionId === sessionId));
    const witnesses: BoundRunner[] = [];
    for (const tracked of matches) {
      const start = tracked.pid === target.pid ? tracked.processStartTimeMs : tracked.runnerProcessIdentity?.processStartTimeMs;
      if (start === undefined || start !== target.start.startTimeMs) return null;
      witnesses.push({ tracked, trackedPid: tracked.pid, sessionId: tracked.happySessionId, runnerIdentity: tracked.runnerProcessIdentity,
        sessionRunnerPid: tracked.sessionRunnerPid, processStartTimeMs: tracked.processStartTimeMs,
        processCommandHash: tracked.processCommandHash });
    }
    return witnesses;
  }
  function current(witness: BoundRunner): boolean {
    const row = witness.tracked;
    return row.pid === witness.trackedPid && isCurrentTrackedSession(params.trackedSessionsByKey, row)
      && row.happySessionId === witness.sessionId
      && row.runnerProcessIdentity === witness.runnerIdentity
      && row.sessionRunnerPid === witness.sessionRunnerPid
      && row.processStartTimeMs === witness.processStartTimeMs
      && row.processCommandHash === witness.processCommandHash;
  }
  return {
    async prepareKill(input) {
      let stamped = false;
      const witnesses: BoundRunner[] = [];
      for (const target of input.targets) {
        const bound = bind(target);
        if (bound === null) return null;
        for (const witness of bound) {
          if (!witnesses.some(row => row.tracked === witness.tracked)) witnesses.push(witness);
        }
      }
      const retiredWithoutReplacement = (witness: BoundRunner) => stamped
        && ![...params.trackedSessionsByKey.values()].some(row =>
          !witnesses.some(admitted => admitted.tracked === row && current(admitted))
          && (row === witness.tracked || row.pid === witness.trackedPid
            || row.sessionRunnerPid === witness.sessionRunnerPid && witness.sessionRunnerPid !== undefined
            || witness.sessionId !== undefined && row.happySessionId === witness.sessionId));
      const authorized = async () => await executionCurrent(input)
        && witnesses.every(row => current(row) || retiredWithoutReplacement(row))
        && input.targets.every(target => {
          const now = bind(target);
          return now !== null && now.every(bound => witnesses.some(row => row.tracked === bound.tracked));
        });
      if (!await authorized()) return null;
      if (input.physicalStopEffect) for (const witness of witnesses) {
        if (witness.sessionId) params.registerPhysicalStopEffect(witness.sessionId, input.physicalStopEffect.completion);
      }
      const recorded = input.physicalStopEffect?.recordedSessionIds ?? new Set<string>();
      return async () => {
        if (!await authorized()) return false;
        for (const witness of witnesses) {
          if (!current(witness) || !witness.sessionId) continue;
          try {
            if (!recorded.has(witness.sessionId)) {
              await recordStop(input, witness, witness.sessionId, 'explicit_stop');
              recorded.add(witness.sessionId);
            }
          } catch {
            return false;
          }
          if (!await authorized()) return false;
        }
        for (const witness of witnesses) {
          if (!current(witness)) continue;
          const { tracked, sessionId } = witness;
          tracked.stopRequestedAtMs ??= Date.now();
          if (!isCleanup(input, witness)) tracked.stopRequestedReason = 'user_process_kill';
          if (sessionId) params.markStopRequested(sessionId,
            { reason: isCleanup(input, witness) ? 'daemon_stop_session' : 'user_request', requestedAtMs: tracked.stopRequestedAtMs });
        }
        stamped = true;
        return true;
      };
    },
    async stopExactSession(input) {
      const matches = bind(input, input.sessionId);
      const witness = matches?.length === 1 ? matches[0] : undefined;
      if (!witness
        || !await executionCurrent(input) || !current(witness)) {
        return { status: 'incomplete', reason: 'runner_signal_incomplete' };
      }
      if (input.physicalStopEffect) params.registerPhysicalStopEffect(input.sessionId, input.physicalStopEffect.completion);
      const recorded = input.physicalStopEffect?.recordedSessionIds ?? new Set<string>();
      return await params.stopSession(input.sessionId, {
        source: readSessionStopRequestSource(input.actionContext), transport: 'process_action',
        ...(isAutomaticHostCleanup(input) ? {} : { stoppedByPerson: true as const }),
        expectedTrackedRunner: witness,
        beforeSignalExactTrackedRunner: async () => {
          if (!await executionCurrent(input) || !current(witness)) return false;
          try {
            if (!recorded.has(input.sessionId)) {
              await recordStop(input, witness, input.sessionId, 'lifecycle_control');
              recorded.add(input.sessionId);
            }
          } catch {
            return false;
          }
          if (!await executionCurrent(input) || !current(witness)) return false;
          const requestedAtMs = witness.tracked.stopRequestedAtMs ?? Date.now();
          if (!witness.tracked.hostedSession) witness.tracked.stopRequestedAtMs ??= requestedAtMs;
          params.markStopRequested(input.sessionId, { reason: 'daemon_stop_session', requestedAtMs });
          return true;
        },
      }, input.physicalStopEffect?.completion);
    },
  };
}
