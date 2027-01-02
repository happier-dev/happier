import { getStorage } from '@/sync/domains/state/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { isTriggeredWorkflowRun } from '@/components/sessions/work/workflowRunTriggerScope';
import { buildWorkflowRunListFilter, isWorkflowAssignmentRunWindowId, listWorkflowRuns } from '@/sync/domains/workflows/workflowRunListActions';
import type { WorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { isBeyondWorkflowRunListSpan, isWorkflowRunFailureNews, workflowRunListFrontier, workflowRunListWindowStoreKey, workflowRunRowFromSummary, workflowRunStoreKey,
    type WorkflowRunListWindowId, type WorkflowRunRow } from '@/sync/store/domains/workflowRuns';

/** Work membership requires the immutable trigger scope carried by the Session list answer. */
export function assertWorkflowRunWindowScope(windowId: WorkflowRunListWindowId, runs: readonly WorkflowRunSummaryV1[]): void {
    if ((windowId.startsWith('session-origin:') || windowId.startsWith('session-destination:') || windowId.startsWith('session-work:'))
        && runs.some(run => isTriggeredWorkflowRun(run) && run.automationScopeSessionId === undefined)) {
        throw new Error('workflow_run_scope_unavailable');
    }
}

function readPluginEventTriggerId(run: WorkflowRunSummaryV1): string | undefined {
    const cause = run.origin.kind === 'automation' ? run.origin.cause : undefined;
    return cause?.kind === 'trigger' && cause.triggerKind === 'pluginEvent' ? cause.triggerId : undefined;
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
    const windowRunIdSet = new Set(window.runIds);
    const filter = buildWorkflowRunListFilter(windowId);
    const filterKeys = Object.keys(filter);
    const assignment = isWorkflowAssignmentRunWindowId(windowId);
    const dispositionTriggerId = projection === undefined && windowId.startsWith('trigger:') ? filter.triggerId : undefined;
    let refreshDispositions = false;
    const attentionOnly = filter.attention === 'required' && filterKeys.every(key => key === 'attention');
    const failureNewsRunIds = new Set(window.failureNewsRunIds);
    // A Run can stay in the attention window while its claim changes: a held Run that then fails is only news.
    const sameClaim = (run: WorkflowRunSummaryV1) => !attentionOnly || isWorkflowRunFailureNews(run) === failureNewsRunIds.has(run.id);
    // Who started a Run and what kind of start it was never change, so only its state moves it in or out.
    const statesOnly = filter.states !== undefined && filterKeys.every(key => key === 'states' || key === 'origin' || key === 'starter');
    const stateSet = statesOnly ? new Set(filter.states) : null;
    const unfilteredAll = filterKeys.length === 0;
    // A server-confirmed non-attention write cannot change membership of an attention-only window.
    if (attentionOnly && change.attentionUnchanged === true && !sources?.length) return 'current';
    // A materialized origin is the same immutable relation used by the server query.
    // Unrelated Session pushes need neither a membership request nor a window publication.
    if (change.summaryCurrent && !sources?.length && change.runIds?.length) {
        const clearedWaitRunIds = new Set<string>();
        // The materialized summary carries the server's own attention predicate
        // (`attentionRequired`) and state (`summary.state`), so attention-only and
        // states-only ('active') windows change membership only when that predicate flips.
        const current = change.runIds.every(id => {
            const row = before.workflowRunsById[workflowRunStoreKey(id, lifetime.scope)];
            const summary = row?.summary;
            if (!summary) return false;
            // Linked dispositions wake through the Run even when the feed has no usable hint.
            const eventTriggerId = dispositionTriggerId === undefined ? undefined : readPluginEventTriggerId(summary);
            if (eventTriggerId !== undefined) {
                refreshDispositions = eventTriggerId === dispositionTriggerId;
                return !refreshDispositions;
            }
            const inWindow = windowRunIdSet.has(id);
            if (filter.originSessionId !== undefined && summary.origin.originSessionId !== filter.originSessionId) return true;
            if (attentionOnly) return summary.attentionRequired === inWindow && (!inWindow || sameClaim(summary));
            if (stateSet !== null) {
                const matchesState = stateSet.has(summary.state);
                if (matchesState === inWindow) return true;
                // A newly active Run strictly beyond the loaded page's frontier cannot enter this span.
                return matchesState && !inWindow && window.nextCursor !== null && window.frontier !== undefined
                    && isBeyondWorkflowRunListSpan(row, window.frontier);
            }
            if (unfilteredAll) {
                return inWindow || (window.nextCursor !== null && window.frontier !== undefined
                    && isBeyondWorkflowRunListSpan(row, window.frontier));
            }
            if (filter.includeActiveWaits) {
                if (summary.invocationAttentionRequired) return false;
                clearedWaitRunIds.add(id);
            }
            return inWindow && (filter.originSessionId !== undefined
                || filterKeys.every(key => key === 'runIds' || key === 'targetSessionId'));
        });
        if (refreshDispositions) return 'changed';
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
    // The changes feed cannot open the assignment link supplied by this filtered list.
    const observedRows: WorkflowRunRow[] | null = (assignment || !change.summaryCurrent) && projection === undefined ? [] : null;
    for (const pages of selectionResults) {
        for (const page of pages!) {
            for (const wait of page.activeWaits ?? []) fetchedWaits?.set(wait.index.id, wait);
            for (const run of page.runs) {
                if (dispositionTriggerId !== undefined && readPluginEventTriggerId(run) === dispositionTriggerId) {
                    refreshDispositions = true;
                }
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
    if (refreshDispositions) return 'changed';
    const waitFacts = fetchedWaits ? [
        ...(window.activeWaits ?? []).filter(wait => !previousIds.has(wait.index.runId)),
        ...[...fetchedWaits.values()].filter(wait => currentIds.has(wait.index.runId)),
    ] : undefined;
    if ([...currentIds].some(id => previousIds.has(id) && !sameClaim(fetched.get(id)!.summary!))) return 'changed';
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
    const entered = [...currentIds].filter(id => !previousIds.has(id) && !windowRunIdSet.has(id)).map(id => fetched.get(id)!);
    const kept = window.runIds.filter(id => !left.has(id)).map(id => fetched.get(id) ?? after.workflowRunsById[workflowRunStoreKey(id, lifetime.scope)]);
    const sortable: Array<{ row: WorkflowRunRow; frontier: NonNullable<ReturnType<typeof workflowRunListFrontier>> }> = [];
    for (const row of kept) {
        if (row === undefined) return 'changed';
        const frontier = workflowRunListFrontier(row);
        if (frontier === undefined) return 'changed';
        sortable.push({ row, frontier });
    }
    for (const row of entered) {
        const frontier = workflowRunListFrontier(row);
        if (frontier === undefined) return 'changed';
        sortable.push({ row, frontier });
    }
    sortable.sort((a, b) => isBeyondWorkflowRunListSpan(a.frontier, b.frontier) ? 1 : isBeyondWorkflowRunListSpan(b.frontier, a.frontier) ? -1 : 0);
    const ordered = sortable.map(entry => entry.row);
    after.applyWorkflowRunListMembershipPatch({ scope: lifetime.scope, windowId: storeId, runIds: ordered.map(row => row.id),
        entered, activeWaits: waitFacts, sourceArtifactIdsByRunId: Object.fromEntries(entered.flatMap(row => row.summary?.sourceArtifactId
            ? [[row.id, row.summary.sourceArtifactId] as const] : [])) });
    return 'unchanged';
}
