import { getVitestNodeBuiltin } from '@/dev/vitestNodeBuiltins';
import {
    settingsParse,
    type Settings,
    type WritableSettingsKey,
} from '@/sync/domains/settings/settings';
import { localSettingsDefaults, type LocalSettings } from '@/sync/domains/settings/localSettings';
import { buildSessionListServerScopedRowKey } from '@/sync/domains/session/listing/sessionListKeyNormalization';
import { createReducer } from "@happier-dev/session-core/reducer";
import type { StorageState } from '@/sync/store/types';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { publishSessionListBotSelection } from '@/sync/store/domains/sessionListBotSelection';
import { readCurrentProjectAccountRows, readProjectWorkspaceRefs, EMPTY_PROJECT_ORGANIZATIONS, EMPTY_WORKSPACE_RELATIONSHIPS, EMPTY_PINNED_WORKSPACE_REF_IDS } from '@/sync/store/domains/projectAccountRows';
import { authoringMemoryDefaults } from '@/sync/store/domains/authoringMemory';
import { readSessionMessagesSnapshot } from '@/sync/store/sessionMessagesSnapshot';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import type { StoreApi, UseBoundStore } from 'zustand';
import type { CurrentSecretBindingsByProfileId } from '@/sync/domains/settings/secretBindings';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const { isDeepStrictEqual } = getVitestNodeBuiltin<{
    isDeepStrictEqual: (left: unknown, right: unknown) => boolean;
}>('node:util');

type StorageModule = typeof import('@/sync/domains/state/storage');
type Profile = ReturnType<StorageModule['useProfile']>;
type StorageStore = StorageModule['storage'];
type StorageStoreLike = Readonly<{
    getState: () => StorageState;
    getInitialState?: () => StorageState;
    setState?: StoreApi<StorageState>['setState'];
    subscribe?: StoreApi<StorageState>['subscribe'];
    destroy?: () => void;
}>;

export type StorageMutableSetterFactory = () => (value: unknown) => void;

export type StorageRuntimeOptions = Readonly<{
    createMutableSetter?: StorageMutableSetterFactory;
    readCurrentSecretBindingsByProfileId?: () => CurrentSecretBindingsByProfileId;
}>;

const createDefaultMutableSetter: StorageMutableSetterFactory = () => () => undefined;
const emptyCurrentSecretBindingsByProfileId: CurrentSecretBindingsByProfileId = {};
const defaultStorageSettings = settingsParse({});
let readFixtureAccountLifetime: (() => ServerAccountScopeLifetime | null) | null = null;

/** Drive the real Account-lifetime owner from the storage/runtime boundary. Use one active fixture per test. */
export async function activateStorageAccountScope(
    scope: ServerAccountScope,
    fixtureStorage?: StorageStore,
): Promise<Readonly<{ dispose(): void }>> {
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const { registerStorageStateReader } = await import('@/sync/domains/state/storageStateReaderBridge');
    const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } =
        await import('@/sync/domains/scope/activeServerAccountScope');
    const runtime = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const canonicalStorage = getStorage();
    const storage = fixtureStorage ?? canonicalStorage;
    const previousScope = storage.getState().profileScope;
    const previousSnapshot = runtime.getAppliedActiveServerSnapshot();
    const previousAvailable = runtime.isAppliedActiveServerRuntimeAvailable();
    runtime.publishAppliedActiveServerRuntimeAvailability(false);
    storage.setState({ profileScope: scope });
    registerStorageStateReader(() => storage.getState());
    runtime.publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://storage-fixture.test',
        generation: previousSnapshot.generation + 1 });
    readFixtureAccountLifetime = captureActiveServerAccountScopeLifetime;
    let disposed = false;
    return {
        dispose() {
            if (disposed) return;
            disposed = true;
            retireActiveServerAccountScopeLifetime();
            runtime.publishAppliedActiveServerRuntimeAvailability(false);
            storage.setState({ profileScope: previousScope });
            registerStorageStateReader(() => canonicalStorage.getState());
            runtime.publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailable);
            readFixtureAccountLifetime = null;
        },
    };
}

