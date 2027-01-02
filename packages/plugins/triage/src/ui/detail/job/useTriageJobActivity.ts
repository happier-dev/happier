import { useMemo } from 'react';
import { selectTodoStatusSessionsV1 } from '@happier-dev/plugin-sdk/protocol';
import { usePluginSurfaceVisible, useSessionStates, useSurfaceContext } from '@happier-dev/plugin-ui';
import { selectAgentState, type TriageListSessionReads } from '../../list/useListSessionActivity.js';
import { readTriageEntryAgentStateV1 } from '../agentState.js';
import { readTriageTaskClaimReleaseV1 } from '../../../internalTasks/claimRelease.js';
import { readInternalTaskStartBlockV1 } from '../../../internalTasks/taskStart.js';
import { internalTaskRef } from '../../../internalTasks/source.js';
import { localRefKey, readTriageJobProgressPieces, type TriageJobActivity, type TriageJobModel } from './jobModel.js';

export type TriageJobPieceActivity = TriageJobActivity & Readonly<{ sessionId: string; agentId?: string; agentName?: string; brandPluginId?: string;
  /** This exact Task was named in an open question. */
  addressedQuestion?: true;
  /** This person can open the Session. */
  readable?: true }>;
const NO_IDS: readonly string[] = [];
// `pending_input` is a message the agent hasn't taken yet: nobody waits for the person.
const waitsForPerson = (state: ReturnType<typeof selectAgentState> | null | undefined): boolean => state?.taskClaimFacts?.questionPending === true
  || state?.operational === 'permission_required' || state?.operational === 'action_required';

