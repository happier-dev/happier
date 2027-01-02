import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { resolveHomeListDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { notifyLocalServicePublicPreviewChange } from '@/sync/domains/local/services/publicPreview/changes';
import { attachManagedSessionHumanPresenceSocket } from '@/sync/domains/session/humanPresence/attachManagedSessionHumanPresenceSocket';
import { attachManagedSessionConsumptionSocket } from '@/sync/runtime/attachManagedSessionConsumptionSocket';
import { captureHomeCredentialRecovery, getHomeAccountChangeDemandedServerIds, subscribeHomeAccountChangeDemand, invalidateHomeAccountReadJoins, publishHomeAccountChange, publishHomeAccountChangeForRouting, publishHomeAccountChangeWake, publishSessionRecordHistorySocketUpdate, type HomeAccountChangeEvent } from './homeAccountChange';
import { EphemeralUpdateSchema, updateContainerAnswer } from '@happier-dev/protocol/updates';
import { notifyExecutionRunActivityFromUpdate, notifyExecutionRunActivityReconnect } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1 } from '@happier-dev/protocol/execution/runs/activityV1';
import { notifyScmDiffSummaryResultActivity } from '@/sync/ops/scmDiffSummary/resultActivity';
import {
    TokenStorage,
    areCredentialsEqual,
    type AuthCredentials,
    subscribeHomeCredentialMutations,
} from '@/auth/storage/tokenStorage';
import { Encryption, captureEncryptionGenerationCurrentness } from '@/sync/encryption/encryption';
import { getActionOperation } from '@/sync/ops/actionOperations';
import { resolveScopedAccountEncryption, resolveSessionContentReader } from '@/sync/encryption/scopedAccountEncryption';
import { AccountEncryptionMaterialUnavailableError } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { fetchAndApplyMachines, type MachineDataKeyCacheEntry, type MachineInventorySelectionMode } from '@/sync/engine/machines/syncMachines';
import type { MachineActivityUpdate } from '@/sync/domains/machines/machineActivity';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { fetchAndApplySessions } from '@/sync/engine/sessions/sessionSnapshot';
import { ensureSessionDisplayProjectionsForRead } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';
import { fetchAndApplySessionById } from '@/sync/engine/sessions/sessionById';
import { buildPendingChangedSessionPatch } from '@/sync/engine/socket/pendingChangedSessionPatch';
import { applyUsageSocketUpdate } from '@/sync/engine/socket/usageUpdates';
import { notifyTeamCredentialUsageChanged } from '@/sync/engine/teams/teamCredentialUsageChanges';
import { buildCacheOnlyDurableMessageProjectionPatch, shouldRefreshViewerAfterNewMessage } from '@/sync/engine/socket/durableMessageProjection';
import type { ApiUpdateContainer } from '@/sync/api/types/apiTypes';
import { captureSessionListRetirementFence, wasSessionRetiredSinceFence } from '@/sync/store/domains/sessions';
import { readSessionDetailAccessProjectionVersion } from '@/sync/api/session/sessionDetailAccessProjection';
import { getScopedSessionByIdEncryption } from './serverScopedRpc/fetchSessionByIdWithServerScope';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { resolveUiClientEncryptionRequirementForScope } from '@/sync/domains/settings/clientEncryptionRequirement';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { clearMachineRequestReachabilityForMachine, clearMachineRequestReachabilityForScope } from '@/sync/domains/machines/reachability/machineReachability';
import {
    getEffectiveServerSelectionFromRawSettings,
    type RawServerSelectionSettings,
} from '@/sync/domains/server/selection/serverSelectionResolution';
import type { ServerSelectionSettingsLike } from '@/sync/domains/server/selection/serverSelectionTypes';
import {
    areServerProfileIdentifiersEquivalent,
    captureServerProfileScopeResolver,
    getServerProfileById,
    listServerProfiles,
    resolveProfileSelectedHomeApplicationOrigin,
    resolveSavedProfileConnectionAddress,
    resolveServerProfileScopeId,
    resolveServerProfileScopeIdForIdentifier,
    subscribeServerProfiles,
} from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    loadEffectiveHomeViewState,
    subscribeEffectiveHomeViewState,
} from '@/sync/domains/server/selection/homeViewSelectionState';
import {
    listServerProfileScopeIds,
    normalizeServerSelectionSettingsForProfileScopeIds,
} from '@/sync/domains/server/selection/serverSelectionProfileScopeIds';
import {
    getAppliedActiveServerId,
    isAppliedActiveServerRuntimeAvailable,
    subscribeAppliedActiveServer,
    subscribeApplyingActiveServer,
} from '@/sync/runtime/orchestration/connectionManager';
import { storage } from '@/sync/domains/state/storageStore';
import { resolveWarmCacheAccountScope } from '@/sync/domains/state/warmCachePersistence';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import { resolveSavedHomeRuntimeOrigin } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import { canonicalizeServerUrl, createServerUrlComparableKey, resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { invalidateCachedTransferRoutesForServer } from '@/sync/domains/transfers/runtime/transferRouteCache';
import type { ConcurrentSessionListCacheEntry } from '@/sync/domains/session/listing/concurrentSessionListCache';
import { classifySessionListFailure } from '@/sync/domains/session/listing/sessionListFailure';
import {
    areSessionListHomeObservationsEqual,
    type SessionListHomeObservation,
} from '@/sync/domains/session/listing/sessionListHomeObservation';
import { buildMachineDisplayRenderableFromMachine } from '@/sync/domains/machines/machineDisplayRenderable';
import {
    buildSessionListRenderableFromSession,
    type SessionListRenderableSession,
} from '@/sync/domains/session/listing/sessionListRenderable';
import {
    buildMachineDisplaysByIdFromMachineList,
    buildSessionListIndexWithServerScope,
} from '@/sync/store/sessionListIndex/buildSessionListIndexWithServerScope';
import {
    isRetryOfKnownFailure,
    type ManagedConnectionState,
    type ManagedConnectionTransport,
    type ManagedConnectionSupervisor,
} from '@happier-dev/connection-supervisor';
import type { ClientEncryptionRequirement} from '@happier-dev/protocol/encryption/clientEncryptionRequirement';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import {
    acquireServerReachabilitySupervisor,
    invalidateServerReachabilitySupervisor,
    isServerReachabilityNetworkAllowed,
    recoverServerReachabilityCarrier,
    reportSocketBearerRejection,
    subscribeServerReachabilityNetworkAllowed,
    subscribeServerReachabilityState,
} from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { isTransientHomeCarrierFailure } from '@/sync/runtime/homeCarrierPolicy';
import { createSocketConnectionSupervisor } from '@/sync/runtime/connectivity/createSocketConnectionSupervisor';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { bindAccountEncryptionObservation, matchesAccountEncryptionObservationCredentials, readAccountEncryptionObservationBinding, type AccountEncryptionObservationBinding } from '@/sync/http/accountEncryptionObservationBinding';
import { createSocketAccountEncryptionObservation } from '@/sync/api/account/apiAccountEncryptionMode';
import { createCapturedServerReadTransport, type CapturedServerReadTransport } from './serverScopedRpc/capturedServerReadTransport';
import {
    resolveServerScopedTransport,
    type ResolvedServerScopedTransport,
} from './serverScopedRpc/resolveServerScopedTransport';
import { startNativeLoopbackTunnelRuntimeAppStateLifecycle } from '@/sync/runtime/nativeLoopbackTunnels/runtime';
import { subscribeIrohHomeTunnelRecoveryRequired } from '@/sync/runtime/nativeIrohTunnels';
import { subscribeHomeClientCertificateEndpointRecovery } from '@/sync/runtime/homeClientCertificates/runtime';
import {
    createConcurrentServerSocketTransport,
    type ConcurrentServerSocket,
} from './concurrentServerConnections/createConcurrentServerSocketTransport';
import {
    classifyConcurrentSessionCacheUpdate,
    isAccountChangeUpdate,
} from './concurrentSessionCacheUpdateClassifier';
import { areStoredMachinesEqual } from '@/sync/store/domains/areStoredMachinesEqual';
import { publishMachineWorkSummaryChanged } from '@/sync/store/domains/machines';
import { indexMachineInventory } from '@/sync/store/domains/machines/machineInventory';
import { registerExternalSessionStatusDemandTransport } from './externalSessions/externalSessionStatusDemandCoordinator';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import {
    schedulePushTokenReconciliation,
    schedulePushTokenReconciliationForHome,
    startPushTokenReconciliation,
    stopPushTokenReconciliation,
} from '@/sync/engine/account/syncAccount';
import { expireFailedServerFeaturesSnapshotForConnect, refreshAuthenticatedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveSessionListQueryPageDemand, type SessionListQueryPageRequest } from '@/sync/domains/session/listing/sessionListQueryController';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { HappyError } from '@/utils/errors/errors';
import { parseToken } from '@/utils/auth/parseToken';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { normalizeActionOperationEphemeralIngress } from '@/sync/domains/actionOperations/actionOperationEphemeralIngress';
import { publishSessionMessageReplyInvalidation, publishSessionMessageRepliesReconnected } from '@/sync/runtime/sessionMessageReplyInvalidation';
import { consumeActionOperationSnapshotPush } from '@/sync/domains/actionOperations/consumeActionOperationSnapshotPush';
import { actionOperationPresentationCoordinator } from '@/components/inbox/actionOperations/actionOperationPresentationRuntime';
import {
    advanceOrdinarySessionListFrontier,
    EMPTY_ORDINARY_SESSION_LIST_FRONTIER,
    resolveOrdinarySessionListContinuation,
    type OrdinarySessionListFrontier,
} from '@/sync/engine/sessions/ordinarySessionListFrontier';
import type { OrdinarySessionListLifecycle } from '@/sync/domains/session/listing/ordinarySessionListHomeState';
import { computeNextSessionSeqFromUpdate } from '@/sync/domains/session/sequence/realtimeSessionSeq';
import { placeSessionListRows } from '@/sync/domains/session/listing/sessionListRowPlacement';
import { invalidateSessionListQueryHome } from '@/sync/domains/session/listing/sessionListQueryInvalidation';
import { resolveSessionLiveConsumption } from '@/sync/runtime/sessionLiveConsumption';
import { isAbortError } from '@/sync/http/abortError';

const ephemeralReader = answerReader(EphemeralUpdateSchema);

type ConcurrentTarget = Readonly<{
    id: string;
    /** Visible Account readers share the connection without a Session snapshot. */
    observationOnly?: true;
    queryRows?: true;
    machineInventory?: true;
    serverUrl: string;
    serverName: string;
    homeConnectionDescriptor?: HomeConnectionDescriptorV1;
    transportConfigKey?: string;
    canonicalServerUrl?: string;
}>;

type ConcurrentSelectionSettings = ServerSelectionSettingsLike;

function toRawConcurrentSelectionSettings(settings: ConcurrentSelectionSettings): RawServerSelectionSettings {
    return {
        serverSelectionGroups: settings.serverSelectionGroups ?? null,
        serverSelectionActiveTargetKind: settings.serverSelectionActiveTargetKind ?? null,
        serverSelectionActiveTargetId: settings.serverSelectionActiveTargetId ?? null,
    };
}

type ConcurrentRefreshIntent = 'machines' | 'refresh' | 'continue' | 'replace';

type ManagedConcurrentServer = {
    id: string;
    snapshotDemanded: boolean;
    queryRowsDemanded: boolean;
    machineInventoryDemanded: boolean;
    serverUrl: string;
    serverName: string;
    readonly homeConnectionDescriptor?: HomeConnectionDescriptorV1;
    credentials: AuthCredentials;
    socket: ConcurrentServerSocket | null;
    hasConnectedSessionSocket: boolean;
    socketTransport: ManagedConnectionTransport | null;
    socketSupervisor: ManagedConnectionSupervisor | null;
    accountEncryptionObservation: ReturnType<typeof createSocketAccountEncryptionObservation> | null;
    reachabilityUnsubscribe: (() => void) | null;
    reachabilityRelease: (() => Promise<void>) | null;
    reachabilityAcquireGeneration: number;
    reachabilityState: ManagedConnectionState;
    detachSocketTransportListeners: Array<() => void>;
    encryption: Encryption | null;
    sessionDataKeys: Map<string, Uint8Array>;
    sessionDataKeyEnvelopes: Map<string, string>;
    machineDataKeys: Map<string, MachineDataKeyCacheEntry>;
    machineRefreshIds: Set<string> | null;
    irohLease: ResolvedServerScopedTransport | null;
    /** This managed Home owns its cold retry and any terminal result until its target changes. */
    carrierRecovery: AbortController | null;
    transportConfigKey: string | null;
    refreshQueued: ConcurrentRefreshIntent | null;
    refreshInFlight: Promise<void> | null;
    refreshAbortController: AbortController | null;
    refreshTimer: ReturnType<typeof setTimeout> | null;
    refreshTimerIntent: ConcurrentRefreshIntent | null;
    sessionListFrontier: OrdinarySessionListFrontier;
    /** One applied ordinary page has landed for this Home since it was managed. */
    hasFetchedSessionListSnapshot: boolean;
    /**
     * Time of this Home's last successful ordinary Session-list observation. Kept in memory and
     * published to the store only on a phase transition, so repeated successful observations
     * never rewrite state for a timestamp nothing currently renders.
     */
    lastSessionListSuccessAt: number | null;
};

const REFRESH_DEBOUNCE_MS = 600;

const managedServers = new Map<string, ManagedConcurrentServer>();
const sessionListQueryAvailabilityListeners = new Set<(serverId: string) => void>();

/** Identity discovery changes a Home's routing label, not its existing Account runtime. */
function getManagedServer(serverId: string): ManagedConcurrentServer | undefined {
    const canonicalId = resolveServerProfileScopeIdForIdentifier(serverId);
    return managedServers.get(canonicalId) ?? managedServers.get(serverId)
        ?? [...managedServers.values()].find(entry => areServerProfileIdentifiersEquivalent(entry.id, canonicalId));
}

/** Pending acquisitions and focused transfers can retain a projection without a transport. */
function readConcurrentHomeIds(): ReadonlySet<string> {
    return new Set([
        ...managedServers.keys(),
        ...Object.keys(storage.getState().concurrentSessionListCacheByServerId ?? {}),
    ]);
}

function readCredentialAccountId(credentials: AuthCredentials): string | null {
    try {
        return parseToken(credentials.token);
    } catch {
        return null;
    }
}

/**
 * Before the focused runtime is applied (a cold restore still preparing its carrier,
 * or a Home that cannot be reached), the focused Home's rows come only from Sync's
 * local warm-cache phase, which is keyed by the credential's own Account. That key
 * is the proof of their Account; without it the rows were cleared, and the empty
 * membership then deleted the persisted cache, so an offline reload came up empty.
 */
function readFocusedHomeLocalRowsAccountId(serverId: string): string | null {
    if (!areServerProfileIdentifiersEquivalent(getActiveServerSnapshot().serverId, serverId)) return null;
    return resolveWarmCacheAccountScope(null);
}

/** Retained rows are trusted only while an existing runtime (or Account-keyed local restore) proves their Account. */
function retireReplacedSessionListAccount(serverId: string, accountId: string | null): boolean {
    const entry = getManagedServer(serverId);
    const activeScope = entry ? null : getActiveServerAccountScope();
    const existingAccountId = entry
        ? readCredentialAccountId(entry.credentials)
        : activeScope && areServerProfileIdentifiersEquivalent(activeScope.serverId, serverId)
            ? activeScope.accountId
            : readFocusedHomeLocalRowsAccountId(serverId);
    if (accountId && existingAccountId === accountId) return false;
    // Stop the old publisher before withdrawing its rows, membership and frontier.
    // This also fences a late HTTP/hydration completion from the previous Account.
    if (entry) stopManagedServer(serverId);
    storage.getState().clearSessionListRowsForServerScope(serverId);
    clearConcurrentMachineListCache(serverId, { retireAccount: true });
    updateConcurrentSessionListCache({ serverId, entry: null });
    return entry !== undefined;
}

/** Validate a consumer binding through the runtime that owns the retained corpus. */
export function prepareSessionListAccountScope(scope: ServerAccountScope): void {
    const serverId = normalizeServerId(scope.serverId);
    if (!serverId) return;
    if (retireReplacedSessionListAccount(serverId, scope.accountId)) scheduleReconcile();
}

function areAuthCredentialsEquivalent(a: AuthCredentials, b: AuthCredentials): boolean {
    return a === b || resolveAuthCredentialsScopeKey(a) === resolveAuthCredentialsScopeKey(b);
}
let started = false;
let storageUnsubscribe: (() => void) | null = null;
let activeServerUnsubscribe: (() => void) | null = null;
let applyingActiveServerUnsubscribe: (() => void) | null = null;
let serverProfilesUnsubscribe: (() => void) | null = null;
let homeViewStateUnsubscribe: (() => void) | null = null;
let homeCredentialMutationsUnsubscribe: (() => void) | null = null;
let homeAccountDemandUnsubscribe: (() => void) | null = null;
let networkAllowedUnsubscribe: (() => void) | null = null;
let carrierRecoveryUnsubscribe: (() => void) | null = null;
let reconcileTimer: ReturnType<typeof setTimeout> | null = null;
let reconcileRequestRevision = 0;
let applyingActiveServerId = '';

function normalizeServerUrl(url: string): string {
    return canonicalizeServerUrl(String(url ?? ''));
}

function normalizeServerId(value: unknown): string {
    return String(value ?? '').trim();
}

function readConcurrentSelectionSettings(): ConcurrentSelectionSettings {
    const homeViewState = loadEffectiveHomeViewState();
    if (homeViewState) {
        return {
            serverSelectionGroups: homeViewState.groups,
            serverSelectionActiveTargetKind: homeViewState.activeTargetKind,
            serverSelectionActiveTargetId: homeViewState.activeTargetId,
        };
    }
    const settings = storage.getState().settings;
    return {
        serverSelectionGroups: Array.isArray(settings.serverSelectionGroups)
            ? settings.serverSelectionGroups
            : [],
        serverSelectionActiveTargetKind:
            settings.serverSelectionActiveTargetKind === 'server'
            || settings.serverSelectionActiveTargetKind === 'group'
                ? settings.serverSelectionActiveTargetKind
                : null,
        serverSelectionActiveTargetId: typeof settings.serverSelectionActiveTargetId === 'string'
            ? settings.serverSelectionActiveTargetId
            : null,
    };
}

function createServerRequest(
    entry: ManagedConcurrentServer,
    observeResponse: (response: Response) => void,
    signal?: AbortSignal,
): (path: string, init?: RequestInit) => Promise<Response> {
    const request = createServerFetchAtEndpoint({
        endpointUrl: entry.serverUrl,
        ...(entry.irohLease ? { runtimeOrigin: entry.irohLease.runtimeOrigin } : {}),
        ...(entry.irohLease?.homeCarrier ? { homeCarrier: entry.irohLease.homeCarrier } : {}),
        ...(entry.irohLease?.certificateEndpoint ? { certificateEndpoint: entry.irohLease.certificateEndpoint } : {}),
        credentials: entry.credentials,
        superviseReachability: true,
        accountEncryptionObservation: entry.accountEncryptionObservation?.binding,
        serverId: entry.id,
        signal,
    });
    const observedRequest = async (path: string, init?: RequestInit) => {
        const requestPath = String(path ?? '').startsWith('/') ? String(path) : `/${String(path ?? '')}`;
        const response = await request(requestPath, init);
        observeResponse(response);
        return response;
    };
    return bindAccountEncryptionObservation(observedRequest, readAccountEncryptionObservationBinding(request, entry.credentials) ?? undefined);
}

/** Existing secondary runtime is the sole source of an admitted inactive Home binding. */
export function getConcurrentAccountEncryptionObservationBinding(
    serverId: string,
    credentials: AuthCredentials,
): AccountEncryptionObservationBinding | null {
    const binding = getManagedServer(serverId)?.accountEncryptionObservation?.binding;
    return binding && matchesAccountEncryptionObservationCredentials(binding, credentials) && binding.isCurrent() ? binding : null;
}

export function resolveConcurrentTargets(params: Readonly<{
    activeServerId: string;
    profiles: ReadonlyArray<Readonly<{
        id: string;
        serverUrl: string;
        name: string;
        serverIdentityId?: string | null;
        legacyServerIds?: readonly string[];
        homeConnectionDescriptor?: HomeConnectionDescriptorV1;
        canonicalServerUrl?: string;
        savedAddressKey?: string;
        selectedHomeApplicationOrigin?: string;
    }>>;
    settings: ConcurrentSelectionSettings;
    observedServerIds?: readonly string[];
    queryRowServerIds?: readonly string[];
    machineInventoryServerIds?: readonly string[];
}>): ConcurrentTarget[] {
    const selection = getEffectiveServerSelectionFromRawSettings({
        activeServerId: params.activeServerId,
        availableServerIds: listServerProfileScopeIds(params.profiles),
        settings: normalizeServerSelectionSettingsForProfileScopeIds(
            toRawConcurrentSelectionSettings(params.settings),
            params.profiles,
        ),
    });
    // The active Home may be named by its profile id or a legacy id while targets
    // are keyed by stable identity; it is never also a secondary target, whatever
    // address (e.g. an unreachable canonical one) it advertises.
    const activeProfile = params.profiles.find(profile => profile.id === params.activeServerId
        || resolveServerProfileScopeId(profile) === params.activeServerId
        || profile.legacyServerIds?.includes(params.activeServerId));
    const activeScopeIds = new Set([params.activeServerId, ...(activeProfile ? [resolveServerProfileScopeId(activeProfile)] : [])]);
    // A single chosen Home counts too: a link can open another Home's page while the list keeps showing the chosen one.
    const selected = new Set(selection.serverIds);
    const demanded = new Set((params.observedServerIds ?? []).map(resolveServerProfileScopeIdForIdentifier));
    const queryRows = new Set((params.queryRowServerIds ?? []).map(resolveServerProfileScopeIdForIdentifier));
    const machineInventories = new Set((params.machineInventoryServerIds ?? []).map(resolveServerProfileScopeIdForIdentifier));
    for (const activeScopeId of activeScopeIds) {
        selected.delete(activeScopeId);
        demanded.delete(activeScopeId);
    }
    if (selected.size === 0 && demanded.size === 0) {
        return [];
    }
    const targets: ConcurrentTarget[] = [];
    for (const profile of params.profiles) {
        const scopeId = resolveServerProfileScopeId(profile);
        if (!selected.has(scopeId) && !demanded.has(scopeId)) continue;
        const serverUrl = normalizeServerUrl(profile.canonicalServerUrl ?? profile.serverUrl);
        if (!serverUrl) continue;
        targets.push({
            id: scopeId,
            ...(!selected.has(scopeId) ? { observationOnly: true as const } : {}),
            ...(queryRows.has(scopeId) ? { queryRows: true as const } : {}),
            ...(!selected.has(scopeId) && machineInventories.has(scopeId) ? { machineInventory: true as const } : {}),
            serverUrl,
            serverName: resolveHomeListDisplayLabel(profile, scopeId),
            ...(profile.canonicalServerUrl ? { canonicalServerUrl: serverUrl } : {}),
            ...(profile.homeConnectionDescriptor || profile.savedAddressKey
                ? { transportConfigKey: JSON.stringify([profile.homeConnectionDescriptor, profile.savedAddressKey, profile.selectedHomeApplicationOrigin]) }
                : {}),
            ...(profile.homeConnectionDescriptor
                ? {
                    homeConnectionDescriptor: profile.homeConnectionDescriptor,
                    canonicalServerUrl: serverUrl,
                }
                : {}),
        });
    }
    return targets;
}

async function getOrCreateEncryption(entry: ManagedConcurrentServer): Promise<Encryption | null> {
    // The scoped owner alone admits and retires material. Validate custody on
    // each demand so a retained entry cannot replace a newer credential owner.
    const capturedCredentialScopeKey = resolveAuthCredentialsScopeKey(entry.credentials);
    const credentials = await TokenStorage.getCredentialsForServerUrl(entry.serverUrl, { serverId: entry.id });
    if (!isManagedServerActive(entry) || !credentials
        || resolveAuthCredentialsScopeKey(entry.credentials) !== capturedCredentialScopeKey
        || !areCredentialsEqual(credentials, entry.credentials)) {
        throw new AccountEncryptionMaterialUnavailableError('The concurrent Home credential was retired');
    }
    entry.encryption = await resolveScopedAccountEncryption({
        serverId: entry.id, serverUrl: entry.serverUrl, credentials,
    });
    return entry.encryption;
}

function compactSessionListRowsForViewData(
    input: Readonly<Record<string, SessionListRenderableSession | null | undefined>>,
): Record<string, SessionListRenderableSession> {
    const out: Record<string, SessionListRenderableSession> = {};
    for (const sessionId in input) {
        const row = input[sessionId];
        if (row) {
            out[sessionId] = row;
        }
    }
    return out;
}

function readOrdinarySessionListRowsForServer(
    state: ReturnType<typeof storage.getState>,
    serverId: string,
): Readonly<Record<string, SessionListRenderableSession>> {
    const rows = state.sessionListRowsByServerId?.[serverId] ?? {};
    const membership = state.ordinarySessionListMembershipByServerId?.[serverId] ?? [];
    if (membership.length === Object.keys(rows).length && membership.every((sessionId) => Boolean(rows[sessionId]))) {
        return rows;
    }
    return Object.fromEntries(membership.flatMap((sessionId) => {
        const row = rows[sessionId];
        return row ? [[sessionId, row] as const] : [];
    }));
}

function updateConcurrentSessionListCache(params: Readonly<{
    serverId: string;
    entry: ConcurrentSessionListCacheEntry | null;
}>): void {
    storage.setState((state) => {
        const serverId = normalizeServerId(params.serverId);
        if (!serverId) {
            return state;
        }

        const previous = state.concurrentSessionListCacheByServerId?.[serverId];
        const next = params.entry;

        if (previous === next) {
            return state;
        }

        if (previous && next) {
            const previousName = String(previous.serverName ?? '').trim() || null;
            const nextName = String(next.serverName ?? '').trim() || null;
            if (
                previousName === nextName
                && areSessionListHomeObservationsEqual(previous.listObservation, next.listObservation)
            ) {
                return state;
            }
        }

        return {
            ...state,
            concurrentSessionListCacheByServerId: {
                ...state.concurrentSessionListCacheByServerId,
                [serverId]: next,
            },
        };
    });
}

/**
 * Publishes the exact Home's raw list observation. This is the ordinary-Home half of Lane 07's one
 * currentness fact: `SessionListQueryHomeState` supplies it for query-backed Homes, and every
 * surface projects both through `buildSessionContextFacts` rather than timing its own staleness.
 */
function publishConcurrentSessionListObservation(params: Readonly<{
    entry: ManagedConcurrentServer;
    phase: SessionListHomeObservation['phase'];
    failure?: SessionListHomeObservation['failure'];
}>): void {
    if (!params.entry.snapshotDemanded) return;
    const serverId = normalizeServerId(params.entry.id);
    if (!serverId) return;
    updateConcurrentSessionListCache({
        serverId,
        entry: {
            serverName: String(params.entry.serverName ?? '').trim() || null,
            listObservation: {
                phase: params.phase,
                lastSuccessAt: params.entry.lastSessionListSuccessAt,
                ...(params.phase === 'error' && params.failure ? { failure: params.failure } : {}),
            },
        },
    });
}

function publishConcurrentSessionListTargetObservation(params: Readonly<{
    target: ConcurrentTarget;
    phase: SessionListHomeObservation['phase'];
}>): void {
    if (params.target.observationOnly) return;
    const serverId = normalizeServerId(params.target.id);
    if (!serverId) return;
    const previous = storage.getState().concurrentSessionListCacheByServerId?.[serverId];
    updateConcurrentSessionListCache({
        serverId,
        entry: {
            serverName: String(params.target.serverName ?? '').trim() || null,
            listObservation: {
                phase: params.phase,
                lastSuccessAt: previous?.listObservation?.lastSuccessAt ?? null,
            },
        },
    });
}

/**
 * One successful Session-list observation for this exact Home. The timestamp always advances in
 * memory; the store is only rewritten when the published phase is not already `ready`, because a
 * current Home renders no last-updated words.
 */
function noteConcurrentSessionListObserved(entry: ManagedConcurrentServer): void {
    entry.lastSessionListSuccessAt = Date.now();
    const serverId = normalizeServerId(entry.id);
    if (!serverId) return;
    const published = storage.getState().concurrentSessionListCacheByServerId?.[serverId];
    if (
        published?.listObservation?.phase === 'ready'
        && (String(published.serverName ?? '').trim() || null) === (String(entry.serverName ?? '').trim() || null)
    ) {
        return;
    }
    publishConcurrentSessionListObservation({ entry, phase: 'ready' });
}

function isConcurrentHomePresentationSettled(entry: ManagedConcurrentServer): boolean {
    const state = storage.getState();
    return state.machineListStatusByServerId[entry.id] === 'idle'
        && (!entry.snapshotDemanded || state.concurrentSessionListCacheByServerId?.[entry.id]?.listObservation?.phase === 'ready');
}

function areMachineListsEqual(previous: Machine[] | null | undefined, next: Machine[] | null | undefined): boolean {
    if (previous === next) return true;
    if (!Array.isArray(previous) || !Array.isArray(next)) return previous === next;
    if (previous.length !== next.length) return false;

    for (let index = 0; index < previous.length; index += 1) {
        if (!areStoredMachinesEqual(previous[index], next[index])) return false;
    }

    return true;
}

function updateConcurrentMachineListCache(input: {
    serverId: string;
    machines: Machine[] | null;
    status?: 'idle' | 'loading' | 'signedOut' | 'error';
    authoritative?: boolean;
    inventoryChangedAtOwner?: boolean;
}): void {
    storage.setState((state) => {
        const serverId = normalizeServerId(input.serverId);
        if (!serverId) {
            return state;
        }

        const nextMachineListByServerId = (() => {
            const previous = state.machineListByServerId?.[serverId];
            let nextMachines = input.machines;

            if (Array.isArray(input.machines) && !input.authoritative) {
                if (!Array.isArray(previous) || previous.length === 0) {
                    nextMachines = input.machines;
                } else {
                    // SWR merge: keep older machines that are missing from this refresh response.
                    // This avoids confusing "disappear then reappear" flicker if a server returns a
                    // partial list transiently.
                    const nextIds = new Set(input.machines.map((m) => m.id));
                    if (nextIds.size === 0) {
                        nextMachines = previous;
                    } else {
                        const merged: Machine[] = [...input.machines];
                        for (const machine of previous) {
                            if (!nextIds.has(machine.id)) {
                                merged.push(machine);
                            }
                        }
                        nextMachines = merged;
                    }
                }
            }

            if (previous !== undefined && areMachineListsEqual(previous, nextMachines)) {
                return state.machineListByServerId;
            }

            return {
                ...state.machineListByServerId,
                [serverId]: nextMachines,
            };
        })();
        const nextMachineListStatusByServerId = input.status === undefined || state.machineListStatusByServerId?.[serverId] === input.status
            ? state.machineListStatusByServerId
            : {
                ...state.machineListStatusByServerId,
                [serverId]: input.status,
            };

        const nextIndexByServerId = (() => {
            if (nextMachineListByServerId === state.machineListByServerId && !input.inventoryChangedAtOwner) {
                return state.sessionListIndexByServerId;
            }

            const rows = readOrdinarySessionListRowsForServer(state, serverId);
            if (Object.keys(rows).length === 0) {
                return state.sessionListIndexByServerId;
            }

            const serverName = state.concurrentSessionListCacheByServerId?.[serverId]?.serverName ?? undefined;
            const previousIndexByServerId = state.sessionListIndexByServerId ?? {};
            const index = buildSessionListIndexWithServerScope({
                sessions: compactSessionListRowsForViewData(rows),
                machines: buildMachineDisplaysByIdFromMachineList(nextMachineListByServerId?.[serverId]),
                layoutV1: state.settings.sessionListLayoutV1,
                serverScope: {
                    serverId,
                    serverName,
                },
                previousIndex: previousIndexByServerId[serverId] ?? null,
            });
            if (previousIndexByServerId[serverId] === index) {
                return previousIndexByServerId;
            }
            return {
                ...previousIndexByServerId,
                [serverId]: index,
            };
        })();

        if (
            nextMachineListByServerId === state.machineListByServerId
            && nextMachineListStatusByServerId === state.machineListStatusByServerId
            && nextIndexByServerId === state.sessionListIndexByServerId
        ) {
            return state;
        }

        return {
            ...state,
            machineListByServerId: nextMachineListByServerId,
            machineRecordsByServerId: nextMachineListByServerId === state.machineListByServerId
                ? state.machineRecordsByServerId
                : { ...state.machineRecordsByServerId,
                    [serverId]: indexMachineInventory(nextMachineListByServerId[serverId]) },
            machineListStatusByServerId: nextMachineListStatusByServerId,
            sessionListIndexByServerId: nextIndexByServerId,
        };
    });
}

function isFocusedHomeProjectionRetained(serverId: string): boolean {
    const activeServerId = normalizeServerId(getAppliedActiveServerId());
    const stagedServerId = normalizeServerId(getActiveServerSnapshot().serverId);
    // A profile notification can reconcile the staged destination before the
    // focused owner publishes "applying". Stop its secondary transport, but
    // retain its proven corpus for that transfer. Account replacement still
    // withdraws rows directly through retireReplacedSessionListAccount.
    if (areServerProfileIdentifiersEquivalent(serverId, applyingActiveServerId)) return true;
    if (stagedServerId
        && !areServerProfileIdentifiersEquivalent(stagedServerId, activeServerId)
        && areServerProfileIdentifiersEquivalent(serverId, stagedServerId)) return true;
    return (
        isAppliedActiveServerRuntimeAvailable()
        && areServerProfileIdentifiersEquivalent(serverId, activeServerId)
    );
}

function clearConcurrentSessionListCache(serverIdRaw: string): void {
    const serverId = normalizeServerId(serverIdRaw);
    if (!serverId || isFocusedHomeProjectionRetained(serverId)) return;
    storage.setState((state) => {
        const current = state.concurrentSessionListCacheByServerId ?? {};
        if (!(serverId in current)) return state;

        const next = { ...current };
        delete next[serverId];

        return {
            ...state,
            concurrentSessionListCacheByServerId: next,
        };
    });
    storage.getState().clearSessionListRowsForServerScope(serverId);
}

function clearConcurrentMachineListCache(serverIdRaw: string, options?: Readonly<{ retireAccount: true }>): void {
    const serverId = normalizeServerId(serverIdRaw);
    if (!serverId || !options?.retireAccount && isFocusedHomeProjectionRetained(serverId)) return;
    storage.setState((state) => {
        if (!(serverId in state.machineListByServerId)
            && !(serverId in state.machineRecordsByServerId)
            && !(serverId in state.machineListStatusByServerId)
            && !(serverId in state.machinePresenceByServerId)) {
            return state;
        }

        const nextMachines = { ...state.machineListByServerId };
        const nextRecords = { ...state.machineRecordsByServerId };
        const nextStatuses = { ...state.machineListStatusByServerId };
        const nextPresence = { ...state.machinePresenceByServerId };
        delete nextMachines[serverId];
        delete nextRecords[serverId];
        delete nextStatuses[serverId];
        delete nextPresence[serverId];

        return {
            ...state,
            machineListByServerId: nextMachines,
            machineRecordsByServerId: nextRecords,
            machineListStatusByServerId: nextStatuses,
            machinePresenceByServerId: nextPresence,
        };
    });
}

async function refreshServerSnapshot(
    entry: ManagedConcurrentServer,
    signal: AbortSignal | undefined,
    intent: ConcurrentRefreshIntent,
    requestedMachineIds?: readonly string[],
    selectionMode?: MachineInventorySelectionMode,
): Promise<Readonly<{ sessions: PromiseSettledResult<void>; machines: PromiseSettledResult<void> }> | undefined> {
    const startedAt = Date.now();
    const capturedReadTransport = createCapturedServerReadTransport({ serverId: entry.id, profile: entry, credentials: entry.credentials,
        accountEncryptionObservation: entry.accountEncryptionObservation?.binding, superviseReachability: true });
    let responseBytes = 0;
    const encryption = await getOrCreateEncryption(entry);
    const machineIds = requestedMachineIds
        ?? (intent === 'machines' && entry.machineRefreshIds !== null ? [...entry.machineRefreshIds] : undefined);
    if (!requestedMachineIds && intent !== 'continue') entry.machineRefreshIds = new Set();
    const observeResponse = (response: Response) => {
        const contentLength = Number(response.headers.get('content-length'));
        if (Number.isFinite(contentLength) && contentLength > 0) {
            responseBytes += contentLength;
        }
    };
    const request = createServerRequest(entry, observeResponse, signal);
    const readTransport: CapturedServerReadTransport = {
        get key() { return capturedReadTransport.key; },
        read(path, init, options, consumeResponse) {
            return capturedReadTransport.read(path, init, options, async response => {
                observeResponse(response);
                return await consumeResponse(response);
            });
        },
    };
    const shouldContinue = () => (
        !signal?.aborted
        && hasConcurrentRefreshDemand(entry, intent)
        && managedServers.get(entry.id) === entry
        && entry.reachabilityState.phase === 'online'
    );
    const refreshMachines = async (): Promise<void> => {
        const previousMachines = storage.getState().machineListByServerId[entry.id] ?? null;
        let inventorySettled = !requestedMachineIds;
        await fetchAndApplyMachines({
            credentials: entry.credentials,
            daemonStateScope: 'active',
            machineIds,
            exactSelection: selectionMode,
            onListComplete: () => { inventorySettled = true; },
            readAccountMode: async () => (await fetchAccountEncryptionMode(entry.credentials, { request, usage: 'identity' })).mode,
            encryption,
            machineDataKeys: entry.machineDataKeys,
            request,
            readTransport,
            signal,
            shouldContinue,
            throwOnError: true,
            sourceServerId: entry.id,
            replace: true,
            getMachineSnapshot: () => storage.getState().machineRecordsByServerId[entry.id] ?? {},
            applyMachines: (nextMachines, replace, publishedRows) => {
                if (!shouldContinue()) return;
                // Secondary Homes share progressive metadata hydration. Each
                // patch and the final census replacement retain currentness admission.
                storage.getState().applyMachines(nextMachines, replace, {
                    sourceServerId: entry.id,
                    sourceAccountId: readCredentialAccountId(entry.credentials),
                    activityUpdates: publishedRows.map(({ id, active, activeAt }) => ({ id, active, activeAt })),
                });
            },
        }).catch((error: unknown) => {
            // Keep failed demand in the incumbent refresh lifecycle. The next
            // push/recovery includes it without a separate retry or fleet read.
            if (!requestedMachineIds && shouldContinue()) {
                if (machineIds === undefined) entry.machineRefreshIds = null;
                else if (entry.machineRefreshIds !== null) for (const id of machineIds) entry.machineRefreshIds.add(id);
            }
            throw error;
        });
        if (!shouldContinue()) return;
        const ownedMachines = storage.getState().machineListByServerId[entry.id] ?? null;
        updateConcurrentMachineListCache({
            serverId: entry.id,
            machines: ownedMachines,
            status: inventorySettled ? 'idle' : undefined,
            authoritative: true,
            inventoryChangedAtOwner: ownedMachines !== previousMachines,
        });
    };
    if (intent === 'machines') {
        try {
            await refreshMachines();
        } finally {
            syncPerformanceTelemetry.recordDuration('sync.concurrent.refresh', Date.now() - startedAt, { responseBytes });
        }
        return;
    }
    const refreshSessions = async () => {
        let fallbackSessions: Session[] = [];
        let didApplySessionListRenderables = false;
        const previousFrontier = entry.sessionListFrontier;
        const continuation = intent === 'continue'
            ? resolveOrdinarySessionListContinuation(previousFrontier)
            : null;
        // A background refresh revalidates the head without discarding pages the
        // viewer already acquired or consuming their next cursor.
        const retainPages = intent === 'refresh' && entry.hasFetchedSessionListSnapshot;
        const retainFrontier = retainPages && resolveOrdinarySessionListContinuation(previousFrontier) !== null;
        const appendRows = continuation !== null || retainPages;
        const result = await fetchAndApplySessions({
            clientEncryptionRequirement: resolveEntryClientEncryptionRequirement(entry),
            serverId: entry.id,
            sessionListCursor: continuation?.kind === 'ordinary' ? continuation.cursor : null,
            sessionListAttentionCursor: continuation?.kind === 'attention' ? continuation.cursor : null,
            sessionListAttentionMaxPages: continuation?.kind === 'attention' ? 1 : 0,
            includeActiveSessionRows: continuation === null,
            includeSessionListAttentionRows: continuation === null || continuation.kind === 'attention',
            credentials: entry.credentials,
            encryption: resolveSessionContentReader(encryption, entry.id),
            sessionDataKeys: entry.sessionDataKeys,
            sessionDataKeyEnvelopes: entry.sessionDataKeyEnvelopes,
            // Secondary-Home refresh owns the lightweight list projection only. Opening every
            // ordinary row's full Session metadata turns a retained multi-Home account into
            // continuous background work; active, attention, and explicitly demanded rows still
            // hydrate through the shared priority owner.
            sessionListBackgroundHydrationMaxRows: 0,
            request,
            // Session-parts reads share the canonical single-flight with concurrent pages.
            readTransport,
            getExistingSession: () => null,
            getCurrentSessionListRenderable: (sessionId) => (
                storage.getState().sessionListRowsByServerId?.[entry.id]?.[sessionId]
                ?? null
            ),
            shouldContinue,
            applySessionListRenderables: (nextRenderables) => {
                if (!shouldContinue()) return;
                didApplySessionListRenderables = true;
                storage.getState().applyServerScopedSessionListRows(entry.id, nextRenderables, {
                    source: 'ordinary',
                    mode: appendRows ? 'append' : 'replace',
                });
            },
            applySessionListRenderablePatches: (patches) => {
                if (!shouldContinue()) return;
                storage.getState().applyServerScopedSessionListRowPatches(entry.id, patches);
            },
            applySessions: (nextSessions) => {
                // Compatibility for focused test doubles and older adapters that
                // still exercise only the hydrated callback. Production applies
                // the lightweight renderable projection above.
                if (!didApplySessionListRenderables) fallbackSessions = nextSessions as Session[];
            },
            log: { log: () => {} },
        });
        if (!result.current || !shouldContinue()) return;
        entry.hasFetchedSessionListSnapshot = true;
        entry.sessionListFrontier = retainFrontier ? previousFrontier : advanceOrdinarySessionListFrontier({
            previous: continuation ? previousFrontier : EMPTY_ORDINARY_SESSION_LIST_FRONTIER,
            continuation,
            result,
        });
        noteConcurrentSessionListObserved(entry);

        if (!didApplySessionListRenderables) {
            const previousRows = storage.getState().sessionListRowsByServerId?.[entry.id] ?? {};
            const nextRenderables = fallbackSessions.map((session) => (
                buildSessionListRenderableFromSession(session, previousRows[session.id])
            ));
            storage.getState().applyServerScopedSessionListRows(entry.id, nextRenderables, {
                source: 'ordinary',
                mode: appendRows ? 'append' : 'replace',
            });
        }
    };
    try {
        if (intent === 'continue') {
            await refreshSessions();
            return;
        }
        // A Session-list failure cannot suppress an independent Machine grant read.
        // Settle both readers before releasing this Home's refresh lifetime.
        const [sessions, machines] = await Promise.allSettled([refreshSessions(), refreshMachines()]);
        return { sessions, machines };
    } finally {
        syncPerformanceTelemetry.recordDuration(
            'sync.concurrent.refresh',
            Date.now() - startedAt,
            { responseBytes },
        );
    }
}

function retireConcurrentSession(entry: ManagedConcurrentServer, sessionId: string, authoritativeDeletion = false): void {
    if (!isManagedServerActive(entry)) return;
    getSyncSingleton().retireLocalSession(sessionId, entry.id, {
        authoritativeDeletion,
        accountScope: createServerAccountScope(entry.id, readCredentialAccountId(entry.credentials)),
    });
    entry.sessionDataKeys.delete(sessionId);
    entry.sessionDataKeyEnvelopes.delete(sessionId);
    entry.encryption?.removeSessionEncryption(sessionId);
}

/**
 * Whether this runtime owns the Home's ordinary `/v2/sessions` corpus.
 *
 * Sync owns the applied active Home's ordinary corpus and this cache owns every
 * other managed Home's. A filter mounted on such a Home reads the incumbent
 * frontier through this seam instead of opening a second paginator over the
 * same membership.
 */
export function isConcurrentOrdinarySessionListHome(serverIdRaw: string): boolean {
    const serverId = normalizeServerId(serverIdRaw);
    return serverId.length > 0 && getManagedServer(serverId)?.snapshotDemanded === true;
}

/** This Home's ordinary list lifecycle, in the shape its single projector reads. */
export function readConcurrentOrdinarySessionListLifecycle(
    serverIdRaw: string,
): OrdinarySessionListLifecycle {
    const serverId = normalizeServerId(serverIdRaw);
    const entry = getManagedServer(serverId);
    if (!entry?.snapshotDemanded) {
        return {
            serverId: serverId || null,
            hasFetchedSnapshot: false,
            fetchInFlight: false,
            fetchMoreInFlight: false,
            frontier: EMPTY_ORDINARY_SESSION_LIST_FRONTIER,
        };
    }
    // The list can finish before the same refresh's machine inventory tail.
    // Its published observation, not that shared promise, owns list readiness.
    const phase = storage.getState().concurrentSessionListCacheByServerId?.[entry.id]?.listObservation?.phase;
    const inFlight = entry.refreshInFlight !== null && (phase === 'loading' || phase === 'refreshing');
    return {
        serverId,
        hasFetchedSnapshot: entry.hasFetchedSessionListSnapshot,
        fetchInFlight: inFlight && !entry.hasFetchedSessionListSnapshot,
        fetchMoreInFlight: inFlight && entry.hasFetchedSessionListSnapshot,
        frontier: entry.sessionListFrontier,
    };
}

/** Advance this Home's incumbent ordinary frontier. There is no second cursor. */
export async function loadNextConcurrentOrdinarySessionListPage(serverIdRaw: string): Promise<void> {
    const entry = getManagedServer(serverIdRaw);
    if (!entry?.snapshotDemanded) return;
    const pending = entry.refreshInFlight;
    const requestedContinuation = resolveOrdinarySessionListContinuation(entry.sessionListFrontier);
    if (pending) await pending;
    if (getManagedServer(serverIdRaw) !== entry || !entry.snapshotDemanded) return;
    const currentContinuation = resolveOrdinarySessionListContinuation(entry.sessionListFrontier);
    if (pending && requestedContinuation && (requestedContinuation.kind !== currentContinuation?.kind
        || requestedContinuation.cursor !== currentContinuation?.cursor)) return;
    if (entry.refreshInFlight) return entry.refreshInFlight;
    if (!resolveOrdinarySessionListContinuation(entry.sessionListFrontier)) return;
    await runRefresh(entry, 'other', 'continue');
}

/** Replace this Home's ordinary corpus from page one. */
export async function refreshConcurrentOrdinarySessionList(serverIdRaw: string): Promise<void> {
    const entry = getManagedServer(serverIdRaw);
    if (!entry?.snapshotDemanded) return;
    await runRefresh(entry, 'other', 'replace');
}

/** Manual inventory refresh uses this Home's incumbent Machine fetch/apply lifecycle. */
export async function refreshConcurrentMachineList(
    serverIdRaw: string,
    machineIds?: readonly string[],
    signal?: AbortSignal,
    selectionMode: MachineInventorySelectionMode = true,
): Promise<boolean> {
    const entry = getManagedServer(serverIdRaw);
    if (!entry?.machineInventoryDemanded) return false;
    if (machineIds) {
        if (entry.reachabilityState.phase !== 'online') return false;
        await refreshServerSnapshot(entry, signal, 'machines', machineIds, selectionMode);
    } else if (entry.reachabilityState.phase !== 'online') {
        if (entry.irohLease) await retryConcurrentHome(entry);
        scheduleReconcile();
    } else {
        entry.machineRefreshIds = null;
        await runRefresh(entry, 'other', 'machines');
    }
    return true;
}

export function isConcurrentSessionListQueryHomeOnline(serverIdRaw: string): boolean {
    return getConcurrentSessionListQueryHomeAvailability(serverIdRaw) === 'online';
}

export type ConcurrentSessionListQueryHomeAvailability = 'online' | 'pending' | 'offline';

export function subscribeConcurrentSessionListQueryAvailability(listener: (serverId: string) => void): () => void {
    sessionListQueryAvailabilityListeners.add(listener);
    return () => { sessionListQueryAvailabilityListeners.delete(listener); };
}

// Ordinary Homes already publish inventory reachability. Query-only Homes have
// no such projection; their mounted query readers observe this owner directly.
function isQueryOnlySessionListHome(entry: ManagedConcurrentServer): boolean {
    return entry.queryRowsDemanded && !entry.snapshotDemanded;
}

function notifySessionListQueryAvailability(serverId: string): void {
    for (const listener of sessionListQueryAvailabilityListeners) listener(serverId);
}

/**
 * Query availability projected from this secondary runtime's existing reachability and
 * Session-list lifecycle. `pending` covers initial acquisition without inventing a second
 * transport-state owner for consumers.
 */
export function getConcurrentSessionListQueryHomeAvailability(
    serverIdRaw: string,
): ConcurrentSessionListQueryHomeAvailability {
    const serverId = normalizeServerId(serverIdRaw);
    const entry = getManagedServer(serverId);
    if (entry && observesConcurrentSessionListRows(entry)) {
        if (entry.reachabilityState.phase === 'online') return 'online';
        if (entry.reachabilityState.phase === 'idle' || entry.reachabilityState.phase === 'connecting') {
            if (entry.irohLease) return 'pending';
            // The ordinary observer already publishes acquisition failures when it owns a snapshot.
            if (entry.snapshotDemanded && storage.getState().concurrentSessionListCacheByServerId?.[serverId]?.listObservation?.phase !== 'offline') {
                return 'pending';
            }
        }
        return 'offline';
    }
    const phase = storage.getState().concurrentSessionListCacheByServerId?.[serverId]?.listObservation?.phase;
    return phase === 'loading' || phase === 'refreshing' ? 'pending' : 'offline';
}

/**
 * Explicit user retry for a secondary Home. The concurrent-cache owner keeps
 * its existing reachability lease and reconciliation lifecycle authoritative;
 * callers only ask it to invalidate that exact Home's probe and reconcile the
 * selected target set.
 */
export async function retryConcurrentSessionListQueryHome(serverIdRaw: string): Promise<void> {
    const serverId = normalizeServerId(serverIdRaw);
    if (!serverId) return;
    const entry = getManagedServer(serverId);
    if (entry) {
        await retryConcurrentHome(entry);
        if (isManagedServerActive(entry) && entry.reachabilityState.phase === 'online') {
            queueRefresh(entry);
        }
    }
    scheduleReconcile();
}

export async function fetchConcurrentSessionListQueryPage(
    serverIdRaw: string,
    page: SessionListQueryPageRequest,
) {
    const serverId = normalizeServerId(serverIdRaw);
    const entry = getManagedServer(serverId);
    // Filtered reads may use a query-only Home. Only an ordinary inventory owner
    // can publish pages into the ordinary or archived list.
    const filtered = page.membership === 'query' || page.membership === 'rowOnly';
    const canRead = (runtime: ManagedConcurrentServer) => (
        (filtered ? observesConcurrentSessionListRows(runtime) : runtime.snapshotDemanded)
        && isManagedServerActive(runtime)
        && runtime.reachabilityState.phase === 'online'
    );
    if (!entry || !canRead(entry)) {
        throw new HappyError('Selected Home query runtime is unavailable', true, {
            kind: 'network',
            code: 'home_unavailable',
        });
    }
    const encryption = await getOrCreateEncryption(entry);
    const request = createServerRequest(entry, () => {}, page.signal);
    const shouldContinue = () => !page.signal.aborted && canRead(entry);
    const resolveProfileScopeId = captureServerProfileScopeResolver();
    const result = await fetchAndApplySessions({
        clientEncryptionRequirement: resolveEntryClientEncryptionRequirement(entry),
        serverId,
        source: page.source,
        signal: page.signal,
        sessionListPageSize: page.limit ?? (page.source.kind === 'query' ? page.source.body.limit : undefined),
        sessionListCursor: page.cursor,
        sessionListAttentionCursor: page.attentionCursor,
        sessionListMaxPages: 1,
        sessionListAttentionMaxPages: page.attentionCursor ? 1 : 0,
        ...resolveSessionListQueryPageDemand(page.hydration),
        candidateStartedBy: page.candidateStartedBy,
        credentials: entry.credentials,
        encryption: resolveSessionContentReader(encryption, entry.id),
        sessionDataKeys: entry.sessionDataKeys,
        sessionDataKeyEnvelopes: entry.sessionDataKeyEnvelopes,
        request,
        // Concurrent query pages demanding the same row share one Session-parts read.
        readTransport: createCapturedServerReadTransport({ serverId: entry.id, profile: entry, credentials: entry.credentials,
            accountEncryptionObservation: entry.accountEncryptionObservation?.binding, superviseReachability: true }),
        getExistingSession: () => null,
        getCurrentSessionListRenderable: (sessionId) => readSessionListRowForServerId(
            storage.getState().sessionListRowsByServerId, serverId, sessionId, resolveProfileScopeId,
        ),
        shouldContinue,
        applySessionListRenderables: (sessions) => {
            if (!shouldContinue()) return;
            storage.getState().applyServerScopedSessionListRows(serverId, sessions, {
                // Ordinary, archived and query pages share this pagination owner but
                // remain distinct canonical memberships in the store.
                source: page.membership,
                mode: page.cursor || page.attentionCursor ? 'append' : 'replace',
            });
        },
        applySessionListRenderablePatches: (patches) => {
            if (!shouldContinue()) return;
            storage.getState().applyServerScopedSessionListRowPatches(serverId, patches);
            // Row hydration from an ad-hoc Voice/Action read is not a list observation: it owns no
            // membership, so letting it advance this Home's currentness would make a one-off
            // command answer "how fresh is this Home's Session list" (Lane 07.2 §6, L07-I35).
            if (page.membership === 'ordinary') noteConcurrentSessionListObserved(entry);
        },
        applySessions: () => {},
        log: { log: () => {} },
    });
    await ensureSessionDisplayProjectionsForRead({ serverId, credentials: entry.credentials, request,
        prefetched: result.prefetchedFullSessionReads, signal: page.signal, isCurrent: shouldContinue });
    const { prefetchedFullSessionReads: _consumedFullReads, ...publishedResult } = result;
    return publishedResult;
}

/**
 * A concurrent Home is read under its own Account's encryption requirement, never
 * the focused Account's settings projection: switching focus must not change which
 * of this Home's Sessions its reader admits. An Account the credential cannot name
 * is read under the strictest requirement rather than borrowing another Account's.
 */
function resolveEntryClientEncryptionRequirement(entry: ManagedConcurrentServer): ClientEncryptionRequirement {
    const accountId = readCredentialAccountId(entry.credentials);
    const scope = createServerAccountScope(entry.id, accountId);
    return scope
        ? resolveUiClientEncryptionRequirementForScope({ scope, focusedSettings: storage.getState().settings })
        : 'require_e2ee';
}

function isManagedServerActive(entry: ManagedConcurrentServer): boolean {
    return managedServers.get(entry.id) === entry;
}

function retryConcurrentHome(entry: ManagedConcurrentServer): Promise<void> {
    return invalidateServerReachabilitySupervisor({
        serverUrl: entry.serverUrl,
        token: entry.credentials.token,
        certificateEndpoint: entry.irohLease?.certificateEndpoint,
        supersede: true,
    });
}

function targetDemandsMachineInventory(target: ConcurrentTarget): boolean {
    return !target.observationOnly || target.machineInventory === true;
}

function hasConcurrentRefreshDemand(entry: ManagedConcurrentServer, intent: ConcurrentRefreshIntent): boolean {
    return intent === 'machines' ? entry.machineInventoryDemanded : entry.snapshotDemanded;
}

function mergeRefreshIntent(left: ConcurrentRefreshIntent | null, right: ConcurrentRefreshIntent): ConcurrentRefreshIntent {
    if (left === 'replace' || right === 'replace') return 'replace';
    if (left === 'continue' || right === 'continue') return 'continue';
    if (left === 'refresh' || right === 'refresh') return 'refresh';
    return 'machines';
}

function queueRefresh(
    entry: ManagedConcurrentServer,
    source: 'socket' | 'other' = 'other',
    intent?: ConcurrentRefreshIntent,
    machineIds?: readonly string[] | null,
): void {
    if (!intent) {
        intent = entry.snapshotDemanded ? 'refresh' : 'machines';
        machineIds = null;
    }
    if (!isManagedServerActive(entry) || !hasConcurrentRefreshDemand(entry, intent)) return;
    if (entry.reachabilityState.phase !== 'online') return;
    if (intent !== 'machines' || machineIds === null) entry.machineRefreshIds = null;
    else if (machineIds && entry.machineRefreshIds !== null) for (const id of machineIds) entry.machineRefreshIds.add(id);
    if (entry.refreshTimer) {
        entry.refreshTimerIntent = mergeRefreshIntent(entry.refreshTimerIntent, intent);
        if (source === 'socket') {
            syncPerformanceTelemetry.count('sync.concurrent.refresh.socket', { coalesced: 1 });
        }
        return;
    }
    entry.refreshTimerIntent = intent;
    if (source === 'socket') {
        syncPerformanceTelemetry.count('sync.concurrent.refresh.socket', { enqueued: 1 });
    }
    entry.refreshTimer = setTimeout(() => {
        entry.refreshTimer = null;
        const refreshIntent = entry.refreshTimerIntent ?? 'refresh';
        entry.refreshTimerIntent = null;
        void runRefresh(entry, source, refreshIntent);
    }, REFRESH_DEBOUNCE_MS);
}

async function runRefresh(
    entry: ManagedConcurrentServer,
    source: 'socket' | 'other',
    intent: ConcurrentRefreshIntent = 'refresh',
): Promise<void> {
    if (!isManagedServerActive(entry) || !hasConcurrentRefreshDemand(entry, intent)) return;
    if (entry.reachabilityState.phase !== 'online') return;
    if (entry.refreshInFlight) {
        entry.refreshQueued = mergeRefreshIntent(entry.refreshQueued, intent);
        if (source === 'socket') {
            syncPerformanceTelemetry.count('sync.concurrent.refresh.socket', { inFlightQueued: 1 });
        }
        // The current attempt installs the coalesced replacement before settling.
        // A Refresh caller must await that replacement, not just the old page.
        return entry.refreshInFlight.then(() => entry.refreshInFlight ?? Promise.resolve());
    }
    if (intent === 'replace') {
        if (entry.refreshTimer) clearTimeout(entry.refreshTimer);
        entry.refreshTimer = null;
        entry.sessionListFrontier = EMPTY_ORDINARY_SESSION_LIST_FRONTIER;
    }
    entry.refreshInFlight = (async () => {
        const abortController = new AbortController();
        entry.refreshAbortController = abortController;
        // One observation lifecycle per attempt: publish the attempt before the work so a Home
        // with retained rows reads as refreshing rather than current, and a Home that has never
        // been observed reads as loading rather than absent.
        const successAtBeforeRefresh = entry.lastSessionListSuccessAt;
        const refreshesSessions = intent !== 'machines';
        if (refreshesSessions) {
            publishConcurrentSessionListObservation({
                entry,
                phase: successAtBeforeRefresh === null ? 'loading' : 'refreshing',
            });
        }
        const publishFailure = (error: unknown, readers: Readonly<{ machines: boolean; sessions: boolean }>) => {
            if (abortController.signal.aborted || isAbortError(error)) {
                return;
            }
            if (!isManagedServerActive(entry)) return;
            // The exact-token reachability owner already retired this Account's
            // projections. Its signed-out fact outranks this request's rejection.
            if (entry.reachabilityState.phase === 'auth_failed') return;
            if (readers.machines) {
                const cachedMachines = storage.getState().machineListByServerId?.[entry.id] ?? null;
                updateConcurrentMachineListCache({
                    serverId: entry.id,
                    machines: cachedMachines,
                    status: 'error',
                });
            }
            // Only this attempt's own failure is publishable. A Session-list success that landed
            // during it and the reachability owner's `offline` fact are both more current than a
            // stale error, so neither is overwritten. The last success time is preserved either
            // way, so retained rows stay truthfully labelled.
            if (readers.sessions &&
                entry.reachabilityState.phase === 'online'
                && entry.lastSessionListSuccessAt === successAtBeforeRefresh
            ) {
                publishConcurrentSessionListObservation({ entry, phase: 'error', failure: classifySessionListFailure(error) });
            }
        };
        try {
            const outcomes = await refreshServerSnapshot(entry, abortController.signal, intent);
            if (outcomes?.machines.status === 'rejected') {
                publishFailure(outcomes.machines.reason, { machines: true, sessions: false });
            }
            if (outcomes?.sessions.status === 'rejected') {
                publishFailure(outcomes.sessions.reason, { machines: false, sessions: true });
            }
        } catch (error) {
            publishFailure(error, { machines: intent !== 'continue', sessions: refreshesSessions });
        } finally {
            if (entry.refreshAbortController === abortController) {
                entry.refreshAbortController = null;
            }
        }
    })().finally(() => {
        entry.refreshInFlight = null;
        if (entry.refreshQueued && isManagedServerActive(entry)) {
            const queuedIntent = entry.refreshQueued;
            entry.refreshQueued = null;
            if (queuedIntent === 'replace') void runRefresh(entry, 'other', 'replace');
            else queueRefresh(entry, 'other', queuedIntent);
        }
    });
    await entry.refreshInFlight;
}

async function disposeManagedServer(entry: ManagedConcurrentServer): Promise<void> {
    entry.carrierRecovery?.abort();
    entry.accountEncryptionObservation?.dispose();
    entry.accountEncryptionObservation = null;
    entry.reachabilityAcquireGeneration += 1;
    entry.refreshQueued = null;
    entry.refreshAbortController?.abort('secondary-runtime-disposed');
    entry.refreshAbortController = null;
    if (entry.refreshTimer) {
        clearTimeout(entry.refreshTimer);
        entry.refreshTimer = null;
    }
    entry.refreshTimerIntent = null;
    entry.reachabilityUnsubscribe?.();
    entry.reachabilityUnsubscribe = null;
    const reachabilityRelease = entry.reachabilityRelease;
    entry.reachabilityRelease = null;
    entry.socket = null;
    for (const detach of entry.detachSocketTransportListeners.splice(0)) {
        detach();
    }
    const transport = entry.socketTransport;
    entry.socketTransport = null;
    const socketSupervisor = entry.socketSupervisor;
    entry.socketSupervisor = null;
    const irohLease = entry.irohLease;
    entry.irohLease = null;
    if (managedServers.get(entry.id) === entry) {
        // A replacement HTTP carrier can be online before its socket connects.
        // New page demand must not join work bound to this retired entry.
        invalidateHomeAccountReadJoins(entry.id);
        managedServers.delete(entry.id);
        if (isQueryOnlySessionListHome(entry)) notifySessionListQueryAvailability(entry.id);
    }
    invalidateCachedTransferRoutesForServer({ serverId: entry.id });
    await Promise.allSettled([
        reachabilityRelease?.(),
        socketSupervisor ? socketSupervisor.stop() : transport?.destroy(),
        irohLease?.release(),
    ].filter((pending): pending is Promise<void> => Boolean(pending)));
}

function stopManagedServer(serverId: string): void {
    const entry = getManagedServer(serverId);
    if (!entry) return;
    void disposeManagedServer(entry);
}

function createManagedServer(
    target: ConcurrentTarget,
    credentials: AuthCredentials,
    previous: ManagedConcurrentServer | undefined,
): ManagedConcurrentServer {
    const normalizedServerUrl = normalizeServerUrl(target.serverUrl) || target.serverUrl;
    const accountId = readCredentialAccountId(credentials);
    const entry: ManagedConcurrentServer = {
        id: target.id,
        snapshotDemanded: target.observationOnly !== true,
        queryRowsDemanded: target.queryRows === true,
        machineInventoryDemanded: targetDemandsMachineInventory(target),
        serverUrl: normalizedServerUrl,
        serverName: target.serverName,
        homeConnectionDescriptor: target.homeConnectionDescriptor,
        credentials,
        socket: null,
        hasConnectedSessionSocket: Boolean(previous?.hasConnectedSessionSocket && accountId
            && readCredentialAccountId(previous.credentials) === accountId),
        socketTransport: null,
        socketSupervisor: null,
        accountEncryptionObservation: null,
        reachabilityUnsubscribe: null,
        reachabilityRelease: null,
        reachabilityAcquireGeneration: 0,
        reachabilityState: {
            phase: 'idle',
            reason: null,
            attempt: 0,
            nextRetryAt: null,
            lastConnectedAt: null,
            lastDisconnectedAt: null,
            lastErrorMessage: null,
        },
        detachSocketTransportListeners: [],
        encryption: null,
        sessionDataKeys: new Map<string, Uint8Array>(),
        sessionDataKeyEnvelopes: new Map<string, string>(),
        machineDataKeys: new Map<string, MachineDataKeyCacheEntry>(),
        irohLease: null,
        carrierRecovery: null,
        transportConfigKey: target.transportConfigKey ?? null,
        refreshQueued: null,
        machineRefreshIds: null,
        refreshInFlight: null,
        refreshAbortController: null,
        refreshTimer: null,
        refreshTimerIntent: null,
        sessionListFrontier: previous?.sessionListFrontier ?? EMPTY_ORDINARY_SESSION_LIST_FRONTIER,
        hasFetchedSessionListSnapshot: previous?.hasFetchedSessionListSnapshot ?? false,
        // Recreating the managed entry (credential rotation, carrier change) does not un-observe
        // this Home: its retained rows keep the success time already published for that exact
        // serverId, so the first attempt of the new entry cannot report "never observed".
        lastSessionListSuccessAt: storage.getState()
            .concurrentSessionListCacheByServerId?.[normalizeServerId(target.id)]
            ?.listObservation?.lastSuccessAt ?? null,
    };

    // This exact Account owns the retained corpus while its replacement carrier
    // is acquired. Idle entries admit no reads or socket ingress; the retired
    // transport is never kept alive as a fallback for an unverified carrier.
    managedServers.set(entry.id, entry);
    publishConcurrentSessionListObservation({
        entry,
        phase: entry.lastSessionListSuccessAt === null ? 'loading' : 'refreshing',
    });
    return entry;
}

function applyConcurrentDurableMessageProjection(
    entry: ManagedConcurrentServer,
    update: ApiUpdateContainer,
    renderable: SessionListRenderableSession,
): void {
    if (update.body.t !== 'new-message' && update.body.t !== 'message-updated') return;
    storage.getState().applyServerScopedSessionListRowPatches(entry.id, [{
        sessionId: update.body.sid,
        patch: buildCacheOnlyDurableMessageProjectionPatch({
            renderable,
            updateData: update,
            rawMessage: update.body.message,
            messageSeq: update.body.message.seq,
        }),
    }]);
}

function isSelfContainedSessionLifecycleUpdate(body: Extract<ApiUpdateContainer['body'], { t: 'update-session' }>): boolean {
    const {
        t, id, sid, metadata, agentState, latestTurnId, latestTurnAuthorityInput, latestTurnStatus, latestTurnStatusObservedAt,
        lastRuntimeIssue, rollbackEligibleTurnStarts, latestReadyEventSeq, latestReadyEventAt,
        latestReadyEventLocalId, ...otherFields
    } = body;
    return metadata == null && agentState == null
        && (latestTurnStatus !== undefined || latestReadyEventSeq !== undefined) && Object.keys(otherFields).length === 0;
}

function observesConcurrentSessionListRows(entry: ManagedConcurrentServer): boolean {
    return entry.snapshotDemanded || entry.queryRowsDemanded;
}

async function refreshConcurrentSessionListRow(
    entry: ManagedConcurrentServer,
    socket: ConcurrentServerSocket,
    sessionId: string,
    update?: ApiUpdateContainer,
    placeMembership = false,
): Promise<void> {
    const retirementFence = captureSessionListRetirementFence();
    const credentials = entry.credentials;
    const shouldContinue = () => isManagedServerActive(entry) && observesConcurrentSessionListRows(entry)
        && entry.socket === socket && entry.credentials === credentials
        && entry.reachabilityState.phase === 'online'
        && !wasSessionRetiredSinceFence(retirementFence, entry.id, sessionId);
    const encryption = await getOrCreateEncryption(entry);
    if (!shouldContinue()) return;
    const result = await fetchAndApplySessionById({
        sessionId,
        serverId: entry.id,
        contentDemand: 'list-projection',
        credentials,
        encryption: getScopedSessionByIdEncryption(resolveSessionContentReader(encryption, entry.id)),
        sessionDataKeys: entry.sessionDataKeys,
        sessionDataKeyEnvelopes: entry.sessionDataKeyEnvelopes,
        request: createServerRequest(entry, () => {}),
        // The canonical Session-parts owner shares concurrent exact reads and
        // batches distinct ids; the socket keeps no second pending-read map.
        readTransport: createCapturedServerReadTransport({ serverId: entry.id, profile: entry, credentials,
            accountEncryptionObservation: entry.accountEncryptionObservation?.binding, superviseReachability: true }),
        clientEncryptionRequirement: resolveEntryClientEncryptionRequirement(entry),
        accessProjectionVersion: readSessionDetailAccessProjectionVersion(entry.id),
        includeTurnsProjection: false,
        isCurrent: shouldContinue,
        getCurrentSessionListRenderable: id => storage.getState().sessionListRowsByServerId[entry.id]?.[id],
        applySessionListRows: rows => storage.getState().applyServerScopedSessionListRows(entry.id,
            rows.map(({ row }) => row), { source: 'rowOnly', mode: 'append' }),
        applySessions: () => {},
        log: { log: () => {} },
    });
    if (!shouldContinue()) return;
    if (!result.ok) {
        if (result.errorCode === 'not_found') {
            retireConcurrentSession(entry, sessionId);
            return;
        }
        throw new Error(`Concurrent Session observation read failed: ${result.errorCode ?? 'unknown'}`);
    }
    const current = storage.getState().sessionListRowsByServerId[entry.id]?.[sessionId];
    const renderable = current ?? result.sessionListRenderable;
    if (!renderable) throw new Error('Concurrent Session observation read returned no row');
    if (!current) storage.getState().applyServerScopedSessionListRows(entry.id, [renderable], { source: 'rowOnly', mode: 'append' });
    if (update) applyConcurrentDurableMessageProjection(entry, update, renderable);
    if (placeMembership || !entry.snapshotDemanded) {
        placeSessionListRows({
            serverId: entry.id,
            sessionIds: [sessionId],
            ordinaryHasMorePages: entry.sessionListFrontier.hasNext,
            placeOrdinary: entry.snapshotDemanded,
        });
    }
}

function publishConcurrentInventoryReachability(entry: ManagedConcurrentServer): void {
    if (!entry.machineInventoryDemanded) return;
    const state = entry.reachabilityState;
    if (state.phase === 'online') {
        queueRefresh(entry);
        return;
    }
    if (state.phase === 'auth_failed') {
        if (entry.snapshotDemanded) clearConcurrentSessionListCache(entry.id);
        updateConcurrentMachineListCache({ serverId: entry.id, machines: null, status: 'signedOut' });
        return;
    }
    // A paused transport keeps its last answer. A retry of an already
    // unreachable Home keeps presenting the outage until a read succeeds.
    if (!isServerReachabilityNetworkAllowed()) return;
    const isInitialConnection = state.phase === 'idle' || (state.phase === 'connecting' && !isRetryOfKnownFailure(state, true));
    if (isInitialConnection && isConcurrentHomePresentationSettled(entry)) return;
    updateConcurrentMachineListCache({
        serverId: entry.id,
        machines: storage.getState().machineListByServerId?.[entry.id] ?? null,
        status: isInitialConnection ? 'loading' : 'error',
    });
    publishConcurrentSessionListObservation({ entry, phase: isInitialConnection ? 'loading' : 'offline' });
}

async function connectManagedServer(
    entry: ManagedConcurrentServer,
    irohLease: ResolvedServerScopedTransport,
): Promise<void> {
    const normalizedServerUrl = entry.serverUrl;
    const credentials = entry.credentials;
    entry.irohLease = irohLease;
    // The reachability subscription emits synchronously. The exact entry is
    // already published, and only its verified carrier can initialize it.
    entry.reachabilityUnsubscribe = subscribeServerReachabilityState(normalizedServerUrl, (state) => {
        if (!isManagedServerActive(entry)) return;
        const previousPhase = entry.reachabilityState.phase;
        entry.reachabilityState = state;
        if (state.phase !== previousPhase && isQueryOnlySessionListHome(entry)) {
            notifySessionListQueryAvailability(entry.id);
        }
        if (state.phase !== 'online') void entry.socketSupervisor?.stop();

        if (state.phase === 'auth_failed') {
            // The reader still makes the authoritative HTTP admission decision.
            // Revalidate it promptly when the incumbent reachability owner loses authority.
            publishHomeAccountChange(entry.id, ['self']);
        }
        if (state.phase !== 'online') {
            publishConcurrentInventoryReachability(entry);
            return;
        }

        // Reachability returning does not make this Home's rows current: the observation stays at
        // its last published phase until a real list observation lands and flips it to `ready`.
        if (previousPhase !== 'online') {
            schedulePushTokenReconciliationForHome(entry.id);
            queueRefresh(entry);
            // Readers that failed while this Home was away read again as soon as it answers; the
            // others wait for the socket's own wake, which covers writes missed before it connected.
            expireFailedServerFeaturesSnapshotForConnect({ serverId: entry.id });
            publishHomeAccountChange(entry.id, undefined, { source: 'connected', changesCatchUp: true, firstConnect: true });
        }

        if (!entry.socketSupervisor) {
            const createTransport = () => {
                for (const detach of entry.detachSocketTransportListeners.splice(0)) detach();
                entry.accountEncryptionObservation?.dispose();
                const runtimeOrigin = entry.irohLease?.runtimeOrigin
                    ?? resolveSavedHomeRuntimeOrigin(entry.serverUrl, entry.id) ?? undefined;
                const { socket, transport } = createConcurrentServerSocketTransport({
                    serverUrl: normalizedServerUrl,
                    token: credentials.token,
                    ...(runtimeOrigin ? { runtimeOrigin } : {}),
                    ...(runtimeOrigin ? { carrier: entry.irohLease?.carrier ?? 'https' } : {}),
                    ...(entry.irohLease?.homeCarrier ? { homeCarrier: entry.irohLease.homeCarrier } : {}),
                    ...(entry.irohLease?.certificateEndpoint ? { certificateEndpoint: entry.irohLease.certificateEndpoint } : {}),
                });
                entry.socket = socket;
                entry.socketTransport = transport;
                let missedSessionUpdates = entry.hasConnectedSessionSocket;
                const statusDemandTransport = registerExternalSessionStatusDemandTransport(
                    entry.id,
                    (event, payload) => {
                        if (socket.connected) {
                            socket.emit(event, payload);
                        }
                    },
                );
                let ingressAccountId: string | null = null;
                try {
                    ingressAccountId = parseToken(credentials.token);
                } catch {
                    // Authentication/reachability owns invalid credentials. Action ingress fails closed.
                }
                const accountEncryptionObservation = ingressAccountId ? createSocketAccountEncryptionObservation({
                    credentials, serverId: entry.id,
                    endpointUrl: entry.serverUrl,
                    runtimeOrigin: runtimeOrigin ?? entry.serverUrl,
                    homeCarrierEndpointId: entry.irohLease?.homeCarrier?.endpointId
                        ?? entry.irohLease?.certificateEndpoint?.endpoint.leaseId ?? null,
                    request: createServerFetchAtEndpoint({ endpointUrl: entry.serverUrl, serverId: entry.id, credentials,
                        ...(entry.irohLease ? { runtimeOrigin: entry.irohLease.runtimeOrigin } : {}),
                        ...(entry.irohLease?.homeCarrier ? { homeCarrier: entry.irohLease.homeCarrier } : {}),
                        ...(entry.irohLease?.certificateEndpoint ? { certificateEndpoint: entry.irohLease.certificateEndpoint } : {}),
                    }),
                    isCurrent: () => socket.connected && isManagedServerActive(entry)
                        && entry.socket === socket && entry.credentials === credentials,
                }) : null;
                entry.accountEncryptionObservation = accountEncryptionObservation;
                const captureSessionRealtimeScope = async () => {
                    const encryption = await getOrCreateEncryption(entry);
                    const cipherLifetime = captureEncryptionGenerationCurrentness(encryption, { accountId: ingressAccountId ?? undefined, serverId: entry.id });
                    return { serverId: entry.id, encryption, credentials,
                        isCurrent: () => isManagedServerActive(entry) && entry.socket === socket && entry.credentials === credentials
                            && entry.encryption === encryption && cipherLifetime.isCurrent(),
                    };
                };
                socket.on('update', (raw: unknown) => {
                    if (!isManagedServerActive(entry) || entry.socket !== socket) return;
                    accountEncryptionObservation?.update(raw);
                    const accountUpdate = isAccountChangeUpdate(raw);
                    const parsedAccountUpdate = accountUpdate ? updateContainerAnswer.safeParse(raw) : null;
                    let accountEvent: HomeAccountChangeEvent | undefined;
                    if (accountUpdate) {
                        if (parsedAccountUpdate?.success && (parsedAccountUpdate.data.body.t === 'account-change'
                            || parsedAccountUpdate.data.body.t === 'account-settings-changed')) {
                            const wake = parsedAccountUpdate.data.body;
                            accountEvent = publishHomeAccountChangeWake(entry.id, wake, 'socket',
                                sessionId => Boolean(storage.getState().sessionListRowsByServerId[entry.id]?.[sessionId]),
                                parsedAccountUpdate.data,
                                ingressAccountId && entry.credentials === credentials ? {
                                    socketAccountChange: { accountId: ingressAccountId, cursor: parsedAccountUpdate.data.seq },
                                } : undefined);
                        } else {
                            const account = parsedAccountUpdate?.success && parsedAccountUpdate.data.body.t === 'update-account'
                                ? parsedAccountUpdate.data.body : undefined;
                            accountEvent = publishHomeAccountChangeForRouting(entry.id, undefined, account
                                ? { source: 'socket', managedMachineInventoryAffect: account.encryptionCurrentness !== undefined }
                                : undefined);
                        }
                        if (accountEvent.accountSettingsAffects) {
                            schedulePushTokenReconciliationForHome(entry.id);
                        }
                    }
                    const impact = classifyConcurrentSessionCacheUpdate(raw, accountEvent);
                    if (impact === null) {
                        return;
                    }
                    if (impact === 'message') {
                        const update = updateContainerAnswer.safeParse(raw);
                        if (update.success && (update.data.body.t === 'new-message' || update.data.body.t === 'message-updated')) {
                            if (ingressAccountId) publishSessionRecordHistorySocketUpdate(entry.id, ingressAccountId, update.data.body);
                            fireAndForget(captureSessionRealtimeScope().then(scope => getSyncSingleton().consumeSessionRealtimeUpdateForHome({
                                ...scope, update: update.data,
                            })), { tag: 'concurrentSessionCache.sessionRealtime' });
                            if (!observesConcurrentSessionListRows(entry)) return;
                            const sessionId = update.data.body.sid;
                            const renderable = storage.getState().sessionListRowsByServerId[entry.id]?.[sessionId];
                            const viewerMayChange = update.data.body.t === 'new-message'
                                && shouldRefreshViewerAfterNewMessage(renderable, update.data.body.message)
                                && !resolveSessionLiveConsumption(sessionId, entry.id).isFullContentConsumer;
                            if (renderable) applyConcurrentDurableMessageProjection(entry, update.data, renderable);
                            if (viewerMayChange || (!renderable && entry.snapshotDemanded)) {
                                fireAndForget(refreshConcurrentSessionListRow(entry, socket, sessionId,
                                    renderable ? undefined : update.data, viewerMayChange), {
                                    tag: 'concurrentSessionCache.durableMessageRow',
                                });
                            }
                        }
                        return;
                    }
                    if (impact === 'rows') {
                        if (observesConcurrentSessionListRows(entry)) for (const sessionId of accountEvent?.sessionRowRefreshIds ?? []) {
                            fireAndForget(refreshConcurrentSessionListRow(entry, socket, sessionId), {
                                tag: 'concurrentSessionCache.accountChangeRow',
                            });
                        }
                        return;
                    }
                    if (impact === 'machines' && !entry.machineInventoryDemanded) return;
                    const update = parsedAccountUpdate ?? updateContainerAnswer.safeParse(raw);
                    if (ingressAccountId && update.success) {
                        publishSessionRecordHistorySocketUpdate(entry.id, ingressAccountId, update.data.body);
                    }
                    if (impact === 'snapshot' || impact === 'archive') {
                        if (observesConcurrentSessionListRows(entry) && accountEvent?.changeKinds?.includes('session')) {
                            const retainedRows = storage.getState().sessionListRowsByServerId[entry.id];
                            for (const sessionId of new Set(accountEvent.entityIds ?? [])) {
                                if (!retainedRows?.[sessionId]) continue;
                                fireAndForget(refreshConcurrentSessionListRow(entry, socket, sessionId), {
                                    tag: 'concurrentSessionCache.accountChangeRow',
                                });
                            }
                        }
                        if (update.success && update.data.body.t === 'update-session' && update.data.body.metadataDocument === 'omitted') {
                            const sessionId = update.data.body.id;
                            const knownRow = storage.getState().sessionListRowsByServerId[entry.id]?.[sessionId];
                            const carrier = storage.getState().sessions[sessionId];
                            fireAndForget(captureSessionRealtimeScope().then(scope => getSyncSingleton().consumeSessionRealtimeUpdateForHome({
                                ...scope, update: update.data,
                            })), { tag: 'concurrentSessionCache.sessionMetadataHint' });
                            // Known rows refresh by exact demand. Only unknown membership needs a list reconcile.
                            if (entry.snapshotDemanded && !knownRow
                                && (!carrier || !areServerProfileIdentifiersEquivalent(carrier.serverId, entry.id))) {
                                queueRefresh(entry, 'socket', 'refresh');
                            }
                            return;
                        }
                        if (update.success && update.data.body.t === 'update-session') {
                            const sessionId = update.data.body.id;
                            const session = storage.getState().sessions[sessionId];
                            const openOnHome = session && areServerProfileIdentifiersEquivalent(session.serverId, entry.id)
                                && resolveSessionLiveConsumption(sessionId, entry.id).isFullContentConsumer;
                            const knownLifecycleRow = observesConcurrentSessionListRows(entry)
                                && storage.getState().sessionListRowsByServerId[entry.id]?.[sessionId]
                                && isSelfContainedSessionLifecycleUpdate(update.data.body);
                            if (openOnHome || knownLifecycleRow) {
                                // The committed turn and ready facts already carry what a known row needs.
                                fireAndForget(captureSessionRealtimeScope().then(scope => getSyncSingleton().consumeSessionRealtimeUpdateForHome({
                                    ...scope, update: update.data,
                                })), { tag: 'concurrentSessionCache.sessionUpdate' });
                                return;
                            }
                        }
                    }
                    if (impact === 'machines') {
                        const body = update.success ? update.data.body : null;
                        const machineIds = body?.t === 'account-change' ? accountEvent?.entityIds ?? null
                            : body?.t === 'new-machine' || body?.t === 'update-machine' ? [body.machineId] : null;
                        queueRefresh(entry, 'socket', 'machines', machineIds);
                        return;
                    }
                    if (!observesConcurrentSessionListRows(entry)) return;
                    if (impact === 'snapshot') {
                        if (update.success && update.data.body.t === 'pending-changed') {
                            const body = update.data.body;
                            const session = storage.getState().sessions[body.sid];
                            // The secondary transport owns only its Home. Reuse the same
                            // pending projection as the focused socket for an open Session;
                            // its lightweight list refresh does not hydrate that store row.
                            if (session && areServerProfileIdentifiersEquivalent(session.serverId, entry.id)) {
                                storage.getState().applySessions([{ ...session, ...buildPendingChangedSessionPatch(body) }], 'projection');
                            }
                            // A known row takes the pushed counts as a row patch, like the focused socket.
                            if (storage.getState().sessionListRowsByServerId[entry.id]?.[body.sid]) {
                                storage.getState().applyServerScopedSessionListRowPatches(entry.id, [{
                                    sessionId: body.sid, patch: buildPendingChangedSessionPatch(body),
                                }]);
                                return;
                            }
                        }
                        // A viewer update can change filtered membership outside the loaded pages.
                        // Read its exact row so the shared placement owner can use the Home's facts.
                        if (update.success && (update.data.body.t === 'update-session' || update.data.body.t === 'new-session')) {
                            const sessionId = update.data.body.id;
                            const viewerChanged = update.data.body.t === 'update-session' && update.data.body.viewer !== undefined;
                            if (update.data.body.t === 'new-session' || viewerChanged
                                || storage.getState().sessionListRowsByServerId[entry.id]?.[sessionId]) {
                                // The push is newer than any read already in flight: don't join it.
                                invalidateHomeAccountReadJoins(entry.id);
                                fireAndForget(refreshConcurrentSessionListRow(entry, socket, sessionId, undefined, viewerChanged), {
                                    tag: 'concurrentSessionCache.sessionRow',
                                });
                                return;
                            }
                        }
                    }
                    if (impact === 'delete' || impact === 'archive') {
                        if (update.success && (update.data.body.t === 'delete-session'
                            || update.data.body.t === 'session-share-revoked')) {
                            // The shared retirement owner removes every membership for
                            // this exact Home and fences an older page still in flight.
                            const sessionId = update.data.body.t === 'delete-session'
                                ? update.data.body.sid
                                : update.data.body.sessionId;
                            retireConcurrentSession(entry, sessionId, update.data.body.t === 'delete-session');
                            return;
                        }
                        if (update.success && update.data.body.t === 'update-session'
                            && update.data.body.archivedAt !== undefined) {
                            const body = update.data.body;
                            const currentRow = storage.getState().sessionListRowsByServerId[entry.id]?.[body.id];
                            if (currentRow) {
                                storage.getState().applyServerScopedSessionListRowPatches(entry.id, [{
                                    sessionId: body.id,
                                    patch: {
                                        archivedAt: body.archivedAt,
                                        updatedAt: update.data.createdAt,
                                        seq: computeNextSessionSeqFromUpdate({
                                            currentSessionSeq: currentRow.seq ?? 0,
                                            updateType: 'update-session',
                                            containerSeq: update.data.seq,
                                            messageSeq: undefined,
                                        }),
                                    },
                                }]);
                                fireAndForget(invalidateSessionListQueryHome(entry.id), {
                                    tag: 'concurrentSessionCache.archive.query',
                                });
                                return;
                            }
                        }
                    }
                    queueRefresh(entry, 'socket', 'refresh');
                });
                socket.on('ephemeral', (raw: unknown) => {
                    if (!isManagedServerActive(entry) || entry.socket !== socket) return;
                    const usage = ephemeralReader.safeParse(raw);
                    if (usage.success && usage.data.type === 'local-service-public-preview-changed' && ingressAccountId) {
                        notifyLocalServicePublicPreviewChange({ serverId: entry.id, accountId: ingressAccountId, change: usage.data });
                        return;
                    }
                    if (usage.success && (usage.data.type === 'transcript-stream-segment' || usage.data.type === 'transcript-stream-segment-delta')) {
                        const update = usage.data;
                        fireAndForget(captureSessionRealtimeScope().then(scope => getSyncSingleton().consumeSessionRealtimeEphemeralForHome({
                            ...scope, update,
                        })), { tag: 'concurrentSessionCache.sessionStream' });
                        return;
                    }
                    if (usage.success && usage.data.type === 'team-credential-usage-changed') {
                        notifyTeamCredentialUsageChanged({ serverId: entry.id, ...usage.data });
                        return;
                    }
                    if (usage.success && (usage.data.type === 'usage-sources-invalidated'
                        || entry.snapshotDemanded && usage.data.type === 'usage')) {
                        // Source observers demand this socket without an inventory snapshot.
                        applyUsageSocketUpdate(usage.data, entry.id, ingressAccountId);
                        return;
                    }
                    // A demanded read can live on this authenticated Home without
                    // demanding its session/Machine census. Reconnect still renews
                    // that read's existing qualified recovery subscription.
                    if (usage.success && usage.data.type === 'machine-activity' && ingressAccountId
                        && usage.data.active === true && usage.data.reconnected === true) {
                        clearMachineRequestReachabilityForMachine({ serverId: entry.id, accountId: ingressAccountId }, usage.data.id);
                    }
                    if (entry.machineInventoryDemanded && usage.success && usage.data.type === 'machine-activity' && ingressAccountId) {
                        const update = usage.data;
                        storage.getState().applyMachineActivityUpdates([
                            { id: update.id, active: update.active, activeAt: update.activeAt },
                        ], { sourceServerId: entry.id });
                    }
                    if (usage.success && usage.data.type === 'machine-work-summary-changed') {
                        publishMachineWorkSummaryChanged(entry.id, usage.data.machineId);
                        return;
                    }
                    if (usage.success && usage.data.type === EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1) {
                        notifyExecutionRunActivityFromUpdate(entry.id, raw);
                        return;
                    }
                    if (!entry.snapshotDemanded) return;
                    if (usage.success && usage.data.type === 'session-message-reply-pending-v1' && ingressAccountId) {
                        publishSessionMessageReplyInvalidation({ serverId: entry.id, accountId: ingressAccountId }, usage.data);
                        return;
                    }
                    statusDemandTransport.observeEphemeral(raw);
                    if (raw && typeof raw === 'object' && 'type' in raw && raw.type === 'scm-diff-summary-result-updated') {
                        notifyScmDiffSummaryResultActivity(entry.id, raw);
                        return;
                    }
                    if (raw && typeof raw === 'object' && 'type' in raw && raw.type === 'execution-run-updated') {
                        notifyExecutionRunActivityFromUpdate(entry.id, raw);
                        return;
                    }
                    const update = normalizeActionOperationEphemeralIngress(raw);
                    if (!update || !ingressAccountId) return;
                    const accountId = ingressAccountId;
                    const carrier = entry.irohLease;
                    const request = createServerFetchAtEndpoint({ endpointUrl: entry.serverUrl, serverId: entry.id, credentials,
                        accountEncryptionObservation: entry.accountEncryptionObservation?.binding,
                        ...(carrier ? { runtimeOrigin: carrier.runtimeOrigin } : {}),
                        ...(carrier?.homeCarrier ? { homeCarrier: carrier.homeCarrier } : {}),
                        ...(carrier?.certificateEndpoint ? { certificateEndpoint: carrier.certificateEndpoint } : {}),
                    });
                    fireAndForget((async () => {
                        const encryption = await getOrCreateEncryption(entry);
                        const cipherLifetime = captureEncryptionGenerationCurrentness(encryption, { accountId, serverId: entry.id });
                        const isCurrent = () => isManagedServerActive(entry) && entry.socket === socket && entry.credentials === credentials
                            && entry.encryption === encryption && entry.irohLease === carrier && cipherLifetime.isCurrent();
                        if (!isCurrent()) return;
                        const mode = (await fetchAccountEncryptionMode(credentials, { request, usage: 'identity' })).mode;
                        if (!isCurrent()) return;
                        await consumeActionOperationSnapshotPush({ update, accountId, accountEncryptionMode: mode,
                            sourceServerId: entry.id,
                            ...(encryption ? { openSnapshot: (ciphertext: string) => encryption.openActionOperationSnapshotRaw(ciphertext) } : {}),
                            readSnapshot: operationId => getActionOperation({ operationId, machineId: update.machineId,
                                serverId: entry.id, accountId, requireCurrentDomainFacts: true }),
                            shouldContinue: isCurrent,
                            onSnapshot: operation => actionOperationPresentationCoordinator.observe(operation),
                        });
                    })(), { tag: 'concurrentSessionCache.actionOperationEphemeral' });
                });

                entry.detachSocketTransportListeners = [
                    attachManagedSessionHumanPresenceSocket({
                        serverId: entry.id, token: credentials.token, socket, transport,
                    }),
                    attachManagedSessionConsumptionSocket({ serverId: entry.id, socket, transport,
                        onLiveConsumptionAdmitted: sessionIds => {
                            const isCurrent = () => isManagedServerActive(entry) && entry.socket === socket && entry.credentials === credentials;
                            if (!isCurrent()) return;
                            getSyncSingleton().onSessionLiveConsumptionAdmittedForHome(entry.id, sessionIds, isCurrent);
                        },
                    }),
                    transport.onConnected(() => {
                        if (!isManagedServerActive(entry) || entry.socket !== socket) return;
                        // An authenticated secondary socket carries no history of edits during its gap.
                        // Mark held pages before the consumption ACK starts any catch-up.
                        if (missedSessionUpdates) {
                            missedSessionUpdates = false;
                            getSyncSingleton().markRetainedTranscriptsAfterSecondarySocketGap(entry.id);
                        }
                        entry.hasConnectedSessionSocket = true;
                        accountEncryptionObservation?.connected();
                        if (ingressAccountId) clearMachineRequestReachabilityForScope({ serverId: entry.id, accountId: ingressAccountId });
                        notifyExecutionRunActivityReconnect(entry.id);
                        if (ingressAccountId) publishSessionMessageRepliesReconnected({ serverId: entry.id, accountId: ingressAccountId });
                        statusDemandTransport.resend();
                        // This content-free secondary transport has no changes
                        // cursor. Connecting may have missed writes since a reader's
                        // initial snapshot (including before the first connect), so
                        // invalidate this Home's reconstructible Account projections.
                        publishHomeAccountChange(entry.id, undefined, {
                            source: 'connected',
                            ...(ingressAccountId ? { socketAccountId: ingressAccountId } : {}),
                        });
                        queueRefresh(entry);
                    }),
                    transport.onDisconnected(() => {
                        if (!isManagedServerActive(entry) || entry.socket !== socket) return;
                        missedSessionUpdates = entry.hasConnectedSessionSocket;
                        accountEncryptionObservation?.disconnected();
                    }),
                    () => statusDemandTransport.dispose(),
                ];
                return transport;
            };
            // Keep initial construction synchronous so the existing cache
            // reconciliation catch can retire a partially constructed entry.
            // start() consumes this transport immediately, before awaiting its dial.
            let initialTransport: ManagedConnectionTransport | null = createTransport();
            entry.socketSupervisor = createSocketConnectionSupervisor({
                certificateEndpoint: irohLease.certificateEndpoint,
                onStateChange: state => {
                    if (state.phase === 'auth_failed' && isManagedServerActive(entry) && entry.credentials === credentials) {
                        reportSocketBearerRejection(entry.serverUrl, credentials.token, irohLease.certificateEndpoint);
                    }
                },
                createTransport: () => {
                    const transport = initialTransport;
                    initialTransport = null;
                    return transport ?? createTransport();
                },
            });
        }
        fireAndForget(entry.socketSupervisor.start(), { tag: 'concurrentSessionCache.socket' });
    }, credentials.token, irohLease.certificateEndpoint);

    await acquireManagedServerReachability(entry);
}

async function acquireManagedServerReachability(entry: ManagedConcurrentServer): Promise<void> {
    if (!isManagedServerActive(entry) || !entry.irohLease) return;
    const acquireGeneration = entry.reachabilityAcquireGeneration + 1;
    entry.reachabilityAcquireGeneration = acquireGeneration;
    const readCurrentCredentials = captureHomeCredentialRecovery(entry.id, entry.credentials, true).readCurrentCredentials;
    const lease = await acquireServerReachabilitySupervisor({
        serverUrl: entry.serverUrl,
        serverId: entry.id,
        token: entry.credentials.token,
        ...(readCurrentCredentials ? { readToken: () => readCurrentCredentials()?.token ?? null } : {}),
        ...(entry.irohLease && normalizeServerUrl(entry.irohLease.runtimeOrigin) !== entry.serverUrl
            ? { runtimeOrigin: entry.irohLease.runtimeOrigin }
            : {}),
        // An ingress-less secondary Home has no URL a platform fetch can probe,
        // so readiness is proven over the same carrier its requests will use.
        homeCarrier: entry.irohLease?.homeCarrier ?? null,
        ...(entry.irohLease.certificateEndpoint ? { certificateEndpoint: entry.irohLease.certificateEndpoint } : {}),
    });

    if (
        !started
        || managedServers.get(entry.id) !== entry
        || entry.reachabilityAcquireGeneration !== acquireGeneration
    ) {
        await lease.release().catch(() => undefined);
        return;
    }

    const previousRelease = entry.reachabilityRelease;
    entry.reachabilityRelease = lease.release;
    await previousRelease?.().catch(() => undefined);
}

async function acquireConcurrentHomeTransport(
    target: ConcurrentTarget,
    credentials: AuthCredentials,
    signal?: AbortSignal,
): Promise<ResolvedServerScopedTransport> {
    // Reuse the existing single AppState owner for every native loopback
    // carrier; concurrent Homes do not create a second lifecycle mount.
    if (target.homeConnectionDescriptor?.endpoints.some((endpoint) => endpoint.kind === 'iroh')) {
        startNativeLoopbackTunnelRuntimeAppStateLifecycle();
    }
    let transient = false;
    let transport: ResolvedServerScopedTransport;
    try {
        transport = await resolveServerScopedTransport({
            profile: {
                serverUrl: target.serverUrl,
                canonicalServerUrl: target.canonicalServerUrl ?? target.serverUrl,
                homeConnectionDescriptor: target.homeConnectionDescriptor,
            },
            credentials,
            signal,
            probeReadinessOnce: true,
            onCarrier: (verdict) => { transient = isTransientHomeCarrierFailure(verdict); },
        });
    } catch (error) {
        if (transient) throw new TransientConcurrentHomeCarrierError(error);
        throw error;
    }
    // The certificate's local forwarder can also die while the App is suspended.
    if (transport.certificateEndpoint) startNativeLoopbackTunnelRuntimeAppStateLifecycle();
    return transport;
}

class TransientConcurrentHomeCarrierError extends Error {
    constructor(cause: unknown) {
        super('Secondary Home carrier is temporarily unavailable', { cause });
    }
}

function resolveDesiredConcurrentTargets(): ConcurrentTarget[] {
    const profiles = listServerProfiles();
    const appliedServerId = getAppliedActiveServerId();
    // Once the focused switch begins, its old singleton has already been
    // retired. The applying Home is the only Home that must stay out of the
    // secondary cache; the former applied Home can now be reconciled there.
    const activeServerId = applyingActiveServerId || appliedServerId;
    const stagedActiveServerId = normalizeServerId(getActiveServerSnapshot().serverId);
    const hasUnappliedStagedTarget = stagedActiveServerId
        && !areServerProfileIdentifiersEquivalent(stagedActiveServerId, appliedServerId);
    const selectionSettings = readConcurrentSelectionSettings();
    return resolveConcurrentTargets({
        activeServerId,
        profiles: profiles.map((profile) => ({
            id: profile.id,
            serverUrl: profile.serverUrl,
            name: profile.name,
            serverIdentityId: profile.serverIdentityId,
            legacyServerIds: profile.legacyServerIds,
            homeConnectionDescriptor: profile.homeConnectionDescriptor,
            canonicalServerUrl: profile.canonicalServerUrl,
            savedAddressKey: createServerUrlComparableKey(resolveSavedProfileConnectionAddress(profile)),
            selectedHomeApplicationOrigin: resolveProfileSelectedHomeApplicationOrigin(profile),
        })),
        settings: selectionSettings,
        observedServerIds: getHomeAccountChangeDemandedServerIds(),
        queryRowServerIds: getHomeAccountChangeDemandedServerIds('sessionListRows'),
        machineInventoryServerIds: getHomeAccountChangeDemandedServerIds('machines'),
    }).filter((target) => (
        !areServerProfileIdentifiersEquivalent(target.id, applyingActiveServerId)
        && (!hasUnappliedStagedTarget || !areServerProfileIdentifiersEquivalent(target.id, stagedActiveServerId))
    ));
}

async function reconcileConcurrentServers(requestRevision: number): Promise<void> {
    if (!started || requestRevision !== reconcileRequestRevision) return;
    const targets = resolveDesiredConcurrentTargets();

    for (const target of targets) {
        if (!getManagedServer(target.id)) {
            publishConcurrentSessionListTargetObservation({ target, phase: 'loading' });
        }
    }

    const desiredById = new Map(targets.map((target) => [target.id, target]));

    for (const existingId of readConcurrentHomeIds()) {
        if (!desiredById.has(existingId)
            && !targets.some(target => areServerProfileIdentifiersEquivalent(target.id, existingId))) {
            stopManagedServer(existingId);
            clearConcurrentSessionListCache(existingId);
            clearConcurrentMachineListCache(existingId);
        }
    }

    // Each target has independent credential, carrier, reachability, socket and
    // feature owners. Starting them serially lets one slow/offline Home delay
    // every later Home, so reconcile the target-local lifecycles concurrently.
    await Promise.allSettled(targets.map(target => reconcileConcurrentHome(target, requestRevision)));
}

async function reconcileConcurrentHome(
    target: ConcurrentTarget,
    requestRevision: number,
    reconnecting?: ManagedConcurrentServer,
    admittedTransport?: ResolvedServerScopedTransport,
): Promise<void> {
    // A carrier notification replaces the admitted entry before any asynchronous work can reuse its transport.
    const credentials = reconnecting?.credentials
        ?? await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.id });
    if (!started || requestRevision !== reconcileRequestRevision
        || (reconnecting && !isManagedServerActive(reconnecting))) {
        await admittedTransport?.release().catch(() => undefined);
        return;
    }
    if (!credentials) {
        retireReplacedSessionListAccount(target.id, null);
        if (targetDemandsMachineInventory(target)) {
            updateConcurrentMachineListCache({ serverId: target.id, machines: null, status: 'signedOut' });
        }
        return;
    }

    retireReplacedSessionListAccount(target.id, readCredentialAccountId(credentials));
    const existing = getManagedServer(target.id);
    if (
        existing
        && !reconnecting
        && existing.serverUrl === target.serverUrl
        && areAuthCredentialsEquivalent(existing.credentials, credentials)
        && existing.transportConfigKey === (target.transportConfigKey ?? null)
        && (existing.irohLease !== null || existing.carrierRecovery !== null)
    ) {
        const snapshotDemanded = target.observationOnly !== true;
        const wasQueryOnly = isQueryOnlySessionListHome(existing);
        existing.queryRowsDemanded = target.queryRows === true;
        const machineInventoryDemanded = targetDemandsMachineInventory(target);
        if (existing.snapshotDemanded !== snapshotDemanded || existing.machineInventoryDemanded !== machineInventoryDemanded) {
            const retiringSessions = existing.snapshotDemanded && !snapshotDemanded;
            const retiringMachines = existing.machineInventoryDemanded && !machineInventoryDemanded;
            existing.snapshotDemanded = snapshotDemanded;
            existing.machineInventoryDemanded = machineInventoryDemanded;
            if (retiringSessions || retiringMachines) {
                existing.refreshQueued = null;
                existing.refreshAbortController?.abort('secondary-inventory-demand-retired');
                if (existing.refreshTimer) clearTimeout(existing.refreshTimer);
                existing.refreshTimer = null;
                existing.refreshTimerIntent = null;
            }
            if (retiringSessions) {
                existing.sessionListFrontier = EMPTY_ORDINARY_SESSION_LIST_FRONTIER;
                existing.hasFetchedSessionListSnapshot = false;
                existing.lastSessionListSuccessAt = null;
                clearConcurrentSessionListCache(existing.id);
            }
            if (retiringMachines) clearConcurrentMachineListCache(existing.id);
            if (snapshotDemanded) publishConcurrentSessionListObservation({ entry: existing, phase: 'loading' });
            publishConcurrentInventoryReachability(existing);
        }
        if (wasQueryOnly !== isQueryOnlySessionListHome(existing)) {
            notifySessionListQueryAvailability(existing.id);
        }
        if (existing.serverName !== target.serverName) {
            existing.serverName = target.serverName;
            const cached = storage.getState().concurrentSessionListCacheByServerId?.[existing.id] ?? null;
            if (cached) {
                updateConcurrentSessionListCache({
                    serverId: existing.id,
                    entry: {
                        ...cached,
                        serverName: target.serverName,
                    },
                });
            }
        }
        return;
    }

    if (existing) {
        stopManagedServer(target.id);
    }
    const next = createManagedServer(target, credentials, existing);
    let irohLease: ResolvedServerScopedTransport;
    try {
        irohLease = admittedTransport ?? await acquireConcurrentHomeTransport(target, credentials);
    } catch (error) {
        if (!started || requestRevision !== reconcileRequestRevision || !isManagedServerActive(next)) {
            return;
        }
        // Unsafe Iroh verification failures fail this Home closed. Do not
        // create the ordinary HTTPS reachability/socket/refresh bypass.
        // Publish the failure as this Home's own status so consumers can
        // tell an unreachable Home from one that was never selected, and
        // keep its last known rows instead of blanking a hydrated list.
        if (targetDemandsMachineInventory(target)) {
            updateConcurrentMachineListCache({
                serverId: target.id,
                machines: storage.getState().machineListByServerId?.[target.id] ?? null,
                status: 'error',
            });
        }
        publishConcurrentSessionListTargetObservation({ target, phase: 'offline' });
        if (error instanceof TransientConcurrentHomeCarrierError) {
            const recovery = new AbortController();
            next.carrierRecovery = recovery;
            fireAndForget((async () => {
                let transport: ResolvedServerScopedTransport;
                try {
                    transport = await recoverServerReachabilityCarrier({
                        serverUrl: target.serverUrl,
                        token: credentials.token,
                        signal: recovery.signal,
                        admit: (signal) => acquireConcurrentHomeTransport(target, credentials, signal),
                        isTransient: (failure) => failure instanceof TransientConcurrentHomeCarrierError,
                        release: (transport) => transport.release(),
                    });
                } catch {
                    // This Home already published offline. A terminal refusal
                    // ends its retry even if the group reconciles again.
                    return;
                }
                const current = isManagedServerActive(next) && !recovery.signal.aborted
                    ? resolveDesiredConcurrentTargets().find(candidate => (
                        candidate.id === next.id && candidate.serverUrl === next.serverUrl
                        && (candidate.transportConfigKey ?? null) === next.transportConfigKey
                    ))
                    : undefined;
                if (!current) {
                    await transport.release().catch(() => undefined);
                    return;
                }
                await reconcileConcurrentHome(current, reconcileRequestRevision, next, transport);
            })(), { tag: 'concurrentSessionCache.carrierRecovery' });
        }
        return;
    }
    if (!started || requestRevision !== reconcileRequestRevision || !isManagedServerActive(next)) {
        await irohLease.release().catch(() => undefined);
        return;
    }
    try {
        await connectManagedServer(next, irohLease);
    } catch {
        // Replace only this failed owner, before asynchronous cleanup. Its
        // Account/frontier remain proven, but none of its partial network
        // resources become the retained corpus's new publisher.
        const retained = isManagedServerActive(next)
            ? createManagedServer(target, credentials, next)
            : null;
        const disposing = disposeManagedServer(next);
        if (retained && isManagedServerActive(retained)) {
            if (targetDemandsMachineInventory(target)) {
                updateConcurrentMachineListCache({
                    serverId: target.id,
                    machines: storage.getState().machineListByServerId?.[target.id] ?? null,
                    status: 'error',
                });
            }
            publishConcurrentSessionListTargetObservation({ target, phase: 'offline' });
        }
        await disposing;
        return;
    }
    // Reconcile the complete descriptor through this secondary Home's
    // already-authenticated scoped carrier. Public capability discovery is
    // privacy-reduced and cannot establish a new canonical generation.
    await refreshAuthenticatedServerFeaturesSnapshot({
        credentials,
        force: true,
        serverId: target.id,
        scopedTransport: irohLease,
    });
}