const defaultProfile: Profile = Object.freeze({
    id: '',
    timestamp: 0,
    name: null,
    firstName: null,
    lastName: null,
    username: null,
    avatar: null,
    linkedProviders: [],
    connectedServices: [],
    connectedServicesV2: [],
    connectedServiceCredentialRevisionsV1: [],
    connectedAccountsV4: [],
    connectedAccountGroupsV4: [],
});

const buildSessionListReachabilityRenderableKey: StorageModule['buildSessionListReachabilityRenderableKey'] =
    buildSessionListServerScopedRowKey;

// Stable identity so a multi-Home organization consumer does not rebuild its view state on
// every render, matching the real selector's shared empty result.
const emptySessionOrganizationProjectionsByServerId: ReturnType<
    StorageModule['useSessionOrganizationProjections']
> = Object.freeze({});

function resolveMutableSetterFactory(options?: StorageRuntimeOptions): StorageMutableSetterFactory {
    return options?.createMutableSetter ?? createDefaultMutableSetter;
}

export function createUseCurrentSecretBindingsByProfileIdMutableMock(
    _useSetting: StorageModule['useSetting'],
    options?: StorageRuntimeOptions,
): StorageModule['useCurrentSecretBindingsByProfileIdMutable'] {
    const createMutableSetter = resolveMutableSetterFactory(options);
    return () => {
        const value = options?.readCurrentSecretBindingsByProfileId?.() ?? emptyCurrentSecretBindingsByProfileId;
        const setter = createMutableSetter();
        return [
            value && typeof value === 'object' && !Array.isArray(value)
                ? value
                : emptyCurrentSecretBindingsByProfileId,
            async next => { await setter(next); },
        ];
    };
}

/**
 * Reproduces the referential stability the real storage hooks give their readers.
 *
 * `useSetting`, `useProfile` and `useActiveServerAccountScope` all select out of one
 * immutable zustand snapshot through `useShallow`, so an unchanged value is handed back
 * as the SAME object on every render. Consumers depend on that: a value derived from the
 * reader (a `useMemo` parse, an effect dependency) only changes when the setting really
 * changed. A fixture that rebuilds its object literal on every call breaks the contract —
 * every derived identity churns per render, and an effect that publishes into a store the
 * same tree subscribes to then re-renders forever instead of settling.
 *
 * The returned reader memoizes per first argument, which is the hooks' setting key (and
 * `undefined` for the argument-less readers), and hands back the previous value whenever
 * the fixture produced an equal one.
 */
export function createStableStorageReader<TArgs extends readonly unknown[], TValue>(
    read: (...args: TArgs) => TValue,
): (...args: TArgs) => TValue {
    const previousByKey = new Map<unknown, TValue>();
    return (...args: TArgs) => {
        const key = args[0];
        const next = read(...args);
        if (previousByKey.has(key)) {
            const previous = previousByKey.get(key) as TValue;
            if (previous === next || isDeepStrictEqual(previous, next)) return previous;
        }
        previousByKey.set(key, next);
        return next;
    };
}

export function isStorageStoreLike(value: unknown): value is StorageStoreLike {
    return value != null
        && (typeof value === 'object' || typeof value === 'function')
        && typeof (value as { getState?: unknown }).getState === 'function';
}

/**
 * Completes a store-like fixture into the real `storage` export's shape.
 *
 * The production export is a zustand bound store: callable as a selector AND
 * carrying `getState`/`subscribe`/`setState`/`getInitialState`/`destroy`.
 * Readers use both halves — `useSyncExternalStore(storage.subscribe, …)` is a
 * live production pattern — so a fixture that supplies only some of them must
 * be completed here rather than crashing the reader at passive-effect mount.
 * A callable fixture keeps its own selector: some fixtures subscribe from
 * inside it to stay reactive, and replacing it with a snapshot read would
 * silently make those tests static.
 */
