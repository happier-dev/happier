import { ExactSessionTurnEndMutationV1Schema, SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { ExactSessionTurnEndMutationV1 } from '@happier-dev/protocol';

import { resolveDaemonObservedExitMutationId } from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';

import type { TrackedSession } from '../types';
import { resolveTrackedSessionActiveTurn } from './trackedSessionActiveTurn';

type MarkerEvidenceRelease = Readonly<{
  markerPid: number;
  sessionId: string;
  turnId: string | null;
}>;

export type StageObservedExitResult =
  | Readonly<{ status: 'staged'; markerPid: number }>
  | Readonly<{ status: 'no_exact_turn'; markerPid: number }>;

export async function stageObservedExit(params: Readonly<{
  trackedSession: Pick<TrackedSession, 'pid' | 'sessionRunnerPid' | 'happySessionId' | 'activeTurnId'>;
  hostLost: boolean;
  publisherDisconnected?: true;
  observedAt: number;
  enqueueExactTurnEnd: (mutation: ExactSessionTurnEndMutationV1) => Promise<void>;
  releaseMarkerEvidence: (evidence: MarkerEvidenceRelease) => Promise<void>;
}>): Promise<StageObservedExitResult> {
  const exactTurn = resolveTrackedSessionActiveTurn(params.trackedSession);
  const fallbackMarkerPid = params.trackedSession.sessionRunnerPid ?? params.trackedSession.pid;
  if (!exactTurn) {
    const sessionId = params.trackedSession.happySessionId?.trim() ?? '';
    await params.releaseMarkerEvidence({
      markerPid: fallbackMarkerPid,
      sessionId,
      turnId: null,
    });
    return { status: 'no_exact_turn', markerPid: fallbackMarkerPid };
  }

  const mutation = ExactSessionTurnEndMutationV1Schema.parse({
    v: 1,
    sessionId: exactTurn.sessionId,
    mutationId: resolveDaemonObservedExitMutationId({
      ...exactTurn,
      observedAt: params.observedAt,
    }),
    ...(params.hostLost ? {
      action: 'fail',
      issue: {
        v: 1,
        scope: 'primary_session',
        status: 'failed',
        code: SESSION_HOST_LOST_TURN_ISSUE_CODE,
        source: 'stream_error',
        occurredAt: params.observedAt,
      },
    } : { action: 'end_session', ...(params.publisherDisconnected ? { publisherDisconnected: true } : {}) }),
    turnId: exactTurn.turnId,
    observedAt: params.observedAt,
  });
  await params.enqueueExactTurnEnd(mutation);
  await params.releaseMarkerEvidence({
    markerPid: exactTurn.markerPid,
    sessionId: exactTurn.sessionId,
    turnId: exactTurn.turnId,
  });
  return { status: 'staged', markerPid: exactTurn.markerPid };
}
