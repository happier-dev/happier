import * as React from 'react';
import { createPluginUiResourceStore, pluginUiResourceReferenceKey, type PluginUiResourceClient, type PluginUiResourceEntry, type PluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import type { ResourceContent } from '@happier-dev/plugin-sdk/ui';
import type { PluginUiResourceProjection } from '@happier-dev/plugin-ui/hostApi';
import { projectTelemetryCaptureTrendDemandV1, readAllRetainedWorkbenchQueriesTarget } from '@happier-dev/protocol/daemon/machineServiceLogsResource';
import type { PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createPluginContextualResourceReadClient } from '@/components/plugins/surfaces/pluginSurfaceResourceRead';
import { createPluginContextualResourceWatchClient } from '@/components/plugins/surfaces/pluginSurfaceResourceWatch';
import { usesAdmittedHostResourceBaseline } from '@/components/plugins/surfaces/daemonResourceWatch';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { randomUUID } from '@/platform/randomUUID';

type MachineReference = Extract<PluginUiHostReadReferenceV1, { hostRead: 'machines.services.logs' | 'machines.services.list' | 'deployments.logs' | 'deployments.health.edge' | 'telemetry.capture' }>;
export type MachineResourceClientFactory = (target: Readonly<{ machineId: string; scope: ServerAccountScope }>) => PluginUiResourceClient;
type Projection<T> = PluginUiResourceProjection<T>;
type Snapshot<T> = Readonly<Omit<ReturnType<PluginUiResourceEntry['getSnapshot']>, 'value'> & { value?: T }>;
type Input<T> = Readonly<{ accountLifetime: ServerAccountScopeLifetime | null; reference: MachineReference | null;
    /** Credential lookup is pending; the current Account's admitted selection stays readable. */
    resolving?: boolean; active: boolean; follow: boolean; projection: Projection<T>;
    /** Keep a settled finite read observed while hidden, without retaining live demand. */
    retainSettledFinite?: boolean;
    /** A view that renders the previous page during refresh need not observe refresh-only changes. */
    retainPresentationDuringRefresh?: boolean;
    /** The answering Machine when the Action input names none: a capture, or a deployment platform's log. */
    targetMachineId?: string;
    /** Change when an existing live admission needs to be reacquired. */
    admissionKey?: string;
    initialSnapshot?: ResourceContent;
    createClient?: MachineResourceClientFactory }>;
type Read<T> = Snapshot<T> & Readonly<{
    readPending(): Snapshot<T>['pending'];
    refresh(): Promise<void>;
}>;
const noSubscribe = () => () => {};
const noSnapshot = () => null;
type RetainedResource = { store: PluginUiResourceStore; consumers: number };
const resources = new WeakMap<ServerAccountScopeLifetime, Map<string, RetainedResource>>();
function resourceKey(reference: MachineReference, targetMachineId: string | undefined, admissionKey?: string): string {
    const key = pluginUiResourceReferenceKey(reference, null);
    const machineKey = targetMachineId ? `${targetMachineId}\u0000${key}` : key;
    return admissionKey === undefined ? machineKey : `${machineKey}\u0000${admissionKey}`;
}

function canonicalizeMachineResourceReference(
    accountLifetime: ServerAccountScopeLifetime | null,
    reference: MachineReference | null,
): MachineReference | null {
    if (!accountLifetime || !reference || reference.hostRead === 'telemetry.capture') return reference;
    const lifetime = readServerAccountScopeOwnerLifetime(accountLifetime);
    if (reference.input.serverId === lifetime.scope.serverId
        || !areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, reference.input.serverId)) return reference;
    return { ...reference, input: { ...reference.input, serverId: lifetime.scope.serverId } } as MachineReference;
}

export function hasRetainedMachineServiceResource(
    accountLifetime: ServerAccountScopeLifetime | null,
    reference: MachineReference | null,
    targetMachineId?: string,
    admissionKey?: string,
): boolean {
    if (!accountLifetime || !reference) return false;
    const lifetime = readServerAccountScopeOwnerLifetime(accountLifetime);
    const canonical = canonicalizeMachineResourceReference(lifetime, reference) ?? reference;
    return resources.get(lifetime)?.has(resourceKey(canonical, targetMachineId, admissionKey)) === true;
}
const emptySnapshot = Object.freeze({ freshness: 'unknown' as const, pending: 'initial' as const,
    subscription: 'unsupported' as const });

type MachineBinding = Readonly<{
    accountLifetime: ServerAccountScopeLifetime; reference: MachineReference;
    targetMachineId?: string; admissionKey?: string; initialSnapshot?: ResourceContent; createClient?: MachineResourceClientFactory;
}>;