function scheduleReconcile(): void {
    if (!started) return;
    reconcileRequestRevision += 1;
    if (reconcileTimer) return;
    reconcileTimer = setTimeout(() => {
        reconcileTimer = null;
        void reconcileConcurrentServers(reconcileRequestRevision);
    }, 0);
}

function pauseManagedServersForNetworkDisallowed(): void {
    for (const entry of managedServers.values()) {
        if (entry.refreshTimer) {
            clearTimeout(entry.refreshTimer);
            entry.refreshTimer = null;
        }
        void entry.socketSupervisor?.stop();
    }
}

function resumeManagedServersForNetworkAllowed(): void {
    for (const entry of managedServers.values()) {
        void acquireManagedServerReachability(entry).catch(() => undefined);
        if (entry.reachabilityState.phase === 'online') {
            fireAndForget(entry.socketSupervisor?.start() ?? Promise.resolve(), { tag: 'concurrentSessionCache.socket.resume' });
        }
        queueRefresh(entry);
    }
    scheduleReconcile();
    schedulePushTokenReconciliation();
}

export function startConcurrentSessionCacheSync(): void {
    if (started) return;
    started = true;
    applyingActiveServerId = '';
    startPushTokenReconciliation();
    homeAccountDemandUnsubscribe = subscribeHomeAccountChangeDemand(scheduleReconcile);
    const reconnectHomes = (matches: (entry: ManagedConcurrentServer) => boolean) => {
        const entries = [...managedServers.values()].filter(matches);
        if (entries.length === 0) return;
        const requestRevision = reconcileRequestRevision;
        for (const target of resolveDesiredConcurrentTargets()) {
            const entry = entries.find(candidate => candidate.id === target.id);
            if (!entry) continue;
            fireAndForget(reconcileConcurrentHome(target, requestRevision, entry), { tag: 'concurrentSessionCache.carrierRecovery' });
        }
    };
    const stopIrohRecovery = subscribeIrohHomeTunnelRecoveryRequired(({ leaseId }) =>
        reconnectHomes(entry => entry.irohLease?.leaseId === leaseId));
    const stopCertificateRecovery = subscribeHomeClientCertificateEndpointRecovery(change => {
        reconnectHomes(entry => {
            const transport = entry.irohLease;
            if (transport?.carrier === 'iroh') return false;
            if (change.kind === 'endpoint_lost') return transport?.leaseId === change.leaseId;
            if (transport?.certificateEndpoint) {
                if (change.kind === 'binding_available') return false;
                if (change.kind === 'binding_reconfirmed' && entry.reachabilityState.phase === 'online') return false;
            }
            // A Home that could not connect with the old binding has only its saved address.
            const address = transport?.runtimeOrigin ?? resolveSavedHomeRuntimeOrigin(entry.serverUrl, entry.id) ?? entry.serverUrl;
            return resolveHomeClientCertificateOrigin(address) === change.origin;
        });
    });
    carrierRecoveryUnsubscribe = () => { stopIrohRecovery(); stopCertificateRecovery(); };
    let lastAppliedActiveServerId = normalizeServerId(getAppliedActiveServerId());

    const releaseFocusedSecondaryOwnership = (serverIdRaw: string, clearProjection: boolean) => {
        const serverId = normalizeServerId(serverIdRaw);
        for (const managedServerId of Array.from(managedServers.keys())) {
            if (!areServerProfileIdentifiersEquivalent(managedServerId, serverId)) continue;
            stopManagedServer(managedServerId);
            if (clearProjection) {
                clearConcurrentSessionListCache(managedServerId);
                clearConcurrentMachineListCache(managedServerId);
            }
        }
    };

    let lastConfigKey = '';
    storageUnsubscribe = storage.subscribe((state) => {
        if (loadEffectiveHomeViewState()) return;
        const key = JSON.stringify({
            serverSelectionGroups: Array.isArray(state.settings.serverSelectionGroups)
                ? state.settings.serverSelectionGroups
                : [],
            serverSelectionActiveTargetKind: state.settings.serverSelectionActiveTargetKind ?? null,
            serverSelectionActiveTargetId: state.settings.serverSelectionActiveTargetId ?? null,
        });
        if (key === lastConfigKey) return;
        lastConfigKey = key;
        scheduleReconcile();
    }, { settings: ['serverSelectionGroups', 'serverSelectionActiveTargetKind', 'serverSelectionActiveTargetId'] });

    applyingActiveServerUnsubscribe = subscribeApplyingActiveServer((nextServerId, _generation = -1) => {
        applyingActiveServerId = normalizeServerId(nextServerId);
        releaseFocusedSecondaryOwnership(nextServerId, false);
        for (const target of resolveDesiredConcurrentTargets()) {
            if (!getManagedServer(target.id)) {
                publishConcurrentSessionListTargetObservation({ target, phase: 'loading' });
            }
        }
        scheduleReconcile();
    });
    activeServerUnsubscribe = subscribeAppliedActiveServer((nextServerIdRaw, _generation = -1) => {
        const previousServerId = lastAppliedActiveServerId;
        const nextServerId = normalizeServerId(nextServerIdRaw);
        applyingActiveServerId = '';
        releaseFocusedSecondaryOwnership(nextServerId, true);
        if (previousServerId) {
            invalidateCachedTransferRoutesForServer({ serverId: previousServerId });
        }
        if (nextServerId && nextServerId !== previousServerId) {
            invalidateCachedTransferRoutesForServer({ serverId: nextServerId });
        }
        lastAppliedActiveServerId = nextServerId;
        scheduleReconcile();
    });

    serverProfilesUnsubscribe = subscribeServerProfiles(() => {
        scheduleReconcile();
        schedulePushTokenReconciliation();
    });
    homeViewStateUnsubscribe = subscribeEffectiveHomeViewState(() => {
        scheduleReconcile();
    });
    homeCredentialMutationsUnsubscribe = subscribeHomeCredentialMutations((event) => {
        // Withdraw a changed Account synchronously before its queued replacement.
        // Same-Account credential rotation keeps the canonical retained-corpus proof.
        const accountId = event.kind === 'credentials_set' && event.credentials
            ? readCredentialAccountId(event.credentials) : null;
        for (const serverId of readConcurrentHomeIds()) {
            if (areServerProfileIdentifiersEquivalent(serverId, event.serverId)) {
                retireReplacedSessionListAccount(serverId, accountId);
            }
        }
        scheduleReconcile();
        schedulePushTokenReconciliationForHome(event.serverId, event.kind === 'credentials_removed');
    });

    networkAllowedUnsubscribe = subscribeServerReachabilityNetworkAllowed((allowed) => {
        if (allowed) {
            resumeManagedServersForNetworkAllowed();
            return;
        }
        pauseManagedServersForNetworkDisallowed();
    });

    scheduleReconcile();
    schedulePushTokenReconciliation();
}

