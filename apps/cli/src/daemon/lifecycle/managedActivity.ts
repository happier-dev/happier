import { logger } from '@/ui/logger';
import type { RequesterWorkAttributionV1 } from './requesterWorkAttribution';
import type { MachineServiceIdentityV1 } from '@happier-dev/protocol';
import type { ActivityDecisionV1, MachineMaintenanceReasonV1, ManagedActivityReasonV1 } from '@happier-dev/protocol/machines/managed/activityDecisionV1';
import { isCanonicalAbsolutePathInsideRoot, resolveCanonicalAbsolutePathComparisonIdentity } from '@/utils/path/expandHomeDirPath';

/** Private composition of incumbent work owners; never a persisted liveness store. */
export type LiveWorkCategoryV1 = Exclude<ManagedActivityReasonV1, 'coverage_unknown'>;

export type LiveWorkItemV1 = Readonly<{
    category: LiveWorkCategoryV1;
    // References remain opaque to the privacy projection. The inventory producer
    // supplies the actual canonical process/operation and terminal references.
    ownerRef: unknown;
    attribution: RequesterWorkAttributionV1 | Readonly<{ kind: 'unknown' }>;
    /** Admitted deployment residency has Environment authority, not requester custody. */
    serviceIdentity?: MachineServiceIdentityV1;
    lifecyclePurpose?: 'development' | 'deployment' | 'infrastructure';
    /** Residency still counts as active retention use; only native transitions block maintenance. */
    serviceActivity?: 'residency' | 'transition';
    /** Supplied only by the canonical Action operation owner, never inferred from an opaque reference. */
    actionOperationId?: string;
    state: 'active' | 'settled' | 'unknown';
    /** Owner-reported anchor; never reconstructed from daemon uptime. */
    settledAt?: number;
    activeCount?: number;
    associatedTerminal?: unknown;
    /** Canonical Session workspace facts; private, not another work-state owner. */
    workspacePath?: string;
    workspaceId?: string;
}>;

export type LiveWorkInventoryV1 = Readonly<{
    items: readonly LiveWorkItemV1[];
    coverage: 'complete' | 'unknown';
    idleSince?: number;
}>;

/** Observations retire pending reads without claiming a material work edge. */
export type LiveWorkListenerV1 = (change?: 'observation') => void;

/** `changed`: a passive refresh after this owner's own change edge; owners may reuse unchanged rows. */
export type LiveWorkReadScopeV1 = 'changed';

export type LiveWorkProducerV1 = Readonly<{
    /** A fixed word for the log, never an id, a path or content. */
    name?: string;
    read(scope?: LiveWorkReadScopeV1): Omit<LiveWorkInventoryV1, 'idleSince'> | Promise<Omit<LiveWorkInventoryV1, 'idleSince'>>;
    subscribe(listener: LiveWorkListenerV1): () => void;
}>;

type ManagedActivityChanges = Readonly<{
    workSummaryChanged?: true;
    managedActivityChanged?: true;
}>;

export type ManagedActivityInventory = Readonly<{
    /**
     * Without a scope: a fresh all-owner confirmation. `changed`: a passive all-owner refresh in
     * which every owner rereads only what its pushed invalidations changed; never a confirmation.
     */
    read(scope?: LiveWorkReadScopeV1): Promise<LiveWorkInventoryV1>;
    readDecision(): Promise<ActivityDecisionV1>;
    /** Accepted projection only; does not start observations or retain an invalid idle proof. */
    getCurrentDecision(): ActivityDecisionV1;
    /** Whether work ran since observation started; undefined while nothing has been observed yet. */
    hasObservedWork(): boolean | undefined;
    /** Aggregate retention decisions, published only when their value changes. */
    subscribe(listener: (decision: ActivityDecisionV1) => void): () => void;
    /** Per-item facts, excluding the aggregate Machine retention anchor. */
    subscribeFacts(listener: (facts: LiveWorkInventoryV1) => void): () => void;
    /** Changed facts and decisions from the same observation. */
    subscribeChanges(listener: (changes: ManagedActivityChanges) => void): () => void;
    dispose(): void;
}>;

