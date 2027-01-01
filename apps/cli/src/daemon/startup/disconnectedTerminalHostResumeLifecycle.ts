import { createSessionStopOperationBarrier } from '../sessions/sessionStopOperationBarrier';
import { createStopSession } from '../sessions/stopSession';
import type { StopSessionOptions } from '../sessions/stopSession';
import type { OwnerRemainderPort } from '../processes/endOwnerRemainder';
import type { TrackedSession } from '../types';
import {
  isTerminalHostPhysicallyRetiredStopResult,
  type StopSessionResult,
} from '../sessions/stopSessionContract';
import type {
  DisconnectedTerminalHostCandidate,
  RetainedTerminalHandoverAdmission,
  resolveDisconnectedTerminalHostResumeGate,
} from '../sessions/disconnectedTerminalHostSupervision';

type ResumeGate = ReturnType<typeof resolveDisconnectedTerminalHostResumeGate>;

type RetireCandidateInput = Readonly<{
  sessionId: string;
  attachmentId?: string;
}>;

type StopLifecycleResult = Readonly<{
  stopResult: StopSessionResult;
  retireCandidate?: RetireCandidateInput;
}>;

export function stopDisconnectedTerminalHostCandidate(
  candidate: DisconnectedTerminalHostCandidate,
  params: Pick<Parameters<typeof createStopSession>[0],
    'terminalHostAdapters' | 'readHostAttachmentState' | 'removeHostAttachmentInfo' |
    'areTrackedRunnersExited' | 'waitForTrackedRunnersExit' | 'retireExactTerminalControlServiceability'>
    & Readonly<{ ownerRemainder: Pick<OwnerRemainderPort, 'end'> }>,
  options?: StopSessionOptions,
): Promise<StopSessionResult> {
  const { ownerRemainder, ...stopBoundaries } = params;
  const tracked: TrackedSession = {
    trackingKey: candidate.trackingKey,
    startedBy: 'daemon',
    happySessionId: candidate.sessionId,
    pid: candidate.pid,
  };
  return createStopSession({
    ...stopBoundaries,
    ...(candidate.admittedHandover ? { ownerRemainderAfterTerminalDisposal: ownerRemainder } : {}),
    trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
    expectedTerminalAttachmentId: candidate.attachmentId,
    provenTerminalHostKindsByPid: new Map([[candidate.pid, candidate.handle.kind]]),
    ...(candidate.terminalMode ? { provenTerminalModesByPid: new Map([[candidate.pid, candidate.terminalMode]]) } : {}),
    requireTerminalTopologyProof: true,
  })(candidate.sessionId, options);
}

export function createDisconnectedTerminalHostResumeLifecycle(input: Readonly<{
  unresolvedTerminalHostSessionIds: ReadonlySet<string>;
  clearUnresolvedTerminalHostSession: (sessionId: string) => void;
  findDisconnectedCandidate: (sessionId: string) => DisconnectedTerminalHostCandidate | null;
  resolveResumeGateForCandidate: (
    candidate: DisconnectedTerminalHostCandidate,
    handover?: Readonly<{ isCurrent: () => boolean }>,
  ) => Promise<ResumeGate>;
  retireCandidate: (input: RetireCandidateInput) => void | Promise<void>;
}>) {
  const barrier = createSessionStopOperationBarrier();

  return {
    registerPhysicalStopEffect: barrier.registerPhysicalStopEffect,
    waitForStop: async (sessionId: string): Promise<void> => {
      await barrier.wait(sessionId);
    },
    spareForHandover: async <Remainder>(
      candidate: DisconnectedTerminalHostCandidate,
      canSpare: () => boolean,
      endRemainder: (sparedPanePid: number) => Promise<Remainder>,
    ): Promise<Readonly<{ remainder: Remainder; admission: DisconnectedTerminalHostCandidate }> | null> => {
      // Stop may itself wait for this exit. It owns destruction, so never wait for it here.
      const isCurrent = () => canSpare() && !barrier.has(candidate.sessionId);
      if (!isCurrent()) return null;
      const gate = await input.resolveResumeGateForCandidate(candidate, { isCurrent }).catch(() => null);
      if (!isCurrent() || gate?.action !== 'resume' || gate.retainedTerminalRecovery !== 'adopt'
        || gate.panePid === undefined) return null;
      const remainder = await endRemainder(gate.panePid);
      // If Stop won during the spared reap, the exiting runner finishes a full reap before its observer settles.
      if (!isCurrent()) return null;
      const admittedHandover: RetainedTerminalHandoverAdmission = {
        action: 'resume', retainedTerminalRecovery: 'adopt', panePid: gate.panePid,
      };
      return { remainder, admission: { ...candidate, admittedHandover } };
    },
    selectHandoverCustody: (
      admission: DisconnectedTerminalHostCandidate | undefined,
      currentAttachmentId: string | undefined,
      isCurrentOwner: boolean,
    ): DisconnectedTerminalHostCandidate | undefined => {
      // Custody must remain findable by a late Stop after the old runner leaves tracking.
      // This does not bypass Stop: Resume still waits at the barrier before selecting a candidate.
      return admission && isCurrentOwner && admission.attachmentId === currentAttachmentId
        ? admission : undefined;
    },
    resolveResumePreGate: async (
      existingSessionIdRaw: string,
      repairUnresolvedTopology?: (sessionId: string) => Promise<StopSessionResult>,
    ): Promise<null | Readonly<{ type: 'resume'; retainedTerminalRecovery: 'adopt' }> | {
      type: 'error';
      errorMessage: string;
    }> => {
      const existingSessionId = existingSessionIdRaw.trim();
      if (!existingSessionId) return null;
      await barrier.wait(existingSessionId);
      if (input.unresolvedTerminalHostSessionIds.has(existingSessionId)) {
        const repairResult = repairUnresolvedTopology
          ? await repairUnresolvedTopology(existingSessionId)
          : null;
        if (
          repairResult
          && (
            repairResult.status === 'not_found'
            || isTerminalHostPhysicallyRetiredStopResult(repairResult)
          )
        ) {
          input.clearUnresolvedTerminalHostSession(existingSessionId);
        } else {
          return {
            type: 'error',
            errorMessage: 'The existing session has preserved terminal topology that cannot be verified. Reconnect to the original terminal host and retry Resume, or Stop the session if that action is available before resuming on a fresh host.',
          };
        }
      }
      const disconnectedCandidate = input.findDisconnectedCandidate(existingSessionId);
      if (!disconnectedCandidate) return null;
      const gate = await input.resolveResumeGateForCandidate(disconnectedCandidate);
      if (gate.action === 'resume') {
        return gate.retainedTerminalRecovery === 'adopt'
          ? { type: 'resume', retainedTerminalRecovery: 'adopt' }
          : null;
      }
      return {
        type: 'error',
        errorMessage: `The existing session has a preserved terminal host that cannot be resumed (${gate.reason}). Reconnect to the original terminal host and retry Resume, or Stop the session if that action is available before resuming on a fresh host.`,
      };
    },
    runStop: async (
      sessionId: string,
      stop: () => Promise<StopLifecycleResult>,
      physicalEffect?: Promise<void>,
    ): Promise<StopSessionResult> =>
      await barrier.run(sessionId, async () => {
        const result = await stop();
        if (result.retireCandidate && isTerminalHostPhysicallyRetiredStopResult(result.stopResult)) {
          await input.retireCandidate(result.retireCandidate);
        }
        return result.stopResult;
      }, physicalEffect),
  };
}
