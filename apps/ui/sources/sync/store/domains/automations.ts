import type { AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import type { HappyError } from '@/utils/errors/errors';
import type {
    AutomationDefinition,
    AutomationDefinitionRun,
    AutomationDefinitionUnavailableRow,
} from '@/sync/domains/automations/automationTypes';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import {
    applyAutomationDefinitionDetail,
    attachAutomationDefinitionDetail,
    hasMatchingAutomationDefinitionTriggerBindings,
    markAutomationDefinitionContentUnavailable,
} from '@/sync/domains/automations/automationDefinitionProjection';
import { projectAutomationDefinitionSessionLink } from '@/sync/domains/automations/automationSessionLink';
import { getAutomationDefinitionRunCauseAt } from '@/sync/domains/automations/automationRunCause';
import { loadSyncTuning } from '@/sync/runtime/syncTuning';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowTriggerListRequestV1, WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { projectSessionWorkflowTriggerSets } from '@/sync/domains/workflows/workflowTriggerSession';
import { matchesWorkflowTriggerQuery, workflowTriggerQueryKey } from '@/sync/domains/workflows/workflowTriggerQuery';

import type { StoreGet, StoreSet } from './_shared';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createRowInventoryReceiptOrdering } from '@/sync/store/settings/rowInventoryReceiptOrdering';
import {
    mergeWorkflowRunBodies,
    releaseWorkflowRunBodies,
    workflowRunRowFromAutomationRun,
    workflowRunStoreKey,
    type WorkflowRunsById,
    type WorkflowRunsDomain,
} from './workflowRuns';

const AUTOMATION_RUNS_MAX_ENTRIES_PER_AUTOMATION = loadSyncTuning().automationRunsMaxEntriesPerAutomation;

type AutomationDefinitionTraversal = Readonly<{
    nextCursor: string;
    automations: Record<string, AutomationDefinition>;
}>;

type AutomationRunTraversal = Readonly<{
    nextCursor: string;
    runIds: string[];
}>;

/**
 * The Run state this domain owns is membership, not content: which Runs belong
 * to an Automation's query, in what order, and where its continuation is. The
 * bodies live once in `workflowRunsById`, so an exact read and an Automation
 * list cannot render two versions of the same Run.
 */
type AutomationRunsSlice = WorkflowRunsDomain;

function mergeTriggerSets(previous: AutomationsDomain['workflowTriggerSetsById'], incoming: readonly WorkflowTriggerSetV1[],
    scope: ServerAccountScope, ordering: ReturnType<typeof createRowInventoryReceiptOrdering>) {
    let next: Record<string, WorkflowTriggerSetV1> | null = null;
    const changedKeys: string[] = [];
    for (const value of incoming) {
        const known = (next ?? previous)[value.automationId];
        if (!ordering.admitRead(scope, value.automationId, value.revision, known?.revision)
            || sameStrictJsonValue(known, value)) continue;
        next ??= { ...previous };
        next[value.automationId] = value;
        changedKeys.push(value.automationId);
    }
    return next ? markChangedStorageKeys(next, previous, changedKeys) : previous;
}

function matchesTriggerTargetQuery(queryKey: string, set: WorkflowTriggerSetV1 | undefined) {
    return matchesWorkflowTriggerQuery(queryKey, set) !== false;
}

function isNewerTriggerReceipt(known: WorkflowTriggerSetV1 | undefined, written: WorkflowTriggerSetV1) {
    return known === undefined || written.revision > known.revision;
}

/** An addressed read retains canonical receipts without publishing into another focused Account. */
export function applyWorkflowTriggerSnapshotReceipt(
    previous: readonly WorkflowTriggerSetV1[], queryKey: string, written: WorkflowTriggerSetV1,
) {
    const index = previous.findIndex(set => set.automationId === written.automationId);
    const known = index < 0 ? undefined : previous[index];
    if (known && written.revision < known.revision) return null;
    if (queryKey.startsWith('managed:') && index < 0 && matchesWorkflowTriggerQuery(queryKey, written) === undefined) return null;
    if (!matchesTriggerTargetQuery(queryKey, written)) return index < 0 ? null
        : previous.filter(set => set.automationId !== written.automationId);
    if (!isNewerTriggerReceipt(known, written)) return previous;
    return index < 0 ? [...previous, written] : previous.map((set, position) => position === index ? written : set);
}

function reconcileTriggerTargetMemberships(
    windows: AutomationsDomain['workflowTriggerSetIdsByQuery'],
    facts: AutomationsDomain['workflowTriggerSetsById'],
    observedIds: ReadonlySet<string>,
    changedKeys?: Set<string>,
) {
    let next = windows;
    for (const [queryKey, ids] of Object.entries(windows)) {
        if (queryKey !== 'account_inline' && queryKey !== 'account_source_unavailable'
            && !queryKey.startsWith('workflow:') && !queryKey.startsWith('managed:')) continue;
        const retained = ids.filter(id => !observedIds.has(id) || matchesTriggerTargetQuery(queryKey, facts[id]));
        if (retained.length !== ids.length) {
            next = { ...next, [queryKey]: retained };
            changedKeys?.add(queryKey);
        }
    }
    return next;
}

const EMPTY_TRIGGER_SETS: readonly WorkflowTriggerSetV1[] = [];
type FocusedAccountTriggerRead = Readonly<{ lifetime: ServerAccountScopeLifetime; revision: object; wake?: object }>;
type FocusedAccountTriggerCensus = Readonly<{ wake?: object; settled?: FocusedAccountTriggerRead }>;
type FocusedAccountDetailCensus = Readonly<{ scope: ServerAccountScope; revision: object }>;
export type ApplyAutomationsOptions = Readonly<{
    includePrivateDefinitions?: boolean;
    /** Only set by the canonical complete-walk owner (`ensureCompleteFocusedAutomationDetails`), which always drains to `nextCursor === null`. */
    deferIntermediatePublish?: boolean;
}>;

/** One reader instance per mounted query; unrelated queries keep the same selected value. */
export function createWorkflowTriggerSetSelector(queryKey: string, includeEmpty = false) {
    const sessionId = queryKey.startsWith('session:') ? queryKey.slice('session:'.length) : null;
    let previous: readonly WorkflowTriggerSetV1[] = EMPTY_TRIGGER_SETS;
    let previousFacts: AutomationsDomain['workflowTriggerSetsById'] | null = null;
    let previousIds: readonly string[] | undefined;
    let previousAccountIds: readonly string[] | undefined;
    return (state: Pick<AutomationsDomain, 'workflowTriggerSetsById' | 'workflowTriggerSetIdsByQuery'>) => {
        const ids = state.workflowTriggerSetIdsByQuery[queryKey];
        const accountIds = sessionId === null ? undefined : state.workflowTriggerSetIdsByQuery.account_all;
        if (previousFacts === state.workflowTriggerSetsById && previousIds === ids && previousAccountIds === accountIds) return previous;
        previousFacts = state.workflowTriggerSetsById;
        previousIds = ids;
        previousAccountIds = accountIds;
        const querySets = (ids ?? []).flatMap(id => state.workflowTriggerSetsById[id] ?? []);
        const selected = sessionId === null ? querySets : projectSessionWorkflowTriggerSets(sessionId, querySets,
            (accountIds ?? []).flatMap(id => state.workflowTriggerSetsById[id] ?? []));
        const next = selected.filter((value) => {
            // Manual Account Automations keep their owned steps after reviewed conversion too.
            return includeEmpty || value.triggers.length > 0
                || ((queryKey === 'account_inline' || queryKey === 'account_all') && !value.scopeSessionId
                    && Boolean(value.legacy || value.target));
        });
        if (next.length === previous.length && next.every((value, index) => previous[index] === value)) return previous;
        previous = next;
        return previous;
    };
}

