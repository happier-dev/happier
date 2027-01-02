import {
    getMachineContributionRegistryProjectionAuthorityRevision,
    getMachineContributionRegistryProjectionRevision,
    publishMachineContributionRegistryProjectionInvalidation,
    machineContributionRegistryProjectionDescribe,
    type MachineContributionRegistryProjectionFailureReason,
    type DeferredDaemonProjection,
    type DaemonProjectionHydrationDiagnostic,
} from '@/sync/ops/machineContributionRegistryProjection';
import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { readHomeAccountDepartures } from '@/sync/runtime/orchestration/homeAccountChange';
import { subscribeMachineRequestRecovery } from '@/sync/domains/machines/reachability/machineReachability';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import {
    forgetPluginUiProjectionAdmissionSnapshot,
    pluginUiProjectionAdmissionTargetKey,
    savePluginUiProjectionAdmissionSnapshot,
} from '@/sync/domains/plugins/ui/projectionWarmCache';
import { openDaemonProjectionSectionStore } from '@/sync/ops/machineProjectionSectionStore';
import { yieldBetweenDaemonProjectionWork } from '@/sync/ops/machineProjectionSections';

import {
    publishDaemonMergedProjectionInputs,
    readProjectedAgentUiBehaviorDescriptors,
    type DaemonMergedProjectionInputs,
} from './daemonContributionRegistryProjectionAdapters';
import {
    clearProjectedAgentUiBehaviorDescriptors,
    publishProjectedAgentUiBehaviorDescriptors,
} from '@/agents/registry/agentUiBehaviorProjection';
import { daemonProjectionSectionsCover, demandedDaemonProjectionSections, readDaemonProjectionSectionPlugins,
    type DaemonProjectionDeferredSectionsResponse } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { getPreferredLanguage } from '@/text';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { isPluginProjectedActionExecutable } from '@/sync/domains/plugins/ui/projection';
import { mergeProjectionSections } from './mergeProjectionSections';
import { areProjectionAccountScopesEquivalent, entryIsFresh, matchesProjectionCurrentness } from './projectionCurrentness';
import {
    PROJECTION_CACHE,
    PROJECTION_SECTION_POOLS,
    PROJECTION_SUMMARY_SUBSCRIPTIONS,
    EMPTY_PROJECTION_SUMMARIES,
    buildCacheKey,
    currentProjectionCacheEntry,
    daemonProjectionHasSections,
    daemonProjectionSectionList,
    discardEmptySectionPool,
    evictAnswersOnHomeAccountRetirement,
    notifyDaemonMergedProjectionPublication,
    normalizeKeyPart,
    publishProjectionSummaries,
    releaseProjectionSections,
    type DaemonProjectionSectionDemand,
    type ProjectionCacheEntry,
    type ProjectionCacheResult,
    type ProjectionSectionHolding,
    type ReusableProjectionCacheEntry,
    type ProjectionCatalogRead,
    type AccountActionCatalogEntry,
} from './daemonMergedProjectionCache';
export { entryIsFresh } from './projectionCurrentness';
export type { DaemonMergedProjectionInputs } from './daemonContributionRegistryProjectionAdapters';
export {
    captureDaemonMergedProjectionReader,
    daemonProjectionHasSections,
    daemonProjectionSectionList,
    readCachedDaemonMergedProjectionCacheEntry,
    readDaemonMergedProjectionSummary,
    readDaemonProjectionCoveredPlugins,
    subscribeDaemonMergedProjectionSummary,
    type DaemonMergedProjectionSummary,
    type DaemonProjectionSectionDemand,
} from './daemonMergedProjectionCache';

type MountedActionsSelection = Pick<Extract<NonNullable<Parameters<typeof machineContributionRegistryProjectionDescribe>[1]>,
    { selection: 'mountedActions' }>, 'callers' | 'actions'>;
// Preserve the incumbent transient burst and 30 s recovery cadence. Attempts
// belong to the shared Machine question, not each mounted reader's timer.
const PROJECTION_RETRY_BACKOFF_MS = [250, 1_000, 2_500, 5_000, 30_000] as const;

export function readDaemonMergedProjectionRetryDelayMs(entry?: ProjectionCacheEntry | null): number | null {
    return entry?.kind === 'error'
        ? entry.retryAtMs === null ? null : Math.max(0, entry.retryAtMs - Date.now())
        : PROJECTION_RETRY_BACKOFF_MS[0];
}
type ProjectionRequest = Readonly<{
    revision: number;
    locale: string;
    questionKey?: string;
    /** The Account it reads for; a successor Account never joins it. */
    accountScope: ServerAccountScope | null;
    /**
     * Every lifetime handle waiting on it. Readers of one Account hold separate
     * handles (one per credential-scope hook), so the answer is published while
     * any of them is still current, not only while the issuer is.
     */
    wait(reader: ActiveServerAccountScopeLifetime | null, signal?: AbortSignal): Promise<ProjectionCacheEntry | null>;
    /** The sections this request hydrates; undefined is the complete set. */
    sections: readonly string[] | undefined;
    /** The requests hydrating from this same manifest, by section demand. */
    beside: Map<string, ProjectionRequest>;
    /**
     * Its admitted deferred manifest, as soon as the describe answers and
     * before its sections hydrate; null when it settles without one. A reader
     * holds the request like a waiter while it asks.
     */
    manifest(reader: ActiveServerAccountScopeLifetime | null, signal?: AbortSignal): Promise<DaemonProjectionDeferredSectionsResponse | null>;
}>;
const LATEST_PROJECTION_REQUEST = new Map<string, ProjectionRequest>();
type PendingProjectionBatchWaiter = {
    params: LoadDaemonMergedProjectionCacheEntryBaseParams;
    sections: readonly string[] | undefined;
    reuseFreshReady: boolean;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    signal?: AbortSignal;
    resolve: (entry: ProjectionCacheEntry | null) => void;
    reject: (error: unknown) => void;
    cleanup: () => void;
    settled: boolean;
};
type PendingProjectionBatch = {
    waiters: PendingProjectionBatchWaiter[];
};
const PENDING_PROJECTION_BATCHES = new Map<string, PendingProjectionBatch>();

export function clearDaemonMergedProjectionCacheForTests(): void {
    for (const entry of PROJECTION_CACHE.values()) {
        entry.workflowActionCatalog.current?.dispose();
        if (entry.kind !== 'accountActionCatalog') entry.workflowEventCatalog.current?.dispose();
        entry.retirement?.dispose();
        releaseProjectionSections(entry.sectionHolding);
    }
    PROJECTION_CACHE.clear();
    PROJECTION_SECTION_POOLS.clear();
    for (const subscription of PROJECTION_SUMMARY_SUBSCRIPTIONS.values()) subscription.notify();
    clearProjectedAgentUiBehaviorDescriptors();
    LATEST_PROJECTION_REQUEST.clear();
    for (const batch of PENDING_PROJECTION_BATCHES.values()) {
        for (const waiter of batch.waiters) {
            if (waiter.settled) continue;
            waiter.settled = true;
            waiter.cleanup();
            waiter.resolve(null);
        }
    }
    PENDING_PROJECTION_BATCHES.clear();
}