export type MachineMaintenanceAdmission =
    | Readonly<{ kind: 'eligible' }>
    | Readonly<{ kind: 'blocked'; reasons: readonly Exclude<MachineMaintenanceReasonV1, 'coverage_unknown'>[] }>
    | Readonly<{ kind: 'unknown'; reasons: readonly MachineMaintenanceReasonV1[] }>;

/** Standing assignments and resident declared services are not work running now. */
function isRunningWork(item: LiveWorkItemV1): boolean {
    return item.state === 'active' && item.category !== 'automation_assignment'
        && !(item.category === 'service' && item.lifecyclePurpose !== undefined && item.serviceActivity === 'residency');
}

/** Fresh all-owner confirmation; residency and retention remain facts of the same inventory. */
export async function readMachineMaintenanceAdmission(
    inventory: Pick<ManagedActivityInventory, 'read'>,
    options?: Readonly<{ excludeOperationId?: string; excludeWorkflowRunId?: string }>,
): Promise<MachineMaintenanceAdmission> {
    const current = await inventory.read();
    const items = current.items.filter((item): item is LiveWorkItemV1 & { category: Exclude<MachineMaintenanceReasonV1, 'coverage_unknown'> } =>
        item.state !== 'settled' && item.category !== 'automation_assignment'
        && !(options?.excludeOperationId !== undefined && item.actionOperationId === options.excludeOperationId)
        && !(item.category === 'workflow_run' && options?.excludeWorkflowRunId !== undefined
            && item.ownerRef === options.excludeWorkflowRunId)
        && (item.state !== 'active' || isRunningWork(item)));
    const active = [...new Set(items.filter(item => item.state === 'active').map(item => item.category))];
    if (active.length) return { kind: 'blocked', reasons: active };
    const unknown: MachineMaintenanceReasonV1[] = [...new Set(items
        .filter(item => item.state === 'unknown').map(item => item.category))];
    if (current.coverage === 'unknown') unknown.push('coverage_unknown');
    return unknown.length ? { kind: 'unknown', reasons: unknown } : { kind: 'eligible' };
}

/** Project-service eligibility reads Session facts, never the service's residency. */
export function readWorkspaceSessionIdle(
    inventory: LiveWorkInventoryV1,
    workspace: Readonly<{ workspacePath: string; workspaceId?: string }>,
): boolean | null {
    if (inventory.coverage !== 'complete'
        || resolveCanonicalAbsolutePathComparisonIdentity(workspace.workspacePath) === null) return null;
    const sessionItems = inventory.items.filter(item => item.category === 'session' || item.category === 'input'
        || item.category === 'agents' || item.category === 'attention');
    let unknown = false;
    for (const item of sessionItems) {
        const sameWorkspace = workspace.workspaceId && item.workspaceId
            ? workspace.workspaceId === item.workspaceId
            : item.workspacePath && resolveCanonicalAbsolutePathComparisonIdentity(item.workspacePath) !== null
                ? isCanonicalAbsolutePathInsideRoot(workspace.workspacePath, item.workspacePath) : null;
        if (sameWorkspace === false || item.state === 'settled') continue;
        if (sameWorkspace === null || item.state === 'unknown') unknown = true;
        else if (item.state === 'active') return false;
    }
    return unknown ? null : true;
}

