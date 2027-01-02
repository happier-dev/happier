import { ExecutionRunAroundProjectionV1Schema, SessionAroundListRowsV1Schema,
  type SessionAroundOptionsV1, type SessionAroundRelationV1 } from '../../../sessions/awareness/aroundV1.js';
import { SESSION_LIST_PAGE_MAX_LIMIT } from '../../../sessions/listing/query.js';
import { readAccountChangeRefusalV1 } from '../../actionRequestAttributionV1.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { readActionFailureEnvelope } from '../actionFailureEnvelope.js';
import { completeActionResult, completeExecutionRunServiceActionResult } from '../resultProjection.js';
import { usesRequesterSessionCorpus } from '../sessionListAccess.js';
import { resolveServerIdForSession } from '../sessionScope.js';
import { indexSessionReportsV1 } from '../sessionTargets.js';
import type { ActionHomeEquivalence } from '../coreInvocation.js';
import type { ActionExecuteFailure, ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '../types.js';

const unsupported: ActionExecuteFailure = {
  ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.list',
};
const unavailable: ActionExecuteFailure = {
  ok: false, errorCode: 'session_around_unavailable', error: 'session_around_unavailable',
};

export async function executeSessionAround(
  deps: ActionExecutorDeps,
  context: ActionExecutorContext,
  around: SessionAroundOptionsV1,
  sameHome: ActionHomeEquivalence,
): Promise<ActionExecuteResult> {
  const caller = context.actionCaller;
  const sessionId = caller?.kind === 'session' && caller.sessionId === context.defaultSessionId?.trim()
    ? caller.sessionId : null;
  const otherPerson = readAccountChangeRefusalV1(context);
  const ownSubtree = otherPerson !== null || !usesRequesterSessionCorpus(context);
  const refusal = otherPerson ?? (ownSubtree ? unsupported : null);
  const runId = context.runtimeRunId;
  if ((!sessionId && !runId) || context.sessionListAccess === 'unavailable') return refusal ?? unsupported;
  const serverId = (sessionId ? resolveServerIdForSession(deps, context, sessionId) : context.serverId) ?? null;
  if (!serverId || !deps.executionRunList || (sessionId && !deps.sessionList)) return unavailable;

  // Restricted callers already have an under-self read. Looking up their own lead would cross it.
  let leadId: string | null = null;
  if (sessionId && !ownSubtree && !runId) {
    const manager = await deps.readSessionManager?.({ address: { serverId, sessionId }, context,
      actionId: 'session.list', signal: context.signal });
    if (manager?.kind !== 'manager') return unavailable;
    if (manager.address && sameHome(serverId, manager.address.serverId)) leadId = manager.address.sessionId;
  }

  const root = leadId ?? sessionId;
  const rawRows = root && sessionId && deps.sessionList ? await deps.sessionList({
    context, serverId, signal: context.signal,
    query: { v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any',
      audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
      underSessionId: root, limit: SESSION_LIST_PAGE_MAX_LIMIT },
    aroundRows: { callerSessionId: sessionId, includeFinished: around.includeFinished },
  }) : { aroundRows: [] };
  const rowsFailure = readActionFailureEnvelope(rawRows);
  if (rowsFailure) return rowsFailure;
  const rows = SessionAroundListRowsV1Schema.safeParse(rawRows);
  if (!rows.success) return unavailable;

  // Use the same Run observer and the original Action's requester on both transports.
  const rawRuns = await deps.executionRunList(sessionId, {}, {
    serverId, surface: context.surface, actionCaller: caller, runtimeAccountId: context.runtimeAccountId,
    externalActionExecutionAuthorization: context.externalActionExecutionAuthorization,
    requesterWorkAttributionV1: context.requesterWorkAttributionV1,
    runtimeAccountContext: { ...context, sessionAroundRunOptions: around },
    originSessionId: sessionId, targetMachineId: context.defaultSessionMachineId, signal: context.signal,
  });
  const runList = completeExecutionRunServiceActionResult('execution.run.list', rawRuns);
  if (!runList.ok) {
    // A Run refusal cannot take away the Session rows the Home already admitted.
    const unavailableInThisView = !runId && (runList.errorCode === 'execution_run_not_allowed'
      || (refusal !== null && runList.errorCode === 'execution_run_not_found'));
    if (!unavailableInThisView) return runList;
  }
  const runs = ExecutionRunAroundProjectionV1Schema.safeParse(runList.ok ? readRecord(runList.result).around : { working: 0 });
  if (!runs.success) return unavailable;
  const { sessionIsLead, entries: runEntries, working } = runs.data;

  const entries = new Map(rows.data.aroundRows.map(row => [row.awareness.sessionId, row]));
  const relations = new Map<string, SessionAroundRelationV1>();
  if (sessionId && !runId) {
    const reports = indexSessionReportsV1(entries);
    if (leadId && entries.has(leadId) && entries.get(sessionId)?.manager?.sessionId === leadId) {
      relations.set(leadId, 'lead');
      for (const peer of reports.get(leadId) ?? []) if (peer !== sessionId) relations.set(peer, 'peer');
    }
    for (const helper of reports.get(sessionId) ?? []) if (helper !== sessionId) relations.set(helper, 'helper');
    if (around.includeDeeper) {
      for (const [id, relation] of relations) {
        if (relation !== 'helper' && relation !== 'descendant') continue;
        for (const child of reports.get(id) ?? []) {
          if (child !== sessionId && !relations.has(child)) relations.set(child, 'descendant');
        }
      }
    }
  } else if (sessionId && sessionIsLead && entries.has(sessionId)) {
    relations.set(sessionId, 'lead');
  }
  const sessions = [...relations].flatMap(([id, relation]) => {
    const row = entries.get(id);
    if (!row) return [];
    const { awareness, writable, sameFolder } = row;
    const terminal = awareness.lifecycle === 'archived' || awareness.lifecycle === 'failed' || awareness.lifecycle === 'cancelled';
    if (!around.includeFinished && terminal && relation !== 'lead') return [];
    return [{
      name: awareness.title ?? 'Session', relation,
      state: terminal ? awareness.lifecycle
        : awareness.operational.primary === 'none' ? awareness.runtime : awareness.operational.primary,
      currentWork: awareness.currentWork?.title ?? awareness.nowLine ?? null,
      ...(sameFolder && id !== sessionId ? { folderHint: 'works in the same folder as you' as const } : {}),
      ...(writable ? { address: { serverId, sessionId: id } } : { unavailable: 'This Session cannot be written to.' }),
    }];
  });
  const backgroundRuns = {
    working,
    ...(runEntries && (runId || around.includeRuns) ? { entries: runEntries.map(entry => {
      if (!sessionId || !('address' in entry) || entries.get(sessionId)?.writable) return entry;
      const { address: _address, ...visible } = entry;
      return { ...visible, unavailable: 'This Run cannot be written to from this Session.' };
    }) } : {}),
  };
  return completeActionResult({ view: 'around', sessions, backgroundRuns, ...(refusal ? { refusal } : {}) });
}