/** The admitted catalog read belongs to this projection's existing Account lifetime. */
function acquireProjectionCatalogRead<T>(
    entry: Pick<ProjectionCacheEntry, 'accountScope'> & {
        accountCurrentness?: Pick<ActiveServerAccountScopeLifetime, 'isCurrent' | 'onRetire'>;
    },
    holding: { current: ProjectionCatalogRead<T> | null },
    load: (signal: AbortSignal, accountScope: ServerAccountScope) => Promise<T>,
    onDispose?: () => void,
) {
    let read = holding.current;
    if (!read) {
        const abort = new AbortController();
        let retirement: Readonly<{ dispose(): void }> | undefined;
        const promise = (async () => {
            const accountScope = entry.accountScope;
            if (!accountScope || entry.accountCurrentness?.isCurrent() !== true) {
                throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
            }
            const result = await load(abort.signal, accountScope);
            abort.signal.throwIfAborted();
            return result;
        })();
        const created: ProjectionCatalogRead<T> = {
            promise, readers: 0,
            dispose() {
                abort.abort();
                retirement?.dispose();
                if (holding.current === created) holding.current = null;
                onDispose?.();
            },
        };
        holding.current = created;
        retirement = entry.accountCurrentness?.onRetire(created.dispose);
        // A retained failed reader must not pin the refusal for fresh demand.
        void promise.catch(() => created.dispose());
        read = created;
    }
    read.readers++;
    const acquired = read;
    return {
        promise: acquired.promise,
        release() { if (--acquired.readers === 0) acquired.dispose(); },
    };
}

/** One discovery admission while any picker demands this admitted Machine answer. */
export function acquireDaemonMergedWorkflowActionCatalog(
    entry: Extract<ProjectionCacheEntry, { kind: 'ready' }> | AccountActionCatalogEntry,
    onDispose?: () => void,
) {
    return acquireProjectionCatalogRead(entry, entry.workflowActionCatalog, async (signal, accountScope) => {
        const [{ createFrontDoorActionExecute, requireActionSuccess: assertActionSucceeded }, { projectedActionToDefinition }, { ActionSpecSearchResultSchema }] = await Promise.all([
            import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
            import('@/components/appShell/currentUiContext/contributedActionDefinition'),
            import('@happier-dev/protocol/actions/specs/catalog'),
        ]);
        const projection = entry.kind === 'ready' ? entry.inputs.pluginUiProjection : null;
        const execute = createFrontDoorActionExecute(undefined, {
            listContributedActionDefinitions: () => projection ? Object.values(projection.actionsById)
                .filter(isPluginProjectedActionExecutable)
                .map(action => projectedActionToDefinition(action, projection)) : [],
        });
        const result = await execute('action.spec.search', { purpose: 'automation', limit: null }, {
            surface: 'ui', signal, serverId: accountScope.serverId, expectedAccountId: accountScope.accountId,
        });
        const requireActionSuccess: typeof assertActionSucceeded = assertActionSucceeded;
        requireActionSuccess(result, 'action.spec.search');
        return ActionSpecSearchResultSchema.parse(result.result).actionSpecs;
    }, onDispose);
}

/** Event choices consume the same public read as headless Workflow authoring. */
export function acquireDaemonMergedWorkflowEventCatalog(
    entry: Extract<ProjectionCacheEntry, { kind: 'ready' }>,
    machineId: string,
) {
    return acquireProjectionCatalogRead(entry, entry.workflowEventCatalog, async (signal, accountScope) => {
        const [{ createFrontDoorActionExecute, requireActionSuccess: assertActionSucceeded }, { WorkflowEventsListOutputV1Schema }] = await Promise.all([
            import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
            import('@happier-dev/protocol/actions/specs/workflowEvents'),
        ]);
        const result = await createFrontDoorActionExecute()('workflow.events.list', { machineId, serverId: accountScope.serverId }, {
            surface: 'ui', signal, serverId: accountScope.serverId, expectedAccountId: accountScope.accountId,
        });
        const requireActionSuccess: typeof assertActionSucceeded = assertActionSucceeded;
        requireActionSuccess(result, 'workflow.events.list');
        return WorkflowEventsListOutputV1Schema.parse(result.result).events;
    });
}

/** Account-only and addressed Machine discovery share this owner's holding and lifetime. */
export function acquireWorkflowAccountActionCatalog(lifetime: ActiveServerAccountScopeLifetime) {
    const owner = readServerAccountScopeOwnerLifetime(lifetime);
    const key = JSON.stringify(['workflowActionCatalog', serverAccountScopeKeySuffix(owner.scope)]);
    const current = PROJECTION_CACHE.get(key);
    let entry = current?.kind === 'accountActionCatalog'
        && current.accountCurrentness.isCurrent() ? current : null;
    if (!entry) {
        current?.workflowActionCatalog.current?.dispose();
        entry = { kind: 'accountActionCatalog', accountScope: owner.scope, accountCurrentness: owner,
            targetServerId: owner.scope.serverId, workflowActionCatalog: { current: null } };
        PROJECTION_CACHE.set(key, entry);
    }
    const acquired = entry;
    return acquireDaemonMergedWorkflowActionCatalog(acquired, () => {
        if (PROJECTION_CACHE.get(key) === acquired) PROJECTION_CACHE.delete(key);
    });
}


/**
 * Which plugins' Actions this Machine's held answer read: `'all'`, the loaded
 * plugin slices, or null when no Action was read. A plugin outside the slices
 * is not loaded; its absence is never a retirement.
 */
export function readDaemonProjectionActionPlugins(params: Readonly<{
    machineId: string | null | undefined;
    serverId?: string | null;
}>): 'all' | ReadonlySet<string> | null {
    const machineId = normalizeKeyPart(params.machineId);
    if (!machineId) return null;
    const entry = currentProjectionCacheEntry(buildCacheKey(machineId, normalizeKeyPart(params.serverId) || null));
    if (!entry || (entry.kind !== 'ready' && entry.kind !== 'error') || !entry.inputs) return null;
    return entry.deferredProjection ? readDaemonProjectionSectionPlugins(entry.deferredProjection.loadedSections, 'actionsById') : 'all';
}