/** Binds late/replaced incumbent owners; retains references, never copied work state. */
export function createLiveWorkProducerGroup(resolve: () => readonly LiveWorkProducerV1[] | null, name?: string) {
    const listeners = new Set<LiveWorkListenerV1>();
    const subscriptions = new Map<LiveWorkProducerV1, () => void>();
    let disposed = false;
    const notifyChanged: LiveWorkListenerV1 = change => { if (!disposed) for (const listener of listeners) listener(change); };
    const observeOwners = (owners: readonly LiveWorkProducerV1[] | null) => {
        if (disposed || listeners.size === 0) return;
        const current = new Set(owners ?? []);
        for (const [owner, cleanup] of subscriptions) if (!current.has(owner)) {
            cleanup(); subscriptions.delete(owner);
        }
        for (const owner of current) if (!subscriptions.has(owner)) {
            subscriptions.set(owner, owner.subscribe(notifyChanged));
        }
    };
    const read = (scope?: LiveWorkReadScopeV1) => {
        const owners = resolve();
        observeOwners(owners);
        if (!owners?.length || disposed) return Promise.resolve<LiveWorkInventoryV1>({ items: [], coverage: 'unknown' });
        const snapshots = owners.map(owner => {
            try { return owner.read(scope); } catch (error) { return Promise.reject(error); }
        });
        return Promise.allSettled(snapshots).then(results => {
            const items: LiveWorkItemV1[] = [];
            let coverage: LiveWorkInventoryV1['coverage'] = 'complete';
            for (const result of results) {
                if (result.status === 'rejected') { coverage = 'unknown'; continue; }
                items.push(...result.value.items);
                if (result.value.coverage === 'unknown') coverage = 'unknown';
            }
            return { items, coverage };
        });
    };
    return {
        ...(name === undefined ? {} : { name }),
        read,
        subscribe(listener: LiveWorkListenerV1) {
            if (disposed) return () => {};
            listeners.add(listener);
            if (listeners.size === 1) observeOwners(resolve());
            return () => {
                listeners.delete(listener);
                if (!listeners.size) {
                    for (const cleanup of subscriptions.values()) cleanup();
                    subscriptions.clear();
                }
            };
        },
        notifyChanged(change?: 'observation') {
            // An owner can appear or be replaced while observers are already parked.
            if (!disposed && listeners.size > 0) observeOwners(resolve());
            notifyChanged(change);
        },
        dispose() {
            disposed = true;
            for (const cleanup of subscriptions.values()) cleanup();
            subscriptions.clear(); listeners.clear();
        },
    } satisfies LiveWorkProducerV1 & { notifyChanged(): void; dispose(): void };
}

/** References and requester attribution stay in the daemon; only reasons cross the bridge. */
export function projectManagedActivityDecision(inventory: LiveWorkInventoryV1): ActivityDecisionV1 {
    const linkedTerminals = new Set(inventory.items.filter(item => item.category !== 'terminal'
        && item.state !== 'settled' && item.associatedTerminal !== undefined).map(item => item.associatedTerminal));
    const materialItems = inventory.items.filter(item => item.state !== 'settled'
        && !(item.category === 'terminal' && linkedTerminals.has(item.ownerRef)));
    const active = [...new Set(materialItems.filter(item => item.state === 'active').map(item => item.category))];
    if (active.length) return { kind: 'busy', reasons: active };
    const unknown: Array<LiveWorkCategoryV1 | 'coverage_unknown'> = [...new Set(materialItems.filter(item => item.state === 'unknown').map(item => item.category))];
    if (inventory.coverage === 'unknown') unknown.push('coverage_unknown');
    if (unknown.length || inventory.idleSince === undefined) {
        return { kind: 'unknown', reasons: unknown.length ? unknown : ['coverage_unknown'] };
    }
    return { kind: 'idle', since: inventory.idleSince };
}

function sameRequesterAttribution(
    previous: LiveWorkItemV1['attribution'],
    next: LiveWorkItemV1['attribution'],
): boolean {
    if (previous === next) return true;
    if ('kind' in previous || 'kind' in next) {
        return 'kind' in previous && 'kind' in next && previous.kind === next.kind;
    }
    return previous.serverId === next.serverId
        && previous.accountId === next.accountId
        && previous.machineId === next.machineId
        && previous.installationId === next.installationId;
}

export function sameActivityDecision(
    previous: ActivityDecisionV1 | undefined,
    next: ActivityDecisionV1,
): boolean {
    if (previous === next) return true;
    if (!previous || previous.kind !== next.kind) return false;
    if (previous.kind === 'idle' && next.kind === 'idle') return previous.since === next.since;
    if (previous.kind === 'idle' || next.kind === 'idle') return false;
    return previous.reasons.length === next.reasons.length
        && previous.reasons.every((reason, index) => reason === next.reasons[index]);
}

/** The two clocks are read one after the other. A provider's shortest pause seen was 1.8 s. */
const CLOCK_READING_TOLERANCE_MS = 1_000;
/** A computer's quartz is off by up to about 100 millionths, and not every system corrects the process clock for it. */
const CLOCK_DRIFT = 100 / 1_000_000;

/**
 * Passive publications refresh only their emitting owner. Peer projections stay
 * in this inventory lifetime; explicit confirmations still read every live owner.
 */
