import type {
  ExecutionRunAroundProjectionV1, SessionAroundOptionsV1, SessionAroundRelationV1, SessionAroundRunEntryV1,
} from '@happier-dev/protocol/sessions/awareness/aroundV1';

import type { ExecutionRunState } from './executionRunTypes';

export type ExecutionRunAroundRequest = Readonly<{
  options: SessionAroundOptionsV1;
  callerRunId?: string;
  serverId: string;
}>;

/** Projects the visible Run rows already selected by the host observer. */
export function projectExecutionRunAround(
  visible: readonly ExecutionRunState[],
  request: ExecutionRunAroundRequest,
  sessionId: string | null,
  machineId: string | null,
  isWorking: (run: ExecutionRunState) => boolean,
  canWrite: (run: ExecutionRunState) => boolean,
): ExecutionRunAroundProjectionV1 | null {
  const { callerRunId, options, serverId } = request;
  const caller = callerRunId ? visible.find(run => run.runId === callerRunId) : undefined;
  if (callerRunId && !caller) return null;
  const direct = (run: ExecutionRunState) => !run.parentRunId && !run.originWorkflowRunId && !run.personStarterAccountId;
  const childrenByParent = new Map<string, ExecutionRunState[]>();
  const entries: SessionAroundRunEntryV1[] = [];
  let working = 0;
  const append = (run: ExecutionRunState, relation: SessionAroundRelationV1) => {
    if (relation === 'helper' || relation === 'descendant') {
      if (isWorking(run)) working++;
      if (!caller && !options.includeRuns) return;
    }
    const writable = canWrite(run);
    if (!writable && !options.includeFinished) return;
    const title = run.display?.title ?? 'Run';
    entries.push({
      name: title, relation, state: run.status, currentWork: run.display?.title ?? null,
      ...(writable && (sessionId !== null || machineId)
        ? { address: { serverId, sessionId, runId: run.runId, ...(sessionId === null && machineId ? { machineId } : {}) } }
        : { unavailable: 'This Run cannot be written to.' }),
    });
  };
  const helperIds: string[] = [];
  for (const run of visible) {
    if (run.runId === callerRunId) continue;
    if (options.includeDeeper && run.parentRunId) {
      const siblings = childrenByParent.get(run.parentRunId);
      if (siblings) siblings.push(run);
      else childrenByParent.set(run.parentRunId, [run]);
    }
    if (caller && run.runId === caller.parentRunId) append(run, 'lead');
    else if (caller && (caller.parentRunId ? run.parentRunId === caller.parentRunId
      : caller.originWorkflowRunId ? !run.parentRunId && run.originWorkflowRunId === caller.originWorkflowRunId
      : sessionId !== null && direct(caller) && direct(run))) append(run, 'peer');
    else if (caller ? run.parentRunId === caller.runId : direct(run)) {
      append(run, 'helper');
      helperIds.push(run.runId);
    }
  }
  if (options.includeDeeper) {
    const seen = new Set([callerRunId, ...helperIds]);
    for (const parent of helperIds) {
      for (const child of childrenByParent.get(parent) ?? []) {
        if (seen.has(child.runId)) continue;
        seen.add(child.runId);
        append(child, 'descendant');
        helperIds.push(child.runId);
      }
    }
  }
  return {
    working,
    ...(caller || options.includeRuns ? { entries } : {}),
    ...(caller && sessionId !== null && direct(caller) ? { sessionIsLead: true } : {}),
  };
}
