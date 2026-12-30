import { useMemo } from 'react';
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
  const ids = useMemo(() => {
    if (!visible || pieces === undefined) return NO_IDS;
    const required = new Set<string>();
    for (const piece of pieces) {
      for (const id of piece.linkedSessionIds) if (!listReads?.has(id)) required.add(id);
      if (piece.assignedSessionId !== undefined && !listReads?.has(piece.assignedSessionId)) required.add(piece.assignedSessionId);
    }
    return [...required];
  }, [pieces, listReads, visible]);
  const { sessions } = useSessionStates(ids, { includeActivity: false, select: selectAgentState });
  return useMemo(() => {
    const activity = new Map<string, TriageJobPieceActivity>();
    for (const piece of pieces ?? []) {
      const firstLink = piece.linkedSessionIds[0];
      if (firstLink === undefined) {
        // Until the Session takes the Task it only lends its mark: what it does elsewhere is not this piece's state.
        const sessionId = piece.assignedSessionId;
        if (sessionId === undefined) continue;
        const agent = (listReads?.get(sessionId) ?? sessions.get(sessionId))?.state?.agent;
        activity.set(piece.key, { sessionId, agentId: agent?.agentId, agentName: agent?.displayName, brandPluginId: agent?.brand?.pluginId });
        continue;
      }
      const states = piece.linkedSessionIds.flatMap(sessionId => {
        const state = (listReads?.get(sessionId) ?? sessions.get(sessionId))?.state;
        return state == null ? [] : [{ ...state, sessionId }];
      });
      const state = readTriageEntryAgentStateV1(states) ?? states[0];
      // Whether the work came back, waits or ended early is said by the Session that took the Task, not by another linked one.
      const taker = states.find(({ sessionId }) => sessionId === piece.takenBySessionId);
      const taken = taker?.pieceFacts;
      const attempt = taker ?? state;
      const failed = attempt?.lifecycle === 'failed' || attempt?.operational === 'failed';
      const stopped = attempt?.hasExplicitStopHold === true || attempt?.lifecycle === 'cancelled';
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
  }, [pieces, listReads, sessions]);
}