export function adaptStorageStoreLike(storeLike: StorageStoreLike): StorageStore {
    // Both callable and hand-rolled store fixtures may return partial snapshots, and readers such
    // as `state.sessions[sessionId]` index into records the real store always
    // exposes. Complete those snapshots at this boundary — the same minimal
    // real shape the canonical store mocks use — and memoize per raw snapshot
    // so unchanged fixtures keep the referential stability readers rely on.
    const rawGetState = storeLike.getState;
    const isCallableFixture = typeof storeLike === 'function';
    const completedByRawSnapshot = new WeakMap<StorageState, StorageState>();
    const completeSnapshot = (raw: StorageState): StorageState => {
        const cached = completedByRawSnapshot.get(raw);
        if (cached) return cached;
        const completed = completePartialStorageState(raw);
        completedByRawSnapshot.set(raw, completed);
        return completed;
    };
    const readCompletedState = () => completeSnapshot(rawGetState());
    const select = isCallableFixture
        ? (selector?: (value: StorageState) => unknown) => (storeLike as unknown as StorageStore)((raw) => {
            const snapshot = completeSnapshot(raw);
            return typeof selector === 'function' ? selector(snapshot) : snapshot;
        })
        : (selector?: (value: StorageState) => unknown) => {
            const snapshot = readCompletedState();
            return typeof selector === 'function' ? selector(snapshot) : snapshot;
        };
    return Object.assign(select as StorageStore, {
        getState: readCompletedState,
        getInitialState: storeLike.getInitialState
            ? () => completeSnapshot(storeLike.getInitialState!())
            : readCompletedState,
        setState: storeLike.setState ?? (() => undefined),
        subscribe: storeLike.subscribe ?? (() => () => undefined),
        destroy: storeLike.destroy ?? (() => undefined),
    });
}

/**
 * The real storage store always exposes these identity/list/organization records, even when
 * empty. A minimal fixture must mirror that boundary so readers can index into
 * them without guarding; fixture values always win over the empty base.
 */
function completePartialStorageState(state: Partial<StorageState>): StorageState {
    return {
        sessions: {},
        machines: {},
        machineListByServerId: {},
        machineListStatusByServerId: {},
        machinePresenceById: {},
        machinePresenceByServerId: {},
        sessionMessages: {},
        sessionLastViewed: {},
        sessionPending: {},
        sessionListRowsByServerId: {},
        sessionListBotRowsByServerId: publishSessionListBotSelection({}, state.sessionListRowsByServerId ?? {}),
        ordinarySessionListMembershipByServerId: {},
        archivedSessionListMembershipByServerId: {},
        sessionTailContiguousBoundary: {},
        sessionTranscriptLoadIssues: {},
        sessionListIndexByServerId: {},
        concurrentSessionListCacheByServerId: {},
        sessionListQueryMembershipByKey: {},
        sessionOrganizationSnapshotVersionByServerId: {},
        sessionOrganizationSchemaVersionByServerId: {},
        sessionOrganizationPinsBySessionKey: {},
        sessionOrganizationAttentionStandingsBySessionKey: {},
        sessionOrganizationFoldersByFolderKey: {},
        sessionOrganizationFolderAssignmentsBySessionKey: {},
        sessionOrganizationTagsByTagKey: {},
        sessionOrganizationTagAssignmentsBySessionKey: {},
        sessionOrganizationOrderEntriesByScopeKey: {},
        sessionOrganizationLabelsByLabelKey: {},
        sessionOrganizationOptimisticRecords: {},
        authoringMemory: authoringMemoryDefaults,
        applyAuthoringMemory: () => undefined,
        resetAuthoringMemory: () => undefined,
        projectAccountRows: null,
        pinnedWorkspaceRefIds: EMPTY_PINNED_WORKSPACE_REF_IDS,
        applyLocalSettings: () => undefined,
        ...state,
        settings: state.settings
            ? Object.keys(defaultStorageSettings).every((key) => Object.prototype.hasOwnProperty.call(state.settings, key))
                ? state.settings
                : { ...defaultStorageSettings, ...state.settings }
            : defaultStorageSettings,
        profile: state.profile ?? defaultProfile,
        localSettings: state.localSettings
            ? Object.keys(localSettingsDefaults).every((key) => Object.prototype.hasOwnProperty.call(state.localSettings, key))
                ? state.localSettings
                : { ...localSettingsDefaults, ...state.localSettings }
            : localSettingsDefaults,
    } as StorageState;
}

export function createStorageMockHook(getStorage: StorageModule['getStorage']): StorageModule['useStorage'] {
    function useStorage(): StorageState;
    function useStorage<T>(
        selector: (state: StorageState) => T,
        scope?: StorageSubscriptionScope,
        equal?: (a: T, b: T) => boolean,
    ): T;
    function useStorage<T>(
        selector?: (state: StorageState) => T,
        scope?: StorageSubscriptionScope,
        equal?: (a: T, b: T) => boolean,
    ): T | StorageState {
        const store = getStorage();
        return selector === undefined ? store() : store(selector, scope, equal);
    }
    return useStorage;
}

