import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
    loadBundledPluginUiArtifacts,
    markBundledPluginUiArtifactsConsumerLoaded,
    peekLoadedBundledPluginUiArtifacts,
} from './bundledPluginUiArtifactsLoader';

markBundledPluginUiArtifactsConsumerLoaded();

import { MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1 } from '@happier-dev/protocol/changes';
import type { PluginMachineMaterializationV1 } from '@happier-dev/protocol/plugins/availability';
import type { PluginAvailabilityResponseFailure } from './responseFailure';
import { createActivePluginAccountAvailabilityProjectionHydrator } from '@/sync/api/plugins/availability/pluginAvailabilityProjection';

import {
    getInstalledPluginReactNativeBundleCache,
} from '@/components/plugins/reactNative/bundleCache';
import {
    captureActiveServerAccountScopeLifetime,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import {
    areServerAccountScopesEqual,
    type ServerAccountScope,
    type ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import {
    captureServerCredentialAccountScopeLifetime, readCurrentServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope,
} from '@/sync/domains/scope/serverCredentialAccountScope';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';
import {
    forgetPluginUiProjectionAdmissionSnapshots,
} from '@/sync/domains/plugins/ui/projectionWarmCache';
import { forgetDaemonProjectionSectionStore } from '@/sync/ops/machineProjectionSectionStore';
import type { PluginAccountAvailabilityInitialFailure } from './initialReadiness';
import { registerPluginAccountAvailabilityCursorReader } from './availabilityCursor';
import { refreshPluginAccountAvailabilityProjection } from './refreshProjection';

import {
    createPluginAccountAvailabilityReaderStore,
    projectPluginAccountAvailabilityMaterializationIdentity,
    type PluginAccountInstalledPluginsAdmission,
    type PluginAccountAvailabilityReader,
    type PluginAccountAvailabilityReleaseClassificationV1,
    type PluginAccountAvailabilitySnapshot,
    type PluginAccountAvailabilityStoredProjection,
    type PluginAccountUiProjectionInputs,
} from './reader';

/** Loads the generated bundled plugin UI declaration inventory chunk on demand before Account Availability publishes. */
export async function ensureBundledPluginUiDeclarationsLoaded() {
    const mod = await loadBundledPluginUiArtifacts();
    if (!mod.BUNDLED_PLUGIN_UI_APP_DECLARATIONS) {
        throw new Error('Bundled Plugin UI declarations are not prepared');
    }
    return mod.BUNDLED_PLUGIN_UI_APP_DECLARATIONS;
}

function readHostBundledUi() {
    const declarations = peekLoadedBundledPluginUiArtifacts()?.BUNDLED_PLUGIN_UI_APP_DECLARATIONS;
    if (!declarations) throw new Error('Bundled Plugin UI declarations are not prepared');
    return declarations;
}

const readerStore = createPluginAccountAvailabilityReaderStore({
    loadExactMaterializations: async (scope, pluginId, signal) => {
        const { sync } = await import('@/sync/sync');
        return sync.readExactPluginMaterializations(scope, pluginId, signal);
    },
    loadDeclarationBodies: async (scope, pluginId, digests) => {
        if (!currentProjectionLifetime(scope)) return [];
        const { sync } = await import('@/sync/sync');
        return await sync.readPluginAccountDeclarationBodies(pluginId, digests);
    },
    loadPluginAvailability: async (scope, pluginId) => {
        const lifetime = currentProjectionLifetime(scope);
        if (!lifetime) return;
        const { sync } = await import('@/sync/sync');
        await sync.ensureNamedPluginAccountAvailability(lifetime, pluginId);
    },
    loadEventDeclarationIntent: async (scope, pluginId) => {
        if (!currentProjectionLifetime(scope)) return null;
        const { sync } = await import('@/sync/sync');
        return sync.readPluginEventDeclarationIntent(scope, pluginId);
    },
    loadHostBundledUi: readHostBundledUi,
});

function createAddressedAvailability(lifetime: ServerAccountScopeLifetime) {
    const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({}, lifetime);
    const store = createPluginAccountAvailabilityReaderStore({
        loadExactMaterializations: hydrator.readExactMaterializations,
        loadDeclarationBodies: (_scope, pluginId, digests) => hydrator.readDeclarationBodies(pluginId, digests),
        loadEventDeclarationIntent: hydrator.readEventDeclarationIntent,
        loadPluginAvailability: (_scope, pluginId) => ensure([pluginId]),
        loadHostBundledUi: readHostBundledUi,
    });
    // The hydrator supersedes overlapping acquisitions. Serialize distinct named
    // demands on this credential; already hydrated names incur no additional read.
    let tail = Promise.resolve();
    const presentations = new Set<Readonly<{ pluginIds?: readonly string[] }>>();
    let stopChanges: (() => void) | null = null;
    const isPresented = (pluginId: string) => [...presentations].some(reader =>
        reader.pluginIds === undefined || reader.pluginIds.includes(pluginId));
    function ensure(pluginIds?: readonly string[], unobserved = false) {
        // Only a mounted reader receives AccountChange. What nobody observed
        // may have changed meanwhile and is read again, even from a kept census.
        const stalePluginIds = unobserved ? pluginIds?.filter(pluginId => !isPresented(pluginId)) : undefined;
        const attempt = tail.then(async () => {
            if (!lifetime.isCurrent()) return;
            if (stalePluginIds?.length) hydrator.requestPlugins(stalePluginIds);
            else if (unobserved && !pluginIds) hydrator.requireFullRefresh();
            await refreshPluginAccountAvailabilityProjection(hydrator, pluginIds ? { pluginIds } : {}, {
                canMerge: (scope) => hasCompletePluginAccountAvailabilityProjection(store.getSnapshot(), scope),
                apply: (projection) => {
                    if (lifetime.isCurrent()) store.replace({ ...projection, initialFailure: projection.terminalFailure });
                },
                fail: (failure) => { if (lifetime.isCurrent()) store.fail(failure); },
            });
        });
        tail = attempt.catch(() => undefined);
        return attempt;
    }
    const censusPresented = () => [...presentations].some(presentation => presentation.pluginIds === undefined);
    function ensureCensus() {
        return censusPresented() ? tail : ensure(undefined, true);
    }
    function present(pluginIds?: readonly string[]) {
        const hadCensus = censusPresented();
        const presentation = { pluginIds };
        if (!hadCensus) void ensure(pluginIds, true).catch(() => undefined);
        presentations.add(presentation);
        stopChanges ??= subscribeHomeAccountChange(event => {
            if (event.source === 'connected' && event.changesCatchUp) return;
            if (event.changeKinds?.includes(MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1)) {
                hydrator.requireFullRefresh();
                const names = [...new Set([...presentations].flatMap(reader => reader.pluginIds ?? []))];
                void ensure(censusPresented() ? undefined : names).catch(() => undefined);
                return;
            }
            if (event.changeKinds && !event.changeKinds.includes('pluginDomain')) return;
            const full = censusPresented();
            const changes = event.webhookPluginChanges?.availabilityPluginIds;
            if (full && !changes) {
                const installed = store.bind(lifetime.scope).readInstalledPlugins();
                if (installed.kind === 'available') store.retire(installed.plugins.map(plugin => plugin.pluginId));
                hydrator.requireFullRefresh();
                void ensure().catch(() => undefined);
                return;
            }
            const names = new Set([...presentations].flatMap(reader => reader.pluginIds ?? []));
            const affected = changes ? [...changes].filter(id => full || names.has(id)) : [...names];
            if (affected.length === 0) return;
            store.retire(affected);
            hydrator.requestPlugins(affected);
            void ensure(full ? undefined : affected).catch(() => undefined);
        }, { serverIds: [lifetime.scope.serverId] });
        return () => {
            presentations.delete(presentation);
            if (pluginIds) {
                const withdrawn = pluginIds.filter(id => !isPresented(id));
                store.retire(withdrawn);
                hydrator.requestPlugins(withdrawn);
            }
            if (presentations.size === 0) {
                stopChanges?.();
                stopChanges = null;
            }
        };
    }
    lifetime.onRetire(() => { stopChanges?.(); hydrator.reset(); store.clear(); });
    return { store, ensure, ensureCensus, present };
}

const addressedAvailability = new Map<string, Readonly<{
    credential: ServerAccountScopeLifetime;
    availability: ReturnType<typeof createAddressedAvailability>;
}>>();

function readAddressedCredential(scope: ServerAccountScope) {
    const credential = readCurrentServerCredentialAccountScopeLifetime(scope.serverId);
    return credential && areServerAccountScopesEqual(credential.scope, scope) ? credential : null;
}

/** A mounted reader has usually bound this Home's sign-in. Work without a page can be the first to need it. */
async function bindAddressedCredential(scope: ServerAccountScope) {
    const known = readAddressedCredential(scope);
    if (known) return known;
    const binding = await resolveServerCredentialAccountScope(scope.serverId);
    return binding.kind === 'bound' && areServerAccountScopesEqual(binding.scope, scope) ? captureServerCredentialAccountScopeLifetime(binding) : null;
}

function getAddressedAvailability(credential: ServerAccountScopeLifetime) {
    const { serverId } = credential.scope;
    const existing = addressedAvailability.get(serverId);
    if (existing?.credential === credential) return existing.availability;
    const availability = createAddressedAvailability(credential);
    addressedAvailability.set(serverId, { credential, availability });
    credential.onRetire(() => {
        if (addressedAvailability.get(serverId)?.credential === credential) addressedAvailability.delete(serverId);
    });
    return availability;
}

/** Read the same Account census as an addressed page for an imperative catalog operation. */
export async function readAddressedPluginAccountUiProjection(lifetime: ServerAccountScopeLifetime, signal?: AbortSignal) {
    if (!lifetime.isCurrent() || signal?.aborted) return null;
    const credential = await bindAddressedCredential(lifetime.scope);
    if (!credential || !lifetime.isCurrent() || signal?.aborted) return null;
    const availability = getAddressedAvailability(credential);
    await availability.ensureCensus();
    return lifetime.isCurrent() && !signal?.aborted
        ? availability.store.bind(lifetime.scope).readAccountUiProjection()
        : null;
}

/** An imperative destination joins the exact same named read as its mounted catalog. */
export async function ensureAddressedPluginAccountAvailability(lifetime: ServerAccountScopeLifetime, pluginId: string,
    options?: Readonly<{ refresh?: boolean; signal?: AbortSignal }>): Promise<void> {
    if (!lifetime.isCurrent() || options?.signal?.aborted) return;
    const active = currentProjectionLifetime(lifetime.scope);
    if (active) return sync.ensureNamedPluginAccountAvailability(active, pluginId, options);
    const credential = await bindAddressedCredential(lifetime.scope);
    if (credential && lifetime.isCurrent() && !options?.signal?.aborted) await getAddressedAvailability(credential).ensure([pluginId], true);
}

registerPluginAccountAvailabilityCursorReader((scope) => {
    const current = readerStore.getSnapshot();
    return current && areServerAccountScopesEqual(current.scope, scope) ? current.snapshot.availabilityCursor : null;
});

function subscribeToReactProjection(listener: () => void, store = readerStore): () => void {
    // Account capture can clear the store while a sibling renders. Withdraw
    // imperative authority synchronously, but notify React after that render;
    // the listener then reads the latest snapshot, including any successor.
    return store.subscribe(() => queueMicrotask(listener));
}

/** Imperative Account consumers use the same scoped projection as mounted surfaces. */
export function readPluginAccountAvailability(scope: ServerAccountScope): PluginAccountAvailabilityReader {
    const addressed = addressedAvailability.get(scope.serverId);
    if (addressed && areServerAccountScopesEqual(addressed.credential.scope, scope) && !currentProjectionLifetime(scope)) {
        return addressed.availability.store.bind(scope);
    }
    return readerStore.bind(scope);
}

function currentProjectionLifetime(scope: ServerAccountScope): ActiveServerAccountScopeLifetime | null {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (
        !lifetime
        || !lifetime.isCurrent()
        || !areServerAccountScopesEqual(lifetime.scope, scope)
    ) return null;
    return lifetime;
}

/** Failed acquisition is observable readiness, never a fabricated empty Account snapshot. */
export function failPluginAccountAvailabilityProjection(failure: PluginAccountAvailabilityInitialFailure): void {
    if (!currentProjectionLifetime(failure.scope)) return;
    readerStore.fail(failure);
}

/**
 * The sole UI projection writer. The Account Availability HTTP/change owner
 * replaces one complete verified snapshot; consumers only read Account
 * currentness/materialization facts and never write a URL, cache source, or
 * currentness decision into it.
 */
export function replacePluginAccountAvailabilityProjection(input: Readonly<{
    scope: ServerAccountScope;
    snapshot: PluginAccountAvailabilitySnapshot;
    failedPluginIds?: readonly string[];
    intentCensusIncomplete?: boolean;
    initialFailure?: PluginAccountAvailabilityInitialFailure;
    /** A row-level read of only these plugins, merged into the held complete projection. */
    pluginIds?: readonly string[];
}>): void {
    readerStore.replace(input);
    const lifetime = currentProjectionLifetime(input.scope);
    if (!lifetime) return;
    // Availability is the current Account projection owner. Binding the
    // incumbent Artifact custody here makes prior-run bytes retire even when no surface
    // acquires an Artifact during this app lifetime. Retiring reachability is
    // the whole transition: replacing this projection is never a deletion
    // authority, so `A -> B -> A` reuses retained bytes instead of paying for a
    // second download (PEP master decision 9; PEP-ARTIFACTS 8.2). Physical
    // deletion stays with logout/forget/explicit clear and with the Artifact custody owner's
    // corruption and eviction owners.
    getInstalledPluginReactNativeBundleCache().bindAccountLifetime(lifetime);
}

/**
 * Commits every successful per-plugin read before surfacing an incomplete
 * refresh to the existing sync retry owner.
 */
export function applyPluginAccountAvailabilityProjectionRefresh(input: Readonly<{
    scope: ServerAccountScope;
    snapshot: PluginAccountAvailabilitySnapshot;
    failedPluginIds: readonly string[];
    intentCensusIncomplete?: boolean;
    terminalFailure?: PluginAvailabilityResponseFailure;
    pluginIds?: readonly string[];
}>): void {
    replacePluginAccountAvailabilityProjection({ ...input, initialFailure: input.terminalFailure });
    if (input.terminalFailure) throw input.terminalFailure;
    if (input.failedPluginIds.length > 0) {
        throw new Error(`Plugin Availability refresh failed for: ${input.failedPluginIds.join(', ')}`);
    }
    if (input.intentCensusIncomplete) {
        throw new Error('Plugin Availability intent census is incomplete.');
    }
}

/**
 * Whether a row-level Availability read for `scope` can be merged: this owner
 * holds that Account's complete projection (every Machine readable, intent
 * census complete). Otherwise the refresh reads the whole inventory.
 */
function hasCompletePluginAccountAvailabilityProjection(
    current: PluginAccountAvailabilityStoredProjection | null,
    scope: ServerAccountScope,
): boolean {
    return current !== null
        && areServerAccountScopesEqual(current.scope, scope)
        && current.namedInventoryOnly !== true
        && current.snapshot.inventoryComplete !== false
        && current.intentCensusIncomplete !== true;
}

export function canMergePluginAccountAvailabilityRows(scope: ServerAccountScope): boolean {
    return hasCompletePluginAccountAvailabilityProjection(readerStore.getSnapshot(), scope);
}

/**
 * Logout, forget Account, or an explicit local clear. An Account switch or
 * deactivation only retires handles, projections and lookup authority — its
 * Account-qualified bytes may remain inert and are reusable once the same
 * Account and exact current release authority are re-established. Forgetting
 * the Account on this device is the one path that also deletes those bytes,
 * through the incumbent Artifact custody owner's Account cleanup and quarantine fence,
 * together with the Account's retained plugin UI admission snapshot: an index
 * entry that outlived a forgotten Account would still name its plugins.
 */
export function forgetPluginAccountAvailabilityArtifacts(scope: ServerAccountScope): void {
    clearPluginAccountAvailabilityProjection();
    forgetPluginUiProjectionAdmissionSnapshots(scope);
    void forgetDaemonProjectionSectionStore(scope);
    // The Artifact custody owner fences the Account synchronously and owns the physical
    // deletion, its retry, and its quarantine. This adds no second cleanup
    // owner, timer or worker.
    void getInstalledPluginReactNativeBundleCache()
        .removePersistentArtifactsForAccount(scope)
        .catch(() => undefined);
}

/** Called by the incumbent Account-lifetime/reset owner through its consumer hook. */
export function clearPluginAccountAvailabilityProjection(): void {
    readerStore.clear();
}

/** An authoritative local withdrawal retires only the named plugins' authority. */
export function retirePluginAccountAvailabilityProjection(pluginIds: readonly string[]): void {
    readerStore.retire(pluginIds);
}

/**
 * The one app-facing injection point for Account Availability facts. A
 * returned reader is bound to the active Account realm, so a consumer cannot
 * accidentally pass a local server id or machine choice into currentness.
 */
export function useActivePluginAccountAvailabilityReader(pluginId?: string,
    options?: Readonly<{ enabled?: boolean; observeOnly?: boolean; exact?: boolean }>): PluginAccountAvailabilityReader | null {
    return usePluginAccountAvailabilityReader(undefined, pluginId, options);
}

function createRevisionedPluginAvailabilityReader(
    scope: ServerAccountScope,
    _observationSnapshot: unknown,
): PluginAccountAvailabilityReader {
    return Object.freeze({ ...readPluginAccountAvailability(scope) });
}

/** Explicit readers retain native scope-mismatch admission instead of borrowing the focused Account. */
export function usePluginAccountAvailabilityReader(requestedScope: ServerAccountScope | null | undefined, pluginId?: string,
    options?: Readonly<{ enabled?: boolean; observeOnly?: boolean; exact?: boolean; addressedCensus?: boolean }>): PluginAccountAvailabilityReader | null {
    const activeScope = useActiveServerAccountScope();
    const scope = requestedScope === undefined ? activeScope : requestedScope;
    const enabled = options?.enabled !== false;
    usePluginAccountAvailabilityPresentation(scope, options, options?.exact ? pluginId : undefined);
    const reader = scope ? readPluginAccountAvailability(scope) : null;
    const readSnapshot = React.useCallback(() => reader?.getObservationSnapshot(pluginId) ?? null, [reader, pluginId]);
    const subscribe = React.useCallback((listener: () => void) => {
        if (!enabled) return noAvailabilitySubscription();
        return reader?.subscribe(() => queueMicrotask(listener), pluginId) ?? noAvailabilitySubscription();
    }, [enabled, pluginId, reader]);
    const snapshot = React.useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
    const serverId = scope?.serverId ?? null;
    const accountId = scope?.accountId ?? null;

    return React.useMemo(() => {
        if (!scope) return null;
        // Preserve this hook's publication revision for existing memoized
        // consumers; its methods remain the canonical scope-bound live readers.
        // Pass `snapshot` explicitly so React Compiler retains the reactive dependency.
        return createRevisionedPluginAvailabilityReader(scope, snapshot);
    }, [accountId, snapshot, scope, serverId]);
}

function noAvailabilitySubscription(): () => void { return () => {}; }

function useAvailabilityScopeRetirement(accountId: string | null, serverId: string | null): void {
    React.useEffect(() => {
        if (!accountId || !serverId) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) return;
        const subscription = lifetime.onRetire(clearPluginAccountAvailabilityProjection);
        return () => subscription.dispose();
    }, [accountId, serverId]);
}

/** Only a presented reader of the active Account starts its existing Availability queue. */
export function usePluginAccountAvailabilityDemand(scope: ServerAccountScope | null, enabled: boolean, pluginId?: string): void {
    const lifetime = useActiveServerAccountScopeLifetime(enabled && scope !== null);
    const matchesScope = scope !== null && lifetime !== null && areServerAccountScopesEqual(scope, lifetime.scope);
    React.useEffect(() => {
        if (matchesScope && lifetime?.isCurrent()) return sync?.acquirePluginAccountAvailability?.(lifetime, pluginId);
    }, [lifetime, matchesScope, pluginId]);
}

/** Descriptive App/UI consumers do not subscribe to transport observation revisions. */
export function useActivePluginAccountUiProjectionInputs(): PluginAccountUiProjectionInputs | null {
    const scope = useActiveServerAccountScope();
    return usePluginAccountUiProjectionInputs(scope, { observeOnly: true });
}

/** Installation membership for index presentation, independent of Machine and cursor observations. */
export function usePluginAccountInstallationCensus(scope: ServerAccountScope | null, enabled: boolean) {
    usePluginAccountAvailabilityDemand(scope, enabled);
    const read = useShallow<void, readonly [boolean, ...string[]] | null>(React.useCallback((): readonly [boolean, ...string[]] | null => {
        if (!scope) return null;
        const installed = readPluginAccountAvailability(scope).readInstalledPlugins();
        return installed.kind === 'available'
            ? [installed.completeness === 'complete', ...installed.plugins.map(plugin => plugin.pluginId)]
            : null;
    }, [scope]));
    const subscribe = enabled && scope ? subscribeToReactProjection : noAvailabilitySubscription;
    useAvailabilityScopeRetirement(scope?.accountId ?? null, scope?.serverId ?? null);
    const census = React.useSyncExternalStore(subscribe, read, read);
    return React.useMemo(() => {
        if (!census) return null;
        const [complete, ...pluginIds] = census;
        return { pluginIds: new Set(pluginIds), complete };
    }, [census]);
}

type PluginSettingsAvailabilityRead = readonly [
    Extract<PluginAccountInstalledPluginsAdmission, { kind: 'available' }>['plugins'] | null,
    ...(boolean | null)[],
];

/** Settings reads Account inventory and exact Machine-Home intent from one Availability observation. */
export function usePluginSettingsAvailability(
    machineScope: ServerAccountScope | null,
    machinePluginIds: readonly string[],
    enabled: boolean,
) {
    const activeScope = useActiveServerAccountScope();
    usePluginAccountAvailabilityDemand(activeScope, enabled);
    const addressedScope = areServerAccountScopesEqual(activeScope, machineScope) ? null : machineScope;
    const addressed = usePluginAccountAvailabilityPresentation(addressedScope, {
        enabled: enabled && machinePluginIds.length > 0,
        pluginIds: machinePluginIds,
    });
    const read = useShallow<void, PluginSettingsAvailabilityRead>(React.useCallback((): PluginSettingsAvailabilityRead => {
        const installed = activeScope ? readPluginAccountAvailability(activeScope).readInstalledPlugins() : null;
        const machine = machineScope ? readPluginAccountAvailability(machineScope) : null;
        return [installed?.kind === 'available' ? installed.plugins : null,
            ...machinePluginIds.map(id => machine?.readCurrentAccountEnablement(id) ?? null)];
    }, [activeScope, machineScope, machinePluginIds]));
    useAvailabilityScopeRetirement(activeScope?.accountId ?? null, activeScope?.serverId ?? null);
    const subscribe = React.useCallback((listener: () => void) => {
        if (!enabled) return noAvailabilitySubscription();
        const stopFocused = activeScope ? subscribeToReactProjection(listener) : undefined;
        const stopAddressed = addressed ? subscribeToReactProjection(listener, addressed.store) : undefined;
        return () => { stopFocused?.(); stopAddressed?.(); };
    }, [activeScope, addressed, enabled]);
    return React.useSyncExternalStore(subscribe, read, read);
}

/** Exact Home consumers share Availability's descriptive projection and scope admission. */
type PluginAccountAvailabilityPresentationOptions = Readonly<{
    enabled?: boolean;
    observeOnly?: boolean;
    pluginIds?: readonly string[];
    addressedCensus?: boolean;
}>;

function usePluginAccountAvailabilityPresentation(scope: ServerAccountScope | null,
    options?: PluginAccountAvailabilityPresentationOptions, exactPluginId?: string) {
    const enabled = options?.enabled !== false;
    const pluginIds = options?.pluginIds;
    const needsAddressedRead = options?.addressedCensus === true || pluginIds !== undefined;
    const active = useActiveServerAccountScopeLifetime(enabled && scope !== null && needsAddressedRead);
    const matchesActive = active && areServerAccountScopesEqual(active.scope, scope);
    const credential = enabled && scope && needsAddressedRead && !matchesActive ? readAddressedCredential(scope) : null;
    const addressed = credential && getAddressedAvailability(credential);
    usePluginAccountAvailabilityDemand(scope, enabled && options?.observeOnly !== true && pluginIds === undefined, exactPluginId);
    React.useEffect(() => {
        if (addressed && (pluginIds?.length || (options?.addressedCensus && options.observeOnly !== true))) {
            return addressed.present(pluginIds);
        }
        if (!pluginIds?.length) return;
        if (matchesActive && active.isCurrent()) {
            const releases = pluginIds.map(id => sync.acquirePluginAccountAvailability(active, id));
            return () => { for (const release of releases) release?.(); };
        }
    }, [active, addressed, matchesActive, options?.addressedCensus, options?.observeOnly, pluginIds]);
    useAvailabilityScopeRetirement(enabled && !addressed ? scope?.accountId ?? null : null,
        enabled && !addressed ? scope?.serverId ?? null : null);
    return addressed;
}

export function usePluginAccountUiProjectionInputs(scope: ServerAccountScope | null,
    options?: PluginAccountAvailabilityPresentationOptions): PluginAccountUiProjectionInputs | null {
    usePluginAccountAvailabilityPresentation(scope, options);
    const reader = options?.enabled !== false && scope ? readPluginAccountAvailability(scope) : null;
    const readSnapshot = React.useCallback(() => reader?.readUiProjectionInputs() ?? null, [reader]);
    const subscribe = React.useCallback((listener: () => void) =>
        reader?.subscribe(() => queueMicrotask(listener)) ?? noAvailabilitySubscription(), [reader]);
    return React.useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
}

/** Catalogs share one Account Availability demand and observe only a change in the requested enablement facts. */
export function useDisabledAccountPluginIds(scope: ServerAccountScope | null, pluginIds: readonly string[], active: boolean): readonly string[] {
    usePluginAccountAvailabilityPresentation(scope, { enabled: active, pluginIds });
    const read = useShallow<void, readonly string[]>(React.useCallback(() => scope ? readDisabledAccountPluginIds(scope, pluginIds) : [], [pluginIds, scope]));
    const subscribe = React.useCallback((listener: () => void) => active && scope
        ? readPluginAccountAvailability(scope).subscribe(() => queueMicrotask(listener))
        : noAvailabilitySubscription(), [active, scope]);
    return React.useSyncExternalStore(subscribe, read, read);
}

export function readDisabledAccountPluginIds(scope: ServerAccountScope, pluginIds: readonly string[]): readonly string[] {
    const reader = readPluginAccountAvailability(scope);
    return pluginIds.filter(pluginId => reader.readCurrentAccountEnablement(pluginId) === false);
}

/**
 * Availability's single classifier injection for Administration. An absent
 * Account projection is an explicit fail-closed release result, not a local
 * version or source fallback.
 */
export function useActivePluginAccountAvailabilityReleaseClassifier(pluginId?: string, enabled = true): (
    materialization: PluginMachineMaterializationV1,
) => PluginAccountAvailabilityReleaseClassificationV1 {
    const reader = useActivePluginAccountAvailabilityReader(pluginId, { enabled, exact: true });
    return reader?.classifyRelease ?? classifyUnavailablePluginRelease;
}

export function classifyUnavailablePluginRelease(materialization: PluginMachineMaterializationV1): PluginAccountAvailabilityReleaseClassificationV1 {
    return Object.freeze({
        ...projectPluginAccountAvailabilityMaterializationIdentity(materialization),
        releaseContent: 'unknown',
        validation: Object.freeze({ kind: 'rejected', reason: materialization.portableRelease ? 'release_unavailable' : 'non_portable' }),
    });
}