export const EMPTY_WORKFLOW_TRIGGER_CHANGE_SIGNAL = 0;
const UNKNOWN_MANAGED_QUERY = 'managed:unknown';

type TriggerChanges = Readonly<{
    version: number;
    byQuery: Readonly<Record<string, number>>;
    managedRestatements: Readonly<Record<string, number>>;
}>;

export const EMPTY_WORKFLOW_TRIGGER_CHANGES: TriggerChanges = { version: 0, byQuery: {}, managedRestatements: {} };
function readTriggerChange(changes: TriggerChanges, queryKey: string): number {
    const exact = changes.byQuery[queryKey] ?? EMPTY_WORKFLOW_TRIGGER_CHANGE_SIGNAL;
    return queryKey.startsWith('managed:') ? Math.max(exact,
        changes.managedRestatements[queryKey] ?? changes.byQuery[UNKNOWN_MANAGED_QUERY] ?? EMPTY_WORKFLOW_TRIGGER_CHANGE_SIGNAL)
        : exact;
}

/** Opened reads consume only the Automation producer's signal for their query. */
export function createWorkflowTriggerChangeSelector(sessionId: string | null, workflow: string | null = null,
    scope: Extract<WorkflowTriggerListRequestV1, { scope: string }>['scope'] = 'account_inline',
    managedTarget?: Readonly<{ homeId: string; managedId: string }>) {
    const queryKey = workflowTriggerQueryKey(managedTarget ? { managedTarget }
        : sessionId !== null ? { lifetimeSession: { sessionId } } : workflow !== null ? { workflow } : { scope });
    return (state: Pick<AutomationsDomain, 'workflowTriggerChanges'>) => readTriggerChange(state.workflowTriggerChanges, queryKey);
}

function automationTriggerQueryKeys(automation: AutomationDefinition | undefined): string[] {
    if (!automation) return [];
    const keys = ['account_all'];
    if (automation.scopeSessionId) {
        keys.push(workflowTriggerQueryKey({ lifetimeSession: { sessionId: automation.scopeSessionId } }));
    } else if (automation.workflowDefinitionId) {
        keys.push(workflowTriggerQueryKey({ workflow: automation.workflowDefinitionId }), 'account_source_unavailable');
    } else {
        keys.push('account_inline');
    }
    if (automation.managedTarget === undefined) keys.push(UNKNOWN_MANAGED_QUERY);
    else if (automation.managedTarget) keys.push(workflowTriggerQueryKey({ managedTarget: automation.managedTarget }));
    return keys;
}

function agreesWithOpenedTriggerSet(automation: AutomationDefinition, opened: WorkflowTriggerSetV1 | undefined): boolean {
    if (!opened || opened.health !== 'available' || opened.revision !== automation.templateVersion
        || opened.enabled !== automation.enabled || (opened.scopeSessionId ?? null) !== (automation.scopeSessionId ?? null)
        || opened.triggers.length !== automation.triggers.length) return false;
    const triggers = new Map(opened.triggers.map(trigger => [trigger.id, trigger]));
    return automation.triggers.every(trigger => {
        const current = triggers.get(trigger.id);
        if (!current) return false;
        // Public status fields can change without a private trigger revision.
        const fields = new Map<string, unknown>(Object.entries(current));
        return Object.entries(trigger).every(([key, value]) => sameStrictJsonValue(fields.get(key), value));
    });
}

function publishAutomationTriggerChanges(state: AutomationsDomain, automations: AutomationsDomain['automations'],
    changedIds: Iterable<string>): TriggerChanges {
    const previous = state.workflowTriggerChanges;
    const changedQueries = new Set<string>();
    const openedMemberships = new Map<string, Set<string>>();
    const isListed = (key: string, id: string) => {
        let membership = openedMemberships.get(key);
        if (!membership) {
            membership = new Set(state.workflowTriggerSetIdsByQuery[key]);
            openedMemberships.set(key, membership);
        }
        return membership.has(id);
    };
    let managedRestatements: Record<string, number> | undefined;
    for (const id of changedIds) {
        const before = state.automations[id];
        const after = automations[id];
        const oldKeys = automationTriggerQueryKeys(before);
        const newKeys = automationTriggerQueryKeys(after);
        const changedFields = before && after && (before.updatedAt !== after.updatedAt || before.lastRunAt !== after.lastRunAt
            || before.templateVersion !== after.templateVersion || before.enabled !== after.enabled
            || !sameStrictJsonValue(before.triggers, after.triggers));
        for (const key of oldKeys) {
            if (changedFields || !newKeys.includes(key)) {
                changedQueries.add(key);
                if (key === UNKNOWN_MANAGED_QUERY) managedRestatements = {};
            }
        }
        // A late Sync row adds no information to an exact opened query that already holds it.
        const addedKeys = newKeys.filter(key => !oldKeys.includes(key));
        if (!after || addedKeys.length === 0) continue;
        const restatesOpened = agreesWithOpenedTriggerSet(after, state.workflowTriggerSetsById[id]);
        for (const key of addedKeys) {
            if (key === UNKNOWN_MANAGED_QUERY) {
                // Older summaries without a target can affect any managed query. Only an
                // opened answer already holding this exact row can ignore the wake.
                if (restatesOpened) {
                    managedRestatements = Object.fromEntries(Object.keys(managedRestatements ?? state.workflowTriggerSetIdsByQuery)
                        .filter(query => query.startsWith('managed:') && isListed(query, id))
                        .map(query => [query, readTriggerChange(previous, query)]));
                } else {
                    managedRestatements = {};
                }
                changedQueries.add(key);
            } else if (!restatesOpened || !isListed(key, id)) {
                changedQueries.add(key);
            }
        }
    }
    if (changedQueries.size === 0) return previous;
    const version = previous.version + 1;
    const byQuery = { ...previous.byQuery };
    for (const key of changedQueries) byQuery[key] = version;
    return { version, byQuery, managedRestatements: managedRestatements ?? previous.managedRestatements };
}

