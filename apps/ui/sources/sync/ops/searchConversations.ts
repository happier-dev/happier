import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { isMemorySessionSearchHitV1, type MemorySearchQueryV1 } from '@happier-dev/protocol/memory/memorySearch';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { resolveExternalSessionsSourceKeyForDeclaration } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { readAccountSettingsForScope } from '@/sync/domains/state/accountSettingsPersistence';
import { fetchMachineRows, isMachineRowOwnedBy } from '@/sync/engine/machines/syncMachines';
import { isMachineVisibleForSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { ensureSessionMetadataInventoryForServerAccountScope } from '@/sync/domains/session/fetchSessionMetadataInventoryForServerAccountScope';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveVisibleMachinesForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { isMachineReachable } from '@/sync/domains/machines/reachability/machineReachability';
import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { listExternalSessionBrowseProviderIds, resolveExternalSessionBrowseSourceOptions,
    resolveExternalSessionBrowseContentSearchSupported } from '@/components/sessions/external/browse/resolveExternalSessionBrowseSourceOptions';
import { authorizeMemorySearchResult, captureMemorySearchSessionReadAuthority,
    readMemorySearchSessionHydrationConcurrencyLimit } from '@/sync/domains/memory/hydrateMemorySearchSessionTargets';
import { getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { searchConversations, type ConversationSearchSource, type ConversationSearchResult } from '@/sync/domains/search/searchConversations';

const accountProfileAnswer = answerReader(AccountProfileSchema);

/** Reuses History's projected/configured source owner, including connected-account variants. */
export async function readConversationSearchSources(input: Readonly<{
    machineId: string; accountLifetime: ServerAccountScopeLifetime; signal?: AbortSignal;
}>): Promise<readonly ConversationSearchSource[]> {
    const { serverId, accountId } = input.accountLifetime.scope;
    input.signal?.throwIfAborted();
    if (!input.accountLifetime.isCurrent()) return [];
    const inputs = await loadDaemonMergedProjectionInputs({ machineId: input.machineId, serverId, accountLifetime: input.accountLifetime,
        signal: input.signal, sections: DAEMON_AGENT_CATALOG_SECTIONS });
    input.signal?.throwIfAborted();
    const projection = inputs?.pluginProjectionV2;
    if (!projection || !input.accountLifetime.isCurrent()) return [];
    let authority: Awaited<ReturnType<typeof captureMemorySearchSessionReadAuthority>> | null = null;
    try {
        const state = storage.getState();
        const requiresConnectedProfile = Object.values(projection.agentsById).some(agent =>
            agent.externalSessions?.sources.some(source => source.instances?.some(instance => instance.kind === 'connectedServiceProfiles')));
        let profile = areServerAccountScopesEqual(state.profileScope, input.accountLifetime.scope) ? state.profile : null;
        if (!profile && requiresConnectedProfile) {
            authority = await captureMemorySearchSessionReadAuthority({ serverId, accountId });
            const response = await authority.request('/v1/profile', { signal: input.signal });
            if (!response.ok) throw new Error('Conversation sources are unavailable');
            const fetchedProfile = accountProfileAnswer.parse(await response.json());
            if (fetchedProfile.id !== accountId) throw new Error('Conversation sources Account changed');
            profile = fetchedProfile;
        }
        input.signal?.throwIfAborted();
        if (!input.accountLifetime.isCurrent()) return [];
        return listExternalSessionBrowseProviderIds({ accountScope: input.accountLifetime.scope, machineId: input.machineId, projection })
            .flatMap(agentId => resolveExternalSessionBrowseSourceOptions({ accountScope: input.accountLifetime.scope,
                machineId: input.machineId, providerId: agentId, projection, profile, labelsByKey: getConnectedMetadataCatalog(input.accountLifetime.scope).labelsByKey, activeServerId: serverId,
                agentSettings: readAccountSettingsForScope({ scope: input.accountLifetime.scope,
                    focusedScope: state.settingsScope, focusedSettings: state.settings }),
            }).flatMap(option => {
                const declaration = projection.agentsById[agentId]?.externalSessions?.sources.find(source => source.sourceKind === option.source.kind);
                return declaration ? [{ agentId, source: option.source,
                    key: option.key, label: option.label, ...(option.detail ? { detail: option.detail } : {}),
                    sourceKey: resolveExternalSessionsSourceKeyForDeclaration(declaration, option.source),
                    contentSearch: resolveExternalSessionBrowseContentSearchSupported({ providerId: agentId, source: option.source, projection }) }] : [];
            }));
    } finally { await releaseCompletedServerRequest(authority); }
}

/** One exact Account-bound operation shared by the palette, History hooks and mounted Actions. */
export async function searchConversationsForAccount(input: Readonly<{
    query: MemorySearchQueryV1;
    machineIds?: readonly string[];
    mode?: 'auto' | 'indexed' | 'standard';
    retryUnreachableMachines?: boolean;
    accountLifetime: ServerAccountScopeLifetime;
    providers: Readonly<{ homeSessions: boolean; daemonEnabled: boolean }>;
    source?: ConversationSearchSource;
    includeThreads?: boolean;
    signal?: AbortSignal;
    continuation?: NonNullable<ConversationSearchResult['continuations']>[number];
    retrySource?: Parameters<typeof searchConversations>[0]['retrySource'];
    onSources?: (sources: NonNullable<ConversationSearchResult['sources']>) => void;
    onProgress?: (result: ConversationSearchResult) => void;
}>): Promise<ConversationSearchResult> {
    const { serverId, accountId } = input.accountLifetime.scope;
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (input.signal?.aborted || !input.accountLifetime.isCurrent()) abort();
    else input.signal?.addEventListener('abort', abort, { once: true });
    const retirement = input.accountLifetime.onRetire(abort);
    let authority: Awaited<ReturnType<typeof captureMemorySearchSessionReadAuthority>> | null = null;
    try {
        controller.signal.throwIfAborted();
        let inventory: readonly Readonly<{ id: string; active: boolean; activeAt?: number; isShared?: boolean }>[] =
            resolveVisibleMachinesForActiveServerFromState(storage.getState(), { serverId });
        if (inventory.length === 0 && input.machineIds?.length !== 0 && input.query.query.trim()
            && (input.providers.daemonEnabled || input.mode === 'standard' || input.mode === 'auto')) {
            authority = await captureMemorySearchSessionReadAuthority({ serverId, accountId });
            controller.signal.throwIfAborted();
            const credentials = authority.context.credentials;
            if (!credentials) throw new Error('Conversation machine inventory credentials are unavailable');
            inventory = (await fetchMachineRows({ credentials, daemonStateScope: 'active',
                readTransport: authority.readTransport, signal: controller.signal,
                request: (path, init) => authority!.request(path, { ...init, signal: controller.signal }),
            })).filter(row => isMachineVisibleForSelection(row) && isMachineRowOwnedBy(row, accountId));
            controller.signal.throwIfAborted();
        }
        // Memory and other conversations of a shared Machine are its owner's: there is nothing to ask there.
        const machines = (input.machineIds === undefined ? inventory : [...new Set(input.machineIds)]
            .map(id => inventory.find(machine => machine.id === id) ?? { id, active: false, isShared: undefined }))
            .filter(machine => machine.isShared !== true);
        const { query, machineIds } = input;
        const homeSessions = input.providers.homeSessions && machineIds?.length !== 0;
        const readHomeEligibleSessionIds = machineIds ? async () => {
            await ensureSessionMetadataInventoryForServerAccountScope({ scope: input.accountLifetime.scope,
                accountLifetime: input.accountLifetime, signal: controller.signal });
            controller.signal.throwIfAborted();
            const ids = new Set(machineIds);
            return Object.values(readSessionListRowsForServerId(storage.getState().sessionListRowsByServerId, serverId) ?? {})
                .filter(row => typeof row.metadata?.machineId === 'string' && ids.has(row.metadata.machineId))
                .map(row => row.id).filter(id => !query.eligibleSessionIds || query.eligibleSessionIds.includes(id));
        } : undefined;
        const result = await searchConversations({ serverId, accountId, query, readHomeEligibleSessionIds,
            machines: machines.map(machine => ({ id: machine.id, online: isMachineReachable(input.accountLifetime.scope, machine) })),
            retryUnreachableMachines: input.retryUnreachableMachines,
            // Temporary (rpc-lost-ack-1028): restores the pre-perf-r337 Machine cap so search
            // settles while wide fan-out loses relay replies. Remove when that fix lands.
            concurrencyLimit: readMemorySearchSessionHydrationConcurrencyLimit(),
            mode: input.mode, ...input.providers, homeSessions, signal: controller.signal,
            continuation: input.continuation,
            retrySource: input.retrySource,
            includeThreads: input.includeThreads,
            onSources: input.onSources,
            onProgress: input.onProgress,
            readSources: machineId => input.source ? Promise.resolve([input.source])
                : readConversationSearchSources({ machineId, accountLifetime: input.accountLifetime, signal: controller.signal }),
            authorize: async rows => {
                const daemonHits = rows.flatMap(row => row.mode === 'indexed' && row.machineId !== null ? [row.hit] : []);
                // Home search enforced visibility in its captured Account snapshot.
                // Only retained daemon Session hits need a separate visibility read.
                if (!daemonHits.some(isMemorySessionSearchHitV1)) {
                    controller.signal.throwIfAborted();
                    return input.accountLifetime.isCurrent() ? rows : [];
                }
                authority ??= await captureMemorySearchSessionReadAuthority({ serverId, accountId });
                const authorized = await authorizeMemorySearchResult({ result: { v: 1, ok: true, hits: daemonHits },
                    serverId, accountId, authority: authority!, accountLifetime: input.accountLifetime,
                    concurrencyLimit: readMemorySearchSessionHydrationConcurrencyLimit(), signal: controller.signal });
                controller.signal.throwIfAborted();
                const allowed = new Set(authorized.ok ? authorized.hits : []);
                return rows.filter(row => row.mode !== 'indexed' || row.machineId === null || allowed.has(row.hit));
            },
        });
        controller.signal.throwIfAborted();
        return result;
    } finally {
        retirement.dispose();
        input.signal?.removeEventListener('abort', abort);
        await releaseCompletedServerRequest(authority);
    }
}