export function createStorageModuleStub<TOverrides extends object>(
    overrides: TOverrides,
    options?: StorageRuntimeOptions,
): StorageModule {
    const defaultSettings = settingsParse({});
    const allMachines = [] as ReturnType<StorageModule['useAllMachines']>;
    const machineDisplayById = {} as ReturnType<StorageModule['useMachineDisplayById']>;
    const allSessions = [] as ReturnType<StorageModule['useAllSessions']>;
    const allAttentionSessions = [] as ReturnType<StorageModule['useAllSessionsForAttention']>;
    const allSessionListRenderables = [] as ReturnType<StorageModule['useAllSessionListRenderables']>;
    const allSessionListAttentionRows = [] as ReturnType<StorageModule['useAllSessionListAttentionRows']>;
    const sessionTranscriptIds = [] as string[];
    const sessionMessagesById = {} as ReturnType<StorageModule['useSessionMessagesById']>;
    const messagesByRefs = [] as ReturnType<StorageModule['useMessagesByRefs']>;
    const sessionMessagesReducerState = createReducer();
    const sessionListRenderablesById = {} as ReturnType<StorageModule['useSessionListRenderablesById']>;
    const sessionListRowsByServerId = {} as ReturnType<StorageModule['useSessionListRowsByServerId']>;
    const ordinarySessionListMembershipByServerId = {} as ReturnType<StorageModule['useOrdinarySessionListMembershipByServerId']>;
    const sessionListHomeObservations = {} as ReturnType<StorageModule['useSessionListHomeObservations']>;
    const sessionListQueryMembershipByKey = {} as ReturnType<StorageModule['useSessionListQueryMembershipByKey']>;
    const archivedSessionListMembershipByServerId = {} as ReturnType<StorageModule['useArchivedSessionListMembershipByServerId']>;
    const sessionListIndexByServerId = {} as ReturnType<StorageModule['useSessionListIndexByServerId']>;
    const useSetting = createUseSettingMock();
    const useSettingMutable = createUseSettingMutableMock(useSetting, options);
    const useCurrentSecretBindingsByProfileIdMutable =
        createUseCurrentSecretBindingsByProfileIdMutableMock(useSetting, options);
    const useLocalSetting = createUseLocalSettingMock();
    const useLocalSettingMutable = createUseLocalSettingMutableMock(useLocalSetting, options);
    const updateWorkspaceScmSnapshot = () => undefined;
    const updateWorkspaceScmSnapshotError = () => undefined;
    const updateWorkspaceScmStatus = () => undefined;
    const pruneWorkspaceScmCommitSelectionPaths = () => undefined;
    const pruneWorkspaceScmCommitSelectionPatches = () => undefined;
    // A transcript session reference is present-and-unnamed by default: not deleted, and with no
    // cached metadata, which is what an uncached (for example archived) target looks like.
    const sessionReferenceTarget = {
        deleted: false,
        metadata: null,
    } satisfies ReturnType<StorageModule['useSessionReferenceTarget']>;
    const store = createStorageStoreMock({
        sessions: {},
        machines: {},
        getProjectForSession: () => null,
        updateWorkspaceScmSnapshot,
        updateWorkspaceScmSnapshotError,
        updateWorkspaceScmStatus,
        pruneWorkspaceScmCommitSelectionPaths,
        pruneWorkspaceScmCommitSelectionPatches,
        clearSessionReviewCommentDrafts: () => undefined,
        upsertWorkspaceReviewCommentDraft: () => undefined,
        deleteWorkspaceReviewCommentDraft: () => undefined,
        clearWorkspaceReviewCommentDrafts: () => undefined,
    } satisfies Partial<StorageState>);

    const defaults = {
        storage: store,
        getStorage: () => store,
        useSettings: () => defaultSettings,
        useSettingsVersion: () => store.getState().settingsVersion ?? null,
        useSettingsReady: () => store.getState().settingsVersion != null,
        useAccountSettingsScope: () => store.getState().settingsScope ?? null,
        useSettingsSelector: <T>(selector: (settings: Settings) => T): T => selector(defaultSettings),
        useSetting,
        useSettingMutable,
        useCurrentSecretBindingsByProfileIdMutable,
        useLocalSetting,
        useLocalSettingMutable,
        useActiveServerAccountScope: () => readFixtureAccountLifetime?.()?.scope ?? null,
        useActiveServerAccountScopeLifetime: () => readFixtureAccountLifetime?.() ?? null,
        useSessionLastMobileSurface: () => null,
        useSessionAcceptedWorkspaceRef: () => null,
        usePersistSessionLastMobileSurface: () => () => undefined,
        useSessionCompanionPreferenceSlot: () => ({ storageKey: null, stored: undefined }),
        useMutateSessionCompanionPreference: () => () => false,
        useProjectLastMobileSurface: () => null,
        usePersistProjectLastMobileSurface: () => () => undefined,
        useProfile: ((select?: (profile: Profile) => unknown) => {
            const profile = store.getState().profile ?? defaultProfile;
            return select ? select(profile) : profile;
        }) as StorageModule['useProfile'],
        useIsDataReady: () => true,
        useIsSessionDraftsReady: () => true,
        useAutomations: () => [],
        useWorkflowRunRows: () => [],
        useSessionMessages: () => ({ messages: [], isLoaded: true } as const),
        readSessionMessagesSnapshot,
        useSessionMessagesReducerState: () => sessionMessagesReducerState,
        useSessionMessagesById: () => sessionMessagesById,
        useMessagesByRefs: () => messagesByRefs,
        useSessionMessagesVersion: () => 0,
        useSessionTranscriptIds: () => ({ ids: sessionTranscriptIds, isLoaded: true } as const),
        useSessionVisibleReadSeq: () => 0,
        useSessionReadyActivity: () => ({
            latestReadyEventSeq: null,
            latestReadyEventAt: null,
        }),
        useSessionUsage: () => null,
        useSessionProjectScmSnapshot: () => null,
        useSessionProjectScmSummarySnapshot: () => null,
        useSessionDirectoryKind: () => null,
        useSessionSubagentSourceMessages: () => [],
        useSessionSidechainMessages: () => [],
        useMachineCliDetectionTarget: () => ({ daemonStateVersion: 0, isOnline: false }),
        useMachineCliDetectionTargets: createStableStorageReader((machineIds: readonly string[]) =>
            Object.fromEntries(machineIds.map(machineId => [machineId, { daemonStateVersion: 0, isOnline: false }]))),
        useSessionForkSupportSource: () => null,
        useSessionInteractionSource: () => null,
        useSessionReferenceTarget: () => sessionReferenceTarget,
        useSessionChatFooterState: () => null,
        useSessionCatchingUpNewer: () => false,
        useHasUnreadMessages: () => false,
        useSessionLatestThinkingMessageActivity: <T,>(_sessionId: string, select: (activityAtMs: number | null) => T) => select(null),
        useSessionLatestUserTextMessageId: () => null,
        useIsFollowedByUserTextMessage: () => false,
        readSessionLatestThinkingMessageActivityAtMs: () => null,
        useSessionListMeaningfulActivityAt: () => null,
        useSessionPendingMessages: () => ({ messages: [], discarded: [], isLoaded: true } as const),
        useAllMachines: ((select?: (machines: typeof allMachines) => unknown) => select ? select(allMachines) : allMachines) as StorageModule['useAllMachines'],
        useActiveMachineFacts: () => allMachines,
        useMachineDisplayById: () => machineDisplayById,
        useMachineDisplayNamesById: () => ({}),
        useAllSessions: () => allSessions,
        useFriendRequestCount: () => 0,
        useAllSessionsForAttention: () => allAttentionSessions,
        useAllSessionListRenderables: () => allSessionListRenderables,
        useScopedSessionHandoffRecency: () => ({
            ready: true,
            recentMachineIds: [],
            recentPathsForSelectedMachine: [],
        }),
        useAllSessionListAttentionRows: () => allSessionListAttentionRows,
        useMachine: (machineId: string) => store.getState().machines[machineId] ?? null,
        useSession: () => null,
        useSessionSelector: <T>(id: string, serverId: string | null | undefined, select: (session: ReturnType<StorageModule['useSession']>) => T): T =>
            store((state) => select(selectHomeQualifiedSession(state, id, serverId, state.profileScope?.serverId ?? ''))),
        // No session records in the stub, so every projection sees the absent source.
        useSessionDisplayNameProjections: <T,>(addresses: ReadonlyArray<unknown>, project: (source: null) => T): readonly T[] => addresses.map(() => project(null)),
        useSessionWorkspacePath: () => null,
        useSessionRpcAvailabilityState: () => ({
            sessionExists: false,
            sessionRpcAvailable: false,
        }),
        useProjectForSession: (sessionId: string | null) => {
            if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
                return null;
            }
            return store.getState().getProjectForSession?.(sessionId) ?? null;
        },
        useSessionListRenderable: () => null,
        useSessionListRenderableWithServerScope: () => null,
        useSessionListRowSelector: <T>(_serverId: string | null | undefined, _sessionId: string, select: (row: null) => T): T => select(null),
        buildSessionListReachabilityRenderableKey,
        useSessionListReachabilityRenderablesForItems: () => new Map(),
        useSessionListRowRenderablesForItems: () => new Map(),
        useSessionListRenderablesById: () => sessionListRenderablesById,
        useSessionListRowsByServerId: () => sessionListRowsByServerId,
        useOrdinarySessionListMembershipByServerId: () => ordinarySessionListMembershipByServerId,
        useSessionListHomeObservations: () => sessionListHomeObservations,
        useSessionListQueryMembershipByKey: () => sessionListQueryMembershipByKey,
        useArchivedSessionListMembershipByServerId: () => archivedSessionListMembershipByServerId,
        useSessionListIndexByServerId: () => sessionListIndexByServerId,
        useSessionOrganizationProjection: () => null,
        useSessionOrganizationProjections: () => emptySessionOrganizationProjectionsByServerId,
        useArtifacts: () => [],
        // A stubbed store has no Artifact bodies to demand; the real owner is covered by its own hooks tests.
        useInboxArtifactBodyHydration: () => ({ pending: false, failed: false, retry: () => {} }),
        useArtifact: () => null,
        useOpenApprovalSessionReferences: () => [],
        useOpenApprovalArtifactsForSession: () => [],
        useTranscriptApprovalArtifactsForSession: () => [],
        useEnabledAutomationsCountForSession: () => 0,
        useWorkspaceReviewCommentsDrafts: () => [],
        useMachineListByServerId: () => ({}),
        useMachineListStatusByServerId: () => ({}),
        useMachineListForServer: () => null,
        useMachineListForServerSelection: <T,>(_serverId: string | null, select: (machines: readonly Machine[]) => T): T => select([]),
        useMachineListStatusForServer: () => 'idle' as const,
        useIsMachineListSettled: () => false,
        useIsActiveMachineListSettled: () => true,
        useServerScopedMachine: () => null,
        useWorkspaceScmSnapshot: () => null,
        useWorkspaceScmSummarySnapshot: () => null,
        useWorkspaceScmSnapshotError: () => null,
        useSocketStatus: () => ({
            status: 'connected',
            lastConnectedAt: null,
            lastDisconnectedAt: null,
            lastError: null,
            lastErrorAt: null,
        }),
        useEndpointConnectivity: () => ({
            status: 'online',
            reason: null,
            attempt: 0,
            nextRetryAt: null,
            lastConnectedAt: null,
            lastDisconnectedAt: null,
            lastErrorMessage: null,
        }),
        useEndpointStatus: () => 'online',
        useEndpointOnlineVerdict: () => true,
        useEndpointLastConnectedAt: () => null,
        useSyncError: () => null,
        useAuthoringMemoryField: ((name: keyof typeof authoringMemoryDefaults) =>
            (store.getState().authoringMemory ?? authoringMemoryDefaults)[name]) as StorageModule['useAuthoringMemoryField'],
    } satisfies Partial<StorageModule>;

    const module = { ...defaults, ...(overrides as Partial<StorageModule>) } as StorageModule;
    const moduleWithSettingReader: StorageModule = Object.prototype.hasOwnProperty.call(overrides, 'useSettingMutable')
        ? module
        : { ...module, useSettingMutable: createUseSettingMutableMock(module.useSetting, options) };
    const moduleWithCurrentSecretBindings: StorageModule = Object.prototype.hasOwnProperty.call(
        overrides,
        'useCurrentSecretBindingsByProfileIdMutable',
    )
        ? moduleWithSettingReader
        : {
            ...moduleWithSettingReader,
            useCurrentSecretBindingsByProfileIdMutable:
                createUseCurrentSecretBindingsByProfileIdMutableMock(moduleWithSettingReader.useSetting, options),
        };
    const storageOverride = (overrides as { storage?: unknown }).storage;
    const finalStorage = isStorageStoreLike(storageOverride)
        ? adaptStorageStoreLike(storageOverride)
        : moduleWithCurrentSecretBindings.storage;
    const storageOverrides = overrides as Partial<StorageModule>;
    const getStorage = finalStorage === store && storageOverrides.getStorage
        ? storageOverrides.getStorage
        : () => finalStorage;
    const useStorage = storageOverrides.useStorage
        ?? (finalStorage === store && storageOverrides.getStorage ? createStorageMockHook(getStorage) : finalStorage);
    // The real hook closes over storageStore.getStorage, not this fixture's facade.
    // Read the injected store here, delegating all owner-layout and machine policy to production.
    // A fixture that injects its Session through `useSession` has one Session source; the selector reader
    // projects that same record instead of the (empty) store row.
    const sessionSelectorReader = Object.prototype.hasOwnProperty.call(overrides, 'useSession')
        && !Object.prototype.hasOwnProperty.call(overrides, 'useSessionSelector')
        ? { useSessionSelector: (<T,>(id: string, serverId: string | null | undefined, select: (session: ReturnType<StorageModule['useSession']>) => T): T =>
            select(storageOverrides.useSession!(id, serverId))) as StorageModule['useSessionSelector'] }
        : {};
    // Same for a list row injected through its whole-row reader.
    const listRowSelectorReader = Object.prototype.hasOwnProperty.call(overrides, 'useSessionListRenderableWithServerScope')
        && !Object.prototype.hasOwnProperty.call(overrides, 'useSessionListRowSelector')
        ? { useSessionListRowSelector: (<T,>(serverId: string | null | undefined, sessionId: string, select: (row: ReturnType<StorageModule['useSessionListRenderableWithServerScope']>) => T): T =>
            select(storageOverrides.useSessionListRenderableWithServerScope!(serverId, sessionId))) as StorageModule['useSessionListRowSelector'] }
        : {};
    const sessionMachineReader = Object.prototype.hasOwnProperty.call(overrides, 'useSessionMachineId')
        ? {}
        : { useSessionMachineId: (sessionId: string) => finalStorage((state) => {
            const session = state.sessions[sessionId];
            return session ? resolveSessionMachineId(readSessionOwnerMetadataView(session)) : null;
        }) };
    const projectRowReaders = createProjectAccountRowHookMocks(finalStorage, overrides);
    if (finalStorage !== moduleWithCurrentSecretBindings.storage) {
        return {
            ...moduleWithCurrentSecretBindings,
            storage: finalStorage,
            getStorage,
            useStorage,
            ...sessionMachineReader,
            ...sessionSelectorReader,
            ...listRowSelectorReader,
            ...projectRowReaders,
            ...(!Object.prototype.hasOwnProperty.call(overrides, 'useAuthoringMemoryField') ? {
                useAuthoringMemoryField: ((name: keyof typeof authoringMemoryDefaults) =>
                    (finalStorage.getState().authoringMemory ?? authoringMemoryDefaults)[name]) as StorageModule['useAuthoringMemoryField'],
            } : {}),
        };
    }
    return {
        ...moduleWithCurrentSecretBindings,
        getStorage,
        useStorage,
        ...sessionMachineReader,
        ...sessionSelectorReader,
        ...listRowSelectorReader,
        ...projectRowReaders,
    };
}

