import * as React from 'react';

import { HomeSearchCapabilitiesSchema } from '@happier-dev/protocol/features/payload/capabilities/homeSearchCapabilities';
import type { MemorySearchCorpusV1, MemorySearchScope } from '@happier-dev/protocol/memory/memorySearch';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import {
    useServerFeaturesRuntimeSnapshot,
    useServerFeaturesSnapshotForServerId,
} from '@/sync/domains/features/featureDecisionRuntime';
import {
    areServerProfileIdentifiersEquivalent,
    resolveServerProfileScopeIdForIdentifier,
} from '@/sync/domains/server/serverProfiles';

import {
    resolveDaemonMemorySearchTarget,
    useDaemonMemorySearchTargetSelection,
    type DaemonMemorySearchTargetV1,
} from './resolveDaemonMemorySearchTarget';

export type MemorySearchProviderId = 'home' | 'daemon';

export type MemorySearchProviderTarget =
    | Readonly<{ kind: 'ambient' }>
    | Readonly<{ kind: 'none' }>
    | Readonly<{ kind: 'exact'; serverId: string; machineId?: string | null }>;

/**
 * Readiness of the Personal Home search index according to the optional server
 * `capabilities.homeSearch` advertisement. `unknown` covers missing (older
 * server) and malformed advertisements; the typed route result remains the
 * authority for actual request outcomes.
 */
export type HomeMemorySearchReadiness = 'ready' | 'indexing' | 'unavailable' | 'unknown';

/**
 * Why a query cannot be issued right now. It is a diagnostic for the section-local
 * state a consumer renders, never a wire enum.
 */
export type MemorySearchUnavailableReason =
    | 'home_indexing'
    | 'home_unavailable'
    | 'home_unknown'
    | 'daemon_no_target'
    | 'documents_unavailable';

export type MemorySearchProvider = Readonly<{
    /** Unified conversations preserve Home Session ownership while querying machine corpora. */
    conversation?: Readonly<{ homeSessions: boolean; daemonEnabled: boolean }>;
    /** `null` when neither transcript provider is admitted for the current context. */
    provider: MemorySearchProviderId | null;
    /** Exact Home target for a `home` provider decision; requests and results key to it. */
    homeServerId: string | null;
    homeReadiness: HomeMemorySearchReadiness | null;
    /**
     * Exact daemon request target for a `daemon` decision: the explicitly selected
     * usable machine and the server scope that routes to it. `null` means no usable
     * explicit target, never an arbitrary first machine.
     */
    daemonTarget: DaemonMemorySearchTargetV1 | null;
    /** Selected identity survives offline admission; it never authorizes a query. */
    selectedDaemonTarget?: DaemonMemorySearchTargetV1;
    /** The only authorization to issue a transcript request for this context. */
    queryAvailable: boolean;
    /**
     * Documents were requested, memory search is on, and no Memory Machine is chosen for this Home: the
     * person's next step is choosing one. It is absent when a chosen Machine merely cannot answer now.
     */
    machineChoiceNeeded?: true;
    unavailableReason: MemorySearchUnavailableReason | null;
}>;

const NO_MEMORY_SEARCH_PROVIDER: MemorySearchProvider = Object.freeze({
    provider: null,
    homeServerId: null,
    homeReadiness: null,
    daemonTarget: null,
    queryAvailable: false,
    unavailableReason: null,
});

function resolveHomeUnavailableReason(
    readiness: HomeMemorySearchReadiness,
): MemorySearchUnavailableReason | null {
    if (readiness === 'indexing') return 'home_indexing';
    if (readiness === 'unavailable') return 'home_unavailable';
    if (readiness === 'unknown') return 'home_unknown';
    return null;
}

export function resolveHomeMemorySearchReadiness(capability: unknown): HomeMemorySearchReadiness {
    if (!capability || typeof capability !== 'object') return 'unknown';
    const parsed = HomeSearchCapabilitiesSchema.safeParse(capability);
    if (!parsed.success) return 'unknown';
    if (parsed.data.reason === 'indexing') return 'indexing';
    if (parsed.data.reason === 'index_unavailable') return 'unavailable';
    if (parsed.data.enabled) return 'ready';
    return 'unknown';
}

/** Shared by the hook and mounted Action: capability alone never admits Home search. */
export function resolveConversationSearchProviders(input: Readonly<{
    homeSearchEnabled: boolean; homeCapability: unknown; daemonEnabled: boolean;
}>): Readonly<{ homeSessions: boolean; daemonEnabled: boolean }> {
    return { homeSessions: input.homeSearchEnabled && resolveHomeMemorySearchReadiness(input.homeCapability) === 'ready',
        daemonEnabled: input.daemonEnabled };
}

