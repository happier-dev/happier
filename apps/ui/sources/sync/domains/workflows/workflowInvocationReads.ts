import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowInvocationListResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { storage } from '@/sync/domains/state/storageStore';
import { selectWorkflowInvocationCurrentOpened, workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';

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
            if (!fact || (input.includeContent && !selectWorkflowInvocationCurrentOpened(known, id))) return;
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

type OpenedInvocationProgress = NonNullable<WorkflowInvocationListResultV1['invocationDetails']>[number];

type InvocationProgressSelection = Readonly<{ invocationId: string } | { invocationIds: readonly string[] }>;

function canIsolateInvocationReadFailure(error: unknown): boolean {
    if (!(error instanceof WorkflowActionError)) return false;
    if (error.code === 'content_unavailable' || error.code === 'history_not_readable') return true;
    // The storage route also reports a malformed or misbound sidecar as 422 invalid_input.
    const cause = error.failureCause;
    return error.code === 'invalid_input' && cause?.httpStatus === 422
        && (!('workflowInputReason' in cause) || cause.workflowInputReason === undefined);
}

type PendingInvocationProgressWaiter = {
    readonly requestedIds: readonly string[];
    readonly signal: AbortSignal;
    aborted: boolean;
    cleanupAbort: () => void;
    readonly resolve: (opened: readonly OpenedInvocationProgress[]) => void;
    readonly reject: (error: unknown) => void;
};

type PendingInvocationProgressBatch = {
    readonly accountLifetime: ServerAccountScopeLifetime;
    readonly runId: string;
    readonly waiters: PendingInvocationProgressWaiter[];
    onWaiterAbort?: () => void;
};

const pendingProgressBatchesByLifetime = new WeakMap<
    ServerAccountScopeLifetime,
    Map<string, PendingInvocationProgressBatch>
>();

async function flushInvocationProgressBatch(batch: PendingInvocationProgressBatch): Promise<void> {
    const { accountLifetime, runId } = batch;
    const byRun = pendingProgressBatchesByLifetime.get(accountLifetime);
    if (byRun?.get(runId) === batch) {
        byRun.delete(runId);
        if (byRun.size === 0) pendingProgressBatchesByLifetime.delete(accountLifetime);
    }

    const activeWaiters = batch.waiters.filter(waiter => !waiter.aborted && !waiter.signal.aborted);
    if (activeWaiters.length === 0 || !accountLifetime.isCurrent()) {
        for (const waiter of batch.waiters) {
            waiter.cleanupAbort();
            waiter.resolve([]);
        }
        return;
    }

    const uniqueIds: string[] = [];
    const seenIds = new Set<string>();
    for (const waiter of activeWaiters) {
        for (const id of waiter.requestedIds) {
            if (!seenIds.has(id)) {
                seenIds.add(id);
                uniqueIds.push(id);
            }
        }
    }
    if (uniqueIds.length === 0) {
        for (const waiter of activeWaiters) {
            waiter.cleanupAbort();
            waiter.resolve([]);
        }
        return;
    }

    const batchController = new AbortController();
    const retirement = accountLifetime.onRetire(() => batchController.abort());
    batch.onWaiterAbort = () => {
        if (activeWaiters.every(waiter => waiter.aborted || waiter.signal.aborted)) {
            batchController.abort();
        }
    };

    const selection: InvocationProgressSelection = uniqueIds.length === 1
        ? { invocationId: uniqueIds[0]! }
        : { invocationIds: uniqueIds };
    const actions = createWorkflowRunDetailActions({ accountLifetime });
    const isCurrent = () => !batchController.signal.aborted && accountLifetime.isCurrent();
    const openedById = new Map<string, OpenedInvocationProgress>();
    let parentRevision = 0;

    async function readPages(request: InvocationProgressSelection): Promise<void> {
        let cursor: string | undefined;
        do {
            const page = await actions.listInvocations({
                runId, ...request, includeContent: true, ...(cursor === undefined ? {} : { cursor }),
            }, batchController.signal);
            if (!isCurrent()) return;
            for (const opened of page.invocationDetails ?? []) openedById.set(opened.index.id, opened);
            parentRevision = Math.max(parentRevision, page.parentRevision);
            cursor = page.nextCursor;
        } while (cursor !== undefined);
    }

    let batchError: unknown;
    let hasBatchError = false;
    const errorByInvocationId = new Map<string, unknown>();

    try {
        await readPages(selection);
    } catch (error) {
        if (isCurrent()) {
            if (!('invocationIds' in selection) || selection.invocationIds.length < 2 || !canIsolateInvocationReadFailure(error)) {
                batchError = error;
                hasBatchError = true;
            } else {
                // A page can fail on one unreadable body. Isolate only the records
                // whose exact progress has not already opened on a completed page.
                const remainingIds = selection.invocationIds.filter(id => !openedById.has(id));
                const outcomes = await Promise.allSettled(remainingIds.map(invocationId => readPages({ invocationId })));
                for (let index = 0; index < remainingIds.length; index += 1) {
                    const outcome = outcomes[index]!;
                    if (outcome.status === 'rejected') {
                        errorByInvocationId.set(remainingIds[index]!, outcome.reason);
                    }
                }
            }
        }
    } finally {
        retirement.dispose();
        if (isCurrent() && openedById.size > 0) {
            storage.getState().upsertWorkflowRunInvocations({
                scope: accountLifetime.scope,
                runId,
                invocations: Array.from(openedById.values(), opened => ({ ...opened.index, opened })),
                parentRevision,
            });
        }
        for (const waiter of activeWaiters) {
            waiter.cleanupAbort();
            if (waiter.aborted || waiter.signal.aborted || !accountLifetime.isCurrent()) {
                waiter.resolve([]);
                continue;
            }
            if (hasBatchError) {
                waiter.reject(batchError);
                continue;
            }
            if (errorByInvocationId.size > 0) {
                const failures = waiter.requestedIds
                    .filter(id => errorByInvocationId.has(id))
                    .map(id => errorByInvocationId.get(id));
                if (failures.length > 0) {
                    const refusal = failures.find(reason => !canIsolateInvocationReadFailure(reason)) ?? failures[0];
                    waiter.reject(refusal);
                    continue;
                }
            }
            waiter.resolve(waiter.requestedIds.flatMap(id => {
                const opened = openedById.get(id);
                return opened ? [opened] : [];
            }));
        }
    }
}

/** Open exactly the demanded historical attempts. Same-tick reads for one Run coalesce into one batched request. */
export function readWorkflowRunInvocationProgress(input: Readonly<{
    runId: string;
    accountLifetime: ServerAccountScopeLifetime;
    signal: AbortSignal;
}> & InvocationProgressSelection): Promise<readonly OpenedInvocationProgress[]> {
    const { accountLifetime, signal, runId } = input;
    const requestedIds = 'invocationId' in input ? [input.invocationId] : input.invocationIds;
    if (signal.aborted || !accountLifetime.isCurrent() || requestedIds.length === 0) {
        return Promise.resolve([]);
    }

    let byRun = pendingProgressBatchesByLifetime.get(accountLifetime);
    if (!byRun) {
        byRun = new Map();
        pendingProgressBatchesByLifetime.set(accountLifetime, byRun);
    }
    let batch = byRun.get(runId);
    if (!batch) {
        batch = { accountLifetime, runId, waiters: [] };
        byRun.set(runId, batch);
        const scheduled = batch;
        queueMicrotask(() => {
            void flushInvocationProgressBatch(scheduled);
        });
    }

    const activeBatch = batch;
    return new Promise<readonly OpenedInvocationProgress[]>((resolve, reject) => {
        const waiter: PendingInvocationProgressWaiter = {
            requestedIds,
            signal,
            aborted: false,
            cleanupAbort: () => {},
            resolve,
            reject,
        };
        const onAbort = () => {
            if (waiter.aborted) return;
            waiter.aborted = true;
            waiter.cleanupAbort();
            resolve([]);
            activeBatch.onWaiterAbort?.();
        };
        waiter.cleanupAbort = () => {
            signal.removeEventListener('abort', onAbort);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        activeBatch.waiters.push(waiter);
    });
}
