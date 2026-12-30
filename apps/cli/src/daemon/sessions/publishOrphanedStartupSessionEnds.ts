import type { ExactSessionTurnEndMutationV1 } from '@happier-dev/protocol';
import type {
  MachineSessionTerminalAuthorityV1,
  MachineSessionTerminalCaptureResponseV1,
  MachineSessionTerminalFinalizeResponseV1,
} from '@happier-dev/protocol';
import { logger } from '@/ui/logger';
import type { ApiMachineClient } from '@/api/apiMachine';

import {
  removeSessionMarker,
  removeSessionMarkerIfOwned,
  updateSessionMarkerActiveTurn,
} from '../sessionRegistry';
import { stageObservedExit } from './stageObservedExit';
import type { OrphanedDeadDaemonSession } from './reattachFromMarkers';
import { isSessionTerminalPermanentlyUnavailable } from './sessionTerminalSettlement';
import { removeSessionCommandSecretFiles } from './sessionSecretRequests';

export async function publishOrphanedStartupSessionEnds(params: Readonly<{
  serverId: string;
  apiMachine: {
    prepareNativeOperation?: ApiMachineClient['prepareNativeOperation'];
    withObservedExitFailureTranscript?: ApiMachineClient['withObservedExitFailureTranscript'];
    enqueueDaemonTerminalExactTurnEnd: (mutation: ExactSessionTurnEndMutationV1) => Promise<void>;
    captureMachineSessionTerminal: (sessionId: string) => Promise<MachineSessionTerminalCaptureResponseV1>;
    finalizeMachineSessionTerminal: (
      target: Readonly<{ sessionId: string; authority: MachineSessionTerminalAuthorityV1 }>,
    ) => Promise<MachineSessionTerminalFinalizeResponseV1>;
  };
  orphanedDeadDaemonSessions: ReadonlyArray<OrphanedDeadDaemonSession>;
  isSessionAlreadyRunning?: (sessionId: string) => Promise<boolean>;
  flushStopHold?: (sessionId: string) => Promise<boolean>;
  resumeRetainedCloudTurn?: (marker: OrphanedDeadDaemonSession) => ReturnType<typeof import('./resumeOrphanedCloudTurn').resumeOrphanedCloudTurn>;
  /** The respawn owner holds this Session (a respawn or its terminal settlement is pending). */
  isSessionRespawnPending?: (sessionId: string) => boolean;
  /** That respawn adopts the dead runner's Agent and completes its turn. */
  isSessionAgentKept?: (sessionId: string) => boolean;
  retireTerminalControlServiceability?: (marker: OrphanedDeadDaemonSession) => Promise<void>;
  /** Home confirmed the end and no runner follows. A throw keeps the marker, so the next connect repeats it. */
  onSessionEnded?: (marker: OrphanedDeadDaemonSession, end: 'closed' | 'already_inactive') => Promise<void>;
  isShuttingDown?: () => boolean;
  now?: () => number;
  removeSessionMarkerFn?: typeof removeSessionMarker;
  removeSessionMarkerIfOwnedFn?: typeof removeSessionMarkerIfOwned;
}>): Promise<ReadonlyArray<OrphanedDeadDaemonSession>> {
  const now = params.now ?? (() => Date.now());
  const isShuttingDown = (): boolean => params.isShuttingDown?.() === true;
  const groups = new Map<string, OrphanedDeadDaemonSession[]>();
  for (const orphan of params.orphanedDeadDaemonSessions) {
    if (orphan.requesterWorkAttributionV1 && orphan.requesterWorkAttributionV1.serverId !== params.serverId) {
      logger.debug('[DAEMON] Retaining orphan marker for another Home', { sessionId: orphan.sessionId });
      continue;
    }
    const group = groups.get(orphan.sessionId) ?? [];
    group.push(orphan);
    groups.set(orphan.sessionId, group);
  }
  const removeEvidence = async (evidence: readonly OrphanedDeadDaemonSession[]): Promise<boolean> => {
    for (const marker of evidence) {
      if (isShuttingDown()) return false;
      if (params.removeSessionMarkerFn) {
        await params.removeSessionMarkerFn(marker.trackingKey);
        continue;
      }
      await (params.removeSessionMarkerIfOwnedFn ?? removeSessionMarkerIfOwned)({
        trackingKey: marker.trackingKey,
        happySessionId: marker.sessionId,
        ...(marker.processCommandHash ? { processCommandHash: marker.processCommandHash } : {}),
        ...(marker.processStartTimeMs !== undefined
          ? { processStartTimeMs: marker.processStartTimeMs }
          : {}),
        isStillOwned: () => true,
      });
    }
    return true;
  };
  const retireEvidence = async (evidence: readonly OrphanedDeadDaemonSession[]): Promise<boolean> => {
    for (const marker of evidence) {
      if (isShuttingDown()) return false;
      await params.retireTerminalControlServiceability?.(marker);
    }
    return !isShuttingDown();
  };
  const stageEvidence = async (evidence: readonly OrphanedDeadDaemonSession[], markerStays = false): Promise<boolean> => {
    for (const marker of evidence) {
      if (isShuttingDown()) return false;
      await stageObservedExit({
        trackedSession: {
          happySessionId: marker.sessionId,
          pid: marker.pid,
          ...(marker.activeTurnId ? { activeTurnId: marker.activeTurnId } : {}),
        },
        hostLost: !marker.hostedCommandEnded,
        observedAt: now(),
        withFailureTranscript: params.apiMachine.withObservedExitFailureTranscript,
        enqueueExactTurnEnd: (mutation) => params.apiMachine.enqueueDaemonTerminalExactTurnEnd(mutation),
        releaseMarkerEvidence: async ({ turnId }) => {
          if (markerStays && turnId) {
            await updateSessionMarkerActiveTurn({ trackingKey: marker.trackingKey, sessionId: marker.sessionId,
              activeTurnId: null, expectedActiveTurnId: turnId });
          }
        },
      });
    }
    return true;
  };

  const settledMarkers = new Set<OrphanedDeadDaemonSession>();
  await Promise.all(Array.from(groups, async ([sessionId, evidence]) => {
    try {
      if (isShuttingDown()) return;
      // A dead runner whose Session is being respawned is not orphaned: the respawn adopts
      // its held Agent and turn, or its terminal settlement ends them. Its evidence is retained.
      // A respawn with a new Agent never answers that turn, so only the turn ends here.
      if (params.isSessionRespawnPending?.(sessionId)) {
        if (params.isSessionAgentKept?.(sessionId) === false) await stageEvidence(evidence, true);
        return;
      }
      // Retained evidence can outlive startup and a subsequent Session resume.
      // Reuse the current runner owner before capturing terminal authority.
      if (await params.flushStopHold?.(sessionId) === false) return;
      const wasRecovered = evidence.some((marker) => marker.recoveredLiveSession === true);
      const cloudMarker = evidence.find(marker => marker.activeTurnId);
      const recovery = !wasRecovered && cloudMarker
        ? await params.resumeRetainedCloudTurn?.(cloudMarker) : undefined;
      if (isShuttingDown()) return;
      if (recovery === 'resumed' || wasRecovered || await params.isSessionAlreadyRunning?.(sessionId)) {
        if (recovery !== 'resumed' && recovery !== 'leave_for_resume' && !await stageEvidence(evidence)) return;
        if (await removeEvidence(evidence)) evidence.forEach(marker => settledMarkers.add(marker));
        return;
      }
      if (isShuttingDown()) return;
      const removeSecretFiles = async () => {
        const custody = evidence.find(marker => marker.commandSecretCustody)?.commandSecretCustody;
        if (custody) await removeSessionCommandSecretFiles({ custody, sessionId,
          prepareNativeOperation: params.apiMachine.prepareNativeOperation?.bind(params.apiMachine) });
      };
      const captured = await params.apiMachine.captureMachineSessionTerminal(sessionId);
      if (captured.status === 'rejected') {
        if (isSessionTerminalPermanentlyUnavailable(captured.reason)) {
          if (captured.reason !== 'unsupported') await removeSecretFiles();
          if (await removeEvidence(evidence)) evidence.forEach(marker => settledMarkers.add(marker));
          return;
        }
        logger.debug('[DAEMON] Startup orphan terminal capture was not accepted; retaining marker evidence', {
          sessionId,
          markerPids: evidence.map((marker) => marker.pid),
          status: captured.status,
          reason: captured.reason,
        });
        return;
      }
      const leaveTurnForResume = recovery === 'leave_for_resume';
      const considerPendingOnExit = !leaveTurnForResume && recovery !== 'launch_refused';
      if (!leaveTurnForResume && !await stageEvidence(evidence)) return;
      if (captured.status === 'already_inactive') {
        if (!await retireEvidence(evidence)) return;
        await removeSecretFiles();
        if (considerPendingOnExit) await params.onSessionEnded?.(evidence[0]!, 'already_inactive');
        if (await removeEvidence(evidence)) evidence.forEach(marker => settledMarkers.add(marker));
        return;
      }
      if (isShuttingDown()) return;
      if (await params.isSessionAlreadyRunning?.(sessionId)) {
        if (await removeEvidence(evidence)) evidence.forEach(marker => settledMarkers.add(marker));
        return;
      }
      if (isShuttingDown()) return;
      const finalized = await params.apiMachine.finalizeMachineSessionTerminal({
        sessionId: captured.sessionId,
        authority: captured.authority,
      });
      if (finalized.status === 'rejected') {
        if (isSessionTerminalPermanentlyUnavailable(finalized.reason)) {
          if (finalized.reason !== 'unsupported') await removeSecretFiles();
          if (await removeEvidence(evidence)) evidence.forEach(marker => settledMarkers.add(marker));
          return;
        }
        logger.debug('[DAEMON] Startup orphan terminal finalize was not accepted; retaining marker evidence', {
          sessionId,
          markerPids: evidence.map((marker) => marker.pid),
          status: finalized.status,
          reason: finalized.reason,
        });
        return;
      }
      if (isShuttingDown()) return;
      if (!await retireEvidence(evidence)) return;
      // A superseded end belongs to a new runner, which takes the messages itself.
      if (finalized.status !== 'superseded') {
        await removeSecretFiles();
        if (considerPendingOnExit) await params.onSessionEnded?.(evidence[0]!, 'closed');
      }
      if (await removeEvidence(evidence)) evidence.forEach(marker => settledMarkers.add(marker));
    } catch (error) {
      logger.debug('[DAEMON] Startup orphan settlement failed; retaining marker evidence', {
        sessionId,
        markerPids: evidence.map((marker) => marker.pid),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }));
  return params.orphanedDeadDaemonSessions.filter((marker) => !settledMarkers.has(marker));
}