/** Current Account/locale/revision facts, including failures, for passive observers. */
export function readObservedDaemonMergedProjectionCacheEntry(params: Readonly<{
    machineId: string | null | undefined;
    serverId?: string | null;
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
    sections?: readonly string[];
    selection?: 'connectedAccountAdmission';
    /** A same-authority refresh keeps the last good answer readable while it re-reads, also for a reader that mounts meanwhile. */
    lastGood?: boolean;
}>): ProjectionCacheEntry | null {
    const machineId = normalizeKeyPart(params.machineId);
    if (!machineId) return null;
    const accountLifetime = params.accountLifetime ?? captureActiveServerAccountScopeLifetime();
    if (!accountLifetime?.isCurrent()) return null;
    const serverId = normalizeKeyPart(params.serverId) || null;
    const cached = currentProjectionCacheEntry(buildCacheKey(machineId, serverId, params.selection));
    const keepsLastGood = params.lastGood === true && cached?.kind === 'ready'
        && (cached.authorityRevision ?? 0) === getMachineContributionRegistryProjectionAuthorityRevision({ machineId, serverId });
    if (
        !cached
        // Missing bodies make a successful answer incomplete, not a settled
        // failure pending. Passive readers must see the source's typed refusal.
        || (cached.kind === 'ready' && !daemonProjectionHasSections(cached, params.sections))
        || !matchesProjectionCurrentness(cached, {
            projectionRevision: keepsLastGood ? cached.projectionRevision
                : getMachineContributionRegistryProjectionRevision({ machineId, serverId }),
            locale: getPreferredLanguage(), accountScope: accountLifetime.scope,
        })
    ) return null;
    // A settled answer belongs to every current reader that reuses it, just
    // as an in-flight answer does. Retiring its issuer cannot evict a sibling's
    // projection or make that sibling describe the same question again.
    cached.accountCurrentness?.retainReader(accountLifetime);
    return cached;
}

/** The single authoritative reuse decision for every projection reader. */
export function readReusableDaemonMergedProjectionCacheEntry(params: Readonly<{
    machineId: string | null | undefined;
    serverId?: string | null;
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
    staleMs?: number;
    sections?: readonly string[];
    selection?: 'connectedAccountAdmission';
}>): ReusableProjectionCacheEntry | null {
    const cached = readObservedDaemonMergedProjectionCacheEntry(params);
    return cached && cached.kind !== 'error' && entryIsFresh(cached, params.staleMs)
        ? cached : null;
}

/** A reader demands presentation sections or the daemon's dedicated admission answer. */
type DaemonMergedProjectionDemand = Readonly<
    | { sections: DaemonProjectionSectionDemand; selection?: undefined }
    | { selection: 'connectedAccountAdmission'; sections?: never }
>;

type LoadDaemonMergedProjectionCacheEntryBaseParams = Readonly<{
    machineId: string;
    serverId?: string | null;
    /** Exact routed Account lifetime; required for background descriptor publication. */
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
    /** Set false to explicitly revalidate an Account-qualified answer. */
    reuseFreshReady?: boolean;
    /** Automatic recovery: share its cadence, or false to refresh its authority.
     * Omit for an explicit one-shot read with ordinary fresh/rejection semantics. */
    shareRetryCadence?: boolean;
    signal?: AbortSignal;
    /** Coalesce same-tick cold full demands from sibling React mount effects into one union describe.
     * Imperative callers omit this so single-shot action acquisition settles without microtask deferral. */
    coalesceSameTick?: boolean;
    /** Mounted surfaces share this exact question, never the full-catalogue answer. */
    mountedActions?: MountedActionsSelection;
}>;

type LoadDaemonMergedProjectionCacheEntryParams =
    LoadDaemonMergedProjectionCacheEntryBaseParams & DaemonMergedProjectionDemand;

export function loadDaemonMergedProjectionCacheEntry(
    params: LoadDaemonMergedProjectionCacheEntryParams,
): Promise<ProjectionCacheEntry | null> {
    return executeLoadDaemonMergedProjectionCacheEntry(params, params.coalesceSameTick === true);
}

