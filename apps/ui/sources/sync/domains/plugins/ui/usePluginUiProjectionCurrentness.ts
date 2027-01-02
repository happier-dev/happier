import * as React from 'react';
import { getPreferredLanguage } from '@/text';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import {
    createInstalledPluginUiReactNativeRuntimeProjectionSource,
    type PluginUiReactNativeRuntimeProjectionSource,
} from '@/components/plugins/reactNative/projectionInvalidation';
import type { LocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/url';
import {
    EMPTY_PLUGIN_BROWSER_PROJECTION,
    resolvePluginBrowserProjectionState,
    type PluginBrowserProjectionModel,
} from '@/sync/domains/plugins/browser/targets';
import {
    EMPTY_PLUGIN_UI_PROJECTION,
    resolvePluginUiProjectionPlatform,
    type PluginUiProjectionModel,
} from '@/sync/domains/plugins/ui/projection';
import {
    pluginUiProjectionAdmissionTargetKey,
    readPluginUiProjectionAdmissionEntry,
    readPluginUiProjectionAdmissionSnapshot,
    useBrowserPluginUiProjectionWarmCache,
} from '@/sync/domains/plugins/ui/projectionWarmCache';
import {
    getMachineContributionRegistryProjectionRevision,
    subscribeMachineContributionRegistryProjectionInvalidation,
    type MachineContributionRegistryProjectionFailureReason,
} from '@/sync/ops/machineContributionRegistryProjection';
import { getMachineContributionRegistryProjectionAuthorityRevision } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { isRuntimeActive, subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';
import { daemonProjectionHasSections, loadDaemonMergedProjectionCacheEntry, readDaemonProjectionCoveredPlugins, readDaemonMergedProjectionRetryDelayMs,
    readObservedDaemonMergedProjectionCacheEntry, subscribeDaemonMergedProjectionSummary } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import {
    useEndpointLastConnectedAt,
    useEndpointOnlineVerdict,
    useEndpointStatus,
    useSetting,
} from '@/sync/domains/state/storage';
import { loadPluginUiProjectionWarmCacheEntries, preparePluginUiProjectionWarmCacheEntries } from '@/sync/domains/state/warmCachePersistence';
import { useMachinePresenceSummaries, useMachinePresenceSummary, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import {
    captureActiveServerAccountScopeLifetime,
    getActiveServerAccountScope,
    type ActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import {
    getAppliedActiveServerId,
    subscribeAppliedActiveServer,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildCacheKey, currentProjectionCacheEntry,
    subscribeDaemonMergedProjectionPublications } from '@/agents/backendCatalog/daemonMergedProjectionCache';
import {
    type ConnectedAccountDescriptorMachineProjection,
} from '@/sync/domains/connectedServices/connectedAccountDescriptorProjection';

const CONNECTED_ACCOUNT_PROJECTION_TRANSPORT_ERROR = Object.freeze({
    kind: 'error' as const,
    reason: 'transport' as const,
});
import { APP_SHELL_PRESENTATION_SECTIONS, type AppShellPresentationSection, CONNECTED_ACCOUNT_PROJECTION_SECTIONS, LIST_EXTENSION_PROJECTION_SECTIONS, PLUGIN_UI_SECTIONS, PRESENTED_PLUGIN_SLICE_SECTIONS, REGISTRY_SOURCE_PROJECTION_SECTIONS, SKILL_PROJECTION_SECTIONS, THEME_PROJECTION_SECTIONS, VOICE_PROVIDER_PROJECTION_SECTIONS } from './projectionSections';
import { selectPresentedPluginUiProjection } from './presentedPluginUiProjection';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/protocol/account/encryptionMode';
export { PLUGIN_UI_SECTIONS, PLUGIN_SEARCH_SECTIONS } from './projectionSections';
const CONNECTED_ACCOUNT_PROJECTION_UNSUPPORTED = Object.freeze({
    kind: 'error' as const,
    reason: 'unsupported' as const,
});

/**
 * A projection's explicit consumer-facing establishment state. Consumers must
 * branch on this owner-provided fact rather than treating an empty model or a
 * disabled interaction channel as an unavailable destination.
 */
export type PluginUiProjectionPhase =
    | 'establishing'
    | 'current'
    | 'retainedOffline'
    | 'unavailable';

type LoadedProjectionState = Readonly<{
    targetKey: string | null;
    /**
     * The opaque Account lifetime which admitted this snapshot. Keeping the
     * lifetime by identity prevents an identical server/machine/generation
     * projection from crossing an Account switch without copying Account data
     * into a projection key or creating a second epoch.
     */
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    authorityKey: string | null;
    failureReason?: MachineContributionRegistryProjectionFailureReason;
    /** The projection authority revision this snapshot was confirmed under. */
    authorityRevision?: number;
    /** Wire generation of the last complete presentation, even when its normalized model was reused. */
    presentationGeneration?: number;
    /**
     * A failed refresh never proves absence. When a re-read under the same
     * projection authority failed over a snapshot this process confirmed, that
     * snapshot stays admitted (and interactive while the machine is online)
     * under this key while retries continue. Only offline presence, a
     * daemon-answered `unsupported`, or Account retirement withdraw it. A
     * failed answer to an authority change admits nothing (fail closed).
     */
    failedRefreshAuthorityKey?: string;
    /**
     * `retainedOffline` is derived, never stored: a `current` snapshot with no
     * live authority is retained-offline whether it was confirmed earlier in
     * this process or restored from this Account's device custody.
     */
    phase: Exclude<PluginUiProjectionPhase, 'retainedOffline'>;
    pluginUiProjection: PluginUiProjectionModel;
    voiceProviderProjection?: PluginUiProjectionModel;
    pluginBrowserProjection: PluginBrowserProjectionModel;
    connectedAccountProjection: ConnectedAccountDescriptorMachineProjection | null;
    connectedAccountPurposeProjection?: PluginProjectionV2;
    /**
     * The answer for this authority covered only the always-loaded installed-package sections.
     * Presentation sections are unread, not empty: `phase` stays establishing for them.
     */
    installedPackages?: Readonly<{ authorityKey: string; generation: number; projection: PluginUiProjectionModel;
        /** Plugins whose UI slices this answer holds: their entries in `projection` are current. */
        presentedPluginIds?: ReadonlySet<string>;
        mountedPresentationPluginIds?: ReadonlySet<string>;
        currentPresentationSections?: readonly AppShellPresentationSection[];
        /** This answer read the registry source section: `projection`'s registry sources are current. */
        registrySourcesRead?: boolean;
        skillsRead?: boolean;
        /** The addressed theme family can publish independently of the rest of presentation. */
        themesRead?: boolean;
        listExtensionsRead?: boolean }>;
}>;

export type PluginUiProjectionCurrentness = Readonly<{
    pluginUiProjection: PluginUiProjectionModel | null;
    pluginBrowserProjection: PluginBrowserProjectionModel | null;
    phase: PluginUiProjectionPhase;
    /** Owner-provided cause; consumers do not infer reachability from an empty catalog. */
    unavailableReasonCode?: string;
    interactionEnabled: boolean;
    machineId: string | null;
    serverId: string | null;
    platform: LocalServicePreviewPlatform;
    /** The same opaque credential lifetime which admitted this projection. */
    accountLifetime: ServerAccountScopeLifetime | null;
    /** Present on machine-owned reports; aggregate surface projections have no descriptor authority. */
    connectedAccountProjection?: ConnectedAccountDescriptorMachineProjection | null;
    /** Live Machine declarations for the named Connected Account admission read. */
    connectedAccountPurposeProjection?: PluginProjectionV2;
    /**
     * Current installed-package facts while this Machine's presentation sections are not loaded.
     * Only package identity, custody and execution facts are meaningful here: its UI families are
     * unread, never an empty catalog. Null once presentation is current (it then carries them).
     */
    installedPackagesProjection?: PluginUiProjectionModel | null;
    /**
     * Plugins whose presentation `installedPackagesProjection` carries current (their UI slices
     * were read). Other plugins in it are not loaded. Null when none, or once presentation is current.
     */
    presentedPluginIds?: ReadonlySet<string> | null;
    /** Plugins whose Action and UI slices are answered while independent catalogs, approval subjects included, remain unread. */
    mountedPresentationPluginIds?: ReadonlySet<string> | null;
    /** Whole UI sections answered by the current Machine authority while its catalogue establishes. */
    currentPresentationSections?: readonly AppShellPresentationSection[];
    /**
     * `installedPackagesProjection`'s registry source declarations are current: their section was
     * read, so they publish without waiting on this Machine's other presentation sections.
     */
    registrySourcesCurrent?: boolean;
    /** Answered Voice declarations, independent of presentation and device custody. */
    voiceProviderProjection?: PluginUiProjectionModel;
    /** The Skill family in `installedPackagesProjection` has a current answer. */
    skillsCurrent?: boolean;
    /** The theme family in `installedPackagesProjection` has a current answer. */
    themesCurrent?: boolean;
    /** The Collection list extensions in `installedPackagesProjection` have a current answer. */
    listExtensionsCurrent?: boolean;
}>;

/**
 * The host platform every projection currentness reports. Re-exported because
 * the app-scope union has no single machine hook to read it from, and a second
 * `Platform.OS` mapping beside the projection owner's would be exactly the
 * split-brain §8 forbids.
 */
export { resolvePluginUiProjectionPlatform };

export { resolvePluginUiClientExecutablePlatform } from './projection';

function createEmptyLoadedProjectionState(
    targetKey: string | null,
    accountLifetime: ActiveServerAccountScopeLifetime | null,
): LoadedProjectionState {
    return {
        targetKey,
        accountLifetime,
        authorityKey: null,
        phase: targetKey ? 'establishing' : 'unavailable',
        pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
        pluginBrowserProjection: EMPTY_PLUGIN_BROWSER_PROJECTION,
        connectedAccountProjection: null,
    };
}

/**
 * A fresh process with no reachable daemon has no in-process snapshot to
 * retain, so it restores this Account's last-confirmed admission snapshot from
 * device custody and presents it read-only while the live describe establishes
 * current authority. The retained slice contains presentation contributions
 * only, and the phase gate keeps interaction disabled until that describe
 * settles, so a warm launch does not need to hide a catalog it already proved.
 */
function createRestoredLoadedProjectionState(input: Readonly<{
    targetKey: string;
    machineId: string;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    platform: LocalServicePreviewPlatform;
}>): LoadedProjectionState {
    const restored = input.accountLifetime && input.accountLifetime.isCurrent()
        ? readPluginUiProjectionAdmissionSnapshot({
            scope: input.accountLifetime.scope,
            targetKey: input.targetKey,
            machineId: input.machineId,
            platform: input.platform,
        })
        : null;
    return createRetainedLoadedProjectionState(input.targetKey, input.accountLifetime, restored);
}

function createRetainedLoadedProjectionState(
    targetKey: string,
    accountLifetime: ActiveServerAccountScopeLifetime | null,
    restored: PluginUiProjectionModel | null,
): LoadedProjectionState {
    if (!restored) return createEmptyLoadedProjectionState(targetKey, accountLifetime);
    return {
        targetKey,
        accountLifetime,
        authorityKey: null,
        phase: 'current',
        pluginUiProjection: restored,
        pluginBrowserProjection: EMPTY_PLUGIN_BROWSER_PROJECTION,
        connectedAccountProjection: null,
    };
}

function createUnavailableLoadedProjectionState(
    targetKey: string,
    accountLifetime: ActiveServerAccountScopeLifetime | null,
): LoadedProjectionState {
    return {
        targetKey,
        accountLifetime,
        authorityKey: null,
        phase: 'unavailable',
        pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
        pluginBrowserProjection: EMPTY_PLUGIN_BROWSER_PROJECTION,
        connectedAccountProjection: CONNECTED_ACCOUNT_PROJECTION_UNSUPPORTED,
    };
}

function isAccountLifetimeCurrent(
    accountLifetime: ActiveServerAccountScopeLifetime | null,
): boolean {
    // Legacy/no-Account UI states have no Account-scoped projection to retire.
    // Once a lifetime is captured, its currentness is mandatory for every
    // projection cache entry and late RPC settlement.
    return accountLifetime?.isCurrent() ?? true;
}

function usePluginUiProjectionHomeCurrentness(serverId: string | null, hasTarget: boolean,
    suppliedLifetime?: ServerAccountScopeLifetime | null) {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(hasTarget && suppliedLifetime === undefined ? serverId : null);
    const accountResolving = Boolean(hasTarget && serverId && resolution.kind === 'resolving');
    const accountLifetime = hasTarget ? suppliedLifetime !== undefined ? suppliedLifetime : serverId ? binding : captureActiveServerAccountScopeLifetime() : null;
    const accountLifetimeCurrent = serverId ? accountLifetime?.isCurrent() === true : isAccountLifetimeCurrent(accountLifetime);
    const endpointOnline = useEndpointOnlineVerdict();
    const endpointStatus = useEndpointStatus();
    const endpointLastConnectedAt = useEndpointLastConnectedAt();
    const appliedServerId = React.useSyncExternalStore(
        subscribeAppliedActiveServer, getAppliedActiveServerId, getAppliedActiveServerId,
    );
    const focusedAccountScope = getActiveServerAccountScope();
    // The singleton endpoint reports only its applied Home/Account.
    const usesFocusedEndpoint = !serverId || Boolean(
        areServerProfileIdentifiersEquivalent(serverId, appliedServerId)
        && (!focusedAccountScope || accountLifetime?.scope.accountId === focusedAccountScope.accountId),
    );
    return {
        accountLifetime, accountLifetimeCurrent, accountResolving, endpointLastConnectedAt, usesFocusedEndpoint,
        endpointAdmitsReads: !usesFocusedEndpoint || endpointOnline,
        endpointFirstConnecting: usesFocusedEndpoint && !endpointOnline
            && endpointStatus === 'connecting' && endpointLastConnectedAt === null,
    };
}

function resolvePluginUiProjectionPhase(
    targetKey: string | null,
    accountLifetimeCurrent: boolean,
    accountResolving: boolean,
    loadedProjection: LoadedProjectionState | null,
    awaitingFocusedEndpoint: boolean,
    hasAuthority: boolean,
    authorityKey?: string | null,
): PluginUiProjectionPhase {
    if (!targetKey || !accountLifetimeCurrent) return accountResolving ? 'establishing' : 'unavailable';
    const loadedPhase = loadedProjection?.phase ?? 'establishing';
    if (loadedPhase === 'unavailable') return 'unavailable';
    if (loadedPhase === 'current' && loadedProjection?.connectedAccountProjection === CONNECTED_ACCOUNT_PROJECTION_TRANSPORT_ERROR) {
        return 'retainedOffline';
    }
    if (awaitingFocusedEndpoint) return 'establishing';
    if (!hasAuthority) return loadedPhase === 'current' ? 'retainedOffline' : 'unavailable';
    const installedPackages = loadedProjection?.installedPackages;
    // Keep the complete presentation visible while a newer answer only proves its own sections.
    if (installedPackages && installedPackages.authorityKey === authorityKey && loadedProjection?.presentationGeneration !== undefined
        && installedPackages.generation > loadedProjection.presentationGeneration) return 'establishing';
    // Bytes remembered from an earlier visit were read under no authority: they stay establishing until this one answers.
    return loadedPhase === 'current' && authorityKey != null
        && (loadedProjection?.authorityKey === authorityKey || loadedProjection?.failedRefreshAuthorityKey === authorityKey)
        ? 'current' : 'establishing';
}

type PluginUiProjectionTarget = Readonly<{ machineId: string; serverId: string | null }>;

const EMPTY_PROJECTION_TARGETS: readonly never[] = Object.freeze([]);
const sameProjectionReachability = (left: readonly MachinePresenceSummary[], right: readonly MachinePresenceSummary[]) =>
    left.length === right.length && left.every((presence, index) => presence.reachability === right[index]?.reachability);

/**
 * Read presence and retained Device presentation together. A Machine attaches
 * a passive reader once it has published a live answer; that reader then owns
 * its reconnects and revisions.
 */
export function usePluginUiProjectionObservers<T extends PluginUiProjectionTarget>(
    serverId: string | null,
    targets: readonly T[],
    suppliedLifetime?: ServerAccountScopeLifetime | null,
) {
    const { accountLifetime, accountLifetimeCurrent, accountResolving, endpointAdmitsReads, endpointFirstConnecting } =
        usePluginUiProjectionHomeCurrentness(serverId, targets.length > 0, suppliedLifetime);
    const platform = resolvePluginUiProjectionPlatform();
    const previousObservers = React.useRef<Readonly<{
        accountLifetime: typeof accountLifetime;
        targets: readonly T[];
    }> | null>(null);
    const observer = React.useMemo(() => {
        const scope = accountLifetime?.scope;
        const candidates = new Map(targets.map(target => [buildCacheKey(target.machineId, target.serverId), target]));
        // A fleet membership edit must not detach a surviving reader between
        // authority invalidation and its successor answer.
        const previous = previousObservers.current;
        const attached = new Set<T>(previous?.accountLifetime === accountLifetime
            ? previous.targets.filter(target => candidates.get(buildCacheKey(target.machineId, target.serverId)) === target) : []);
        let changed = attached.size > 0;
        let snapshot: readonly T[] = EMPTY_PROJECTION_TARGETS;
        const attach = (target: T): boolean => {
            if (attached.has(target)) return false;
            attached.add(target);
            changed = true;
            return true;
        };
        const discover = (key: string): boolean => {
            const target = candidates.get(key);
            if (!target || attached.has(target) || !scope || !accountLifetime?.isCurrent()) return false;
            const entry = currentProjectionCacheEntry(key);
            return Boolean(entry && areServerAccountScopesEqual(scope, entry.accountScope ?? null) && attach(target));
        };
        const discoverAll = () => {
            if (!scope || !accountLifetime?.isCurrent() || candidates.size === 0) return;
            for (const key of candidates.keys()) discover(key);
        };
        discoverAll();
        return {
            getSnapshot: () => {
                if (changed) {
                    snapshot = targets.filter(target => attached.has(target));
                    changed = false;
                }
                return snapshot;
            },
            subscribe: (listener: () => void) => {
                if (!scope || candidates.size === 0) return () => {};
                const unsubscribe = subscribeDaemonMergedProjectionPublications(key => {
                    if (discover(key)) listener();
                });
                discoverAll();
                // Include an answer published between render and subscription.
                if (changed) listener();
                return unsubscribe;
            },
        };
    }, [accountLifetime, targets]);
    const attached = React.useSyncExternalStore(observer.subscribe, observer.getSnapshot, observer.getSnapshot);
    React.useLayoutEffect(() => {
        previousObservers.current = { accountLifetime, targets: attached };
    }, [accountLifetime, attached]);
    const coldTargets = React.useMemo(() => {
        const attachedTargets = new Set(attached);
        return targets.filter(target => !attachedTargets.has(target));
    }, [attached, targets]);
    const coldIds = React.useMemo(() => coldTargets.map(target => target.machineId), [coldTargets]);
    const presence = useMachinePresenceSummaries(serverId, coldIds, suppliedLifetime, sameProjectionReachability);
    const scope = accountLifetime?.isCurrent() ? accountLifetime.scope : null;
    const browserWarmEntries = useBrowserPluginUiProjectionWarmCache(scope, coldTargets.length > 0);
    const coldReports = React.useMemo(() => {
        const warmEntries = browserWarmEntries ?? (scope && coldTargets.length > 0
            ? loadPluginUiProjectionWarmCacheEntries(scope.serverId, scope.accountId) : null);
        return coldTargets.map((target, index): PluginUiProjectionCurrentness => {
            const reachability = presence[index]?.reachability;
            const awaitingFocusedEndpoint = endpointFirstConnecting && reachability !== 'unreachable';
            const hasAuthority = endpointAdmitsReads && reachability === 'reachable';
            const targetKey = pluginUiProjectionAdmissionTargetKey(target);
            const retained = readPluginUiProjectionAdmissionEntry(warmEntries?.[targetKey], {
                machineId: target.machineId, platform,
            });
            const loaded = retained ? createRetainedLoadedProjectionState(targetKey, accountLifetime, retained) : null;
            const phase = resolvePluginUiProjectionPhase(targetKey, accountLifetimeCurrent, accountResolving,
                loaded, awaitingFocusedEndpoint, hasAuthority);
            return {
                pluginUiProjection: phase === 'unavailable' ? null : retained ?? EMPTY_PLUGIN_UI_PROJECTION,
                pluginBrowserProjection: null,
                phase,
                unavailableReasonCode: (phase === 'unavailable' || phase === 'retainedOffline') && accountLifetimeCurrent
                    ? 'plugin_machine_unreachable' : undefined,
                interactionEnabled: false,
                machineId: target.machineId,
                serverId: target.serverId,
                platform,
                accountLifetime,
                connectedAccountProjection: null,
                installedPackagesProjection: null,
                presentedPluginIds: null,
                registrySourcesCurrent: false,
                skillsCurrent: false,
                themesCurrent: false,
                listExtensionsCurrent: false,
            };
        });
    }, [accountLifetime, accountLifetimeCurrent, accountResolving, coldTargets, endpointAdmitsReads,
        endpointFirstConnecting, platform, presence, scope, browserWarmEntries]);
    return { attached, coldReports };
}

/**
 * Canonical client owner for daemon-described plugin UI/browser projection
 * currentness. Registry changes, daemon replacement and explicit refresh advance
 * the machine's projection revision. Socket reconnection reconciles those facts;
 * it does not itself change the catalogue. A lapsed heartbeat that resumes on the same
 * endpoint is not a new endpoint: the confirmed projection is current again as soon as presence is.
 */
export function usePluginUiProjectionCurrentness(params: Readonly<{
    machineId?: string | null;
    serverId?: string | null;
    enabled?: boolean;
    reloadRevision?: number;
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** Observe admitted/retained presentation only; never create daemon demand. */
    load?: boolean;
    /** Setup consumes the credential-use declarations, beyond ordinary UI presentation. */
    includeConnectedAccountPurposes?: boolean;
    /** Stable presented demand; omitted for complete UI presentation. */
    sections?: readonly string[];
}>): PluginUiProjectionCurrentness {
    // Purpose setup consumes the daemon's dedicated admission answer, rather
    // than waiting for a full presentation graph's section hydration.
    const selection = params.includeConnectedAccountPurposes ? 'connectedAccountAdmission' as const : undefined;
    const sections = selection ? undefined : params.sections ?? PLUGIN_UI_SECTIONS;
    // Local and remote Settings use the same language authority and narrow subscription.
    useSetting('preferredLanguage');
    const locale = getPreferredLanguage();
    const platform = resolvePluginUiProjectionPlatform();
    const machineId = typeof params.machineId === 'string' && params.machineId.trim().length > 0
        ? params.machineId
        : null;
    const serverId = typeof params.serverId === 'string' && params.serverId.trim().length > 0
        ? params.serverId
        : null;
    const enabled = params.enabled !== false;
    const targetKey = enabled && machineId
        ? pluginUiProjectionAdmissionTargetKey({ serverId, machineId })
        : null;
    const {
        accountLifetime, accountLifetimeCurrent, accountResolving, endpointLastConnectedAt, usesFocusedEndpoint,
        endpointAdmitsReads, endpointFirstConnecting,
    } = usePluginUiProjectionHomeCurrentness(serverId, Boolean(targetKey), params.accountLifetime);
    const target = React.useMemo(() => (
        targetKey && machineId ? { machineId, serverId } : null
    ), [machineId, serverId, targetKey]);
    const machinePresence = useMachinePresenceSummary(serverId, machineId, params.accountLifetime);
    const online = Boolean(
        targetKey
        && endpointAdmitsReads
        && machinePresence.reachability === 'reachable',
    );
    const subscribeProjectionInvalidation = React.useCallback((listener: () => void) => (
        target && accountLifetimeCurrent
            ? subscribeMachineContributionRegistryProjectionInvalidation(target, listener)
            : () => {}
    ), [accountLifetime, accountLifetimeCurrent, target]);
    const getProjectionInvalidationRevision = React.useCallback(() => (
        target && accountLifetimeCurrent
            ? getMachineContributionRegistryProjectionRevision(target)
            : 0
    ), [accountLifetime, accountLifetimeCurrent, target]);
    const projectionInvalidationRevision = React.useSyncExternalStore(
        subscribeProjectionInvalidation,
        getProjectionInvalidationRevision,
        getProjectionInvalidationRevision,
    );
    const getProjectionAuthorityRevision = React.useCallback(() => (
        target && accountLifetimeCurrent
            ? getMachineContributionRegistryProjectionAuthorityRevision(target)
            : 0
    ), [accountLifetime, accountLifetimeCurrent, target]);
    const projectionAuthorityRevision = React.useSyncExternalStore(
        subscribeProjectionInvalidation,
        getProjectionAuthorityRevision,
        getProjectionAuthorityRevision,
    );
    // Only an authority invalidation changes what admits this projection. A
    // same-authority refresh re-reads (requestKey) while the last-good answer
    // stays current; an equal answer is retained by the adoption below.
    const reloadRevision = params.reloadRevision ?? 0;
    const requestEndpointEpoch = usesFocusedEndpoint ? endpointLastConnectedAt : 'routed';
    const authorityKey = targetKey && online && accountLifetimeCurrent
        ? [
            targetKey,
            reloadRevision,
            projectionAuthorityRevision,
            locale,
            params.includeConnectedAccountPurposes === true ? 'purposes' : params.sections?.join(',') ?? 'ui',
        ].join(':')
        : null;
    // Each new connection re-reads what its gap may have missed; the admitted answer stays current meanwhile.
    const requestKey = authorityKey === null ? null
        : `${authorityKey}:${projectionInvalidationRevision}:${requestEndpointEpoch}`;
    const currentRequestKeyRef = React.useRef(requestKey);
    currentRequestKeyRef.current = requestKey;
    // A real reload/reconnect starts a fresh attempt; a newly mounted sibling
    // instead joins the shared owner's existing failure/recovery cadence.
    const lastProjectionRequestRef = React.useRef<{
        requestKey: string | null;
        targetKey: string | null;
        reloadRevision: number;
        endpointEpoch: typeof requestEndpointEpoch;
    } | null>(null);
    const currentAccountLifetimeRef = React.useRef(accountLifetime);
    currentAccountLifetimeRef.current = accountLifetime;
    const currentRuntimeProjectionRef = React.useRef<PluginUiProjectionModel | null>(null);
    const [loadedProjectionState, setLoadedProjection] = React.useState<LoadedProjectionState>(() => (
        targetKey && machineId
            ? createRestoredLoadedProjectionState({ targetKey, machineId, accountLifetime, platform })
            : createEmptyLoadedProjectionState(null, null)
    ));
    let loadedProjection = loadedProjectionState;
    if (loadedProjection.targetKey !== targetKey || loadedProjection.accountLifetime !== accountLifetime) {
        // Scope adoption belongs to this loaded-state owner. Restore only the
        // proven Account's existing custody in its first render, before a live
        // refresh can answer; the restored authorityKey remains null.
        loadedProjection = targetKey && machineId
            ? createRestoredLoadedProjectionState({ targetKey, machineId, accountLifetime, platform })
            : createEmptyLoadedProjectionState(null, null);
        setLoadedProjection(loadedProjection);
    }

    React.useEffect(() => {
        if (!accountLifetime) return;
        const retirement = accountLifetime.onRetire(() => {
            // Reset-time retirement must immediately fence both the visible
            // cache and pending RPC settlement. A successor lifetime owns its
            // own cache; an old callback may never clear it.
            if (currentAccountLifetimeRef.current !== accountLifetime) return;
            currentAccountLifetimeRef.current = null;
            currentRequestKeyRef.current = null;
            // Capture may retire A while a sibling renders B. Fence authority
            // immediately, then publish React state after that render. A late
            // publication must not clear a successor's settled projection.
            queueMicrotask(() => {
                setLoadedProjection((previous) => (
                    previous.accountLifetime !== accountLifetime
                        ? previous
                        : createEmptyLoadedProjectionState(null, null)
                ));
            });
        });
        return () => retirement.dispose();
    }, [accountLifetime]);

    React.useEffect(() => {
        if (!targetKey || !machineId || !accountLifetime?.isCurrent()) return;
        const { serverId, accountId } = accountLifetime.scope;
        let cancelled = false;
        void preparePluginUiProjectionWarmCacheEntries(serverId, accountId)?.then(() => {
            if (cancelled || !accountLifetime.isCurrent()) return;
            setLoadedProjection(previous => {
                if (previous.targetKey !== targetKey || previous.accountLifetime !== accountLifetime || previous.phase === 'current'
                    || (previous.phase !== 'establishing' && previous.connectedAccountProjection !== CONNECTED_ACCOUNT_PROJECTION_TRANSPORT_ERROR)) return previous;
                const restored = createRestoredLoadedProjectionState({ targetKey, machineId, accountLifetime, platform });
                return restored.phase === 'current' ? { ...restored, voiceProviderProjection: previous.voiceProviderProjection } : previous;
            });
        });
        return () => { cancelled = true; };
    }, [accountLifetime, machineId, platform, targetKey]);

    React.useEffect(() => {
        if (!target || !targetKey) {
            setLoadedProjection((previous) => (
                previous.targetKey === null
                    && previous.accountLifetime === null
                    && previous.pluginUiProjection === EMPTY_PLUGIN_UI_PROJECTION
                    && previous.pluginBrowserProjection === EMPTY_PLUGIN_BROWSER_PROJECTION
                    ? previous
                    : createEmptyLoadedProjectionState(null, null)
            ));
            return;
        }

        const restoreRetained = (): LoadedProjectionState => createRestoredLoadedProjectionState({
            targetKey,
            machineId: target.machineId,
            accountLifetime,
            platform,
        });
        setLoadedProjection((previous) => {
            if (previous.targetKey !== targetKey || previous.accountLifetime !== accountLifetime) {
                return previous;
            }
            // Losing live authority before this process confirmed anything is
            // the same cold state as booting without it: the Account server's
            // last daemon heartbeat outlives a sleeping machine, so the first
            // describe is attempted and only then fails. `current` already
            // derives `retainedOffline`, and `unavailable` is a daemon's own
            // answer — neither may be replaced by device custody.
            if (authorityKey || previous.phase !== 'establishing') return previous;
            const restored = restoreRetained();
            return restored.phase === 'current' ? { ...restored, voiceProviderProjection: previous.voiceProviderProjection } : previous;
        });

        if (!authorityKey) {
            // The Machine or its Home left: its return is a fresh attempt, never the failure held from before.
            if (lastProjectionRequestRef.current) lastProjectionRequestRef.current = { ...lastProjectionRequestRef.current, requestKey: null };
            return;
        }

        let cancelled = false;
        const abort = new AbortController();
        let retryTimer: ReturnType<typeof setTimeout> | null = null;
        let detachActiveWait: (() => void) | null = null;
        let nextRetryEntry: Awaited<ReturnType<typeof loadDaemonMergedProjectionCacheEntry>> = null;
        const previousRequest = lastProjectionRequestRef.current;
        let shareRetryCadence = previousRequest === null || previousRequest.requestKey === requestKey;
        // The shared loader admits sections and registry revisions. Explicit
        // reloads and connection gaps still require a fresh read of this target.
        let reuseFreshReady = previousRequest === null || previousRequest.targetKey !== targetKey
            || (previousRequest.reloadRevision === reloadRevision && previousRequest.endpointEpoch === requestEndpointEpoch);
        lastProjectionRequestRef.current = { requestKey, targetKey, reloadRevision, endpointEpoch: requestEndpointEpoch };

        const isRequestCurrent = (): boolean => (
            !cancelled
            && currentRequestKeyRef.current === requestKey
            && currentAccountLifetimeRef.current === accountLifetime
            && isAccountLifetimeCurrent(accountLifetime)
        );

        const publishForCurrentRequest = (update: (previous: LoadedProjectionState) => LoadedProjectionState): void => {
            setLoadedProjection((previous) => {
                if (!isRequestCurrent()) return previous;
                // A queued update can rebase on state from before the Home binding settled.
                // Keep facts only from the admitted request's exact scope.
                return update(previous.targetKey === targetKey && previous.accountLifetime === accountLifetime
                    ? previous : restoreRetained());
            });
        };

        const scheduleRetry = (failureReason: MachineContributionRegistryProjectionFailureReason = 'error'): void => {
            if (!isRequestCurrent() || retryTimer !== null) return;
            publishForCurrentRequest((previous) => {
                if (previous.connectedAccountProjection === CONNECTED_ACCOUNT_PROJECTION_TRANSPORT_ERROR
                    && previous.failureReason === failureReason) return previous;
                if (previous.phase === 'current' && previous.authorityKey !== null
                    && previous.authorityRevision === projectionAuthorityRevision) {
                    return previous.failedRefreshAuthorityKey === authorityKey
                        ? previous
                        : { ...previous, failedRefreshAuthorityKey: authorityKey };
                }
                const retained = previous.phase === 'current' ? previous : restoreRetained();
                return { ...retained, failureReason, phase: retained.phase === 'current' ? 'current' : 'unavailable',
                    connectedAccountProjection: CONNECTED_ACCOUNT_PROJECTION_TRANSPORT_ERROR };
            });
            if (failureReason === 'aborted' || params.load === false) return;
            const delayMs = readDaemonMergedProjectionRetryDelayMs(nextRetryEntry);
            if (delayMs === null) return;
            retryTimer = setTimeout(() => {
                retryTimer = null;
                retryWhenActive();
            }, delayMs);
        };

        // A backgrounded app or hidden tab has no viewer, and its background
        // teardown is what failed the read: wait for the runtime to return
        // instead of retrying Machine reads on the backoff cadence.
        const retryWhenActive = (): void => {
            if (isRuntimeActive()) {
                requestProjection();
                return;
            }
            if (detachActiveWait) return;
            detachActiveWait = subscribeToRuntimeActiveChange(() => {
                if (!isRuntimeActive()) return;
                detachActiveWait?.();
                detachActiveWait = null;
                requestProjection();
            });
        };

        const adoptProjection = (entry: Awaited<ReturnType<typeof loadDaemonMergedProjectionCacheEntry>>): void => {
            if (!isRequestCurrent()) return;
            nextRetryEntry = entry;
            shareRetryCadence = true;
            reuseFreshReady = true;
            if (!entry || entry.kind === 'error') {
                // Cancellation is not a transient transport failure. A fresh
                // presented demand may try again, but this mount must not poll.
                scheduleRetry(entry?.kind === 'error' ? entry.reason : 'aborted');
                return;
            }
            if (entry.kind === 'unsupported') {
                publishForCurrentRequest(() => createUnavailableLoadedProjectionState(targetKey, accountLifetime));
                return;
            }
            const projection = entry.inputs.pluginProjectionV2;
            if (!projection) {
                scheduleRetry();
                return;
            }
            const presentationReady = daemonProjectionHasSections(entry, sections);
            const connectedAccountsReady = daemonProjectionHasSections(entry, CONNECTED_ACCOUNT_PROJECTION_SECTIONS);
            const registrySourcesRead = daemonProjectionHasSections(entry, REGISTRY_SOURCE_PROJECTION_SECTIONS);
            const voiceProvidersRead = daemonProjectionHasSections(entry, VOICE_PROVIDER_PROJECTION_SECTIONS);
            const skillsRead = daemonProjectionHasSections(entry, SKILL_PROJECTION_SECTIONS);
            const themesRead = daemonProjectionHasSections(entry, THEME_PROJECTION_SECTIONS);
            const listExtensionsRead = daemonProjectionHasSections(entry, LIST_EXTENSION_PROJECTION_SECTIONS);
            publishForCurrentRequest((previous) => {
                // A presentation-only answer does not replace an already answered Voice catalog.
                const voiceProviderProjection = voiceProvidersRead ? entry.inputs.pluginUiProjection : previous.voiceProviderProjection;
                const connectedAccountProjection = connectedAccountsReady
                    ? entry.inputs.connectedAccountProjection
                    : previous.connectedAccountProjection === CONNECTED_ACCOUNT_PROJECTION_TRANSPORT_ERROR
                        ? null : previous.connectedAccountProjection;
                // A catalog's answered descriptor family settles independently
                // of UI sections nobody has requested. It grants no UI authority.
                // Installed packages always load first; they are current facts for
                // origin candidates, kept apart from the unread presentation.
                // A held answer of plugin slices presents exactly those plugins (a mounted
                // surface's or the Session's); every other plugin is not loaded, never absent.
                if (!presentationReady) {
                    const covered = sections ? readDaemonProjectionCoveredPlugins(entry, sections) : null;
                    const mounted = sections === PLUGIN_UI_SECTIONS
                        ? readDaemonProjectionCoveredPlugins(entry, PRESENTED_PLUGIN_SLICE_SECTIONS) : null;
                    const held = previous.installedPackages;
                    const answered = APP_SHELL_PRESENTATION_SECTIONS.filter(section => daemonProjectionHasSections(entry, [section]));
                    const priorSections = held?.currentPresentationSections;
                    const currentPresentationSections = priorSections && priorSections.length === answered.length
                        && answered.every((section, index) => priorSections[index] === section)
                        ? priorSections : answered.length ? Object.freeze(answered) : undefined;
                    const presentedPluginIds = held?.presentedPluginIds && covered
                        && held.presentedPluginIds.size === covered.size && [...covered].every(id => held.presentedPluginIds!.has(id))
                        ? held.presentedPluginIds : covered?.size ? covered : undefined;
                    const mountedPresentationPluginIds = held?.mountedPresentationPluginIds && mounted
                        && held.mountedPresentationPluginIds.size === mounted.size
                        && [...mounted].every(id => held.mountedPresentationPluginIds!.has(id))
                        ? held.mountedPresentationPluginIds : mounted?.size ? mounted : undefined;
                    const installedPackages = held?.authorityKey === authorityKey
                        && held.generation === projection.generation
                        && held.projection === entry.inputs.pluginUiProjection && held.presentedPluginIds === presentedPluginIds
                        && held.mountedPresentationPluginIds === mountedPresentationPluginIds
                        && held.currentPresentationSections === currentPresentationSections
                        && (held.registrySourcesRead ?? false) === registrySourcesRead
                        && (held.skillsRead ?? false) === skillsRead
                        && (held.themesRead ?? false) === themesRead
                        && (held.listExtensionsRead ?? false) === listExtensionsRead
                        ? held : { authorityKey, generation: projection.generation, projection: entry.inputs.pluginUiProjection, presentedPluginIds, mountedPresentationPluginIds,
                            currentPresentationSections, registrySourcesRead, skillsRead, themesRead, listExtensionsRead };
                    // A valid slice settles the failed read even while the rest of the catalog is pending.
                    const phase = previous.phase === 'unavailable' ? 'establishing' : previous.phase;
                    return previous.phase === phase && previous.failureReason === undefined
                        && previous.connectedAccountProjection === connectedAccountProjection
                        && previous.voiceProviderProjection === voiceProviderProjection
                        && previous.installedPackages === installedPackages
                        ? previous : { ...previous, phase, failureReason: undefined, connectedAccountProjection, installedPackages, voiceProviderProjection };
                }
                const connectedAccountPurposeProjection = selection ? projection : undefined;
                // A completed request and the shared subscription can deliver
                // the same answer. Admit that model and authority only once.
                if (previous.authorityKey === authorityKey && previous.phase === 'current'
                    && previous.presentationGeneration === projection.generation
                    && previous.pluginUiProjection === entry.inputs.pluginUiProjection
                    && previous.voiceProviderProjection === voiceProviderProjection
                    && previous.connectedAccountProjection === connectedAccountProjection
                    && previous.connectedAccountPurposeProjection === connectedAccountPurposeProjection) return previous;
                return {
                    targetKey, accountLifetime, authorityKey, authorityRevision: projectionAuthorityRevision, phase: 'current',
                    presentationGeneration: projection.generation,
                    connectedAccountProjection,
                    connectedAccountPurposeProjection,
                    pluginUiProjection: entry.inputs.pluginUiProjection,
                    voiceProviderProjection,
                    pluginBrowserProjection: resolvePluginBrowserProjectionState(previous.pluginBrowserProjection, projection),
                };
            });
        };

        if (params.load === false) {
            // Same passive-cache pattern as the merged-input detail hook.
            // Observation has no TTL-driven acquisition: the canonical owner
            // still checks exact Account, locale and projection authority.
            const observe = () => {
                const entry = readObservedDaemonMergedProjectionCacheEntry({ ...target, accountLifetime, sections: [], selection, lastGood: true });
                if (entry) adoptProjection(entry);
            };
            const unsubscribe = subscribeDaemonMergedProjectionSummary({ ...target, selection }, observe);
            observe();
            return () => { cancelled = true; unsubscribe(); };
        }

        const requestProjection = (): void => {
            if (!isRequestCurrent()) return;
            // The one per-machine projection owner: every reader of this
            // machine shares its request and its projection revision.
            void loadDaemonMergedProjectionCacheEntry({
                ...(selection ? { selection } : { sections: sections ?? PLUGIN_UI_SECTIONS, coalesceSameTick: true }),
                machineId: target.machineId,
                serverId: target.serverId,
                accountLifetime,
                signal: abort.signal,
                reuseFreshReady,
                shareRetryCadence,
            }).then(adoptProjection).catch(() => {
                scheduleRetry();
            });
        };

        requestProjection();

        return () => {
            cancelled = true;
            abort.abort();
            if (retryTimer !== null) clearTimeout(retryTimer);
            detachActiveWait?.();
        };
    }, [accountLifetime, authorityKey, requestKey, params.load, platform, reloadRevision, requestEndpointEpoch, sections, selection, target, targetKey]);

    const hasLoadedCurrentScope = Boolean(
        targetKey
        && accountLifetimeCurrent
        && loadedProjection.targetKey === targetKey
        && loadedProjection.accountLifetime === accountLifetime,
    );
    // Retained bytes can describe the installation while the Home first connects.
    // A reconnect after confirmed transport still withdraws live authority.
    const awaitingFocusedEndpoint = endpointFirstConnecting && machinePresence.reachability !== 'unreachable';
    const phase = !hasLoadedCurrentScope && targetKey && accountLifetimeCurrent ? 'establishing'
        : resolvePluginUiProjectionPhase(targetKey, accountLifetimeCurrent, accountResolving, loadedProjection,
            awaitingFocusedEndpoint, authorityKey !== null, authorityKey);
    const interactionEnabled = phase === 'current';
    const unavailableReasonCode = (phase === 'unavailable' || phase === 'retainedOffline') && targetKey && accountLifetimeCurrent
        ? loadedProjection.connectedAccountProjection === CONNECTED_ACCOUNT_PROJECTION_UNSUPPORTED
            ? 'plugin_daemon_unsupported'
            : loadedProjection.failureReason === 'invalid-response'
                ? 'plugin_daemon_invalid_response'
                // The daemon's typed recovery refusal reaches the surface unchanged.
                : loadedProjection.failureReason === ACCOUNT_MODE_DOWNGRADE_UNVERIFIED
                    ? ACCOUNT_MODE_DOWNGRADE_UNVERIFIED
                : loadedProjection.failureReason
                    ? 'plugin_daemon_unavailable'
                    : !authorityKey ? 'plugin_machine_unreachable' : undefined
        : undefined;
    const pluginBrowserProjection = interactionEnabled
        ? loadedProjection.pluginBrowserProjection
        : null;

    const currentPluginUiProjection = hasLoadedCurrentScope && phase !== 'unavailable'
        ? loadedProjection.pluginUiProjection
        : null;
    const connectedAccountProjection = hasLoadedCurrentScope
        ? loadedProjection.connectedAccountProjection
        : null;
    const connectedAccountPurposeProjection = selection && interactionEnabled && hasLoadedCurrentScope
        ? loadedProjection.connectedAccountPurposeProjection : undefined;
    const installedPackagesProjection = hasLoadedCurrentScope && authorityKey !== null && phase !== 'current'
        && loadedProjection.installedPackages?.authorityKey === authorityKey
        ? loadedProjection.installedPackages.projection : null;
    const presentedPluginIds = installedPackagesProjection ? loadedProjection.installedPackages?.presentedPluginIds ?? null : null;
    const mountedPresentationPluginIds = installedPackagesProjection ? loadedProjection.installedPackages?.mountedPresentationPluginIds ?? null : null;
    const currentPresentationSections = installedPackagesProjection ? loadedProjection.installedPackages?.currentPresentationSections : undefined;
    const registrySourcesCurrent = installedPackagesProjection !== null && loadedProjection.installedPackages?.registrySourcesRead === true;
    const voiceProviderProjection = hasLoadedCurrentScope && phase !== 'unavailable'
        ? loadedProjection.voiceProviderProjection : undefined;
    const skillsCurrent = installedPackagesProjection !== null && loadedProjection.installedPackages?.skillsRead === true;
    const themesCurrent = installedPackagesProjection !== null && loadedProjection.installedPackages?.themesRead === true;
    const listExtensionsCurrent = installedPackagesProjection !== null && loadedProjection.installedPackages?.listExtensionsRead === true;
    // A mounted plugin's answered slices are current before the full catalog.
    // Publish the same admitted presentation the AppShell's Machine member uses.
    const { projection: runtimeProjection } = selectPresentedPluginUiProjection({ phase,
        pluginUiProjection: currentPluginUiProjection, installedPackagesProjection, presentedPluginIds, mountedPresentationPluginIds });
    currentRuntimeProjectionRef.current = runtimeProjection;
    const reactNativeRuntimeProjectionSourceRef = React.useRef<PluginUiReactNativeRuntimeProjectionSource | null>(null);

    React.useEffect(() => {
        const source = createInstalledPluginUiReactNativeRuntimeProjectionSource();
        reactNativeRuntimeProjectionSourceRef.current = source;
        return () => {
            if (reactNativeRuntimeProjectionSourceRef.current === source) {
                reactNativeRuntimeProjectionSourceRef.current = null;
            }
            source.dispose();
        };
    }, []);

    React.useEffect(() => {
        const source = reactNativeRuntimeProjectionSourceRef.current;
        if (!source) return;
        source.update({
            projection: runtimeProjection,
            accountLifetime,
            isCurrent: () => (
                currentAccountLifetimeRef.current === accountLifetime
                && currentRuntimeProjectionRef.current === runtimeProjection
                && isAccountLifetimeCurrent(accountLifetime)
            ),
        });
    }, [accountLifetime, runtimeProjection]);

    return React.useMemo(() => ({
        pluginUiProjection: currentPluginUiProjection,
        pluginBrowserProjection,
        phase,
        unavailableReasonCode,
        interactionEnabled,
        machineId,
        serverId,
        platform,
        accountLifetime,
        connectedAccountProjection,
        connectedAccountPurposeProjection,
        installedPackagesProjection,
        presentedPluginIds,
        mountedPresentationPluginIds,
        currentPresentationSections,
        registrySourcesCurrent,
        voiceProviderProjection,
        skillsCurrent,
        themesCurrent,
        listExtensionsCurrent,
    }), [
        installedPackagesProjection,
        voiceProviderProjection,
        presentedPluginIds,
        mountedPresentationPluginIds,
        currentPresentationSections,
        registrySourcesCurrent,
        skillsCurrent,
        themesCurrent,
        listExtensionsCurrent,
        interactionEnabled,
        connectedAccountProjection,
        connectedAccountPurposeProjection,
        machineId,
        phase,
        unavailableReasonCode,
        platform,
        accountLifetime,
        pluginBrowserProjection,
        currentPluginUiProjection,
        serverId,
    ]);
}