/** Each Task's Session under its key, and the one that leads the job under the job's. Reuses the reads of a list beside it. */
export function useTriageJobActivity(model: TriageJobModel | null, listReads?: TriageListSessionReads): ReadonlyMap<string, TriageJobPieceActivity> {
  const visible = usePluginSurfaceVisible();
  const viewer = useSurfaceContext().accountScope?.accountId;
  const pieces = model?.pieces;
  const rootKey = model?.root.key;
  const phases = model?.phases;
  const lead = model?.root.leadSessionId;
  const statusPieces = useMemo(() => pieces?.map(piece => ({
    piece, statusIds: selectTodoStatusSessionsV1(piece.takenBySessionId, () => piece.linkedSessionIds, piece.hasEarlierWork),
  })), [pieces]);
  const taskClaimRunIdsBySession = useMemo(() => {
    const bySession = new Map<string, string[]>();
    for (const piece of pieces ?? []) {
      const binding = piece.claim?.attemptBinding;
      if (binding?.runId === undefined) continue;
      const runs = bySession.get(binding.sessionId);
      if (runs === undefined) bySession.set(binding.sessionId, [binding.runId]);
      else if (!runs.includes(binding.runId)) runs.push(binding.runId);
    }
    return bySession;
  }, [pieces]);
  const ids = useMemo(() => {
    if (!visible || statusPieces === undefined) return NO_IDS;
    const required = new Set(taskClaimRunIdsBySession.keys());
    for (const { piece, statusIds } of statusPieces) {
      for (const id of statusIds) if (!listReads?.has(id)) required.add(id);
      if (statusIds.length === 0 && piece.assignee?.kind === 'session' && !listReads?.has(piece.assignee.sessionId)) {
        required.add(piece.assignee.sessionId);
      }
    }
    if (lead !== undefined && !listReads?.has(lead)) required.add(lead);
    return [...required];
  }, [lead, statusPieces, listReads, visible, taskClaimRunIdsBySession]);
  const { sessions } = useSessionStates(ids, {
    includeActivity: false, includeArchivedStop: true, select: selectAgentState, taskClaimRunIdsBySession,
  });
  return useMemo(() => {
    const activity = new Map<string, TriageJobPieceActivity>();
    const known = new Set([rootKey, ...phases?.map(phase => phase.key) ?? [],
      ...(model === null ? [] : readTriageJobProgressPieces(model).map(piece => piece.key))]);
    const addressedBySession = new Map<string, ReadonlySet<string> | null>();
    const addressed = new Map<string, TriageJobPieceActivity>();
    const readSession = (sessionId: string) => taskClaimRunIdsBySession.has(sessionId)
      ? sessions.get(sessionId) : listReads?.get(sessionId) ?? sessions.get(sessionId);
    const readState = (sessionId: string) => readSession(sessionId)?.state;
    const questionScope = (sessionId: string, state: ReturnType<typeof readState>) => {
      const prior = addressedBySession.get(sessionId);
      if (prior !== undefined) return prior;
      const addresses = state?.taskClaimFacts?.questionTaskAddresses;
      const keys = viewer === undefined || !addresses?.length ? [] : addresses.map(({ taskId, ownerAccountId }) =>
        localRefKey(internalTaskRef(taskId, ownerAccountId, viewer), viewer));
      const scope = keys.length > 0 && keys.every(key => known.has(key)) ? new Set(keys) : null;
      addressedBySession.set(sessionId, scope);
      if (scope !== null) for (const key of scope) {
        if (!addressed.has(key)) addressed.set(key, {
          sessionId, agentId: state?.agent?.agentId, agentName: state?.agent?.displayName, brandPluginId: state?.agent?.brand?.pluginId,
          questionWaiting: true, addressedQuestion: true, readable: true,
        });
      }
      return scope;
    };
    for (const { piece, statusIds } of statusPieces ?? []) {
      const binding = piece.claim?.attemptBinding;
      const runSession = binding?.runId ? readState(binding.sessionId) : undefined;
      const workflow = runSession?.taskClaimFacts?.workflowPieces?.find(({ runId, taskId }) =>
        runId === binding?.runId && taskId === piece.ref.entryId);
      if (binding && runSession && workflow) {
        const claim = piece.claim;
        const release = claim === undefined ? null
          : readTriageTaskClaimReleaseV1(claim, piece.ref.entryId, runSession.taskClaimFacts);
        const releasedClaim = claim !== undefined && release?.workflowStep === true
          && readInternalTaskStartBlockV1(piece.readiness) === undefined ? { ...claim, ...release } : undefined;
        const agent = runSession.agent;
        questionScope(binding.sessionId, runSession);
        activity.set(piece.key, { sessionId: binding.sessionId, readable: true, agentId: agent?.agentId,
          agentName: agent?.displayName, brandPluginId: agent?.brand?.pluginId,
          running: workflow.state === 'working', held: (workflow.state === 'waiting' && !releasedClaim) || workflow.state === 'returned',
          atRest: releasedClaim !== undefined,
          questionWaiting: workflow.state === 'needs_you', lastAttempt: workflow.state === 'failed' ? 'failed' : undefined,
          ...(releasedClaim === undefined ? {} : { releasedClaim }),
        });
        continue;
      }
      const firstLink = statusIds[0];
      if (firstLink === undefined) {
        // Before the Session takes the Task and after it returned it, what it does elsewhere is not this piece's state.
        if (piece.assignee?.kind !== 'session') continue;
        const { sessionId } = piece.assignee;
        const agent = readState(sessionId)?.agent;
        activity.set(piece.key, { sessionId, agentId: agent?.agentId, agentName: agent?.displayName, brandPluginId: agent?.brand?.pluginId });
        continue;
      }
      const states = statusIds.flatMap(sessionId => {
        const state = readState(sessionId);
        return state == null ? [] : [{ ...state, sessionId, scope: questionScope(sessionId, state) }];
      });
      const state = readTriageEntryAgentStateV1(states) ?? states[0];
      const taken = piece.takenBySessionId === undefined ? undefined : state?.pieceFacts;
      const failed = state?.lifecycle === 'failed' || state?.operational === 'failed';
      const stopped = taken !== undefined && state?.workerStopWord !== undefined;
      const claim = piece.claim;
      const release = claim === undefined ? null
        : readTriageTaskClaimReleaseV1(claim, piece.ref.entryId, readState(claim.attemptBinding.sessionId)?.taskClaimFacts);
      const releasedClaim = claim !== undefined && release?.workflowStep === true
        && readInternalTaskStartBlockV1(piece.readiness) === undefined ? { ...claim, ...release } : undefined;
      activity.set(piece.key, {
        ...(releasedClaim === undefined ? {} : { releasedClaim }),
        sessionId: state?.sessionId ?? firstLink,
        agentId: state?.agent?.agentId,
        agentName: state?.agent?.displayName,
        brandPluginId: state?.agent?.brand?.pluginId,
        ...taken,
        ...(piece.takenBySessionId !== undefined && readSession(piece.takenBySessionId)?.status === 'loading'
          ? { sessionLoading: true } : {}),
        running: states.some(other => other.pieceFacts.running === true
          || other.scope !== null && other.operational === 'action_required' && other.lifecycle === 'active' && other.runtime === 'working'),
        questionWaiting: state?.operational === 'permission_required'
          || (state?.scope == null ? waitsForPerson(state) : state.scope.has(piece.key)),
        lastAttempt: piece.state === 'completed' ? undefined : failed ? 'failed' : stopped ? 'stopped' : undefined,
      });
    }
    if (lead !== undefined && rootKey !== undefined) {
      const state = readState(lead);
      const scope = questionScope(lead, state);
      activity.set(rootKey, { sessionId: lead, questionWaiting: state?.operational === 'permission_required'
        || (scope === null ? waitsForPerson(state) : scope.has(rootKey)), ...(state == null ? {} : { readable: true }) });
    }
    for (const [key, question] of addressed) activity.set(key, { ...activity.get(key), ...question });
    return activity;
  }, [lead, rootKey, model, phases, statusPieces, listReads, sessions, viewer, taskClaimRunIdsBySession]);
}
