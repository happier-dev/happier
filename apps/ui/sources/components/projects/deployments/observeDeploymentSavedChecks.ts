import { readPrimaryDeploymentSavedCheckV1, type DeploymentSavedCheckObservationV1 } from '@happier-dev/deployments';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_DOMAIN_REMOVED_REASON_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { isWorkflowTriggerHealthSourceMemberV1, type WorkflowTriggerHealthSourceV1, type WorkflowTriggerHomeHealthCheckV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { healthResultCheckpointKey, readHealthResultProjectionsForSources } from '@happier-dev/plugins-machine-services/health-results';
import { createActivePluginAccountKvClient } from '@/sync/api/plugins/data/activePluginAccountKvClient';
import { registerActivePluginCollectionChangeWatch } from '@/sync/api/plugins/data/pluginCollectionChangeWatch';
import { ensureAddressedPluginAccountAvailability, readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { listWorkflowTriggerPage } from '@/sync/domains/workflows/workflowTriggerActions';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { readSharedEnvironmentSavedHealth, savedHealthReadFailure, type SavedHealthReadFailure } from './readEnvironmentSavedHealth';
import { projectServiceCheckDefinition, serviceCheckTitle } from './serviceCheckPresentation';

type Result = NonNullable<ReturnType<Awaited<ReturnType<typeof readHealthResultProjectionsForSources>>['get']>>;
type History = NonNullable<Result['projection']['checks'][number]['history']>;
type StatusProjection = Readonly<{
    members: Result['projection']['members'];
    checks: readonly Readonly<{ checkId: string; status: DeploymentSavedCheckObservationV1['status']; observedAt: number;
        addressRemoved?: true }>[];
}>;
type Source = WorkflowTriggerHealthSourceV1;
type HomeCheck = WorkflowTriggerHomeHealthCheckV1;
type SharedResult = Awaited<ReturnType<typeof readSharedEnvironmentSavedHealth>>;
type SharedRead = Readonly<{ kind: 'loading'; triggerCount?: number }>
    | Readonly<{ kind: 'ready'; value: SharedResult }>
    | (Readonly<{ kind: 'failed' }> & SavedHealthReadFailure);
type Demand = Readonly<{ definitions: boolean; shared?: true | 'observe' }>;
type Subscriber = (observation: DeploymentSavedCheckSnapshot) => void;
export type DeploymentSavedCheckSnapshot = Readonly<{
    pending: boolean;
    observations: readonly DeploymentSavedCheckObservationV1[];
    result: StatusProjection | undefined;
    /** Why the saved results couldn't be read. Without it, no result means that nothing was observed yet. */
    resultFailure?: unknown;
    shared?: SharedRead;
    primaryHistory?: Readonly<{ name: string; history: History | null }>;
    definitions: Readonly<{ status: 'loading' | 'ready' | 'failed'; sources: readonly Source[];
        /** Checks the Home runs. They carry their result: no computer keeps one. */
        homeChecks: readonly HomeCheck[]; failure?: unknown }>;
}>;
/** A failed read is distinct from an Environment with no saved Checks. */
export function savedChecksUnread(snapshot: DeploymentSavedCheckSnapshot): boolean {
    return snapshot.definitions.status === 'failed' || snapshot.resultFailure !== undefined;
}

const EMPTY = Object.freeze([]);
const owners = new WeakMap<ServerAccountScopeLifetime, ReturnType<typeof createOwner>>();

/** The latest result of one check of a running source, and when it was observed. */
export function observedSavedCheck(result: StatusProjection | undefined, source: Source, checkId: string) {
    if (!result?.members.some(member => isWorkflowTriggerHealthSourceMemberV1(source, member))) return null;
    return result.checks.find(check => check.checkId === checkId) ?? null;
}

/** The Home's latest result of a check it runs, while the check is on. */
export function observedHomeCheck({ enabled, result }: HomeCheck, checkId: string): StatusProjection['checks'][number] | null {
    return enabled && result ? { checkId, ...result } : null;
}

function createOwner(lifetime: ServerAccountScopeLifetime) {
    const controller = new AbortController();
    const signal = controller.signal;
    const reader = readPluginAccountAvailability(lifetime.scope);
    const kv = createActivePluginAccountKvClient({ accountLifetime: lifetime, pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1,
        readAvailability: () => readPluginAccountAvailability(lifetime.scope), signal });
    let kvTail: Promise<void> = Promise.resolve();
    const sharedKv: typeof kv = {
        ...kv,
        transaction(operation, options) {
            const run = async () => {
                const capability = readPluginAccountAvailability(lifetime.scope).readCurrentAccountKvCapability?.({ pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 });
                if (capability && capability.kind !== 'available') {
                    await ensureAddressedPluginAccountAvailability(lifetime, HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, { signal });
                }
                return kv.transaction(operation, options);
            };
            const result = kvTail.then(run, run);
            kvTail = result.then(() => undefined, () => undefined);
            return result;
        },
    };
    const targets = new Map<string, {
        environmentId: string;
        subscribers: Map<Subscriber, boolean>;
        stopWatch: () => void;
        definitionsRead: Promise<void> | undefined;
        memberBasis: Result['projection']['members'] | undefined;
        snapshot: DeploymentSavedCheckSnapshot;
    }>();
    const checkpointWatches = new Map<string, {
        listeners: Set<() => void>;
        watch: { dispose(): void };
    }>();
    let externalBorrowers = 0;
    function subscribeCheckpoint(sourceId: string, listener: () => void): () => void {
        let entry = checkpointWatches.get(sourceId);
        if (!entry) {
            const listeners = new Set<() => void>();
            entry = {
                listeners,
                watch: registerActivePluginCollectionChangeWatch({
                    pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1,
                    lifetime,
                    kvKey: healthResultCheckpointKey(sourceId),
                    onInvalidated: () => {
                        for (const notify of [...listeners]) notify();
                    },
                }),
            };
            checkpointWatches.set(sourceId, entry);
        }
        entry.listeners.add(listener);
        return () => {
            const current = checkpointWatches.get(sourceId);
            if (!current) return;
            current.listeners.delete(listener);
            if (current.listeners.size === 0) {
                current.watch.dispose();
                checkpointWatches.delete(sourceId);
            }
        };
    }
    type Target = NonNullable<ReturnType<typeof targets.get>>;
    const sharedTargets = new Map<string | null, {
        environmentId: string | null;
        subscribers: Map<Subscriber, boolean>;
        snapshot: DeploymentSavedCheckSnapshot;
        inFlight?: Promise<void>;
        refreshPending?: boolean;
    }>();
    type SharedTarget = NonNullable<ReturnType<typeof sharedTargets.get>>;
    const isIdle = () => targets.size === 0 && sharedTargets.size === 0
        && checkpointWatches.size === 0 && externalBorrowers === 0;
    const dirty = new Set<string>();
    const pendingDefinitions = new Set<string>();
    let queued = false;
    let definitionsQueued = false;
    let reading = false;
    let storageUnavailable = false;

    function mark(sourceId: string) {
        dirty.add(sourceId);
        if (reading || queued || signal.aborted) return;
        queued = true;
        queueMicrotask(() => { queued = false; void refresh(); });
    }
    function queueDefinitions(sourceId: string) {
        pendingDefinitions.add(sourceId);
        if (definitionsQueued || signal.aborted) return;
        definitionsQueued = true;
        queueMicrotask(() => {
            definitionsQueued = false;
            if (signal.aborted || pendingDefinitions.size === 0) {
                pendingDefinitions.clear();
                return;
            }
            const entries: Array<readonly [string, Target]> = [];
            for (const id of pendingDefinitions) {
                const target = targets.get(id);
                if (target && target.snapshot.definitions.status !== 'ready') entries.push([id, target]);
            }
            pendingDefinitions.clear();
            if (entries.length > 0) void readDefinitionsBatch(entries);
        });
    }
    function publish(target: Target, snapshot: DeploymentSavedCheckSnapshot) {
        const next = retainDeep(target.snapshot, snapshot);
        if (target.snapshot === next) return;
        target.snapshot = next;
        for (const subscriber of target.subscribers.keys()) subscriber(target.snapshot);
    }
    function readDefinitionsBatch(entries: readonly (readonly [string, Target])[]): Promise<void> {
        const inFlight: Promise<void>[] = [];
        const toFetch: (readonly [string, Target])[] = [];
        for (const entry of entries) {
            const [, target] = entry;
            if (target.definitionsRead) inFlight.push(target.definitionsRead);
            else toFetch.push(entry);
        }
        if (toFetch.length === 0) return Promise.all(inFlight).then(() => undefined);
        const healthSource = toFetch.length === 1
            ? { environmentId: toFetch[0]![1].environmentId }
            : { environmentIds: toFetch.map(([, target]) => target.environmentId) };
        const pending = listWorkflowTriggerPage({ healthSource }, { accountLifetime: lifetime, signal }).then(page => {
            if (signal.aborted) return;
            const allSources = page.healthSources ?? EMPTY;
            const homeChecks = ({ environmentId }: Target) => (page.homeHealthChecks ?? EMPTY).filter(({ source: { subject } }) =>
                subject.kind === 'environment' && subject.environmentId === environmentId);
            if (toFetch.length === 1) {
                const [id, target] = toFetch[0]!;
                if (targets.get(id) === target) {
                    publish(target, { ...target.snapshot, definitions: { status: 'ready', sources: allSources, homeChecks: homeChecks(target) } });
                }
                return;
            }
            const byEnvironment = new Map<string, Source[]>();
            for (const source of allSources) {
                const { subject } = source.source;
                if (subject.kind !== 'environment') continue;
                let list = byEnvironment.get(subject.environmentId);
                if (!list) {
                    list = [];
                    byEnvironment.set(subject.environmentId, list);
                }
                list.push(source);
            }
            for (const [id, target] of toFetch) {
                if (targets.get(id) === target) {
                    publish(target, { ...target.snapshot, definitions: { status: 'ready', sources: byEnvironment.get(target.environmentId) ?? EMPTY,
                        homeChecks: homeChecks(target) } });
                }
            }
        }, failure => {
            if (signal.aborted) return;
            for (const [id, target] of toFetch) {
                if (targets.get(id) === target) {
                    publish(target, { ...target.snapshot, definitions: { status: 'failed', sources: EMPTY, homeChecks: EMPTY, failure } });
                }
            }
        }).finally(() => {
            for (const [, target] of toFetch) {
                if (target.definitionsRead === pending) target.definitionsRead = undefined;
            }
        });
        for (const [, target] of toFetch) target.definitionsRead = pending;
        return inFlight.length > 0 ? Promise.all([...inFlight, pending]).then(() => undefined) : pending;
    }
    function readDefinitions(id: string, target: Target) {
        return readDefinitionsBatch([[id, target]]);
    }
    function observationsOf(id: string, { environmentId }: Target, { automationId, triggerId, source }: Pick<Source, 'automationId' | 'triggerId' | 'source'>,
        observed: (checkId: string) => ReturnType<typeof observedSavedCheck>): DeploymentSavedCheckObservationV1[] {
        return source.checks.flatMap(check => {
            const status = observed(check.checkId)?.status;
            return status ? [{ environmentId, sourceInstanceId: id, automationId, triggerId, checkId: check.checkId,
                name: serviceCheckTitle(projectServiceCheckDefinition(source, check)).title, status }] : [];
        });
    }
    function homeObservations(id: string, target: Target) {
        return target.snapshot.definitions.homeChecks.flatMap(home =>
            observationsOf(id, target, home, checkId => observedHomeCheck(home, checkId)));
    }
    async function refresh() {
        if (signal.aborted || reading) return;
        reading = true;
        try {
            while (dirty.size > 0 && !signal.aborted) {
                const selected = [...dirty].flatMap(id => {
                    const target = targets.get(id);
                    return target ? [[id, target] as const] : [];
                });
                dirty.clear();
                if (selected.length === 0) break;
                let results: Awaited<ReturnType<typeof readHealthResultProjectionsForSources>>;
                try {
                    results = await readHealthResultProjectionsForSources(sharedKv, selected.map(([id]) => id), signal);
                    storageUnavailable = false;
                } catch (failure) {
                    storageUnavailable = true;
                    // Only the definitions tell unread results from an Environment that has no check.
                    const unknown = selected.filter(([id, target]) => !signal.aborted && targets.get(id) === target
                        && target.snapshot.definitions.status === 'loading');
                    if (unknown.length > 0) await readDefinitionsBatch(unknown);
                    for (const [id, target] of selected) {
                        if (signal.aborted || targets.get(id) !== target) continue;
                        const { status, sources } = target.snapshot.definitions;
                        publish(target, { ...target.snapshot, pending: false, observations: homeObservations(id, target), result: undefined, primaryHistory: undefined,
                            resultFailure: status === 'ready' && sources.length === 0 ? undefined : failure });
                    }
                    continue;
                }
                const entries: Array<{ id: string; target: Target; result?: Result; basis?: Result['projection']['members'] }> = [];
                for (const [id, target] of selected) {
                    if (signal.aborted || targets.get(id) !== target || dirty.has(id)) continue;
                    const result = results.get(id);
                    // A checkpoint's subject can be absent on older rows. Its exact storage key and
                    // current admitted definition still prove scope, so those rows need no backfill.
                    const inScope = result && (!result.source || result.source.sourceInstanceId === id
                        && result.source.subject.kind === 'environment' && result.source.subject.environmentId === target.environmentId);
                    // Without a computer's result, the definitions still say what the Home checks here.
                    entries.push(inScope ? { id, target, result, basis: retainDeep(target.memberBasis, result.projection.members) } : { id, target });
                }
                const pendingReads = entries.flatMap(({ target }) => target.definitionsRead ? [target.definitionsRead] : []);
                if (pendingReads.length > 0) await Promise.all(pendingReads);
                const needingDefinitions = entries
                    .filter(({ id, target, basis }) =>
                        !signal.aborted && targets.get(id) === target && !dirty.has(id)
                        && (target.snapshot.definitions.status !== 'ready' || (basis && target.memberBasis && basis !== target.memberBasis)))
                    .map(({ id, target }) => [id, target] as const);
                if (needingDefinitions.length > 0) await readDefinitionsBatch(needingDefinitions);
                for (const { id, target, result, basis } of entries) {
                    if (!lifetime.isCurrent() || signal.aborted || targets.get(id) !== target || dirty.has(id)) continue;
                    if (!result || !basis) {
                        publish(target, { ...target.snapshot, pending: false, observations: homeObservations(id, target), result: undefined,
                            primaryHistory: undefined, resultFailure: undefined });
                        continue;
                    }
                    target.memberBasis = basis;
                    const statusProjection = { members: basis,
                        checks: result.projection.checks.map(({ checkId, result }) => ({ checkId, status: result.status, observedAt: result.observedAt,
                            ...(result.cause?.reason === HEALTH_CHECK_DOMAIN_REMOVED_REASON_V1 ? { addressRemoved: true as const } : {}) })) };
                    const observations = target.snapshot.definitions.sources.flatMap(source =>
                        source.sourceInstanceId !== id || source.source.subject.kind !== 'environment'
                            || source.source.subject.environmentId !== target.environmentId ? []
                            : observationsOf(id, target, source, checkId => observedSavedCheck(statusProjection, source, checkId)));
                    // Only a computer's results keep a history.
                    const primary = readPrimaryDeploymentSavedCheckV1(observations);
                    const history = primary ? result.projection.checks.find(check => check.checkId === primary.checkId)?.history : undefined;
                    publish(target, { ...target.snapshot, pending: false, observations: [...observations, ...homeObservations(id, target)],
                        result: statusProjection, resultFailure: undefined,
                        primaryHistory: primary ? { name: primary.name, history: history ?? null } : undefined });
                }
            }
        } finally { reading = false; }
    }
    function refreshShared(key: string | null, target: SharedTarget) {
        if (!lifetime.isCurrent() || signal.aborted || sharedTargets.get(key) !== target
            || ![...target.subscribers.values()].some(Boolean)) return;
        if (target.inFlight) {
            target.refreshPending = true;
            return;
        }
        const publishShared = (shared: SharedRead, pending = shared.kind === 'loading') => {
            if (!lifetime.isCurrent() || signal.aborted || sharedTargets.get(key) !== target) return;
            const next = retainDeep(target.snapshot, { ...target.snapshot, pending, shared });
            if (next === target.snapshot) return;
            target.snapshot = next;
            for (const subscriber of target.subscribers.keys()) subscriber(next);
        };
        const previous = target.snapshot.shared;
        target.inFlight = readSharedEnvironmentSavedHealth(lifetime, target.environmentId, signal, triggerCount => {
            if (previous?.kind !== 'ready') publishShared({ kind: 'loading', triggerCount });
        }).then(value => {
            publishShared({ kind: 'ready', value });
        }, error => {
            publishShared({ kind: 'failed', ...savedHealthReadFailure(error) });
        }).finally(() => {
            target.inFlight = undefined;
            if (target.refreshPending) {
                target.refreshPending = false;
                refreshShared(key, target);
            }
        });
        publishShared(previous?.kind === 'ready' ? previous : { kind: 'loading' }, true);
    }

    function subscribeShared(environmentId: string | null, subscriber: Subscriber, active: boolean) {
        const key = environmentId;
        let target = sharedTargets.get(key);
        if (!target) {
            target = { environmentId, subscribers: new Map(),
                snapshot: { pending: false, observations: EMPTY, result: undefined,
                    definitions: { status: 'loading', sources: EMPTY, homeChecks: EMPTY } } };
            sharedTargets.set(key, target);
        }
        const demand = target;
        const alreadyDemanded = [...demand.subscribers.values()].some(Boolean);
        demand.subscribers.set(subscriber, active);
        subscriber(demand.snapshot);
        if (active && !alreadyDemanded && !demand.inFlight) refreshShared(key, demand);
        return {
            retry() { refreshShared(key, demand); },
            unsubscribe() {
                demand.subscribers.delete(subscriber);
                if (demand.subscribers.size === 0 && sharedTargets.get(key) === demand) sharedTargets.delete(key);
                return isIdle();
            },
        };
    }

    const stopDefinitionChanges = subscribeHomeAccountChange(event => {
        // Shared watcher checkpoints are outside this member's Account feed.
        // Recover demanded reads after reconnect or a Home snapshot repair.
        if (event.source === 'connected' || event.source === 'snapshot') {
            for (const [key, target] of sharedTargets) refreshShared(key, target);
        }
        if (event.entityIds !== undefined && event.workflowTriggersAffect === false) return;
        const environments = event.deploymentSavedCheckEnvironmentIds;
        const candidates = environments === undefined ? [...targets.entries()] : environments.flatMap(environmentId => {
            const id = createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId });
            const target = targets.get(id);
            return target ? [[id, target] as const] : [];
        });
        // A retained result can outlive its Automation, and a first check has no result yet: read what is saved again.
        if (candidates.length === 0) return;
        void Promise.all(candidates.map(([, target]) => target.definitionsRead ?? Promise.resolve())).then(() => {
            if (signal.aborted) return;
            const current = candidates.filter(([id, target]) => targets.get(id) === target);
            if (current.length === 0) return;
            void readDefinitionsBatch(current).then(() => {
                for (const [id] of current) mark(id);
            });
        });
    }, { serverIds: [lifetime.scope.serverId],
        reconnect: { readNotCurrent: () => [...sharedTargets.values()].some(target => [...target.subscribers.values()].some(Boolean))
            || [...targets.values()].some(target => savedChecksUnread(target.snapshot)) } });
    const stopAvailability = reader.subscribe(() => {
        if (storageUnavailable) for (const id of targets.keys()) mark(id);
    }, HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1);
    const retirement = lifetime.onRetire(() => dispose());

    function dispose() {
        controller.abort();
        stopDefinitionChanges();
        stopAvailability();
        for (const target of targets.values()) target.stopWatch();
        for (const entry of checkpointWatches.values()) entry.watch.dispose();
        checkpointWatches.clear();
        targets.clear();
        sharedTargets.clear();
        dirty.clear();
        pendingDefinitions.clear();
    }
    return {
        borrow() {
            externalBorrowers += 1;
            let released = false;
            return {
                kv: sharedKv,
                subscribeCheckpoint,
                release() {
                    if (released) return false;
                    released = true;
                    externalBorrowers = Math.max(0, externalBorrowers - 1);
                    return isIdle();
                },
            };
        },
        subscribe(environmentId: string | null, subscriber: Subscriber, options: Demand) {
            if (options.shared) return subscribeShared(environmentId, subscriber, options.shared === true);
            if (environmentId === null) throw new Error('An Account saved-check read requires an Environment');
            const readSavedDefinitions = options.definitions;
            const id = createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId });
            let target = targets.get(id);
            if (!target) {
                target = { environmentId, subscribers: new Map(), definitionsRead: undefined, memberBasis: undefined,
                    snapshot: { pending: true, observations: EMPTY, result: undefined, definitions: { status: 'loading', sources: EMPTY, homeChecks: EMPTY } },
                    stopWatch: subscribeCheckpoint(id, () => mark(id)) };
                targets.set(id, target);
                mark(id);
            }
            target.subscribers.set(subscriber, readSavedDefinitions);
            subscriber(target.snapshot);
            if (readSavedDefinitions && target.snapshot.definitions.status !== 'ready') queueDefinitions(id);
            return {
                retry() {
                    if (signal.aborted || targets.get(id) !== target) return;
                    void readDefinitions(id, target).then(() => mark(id));
                },
                unsubscribe() {
                    const current = targets.get(id);
                    if (!current) return isIdle();
                    current.subscribers.delete(subscriber);
                    if (current.subscribers.size === 0) {
                        current.stopWatch();
                        targets.delete(id);
                        dirty.delete(id);
                        pendingDefinitions.delete(id);
                    }
                    return isIdle();
                },
            };
        },
        dispose() { retirement.dispose(); dispose(); },
    };
}