/** Boundary hook mocks select the same explicit row projection as production. */
export function createProjectAccountRowHookMocks(storage: StorageStore, overrides: object = {}): Partial<StorageModule> {
    const readers = {
        useProjectAccountRows: () => storage(readCurrentProjectAccountRows),
        useWorkspaceRefs: () => storage(readProjectWorkspaceRefs),
        useProjectOrganizations: () => storage(state => readCurrentProjectAccountRows(state)?.organizations ?? EMPTY_PROJECT_ORGANIZATIONS),
        useWorkspaceSyncRelationships: () => storage(state => readCurrentProjectAccountRows(state)?.relationships ?? EMPTY_WORKSPACE_RELATIONSHIPS),
        usePinnedWorkspaceRefIds: () => storage(state => readCurrentProjectAccountRows(state) ? state.pinnedWorkspaceRefIds : EMPTY_PINNED_WORKSPACE_REF_IDS),
        useIsWorkspaceRefPinned: (id: string | undefined) => storage(state => id !== undefined && readCurrentProjectAccountRows(state) !== null
            && state.pinnedWorkspaceRefIds.includes(id)),
    } satisfies Partial<StorageModule>;
    return Object.fromEntries(Object.entries(readers).filter(([key]) => !Object.prototype.hasOwnProperty.call(overrides, key)));
}