export function createManagedActivityInventory(params: Readonly<{
    producers: readonly LiveWorkProducerV1[];
    now?: () => number;
    /** Stands still while the computer sleeps, unlike the wall clock. */
    runningMs?: () => number;
}>): ManagedActivityInventory {
    const now = params.now ?? Date.now;
    const runningMs = params.runningMs ?? params.now ?? (() => performance.now());
    const listeners = new Set<(decision: ActivityDecisionV1) => void>();
    const factListeners = new Set<(facts: LiveWorkInventoryV1) => void>();
    const changeListeners = new Set<(changes: ManagedActivityChanges) => void>();
    const forgetUnobservedFacts = () => {
        if (!factListeners.size && !changeListeners.size) publishedFacts = undefined;
    };
    let publishedFacts: Omit<LiveWorkInventoryV1, 'idleSince'> | undefined;
    let idleSince: number | undefined;
    let idleSinceRunningMs = 0;
    let priorDecision: ActivityDecisionV1 | undefined;
    let loggedUnknownSources = '';
    let disposed = false;
    let ownerEdge = 0;
    let workObserved = false;
    const producerObservations = new Map<LiveWorkProducerV1, Promise<Omit<LiveWorkInventoryV1, 'idleSince'>>>();
    let inFlight: Readonly<{ ownerEdge: number; allOwners: boolean; result: Promise<LiveWorkInventoryV1> }> | null = null;
    let unsubscribe: Array<() => void> | null = null;
    const observe = () => {
        if (unsubscribe || disposed) return;
        unsubscribe = [];
        for (const producer of params.producers) {
            unsubscribe.push(producer.subscribe(change => {
                // A material invalidation may coalesce active→settled before
                // the exact owner can be reread. Never carry idle through that gap.
                if (change !== 'observation') idleSince = undefined;
                ownerEdge += 1;
                void read(producer);
            }));
        }
    };
    const read = (changedProducer?: LiveWorkProducerV1, scope?: LiveWorkReadScopeV1): Promise<LiveWorkInventoryV1> => {
        observe();
        const observedEdge = ownerEdge;
        const passive = changedProducer !== undefined || scope === 'changed';
        // A passive partial projection cannot satisfy a fresh all-owner confirmation.
        // Concurrent full confirmations still share their pending live observation.
        if (inFlight?.ownerEdge === observedEdge && (passive || inFlight.allOwners)) return inFlight.result;
        // Capture synchronous owner edges immediately. Deferring the read until
        // a prior asynchronous producer settles would lose busy→idle within one turn.
        let allOwners = scope !== 'changed';
        const observationsPending = Promise.allSettled(params.producers.map(producer => {
            const previous = producerObservations.get(producer);
            if (changedProducer !== undefined && producer !== changedProducer && previous) {
                allOwners = false;
                return previous;
            }
            let observation: Promise<Omit<LiveWorkInventoryV1, 'idleSince'>>;
            try {
                observation = Promise.resolve(producer.read(scope === 'changed' || producer === changedProducer ? 'changed' : undefined))
                    .catch(() => ({ items: [], coverage: 'unknown' as const }));
            } catch {
                observation = Promise.resolve({ items: [], coverage: 'unknown' as const });
            }
            // Retain only the owner's projection, not a rejected transport's
            // credential-bearing error. A failed owner never proves absence.
            producerObservations.set(producer, observation);
            return observation;
        }));
        const next = observationsPending.then(observations => {
            const items: LiveWorkItemV1[] = [];
            let coverage: LiveWorkInventoryV1['coverage'] = observations.length ? 'complete' : 'unknown';
            const unknownSources: string[] = [];
            for (const [index, observation] of observations.entries()) {
                if (observation.status === 'fulfilled') items.push(...observation.value.items);
                if (observation.status === 'fulfilled' && observation.value.coverage === 'complete') continue;
                coverage = 'unknown';
                unknownSources.push(params.producers[index]?.name ?? 'unnamed');
            }
            workObserved ||= items.some(isRunningWork);
            // A retired observation neither blocks its successor nor changes the
            // successor's idle anchor/publication when its transport finally replies.
            if (observedEdge !== ownerEdge || inFlight?.result !== next) return { items, coverage: 'unknown' as const };
            const settled = coverage === 'complete' && items.every(item => item.state === 'settled');
            // All applicable asynchronous owners must have proved absence before
            // starting the interval; a slow read cannot backdate an idle proof.
            // A provider's pause keeps this process and its idle anchor. Whoever woke the computer wants it, so its
            // unused time starts anew from here, not from before the pause.
            const ranMs = runningMs() - idleSinceRunningMs;
            const slept = idleSince !== undefined && now() - idleSince - ranMs > CLOCK_READING_TOLERANCE_MS + ranMs * CLOCK_DRIFT;
            if (!settled) idleSince = undefined;
            else if (idleSince === undefined || slept) { idleSince = now(); idleSinceRunningMs = runningMs(); }
            const inventory: LiveWorkInventoryV1 = { items, coverage, ...(idleSince === undefined ? {} : { idleSince }) };
            const decision = projectManagedActivityDecision(inventory);
            const factsChanged = (factListeners.size > 0 || changeListeners.size > 0)
                && (!publishedFacts || publishedFacts.coverage !== coverage
                || publishedFacts.items.length !== items.length
                || items.some((item, index) => {
                    const previous = publishedFacts!.items[index];
                    if (previous === item) return false;
                    return previous.ownerRef !== item.ownerRef || previous.category !== item.category
                        || previous.state !== item.state || previous.settledAt !== item.settledAt
                        || previous.activeCount !== item.activeCount || previous.associatedTerminal !== item.associatedTerminal
                        || previous.workspacePath !== item.workspacePath || previous.workspaceId !== item.workspaceId
                        || previous.serviceIdentity !== item.serviceIdentity
                        || previous.lifecyclePurpose !== item.lifecyclePurpose || previous.serviceActivity !== item.serviceActivity
                        || previous.actionOperationId !== item.actionOperationId
                        || !sameRequesterAttribution(previous.attribution, item.attribution);
                }));
            if (factsChanged) {
                publishedFacts = { items, coverage };
                if (!disposed) for (const listener of factListeners) {
                    try { listener(inventory); } catch { /* Observation cannot change work custody. */ }
                }
            }
            const decisionChanged = !sameActivityDecision(priorDecision, decision);
            const logUnknownSources = decision.kind === 'unknown' ? unknownSources.join() : '';
            if (decisionChanged || logUnknownSources !== loggedUnknownSources) {
                loggedUnknownSources = logUnknownSources;
                // What keeps a computer from being stopped as unused is otherwise invisible.
                logger.infoFile('[managed-activity] Decision changed', logUnknownSources ? { ...decision, unknownSources } : decision);
            }
            if (decisionChanged) {
                priorDecision = decision;
                if (!disposed) for (const listener of listeners) {
                    try { listener(decision); } catch { /* Observation cannot change work custody. */ }
                }
            }
            if (!disposed && changeListeners.size > 0 && (factsChanged || decisionChanged)) {
                const changes: ManagedActivityChanges = {
                    ...(factsChanged ? { workSummaryChanged: true } : {}),
                    ...(decisionChanged ? { managedActivityChanged: true } : {}),
                };
                for (const listener of changeListeners) {
                    try { listener(changes); } catch { /* Observation cannot change work custody. */ }
                }
            }
            return inventory;
        });
        inFlight = { ownerEdge: observedEdge, allOwners, result: next };
        const release = () => { if (inFlight?.result === next) inFlight = null; };
        void next.then(release, release);
        return next;
    };
    return {
        read: scope => read(undefined, scope),
        readDecision: async () => projectManagedActivityDecision(await read()),
        getCurrentDecision: () => priorDecision === undefined || (priorDecision.kind === 'idle' && idleSince === undefined)
            ? { kind: 'unknown', reasons: ['coverage_unknown'] } : priorDecision,
        hasObservedWork: () => unsubscribe === null ? undefined : workObserved,
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        subscribeFacts(listener) {
            factListeners.add(listener);
            return () => { factListeners.delete(listener); forgetUnobservedFacts(); };
        },
        subscribeChanges(listener) {
            changeListeners.add(listener);
            return () => { changeListeners.delete(listener); forgetUnobservedFacts(); };
        },
        dispose() {
            disposed = true;
            for (const cleanup of unsubscribe ?? []) cleanup();
            listeners.clear();
            factListeners.clear();
            changeListeners.clear();
            forgetUnobservedFacts();
            producerObservations.clear();
            inFlight = null;
        },
    };
}