/** Shares the Account owner's single KV client and per-source checkpoint watches. */
export function borrowDeploymentHealthCheckOwner(lifetime: ServerAccountScopeLifetime) {
    const ownerLifetime = readServerAccountScopeOwnerLifetime(lifetime);
    if (!ownerLifetime.isCurrent()) return null;
    const owner = owners.get(ownerLifetime) ?? createOwner(ownerLifetime);
    owners.set(ownerLifetime, owner);
    const lease = owner.borrow();
    return {
        kv: lease.kv,
        subscribeCheckpoint: lease.subscribeCheckpoint,
        dispose() {
            if (lease.release()) {
                owner.dispose();
                owners.delete(ownerLifetime);
            }
        },
    };
}

/** One demanded read from this Account. Shared reads accept null to discover across the Home. */
export function observeDeploymentSavedChecks(lifetime: ServerAccountScopeLifetime, environmentId: string | null,
    subscriber: Subscriber, options: Demand = { definitions: false }) {
    const ownerLifetime = readServerAccountScopeOwnerLifetime(lifetime);
    if (!ownerLifetime.isCurrent()) return { dispose() {}, retry() {} };
    const owner = owners.get(ownerLifetime) ?? createOwner(ownerLifetime);
    owners.set(ownerLifetime, owner);
    const { unsubscribe, retry } = owner.subscribe(environmentId, subscriber, options);
    return { retry, dispose() {
        if (unsubscribe()) {
            owner.dispose();
            owners.delete(ownerLifetime);
        }
    } };
}
