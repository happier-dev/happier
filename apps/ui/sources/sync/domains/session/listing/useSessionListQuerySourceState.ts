import { isServerFeaturesAccessRefused, retryServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveHomeListDisplayLabel } from '@/components/settings/server/homeDisplayName';
import * as React from 'react';
import { useSessionListAgentTargetDemand } from './useSessionListAgentTargetDemand';
import { featureRequiresServerSnapshot, type FeatureId } from '@happier-dev/protocol/features/catalog';
import { supportsSessionListMembershipSelectionV1, supportsSessionListProjectSelectionV1, type SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';

import type { SessionListFailure } from './sessionListFailure';
import {
    useMachineDisplaysByServerId,
    useMachineListStatusByServerId,
    useOrdinarySessionListMembershipByServerId,
    useSessionListQueryMembershipByKey,
    useSessionListHomeObservations,
    useSessionListRowsByServerId,
    useSetting,
    storage,
} from '@/sync/domains/state/storage';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { subscribeConcurrentSessionListQueryAvailability } from '@/sync/runtime/orchestration/concurrentSessionCache';
import { buildSessionListIndexWithServerScope } from '@/sync/store/sessionListIndex/buildSessionListIndexWithServerScope';
import type { buildMachineDisplaysByIdFromMachineList } from '@/sync/store/sessionListIndex/buildMachineDisplaysByIdFromMachineList';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionListRenderableSession } from './sessionListRenderable';
import type { SessionAddress } from '../sessionAddress';
import { normalizeSessionListKeyParts } from './sessionListKeyNormalization';
import {
    resolveRuntimeFeatureDecisionFromSnapshot,
    useServerFeaturesMainSelectionSnapshot,
    type ServerFeaturesMainSelectionSnapshot,
} from '@/sync/domains/features/featureDecisionRuntime';
import type { FeatureLocalPolicySettings } from '@/sync/domains/features/featureLocalPolicy';
import { useFeatureLocalPolicySettings } from '@/hooks/server/useFeatureLocalPolicySettings';
import { readServerCredentialPresentationAccountId } from '@/sync/domains/scope/serverCredentialAccountScope';
import {
    useServerCredentialAccountScopes,
    type ServerCredentialAccountScopeBinding,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';

import {
    createSessionListQueryHomeController,
    projectSessionListQueryDiscoveryRefusal,
    projectUnmountedSessionListQueryHome,
    type SessionListOrdinaryPageAdapter,
    type SessionListPageSelection,
    type SessionListQueryDiscoveryRefusal,
    type SessionListQueryHomeController,
    type SessionListQueryHomeState,
    type SessionListQueryMembership,
} from './sessionListQueryController';
import {
    fetchSessionListQueryPageForHome,
    getSessionListQueryHomeAvailability,
    loadNextOrdinarySessionListPage,
    openCompleteSessionListQueryCoverage,
    useAppliedSessionListQuerySocketOnline,
    readOrdinarySessionListHomeState,
    readSessionListQueryCorpusRevision,
    refreshOrdinarySessionList,
    resolveOrdinarySessionListHomeOwner,
    retrySessionListQueryHome,
} from './sessionListQueryRuntime';
import type { SessionListRowChanges } from '@/sync/store/hooks';
import { shouldRebuildSessionListIndexForRowStateChange } from './sessionListIndexRebuildImpact';
import { buildSessionListQueryKey } from './sessionListQueryKey';
import { resolveSessionListHomeKey, type SessionListRowStateByServerId } from './sessionListRowStateLookup';
import { subscribeSessionListQueryHomeInvalidation } from './sessionListQueryInvalidation';
import { isSessionListQueryHomeCoverageComplete } from './sessionListHomeObservation';
import { createSessionListRowSelection, type SessionListRowPredicate } from './sessionListRowSelection';
import { resolveOrdinarySessionListContinuation } from '@/sync/engine/sessions/ordinarySessionListFrontier';

export type SessionListQueryHomeInput = Readonly<{
    serverId: string;
    /**
     * Derived corpus identity. Callers may pass the value produced by
     * `buildSessionListQueryKey`, but this hook always re-derives it from
     * `{serverId, query}` so no caller can supply a contradictory identity.
     */
    queryKey?: string;
    query: SessionListQueryV1;
    /** A selected Home outside the mounted group contributes coverage only. */
    mounted?: false;
    /** Keep the selected corpus and its retained rows while the surface holds page reads. */
    deferRead?: boolean;
    /** Apply only exhausted relations for consumers that need the whole corpus. */
    readMode?: 'complete';
    selectSession?: SessionListPageSelection;
    /**
     * The surface reads facts of every row in the corpus (a local predicate, a candidate list), not
     * only the rows it shows. Without it a page reads the Sessions its viewport shows and no others.
     */
    hydration?: 'required';
    /**
     * Mounted Sessions corpora use `query`. Independent secondary consumers
     * use `rowOnly` to hydrate the shared exact-Home rows without publishing a
     * competing mounted-filter membership.
     */
    queryMembership?: 'query' | 'rowOnly';
    /**
     * Released GET adapter for this corpus, used when the Home cannot serve the
     * strict query. Ordinary/archived GET and the strict query are request adapters
     * over this one per-Home pagination owner.
     */
    ordinaryAdapter?: SessionListOrdinaryPageAdapter | null;
}>;

/** The query corpora's lifecycle without their rows: what a membership-only consumer reads. */
export type SessionListQueryHomeStatesState = Readonly<{
    supportByServerId: Readonly<Record<string, SessionListQueryHomeSupport | undefined>>;
    statesByServerId: Readonly<Record<string, SessionListQueryHomeState | undefined>>;
    /**
     * The shared membership projection each list surface renders: the applied page while one
     * answers, otherwise the store's last-known membership for this exact Account/Home/query
     * (`null` when neither exists). Last-known membership never makes `coverageComplete` true.
     */
    membershipByServerId: Readonly<Record<string, readonly SessionAddress[] | null>>;
    coverageComplete: boolean;
    /** Each settles with the failure of a Home it read, or nothing when all of them answered. */
    loadNext(): Promise<SessionListFailure | undefined>;
    refresh(): Promise<SessionListFailure | undefined>;
    retry(): Promise<SessionListFailure | undefined>;
}>;

export type SessionListQuerySourceState = Readonly<{
    statesByServerId: Readonly<Record<string, SessionListQueryHomeState | undefined>>;
    byServerId: Readonly<Record<string, ReadonlyArray<SessionListIndexItem> | null | undefined>>;
    source: ReadonlyArray<SessionListIndexItem> | null;
    coverageComplete: boolean;
    hasContinuation: boolean;
    /** Each settles with the failure of a Home it read, or nothing when all of them answered. */
    loadNext(): Promise<SessionListFailure | undefined>;
    refresh(): Promise<SessionListFailure | undefined>;
    retry(): Promise<SessionListFailure | undefined>;
}>;

/**
 * A zero-Home query is authoritative only when the mounted filter owner has
 * already observed Homes and proved that none can match the qualified facets.
 * Startup before Home discovery is the same array shape but is not an empty
 * result, so it must stay incomplete.
 */
export function resolveEmptySessionListQueryCoverage(input: Readonly<{
    enabled: boolean;
    homeCount: number;
    emptySelectionComplete: boolean;
}>): boolean {
    return input.enabled && input.homeCount === 0 && input.emptySelectionComplete;
}

/**
 * One Home's filtered-listing admission, decided by the canonical feature owner
 * for that exact Home rather than by a Sessions-local bit read or an aggregate
 * over the whole selection.
 *
 * `null` means undecided — the Home has not answered yet — and is never a denial:
 * the controller waits instead of failing a capable Home closed. Everything else
 * fails closed, so a missing or malformed server bit disables the query.
 */
export function resolveSessionListFeatureHomeSupport(
    featureId: FeatureId,
    featureSnapshots: ServerFeaturesMainSelectionSnapshot,
    serverId: string,
    enabled: boolean,
    settings: FeatureLocalPolicySettings,
): boolean | null {
    if (!enabled) return null;
    const snapshot = featureSnapshots.snapshotsByServerId[serverId];
    if (!snapshot && featureRequiresServerSnapshot(featureId)) return null;
    const decision = resolveRuntimeFeatureDecisionFromSnapshot({
        featureId,
        settings,
        // Client-represented features are decided by build/local policy and do
        // not need a Home response. The resolver ignores this placeholder for
        // those features; server-represented features returned above instead.
        snapshot: snapshot ?? { status: 'unsupported', reason: 'endpoint_missing' },
        scope: { scopeKind: 'spawn', serverId },
    });
    if (!decision) return null;
    if (decision.state === 'enabled') return true;
    return decision.state === 'unknown' ? null : false;
}

export type SessionListQueryHomeSupport = boolean | null | SessionListQueryDiscoveryRefusal;

export function resolveSessionListQueryHomeSupport(
    featureSnapshots: ServerFeaturesMainSelectionSnapshot,
    serverId: string,
    enabled: boolean,
    settings: FeatureLocalPolicySettings,
    query?: Pick<SessionListQueryV1, 'membership' | 'projectKeys'>,
): SessionListQueryHomeSupport {
    const snapshot = featureSnapshots.snapshotsByServerId[serverId];
    if (enabled && snapshot?.status === 'error' && snapshot.reason === 'identity_conflict') return snapshot.reason;
    const endpoint = resolveSessionListFeatureHomeSupport(
        'sessions.filteredListing',
        featureSnapshots,
        serverId,
        enabled,
        settings,
    );
    if (enabled && endpoint === null && isServerFeaturesAccessRefused(snapshot)) return 'access_denied';
    const projectSelected = Boolean(query?.projectKeys?.include.length || query?.projectKeys?.exclude.length);
    if (endpoint !== true || (!query?.membership && !projectSelected)) return endpoint;
    if (snapshot?.status !== 'ready') return false;
    // A strict query reader never receives a selector its Home has not advertised.
    return (!query?.membership || supportsSessionListMembershipSelectionV1(snapshot.features))
        && (!projectSelected || supportsSessionListProjectSelectionV1(snapshot.features));
}

/**
 * Composes the endpoint decision with an optional scope-specific decision for
 * one exact Home. `undefined` means the active scope has no additional feature
 * requirement; `null` remains undecided so the controller waits and retries
 * when the canonical feature projection changes.
 */
export function resolveSessionListQueryHomeAdmissionSupport(
    filteredListingSupport: SessionListQueryHomeSupport | undefined,
    scopeFeatureSupport: boolean | null | undefined,
): SessionListQueryHomeSupport {
    if (typeof filteredListingSupport === 'string') return filteredListingSupport;
    if (filteredListingSupport === false || scopeFeatureSupport === false) return false;
    if (filteredListingSupport !== true) return null;
    if (scopeFeatureSupport === undefined) return true;
    return scopeFeatureSupport === true ? true : null;
}

type NormalizedQueryHome = Readonly<{
    serverId: string;
    queryKey: string;
    query: SessionListQueryV1;
    deferRead: boolean;
    readMode?: 'complete';
    selectSession?: SessionListPageSelection;
    hydration?: 'required';
    queryMembership: 'query' | 'rowOnly';
    ordinaryAdapter: SessionListOrdinaryPageAdapter | null;
}>;

/**
 * Per-Home filtered-listing admission.
 *
 * Support is decided once per exact Home through the canonical feature owner. An
 * aggregate decision over the whole selection is never an admission gate: it would
 * let one loading, disabled or unsupported Home suppress a capable one.
 */
export function useSessionListFeatureHomeAvailabilityByServerId(
    featureId: FeatureId,
    serverIds: readonly string[],
    enabled: boolean,
): Readonly<Record<string, boolean | null | 'offline' | 'error'>> {
    const normalizedServerIds = React.useMemo(
        () => [...new Set(serverIds.map((serverId) => serverId.trim()).filter(Boolean))],
        [serverIds],
    );
    const featureSnapshots = useServerFeaturesMainSelectionSnapshot(normalizedServerIds, {
        enabled: enabled && featureRequiresServerSnapshot(featureId),
    });
    const localPolicySettings = useFeatureLocalPolicySettings();
    return React.useMemo(() => {
        const supportByServerId: Record<string, boolean | null | 'offline' | 'error'> = {};
        for (const serverId of normalizedServerIds) {
            const support = resolveSessionListFeatureHomeSupport(
                featureId,
                featureSnapshots,
                serverId,
                enabled,
                localPolicySettings,
            );
            const snapshot = featureSnapshots.snapshotsByServerId[serverId];
            supportByServerId[serverId] = support === null && enabled && snapshot?.status === 'error'
                ? snapshot.reason === 'response_status' || snapshot.reason === 'identity_conflict' ? 'error' : 'offline'
                : support;
        }
        return supportByServerId;
    }, [enabled, featureId, featureSnapshots, localPolicySettings, normalizedServerIds]);
}

export function useSessionListFeatureHomeSupportByServerId(
    featureId: FeatureId,
    serverIds: readonly string[],
    enabled: boolean,
): Readonly<Record<string, boolean | null>> {
    const availability = useSessionListFeatureHomeAvailabilityByServerId(featureId, serverIds, enabled);
    return React.useMemo(() => Object.fromEntries(Object.entries(availability).map(([serverId, status]) =>
        [serverId, typeof status === 'string' ? null : status])), [availability]);
}

export function useSessionListQueryHomeSupportByServerId(
    serverIds: readonly string[],
    enabled: boolean,
    queriesByServerId?: ReadonlyMap<string, SessionListQueryV1>,
): Readonly<Record<string, SessionListQueryHomeSupport>> {
    const normalizedServerIds = React.useMemo(() => [...new Set(serverIds.map(id => id.trim()).filter(Boolean))], [serverIds]);
    const snapshots = useServerFeaturesMainSelectionSnapshot(normalizedServerIds, { enabled });
    const localPolicySettings = useFeatureLocalPolicySettings();
    return React.useMemo(() => Object.fromEntries(normalizedServerIds.map(serverId => [
        serverId,
        resolveSessionListQueryHomeSupport(snapshots, serverId, enabled, localPolicySettings, queriesByServerId?.get(serverId)),
    ])), [enabled, localPolicySettings, normalizedServerIds, queriesByServerId, snapshots]);
}

const NO_QUERY_HOMES: readonly NormalizedQueryHome[] = Object.freeze([]);

function normalizeHomes(homes: readonly SessionListQueryHomeInput[]) {
    const normalized: NormalizedQueryHome[] = [];
    const unmountedStates: Record<string, SessionListQueryHomeState> = {};
    const seen = new Set<string>();
    for (const home of homes) {
        const serverId = home.serverId.trim();
        if (!serverId || seen.has(serverId)) continue;
        seen.add(serverId);
        const queryKey = buildSessionListQueryKey(serverId, home.query);
        if (home.mounted === false) {
            unmountedStates[serverId] = projectUnmountedSessionListQueryHome(queryKey);
            continue;
        }
        normalized.push({
            serverId,
            query: home.query,
            queryKey,
            deferRead: home.deferRead === true,
            readMode: home.readMode,
            selectSession: home.selectSession,
            hydration: home.hydration,
            queryMembership: home.queryMembership ?? 'query',
            ordinaryAdapter: home.ordinaryAdapter ?? null,
        });
    }
    return { homes: normalized.length === 0 ? NO_QUERY_HOMES : normalized, unmountedStates };
}

export function buildSessionListQueryHomeIndex(input: Readonly<{
    addresses: readonly SessionAddress[];
    rowsBySessionId: Readonly<Record<string, SessionListRenderableSession | undefined>> | null | undefined;
    machines: ReturnType<typeof buildMachineDisplaysByIdFromMachineList>;
    layoutV1?: 'projects' | 'recent_activity';
    serverId: string;
    serverName: string | null;
    /** The last index built for this Home: unchanged items (and the array itself) are reused. */
    previousIndex?: ReadonlyArray<SessionListIndexItem> | null;
}>): SessionListIndexItem[] {
    const rows: Record<string, SessionListRenderableSession> = {};
    for (const address of input.addresses) {
        const row = input.rowsBySessionId?.[address.sessionId];
        if (row) rows[address.sessionId] = row;
    }
    const index = buildSessionListIndexWithServerScope({
        sessions: rows,
        machines: input.machines,
        layoutV1: input.layoutV1,
        previousIndex: input.previousIndex ?? null,
        serverScope: {
            serverId: input.serverId,
            serverName: input.serverName,
        },
    });
    const missingAddresses = input.addresses.filter((address) => !input.rowsBySessionId?.[address.sessionId]);
    if (missingAddresses.length === 0) return index;
    // Rows not hydrated yet render as loading placeholders; reuse the previous placeholder objects.
    const previousLoadingBySessionId = new Map(
        (input.previousIndex ?? []).flatMap((item) => (
            item.type === 'session' && item.groupKind === 'loading' ? [[item.sessionId, item] as const] : []
        )),
    );
    const next: SessionListIndexItem[] = [...index];
    for (const address of missingAddresses) {
        const previous = previousLoadingBySessionId.get(address.sessionId);
        next.push(previous && previous.type === 'session' && previous.serverId === address.serverId
            ? previous
            : {
                type: 'session',
                serverId: address.serverId,
                ...(input.serverName ? { serverName: input.serverName } : {}),
                sessionId: address.sessionId,
                keyParts: normalizeSessionListKeyParts(address.serverId, address.sessionId),
                section: 'active',
                groupKind: 'loading',
            });
    }
    const previousIndex = input.previousIndex;
    return previousIndex && previousIndex.length === next.length && previousIndex.every((item, i) => item === next[i])
        ? previousIndex as SessionListIndexItem[]
        : next;
}

/**
 * The exact per-Home completeness predicate. Retained rows may render during any
 * partial state, but only this predicate can turn a zero-row result into an
 * authoritative empty one.
 */
type SessionListQueryInput = Readonly<{
    enabled: boolean;
    agentTargetDemand?: boolean;
    homes: readonly SessionListQueryHomeInput[];
    emptySelectionComplete?: boolean;
}>;

type SessionListQueryHomeStatus = 'ready' | 'unsupported' | 'error' | 'pending';

/**
 * What a Home renders. `current` is the applied page; `retained` is the last-known
 * membership for this exact Account/Home/query while no page can answer (a new
 * controller, an unreachable Home, a transport hand-over). Retained rows never claim
 * coverage: the Home stays pending until an authoritative page lands.
 */
type SessionListQueryRenderMembership = Readonly<{
    addresses: readonly SessionAddress[];
    retained: boolean;
}>;

/** The state layer plus what the index layer needs to place each Home's rows. */
type SessionListQueryHomeStatesLayer = SessionListQueryHomeStatesState & Readonly<{
    homes: readonly NormalizedQueryHome[];
    statusByServerId: Readonly<Record<string, SessionListQueryHomeStatus>>;
    renderMembershipByServerId: Readonly<Record<string, SessionListQueryRenderMembership | null>>;
    hasReadySource: boolean;
    hasPendingSource: boolean;
    hasContinuation: boolean;
}>;

const retainedAddressesByMembership = new WeakMap<SessionListQueryMembership, readonly SessionAddress[]>();

function readRetainedAddresses(membership: SessionListQueryMembership): readonly SessionAddress[] {
    const cached = retainedAddressesByMembership.get(membership);
    if (cached) return cached;
    const addresses = membership.sessionIds.map((sessionId) => ({ serverId: membership.serverId, sessionId }));
    retainedAddressesByMembership.set(membership, addresses);
    return addresses;
}

/**
 * The query corpora's lifecycle: controllers, per-Home state, coverage, paging and refresh. It reads
 * no remote rows, machines or list settings. Content-only changes retain the membership projection,
 * so membership consumers are not re-rendered.
 */
export function useSessionListQueryHomeStates(input: SessionListQueryInput): SessionListQueryHomeStatesState {
    const layer = useSessionListQueryHomeStatesLayer(input);
    const { supportByServerId, statesByServerId, membershipByServerId, coverageComplete, loadNext, refresh, retry } = layer;
    return React.useMemo(() => ({ supportByServerId, statesByServerId, membershipByServerId, coverageComplete, loadNext, refresh, retry }), [
        coverageComplete,
        loadNext,
        membershipByServerId,
        refresh,
        retry,
        statesByServerId,
        supportByServerId,
    ]);
}

type ControllerUpdateInput = Parameters<SessionListQueryHomeController['update']>[0];
type ParkedSessionListQueryController = Readonly<{
    controller: SessionListQueryHomeController;
    serverId: string;
    accountId: string;
    bindingRevision: number;
}>;

/**
 * Settled corpora left by a closed surface or storage-view switch, by Home, Account, query and read mode (P03 ORCH ruling 2026-12-01: a
 * second open reads nothing unless something changed). A parked controller is covered, as when its Home is deselected:
 * no request, subscription or timer stays active. A reopening surface adopts it, and the controller's own cover check
 * decides at the next update; an unchanged corpus revision publishes it without a read, and any Account wake or list
 * read epoch since then reads again. A credential change on its Home disposes it (one subscription while any is parked;
 * a surface's own scope binding ends with the surface, so it cannot carry this); a newer park of the same key replaces it.
 */
const parkedSessionListQueryControllers = new Map<string, ParkedSessionListQueryController>();
let unsubscribeParkedCredentials: (() => void) | null = null;

function watchParkedSessionListQueryCredentials(): void {
    if (unsubscribeParkedCredentials) return;
    unsubscribeParkedCredentials = subscribeHomeCredentialChange((event) => {
        for (const [key, parked] of [...parkedSessionListQueryControllers]) {
            if (areServerProfileIdentifiersEquivalent(parked.serverId, event.serverId)) releaseParkedSessionListQueryController(key)?.controller.dispose();
        }
    });
}

function sessionListQueryParkingKey(accountId: string, home: NormalizedQueryHome): string | null {
    return home.selectSession ? null : JSON.stringify([home.serverId, accountId, home.queryKey, home.readMode ?? null, home.hydration ?? null]);
}

function releaseParkedSessionListQueryController(key: string, expected?: SessionListQueryHomeController): ParkedSessionListQueryController | null {
    const parked = parkedSessionListQueryControllers.get(key);
    if (!parked || (expected && parked.controller !== expected)) return null;
    parkedSessionListQueryControllers.delete(key);
    if (parkedSessionListQueryControllers.size === 0) {
        unsubscribeParkedCredentials?.();
        unsubscribeParkedCredentials = null;
    }
    return parked;
}

function useSessionListQueryHomeStatesLayer(input: SessionListQueryInput): SessionListQueryHomeStatesLayer {
    const { homes, unmountedStates } = React.useMemo(() => normalizeHomes(input.homes), [input.homes]);
    const readableHomes = React.useMemo(() => homes.filter((home) => !home.deferRead), [homes]);
    const homeServerIds = React.useMemo(() => homes.map((home) => home.serverId), [homes]);
    useSessionListAgentTargetDemand(homeServerIds, input.enabled && input.agentTargetDemand === true);
    const queriesByServerId = React.useMemo(() => new Map(homes.map(home => [home.serverId, home.query])), [homes]);
    const supportByServerId = useSessionListQueryHomeSupportByServerId(homeServerIds, input.enabled, queriesByServerId);
    // Discovery can refuse before an Account binding can create a page controller.
    const discoveryRefusals = React.useMemo(() => new Map(homes.flatMap(home => {
        const support = supportByServerId[home.serverId];
        return typeof support === 'string'
            ? [[home.serverId, projectSessionListQueryDiscoveryRefusal(home.queryKey, support)] as const]
            : [];
    })), [homes, supportByServerId]);
    const followingHomeServerIds = React.useMemo(
        () => homes.filter((home) => home.query.scope === 'following').map((home) => home.serverId),
        [homes],
    );
    const followingSupportByServerId = useSessionListFeatureHomeSupportByServerId(
        'sessions.following',
        followingHomeServerIds,
        input.enabled && followingHomeServerIds.length > 0,
    );
    const ordinaryMembershipByServerId = useOrdinarySessionListMembershipByServerId();
    const ordinaryObservationsByServerId = useSessionListHomeObservations();
    const queryMembershipByKey = useSessionListQueryMembershipByKey();
    const machineStatusesByServerId = useMachineListStatusByServerId();
    const appliedSocketOnline = useAppliedSessionListQuerySocketOnline();
    const accountScopesByServerId = useServerCredentialAccountScopes(homeServerIds);
    // Homes whose corpus an incumbent runtime already owns — Sync for the applied Home, the concurrent cache for every other managed Home. Their
    // bootstrap/reconnect replace, append continuation and cursors are the only
    // ones for `/v2/sessions` on that Home, so the filter reads that frontier here
    // instead of mounting a controller that would paginate and replace the same
    // membership — two owners that could orphan each other's pages.
    const managedOrdinaryHomeKey = homes
        .filter((home) => (
            !home.selectSession && !home.hydration && home.ordinaryAdapter?.membership === 'ordinary'
            && supportByServerId[home.serverId] === false
            && resolveOrdinarySessionListHomeOwner(home.serverId) !== null
        ))
        .map((home) => home.serverId)
        .join('\u0000');
    const managedOrdinaryHomes = React.useMemo(
        () => new Set(managedOrdinaryHomeKey ? managedOrdinaryHomeKey.split('\u0000') : []),
        [managedOrdinaryHomeKey],
    );
    const [controllersRef] = React.useState(() => ({ current: new Map<string, SessionListQueryHomeController>() }));
    const [controllerAccountScopesRef] = React.useState(() => ({ current: new Map<string, ServerCredentialAccountScopeBinding>() }));
    const [controllerRetirementsRef] = React.useState(() => ({ current: new Map<string, Readonly<{ dispose(): void }>>() }));
    const [controllerInputsRef] = React.useState(() => ({ current: new Map<string, Readonly<{ home: NormalizedQueryHome; input: ControllerUpdateInput }>>() }));
    // A hidden surface parks its controllers but still renders: it keeps reading what each had settled.
    const [parkedStatesRef] = React.useState(() => ({ current: new Map<string, Readonly<{ binding: ServerCredentialAccountScopeBinding; state: SessionListQueryHomeState }>>() }));
    const [controllerRevision, forceRender] = React.useReducer((value) => value + 1, 0);
    const detachController = React.useCallback((serverId: string): void => {
        controllerRetirementsRef.current.get(serverId)?.dispose();
        controllerRetirementsRef.current.delete(serverId);
        controllerAccountScopesRef.current.delete(serverId);
        controllerInputsRef.current.delete(serverId);
        controllersRef.current.delete(serverId);
    }, []);
    const disposeController = React.useCallback((
        serverId: string,
        expected?: SessionListQueryHomeController,
    ): boolean => {
        const controller = controllersRef.current.get(serverId);
        if (!controller || (expected && controller !== expected)) return false;
        detachController(serverId);
        controller.dispose();
        return true;
    }, [detachController]);
    const parkOrDisposeController = React.useCallback((serverId: string, controller: SessionListQueryHomeController): void => {
        const last = controllerInputsRef.current.get(serverId);
        const binding = controllerAccountScopesRef.current.get(serverId);
        const parkingKey = last && binding ? sessionListQueryParkingKey(binding.accountId, last.home) : null;
        const snapshot = controller.getSnapshot();
        if (!parkingKey || !last || !binding?.isCurrent() || last.input.selected !== true || last.input.online !== true
            || snapshot.phase !== 'ready' || snapshot.appliedQueryKey !== last.home.queryKey) {
            disposeController(serverId, controller);
            return;
        }
        detachController(serverId);
        parkedStatesRef.current.set(serverId, { binding, state: snapshot });
        void controller.update({ ...last.input, selected: false });
        releaseParkedSessionListQueryController(parkingKey)?.controller.dispose();
        parkedSessionListQueryControllers.set(parkingKey, {
            controller, serverId, accountId: binding.accountId, bindingRevision: binding.revision,
        });
        watchParkedSessionListQueryCredentials();
    }, [detachController, disposeController]);

    React.useLayoutEffect(() => {
        // Controllers, their cursors, and their in-flight requests belong to the
        // committed mounted selection and exact credential/Account lifetime.
        // Never reconcile this map during render:
        // React may abandon a concurrent render after it has observed different
        // Homes, and that render must not dispose the still-committed controllers.
        const selectedServerIds = new Set(homes.flatMap((home) => {
            if (managedOrdinaryHomes.has(home.serverId)) return [];
            const binding = accountScopesByServerId.get(home.serverId);
            return binding?.isCurrent() === true ? [home.serverId] : [];
        }));
        let membershipChanged = false;
        for (const [serverId, controller] of [...controllersRef.current]) {
            const binding = accountScopesByServerId.get(serverId);
            if (
                selectedServerIds.has(serverId)
                && binding
                && controllerAccountScopesRef.current.get(serverId) === binding
            ) continue;
            membershipChanged = disposeController(serverId, controller) || membershipChanged;
        }
        const selectedControllers: SessionListQueryHomeController[] = [];
        for (const home of homes) {
            if (managedOrdinaryHomes.has(home.serverId)) continue;
            const binding = accountScopesByServerId.get(home.serverId);
            if (!binding?.isCurrent()) continue;
            let controller = controllersRef.current.get(home.serverId);
            const previousHome = controllerInputsRef.current.get(home.serverId)?.home;
            if (controller && previousHome && previousHome.query.storage !== home.query.storage) {
                // Active and Archived are different views of the same selected Home.
                // Keep the settled view while the new storage view owns the active controller.
                parkOrDisposeController(home.serverId, controller);
                controller = undefined;
            }
            if (!controller) {
                const accountId = binding.accountId;
                const parkingKey = sessionListQueryParkingKey(accountId, home);
                const parked = parkingKey ? releaseParkedSessionListQueryController(parkingKey) : null;
                if (parked && (parked.accountId !== accountId || parked.bindingRevision !== binding.revision)) parked.controller.dispose();
                controller = parked && parked.accountId === accountId && parked.bindingRevision === binding.revision
                    ? parked.controller
                    : createSessionListQueryHomeController({
                    serverId: home.serverId,
                    fetchPage: (page) => fetchSessionListQueryPageForHome(home.serverId, page),
                    openCompleteQueryCoverage: (coverage) => openCompleteSessionListQueryCoverage(home.serverId, accountId, coverage),
                    readCorpusRevision: () => readSessionListQueryCorpusRevision(home.serverId),
                    // The store owns what the list shows; the controller commits each
                    // applied page under the exact Account it was read for.
                    commitMembership: (queryKey, sessionIds, coverage) => storage.getState().commitSessionListQueryMembership(
                        queryKey,
                        sessionIds ? { serverId: home.serverId, accountId, sessionIds, coverage } : null,
                    ),
                });
                controllersRef.current.set(home.serverId, controller);
                parkedStatesRef.current.delete(home.serverId);
                controllerAccountScopesRef.current.set(home.serverId, binding);
                const retirement = binding.onRetire(() => {
                    if (disposeController(home.serverId, controller)) forceRender();
                });
                if (!binding.isCurrent() || controllersRef.current.get(home.serverId) !== controller) {
                    retirement.dispose();
                    disposeController(home.serverId, controller);
                    continue;
                }
                controllerRetirementsRef.current.set(home.serverId, retirement);
                membershipChanged = true;
            }
            selectedControllers.push(controller);
        }
        const unsubscribes = selectedControllers.map((controller) => controller.subscribe(forceRender));
        if (membershipChanged) forceRender();
        return () => {
            for (const unsubscribe of unsubscribes) unsubscribe();
        };
    }, [accountScopesByServerId, disposeController, homes, managedOrdinaryHomes, parkOrDisposeController]);

    // A readable filtered corpus can outlive that Home's focused connection and ordinary list selection.
    const liveQueryHomeIds = React.useMemo(
        () => readableHomes.filter(home => !managedOrdinaryHomes.has(home.serverId)
            && accountScopesByServerId.has(home.serverId)).map(home => home.serverId),
        [accountScopesByServerId, managedOrdinaryHomes, readableHomes],
    );
    React.useEffect(() => (
        subscribeSessionListQueryHomeInvalidation(() => controllersRef.current, input.enabled ? liveQueryHomeIds : undefined)
    ), [input.enabled, liveQueryHomeIds]);

    const subscribeQueryAvailability = React.useCallback((listener: () => void) => {
        if (!input.enabled || liveQueryHomeIds.length === 0) return () => {};
        return subscribeConcurrentSessionListQueryAvailability(serverId => {
            if (liveQueryHomeIds.some(id => areServerProfileIdentifiersEquivalent(id, serverId))) listener();
        });
    }, [input.enabled, liveQueryHomeIds]);
    // Query-only Homes have no ordinary Machine or Session snapshot status to drive this effect.
    const readQueryAvailability = React.useCallback(() => input.enabled
        ? liveQueryHomeIds.map(getSessionListQueryHomeAvailability).join(',')
        : '', [input.enabled, liveQueryHomeIds]);
    const queryAvailability = React.useSyncExternalStore(subscribeQueryAvailability, readQueryAvailability, readQueryAvailability);

    React.useEffect(() => {
        for (const home of homes) {
            controllersRef.current.get(home.serverId)?.observeOrdinaryLastSuccessAt(
                ordinaryObservationsByServerId[home.serverId]?.lastSuccessAt ?? null,
            );
        }
    }, [accountScopesByServerId, homes, ordinaryObservationsByServerId]);

    // A frozen tab reconnects layout effects without rerunning unchanged passive effects.
    // Reapply selection when the controller is reattached so a covered Home can become ready again.
    React.useLayoutEffect(() => {
        for (const home of homes) {
            const controller = controllersRef.current.get(home.serverId);
            if (!controller) continue;
            const availability = getSessionListQueryHomeAvailability(home.serverId);
            const support = supportByServerId[home.serverId];
            const update: ControllerUpdateInput = {
                query: home.query,
                readMode: home.readMode,
                selectSession: home.selectSession,
                hydration: home.hydration,
                selected: input.enabled,
                deferRead: home.deferRead,
                online: availability === 'pending' ? null : availability === 'online',
                supported: resolveSessionListQueryHomeAdmissionSupport(
                    support,
                    home.query.scope === 'following'
                        ? (followingSupportByServerId[home.serverId] ?? null)
                        : undefined,
                ),
                queryMembership: home.queryMembership,
                ordinaryAdapter: home.ordinaryAdapter ?? null,
            };
            controllerInputsRef.current.set(home.serverId, { home, input: update });
            void controller.update(update);
        }
    }, [accountScopesByServerId, followingSupportByServerId, homes, input.enabled, machineStatusesByServerId, appliedSocketOnline, queryAvailability, supportByServerId]);

    React.useLayoutEffect(() => () => {
        for (const [serverId, controller] of [...controllersRef.current]) {
            parkOrDisposeController(serverId, controller);
        }
    }, [parkOrDisposeController]);

    const readHomeState = React.useCallback((home: NormalizedQueryHome): SessionListQueryHomeState | undefined => {
        const discoveryRefusal = discoveryRefusals.get(home.serverId);
        if (discoveryRefusal) return discoveryRefusal;
        if (!managedOrdinaryHomes.has(home.serverId)) {
            const controller = controllersRef.current.get(home.serverId);
            if (controller) return controller.getSnapshot();
            const parked = parkedStatesRef.current.get(home.serverId);
            return parked?.binding.isCurrent() && accountScopesByServerId.get(home.serverId) === parked.binding ? parked.state : undefined;
        }
        const availability = getSessionListQueryHomeAvailability(home.serverId);
        return readOrdinarySessionListHomeState({
            serverId: home.serverId,
            requestedQueryKey: home.queryKey,
            online: availability === 'pending' ? null : availability === 'online',
        });
    }, [accountScopesByServerId, discoveryRefusals, managedOrdinaryHomes]);
    const canContinueHome = React.useCallback((home: NormalizedQueryHome, state: SessionListQueryHomeState | undefined) => (
        input.enabled && !home.deferRead
        && state?.phase === 'ready'
        && state.appliedQueryKey === home.queryKey
        && resolveOrdinarySessionListContinuation(state) !== null
    ), [input.enabled]);
    const readFailure = React.useCallback((read: readonly NormalizedQueryHome[]): SessionListFailure | undefined => {
        for (const home of read) {
            const state = readHomeState(home);
            if (state?.phase === 'error' || state?.phase === 'offline') {
                return { reason: state.failureReason ?? 'network', code: state.failureCode };
            }
        }
        return undefined;
    }, [readHomeState]);
    const loadNext = React.useCallback(async () => {
        const continued = readableHomes.filter(home => canContinueHome(home, readHomeState(home)));
        await Promise.all(continued.map(home => managedOrdinaryHomes.has(home.serverId)
            ? loadNextOrdinarySessionListPage(home.serverId)
            : controllersRef.current.get(home.serverId)?.loadNext()));
        return readFailure(continued);
    }, [canContinueHome, managedOrdinaryHomes, readableHomes, readFailure, readHomeState]);
    const recover = React.useCallback(async (retryFailedOperation: boolean) => {
        const attempts = readableHomes.flatMap(home => {
            const state = readHomeState(home);
            const failed = state?.phase === 'error' || state?.phase === 'offline';
            return retryFailedOperation && !failed ? [] : [{ home, state }];
        });
        // Replacement recovery re-arms unavailable Homes through their transport owner.
        // An admitted continuation failure keeps its cursor and retries directly; reconnecting
        // a still-online Home could replace that request with a first-page read.
        await Promise.all(attempts.map(async ({ home, state }) => {
            if (discoveryRefusals.has(home.serverId)) {
                await retryServerFeaturesSnapshot({ serverId: home.serverId });
                return;
            }
            const reconnect = state?.phase === 'offline'
                || (state?.phase === 'error' && state.failureReason === 'network'
                    && (!retryFailedOperation || state.failedOperation === undefined || state.failedOperation === 'replace'));
            if (reconnect) await retrySessionListQueryHome(home.serverId).catch(() => undefined);
            return managedOrdinaryHomes.has(home.serverId)
                ? refreshOrdinarySessionList(home.serverId)
                : retryFailedOperation
                    ? controllersRef.current.get(home.serverId)?.retry()
                    : controllersRef.current.get(home.serverId)?.refresh();
        }));
        return readFailure(attempts.map(({ home }) => home));
    }, [discoveryRefusals, readableHomes, readFailure, readHomeState, managedOrdinaryHomes]);
    const refresh = React.useCallback(() => recover(false), [recover]);
    const retry = React.useCallback(() => recover(true), [recover]);

    const readRetainedRenderMembership = React.useCallback((
        home: NormalizedQueryHome,
        state: SessionListQueryHomeState | undefined,
    ): SessionListQueryRenderMembership | null => {
        // The incumbent ordinary corpus is already store-owned (warm cache, then Sync or
        // the concurrent cache); only its first snapshot is outstanding.
        if (managedOrdinaryHomes.has(home.serverId)) {
            return state && state.addresses.length > 0 ? { addresses: state.addresses, retained: true } : null;
        }
        const membership = queryMembershipByKey[home.queryKey];
        if (!membership || membership.accountId !== readServerCredentialPresentationAccountId(
            home.serverId, accountScopesByServerId.get(home.serverId),
        )) return null;
        return { addresses: readRetainedAddresses(membership), retained: true };
    }, [accountScopesByServerId, managedOrdinaryHomes, queryMembershipByKey]);

    const previousStatesRef = React.useRef<Readonly<Record<string, SessionListQueryHomeState | undefined>> | null>(null);
    const previousMembershipRef = React.useRef<Readonly<Record<string, readonly SessionAddress[] | null>> | null>(null);
    const layer = React.useMemo(() => {
        const nextStates: Record<string, SessionListQueryHomeState | undefined> = { ...unmountedStates };
        const statusByServerId: Record<string, SessionListQueryHomeStatus> = {};
        const renderMembershipByServerId: Record<string, SessionListQueryRenderMembership | null> = {};
        let hasReadySource = false;
        let hasPendingSource = false;
        let coverageComplete = Object.keys(unmountedStates).length === 0;
        let hasContinuation = false;
        for (const home of homes) {
            const state = readHomeState(home);
            nextStates[home.serverId] = state;
            if (discoveryRefusals.has(home.serverId)) {
                statusByServerId[home.serverId] = 'error';
                renderMembershipByServerId[home.serverId] = readRetainedRenderMembership(home, state);
                coverageComplete = false;
                continue;
            }
            if (!state || state.appliedQueryKey !== home.queryKey) {
                if (state?.phase === 'error' && state.failureReason === 'unsupported') {
                    statusByServerId[home.serverId] = 'unsupported';
                    hasReadySource = true;
                    coverageComplete = false;
                    continue;
                }
                statusByServerId[home.serverId] = 'pending';
                hasPendingSource = true;
                coverageComplete = false;
                renderMembershipByServerId[home.serverId] = readRetainedRenderMembership(home, state);
                continue;
            }
            hasContinuation ||= canContinueHome(home, state);
            statusByServerId[home.serverId] = 'ready';
            renderMembershipByServerId[home.serverId] = { addresses: state.addresses, retained: false };
            hasReadySource = true;
            if (!isSessionListQueryHomeCoverageComplete({
                state,
                requestedQueryKey: home.queryKey,
                query: home.query,
            })) {
                coverageComplete = false;
            }
        }
        // Keep the record when every Home's state object is the one already published.
        const previousStates = previousStatesRef.current;
        const stateServerIds = Object.keys(nextStates);
        const statesByServerId = previousStates
            && Object.keys(previousStates).length === stateServerIds.length
            && stateServerIds.every(serverId => serverId in previousStates && previousStates[serverId] === nextStates[serverId])
            ? previousStates
            : nextStates;
        const nextMembership: Record<string, readonly SessionAddress[] | null> = {};
        for (const home of homes) nextMembership[home.serverId] = renderMembershipByServerId[home.serverId]?.addresses ?? null;
        const previousMembership = previousMembershipRef.current;
        const membershipByServerId = previousMembership
            && Object.keys(previousMembership).length === homes.length
            && homes.every((home) => home.serverId in previousMembership && previousMembership[home.serverId] === nextMembership[home.serverId])
            ? previousMembership
            : nextMembership;
        return {
            homes,
            supportByServerId,
            statesByServerId,
            membershipByServerId,
            statusByServerId,
            renderMembershipByServerId,
            hasReadySource,
            hasPendingSource,
            coverageComplete: stateServerIds.length === 0
                ? resolveEmptySessionListQueryCoverage({
                    enabled: input.enabled,
                    homeCount: homes.length,
                    emptySelectionComplete: input.emptySelectionComplete === true,
                })
                : input.enabled && coverageComplete && !hasPendingSource,
            hasContinuation,
            loadNext,
            refresh,
            retry,
        };
    }, [
        canContinueHome,
        controllerRevision,
        discoveryRefusals,
        homes,
        input.enabled,
        input.emptySelectionComplete,
        loadNext,
        machineStatusesByServerId,
        ordinaryMembershipByServerId,
        ordinaryObservationsByServerId,
        queryMembershipByKey,
        readHomeState,
        readRetainedRenderMembership,
        refresh,
        retry,
        supportByServerId,
        appliedSocketOnline,
        unmountedStates,
    ]);
    // Remember only what was committed; an abandoned render must not become the reference point.
    React.useLayoutEffect(() => {
        previousStatesRef.current = layer.statesByServerId;
        previousMembershipRef.current = layer.membershipByServerId;
    }, [layer.membershipByServerId, layer.statesByServerId]);
    return layer;
}

const NO_SERVER_IDS: readonly string[] = Object.freeze([]);

/**
 * The query corpora as list indexes: the state layer plus each ready Home's rows placed into the
 * session list index. It follows only the enabled Homes' rows, and a row change that leaves every
 * Home's index structurally equal (a metadata write) publishes the previous indexes and record, so the
 * list and every summary computed from it keep their identity. Row content is rendered by each row
 * from its own subscription, not from this index.
 */
export function useSessionListQuerySourceState(input: SessionListQueryInput & Readonly<{
    /** Narrow a secondary surface's row demand without changing its admitted corpus or coverage. */
    rowPredicate?: SessionListRowPredicate;
}>): SessionListQuerySourceState {
    const layer = useSessionListQueryHomeStatesLayer(input);
    const homeServerIds = React.useMemo(
        () => (input.enabled ? layer.homes.map((home) => home.serverId) : NO_SERVER_IDS),
        [input.enabled, layer.homes],
    );
    const selectRows = React.useMemo(() => createSessionListRowSelection(input.rowPredicate), [input.rowPredicate]);
    const selectCoverage = React.useCallback((rows: SessionListRowStateByServerId) => input.rowPredicate !== undefined
        && layer.coverageComplete && layer.homes.every(home => isSessionListQueryHomeCoverageComplete({
            state: layer.statesByServerId[home.serverId], requestedQueryKey: home.queryKey, query: home.query,
            bot: home.query.bot, rowsBySessionId: rows[home.serverId],
        })), [input.rowPredicate, layer.coverageComplete, layer.homes, layer.statesByServerId]);
    // Project filtering cannot certify unknown Bot metadata in a different Project as complete.
    const selectedCoverageComplete = useSessionListRowsByServerId(input.rowPredicate ? homeServerIds : NO_SERVER_IDS, selectCoverage);
    // Names only (machine displays): resource publications keep the list rows.
    const machineDisplaysByServerId = useMachineDisplaysByServerId(homeServerIds);
    const layoutV1 = useSetting('sessionListLayoutV1');
    const previousRef = React.useRef<SessionListQuerySourceState | null>(null);

    const selectResult = React.useMemo(() => {
        let previousSelection: SessionListQuerySourceState | null = null;
        return (selectedRows: SessionListRowStateByServerId, changes: SessionListRowChanges | null): SessionListQuerySourceState => {
            // The store's delta is relative to the preceding selector call, even when
            // multiple writes land before React commits. Only that projection can reuse it.
            const previous = previousSelection ?? previousRef.current;
            const previousByServerId = previous?.byServerId ?? {};
            const rowsByServerId = selectRows(selectedRows);
            const coverageComplete = input.rowPredicate ? selectedCoverageComplete : layer.coverageComplete && layer.homes.every((home) => (
                isSessionListQueryHomeCoverageComplete({
                    state: layer.statesByServerId[home.serverId],
                    requestedQueryKey: home.queryKey,
                    query: home.query,
                    bot: home.query.bot,
                    rowsBySessionId: rowsByServerId[home.serverId] ?? undefined,
                })
            ));
            const nextByServerId: Record<string, ReadonlyArray<SessionListIndexItem> | null | undefined> = {};
            for (const home of layer.homes) {
                const status = layer.statusByServerId[home.serverId];
                if (status === 'unsupported') {
                    const previousIndex = previousByServerId[home.serverId];
                    nextByServerId[home.serverId] = Array.isArray(previousIndex) && previousIndex.length === 0 ? previousIndex : [];
                    continue;
                }
                const homeRows = rowsByServerId[home.serverId];
                if (previousSelection && changes && !input.rowPredicate
                    && !shouldRebuildSessionListIndexForRowStateChange(
                        changes.previousRows[home.serverId], homeRows, { layoutV1 }, changes.sessionIds,
                    )) {
                    nextByServerId[home.serverId] = previousSelection.byServerId[home.serverId];
                    continue;
                }
                let membership = layer.renderMembershipByServerId[home.serverId];
                const state = layer.statesByServerId[home.serverId];
                const previousIndexKey = resolveSessionListHomeKey(previousByServerId, home.serverId);
                const previousIndex = previousIndexKey ? previousByServerId[previousIndexKey] : undefined;
                const previousStateKey = resolveSessionListHomeKey(previous?.statesByServerId, home.serverId);
                const previousState = previousStateKey ? previous?.statesByServerId[previousStateKey] : undefined;
                // A committed archive can remove membership before its caller settles.
                // Retain only candidates already admitted by this identical query; a
                // new scope/tag/audience selection never inherits another corpus's rows.
                if (home.query.storage === 'active' && previousStateKey
                    && (previousState?.appliedQueryKey ?? previousState?.requestedQueryKey) === buildSessionListQueryKey(previousStateKey, home.query)) {
                    const knownIds = new Set(membership?.addresses.map(address => address.sessionId));
                    const pendingAddresses = (previousIndex ?? []).flatMap(item => item.type === 'session'
                        && !knownIds.has(item.sessionId) && homeRows?.[item.sessionId]?.archiving === true
                        ? [{ serverId: home.serverId, sessionId: item.sessionId }] : []);
                    if (pendingAddresses.length > 0) membership = {
                        addresses: [...(membership?.addresses ?? []), ...pendingAddresses],
                        retained: membership?.retained ?? true,
                    };
                }
                // A secondary Bot roster never publishes membership. Until its candidates finish
                // paging, render this Home's held rows through the same Bot selector downstream.
                // This display-only retention neither advances cursors nor certifies coverage.
                if (home.queryMembership === 'rowOnly' && home.query.bot === 'bot'
                    && (!state || state.appliedQueryKey !== home.queryKey
                        || state.phase === 'loading' || state.phase === 'refreshing'
                        || state.phase === 'offline' || state.phase === 'error'
                        || state.hasNext || state.attentionHasNext)) {
                    const knownIds = new Set(membership?.addresses.map(address => address.sessionId));
                    const heldAddresses = Object.keys(homeRows ?? {}).filter(sessionId => !knownIds.has(sessionId)
                        && (home.query.storage === 'archived' ? homeRows?.[sessionId]?.archivedAt != null : homeRows?.[sessionId]?.archivedAt == null))
                        .map(sessionId => ({ serverId: home.serverId, sessionId }));
                    if (heldAddresses.length > 0) {
                        membership = { addresses: [...(membership?.addresses ?? []), ...heldAddresses], retained: true };
                    }
                }
                if (!membership) {
                    nextByServerId[home.serverId] = status === 'error' ? [] : null;
                    continue;
                }
                // Retained rows show only what this device still holds; a retained id with
                // no row (retired meanwhile) is not a loading placeholder.
                const addresses = membership.retained || input.rowPredicate
                    ? membership.addresses.filter((address) => Boolean(homeRows?.[address.sessionId]))
                    : membership.addresses;
                if (membership.retained && addresses.length === 0 && membership.addresses.length > 0) {
                    // Last-known ids alone are not an answer: with none of their rows held, this
                    // Home is still loading rather than an empty result.
                    nextByServerId[home.serverId] = null;
                    continue;
                }
                nextByServerId[home.serverId] = buildSessionListQueryHomeIndex({
                    addresses,
                    rowsBySessionId: rowsByServerId[home.serverId],
                    machines: machineDisplaysByServerId[home.serverId] ?? {},
                    layoutV1,
                    serverId: home.serverId,
                    serverName: resolveHomeListDisplayLabel(getServerProfileById(home.serverId), home.serverId),
                    previousIndex: Array.isArray(previousIndex) ? previousIndex : null,
                });
            }
            const byServerIdUnchanged = Object.keys(previousByServerId).length === layer.homes.length
                && layer.homes.every((home) => (
                    home.serverId in previousByServerId && previousByServerId[home.serverId] === nextByServerId[home.serverId]
                ));
            const byServerId = byServerIdUnchanged ? previousByServerId : nextByServerId;
            const hasRenderableSource = layer.hasReadySource
                || layer.homes.some((home) => nextByServerId[home.serverId] != null);
            const previousSource = previous?.source ?? null;
            const source = !input.enabled
                ? null
                : hasRenderableSource
                    ? (byServerIdUnchanged && previousSource !== null
                        ? previousSource
                        : layer.homes.flatMap((home) => nextByServerId[home.serverId] ?? []))
                    : layer.hasPendingSource ? null : [];
            if (
                previous
                && previous.byServerId === byServerId
                && previous.source === source
                && previous.statesByServerId === layer.statesByServerId
                && previous.coverageComplete === coverageComplete
                && previous.hasContinuation === layer.hasContinuation
                && previous.loadNext === layer.loadNext
                && previous.refresh === layer.refresh
                && previous.retry === layer.retry
            ) {
                previousSelection = previous;
                return previous;
            }
            previousSelection = {
                statesByServerId: layer.statesByServerId,
                byServerId,
                source,
                coverageComplete,
                hasContinuation: layer.hasContinuation,
                loadNext: layer.loadNext,
                refresh: layer.refresh,
                retry: layer.retry,
            };
            return previousSelection;
        };
    }, [layoutV1, input.enabled, input.rowPredicate, layer, machineDisplaysByServerId, selectRows, selectedCoverageComplete]);
    const result = useSessionListRowsByServerId(homeServerIds, selectResult);
    React.useLayoutEffect(() => {
        previousRef.current = result;
    }, [result]);
    return result;
}