export type CreateUseSettingMockOptions = Readonly<{
    values?: Partial<Settings>;
    fallback?: (key: keyof Settings) => Settings[keyof Settings];
}>;

export function createUseSettingMock(options: CreateUseSettingMockOptions = {}): StorageModule['useSetting'] {
    const values = options.values ?? {};
    const fallback = options.fallback;

    return ((key: keyof Settings) => {
        if (Object.prototype.hasOwnProperty.call(values, key)) {
            return values[key];
        }
        return fallback?.(key);
    }) as StorageModule['useSetting'];
}

export function createUseSettingMutableMock(
    useSetting: StorageModule['useSetting'],
    options?: StorageRuntimeOptions,
): StorageModule['useSettingMutable'] {
    const createMutableSetter = resolveMutableSetterFactory(options);

    return ((key: WritableSettingsKey) => [
        useSetting(key),
        createMutableSetter(),
    ]) as StorageModule['useSettingMutable'];
}

export type CreateUseLocalSettingMockOptions = Readonly<{
    values?: Partial<LocalSettings>;
    fallback?: (key: keyof LocalSettings) => LocalSettings[keyof LocalSettings];
}>;

export function createUseLocalSettingMock(
    options: CreateUseLocalSettingMockOptions = {},
): StorageModule['useLocalSetting'] {
    const values = options.values ?? {};
    const fallback = options.fallback;

    return ((key: keyof LocalSettings) => {
        if (Object.prototype.hasOwnProperty.call(values, key)) {
            return values[key];
        }
        return fallback?.(key) ?? localSettingsDefaults[key];
    }) as StorageModule['useLocalSetting'];
}

