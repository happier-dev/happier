import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowInvocationListResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { storage } from '@/sync/domains/state/storageStore';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';

import { WorkflowActionError } from './workflowActionError';
import { createWorkflowRunDetailActions } from './workflowRunDetailActions';

/** Retained facts own the revision frontier; requests keep no second cache. */
export async function refreshWorkflowRunInvocationHistory(input: Readonly<{
    runId: string;
    accountLifetime: ServerAccountScopeLifetime;
    signal: AbortSignal;
    includeContent?: true;
}>): Promise<void> {
    const { runId, accountLifetime, signal } = input;
    const known = storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId, accountLifetime.scope)];
    const knownContentRevisions: Record<string, string> = {};
    if (known) {
        const recordKnown = (id: string) => {
            if (id in knownContentRevisions) return;
            const fact = known.factsById[id];
            if (!fact || (input.includeContent && fact.opened?.index.contentRevision !== fact.contentRevision)) return;
            knownContentRevisions[fact.id] = fact.contentRevision;
        };
        for (const id of known.history.invocationIds) recordKnown(id);
        for (const id of known.attention.invocationIds) recordKnown(id);
        if (known.firstFailedId !== null) recordKnown(known.firstFailedId);
    }
    const actions = createWorkflowRunDetailActions({ accountLifetime });
    const invocations: WorkflowInvocationListResultV1['invocations'] = [];
    const invocationDetails: NonNullable<WorkflowInvocationListResultV1['invocationDetails']> = [];
    let parentRevision = 0;
    let cursor: string | undefined;
    do {
        // Keep this snapshot fixed through continuation pages: their cursors
        // bind the complete selection, including these already-held revisions.
        const page = await actions.listInvocations({ runId, knownContentRevisions,
            ...(input.includeContent ? { includeContent: true } : {}), ...(cursor === undefined ? {} : { cursor }) }, signal);
        if (signal.aborted || !accountLifetime.isCurrent()) return;
        invocations.push(...page.invocations);
        invocationDetails.push(...(page.invocationDetails ?? []));
        parentRevision = Math.max(parentRevision, page.parentRevision);
        cursor = page.nextCursor;
    } while (cursor !== undefined);
    // A delta cursor binds its revision snapshot, so it cannot become the
    // ordinary history window's continuation. Publish the completed span once.
    storage.getState().applyWorkflowRunInvocationPage({ scope: accountLifetime.scope, runId,
        invocations, invocationDetails, nextCursor: null, parentRevision, mode: 'delta' });
}

type InvocationProgressSelection = Readonly<{ invocationId: string } | { invocationIds: readonly string[] }>;

function canIsolateInvocationReadFailure(error: unknown): boolean {
    if (!(error instanceof WorkflowActionError)) return false;
    if (error.code === 'content_unavailable' || error.code === 'history_not_readable') return true;
    // The storage route also reports a malformed or misbound sidecar as 422 invalid_input.
    const cause = error.failureCause;
    return error.code === 'invalid_input' && cause?.httpStatus === 422
        && (!('workflowInputReason' in cause) || cause.workflowInputReason === undefined);
}

/** Open exactly the demanded historical attempts. Recovery remains an explicit detail read. */
export async function readWorkflowRunInvocationProgress(input: Readonly<{
    runId: string;
    accountLifetime: ServerAccountScopeLifetime;
    signal: AbortSignal;
}> & InvocationProgressSelection): Promise<void> {
    const { accountLifetime, signal, runId, ...selection } = input;
    const actions = createWorkflowRunDetailActions({ accountLifetime });
    const isCurrent = () => !signal.aborted && accountLifetime.isCurrent();
    const openedList: NonNullable<WorkflowInvocationListResultV1['invocationDetails']> = [];
    let parentRevision = 0;

    async function readPages(request: InvocationProgressSelection): Promise<void> {
        let cursor: string | undefined;
        do {
            const page = await actions.listInvocations({
                runId, ...request, includeContent: true, ...(cursor === undefined ? {} : { cursor }),
            }, signal);
            if (!isCurrent()) return;
            openedList.push(...(page.invocationDetails ?? []));
            parentRevision = Math.max(parentRevision, page.parentRevision);
            cursor = page.nextCursor;
        } while (cursor !== undefined);
    }

    try {
        await readPages(selection);
    } catch (error) {
        if (!isCurrent()) return;
        if (!('invocationIds' in selection) || selection.invocationIds.length < 2 || !canIsolateInvocationReadFailure(error)) {
            throw error;
        }
        // A page can fail on one unreadable body. Isolate only the records
        // whose exact progress has not already opened on a completed page.
        const openedIds = new Set(openedList.map(opened => opened.index.id));
        const remainingIds = selection.invocationIds.filter(id => !openedIds.has(id));
        const outcomes = await Promise.allSettled(remainingIds.map(invocationId => readPages({ invocationId })));
        const refusals = outcomes.filter(outcome => outcome.status === 'rejected');
        const refusal = refusals.find(outcome => !canIsolateInvocationReadFailure(outcome.reason)) ?? refusals[0];
        if (refusal) throw refusal.reason;
    } finally {
        if (isCurrent() && openedList.length > 0) {
            storage.getState().upsertWorkflowRunInvocations({
                scope: accountLifetime.scope,
                runId,
                invocations: openedList.map(opened => ({ ...opened.index, opened })),
                parentRevision,
            });
        }
    }
}