async function executeLoadDaemonMergedProjectionCacheEntry(
    params: LoadDaemonMergedProjectionCacheEntryParams,
    allowSameTickBatch: boolean,
): Promise<ProjectionCacheEntry | null> {
    if (params.signal?.aborted) return null;
    const sections = params.selection === undefined ? daemonProjectionSectionList(params.sections) : undefined;
    const accountLifetime = params.accountLifetime ?? captureActiveServerAccountScopeLifetime();
    if (accountLifetime && !accountLifetime.isCurrent()) return null;
    const locale = getPreferredLanguage();
    const machineCacheKey = buildCacheKey(params.machineId, params.serverId, params.selection);
    const selected = params.mountedActions;
    const full = !selected && !params.selection;
    const reuseFreshReady = params.reuseFreshReady ?? (full || selected !== undefined);
    const questionKey = selected ? stableJsonStringify({
        callers: selected.callers.map(caller => stableJsonStringify(caller)).sort(),
        actions: selected.actions.map(action => stableJsonStringify(action)).sort(),
    }) : undefined;
    // One held answer for this target's caller set. Changed occurrence, custody
    // or Action demand replaces it rather than retaining superseded bodies.
    const cacheKey = selected ? JSON.stringify([machineCacheKey, 'mountedActions',
        selected.callers.map(caller => caller.pluginId).sort()]) : machineCacheKey;
    // The canonical per-machine projection scope. Its revision advances on
    // an explicit invalidation, registry change, or known daemon replacement.
    // Initial inventory only discovers the endpoint a successful
    // read already asked; it does not make that answer stale. The machine
    // writer owns actual registry changes through this revision.
    const projectionScope = {
        machineId: normalizeKeyPart(params.machineId),
        serverId: normalizeKeyPart(params.serverId) || null,
    };
    const requestRevision = getMachineContributionRegistryProjectionRevision(projectionScope);
    const requestAuthorityRevision = getMachineContributionRegistryProjectionAuthorityRevision(projectionScope);
    const accountScope = accountLifetime?.scope ?? null;
    // Section sets hydrate the same Account/Machine/locale answer. Join its
    // admission first; a reader missing coverage then hydrates the held manifest.
    // Purpose-specific questions retain their existing identity.
    // A read with no lifetime on its Home is bound to that Home's Account only by when it was issued.
    const isRoutedToLifetime = accountLifetime !== null
        && (!params.serverId || areServerProfileIdentifiersEquivalent(accountLifetime.scope.serverId, params.serverId));
    const issuedDepartures = readHomeAccountDepartures(params.serverId);
    const canonicalAccountServerId = accountScope?.serverId
        ? resolveServerProfileScopeIdForIdentifier(accountScope.serverId) || accountScope.serverId
        : null;
    const requestKey = JSON.stringify([cacheKey, canonicalAccountServerId, accountScope?.accountId ?? null, locale,
        selected ? questionKey : null, isRoutedToLifetime ? null : issuedDepartures]);
    const matchesRequest = (entry: ProjectionCacheEntry) => entry.questionKey === questionKey
        && matchesProjectionCurrentness(entry, { projectionRevision: requestRevision, locale, accountScope });
    const sectionsKey = JSON.stringify(sections ?? null);
    const incumbentRequest = LATEST_PROJECTION_REQUEST.get(requestKey);
    // Distinct section demands hydrate beside each other from one manifest.
    // Even a covered narrow reader can finish before unrelated sections.
    // Shared bodies still join the existing reads.
    let inFlightManifest: DaemonProjectionDeferredSectionsResponse | null = null;
    if (
        incumbentRequest?.revision === requestRevision
        && incumbentRequest.questionKey === questionKey
        && incumbentRequest.locale === locale
        && areProjectionAccountScopesEquivalent(incumbentRequest.accountScope, accountScope)
    ) {
        if (incumbentRequest.beside.get(sectionsKey) === incumbentRequest) {
            const answer = await incumbentRequest.wait(accountLifetime, params.signal);
            if (!answer || answer.kind !== 'ready' || daemonProjectionHasSections(answer, sections)) return answer;
            return await loadDaemonMergedProjectionCacheEntry({ ...params, accountLifetime, reuseFreshReady: true });
        }
        const manifest = full ? await incumbentRequest.manifest(accountLifetime, params.signal) : null;
        if (params.signal?.aborted || (accountLifetime && !accountLifetime.isCurrent())) return null;
        const distinct = manifest !== null && (
            !daemonProjectionSectionsCover(manifest, demandedDaemonProjectionSections(manifest, incumbentRequest.sections), sections)
            || !daemonProjectionSectionsCover(manifest, demandedDaemonProjectionSections(manifest, sections), incumbentRequest.sections)
        );
        // Readers of one demand mount together: the first hydrates, the others join it.
        const joined = distinct ? incumbentRequest.beside.get(sectionsKey) : incumbentRequest;
        if (!joined) {
            inFlightManifest = manifest;
        } else {
            const answer = await joined.wait(accountLifetime, params.signal);
            if (!answer || answer.kind !== 'ready' || daemonProjectionHasSections(answer, sections)) return answer;
            return await loadDaemonMergedProjectionCacheEntry({ ...params, accountLifetime, reuseFreshReady: true });
        }
    }
    if (!inFlightManifest && incumbentRequest && areProjectionAccountScopesEquivalent(incumbentRequest.accountScope, accountScope)) {
        // A newer revision needs its own fresh answer, but not a second
        // full body queued behind the first. Finish the issued read, then let
        // all waiting readers share one request for the latest facts.
        try { await incumbentRequest.wait(accountLifetime, params.signal); } catch { /* The successor still reads fresh authority. */ }
        if (params.signal?.aborted || (accountLifetime && !accountLifetime.isCurrent())) return null;
        return await loadDaemonMergedProjectionCacheEntry({ ...params, accountLifetime, reuseFreshReady: true });
    }
    if (selected && reuseFreshReady) {
        const cached = currentProjectionCacheEntry(cacheKey);
        // Mounted demand has no age-based refresh or automatic failure retry.
        // Its existing currentness revision and explicit Retry own re-admission.
        if (cached && matchesRequest(cached)) {
            if (accountLifetime) cached.accountCurrentness?.retainReader(accountLifetime);
            return cached;
        }
    }
    const previousAttempt = params.shareRetryCadence ? currentProjectionCacheEntry(cacheKey) : null;
    if (params.shareRetryCadence && previousAttempt?.kind === 'error' && matchesRequest(previousAttempt)
        && (previousAttempt.retryAtMs === null || Date.now() < previousAttempt.retryAtMs)) {
        if (accountLifetime) previousAttempt.accountCurrentness?.retainReader(accountLifetime);
        return previousAttempt;
    }
    if (!selected && reuseFreshReady) {
        const cached = readReusableDaemonMergedProjectionCacheEntry({
            machineId: params.machineId,
            serverId: params.serverId,
            accountLifetime,
            sections,
            selection: params.selection,
        });
        if (cached) {
            return accountLifetime && !accountLifetime.isCurrent() ? null : cached;
        }
    }
    // Same-tick cold/top-up readers mounting in one React commit coalesce into
    // one union sectionDemand, one well-packed section hydration, and one parse.
    if (allowSameTickBatch && full && !inFlightManifest && !incumbentRequest) {
        const batchKey = JSON.stringify([requestKey, requestRevision, params.shareRetryCadence ?? null]);
        let batch = PENDING_PROJECTION_BATCHES.get(batchKey);
        if (!batch) {
            batch = { waiters: [] };
            PENDING_PROJECTION_BATCHES.set(batchKey, batch);
            const scheduled = batch;
            queueMicrotask(() => {
                if (PENDING_PROJECTION_BATCHES.get(batchKey) !== scheduled) return;
                PENDING_PROJECTION_BATCHES.delete(batchKey);
                const activeWaiters: PendingProjectionBatchWaiter[] = [];
                for (const waiter of scheduled.waiters) {
                    waiter.cleanup();
                    if (waiter.settled) continue;
                    if (waiter.signal?.aborted || (waiter.accountLifetime && !waiter.accountLifetime.isCurrent())) {
                        waiter.settled = true;
                        waiter.resolve(null);
                        continue;
                    }
                    activeWaiters.push(waiter);
                }
                if (activeWaiters.length === 0) return;
                let unionSections: Set<string> | undefined = new Set<string>();
                let batchReuseFreshReady = true;
                for (const waiter of activeWaiters) {
                    if (waiter.sections === undefined) unionSections = undefined;
                    else if (unionSections !== undefined) {
                        for (const section of waiter.sections) unionSections.add(section);
                    }
                    if (!waiter.reuseFreshReady) batchReuseFreshReady = false;
                }
                const mergedSections: DaemonProjectionSectionDemand = unionSections === undefined
                    ? 'complete'
                    : [...unionSections];
                for (const waiter of activeWaiters) {
                    void executeLoadDaemonMergedProjectionCacheEntry({
                        ...waiter.params,
                        sections: mergedSections,
                        reuseFreshReady: batchReuseFreshReady,
                        accountLifetime: waiter.accountLifetime,
                        signal: waiter.signal,
                    }, false).then(
                        entry => {
                            if (waiter.settled) return;
                            waiter.settled = true;
                            waiter.resolve(entry);
                        },
                        error => {
                            if (waiter.settled) return;
                            waiter.settled = true;
                            waiter.reject(error);
                        },
                    );
                }
            });
        }
        const targetBatch = batch;
        return await new Promise<ProjectionCacheEntry | null>((resolve, reject) => {
            let onAbort: (() => void) | undefined;
            let retirement: Readonly<{ dispose(): void }> | undefined;
            const waiter: PendingProjectionBatchWaiter = {
                params: {
                    machineId: params.machineId,
                    serverId: params.serverId,
                    accountLifetime,
                    reuseFreshReady,
                    shareRetryCadence: params.shareRetryCadence,
                    signal: params.signal,
                    coalesceSameTick: false,
                },
                sections,
                reuseFreshReady,
                accountLifetime,
                signal: params.signal,
                resolve,
                reject,
                settled: false,
                cleanup: () => {
                    if (onAbort) params.signal?.removeEventListener('abort', onAbort);
                    retirement?.dispose();
                },
            };
            onAbort = () => {
                if (waiter.settled) return;
                waiter.settled = true;
                waiter.cleanup();
                resolve(null);
            };
            params.signal?.addEventListener('abort', onAbort, { once: true });
            retirement = accountLifetime?.onRetire(onAbort);
            targetBatch.waiters.push(waiter);
        });
    }
    // Retained answers follow each reader's Account, not the mount that asked:
    // a surface leaving and the next mount of it share one answer until the
    // Account leaves or the projection revision advances.
    const readers = new Set<ActiveServerAccountScopeLifetime>(accountLifetime ? [readServerAccountScopeOwnerLifetime(accountLifetime)] : []);
    const readerObservers = new Set<Readonly<{
        observe(reader: ActiveServerAccountScopeLifetime): void;
        forget(reader: ActiveServerAccountScopeLifetime): void;
    }>>();
    const retainReader = (mountedReader: ActiveServerAccountScopeLifetime) => {
        const reader = readServerAccountScopeOwnerLifetime(mountedReader);
        for (const previous of readers) {
            if (previous === reader || (previous.isCurrent() && !previous.isReleased?.())) continue;
            readers.delete(previous);
            for (const observer of readerObservers) observer.forget(previous);
        }
        if (readers.has(reader)) return;
        readers.add(reader);
        for (const observer of readerObservers) observer.observe(reader);
    };
    const hasCurrentReader = () => [...readers].some(reader => reader.isCurrent());
    const routedAccount = accountLifetime && isRoutedToLifetime
        ? {
            scope: accountLifetime.scope,
            currentness: Object.freeze({
                isCurrent: hasCurrentReader,
                retainReader,
                onRetire: (cancel: () => void) => {
                    const retirements = new Map<ActiveServerAccountScopeLifetime, Readonly<{ dispose(): void }>>();
                    const forget = (reader: ActiveServerAccountScopeLifetime) => {
                        retirements.get(reader)?.dispose();
                        retirements.delete(reader);
                    };
                    const observe = (reader: ActiveServerAccountScopeLifetime) => {
                        if (!reader.isCurrent()) return;
                        let retirement: Readonly<{ dispose(): void }> | null = null;
                        retirement = reader.onRetire(() => {
                            readers.delete(reader);
                            if (retirement) forget(reader);
                            if (!hasCurrentReader()) cancel();
                        });
                        retirements.set(reader, retirement);
                    };
                    const observer = Object.freeze({ observe, forget });
                    readerObservers.add(observer);
                    for (const reader of readers) observe(reader);
                    return Object.freeze({ dispose: () => {
                        readerObservers.delete(observer);
                        for (const reader of retirements.keys()) forget(reader);
                    } });
                },
            }),
        }
        : null;
    // Every answer is published tagged with the revision it answered, unless a
    // newer one is already cached. A read never waits on a newer read: when the
    // daemon's state keeps advancing, waiting would never settle.
    const publish = (entry: ProjectionCacheResult & Readonly<{ projectionRevision: number; authorityRevision?: number; projectionDigest?: string;
        deferredProjection?: DeferredDaemonProjection;
        sectionHolding?: ProjectionSectionHolding }>): ProjectionCacheEntry => {
        const current = currentProjectionCacheEntry(cacheKey);
        if (current !== null && current.projectionRevision > entry.projectionRevision) return current;
        const inputs = entry.kind === 'ready' || entry.kind === 'error' ? entry.inputs : undefined;
        const previousInputs = current?.kind === 'ready' || current?.kind === 'error' ? current.inputs : undefined;
        // Refreshing an answer does not replace its Account's mounted readers.
        // Keep their shared custody when this request's issuer later retires.
        const accountCurrentness = routedAccount && current?.accountCurrentness
            && areServerAccountScopesEqual(current.accountScope ?? null, routedAccount.scope)
            ? current.accountCurrentness : routedAccount?.currentness;
        if (accountCurrentness && accountCurrentness !== routedAccount?.currentness) {
            for (const reader of readers) accountCurrentness.retainReader(reader);
        }
        const retirement = !full && accountCurrentness ? accountCurrentness.onRetire(() => {
            const cached = PROJECTION_CACHE.get(cacheKey);
            if (cached?.accountCurrentness === accountCurrentness && !accountCurrentness.isCurrent()) {
                PROJECTION_CACHE.delete(cacheKey);
                cached.retirement?.dispose();
            }
        }) : undefined;
        const reuseCatalogs = current && inputs === previousInputs && matchesProjectionCurrentness(current, {
            projectionRevision: entry.projectionRevision, locale, accountScope,
        });
        const published: ProjectionCacheEntry = Object.freeze({
            ...entry,
            workflowActionCatalog: reuseCatalogs ? current.workflowActionCatalog : { current: null },
            workflowEventCatalog: reuseCatalogs ? current.workflowEventCatalog : { current: null },
            // Freshness starts when the admitted answer becomes usable, not
            // before a cold describe and its section hydration have finished.
            fetchedAtMs: Date.now(),
            questionKey,
            ...(retirement ? { retirement } : {}),
            accountScope,
            targetServerId: projectionScope.serverId,
            locale,
            summaries: routedAccount && full
                ? current && inputs === previousInputs ? current.summaries : publishProjectionSummaries(inputs)
                : EMPTY_PROJECTION_SUMMARIES,
            ...(accountCurrentness ? { accountCurrentness } : {}),
        });
        // A former locale may settle after the current one. It still answers
        // its reader, but never replaces the current locale's shared cache.
        if (locale === getPreferredLanguage()) {
            const holding = published.sectionHolding;
            if (holding) {
                const previous = current?.sectionHolding;
                if (previous?.pool === holding.pool && published.projectionDigest === current?.projectionDigest) {
                    holding.bodies = new Map([...previous.bodies, ...holding.bodies]);
                }
                for (const [digest, body] of holding.bodies) {
                    holding.pool.bodies.set(digest, body);
                    holding.pool.references.set(digest, (holding.pool.references.get(digest) ?? 0) + 1);
                }
            }
            evictAnswersOnHomeAccountRetirement();
            PROJECTION_CACHE.set(cacheKey, published);
            current?.retirement?.dispose();
            releaseProjectionSections(current?.sectionHolding);
            if (holding && published.accountCurrentness) {
                holding.retirement = published.accountCurrentness.onRetire(() => {
                    if (PROJECTION_CACHE.get(cacheKey) === published && !published.accountCurrentness?.isCurrent()) {
                        PROJECTION_CACHE.delete(cacheKey);
                        releaseProjectionSections(holding);
                        PROJECTION_SUMMARY_SUBSCRIPTIONS.get(cacheKey)?.notify();
                    }
                });
            }
            const previousSections = current?.deferredProjection?.loadedSections;
            const nextSections = published.deferredProjection?.loadedSections;
            const sameCoverage = previousSections === nextSections || (previousSections && nextSections
                && previousSections.length === nextSections.length
                && previousSections.every(section => nextSections.includes(section)));
            const sameScopeAndLocale = current?.locale === published.locale
                && areProjectionAccountScopesEquivalent(current?.accountScope ?? null, published.accountScope ?? null);
            const sameAuthority = (current?.authorityRevision ?? 0) === (published.authorityRevision ?? 0);
            const sameReadyFacts = current?.kind === 'ready' && published.kind === 'ready'
                && inputs === previousInputs && sameScopeAndLocale && sameAuthority
                && current.questionKey === published.questionKey && current.projectionDigest === published.projectionDigest
                && current.deferredHydrationRejection === published.deferredHydrationRejection && sameCoverage;
            if (!sameReadyFacts) {
                notifyDaemonMergedProjectionPublication(cacheKey);
            } else if (current.projectionRevision !== published.projectionRevision
                && published.projectionRevision === getMachineContributionRegistryProjectionRevision(projectionScope)) {
                // An unchanged answer can make this Machine's stale readers current again.
                PROJECTION_SUMMARY_SUBSCRIPTIONS.get(cacheKey)?.notify();
            }
        }
        return published;
    };
    const requestAbort = new AbortController();
    let revealManifest!: (manifest: DaemonProjectionDeferredSectionsResponse) => void;
    const manifestSeen = new Promise<DaemonProjectionDeferredSectionsResponse>(resolve => { revealManifest = resolve; });
    const publishFailure = (reason: MachineContributionRegistryProjectionFailureReason,
        { deferredHydrationRejection, deferredProjectionIssuePaths }: DaemonProjectionHydrationDiagnostic = {}) => {
        const previous = currentProjectionCacheEntry(cacheKey);
        const retryAttempt = params.shareRetryCadence && previous?.kind === 'error' && matchesRequest(previous)
            ? previous.retryAttempt + 1 : 0;
        return publish({ kind: 'error', projectionRevision: requestRevision, reason, retryAttempt,
            ...(deferredHydrationRejection ? { deferredHydrationRejection } : {}),
            ...(deferredProjectionIssuePaths ? { deferredProjectionIssuePaths } : {}),
            // An answered malformed/mismatched body or a second build replacement
            // is not a transport blip.
            // Keep its typed failure; real invalidation or explicit fresh
            // demand can recover without mounted readers polling that body.
            retryAtMs: reason === 'invalid-response' || reason === 'projection-stale' ? null : Date.now() + PROJECTION_RETRY_BACKOFF_MS[
                Math.min(retryAttempt, PROJECTION_RETRY_BACKOFF_MS.length - 1)
            ]!,
            ...(previous?.deferredProjection && previous.locale === locale
                && areServerAccountScopesEqual(previous.accountScope ?? null, accountScope)
                ? { deferredProjection: previous.deferredProjection } : {}),
            ...(previous?.projectionDigest && previous.locale === locale
                && areServerAccountScopesEqual(previous.accountScope ?? null, accountScope)
                ? { projectionDigest: previous.projectionDigest } : {}),
            ...(previous?.sectionHolding && previous.locale === locale
                && areServerAccountScopesEqual(previous.accountScope ?? null, accountScope)
                ? { sectionHolding: { pool: previous.sectionHolding.pool, bodies: previous.sectionHolding.bodies } } : {}),
            ...((previous?.kind === 'ready' || previous?.kind === 'error') && previous.inputs
                ? { inputs: previous.inputs } : {}),
        });
    };
    const held = currentProjectionCacheEntry(cacheKey);
    const heldInputs = held && (held.kind === 'ready' || held.kind === 'error')
        && held.locale === locale && areServerAccountScopesEqual(held.accountScope ?? null, accountScope)
        ? held.inputs : undefined;
    const knownProjection = held?.projectionDigest && heldInputs?.pluginProjectionV2
        ? { projection: heldInputs.pluginProjectionV2, projectionDigest: held.projectionDigest,
            ...(heldInputs.composerSurfaceCatalog === undefined ? {} : { composerSurfaceCatalog: heldInputs.composerSurfaceCatalog }),
            ...(heldInputs.automationEligibleEvents === undefined ? {} : { automationEligibleEvents: heldInputs.automationEligibleEvents }) }
        : undefined;
    const request = (async (): Promise<ProjectionCacheEntry | null> => {
        const poolKey = routedAccount && full ? JSON.stringify([resolveServerProfileScopeIdForIdentifier(routedAccount.scope.serverId) || routedAccount.scope.serverId, routedAccount.scope.accountId, locale]) : null;
        let sectionPool = poolKey ? PROJECTION_SECTION_POOLS.get(poolKey) : undefined;
        if (!sectionPool && poolKey) {
            sectionPool = { key: poolKey, bodies: new Map(), pendingReads: new Map(), references: new Map(), pending: 0 };
            PROJECTION_SECTION_POOLS.set(poolKey, sectionPool);
        }
        if (sectionPool) {
            sectionPool.pending += 1;
        }
        const sectionCache = sectionPool && {
            bodies: sectionPool.bodies,
            pendingReads: sectionPool.pendingReads,
            retainVerifiedOnAbort(projectionDigest: string, fetched: ReadonlyMap<string, readonly string[]>) {
                const current = currentProjectionCacheEntry(cacheKey);
                const holding = current?.sectionHolding;
                // A cancelled presentation read may have received verified bytes
                // before it could publish. Keep them only with a live, admitted
                // answer for this exact manifest; coverage still awaits assembly.
                if (!current || !holding || holding.pool !== sectionPool
                    || current.deferredProjection?.manifest.projectionDigest !== projectionDigest
                    || !matchesRequest(current)) return;
                const heldBodies = new Map(holding.bodies);
                for (const [digest, body] of fetched) {
                    if (heldBodies.has(digest)) continue;
                    heldBodies.set(digest, body);
                    holding.pool.bodies.set(digest, body);
                    holding.pool.references.set(digest, (holding.pool.references.get(digest) ?? 0) + 1);
                }
                holding.bodies = heldBodies;
            },
        };
        try {
        if (requestAbort.signal.aborted || (routedAccount && !routedAccount.currentness.isCurrent())) return null;
        // A reconnect can overtake a pending projection reply. Advance the shared
        // revision while that answer is in flight so mounted demand sees the wake.
        const stopRecovery = full && routedAccount ? subscribeMachineRequestRecovery((scope, machineId) => {
            if (machineId === projectionScope.machineId && areServerAccountScopesEqual(scope, routedAccount.scope)
                && !requestAbort.signal.aborted && getMachineContributionRegistryProjectionRevision(projectionScope) === requestRevision) {
                publishMachineContributionRegistryProjectionInvalidation(projectionScope, 'refresh');
            }
        }) : undefined;
        let res = await machineContributionRegistryProjectionDescribe(params.machineId, {
            ...(selected ? { selection: 'mountedActions' as const, ...selected } : { selection: params.selection }),
            locale,
            ...(params.serverId ? { serverId: params.serverId } : {}),
            ...(accountLifetime ? { accountLifetime } : {}),
            signal: requestAbort.signal,
            ...(knownProjection ? { knownProjection, sectionBodies: held?.sectionHolding?.bodies } : {}),
            sections,
            deferSectionWork: full,
            onManifest: revealManifest,
            ...(inFlightManifest ? { deferredProjection: { manifest: inFlightManifest, loadedSections: [] }, reuseManifest: true }
            : held?.deferredProjection && heldInputs ? { deferredProjection: held.deferredProjection,
                reuseManifest: reuseFreshReady && matchesRequest(held) && held.kind === 'ready'
                    && !daemonProjectionHasSections(held, sections) } : {}),
            ...(sectionCache && routedAccount ? { sectionCache,
                sectionStore: openDaemonProjectionSectionStore(routedAccount.scope, pluginUiProjectionAdmissionTargetKey(projectionScope)) } : {}),
        }).finally(stopRecovery);
        if (requestAbort.signal.aborted) return null;
        if (routedAccount ? !routedAccount.currentness.isCurrent() : issuedDepartures !== readHomeAccountDepartures(params.serverId)) return null;
        if (res.supported !== true) {
            // A cancelled read supplies no new projection fact. Leave the
            // held answer intact; only a new consumer demand may reacquire.
            if (res.reason === 'aborted') return null;
            // Retiring retained custody is destructive, so only the endpoint
            // that is still current may do it.
            if (
                full && res.reason === 'not-supported'
                && getMachineContributionRegistryProjectionRevision(projectionScope) === requestRevision
            ) {
                // Method-not-found is a machine fact: the endpoint that answered
                // does not serve the projection. Retire the retained entry for
                // that machine so a later offline process cannot restore what
                // the daemon disclaimed. A transient failure keeps custody.
                forgetPluginUiProjectionAdmissionSnapshot({
                    scope: accountLifetime?.scope ?? null,
                    targetKey: pluginUiProjectionAdmissionTargetKey(projectionScope),
                });
            }
            return res.reason === 'not-supported'
                ? publish({ kind: 'unsupported', projectionRevision: requestRevision,
                    ...(res.deferredHydrationRejection ? { deferredHydrationRejection: res.deferredHydrationRejection } : {}) })
                : publishFailure(res.reason, res);
        }

        // A hydrated machine-wide projection can still need JSON adoption and
        // presentation normalization. Give pending browser input a turn before
        // that work, then reconcile with the latest admitted cache entry.
        if (full && res.deferredProjection && !res.unchanged) {
            const turn = yieldBetweenDaemonProjectionWork();
            if (turn) await turn;
            if (requestAbort.signal.aborted) return null;
            if (routedAccount ? !routedAccount.currentness.isCurrent() : issuedDepartures !== readHomeAccountDepartures(params.serverId)) return null;
        }

        // The machine-wide read sees every installed Agent, so it owns this
        // machine's descriptor set — unless a newer answer already replaced it.
        const newerPublished = currentProjectionCacheEntry(cacheKey);
        if (newerPublished !== null && newerPublished.projectionRevision > requestRevision) return newerPublished;
        // Locale chooses the fresh RPC/cache answer, not an unrelated mounted
        // catalog lifetime. Reconcile the actual new response against the same
        // Account's owned predecessor, including unchanged attachment schemas.
        const previousInputs = newerPublished
            && areServerAccountScopesEqual(newerPublished.accountScope ?? null, accountScope)
            && (newerPublished.kind === 'ready' || newerPublished.kind === 'error')
            ? newerPublished.inputs : undefined;
        if (full && newerPublished && previousInputs?.pluginProjectionV2
            && matchesRequest(newerPublished)) {
            res = mergeProjectionSections(res, {
                supported: true,
                projection: previousInputs.pluginProjectionV2,
                projectionDigest: newerPublished.projectionDigest,
                deferredProjection: newerPublished.deferredProjection,
                sectionBodies: newerPublished.sectionHolding?.bodies,
                ...(previousInputs.composerSurfaceCatalog === undefined ? {} : { composerSurfaceCatalog: previousInputs.composerSurfaceCatalog }),
                ...(previousInputs.automationEligibleEvents === undefined ? {} : { automationEligibleEvents: previousInputs.automationEligibleEvents }),
            });
        }
        const inputs = res.unchanged && heldInputs ? heldInputs : publishDaemonMergedProjectionInputs({
            projection: res.projection,
            ...(full && daemonProjectionHasSections(res, ['resourcesById']) ? { resourceDeclarations: 'complete' as const } : {}),
            ...(res.composerSurfaceCatalog === undefined ? {} : { composerSurfaceCatalog: res.composerSurfaceCatalog }),
            ...(res.automationEligibleEvents === undefined ? {} : { automationEligibleEvents: res.automationEligibleEvents }),
        }, previousInputs);
        if (full && !res.unchanged && daemonProjectionHasSections(res, ['familiesById.pluginUi', 'resourcesById'])
            && routedAccount && locale === getPreferredLanguage()
            && getMachineContributionRegistryProjectionRevision(projectionScope) === requestRevision) {
            savePluginUiProjectionAdmissionSnapshot({
                scope: routedAccount.scope,
                targetKey: pluginUiProjectionAdmissionTargetKey(projectionScope),
                machineId: projectionScope.machineId,
                projection: res.projection,
            });
        }
        const hasCompleteAgents = daemonProjectionHasSections(res, ['agentsById']);
        const partialAgentPlugins = !hasCompleteAgents && res.deferredProjection !== undefined
            ? readDaemonProjectionSectionPlugins(res.deferredProjection.loadedSections, 'agentsById')
            : null;
        const hasPartialAgents = partialAgentPlugins instanceof Set;
        if (full && (hasCompleteAgents || hasPartialAgents) && routedAccount && locale === getPreferredLanguage()) {
            publishProjectedAgentUiBehaviorDescriptors({
                machineId: projectionScope.machineId,
                accountScope: routedAccount.scope,
                accountLifetime: routedAccount.currentness,
                descriptorsByAgentId: readProjectedAgentUiBehaviorDescriptors(inputs.mergedProviderProjectionById),
                pluginUiProjection: inputs.pluginUiProjection,
                locale,
                ...(hasPartialAgents ? {
                    merge: true,
                    replacedPluginIds: partialAgentPlugins,
                    installedPackageIds: new Set(Object.keys(res.projection.installedPackagesById)),
                } : {}),
            });
        }
        return publish({
            kind: 'ready',
            projectionRevision: requestRevision,
            authorityRevision: requestAuthorityRevision,
            ...(res.deferredHydrationRejection ? { deferredHydrationRejection: res.deferredHydrationRejection } : {}),
            ...(res.projectionDigest === undefined ? {} : { projectionDigest: res.projectionDigest }),
            ...(res.deferredProjection ? { deferredProjection: res.deferredProjection } : {}),
            ...(sectionPool && (res.sectionBodies || (res.unchanged && held?.sectionHolding))
                ? { sectionHolding: { pool: sectionPool, bodies: res.sectionBodies ?? held!.sectionHolding!.bodies } } : {}),
            inputs,
        });
        } finally {
            if (sectionPool) {
                sectionPool.pending -= 1;
                discardEmptySectionPool(sectionPool);
            }
        }
    })().catch((error: unknown) => {
        // Automatic recovery owns failures after transport normalization too.
        // Explicit one-shot callers retain their ordinary rejection contract.
        if (params.shareRetryCadence === undefined) throw error;
        if (requestAbort.signal.aborted
            || (routedAccount ? !routedAccount.currentness.isCurrent() : issuedDepartures !== readHomeAccountDepartures(params.serverId))) return null;
        return publishFailure('error');
    });
    let waitingReaders = 0;
    let settled = false;
    void request.then(() => { settled = true; }, () => { settled = true; });
    const forget = () => {
        if (LATEST_PROJECTION_REQUEST.get(requestKey) === requestOwner) LATEST_PROJECTION_REQUEST.delete(requestKey);
        if (beside.get(sectionsKey) === requestOwner) beside.delete(sectionsKey);
    };
    const beside = inFlightManifest && incumbentRequest ? incumbentRequest.beside : new Map<string, ProjectionRequest>();
    const hold = async <T>(reader: ActiveServerAccountScopeLifetime | null, signal: AbortSignal | undefined,
        answer: Promise<T | null>): Promise<T | null> => {
        if (reader) retainReader(reader);
        waitingReaders++;
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            if (--waitingReaders === 0 && !settled) {
                forget();
                requestAbort.abort();
            }
        };
        let onAbort: (() => void) | undefined;
        let retirement: Readonly<{ dispose(): void }> | undefined;
        try {
            if (signal?.aborted || (reader && !reader.isCurrent())) return null;
            return await new Promise<T | null>((resolve, reject) => {
                onAbort = () => { release(); resolve(null); };
                signal?.addEventListener('abort', onAbort, { once: true });
                retirement = reader?.onRetire(onAbort);
                void answer.then(resolve, reject);
            });
        } finally {
            if (onAbort) signal?.removeEventListener('abort', onAbort);
            retirement?.dispose();
            release();
        }
    };
    const requestOwner: ProjectionRequest = Object.freeze({
        revision: requestRevision,
        locale,
        questionKey,
        accountScope,
        sections,
        beside,
        wait: (reader: ActiveServerAccountScopeLifetime | null, signal?: AbortSignal) => hold(reader, signal, request),
        manifest: (reader: ActiveServerAccountScopeLifetime | null, signal?: AbortSignal) => hold(reader, signal,
            Promise.race([manifestSeen, request.then(() => null, () => null)])),
    });
    beside.set(sectionsKey, requestOwner);
    const existingOwner = LATEST_PROJECTION_REQUEST.get(requestKey);
    if (!existingOwner || existingOwner.revision !== requestRevision || sections === undefined || existingOwner.sections !== undefined) {
        LATEST_PROJECTION_REQUEST.set(requestKey, requestOwner);
    }
    void request.then(forget, forget);
    return await requestOwner.wait(accountLifetime, params.signal);
}