function retainCurrentDefinitionDetail(params: Readonly<{
    previous: AutomationDefinition | undefined;
    incoming: AutomationDefinition;
}>): AutomationDefinition {
    const { previous, incoming } = params;
    if (!previous) return incoming;

    // A delayed list response must not regress a direct current revision.
    if (previous.templateVersion > incoming.templateVersion) {
        return previous;
    }
    if (previous.templateVersion < incoming.templateVersion || incoming.detail.kind !== 'unloaded') {
        return incoming;
    }

    // Summary refreshes never carry private content. The projection owner
    // decides whether the current summary can retain that private state.
    if (previous.detail.kind === 'unloaded') return incoming;
    if (previous.detail.kind === 'unavailable') {
        return hasMatchingAutomationDefinitionTriggerBindings(previous, incoming)
            ? markAutomationDefinitionContentUnavailable(incoming)
            : incoming;
    }

    const retained = attachAutomationDefinitionDetail(incoming, previous.detail.value);
    return retained
        ? { ...retained, linkedExistingSessionId: previous.linkedExistingSessionId }
        : incoming;
}

export type AutomationsDomain = {
    automationDefinitionRead: Readonly<{ lifetime: ServerAccountScopeLifetime; result:
        /** `unavailableAutomations`: stored rows the read could not read; every other row loaded. */
        | Readonly<{ kind: 'available'; unavailableAutomations?: readonly AutomationDefinitionUnavailableRow[] }>
        | Readonly<{ kind: 'unavailable'; reason: Readonly<{ code: string; status?: number; failureCause?: HappyError['failureCause'] }> }> }> | null;
    setAutomationDefinitionRead: (read: AutomationsDomain['automationDefinitionRead']) => void;
    hasCompleteEmptyAutomationCatalog: (lifetime: ServerAccountScopeLifetime) => boolean;
    /** Opened trigger content lives once; surfaces retain only query membership and drafts. */
    workflowTriggerSetsById: Readonly<Record<string, WorkflowTriggerSetV1>>;
    workflowTriggerSetIdsByQuery: Readonly<Record<string, readonly string[]>>;
    focusedAccountTriggerCensus: FocusedAccountTriggerCensus | null;
    focusedAccountDetailCensus: FocusedAccountDetailCensus | null;
    selectFocusedAccountTriggerRevision: (state: AutomationsDomain) => object;
    hasSettledFocusedAccountTriggerRead: (lifetime: ServerAccountScopeLifetime) => boolean;
    readCompleteFocusedAutomationDetails: (lifetime: ServerAccountScopeLifetime) => readonly AutomationDefinitionDetail[] | null;
    resetWorkflowTriggerSets: () => void;
    applyWorkflowTriggerSetPage: (input: Readonly<{
        queryKey: string; sets: readonly WorkflowTriggerSetV1[]; focusedAccountRead?: FocusedAccountTriggerRead;
    }>) => void;
    beginFocusedAccountTriggerRead: (lifetime: ServerAccountScopeLifetime) => FocusedAccountTriggerRead;
    invalidateFocusedAccountTriggerRead: () => void;
    upsertWorkflowTriggerSet: (input: Readonly<{
        queryKey?: string; set: WorkflowTriggerSetV1; schedulePolicyTriggerId?: WorkflowTriggerSetV1['triggers'][number]['id'];
    }>) => void;
    automations: Record<string, AutomationDefinition>;
    workflowTriggerChanges: TriggerChanges;
    automationDefinitionNextCursor: string | null;
    automationDefinitionWindowExtended: boolean;
    automationDefinitionTraversal: AutomationDefinitionTraversal | null;
    /** Ordered newest-first Run membership. Bodies live in `workflowRunsById`. */
    automationRunIdsByAutomationId: Record<string, string[]>;
    automationRunNextCursorByAutomationId: Record<string, string | null>;
    automationRunTraversalsByAutomationId: Record<string, AutomationRunTraversal>;
    applyAutomations: (automations: AutomationDefinition[], nextCursor?: string | null, options?: ApplyAutomationsOptions) => number | null;
    appendAutomations: (
        expectedCursor: string,
        expectedTraversalToken: number,
        automations: AutomationDefinition[],
        nextCursor: string | null,
        options?: ApplyAutomationsOptions,
    ) => boolean;
    upsertAutomation: (automation: AutomationDefinition) => void;
    applyAutomationDefinitionDetail: (detail: AutomationDefinitionDetail,
        options?: Readonly<{ replaceEqualRevision?: boolean }>) => AutomationDefinition;
    removeAutomation: (automationId: string, removedRevision?: number) => void;
    setAutomationRuns: (
        automationId: string,
        runs: AutomationDefinitionRun[],
        nextCursor: string | null,
    ) => number | null;
    refreshAutomationRunsWindow: (
        automationId: string,
        runs: AutomationDefinitionRun[],
        nextCursor: string | null,
    ) => void;
    appendAutomationRuns: (
        automationId: string,
        expectedCursor: string,
        expectedTraversalToken: number,
        runs: AutomationDefinitionRun[],
        nextCursor: string | null,
    ) => boolean;
    upsertAutomationRun: (run: AutomationDefinitionRun) => void;
};

/**
 * The Automation query's own ordering: newest cause first, then newest commit.
 * It reads the shared bodies but stays here, because "newest" for an Automation
 * history means the trigger occurrence, which is an Automation fact.
 */
function orderRunIdsNewestFirst(
    runsById: WorkflowRunsById,
    runIds: Iterable<string>,
): string[] {
    const unique = Array.from(new Set(runIds)).filter((runId) => runsById[workflowRunStoreKey(runId)]?.automation !== undefined
        && runsById[workflowRunStoreKey(runId)]?.automation !== null);
    return unique.sort((leftId, rightId) => {
        const left = runsById[workflowRunStoreKey(leftId)]!.automation!;
        const right = runsById[workflowRunStoreKey(rightId)]!.automation!;
        const rightCauseAt = getAutomationDefinitionRunCauseAt(right);
        const leftCauseAt = getAutomationDefinitionRunCauseAt(left);
        if (rightCauseAt !== leftCauseAt) {
            return rightCauseAt - leftCauseAt;
        }
        return right.updatedAt - left.updatedAt;
    });
}

function toRunIds(runs: readonly AutomationDefinitionRun[]): string[] {
    return runs.map((run) => run.id);
}

function indexAutomations(automations: AutomationDefinition[]): Record<string, AutomationDefinition> {
    return Object.fromEntries(automations.map((automation) => [automation.id, automation]));
}

function mergeAutomationDefinitions(
    previous: Record<string, AutomationDefinition>,
    incoming: AutomationDefinition[],
): Record<string, AutomationDefinition> {
    const next = { ...previous };
    for (const automation of incoming) {
        next[automation.id] = retainCurrentDefinitionDetail({
            previous: previous[automation.id],
            incoming: automation,
        });
    }
    return next;
}

function replaceAutomationDefinitions(
    previous: Record<string, AutomationDefinition>,
    incoming: AutomationDefinition[],
): Record<string, AutomationDefinition> {
    const next: Record<string, AutomationDefinition> = {};
    for (const automation of incoming) {
        next[automation.id] = retainCurrentDefinitionDetail({
            previous: previous[automation.id],
            incoming: automation,
        });
    }
    return next;
}

/**
 * Drop the Run membership of Automations a terminal traversal proved are gone.
 * The bodies they were holding are retired by `commitAutomationRunWindows`.
 */