/** The existing Resource owner, usable by a mounted hook or the shared Environment controller. */
export function createMachineServiceResourceBinding<T>(input: MachineBinding & Readonly<{
    projection: Projection<T>;
    retainPresentationDuringRefresh?: boolean;
}>) {
    const { entry, retain } = createMachineServiceResourceEntry(input);
    let presented: Snapshot<T> | undefined;
    const selection = entry.select<T, Snapshot<T>>(input.projection, snapshot => {
        if (input.retainPresentationDuringRefresh && presented?.pending === 'idle' && presented.value !== undefined
            && snapshot.pending === 'refresh' && snapshot.value === presented.value && snapshot.digest === presented.digest
            && snapshot.error === presented.error && snapshot.subscription === presented.subscription) return presented;
        presented = snapshot;
        return snapshot;
    });
    return { retain, selection, readPending: () => entry.getSnapshot().pending };
}

export function createMachineServiceResourceEntry(input: MachineBinding) {
    const lifetime = readServerAccountScopeOwnerLifetime(input.accountLifetime);
    const reference = canonicalizeMachineResourceReference(lifetime, input.reference) ?? input.reference;
    const key = resourceKey(reference, input.targetMachineId, input.admissionKey);
    const capture = reference.hostRead === 'telemetry.capture';
    const machineId = (capture ? undefined : reference.input.machineId) ?? input.targetMachineId ?? null;
    const serverId = capture ? lifetime.scope.serverId : reference.input.serverId;
    let selected: Readonly<{ store: PluginUiResourceStore; entry: PluginUiResourceEntry }> | undefined;
    const readEntry = () => {
        const store = resources.get(lifetime)?.get(key)?.store;
        if (!store) { selected = undefined; return; }
        if (selected?.store !== store) selected = { store, entry: store.getEntry(reference) };
        return selected.entry;
    };
    const followsTrend = capture && projectTelemetryCaptureTrendDemandV1(reference) !== null;
    const producerSendsBaseline = followsTrend || (capture && readAllRetainedWorkbenchQueriesTarget(reference) !== null)
        || usesAdmittedHostResourceBaseline(reference.hostRead);
    // Construction happens during render. Only committed mounts and subscriptions
    // retain an Account store or register its retirement.
    const retain = () => {
        if (!lifetime.isCurrent() || !machineId) return () => {};
        let stores = resources.get(lifetime);
        if (!stores) { stores = new Map(); resources.set(lifetime, stores); }
        const registry = stores;
        let retained = registry.get(key);
        if (!retained) {
            const current = () => lifetime.isCurrent()
                && areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, serverId);
            const resource = { machineId, serverId,
                accountId: lifetime.scope.accountId, hostResource: reference };
            const watcher = createPluginContextualResourceWatchClient({ resource, isCurrent: current,
                subscriptionIdPrefix: `machine-service:${randomUUID()}` });
            const reader = createPluginContextualResourceReadClient({ resource, isCurrent: current });
            let initialSnapshot = input.initialSnapshot;
            const store: PluginUiResourceStore = createPluginUiResourceStore({ accountLifetime: {
                isCurrent: () => lifetime.isCurrent(),
                onRetire: cancel => lifetime.onRetire(() => {
                    registry.delete(key);
                    if (registry.size === 0) resources.delete(lifetime);
                    cancel();
                }),
            }, client: input.createClient?.({ machineId, scope: lifetime.scope }) ?? {
                ...reader,
                ...watcher,
                ...(input.initialSnapshot ? {
                    readResource(...options) {
                        // An explicit refresh or invalidation takes ownership of the baseline.
                        initialSnapshot = undefined;
                        return reader.readResource(...options);
                    },
                } : {}),
                ...(producerSendsBaseline || initialSnapshot ? {
                    skipInitialReadOnLiveWatch: true,
                    async watchResource(...options) {
                        const watch = await watcher.watchResource(...options);
                        const baseline = initialSnapshot;
                        initialSnapshot = undefined;
                        if (watch.initialSnapshot) return watch;
                        // Reuse a finite page only after the current watch admits exactly those bytes.
                        const snapshot = store.getEntry(reference).getSnapshot();
                        if (baseline && baseline.digest === watch.admittedDigest && snapshot.value === undefined
                            && snapshot.pending === 'initial' && snapshot.error === undefined) {
                            return { ...watch, initialSnapshot: baseline };
                        }
                        if (!producerSendsBaseline && snapshot.value !== undefined) return watch;
                        // A digest without locally admitted bytes still needs the finite read.
                        return { dispose: watch.dispose };
                    },
                } : {}),
            } });
            retained = { store, consumers: 0 };
            registry.set(key, retained);
        }
        const held = retained;
        held.consumers++;
        let released = false;
        return () => {
            if (released) return;
            released = true;
            if (--held.consumers !== 0) return;
            registry.delete(key);
            if (registry.size === 0) resources.delete(lifetime);
            held.store.dispose();
        };
    };
    function subscribe(listener: () => void, live: boolean, getSelection: () => Pick<PluginUiResourceEntry, 'subscribe'> | undefined) {
        const release = retain();
        const unsubscribe = getSelection()?.subscribe(listener, live);
        return () => { unsubscribe?.(); release(); };
    }
    const entry: PluginUiResourceEntry = {
        getSnapshot: () => readEntry()?.getSnapshot() ?? emptySnapshot,
        subscribe: (listener, live) => subscribe(listener, live, readEntry),
        async refresh(options) {
            const release = retain();
            try { return await readEntry()?.refresh(options) ?? emptySnapshot; }
            finally { release(); }
        },
        select(projection, selector) {
            const unobserved = selector(emptySnapshot);
            const select = (source: PluginUiResourceEntry) => source.select(projection, selector);
            let current: Readonly<{ source: PluginUiResourceEntry; selection: ReturnType<typeof select> }> | undefined;
            const getSelection = () => {
                const source = readEntry();
                if (!source) { current = undefined; return; }
                if (current?.source !== source) current = { source, selection: select(source) };
                return current.selection;
            };
            return {
                getSnapshot: () => getSelection()?.getSnapshot() ?? unobserved,
                subscribe: (listener, live) => subscribe(listener, live, getSelection),
                async refresh(options) { await getSelection()?.refresh(options); },
            };
        },
    };
    return { retain, entry };
}

