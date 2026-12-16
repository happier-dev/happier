import type { DeploymentSavedCheckObservationV1 } from '@happier-dev/deployments';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { isWorkflowTriggerHealthSourceMemberV1, type WorkflowTriggerHealthSourceV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { healthResultCheckpointKey, readHealthResultProjectionsForSources } from '@happier-dev/plugins-machine-services/health-results';
import { createActivePluginAccountKvClient } from '@/sync/api/plugins/data/activePluginAccountKvClient';
import { registerActivePluginCollectionChangeWatch } from '@/sync/api/plugins/data/pluginCollectionChangeWatch';
import { ensureAddressedPluginAccountAvailability, readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { listWorkflowTriggerPage } from '@/sync/domains/workflows/workflowTriggerActions';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { projectServiceCheckDefinition, serviceCheckTitle } from './serviceCheckPresentation';

type Result = NonNullable<ReturnType<Awaited<ReturnType<typeof readHealthResultProjectionsForSources>>['get']>>;
type StatusProjection = Readonly<{
    members: Result['projection']['members'];
    checks: readonly Readonly<{ checkId: string; status: DeploymentSavedCheckObservationV1['status'] }>[];
}>;
type Source = WorkflowTriggerHealthSourceV1;
type Subscriber = (observation: DeploymentSavedCheckSnapshot) => void;
export type DeploymentSavedCheckSnapshot = Readonly<{
    pending: boolean;
    observations: readonly DeploymentSavedCheckObservationV1[];
    result: StatusProjection | undefined;
    definitions: Readonly<{ status: 'loading' | 'ready' | 'failed'; sources: readonly Source[]; failure?: unknown }>;
}>;
const EMPTY = Object.freeze([]);
const owners = new WeakMap<ServerAccountScopeLifetime, ReturnType<typeof createOwner>>();

export function observedSavedCheckStatus(result: StatusProjection | undefined, source: Source, checkId: string) {
    if (!result?.members.some(member => isWorkflowTriggerHealthSourceMemberV1(source, member))) return null;
    return result.checks.find(check => check.checkId === checkId)?.status ?? null;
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
            const run = () => kv.transaction(operation, options);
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
    const isIdle = () => targets.size === 0 && checkpointWatches.size === 0 && externalBorrowers === 0;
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
            : { sourceInstanceIds: toFetch.map(([id]) => id) };
        const pending = listWorkflowTriggerPage({ healthSource }, { accountLifetime: lifetime, signal }).then(page => {
            if (signal.aborted) return;
            const allSources = page.healthSources ?? EMPTY;
            if (toFetch.length === 1) {
                const [id, target] = toFetch[0]!;
                if (targets.get(id) === target) {
                    publish(target, { ...target.snapshot, definitions: { status: 'ready', sources: allSources } });
                }
                return;
            }
            const bySource = new Map<string, Source[]>();
            for (const source of allSources) {
                let list = bySource.get(source.sourceInstanceId);
                if (!list) {
                    list = [];
                    bySource.set(source.sourceInstanceId, list);
                }
                list.push(source);
            }
            for (const [id, target] of toFetch) {
                if (targets.get(id) === target) {
                    publish(target, { ...target.snapshot, definitions: { status: 'ready', sources: bySource.get(id) ?? EMPTY } });
                }
            }
        }, failure => {
            if (signal.aborted) return;
            for (const [id, target] of toFetch) {
                if (targets.get(id) === target) {
                    publish(target, { ...target.snapshot, definitions: { status: 'failed', sources: EMPTY, failure } });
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
                    const kvCapability = readPluginAccountAvailability(lifetime.scope)
                        .readCurrentAccountKvCapability?.({ pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 });
                    if (kvCapability && kvCapability.kind !== 'available') {
                        await ensureAddressedPluginAccountAvailability(lifetime, HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1);
                        if (signal.aborted) break;
                    }
                    results = await readHealthResultProjectionsForSources(sharedKv, selected.map(([id]) => id), signal);
                    storageUnavailable = false;
                } catch {
                    storageUnavailable = true;
                    for (const [id, target] of selected) {
                        if (signal.aborted || targets.get(id) !== target) continue;
                        publish(target, { ...target.snapshot, pending: false, observations: EMPTY, result: undefined });
                    }
                    continue;
                }
                const inScopeEntries: Array<{ id: string; target: Target; result: Result; basis: Result['projection']['members'] }> = [];
                for (const [id, target] of selected) {
                    if (signal.aborted || targets.get(id) !== target || dirty.has(id)) continue;
                    const result = results.get(id);
                    // A checkpoint's subject can be absent on older rows. Its exact storage key and
                    // current admitted definition still prove scope, so those rows need no backfill.
                    const inScope = result && (!result.source || result.source.sourceInstanceId === id
                        && result.source.subject.kind === 'environment' && result.source.subject.environmentId === target.environmentId);
                    if (!inScope) {
                        publish(target, { ...target.snapshot, pending: false, observations: EMPTY, result: undefined });
                        continue;
                    }
                    inScopeEntries.push({ id, target, result, basis: retainDeep(target.memberBasis, result.projection.members) });
                }
                const pendingReads = inScopeEntries.flatMap(({ target }) => target.definitionsRead ? [target.definitionsRead] : []);
                if (pendingReads.length > 0) await Promise.all(pendingReads);
                const needingDefinitions = inScopeEntries
                    .filter(({ id, target, basis }) =>
                        !signal.aborted && targets.get(id) === target && !dirty.has(id)
                        && (target.snapshot.definitions.status !== 'ready' || (target.memberBasis && basis !== target.memberBasis)))
                    .map(({ id, target }) => [id, target] as const);
                if (needingDefinitions.length > 0) await readDefinitionsBatch(needingDefinitions);
                for (const { id, target, result, basis } of inScopeEntries) {
                    if (!lifetime.isCurrent() || signal.aborted || targets.get(id) !== target || dirty.has(id)) continue;
                    target.memberBasis = basis;
                    const statusProjection = { members: basis,
                        checks: result.projection.checks.map(({ checkId, result }) => ({ checkId, status: result.status })) };
                    const observations = target.snapshot.definitions.sources.flatMap(source => {
                        if (source.sourceInstanceId !== id || source.source.subject.kind !== 'environment'
                            || source.source.subject.environmentId !== target.environmentId) return [];
                        return source.source.checks.flatMap(check => {
                            const status = observedSavedCheckStatus(statusProjection, source, check.checkId);
                            if (!status) return [];
                            const definition = projectServiceCheckDefinition(source.source, check);
                            return [{ environmentId: target.environmentId, sourceInstanceId: id,
                                automationId: source.automationId, triggerId: source.triggerId, checkId: check.checkId,
                                name: serviceCheckTitle(definition).title, status }];
                        });
                    });
                    publish(target, { ...target.snapshot, pending: false, observations, result: statusProjection });
                }
            }
        } finally { reading = false; }
    }
    const stopDefinitionChanges = subscribeHomeAccountChange(event => {
        if (event.entityIds !== undefined && event.workflowTriggersAffect === false) return;
        const environments = event.deploymentSavedCheckEnvironmentIds;
        const candidates = environments === undefined ? [...targets.entries()] : environments.flatMap(environmentId => {
            const id = createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId });
            const target = targets.get(id);
            return target ? [[id, target] as const] : [];
        });
        // A retained result can outlive its Automation. Renew the exact admission on source changes.
        const affected = candidates.filter(([, target]) =>
            Boolean(target.snapshot.result) || [...target.subscribers.values()].some(Boolean));
        if (affected.length === 0) return;
        void Promise.all(affected.map(([, target]) => target.definitionsRead ?? Promise.resolve())).then(() => {
            if (signal.aborted) return;
            const current = affected.filter(([id, target]) => targets.get(id) === target);
            if (current.length === 0) return;
            void readDefinitionsBatch(current).then(() => {
                for (const [id] of current) mark(id);
            });
        });
    }, { serverIds: [lifetime.scope.serverId],
        reconnect: { readNotCurrent: () => [...targets.values()].some(target => target.snapshot.definitions.status === 'failed') } });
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
        subscribe(environmentId: string, subscriber: Subscriber, readSavedDefinitions: boolean) {
            const id = createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId });
            let target = targets.get(id);
            if (!target) {
                target = { environmentId, subscribers: new Map(), definitionsRead: undefined, memberBasis: undefined,
                    snapshot: { pending: true, observations: EMPTY, result: undefined, definitions: { status: 'loading', sources: EMPTY } },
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

/** One demanded Account read for the exact sources, shared by list, detail and Settings. */
export function observeDeploymentSavedChecks(lifetime: ServerAccountScopeLifetime, environmentId: string,
    subscriber: Subscriber, options?: Readonly<{ definitions: boolean }>) {
    const ownerLifetime = readServerAccountScopeOwnerLifetime(lifetime);
    if (!ownerLifetime.isCurrent()) return { dispose() {}, retry() {} };
    const owner = owners.get(ownerLifetime) ?? createOwner(ownerLifetime);
    owners.set(ownerLifetime, owner);
    const { unsubscribe, retry } = owner.subscribe(environmentId, subscriber, options?.definitions === true);
    return { retry, dispose() {
        if (unsubscribe()) {
            owner.dispose();
            owners.delete(ownerLifetime);
        }
    } };
}
