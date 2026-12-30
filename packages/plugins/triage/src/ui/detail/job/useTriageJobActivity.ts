import { useMemo } from 'react';
import { selectTodoStatusSessionsV1 } from '@happier-dev/plugin-sdk/protocol';
import { usePluginSurfaceVisible, useSessionStates } from '@happier-dev/plugin-ui';
import { selectAgentState, type TriageListSessionReads } from '../../list/useListSessionActivity.js';
import { readTriageEntryAgentStateV1 } from '../agentState.js';
import type { TriageJobActivity, TriageJobModel } from './jobModel.js';

export type TriageJobPieceActivity = TriageJobActivity & Readonly<{ sessionId: string; agentId?: string; agentName?: string; brandPluginId?: string }>;
const NO_IDS: readonly string[] = [];

/** Reuse the list's admitted reads when it stays mounted beside this job. */
export function useTriageJobActivity(model: TriageJobModel | null, listReads?: TriageListSessionReads): ReadonlyMap<string, TriageJobPieceActivity> {
  const visible = usePluginSurfaceVisible();
  const pieces = model?.pieces;
  const statusPieces = useMemo(() => pieces?.map(piece => ({
    piece, statusIds: selectTodoStatusSessionsV1(piece.takenBySessionId, () => piece.linkedSessionIds, piece.hasEarlierWork),
  })), [pieces]);
  const ids = useMemo(() => {
    if (!visible || statusPieces === undefined) return NO_IDS;
    const required = new Set<string>();
    for (const { piece, statusIds } of statusPieces) {
      for (const id of statusIds) if (!listReads?.has(id)) required.add(id);
      if (statusIds.length === 0 && piece.assignee?.kind === 'session' && !listReads?.has(piece.assignee.sessionId)) {
        required.add(piece.assignee.sessionId);
      }
    }
    return [...required];
  }, [statusPieces, listReads, visible]);
  const { sessions } = useSessionStates(ids, { includeActivity: false, includeArchivedStop: true, select: selectAgentState });
  return useMemo(() => {
    const activity = new Map<string, TriageJobPieceActivity>();
    for (const { piece, statusIds } of statusPieces ?? []) {
      const firstLink = statusIds[0];
      if (firstLink === undefined) {
        // Before the Session takes the Task and after it returned it, what it does elsewhere is not this piece's state.
        if (piece.assignee?.kind !== 'session') continue;
        const { sessionId } = piece.assignee;
        const agent = (listReads?.get(sessionId) ?? sessions.get(sessionId))?.state?.agent;
        activity.set(piece.key, { sessionId, agentId: agent?.agentId, agentName: agent?.displayName, brandPluginId: agent?.brand?.pluginId });
        continue;
      }
      const states = statusIds.flatMap(sessionId => {
        const state = (listReads?.get(sessionId) ?? sessions.get(sessionId))?.state;
        return state == null ? [] : [{ ...state, sessionId }];
      });
      const state = readTriageEntryAgentStateV1(states) ?? states[0];
      const taken = piece.takenBySessionId === undefined ? undefined : state?.pieceFacts;
      const failed = state?.lifecycle === 'failed' || state?.operational === 'failed';
      const stopped = taken !== undefined && state?.workerStopWord !== undefined;
      activity.set(piece.key, {
        sessionId: state?.sessionId ?? firstLink,
        agentId: state?.agent?.agentId,
        agentName: state?.agent?.displayName,
        brandPluginId: state?.agent?.brand?.pluginId,
        running: states.some(({ pieceFacts }) => pieceFacts.running === true),
        resting: taken?.resting,
        held: taken?.held,
        // `pending_input` is a message the agent hasn't taken yet: nobody waits for the person.
        questionWaiting: state?.taskClaimFacts?.questionPending === true || state?.operational === 'permission_required' || state?.operational === 'action_required',
        lastAttempt: piece.state === 'completed' ? undefined : failed ? 'failed' : stopped ? 'stopped' : undefined,
      });
    }
    return activity;
  }, [statusPieces, listReads, sessions]);
}