/**
 * Returns this machine's admitted projection until its Account, locale or
 * currentness revision changes. Explicit fresh callers may still set staleMs.
 */
export async function loadDaemonMergedProjectionInputs(params: Readonly<{
    machineId: string | null | undefined;
    serverId?: string | null;
    staleMs?: number;
    /** Exact routed Account lifetime; background Home descriptors never borrow focus. */
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
    signal?: AbortSignal;
}> & DaemonMergedProjectionDemand): Promise<DaemonMergedProjectionInputs | null> {
    if (params.signal?.aborted) return null;
    const machineId = normalizeKeyPart(params.machineId);
    if (!machineId) {
        return null;
    }

    const serverId = normalizeKeyPart(params.serverId);
    const staleMs = typeof params.staleMs === 'number' && Number.isFinite(params.staleMs) && params.staleMs >= 0
        ? Math.max(0, Math.floor(params.staleMs))
        : undefined;
    const cached = readReusableDaemonMergedProjectionCacheEntry({
        machineId,
        serverId: serverId || null,
        accountLifetime: params.accountLifetime,
        staleMs,
        sections: params.selection === undefined ? daemonProjectionSectionList(params.sections) : undefined,
        selection: params.selection,
    });
    if (cached?.kind === 'ready') {
        return cached.inputs;
    }

    const entry = await loadDaemonMergedProjectionCacheEntry({
        ...params,
        machineId,
        serverId: serverId || null,
        reuseFreshReady: staleMs === undefined
            ? true
            : readReusableDaemonMergedProjectionCacheEntry({ machineId, serverId: serverId || null,
                accountLifetime: params.accountLifetime, staleMs, sections: [], selection: params.selection }) !== null,
    });
    return entry?.kind === 'ready' ? entry.inputs : null;
}