export function stopConcurrentSessionCacheSync(): void {
    if (!started) return;
    started = false;
    applyingActiveServerId = '';
    stopPushTokenReconciliation();
    reconcileRequestRevision += 1;

    if (reconcileTimer) {
        clearTimeout(reconcileTimer);
        reconcileTimer = null;
    }
    if (storageUnsubscribe) {
        storageUnsubscribe();
        storageUnsubscribe = null;
    }
    if (activeServerUnsubscribe) {
        activeServerUnsubscribe();
        activeServerUnsubscribe = null;
    }
    if (applyingActiveServerUnsubscribe) {
        applyingActiveServerUnsubscribe();
        applyingActiveServerUnsubscribe = null;
    }
    if (serverProfilesUnsubscribe) {
        serverProfilesUnsubscribe();
        serverProfilesUnsubscribe = null;
    }
    if (homeViewStateUnsubscribe) {
        homeViewStateUnsubscribe();
        homeViewStateUnsubscribe = null;
    }
    if (homeCredentialMutationsUnsubscribe) {
        homeCredentialMutationsUnsubscribe();
        homeCredentialMutationsUnsubscribe = null;
    }
    homeAccountDemandUnsubscribe?.();
    homeAccountDemandUnsubscribe = null;
    if (networkAllowedUnsubscribe) {
        networkAllowedUnsubscribe();
        networkAllowedUnsubscribe = null;
    }
    carrierRecoveryUnsubscribe?.();
    carrierRecoveryUnsubscribe = null;

    for (const serverId of Array.from(managedServers.keys())) {
        stopManagedServer(serverId);
    }
}
