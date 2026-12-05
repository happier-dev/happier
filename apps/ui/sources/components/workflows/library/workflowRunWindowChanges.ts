import { getStorage } from '@/sync/domains/state/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { isTriggeredWorkflowRun } from '@/components/sessions/work/workflowRunTriggerScope';
import { buildWorkflowRunListFilter, listWorkflowRuns } from '@/sync/domains/workflows/workflowRunListActions';
import type { WorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { isBeyondWorkflowRunListSpan, workflowRunListFrontier, workflowRunListWindowStoreKey, workflowRunRowFromSummary, workflowRunStoreKey,
    type WorkflowRunListWindowId, type WorkflowRunRow } from '@/sync/store/domains/workflowRuns';

/** Work membership requires the immutable trigger scope carried by the Session list answer. */
export function assertWorkflowRunWindowScope(windowId: WorkflowRunListWindowId, runs: readonly WorkflowRunSummaryV1[]): void {
    if ((windowId.startsWith('session-origin:') || windowId.startsWith('session-destination:'))
        && runs.some(run => isTriggeredWorkflowRun(run) && run.automationScopeSessionId === undefined)) {
        throw new Error('workflow_run_scope_unavailable');
    }
}

/** Refresh changed rows through the same server filter that owns this window's membership. */
export async function refreshWorkflowRunWindowChanges(
    windowId: Exclude<WorkflowRunListWindowId, 'automationAttention' | 'automationLatest'>,
    change: WorkflowRunListInvalidation,
    lifetime: ServerAccountScopeLifetime,
    signal: AbortSignal,
    projection?: 'membership',
): Promise<'current' | 'unchanged' | 'changed'> {
    const storeId = workflowRunListWindowStoreKey(windowId, lifetime.scope);
    const before = getStorage().getState();
    const window = before.workflowRunListWindows[storeId];
    if (!window) return 'changed';
    const sources = change.sourceArtifactIds;
    const sourceIds = new Set(sources);
    const filter = buildWorkflowRunListFilter(windowId);
    const attentionOnly = filter.attention === 'required' && Object.keys(filter).every(key => key === 'attention');
    // A server-confirmed non-attention write cannot change membership of an attention-only window.
    if (attentionOnly && change.attentionUnchanged === true && !sources?.length) return 'current';
    // A materialized origin is the same immutable relation used by the server query.
    // Unrelated Session pushes need neither a membership request nor a window publication.
    if (change.summaryCurrent && !sources?.length && change.runIds?.length) {
        const clearedWaitRunIds = new Set<string>();
        // The materialized summary carries the server's own attention predicate
        // (`attentionRequired`), so an attention-only window changes membership
        // only when that fact flips; a flip still reads the server's ordered answer.
        const current = change.runIds.every(id => {
            const summary = before.workflowRunsById[workflowRunStoreKey(id, lifetime.scope)]?.summary;
            if (!summary) return false;
            if (filter.originSessionId !== undefined && summary.origin.originSessionId !== filter.originSessionId) return true;
            if (attentionOnly) return summary.attentionRequired === window.runIds.includes(id);
            if (filter.includeActiveWaits) {
                if (summary.invocationAttentionRequired) return false;
                clearedWaitRunIds.add(id);
            }
            return window.runIds.includes(id) && (filter.originSessionId !== undefined
                || Object.keys(filter).every(key => key === 'runIds' || key === 'targetSessionId'));
        });
        if (current) {
            if (clearedWaitRunIds.size > 0 && window.activeWaits?.length) {
                const activeWaits = window.activeWaits.filter(wait => !clearedWaitRunIds.has(wait.index.runId));
                if (activeWaits.length !== window.activeWaits.length) {
                    before.applyWorkflowRunListMembershipPatch({ scope: lifetime.scope, windowId: storeId,
                        runIds: window.runIds, entered: [], sourceArtifactIdsByRunId: {}, activeWaits });
                }
            }
            return 'current';
        }
    }
    const selectedIds = new Set(change.runIds);
    // A wake covering an exact selection is already the whole window read.
    if (!sources?.length && filter.runIds?.every(id => selectedIds.has(id))) return 'changed';
    const previousIds = new Set(window.runIds.filter(id => selectedIds.has(id)
        || sourceIds.has(window.sourceArtifactIdsByRunId?.[id] ?? '')));
    const currentIds = new Set<string>();
    const fetched = new Map<string, ReturnType<typeof workflowRunRowFromSummary>>();
    const fetchedWaits = filter.includeActiveWaits
        ? new Map<string, NonNullable<Awaited<ReturnType<typeof listWorkflowRuns>>['activeWaits']>[number]>() : null;
    const selections = [
        ...(change.runIds?.length ? [{ runIds: change.runIds }] : []),
        // The source query discovers newly visible Runs; exact windows retain
        // their own Run selection through the base filter above.
        ...(sources?.length ? [{ sourceArtifactIds: sources }] : []),
    ];
    const selectionResults = await Promise.all(selections.map(async (selection) => {
        const pages: Awaited<ReturnType<typeof listWorkflowRuns>>[] = [];
        let cursor: string | undefined;
        do {
            const page = await listWorkflowRuns({ filter: { ...filter, ...selection }, cursor,
                // Keep the window's admitted projection: membership is attention-only,
                // not a generic lean read for an already-materialized summary.
                projection, signal, accountLifetime: lifetime });
            if (!lifetime.isCurrent() || signal.aborted) return null;
            assertWorkflowRunWindowScope(windowId, page.runs);
            pages.push(page);
            cursor = page.nextCursor;
        } while (cursor);
        return pages;
    }));
    if (!lifetime.isCurrent() || signal.aborted || selectionResults.some(pages => pages === null)) return 'current';
    const observedRows: WorkflowRunRow[] | null = !change.summaryCurrent && projection === undefined ? [] : null;
    for (const pages of selectionResults) {
        for (const page of pages!) {
            for (const wait of page.activeWaits ?? []) fetchedWaits?.set(wait.index.id, wait);
            for (const run of page.runs) {
                const row = workflowRunRowFromSummary(run, page.metadataByRunId[run.id] ?? null,
                    page.supportsAnotherRoundByRunId?.[run.id], page.callerAccessByRunId?.[run.id]);
                observedRows?.push(row);
                if (previousIds.has(row.id) || !window.nextCursor || !window.frontier || !isBeyondWorkflowRunListSpan(row, window.frontier)) {
                    currentIds.add(row.id);
                    fetched.set(row.id, row);
                }
            }
        }
    }
    if (observedRows?.length) getStorage().getState().upsertWorkflowRuns(observedRows, lifetime.scope);
    const waitFacts = fetchedWaits ? [
        ...(window.activeWaits ?? []).filter(wait => !previousIds.has(wait.index.runId)),
        ...[...fetchedWaits.values()].filter(wait => currentIds.has(wait.index.runId)),
    ] : undefined;
    if (previousIds.size === currentIds.size && [...previousIds].every(id => currentIds.has(id))) {
        if (waitFacts !== undefined) {
            const after = getStorage().getState();
            if (after.workflowRunListWindows[storeId] !== window) return 'changed';
            after.applyWorkflowRunListMembershipPatch({ scope: lifetime.scope, windowId: storeId,
                runIds: window.runIds, entered: [], sourceArtifactIdsByRunId: {}, activeWaits: waitFacts });
        }
        return 'unchanged';
    }
    // A known Run entering or leaving the loaded span is a row-level change: restate the window's
    // membership in its (createdAt desc, id desc) order instead of re-reading every loaded page.
    // Source discovery and membership-only windows (no bodies to order by) keep the window read.
    if (sources?.length || projection !== undefined) return 'changed';
    const after = getStorage().getState();
    const current = after.workflowRunListWindows[storeId];
    if (current !== window) return 'changed';
    const left = new Set([...previousIds].filter(id => !currentIds.has(id)));
    const entered = [...currentIds].filter(id => !previousIds.has(id) && !window.runIds.includes(id)).map(id => fetched.get(id)!);
    const kept = window.runIds.filter(id => !left.has(id)).map(id => fetched.get(id) ?? after.workflowRunsById[workflowRunStoreKey(id, lifetime.scope)]);
    if (kept.some(row => row === undefined || workflowRunListFrontier(row) === undefined)) return 'changed';
    const ordered = [...(kept as NonNullable<(typeof kept)[number]>[]), ...entered]
        .sort((a, b) => isBeyondWorkflowRunListSpan(a, b) ? 1 : isBeyondWorkflowRunListSpan(b, a) ? -1 : 0);
    after.applyWorkflowRunListMembershipPatch({ scope: lifetime.scope, windowId: storeId, runIds: ordered.map(row => row.id),
        entered, activeWaits: waitFacts, sourceArtifactIdsByRunId: Object.fromEntries(entered.flatMap(row => row.summary?.sourceArtifactId
            ? [[row.id, row.summary.sourceArtifactId] as const] : [])) });
    return 'unchanged';
}