function retainAutomationRunMembership(
    automationIds: ReadonlySet<string>,
    runIdsByAutomationId: Record<string, string[]>,
    cursorsByAutomationId: Record<string, string | null>,
    traversalsByAutomationId: Record<string, AutomationRunTraversal>,
) {
    return {
        automationRunIdsByAutomationId: Object.fromEntries(
            Object.entries(runIdsByAutomationId).filter(([automationId]) => automationIds.has(automationId)),
        ),
        automationRunNextCursorByAutomationId: Object.fromEntries(
            Object.entries(cursorsByAutomationId).filter(([automationId]) => automationIds.has(automationId)),
        ),
        automationRunTraversalsByAutomationId: Object.fromEntries(
            Object.entries(traversalsByAutomationId).filter(([automationId]) => automationIds.has(automationId)),
        ),
    };
}

function collectReferencedRunIds(
    runIdsByAutomationId: Record<string, string[]>,
    traversalsByAutomationId: Record<string, AutomationRunTraversal>,
): Set<string> {
    const referenced = new Set<string>();
    for (const runIds of Object.values(runIdsByAutomationId)) {
        for (const runId of runIds) referenced.add(runId);
    }
    for (const traversal of Object.values(traversalsByAutomationId)) {
        for (const runId of traversal.runIds) referenced.add(runId);
    }
    return referenced;
}

/** Retain the unchanged records in an Automation-owned membership or definition map. */
function reconcileAutomationRecords<T>(previous: Record<string, T>, incoming: Record<string, T>): Record<string, T> {
    if (previous === incoming) return previous;
    const entries = Object.entries(incoming);
    const changedKeys: string[] = [];
    const reconciled: Record<string, T> = {};
    for (const [id, value] of entries) {
        if (Object.prototype.hasOwnProperty.call(previous, id) && sameStrictJsonValue(previous[id], value)) {
            reconciled[id] = previous[id]!;
        } else {
            reconciled[id] = value;
            changedKeys.push(id);
        }
    }
    for (const id of Object.keys(previous)) {
        if (!Object.prototype.hasOwnProperty.call(incoming, id)) {
            changedKeys.push(id);
        }
    }
    return changedKeys.length > 0 ? markChangedStorageKeys(reconciled, previous, changedKeys) : previous;
}

/**
 * Commit a window change and retire the bodies this domain stopped holding.
 *
 * The release candidates are exactly the ids this domain's windows referenced
 * before the change. A body reached by identity instead — an exact read, a
 * deep link, a Run whose Automation list was never opened — is in neither set
 * and is therefore untouched.
 */
function commitAutomationRunWindows<S extends AutomationsDomain & AutomationRunsSlice>(
    previous: S,
    next: S,
    changedAutomationCandidates?: Iterable<string>,
): S {
    let automations = next.automations;
    let workflowTriggerChanges = previous.workflowTriggerChanges;
    if (automations !== previous.automations) {
        const changed = new Set<string>();
        const candidates = changedAutomationCandidates ?? new Set([...Object.keys(previous.automations), ...Object.keys(automations)]);
        for (const id of candidates) {
            const known = previous.automations[id];
            const incoming = automations[id];
            if (known === incoming) continue;
            if (known && incoming && sameStrictJsonValue(known, incoming)) automations[id] = known;
            else changed.add(id);
        }
        if (changed.size === 0) automations = previous.automations;
        else {
            markChangedStorageKeys(automations, previous.automations, changed);
            workflowTriggerChanges = publishAutomationTriggerChanges(previous, automations, changed);
        }
    }
    const automationRunIdsByAutomationId = reconcileAutomationRecords(previous.automationRunIdsByAutomationId, next.automationRunIdsByAutomationId);
    const automationRunNextCursorByAutomationId = reconcileAutomationRecords(previous.automationRunNextCursorByAutomationId, next.automationRunNextCursorByAutomationId);
    const automationRunTraversalsByAutomationId = reconcileAutomationRecords(previous.automationRunTraversalsByAutomationId, next.automationRunTraversalsByAutomationId);
    const automationDefinitionTraversal = sameStrictJsonValue(previous.automationDefinitionTraversal, next.automationDefinitionTraversal)
        ? previous.automationDefinitionTraversal : next.automationDefinitionTraversal;
    let workflowRunsById = next.workflowRunsById;
    if (automationRunIdsByAutomationId !== previous.automationRunIdsByAutomationId
        || automationRunTraversalsByAutomationId !== previous.automationRunTraversalsByAutomationId) {
        const retainedRunIds = collectReferencedRunIds(automationRunIdsByAutomationId, automationRunTraversalsByAutomationId);
        // History owns its membership, not the lifetime of another visible Run window.
        for (const window of Object.values(next.workflowRunListWindows)) {
            for (const runId of window?.runIds ?? []) retainedRunIds.add(runId);
        }
        workflowRunsById = releaseWorkflowRunBodies({
            runsById: workflowRunsById,
            releasedRunIds: collectReferencedRunIds(
                previous.automationRunIdsByAutomationId,
                previous.automationRunTraversalsByAutomationId,
            ),
            retainedRunIds,
        });
    }
    if (automations === previous.automations && workflowRunsById === previous.workflowRunsById
        && automationRunIdsByAutomationId === previous.automationRunIdsByAutomationId
        && automationRunNextCursorByAutomationId === previous.automationRunNextCursorByAutomationId
        && automationRunTraversalsByAutomationId === previous.automationRunTraversalsByAutomationId
        && automationDefinitionTraversal === previous.automationDefinitionTraversal
        && next.automationDefinitionNextCursor === previous.automationDefinitionNextCursor
        && next.automationDefinitionWindowExtended === previous.automationDefinitionWindowExtended
        && next.workflowTriggerSetsById === previous.workflowTriggerSetsById
        && next.workflowTriggerSetIdsByQuery === previous.workflowTriggerSetIdsByQuery
        && next.focusedAccountDetailCensus === previous.focusedAccountDetailCensus) return previous;
    return { ...next, automations, workflowTriggerChanges, workflowRunsById, automationRunIdsByAutomationId,
        automationRunNextCursorByAutomationId, automationRunTraversalsByAutomationId, automationDefinitionTraversal };
}

/**
 * The passive retention ceiling. It bounds what this store keeps for an
 * Automation nobody asked to page through — a seeded first page, or a run row
 * pushed in by a socket update — so a large Account cannot accumulate run
 * history the reader never requested.
 *
 * It is NOT a traversal ceiling. Rows the reader explicitly paged in through
 * `appendAutomationRuns` stay retained, and an incoming update may never
 * shrink that window below what the reader is already looking at; the next
 * full re-seed collapses it back to this bound.
 */
function retainPassiveRunWindow(
    runIds: readonly string[],
    retainedFloor = 0,
): string[] {
    return runIds.slice(0, Math.max(AUTOMATION_RUNS_MAX_ENTRIES_PER_AUTOMATION, retainedFloor));
}

/**
 * The one writer that replaces an Automation's whole run projection: the
 * bounded newest-first window together with the server continuation that
 * belongs to it. Both facts come from the same response, so nothing here may
 * be updated without the other.
 *
 */
