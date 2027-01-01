import { commitRuntimeTurnFailureMarker, type RuntimeTranscriptProjectionSession } from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';
import type { SessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { ExactSessionTurnEndMutationV1Schema, SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { ExactSessionTurnEndMutationV1, SessionTurnMutationV1 } from '@happier-dev/protocol';

import { hasUnconfirmedRuntimeTurnOutcome } from '@/api/session/client/transport/mutations/sessionClientDurableMutationPersistence';
import { resolveDaemonObservedExitMutationId } from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import { configuration } from '@/configuration';

import { logger } from '@/ui/logger';

import type { TrackedSession } from '../types';
import { resolveTrackedSessionActiveTurn, type TrackedSessionActiveTurn } from './trackedSessionActiveTurn';

type MarkerEvidenceRelease = Readonly<{
  markerPid: number;
  sessionId: string;
  turnId: string | null;
}>;

export type WithObservedExitFailureTranscript = (
  exit: Extract<ExactSessionTurnEndMutationV1, { action: 'fail' }>,
  use: (transcript: Readonly<{
    turns: SessionTurnsProjectionV1;
    session: RuntimeTranscriptProjectionSession;
    appendAnchors: (mutation: Extract<SessionTurnMutationV1, { action: 'append_transcript_anchors' }>) => Promise<void>;
  }>) => Promise<void>,
) => Promise<void>;

export type StageObservedExitResult =
  | Readonly<{ status: 'staged'; markerPid: number }>
  | Readonly<{ status: 'retained_runtime_outcome'; markerPid: number }>
  | Readonly<{ status: 'no_exact_turn'; markerPid: number }>;

type ObservedExit = Readonly<{
  hostLost: boolean;
  publisherDisconnected?: true;
  observedAt: number;
}>;

export function buildObservedExitTurnEnd(
  exactTurn: TrackedSessionActiveTurn,
  params: ObservedExit,
): ExactSessionTurnEndMutationV1 {
  return ExactSessionTurnEndMutationV1Schema.parse({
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
}

export async function stageObservedExit(params: ObservedExit & Readonly<{
  trackedSession: Pick<TrackedSession, 'pid' | 'sessionRunnerPid' | 'happySessionId' | 'activeTurnId'>;
  retainedTerminalHandover?: true;
  withFailureTranscript?: WithObservedExitFailureTranscript;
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

  // The retired host can have saved its outcome before the daemon received its
  // end marker. Its successor replays that journal; synthetic host loss here
  // would win Home's final-turn decision and discard the real outcome.
  if (params.hostLost && params.retainedTerminalHandover && await hasUnconfirmedRuntimeTurnOutcome({
    activeServerDir: configuration.activeServerDir,
    sessionId: exactTurn.sessionId,
    turnId: exactTurn.turnId,
  })) {
    await params.releaseMarkerEvidence(exactTurn);
    return { status: 'retained_runtime_outcome', markerPid: exactTurn.markerPid };
  }

  const mutation = buildObservedExitTurnEnd(exactTurn, params);
  if (mutation.action === 'fail') {
    try {
      await params.withFailureTranscript?.(mutation, async ({ turns, session, appendAnchors }) => {
        if (turns.latestTurnId !== mutation.turnId) return;
        const turn = turns.turns.find(turn => turn.turnId === mutation.turnId);
        if (!turn || turn.terminalAt !== undefined || turn.transcriptAnchors?.endSeqInclusive !== undefined) return;
        const marker = await commitRuntimeTurnFailureMarker({
          session,
          provider: turn.agentId ?? 'runtime',
          event: { turnId: turn.turnId, agentTurnId: turn.agentTurnId, emittedAtMs: mutation.observedAt },
          meta: { runtimeIssueV1: mutation.issue },
        });
        if (marker.committedSequence === undefined) return;
        await appendAnchors({
          v: 1,
          sessionId: mutation.sessionId,
          turnId: mutation.turnId,
          mutationId: `${mutation.mutationId}:anchor`,
          observedAt: mutation.observedAt,
          action: 'append_transcript_anchors',
          transcriptAnchors: { endSeqInclusive: marker.committedSequence },
        });
      });
    } catch {
      logger.debug('[DAEMON] Could not publish the observed exit transcript marker', { sessionId: mutation.sessionId });
    }
  }
  await params.enqueueExactTurnEnd(mutation);
  await params.releaseMarkerEvidence({
    markerPid: exactTurn.markerPid,
    sessionId: exactTurn.sessionId,
    turnId: exactTurn.turnId,
  });
  return { status: 'staged', markerPid: exactTurn.markerPid };
}