export function createUseLocalSettingMutableMock(
    useLocalSetting: StorageModule['useLocalSetting'],
    options?: StorageRuntimeOptions,
): StorageModule['useLocalSettingMutable'] {
    const createMutableSetter = resolveMutableSetterFactory(options);

    return ((key: keyof LocalSettings) => [
        useLocalSetting(key),
        createMutableSetter(),
    ]) as StorageModule['useLocalSettingMutable'];
}

export function createStorageStoreMock(state: Partial<StorageState>): UseBoundStore<StoreApi<StorageState>> {
    const snapshot = completePartialStorageState(state);

    return Object.assign(
        ((selector?: (value: StorageState) => unknown) =>
            typeof selector === 'function' ? selector(snapshot) : snapshot) as UseBoundStore<StoreApi<StorageState>>,
        {
            getState: () => snapshot,
            getInitialState: () => snapshot,
            setState: () => undefined,
            subscribe: () => () => undefined,
            destroy: () => undefined,
        } satisfies Pick<StoreApi<StorageState>, 'getState' | 'getInitialState' | 'setState' | 'subscribe'> & {
            destroy: () => void;
        },
    );
}

export function createLiveStorageStoreMock(readState: () => Partial<StorageState>): UseBoundStore<StoreApi<StorageState>> {
    const getSnapshot = (): StorageState => completePartialStorageState(readState());

    return Object.assign(
        ((selector?: (value: StorageState) => unknown) => {
            const snapshot = getSnapshot();
            return typeof selector === 'function' ? selector(snapshot) : snapshot;
        }) as UseBoundStore<StoreApi<StorageState>>,
        {
            getState: getSnapshot,
            getInitialState: getSnapshot,
            setState: () => undefined,
            subscribe: () => () => undefined,
            destroy: () => undefined,
        } satisfies Pick<StoreApi<StorageState>, 'getState' | 'getInitialState' | 'setState' | 'subscribe'> & {
            destroy: () => void;
        },
    );
}