function seedAutomationRunWindow<S extends AutomationsDomain & AutomationRunsSlice>(
    state: S,
    automationId: string,
    runsById: WorkflowRunsById,
    runIds: readonly string[],
    nextCursor: string | null,
    traversals: Record<string, AutomationRunTraversal>,
): S {
    return {
        ...state,
        workflowRunsById: runsById,
        automationRunIdsByAutomationId: {
            ...state.automationRunIdsByAutomationId,
            [automationId]: retainPassiveRunWindow(orderRunIdsNewestFirst(runsById, runIds)),
        },
        automationRunNextCursorByAutomationId: {
            ...state.automationRunNextCursorByAutomationId,
            [automationId]: nextCursor,
        },
        automationRunTraversalsByAutomationId: traversals,
    };
}

export function createAutomationsDomain<S extends AutomationsDomain & AutomationRunsSlice & { profileScope?: ServerAccountScope | null }>({
    set, get,
}: {
    set: StoreSet<S>;
    get: StoreGet<S>;
}): AutomationsDomain {
    let nextTraversalToken = 0;
    let definitionTraversalToken: number | null = null;
    const runTraversalTokensByAutomationId = new Map<string, number>();
    const triggerReceiptOrdering = createRowInventoryReceiptOrdering();
    // Keep the existing summary selector alive for this query even when its surfaces close.
    const selectAccountTriggerChange = createWorkflowTriggerChangeSelector(null, null, 'account_all');
    let triggerRevision: Readonly<{ summary: ReturnType<typeof selectAccountTriggerChange>; wake?: object }> | undefined;
    const selectFocusedAccountTriggerRevision = (state: AutomationsDomain) => {
        const summary = selectAccountTriggerChange(state);
        const wake = state.focusedAccountTriggerCensus?.wake;
        if (!triggerRevision || triggerRevision.summary !== summary || triggerRevision.wake !== wake) {
            triggerRevision = { summary, wake };
        }
        return triggerRevision;
    };

    return {
        automationDefinitionRead: null,
        setAutomationDefinitionRead: automationDefinitionRead => set(state => {
            const previous = state.automationDefinitionRead;
            // A re-read that ends the way the last one did publishes nothing new.
            if (previous && automationDefinitionRead && previous.lifetime === automationDefinitionRead.lifetime
                && retainDeep(previous.result, automationDefinitionRead.result) === previous.result) return state;
            return { ...state, automationDefinitionRead };
        }),
        hasCompleteEmptyAutomationCatalog: lifetime => {
            const state = get();
            const read = state.automationDefinitionRead;
            return read?.lifetime === lifetime && lifetime.isCurrent() && read.result.kind === 'available'
                && !read.result.unavailableAutomations?.length && state.automationDefinitionNextCursor === null
                && Object.keys(state.automations).length === 0;
        },
        workflowTriggerSetsById: {},
        workflowTriggerSetIdsByQuery: {},
        focusedAccountTriggerCensus: null,
        focusedAccountDetailCensus: null,
        selectFocusedAccountTriggerRevision,
        hasSettledFocusedAccountTriggerRead: lifetime => {
            const state = get();
            const settled = state.focusedAccountTriggerCensus?.settled;
            return Boolean(settled && settled.lifetime.isCurrent() && lifetime.isCurrent()
                && (settled.lifetime === lifetime || areServerAccountScopesEqual(settled.lifetime.scope, lifetime.scope))
                && settled.revision === selectFocusedAccountTriggerRevision(state));
        },
        readCompleteFocusedAutomationDetails: lifetime => {
            const state = get();
            const census = state.focusedAccountDetailCensus;
            if (!census || !lifetime.isCurrent() || !state.profileScope
                || state.automationDefinitionNextCursor !== null || state.automationDefinitionTraversal !== null
                || !areServerAccountScopesEqual(state.profileScope, lifetime.scope)
                || !areServerAccountScopesEqual(census.scope, lifetime.scope)
                || census.revision !== selectFocusedAccountTriggerRevision(state)) return null;
            const details: AutomationDefinitionDetail[] = [];
            for (const definition of Object.values(state.automations)) {
                if (definition.detail.kind !== 'available') return null;
                details.push(definition.detail.value);
            }
            return details;
        },
        resetWorkflowTriggerSets: () => {
            triggerReceiptOrdering.reset();
            set((state) => {
                const triggerSetKeys = Object.keys(state.workflowTriggerSetsById);
                const triggerQueryKeys = Object.keys(state.workflowTriggerSetIdsByQuery);
                if (triggerSetKeys.length === 0
                    && state.focusedAccountTriggerCensus === null
                    && state.focusedAccountDetailCensus === null
                    && triggerQueryKeys.length === 0) return state;
                return {
                    ...state,
                    workflowTriggerSetsById: triggerSetKeys.length === 0
                        ? state.workflowTriggerSetsById
                        : markChangedStorageKeys({}, state.workflowTriggerSetsById, triggerSetKeys),
                    workflowTriggerSetIdsByQuery: triggerQueryKeys.length === 0
                        ? state.workflowTriggerSetIdsByQuery
                        : markChangedStorageKeys({}, state.workflowTriggerSetIdsByQuery, triggerQueryKeys),
                    focusedAccountTriggerCensus: null,
                    focusedAccountDetailCensus: null,
                };
            });
        },
        beginFocusedAccountTriggerRead: lifetime => {
            set(state => {
                const census = state.focusedAccountTriggerCensus;
                if (census && !census.settled) return state;
                return { ...state, focusedAccountTriggerCensus: { wake: census?.wake } };
            });
            const current = get();
            return { lifetime, revision: selectFocusedAccountTriggerRevision(current), wake: current.focusedAccountTriggerCensus?.wake };
        },
        invalidateFocusedAccountTriggerRead: () => set(state => state.focusedAccountTriggerCensus === null && state.focusedAccountDetailCensus === null ? state
            : { ...state, focusedAccountTriggerCensus: state.focusedAccountTriggerCensus === null ? null : { wake: {} }, focusedAccountDetailCensus: null }),
        applyWorkflowTriggerSetPage: ({ queryKey, sets, focusedAccountRead }) => {
            set((state) => {
                if (!state.profileScope) return state;
                const facts = mergeTriggerSets(state.workflowTriggerSetsById, sets, state.profileScope, triggerReceiptOrdering);
                const observedIds = sets.map((value) => value.automationId);
                const observedIdSet = new Set(observedIds);
                const ids = observedIds.filter(id => matchesTriggerTargetQuery(queryKey, facts[id]));
                const previous = state.workflowTriggerSetIdsByQuery[queryKey];
                const unchanged = previous !== undefined && ids.length === previous.length && ids.every((id, index) => previous[index] === id);
                const changedWindowKeys = new Set<string>();
                const windowsBase = unchanged
                    ? state.workflowTriggerSetIdsByQuery
                    : (() => {
                        changedWindowKeys.add(queryKey);
                        return { ...state.workflowTriggerSetIdsByQuery, [queryKey]: ids };
                    })();
                const windows = reconcileTriggerTargetMemberships(windowsBase, facts, observedIdSet, changedWindowKeys);
                if (windows !== state.workflowTriggerSetIdsByQuery) {
                    markChangedStorageKeys(windows, state.workflowTriggerSetIdsByQuery, changedWindowKeys);
                }
                const projectionChanged = facts !== state.workflowTriggerSetsById || windows !== state.workflowTriggerSetIdsByQuery;
                const census = state.focusedAccountTriggerCensus;
                const currentRevision = selectFocusedAccountTriggerRevision(state);
                const focusedReadMatchesCurrent = Boolean(focusedAccountRead && (
                    focusedAccountRead.revision === currentRevision
                    || (focusedAccountRead.wake === census?.wake
                        && state.focusedAccountDetailCensus !== null
                        && state.focusedAccountDetailCensus.revision === currentRevision
                        && Object.values(state.automations).every(row => {
                            const opened = facts[row.id];
                            return observedIdSet.has(row.id) && opened !== undefined
                                && opened.revision === row.templateVersion
                                && opened.enabled === row.enabled
                                && (opened.scopeSessionId ?? null) === (row.scopeSessionId ?? null);
                        }))
                ));
                const settled = queryKey !== 'account_all' ? census?.settled
                    : focusedReadMatchesCurrent
                        ? { lifetime: focusedAccountRead!.lifetime, revision: currentRevision, wake: census?.wake }
                    : projectionChanged ? undefined : census?.settled;
                if (!projectionChanged && settled === census?.settled) return state;
                return {
                    ...state,
                    workflowTriggerSetsById: facts,
                    workflowTriggerSetIdsByQuery: windows,
                    focusedAccountTriggerCensus: census && settled !== census.settled ? { ...census, settled } : census,
                };
            });
        },
        upsertWorkflowTriggerSet: ({ queryKey, set: written, schedulePolicyTriggerId }) => {
            set((state) => {
                if (!state.profileScope) return state;
                const known = state.workflowTriggerSetsById[written.automationId];
                // A policy write advances the schedule observation while keeping its signed revision.
                if (schedulePolicyTriggerId !== undefined && known?.revision === written.revision) {
                    const previous = known.triggers.find(trigger => trigger.id === schedulePolicyTriggerId);
                    const schedule = written.triggers.find(trigger => trigger.id === schedulePolicyTriggerId);
                    if (previous?.kind !== 'schedule' || schedule?.kind !== 'schedule'
                        || previous.revision !== schedule.revision || schedule.updatedAt <= previous.updatedAt) return state;
                    const next = { ...known, triggers: known.triggers.map(trigger => trigger === previous ? schedule : trigger) };
                    const facts = mergeTriggerSets(state.workflowTriggerSetsById, [next], state.profileScope, triggerReceiptOrdering);
                    return { ...state, workflowTriggerSetsById: facts, focusedAccountDetailCensus: null };
                }
                if (!isNewerTriggerReceipt(known, written)
                    || !triggerReceiptOrdering.admit(state.profileScope, written.automationId, written.revision)) return state;
                const facts = mergeTriggerSets(state.workflowTriggerSetsById, [written], state.profileScope, triggerReceiptOrdering);
                let windows = state.workflowTriggerSetIdsByQuery;
                const changedWindowKeys = new Set<string>();
                if (queryKey && matchesTriggerTargetQuery(queryKey, written) && !(windows[queryKey] ?? []).includes(written.automationId)) {
                    windows = { ...windows, [queryKey]: [...(windows[queryKey] ?? []), written.automationId] };
                    changedWindowKeys.add(queryKey);
                }
                // A committed new set is also part of an already-open Account census. Its body
                // remains shared, so Session Automations and Scheduled work see the same ACK.
                if (windows.account_all && !windows.account_all.includes(written.automationId)) {
                    windows = { ...windows, account_all: [...windows.account_all, written.automationId] };
                    changedWindowKeys.add('account_all');
                }
                for (const [managedQuery, ids] of Object.entries(windows)) {
                    if (managedQuery.startsWith('managed:') && !ids.includes(written.automationId)
                        && matchesWorkflowTriggerQuery(managedQuery, written) === true) {
                        windows = { ...windows, [managedQuery]: [...ids, written.automationId] };
                        changedWindowKeys.add(managedQuery);
                    }
                }
                windows = reconcileTriggerTargetMemberships(windows, facts, new Set([written.automationId]), changedWindowKeys);
                if (windows !== state.workflowTriggerSetIdsByQuery) {
                    markChangedStorageKeys(windows, state.workflowTriggerSetIdsByQuery, changedWindowKeys);
                }
                if (facts === state.workflowTriggerSetsById && windows === state.workflowTriggerSetIdsByQuery && state.focusedAccountDetailCensus === null) return state;
                return { ...state, workflowTriggerSetsById: facts, workflowTriggerSetIdsByQuery: windows, focusedAccountDetailCensus: null };
            });
        },
        automations: {},
        workflowTriggerChanges: EMPTY_WORKFLOW_TRIGGER_CHANGES,
        automationDefinitionNextCursor: null,
        automationDefinitionWindowExtended: false,
        automationDefinitionTraversal: null,
        automationRunIdsByAutomationId: {},
        automationRunNextCursorByAutomationId: {},
        automationRunTraversalsByAutomationId: {},
        applyAutomations: (automations, nextCursor, options) => {
            const traversalToken = nextCursor === null || nextCursor === undefined
                ? null
                : ++nextTraversalToken;
            definitionTraversalToken = traversalToken;
            set((state) => {
                const freshPage = indexAutomations(automations);
                if (nextCursor !== null && nextCursor !== undefined) {
                    // Keep the last-known-good window while a fresh traversal
                    // is incomplete. Only the full terminal traversal can
                    // authoritatively retire a remotely deleted definition.
                    // Complete-walk callers explicitly opt into `deferIntermediatePublish` so
                    // intermediate pages stay quiet until the terminal page commits, while
                    // single-page private-detail callers still publish page 1 immediately.
                    return commitAutomationRunWindows(state, {
                        ...state,
                        automations: options?.deferIntermediatePublish === true
                            ? state.automations
                            : mergeAutomationDefinitions(state.automations, automations),
                        automationDefinitionNextCursor: nextCursor,
                        automationDefinitionWindowExtended: true,
                        automationDefinitionTraversal: { nextCursor, automations: freshPage },
                        focusedAccountDetailCensus: null,
                    });
                }
                const replacement = replaceAutomationDefinitions(state.automations, automations);
                const committed = commitAutomationRunWindows(state, {
                    ...state,
                    automations: replacement,
                    automationDefinitionNextCursor: null,
                    automationDefinitionWindowExtended: false,
                    automationDefinitionTraversal: null,
                    ...retainAutomationRunMembership(
                        new Set(Object.keys(replacement)),
                        state.automationRunIdsByAutomationId,
                        state.automationRunNextCursorByAutomationId,
                        state.automationRunTraversalsByAutomationId,
                    ),
                });
                const completePrivateDetails = options?.includePrivateDefinitions === true
                    && committed.profileScope != null
                    && Object.values(committed.automations).every(row => row.detail.kind === 'available');
                if (!completePrivateDetails) {
                    return committed.focusedAccountDetailCensus === null ? committed : { ...committed, focusedAccountDetailCensus: null };
                }
                const revision = selectFocusedAccountTriggerRevision(committed);
                const previousCensus = committed.focusedAccountDetailCensus;
                if (previousCensus && previousCensus.revision === revision
                    && areServerAccountScopesEqual(previousCensus.scope, committed.profileScope!)) {
                    return committed;
                }
                return { ...committed, focusedAccountDetailCensus: { scope: committed.profileScope!, revision } };
            });
            return traversalToken;
        },
        appendAutomations: (expectedCursor, expectedTraversalToken, automations, nextCursor, options) => {
            let accepted = false;
            set((state) => {
                if (
                    state.automationDefinitionNextCursor !== expectedCursor
                    || definitionTraversalToken !== expectedTraversalToken
                ) return state;
                const traversal = state.automationDefinitionTraversal;
                if (!traversal || traversal.nextCursor !== expectedCursor) return state;
                const freshPage = indexAutomations(automations);
                const traversedAutomations = { ...traversal.automations, ...freshPage };
                accepted = true;
                if (nextCursor === null) {
                    definitionTraversalToken = null;
                    const replacement = replaceAutomationDefinitions(
                        state.automations,
                        Object.values(traversedAutomations),
                    );
                    const committed = commitAutomationRunWindows(state, {
                        ...state,
                        automations: replacement,
                        automationDefinitionNextCursor: null,
                        automationDefinitionWindowExtended: false,
                        automationDefinitionTraversal: null,
                        ...retainAutomationRunMembership(
                            new Set(Object.keys(replacement)),
                            state.automationRunIdsByAutomationId,
                            state.automationRunNextCursorByAutomationId,
                            state.automationRunTraversalsByAutomationId,
                        ),
                    });
                    const completePrivateDetails = options?.includePrivateDefinitions === true
                        && committed.profileScope != null
                        && Object.values(committed.automations).every(row => row.detail.kind === 'available');
                    if (!completePrivateDetails) {
                        return committed.focusedAccountDetailCensus === null ? committed : { ...committed, focusedAccountDetailCensus: null };
                    }
                    const revision = selectFocusedAccountTriggerRevision(committed);
                    const previousCensus = committed.focusedAccountDetailCensus;
                    if (previousCensus && previousCensus.revision === revision
                        && areServerAccountScopesEqual(previousCensus.scope, committed.profileScope!)) {
                        return committed;
                    }
                    return { ...committed, focusedAccountDetailCensus: { scope: committed.profileScope!, revision } };
                }
                return commitAutomationRunWindows(state, {
                    ...state,
                    automations: options?.deferIntermediatePublish === true
                        ? state.automations
                        : mergeAutomationDefinitions(state.automations, automations),
                    automationDefinitionNextCursor: nextCursor,
                    automationDefinitionWindowExtended: true,
                    automationDefinitionTraversal: {
                        nextCursor,
                        automations: traversedAutomations,
                    },
                    focusedAccountDetailCensus: null,
                }, Object.keys(freshPage));
            });
            return accepted;
        },
        upsertAutomation: (automation) =>
            set((state) => commitAutomationRunWindows(state, {
                ...state,
                automations: {
                    ...state.automations,
                    [automation.id]: automation,
                },
                focusedAccountDetailCensus: null,
                automationDefinitionTraversal: state.automationDefinitionTraversal
                    ? {
                        ...state.automationDefinitionTraversal,
                        automations: {
                            ...state.automationDefinitionTraversal.automations,
                            [automation.id]: automation,
                        },
                    }
                    : null,
            }, [automation.id])),
        applyAutomationDefinitionDetail: (detail, options) => {
            const state = get();
            const current = state.automations[detail.id];
            const projected = applyAutomationDefinitionDetail(current, detail, options);
            if (projected === current) return current;
            const linked = projectAutomationDefinitionSessionLink({ automation: projected });
            state.upsertAutomation(linked);
            return linked;
        },
        removeAutomation: (automationId, removedRevision) => {
            set((state) => {
                if (state.profileScope && !triggerReceiptOrdering.admitRemoval(state.profileScope, automationId, removedRevision)) return state;
                runTraversalTokensByAutomationId.delete(automationId);
                let nextTriggerSets = state.workflowTriggerSetsById;
                if (nextTriggerSets[automationId] !== undefined) {
                    const remaining = { ...nextTriggerSets };
                    delete remaining[automationId];
                    nextTriggerSets = markChangedStorageKeys(remaining, state.workflowTriggerSetsById, [automationId]);
                }
                let nextTriggerQueries = state.workflowTriggerSetIdsByQuery;
                const changedTriggerQueryKeys: string[] = [];
                for (const [key, ids] of Object.entries(state.workflowTriggerSetIdsByQuery)) {
                    if (!ids.includes(automationId)) continue;
                    nextTriggerQueries = { ...nextTriggerQueries, [key]: ids.filter(id => id !== automationId) };
                    changedTriggerQueryKeys.push(key);
                }
                if (nextTriggerQueries !== state.workflowTriggerSetIdsByQuery) {
                    markChangedStorageKeys(nextTriggerQueries, state.workflowTriggerSetIdsByQuery, changedTriggerQueryKeys);
                }
                const nextAutomations = { ...state.automations };
                const nextRunIdsByAutomationId = { ...state.automationRunIdsByAutomationId };
                const nextRunCursorsByAutomationId = { ...state.automationRunNextCursorByAutomationId };
                const nextRunTraversalsByAutomationId = { ...state.automationRunTraversalsByAutomationId };
                delete nextAutomations[automationId];
                delete nextRunIdsByAutomationId[automationId];
                delete nextRunCursorsByAutomationId[automationId];
                delete nextRunTraversalsByAutomationId[automationId];
                const nextDefinitionTraversal = state.automationDefinitionTraversal
                    ? {
                        ...state.automationDefinitionTraversal,
                        automations: { ...state.automationDefinitionTraversal.automations },
                    }
                    : null;
                if (nextDefinitionTraversal) delete nextDefinitionTraversal.automations[automationId];
                return commitAutomationRunWindows(state, {
                    ...state,
                    workflowTriggerSetsById: nextTriggerSets,
                    workflowTriggerSetIdsByQuery: nextTriggerQueries,
                    focusedAccountDetailCensus: null,
                    automations: nextAutomations,
                    automationRunIdsByAutomationId: nextRunIdsByAutomationId,
                    automationRunNextCursorByAutomationId: nextRunCursorsByAutomationId,
                    automationRunTraversalsByAutomationId: nextRunTraversalsByAutomationId,
                    automationDefinitionTraversal: nextDefinitionTraversal,
                }, [automationId]);
            });
        },
        setAutomationRuns: (automationId, runs, nextCursor) => {
            const traversalToken = nextCursor === null ? null : ++nextTraversalToken;
            if (traversalToken === null) runTraversalTokensByAutomationId.delete(automationId);
            else runTraversalTokensByAutomationId.set(automationId, traversalToken);
            set((state) => {
                const workflowRunsById = mergeWorkflowRunBodies(state.workflowRunsById, runs.map(workflowRunRowFromAutomationRun));
                const nextTraversals = { ...state.automationRunTraversalsByAutomationId };
                if (nextCursor === null) {
                    delete nextTraversals[automationId];
                    return commitAutomationRunWindows(state, seedAutomationRunWindow(
                        state,
                        automationId,
                        workflowRunsById,
                        toRunIds(runs),
                        nextCursor,
                        nextTraversals,
                    ));
                }
                const existing = state.automationRunIdsByAutomationId[automationId] ?? [];
                const runIds = toRunIds(runs);
                return commitAutomationRunWindows(state, {
                    ...state,
                    workflowRunsById,
                    automationRunIdsByAutomationId: {
                        ...state.automationRunIdsByAutomationId,
                        [automationId]: existing.length === 0
                            ? retainPassiveRunWindow(orderRunIdsNewestFirst(workflowRunsById, runIds))
                            : orderRunIdsNewestFirst(workflowRunsById, [...existing, ...runIds]),
                    },
                    automationRunNextCursorByAutomationId: {
                        ...state.automationRunNextCursorByAutomationId,
                        [automationId]: nextCursor,
                    },
                    automationRunTraversalsByAutomationId: {
                        ...nextTraversals,
                        [automationId]: { nextCursor, runIds },
                    },
                });
            });
            return traversalToken;
        },
        refreshAutomationRunsWindow: (automationId, runs, nextCursor) =>
            set((state) => {
                const workflowRunsById = mergeWorkflowRunBodies(state.workflowRunsById, runs.map(workflowRunRowFromAutomationRun));
                const runIds = toRunIds(runs);
                const existing = state.automationRunIdsByAutomationId[automationId] ?? [];
                const traversal = state.automationRunTraversalsByAutomationId[automationId];
                const nextTraversals = traversal
                    ? {
                        ...state.automationRunTraversalsByAutomationId,
                        [automationId]: {
                            ...traversal,
                            runIds: orderRunIdsNewestFirst(
                                workflowRunsById,
                                [...traversal.runIds, ...runIds],
                            ),
                        },
                    }
                    : state.automationRunTraversalsByAutomationId;
                // A window no larger than the page the server just returned is
                // the passive projection: re-seeding it is exactly what the
                // reader would see by reopening the Automation, and everything
                // it drops is still reachable through the fresh continuation.
                if (existing.length <= runIds.length) {
                    return commitAutomationRunWindows(state, seedAutomationRunWindow(
                        state,
                        automationId,
                        workflowRunsById,
                        runIds,
                        nextCursor,
                        nextTraversals,
                    ));
                }
                // A larger window is a traversal the reader paid for page by
                // page, and the cursor it holds is the authoritative server
                // continuation for the END of that traversal. A refresh only
                // restates the newest page into it: replacing the window would
                // discard Runs the reader is looking at, and replacing the
                // continuation would rewind the traversal to the first page.
                return commitAutomationRunWindows(state, {
                    ...state,
                    workflowRunsById,
                    automationRunIdsByAutomationId: {
                        ...state.automationRunIdsByAutomationId,
                        [automationId]: orderRunIdsNewestFirst(
                            workflowRunsById,
                            [...existing, ...runIds],
                        ),
                    },
                    automationRunTraversalsByAutomationId: nextTraversals,
                });
            }),
        appendAutomationRuns: (automationId, expectedCursor, expectedTraversalToken, runs, nextCursor) => {
            let accepted = false;
            set((state) => {
                if (
                    state.automationRunNextCursorByAutomationId[automationId] !== expectedCursor
                    || runTraversalTokensByAutomationId.get(automationId) !== expectedTraversalToken
                ) {
                    return state;
                }
                const traversal = state.automationRunTraversalsByAutomationId[automationId];
                if (!traversal || traversal.nextCursor !== expectedCursor) return state;
                const workflowRunsById = mergeWorkflowRunBodies(state.workflowRunsById, runs.map(workflowRunRowFromAutomationRun));
                const runIds = toRunIds(runs);
                const existing = state.automationRunIdsByAutomationId[automationId] ?? [];
                const traversedRunIds = orderRunIdsNewestFirst(
                    workflowRunsById,
                    [...traversal.runIds, ...runIds],
                );
                const nextTraversals = { ...state.automationRunTraversalsByAutomationId };
                accepted = true;
                if (nextCursor === null) {
                    runTraversalTokensByAutomationId.delete(automationId);
                    delete nextTraversals[automationId];
                    return commitAutomationRunWindows(state, {
                        ...state,
                        workflowRunsById,
                        automationRunIdsByAutomationId: {
                            ...state.automationRunIdsByAutomationId,
                            [automationId]: traversedRunIds,
                        },
                        automationRunNextCursorByAutomationId: {
                            ...state.automationRunNextCursorByAutomationId,
                            [automationId]: null,
                        },
                        automationRunTraversalsByAutomationId: nextTraversals,
                    });
                }
                // An explicit page is what the reader asked to see, so it is
                // retained in full and the server's continuation is recorded
                // verbatim. Deriving the continuation from the passive window
                // instead made the newest-first ceiling look like the end of
                // the Automation's history, with no way back to older Runs and
                // nothing said about it. The window this grows is bounded by
                // the pages the reader actually requested and collapses back
                // to the passive ceiling on the next full re-seed.
                return commitAutomationRunWindows(state, {
                    ...state,
                    workflowRunsById,
                    automationRunIdsByAutomationId: {
                        ...state.automationRunIdsByAutomationId,
                        [automationId]: orderRunIdsNewestFirst(
                            workflowRunsById,
                            [...existing, ...runIds],
                        ),
                    },
                    automationRunNextCursorByAutomationId: {
                        ...state.automationRunNextCursorByAutomationId,
                        [automationId]: nextCursor,
                    },
                    automationRunTraversalsByAutomationId: {
                        ...nextTraversals,
                        [automationId]: { nextCursor, runIds: traversedRunIds },
                    },
                });
            });
            return accepted;
        },
        upsertAutomationRun: (run) =>
            set((state) => {
                const workflowRunsById = mergeWorkflowRunBodies(state.workflowRunsById, [workflowRunRowFromAutomationRun(run)]);
                const existing = state.automationRunIdsByAutomationId[run.automationId] ?? [];
                const filtered = existing.filter((runId) => runId !== run.id);
                const next = retainPassiveRunWindow(
                    orderRunIdsNewestFirst(workflowRunsById, [run.id, ...filtered]),
                    existing.length,
                );
                const traversal = state.automationRunTraversalsByAutomationId[run.automationId];
                return commitAutomationRunWindows(state, {
                    ...state,
                    workflowRunsById,
                    automationRunIdsByAutomationId: {
                        ...state.automationRunIdsByAutomationId,
                        [run.automationId]: next,
                    },
                    automationRunTraversalsByAutomationId: traversal
                        ? {
                            ...state.automationRunTraversalsByAutomationId,
                            [run.automationId]: {
                                ...traversal,
                                runIds: orderRunIdsNewestFirst(
                                    workflowRunsById,
                                    [...traversal.runIds, run.id],
                                ),
                            },
                        }
                        : state.automationRunTraversalsByAutomationId,
                });
            }),
    };
}