/**
 * One contextual transcript-provider decision shared by every search
 * consumer. Home plaintext search is admitted by the server-represented `search`
 * feature plus the Home's own readiness capability; daemon-local memory search is
 * admitted by `memory.search` plus the explicitly selected usable machine. The
 * capability is diagnostic only — it never authorizes a provider on its own — and
 * ordinary Session-only callers retain their exclusive provider decision.
 * Unified conversation callers instead receive Home Session and daemon corpus
 * policies together; the fan-out owner keeps those corpora disjoint.
 *
 * `provider` names the admitted source kind; `queryAvailable` is the only
 * authorization to issue a request. A Home that is admitted but still indexing, or
 * a daemon with no explicitly selected usable machine, therefore keeps its truthful
 * `unavailableReason` instead of silently querying the other source.
 */
export function useMemorySearchProvider(
    target: MemorySearchProviderTarget = { kind: 'ambient' },
    options: Readonly<{ enabled?: boolean; corpora?: readonly MemorySearchCorpusV1[]; conversationSearch?: boolean; scope?: MemorySearchScope }> = {},
): MemorySearchProvider {
    const documentsRequested = options.corpora?.includes('documents') === true;
    const sessionsRequested = options.corpora?.includes('sessions') === true;
    const projectRequested = options.scope?.type === 'project';
    const activeServer = useActiveServerSnapshot();
    const requestedServerId = target.kind === 'exact'
        ? resolveServerProfileScopeIdForIdentifier(target.serverId)
        : '';
    const isAmbient = target.kind === 'ambient';
    const enabled = options.enabled !== false && target.kind !== 'none' && (isAmbient || requestedServerId.length > 0);
    // The Home decision reads the same runtime (focused-Home) snapshot as the
    // capability below, so feature and readiness always describe one Home.
    const homeSearchFeatureEnabled = useFeatureEnabled(enabled ? 'search' : null, requestedServerId
        ? { scopeKind: 'spawn', serverId: requestedServerId }
        : { scopeKind: 'runtime' });
    const daemonMemorySearchEnabled = useFeatureEnabled(enabled ? 'memory.search' : null);
    // This fetch must be independent of profile provenance: its result is the
    // authority used to choose the provider. Only enable the ambient runtime
    // snapshot when no exact serverId was requested.
    const featuresSnapshot = useServerFeaturesRuntimeSnapshot({
        enabled: enabled && requestedServerId.length === 0,
    });
    const scopedFeaturesSnapshot = useServerFeaturesSnapshotForServerId(requestedServerId, {
        enabled: enabled && requestedServerId.length > 0,
    });
    const effectiveFeaturesSnapshot = requestedServerId ? scopedFeaturesSnapshot : featuresSnapshot;
    const activeServerId = requestedServerId || (isAmbient
        ? resolveServerProfileScopeIdForIdentifier(activeServer.serverId)
        : '');
    // Daemon memory search targets the explicitly selected usable machine, never an
    // arbitrary first machine and never an automatic all-machine fanout.
    const daemonTargetEnabled = enabled && daemonMemorySearchEnabled;
    const daemonTargetSelection = useDaemonMemorySearchTargetSelection(daemonTargetEnabled);
    const selectedDaemonServerId = target.kind === 'exact' && target.machineId
        ? requestedServerId
        : daemonTargetSelection.selectedTarget?.serverIdentityId ?? null;
    const selectedDaemonMachineId = target.kind === 'exact' && target.machineId
        ? target.machineId : daemonTargetSelection.selectedTarget?.machineId ?? null;
    const resolvedDaemonTarget = daemonTargetEnabled
        ? requestedServerId
            ? target.kind === 'exact' && target.machineId
                ? resolveDaemonMemorySearchTarget(
                    daemonTargetSelection,
                    { serverId: requestedServerId, machineId: target.machineId },
                )
                : (() => {
                    const selected = resolveDaemonMemorySearchTarget(daemonTargetSelection);
                    return selected && areServerProfileIdentifiersEquivalent(selected.serverId, requestedServerId)
                        ? selected
                        : null;
                })()
            : resolveDaemonMemorySearchTarget(daemonTargetSelection)
        : null;
    const daemonTarget = target.kind === 'exact' && Boolean(target.machineId)
        ? resolvedDaemonTarget
        : daemonTargetSelection.state.kind === 'online'
            ? resolvedDaemonTarget
            : null;
    const daemonServerId = daemonTarget?.serverId ?? null;
    const daemonMachineId = daemonTarget?.machineId ?? null;

    const selectionServesRequestedHome = selectedDaemonServerId !== null
        && (!requestedServerId || areServerProfileIdentifiersEquivalent(selectedDaemonServerId, requestedServerId));
    const machineChoiceNeeded = enabled && documentsRequested && daemonMemorySearchEnabled
        && daemonTarget === null && !selectionServesRequestedHome;
    const decision = React.useMemo((): MemorySearchProvider => {
        if (!enabled) return NO_MEMORY_SEARCH_PROVIDER;
        const capability = effectiveFeaturesSnapshot.status === 'ready'
            ? effectiveFeaturesSnapshot.features.capabilities.homeSearch
            : undefined;
        const nextDaemonTarget = daemonServerId && daemonMachineId
            ? { serverId: daemonServerId, machineId: daemonMachineId }
            : null;
        const resolvedHomeReadiness = resolveHomeMemorySearchReadiness(capability);
        const selectionIdentity = selectedDaemonServerId && selectedDaemonMachineId ? { selectedDaemonTarget: {
            serverId: selectedDaemonServerId, machineId: selectedDaemonMachineId,
        } } : {};
        // Home transcript search has no Project admission contract. Keep the
        // explicitly selected daemon as the only authority, including offline.
        if (projectRequested) return {
            provider: 'daemon', homeServerId: null, homeReadiness: null,
            daemonTarget: nextDaemonTarget, queryAvailable: nextDaemonTarget !== null,
            ...selectionIdentity,
            unavailableReason: nextDaemonTarget ? null : 'daemon_no_target',
        };
        if (options.conversationSearch) {
            const conversation = resolveConversationSearchProviders({ homeSearchEnabled: homeSearchFeatureEnabled,
                homeCapability: capability, daemonEnabled: daemonMemorySearchEnabled });
            const queryAvailable = conversation.homeSessions || conversation.daemonEnabled;
            return { provider: conversation.homeSessions ? 'home' : conversation.daemonEnabled ? 'daemon' : null,
                homeServerId: conversation.homeSessions ? activeServerId : null,
                homeReadiness: resolvedHomeReadiness, daemonTarget: nextDaemonTarget, conversation,
                queryAvailable,
                unavailableReason: !queryAvailable && homeSearchFeatureEnabled
                    ? resolveHomeUnavailableReason(resolvedHomeReadiness) : null };
        }
        // Home indexes transcripts, not attached Artifacts. Document requests
        // use only the explicitly selected daemon; its transport negotiates
        // real document support and reports unavailable coverage for old peers.
        if (documentsRequested && nextDaemonTarget) {
            return {
                ...selectionIdentity,
                provider: 'daemon', homeServerId: null, homeReadiness: null,
                daemonTarget: nextDaemonTarget, queryAvailable: true, unavailableReason: null,
            };
        }
        if (documentsRequested && !sessionsRequested) {
            return {
                ...NO_MEMORY_SEARCH_PROVIDER,
                ...selectionIdentity,
                unavailableReason: 'documents_unavailable',
            };
        }
        const homeCandidate = homeSearchFeatureEnabled && activeServerId.length > 0;
        const homeAdmitted = homeCandidate && resolvedHomeReadiness !== 'unknown';
        const homeReadiness = homeCandidate ? resolvedHomeReadiness : null;
        const readyHome: MemorySearchProvider = {
            ...selectionIdentity,
            provider: 'home',
            homeServerId: activeServerId,
            homeReadiness,
            daemonTarget: null,
            queryAvailable: homeReadiness === 'ready',
            unavailableReason: documentsRequested && homeReadiness === 'ready' ? 'documents_unavailable'
                : homeReadiness === null ? null : resolveHomeUnavailableReason(homeReadiness),
        };
        // 1. An admitted, ready Home owns the context outright.
        if (homeAdmitted && homeReadiness === 'ready') return readyHome;
        // 2. Otherwise the daemon, and only with an explicitly selected usable machine.
        if (daemonMemorySearchEnabled && nextDaemonTarget) {
            return {
                ...selectionIdentity,
                provider: 'daemon',
                homeServerId: null,
                homeReadiness: null,
                daemonTarget: nextDaemonTarget,
                queryAvailable: true,
                unavailableReason: null,
            };
        }
        // 3. Otherwise the truthful section-local state of whichever source is admitted.
        if (homeCandidate) return readyHome;
        if (daemonMemorySearchEnabled) {
            return {
                ...selectionIdentity,
                provider: 'daemon',
                homeServerId: null,
                homeReadiness: null,
                daemonTarget: null,
                queryAvailable: false,
                unavailableReason: 'daemon_no_target',
            };
        }
        return NO_MEMORY_SEARCH_PROVIDER;
    }, [
        enabled,
        options.conversationSearch,
        projectRequested,
        selectedDaemonServerId,
        selectedDaemonMachineId,
        documentsRequested,
        sessionsRequested,
        activeServerId,
        daemonMachineId,
        daemonMemorySearchEnabled,
        daemonServerId,
        effectiveFeaturesSnapshot,
        homeSearchFeatureEnabled,
    ]);
    return React.useMemo(
        () => machineChoiceNeeded ? { ...decision, machineChoiceNeeded: true as const } : decision,
        [decision, machineChoiceNeeded],
    );
}