/** One Account Resource binding shared by the native list and logs projections. */
export function useMachineServiceResource<T>(input: Input<T> & Readonly<{
    accountLifetime: ServerAccountScopeLifetime; reference: MachineReference;
}>): Read<T>;
export function useMachineServiceResource<T>(input: Input<T>): Read<T> | null;
export function useMachineServiceResource<T>(input: Input<T>): Read<T> | null {
    const ownerLifetime = input.accountLifetime ? readServerAccountScopeOwnerLifetime(input.accountLifetime) : null;
    const retainedLifetime = React.useRef<Readonly<{ key: string | null; lifetime: ServerAccountScopeLifetime }> | null>(null);
    const resolvingLifetime = !ownerLifetime && input.resolving && retainedLifetime.current?.lifetime.isCurrent()
        ? retainedLifetime.current.lifetime : null;
    const canonicalReference = React.useMemo(
        () => canonicalizeMachineResourceReference(ownerLifetime ?? resolvingLifetime, input.reference),
        [ownerLifetime, resolvingLifetime, input.reference],
    );
    const key = canonicalReference ? resourceKey(canonicalReference, input.targetMachineId, input.admissionKey) : null;
    const lifetime = ownerLifetime
        ?? (resolvingLifetime && retainedLifetime.current?.key === key ? resolvingLifetime : null);
    retainedLifetime.current = lifetime ? { key, lifetime } : null;
    const owner = React.useMemo(() => {
        if (!canonicalReference || !lifetime) return null;
        return createMachineServiceResourceBinding({ reference: canonicalReference, accountLifetime: lifetime, projection: input.projection,
            targetMachineId: input.targetMachineId, admissionKey: input.admissionKey, createClient: input.createClient,
            initialSnapshot: input.initialSnapshot, retainPresentationDuringRefresh: input.retainPresentationDuringRefresh });
    }, [lifetime, key, input.projection, input.targetMachineId, input.admissionKey, input.createClient, input.initialSnapshot,
        input.retainPresentationDuringRefresh]);
    // A mounted hidden view keeps its finite snapshot; replacing its live/static
    // subscription must not dispose the store beneath useSyncExternalStore.
    React.useEffect(() => owner?.retain(), [owner]);
    const observed = input.active || (input.retainSettledFinite === true && !input.follow
        && owner?.selection.getSnapshot().value !== undefined);
    const subscribe = React.useCallback((listener: () => void) => observed && owner
        ? owner.selection.subscribe(listener, input.follow) : noSubscribe(), [owner, observed, input.follow]);
    const snapshot = React.useSyncExternalStore(subscribe, owner?.selection.getSnapshot ?? noSnapshot,
        owner?.selection.getSnapshot ?? noSnapshot);
    const refresh = React.useCallback(() => input.active && owner ? owner.selection.refresh() : Promise.resolve(), [input.active, owner]);
    return owner && snapshot ? { ...snapshot, readPending: owner.readPending, refresh } : null;
}
