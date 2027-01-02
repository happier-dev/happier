import type { DemoStory } from '@happier-dev/protocol/demo/story';
import { decodeV2SessionListCursorV2, encodeV2SessionListCursorV2 } from '@happier-dev/protocol/sessions/listing/cursor';
import { SESSION_LIST_PAGE_DEFAULT_LIMIT } from '@happier-dev/protocol/sessions/listing/query';
import { resolveSessionPersonalAttentionV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { projectViewerReadStateV1 } from '@happier-dev/protocol/sessions/personal/readState';
import { EncryptionCache } from '@/sync/encryption/encryptionCache';
import { loadSyncTuning } from '@/sync/runtime/syncTuning';
import { createInactiveSessionMessagesWindowState } from '@/sync/runtime/sessionMessagesWindowState';
import { resolveOrdinarySessionListCoverage } from '@/sync/domains/session/listing/sessionListHomeObservation';
import { isSessionListQueryRowPlaceable, resolveSessionListQueryRowMembership } from '@/sync/domains/session/listing/sessionListQuerySelection';
import { resolveSessionListRenderableMeaningfulActivityAt, sortSessionListRenderableSessionsNewestUpdatedFirstIfNeeded } from '@/sync/domains/session/listing/sessionListRenderableSorting';
import type { SessionListQueryPageRequest } from '@/sync/domains/session/listing/sessionListQueryController';
import type { SessionListFetchResult } from '@/sync/engine/sessions/sessionSnapshot';
import { createAvailableSessionRouteResult, createMissingSessionRouteResult } from '@/sync/domains/session/sessionRouteHydrationState';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { ensureSessionDraftRepositoryHydrated } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { storage } from '@/sync/domains/state/storage';
import { demoUnavailableError } from '@/sync/runtime/demoUnavailable';
import type { SyncPublic, SyncNonAsyncKeys, SyncRuntime, SessionViewportSnapshot } from '@/sync/sync';
import type { createDemoSessionRuntime } from './demoSessionRuntime';

type DemoSyncImplementation = Pick<SyncPublic, SyncNonAsyncKeys<SyncPublic>>
    & Partial<Pick<SyncPublic, Exclude<keyof SyncPublic, SyncNonAsyncKeys<SyncPublic>>>>;

const noop = () => {};
const subscribeStatic = () => noop;
const nothing = () => null;
const noRefresh = async () => {};

export function createDemoSyncRuntime(story: DemoStory, sessions: ReturnType<typeof createDemoSessionRuntime>,
    theme: Pick<SyncPublic, 'withThemeProfileContext' | 'withThemeProfileLibrary' | 'themeProfileCardOperation'>): SyncRuntime {
    const tuning = loadSyncTuning();
    const inactiveWindow = createInactiveSessionMessagesWindowState();
    const viewports = new Map<string, SessionViewportSnapshot>();
    const frontier = { nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false, metadataUpgradeRequiredCount: 0 };
    const lifecycle = { serverId: story.serverId, hasFetchedSnapshot: true, fetchInFlight: false, fetchMoreInFlight: false, frontier };
    const coverage = { serverId: story.serverId, coverage: resolveOrdinarySessionListCoverage({ ...frontier, ...lifecycle, phase: 'ready' }) };

    async function fetchSessionListQueryPage(serverId: string, page: SessionListQueryPageRequest): Promise<SessionListFetchResult> {
        page.signal.throwIfAborted();
        const query = page.source.kind === 'query' ? page.source.body : null;
        if (serverId !== story.serverId || page.candidateStartedBy || (query && (
            !isSessionListQueryRowPlaceable(query) || query.membership || query.projectKeys?.none || query.ordinaryPage
        ))) throw demoUnavailableError('Session listing');

        const state = storage.getState();
        const rows = state.sessionListRowsByServerId[serverId] ?? {};
        const ordinary = new Set(state.ordinarySessionListMembershipByServerId[serverId] ?? []);
        const archived = new Set(state.archivedSessionListMembershipByServerId[serverId] ?? []);
        const needsAttention = new Set<string>();
        const candidates = sortSessionListRenderableSessionsNewestUpdatedFirstIfNeeded(Object.values(rows).filter(row => {
            const session = state.sessions[row.id];
            if (!session || (!ordinary.has(row.id) && !archived.has(row.id))) return false;
            // The story only publishes Sessions the demo account owns, including new local Sessions.
            const readState = projectViewerReadStateV1({
                tracked: true, visibleSessionSeq: session.seq,
                row: session.lastViewedSessionSeq == null ? null : {
                    lastViewedSessionSeq: session.lastViewedSessionSeq, unreadSince: session.unreadSince ?? null,
                },
            });
            const attention = resolveSessionPersonalAttentionV1({
                tracked: true, accessible: true, accountSuspended: false, contentAvailable: true,
                visibleSessionSeq: session.seq, readState,
                latestReadyEventSeq: session.latestReadyEventSeq ?? null,
                latestFailureSeq: null, hasPrimarySessionFailure: false,
                pendingBlockedCount: session.pendingBlockedCount ?? 0,
                pendingPermissionRequestCount: session.pendingPermissionRequestCount ?? 0,
                pendingUserActionRequestCount: session.pendingUserActionRequestCount ?? 0,
                capabilities: { canSubmitAgentInput: true, canApprovePermissions: true }, responsible: true,
                discussion: { hasUnread: false, hasMention: false }, attentionStanding: 'none', reminderDue: false,
            }).needsAttention;
            if (attention) needsAttention.add(row.id);
            if (!query) return page.membership === 'archived' ? archived.has(row.id) : ordinary.has(row.id);
            return resolveSessionListQueryRowMembership(query, {
                archived: archived.has(row.id), active: row.active, relevant: true, needsAttention: attention,
                ownerOrDirect: true, pinned: false, sortKey: resolveSessionListRenderableMeaningfulActivityAt(row),
            }) === true;
        }));
        const limit = page.limit ?? query?.limit ?? SESSION_LIST_PAGE_DEFAULT_LIMIT;
        const attentionCursor = page.attentionCursor ?? query?.attentionCursor;
        const cursor = page.cursor ?? query?.cursor;
        function paginate(items: typeof candidates, encoded: string | null | undefined) {
            const after = encoded ? decodeV2SessionListCursorV2(encoded) : null;
            if (encoded && !after) throw demoUnavailableError('Session listing cursor');
            const remaining = after ? items.filter(row => {
                const sortKey = resolveSessionListRenderableMeaningfulActivityAt(row);
                return sortKey < after.meaningfulActivityAt
                    || (sortKey === after.meaningfulActivityAt && row.id.localeCompare(after.sessionId) > 0);
            }) : items;
            const selected = remaining.slice(0, limit);
            const last = selected.at(-1);
            return {
                ids: selected.map(row => row.id),
                cursor: last && remaining.length > selected.length ? encodeV2SessionListCursorV2({
                    sessionId: last.id, meaningfulActivityAt: resolveSessionListRenderableMeaningfulActivityAt(last),
                }) : null,
            };
        }
        const primary = attentionCursor ? { ids: [], cursor: null } : paginate(candidates, cursor);
        const attention = !cursor && (attentionCursor || query?.includeAttention)
            ? paginate(candidates.filter(row => needsAttention.has(row.id)), attentionCursor)
            : { ids: [], cursor: null };
        return {
            current: true, source: 'v2', sessionIds: [...new Set([...primary.ids, ...attention.ids])],
            nextCursor: primary.cursor, hasNext: primary.cursor !== null,
            attentionNextCursor: attention.cursor, attentionHasNext: attention.cursor !== null,
        };
    }

    const implementation = {
        encryption: null,
        encryptionCache: new EncryptionCache(),
        serverID: story.profile.id,
        anonID: '',
        getSyncTuning: () => tuning,
        markSessionListScrollActivity: noop,
        setActiveEndpointSupervisor: noop,
        onEndpointOnline: noop,
        setMessageTransport: noop,
        resetMessageTransport: noop,
        readAppliedAccountChangesCursor: () => undefined,
        isInitialAccountReadPending: () => false,
        disposeEmbedSession: noop,
        getSessionAttachmentTransferContext: () => undefined,
        canExecuteEmbedSessionAction: () => false,
        getEmbedSessionRequestContext: nothing,
        hydrateLocalState: noop,
        readSessionSystemRecordObservation: nothing,
        reconfigureSessionDraftRepositoryForAccountMode: noop,
        observeSessionDraftCollection: subscribeStatic,
        disconnectServer: noop,
        acquireUserRequestLease: subscribeStatic,
        encryptSecretValue: nothing,
        decryptSecretValue: nothing,
        captureSettingsSecretOpener: () => nothing,
        onSessionOpenRequested: noop,
        onSessionVisible: noop,
        ensureSessionVisibleForMessageRoute: async (id, options) => {
            options?.signal?.throwIfAborted();
            const sessionId = id.trim();
            const serverId = options?.serverId ?? story.serverId;
            if (serverId !== story.serverId || !storage.getState().sessions[sessionId]) {
                return createMissingSessionRouteResult(sessionId, serverId, 'not_found');
            }
            options?.onHydratedSessionReader?.(nothing);
            return createAvailableSessionRouteResult(sessionId, serverId);
        },
        readPluginAccountDeclarationBodies: async () => [],
        invalidateSessionListSnapshot: noop,
        retireSessionListSnapshot: () => 'idle' as const,
        schedulePendingOutboxOperationRetry: () => undefined,
        isSessionTargetRemoteToActiveServer: () => false,
        applySessionMetadataLocally: (sessionId, project) => {
            const session = storage.getState().sessions[sessionId];
            if (session?.metadata) sessions.updateSession(sessionId, { metadata: project(session.metadata) });
        },
        acquirePeripheralFeed: subscribeStatic,
        acquireAccountInventories: subscribeStatic,
        retainOfflineMachineDaemonState: subscribeStatic,
        prepareAuthoringMemory: noRefresh,
        acquirePluginAccountAvailability: subscribeStatic,
        ensurePluginAccountAvailability: async () => {},
        ensureNamedPluginAccountAvailability: async () => {},
        onPushPermissionGranted: noop,
        readOrdinarySessionListFrontier: () => frontier,
        readOrdinarySessionListLifecycle: () => lifecycle,
        readOrdinarySessionListCoverage: () => coverage,
        getSessionEncryptionKeyBase64ForResume: nothing,
        getSessionDataKey: nothing,
        retryNow: noop,
        resumeSync: noRefresh,
        getCredentials: nothing,
        getAccountEncryptionObservationBinding: nothing,
        observeArtifactInventory: subscribeStatic,
        requestArtifactInventoryRead: noop,
        applySettings: (delta, { expectedSettingsScope }) => {
            const state = storage.getState();
            if (areAccountSettingsScopesEqual(state.settingsScope, expectedSettingsScope)) state.applySettingsLocal(delta);
        },
        applyOwnAccountSetting: (scope, change) => {
            const state = storage.getState();
            if (!areAccountSettingsScopesEqual(state.settingsScope, scope)) return false;
            state.applySettingsLocal(change(state.settings, state.settings));
            return true;
        },
        // The demo's settings are there from the start, so a New Session has nothing to wait for.
        waitForOpeningAccountSettings: () => undefined,
        prefetchInitialChangesCursor: subscribeStatic,
        onEmbedScopeCommitted: noop,
        reconfigureAuthoringMemoryForAccountMode: noop,
        projectAccountRowsOwnerFor: nothing,
        getAcceptedExternalSessionTailCursor: nothing,
        subscribeAcceptedExternalSessionTailCursor: subscribeStatic,
        getSessionTargetWindowState: () => inactiveWindow,
        subscribeSessionTargetWindowState: subscribeStatic,
        markSessionLiveTailIntent: id => { viewports.delete(id); },
        onSessionViewportChange: (id, view) => {
            if (view.isPinned || view.shouldRestoreViewport !== true) {
                viewports.delete(id);
                return;
            }
            const previous = viewports.get(id);
            viewports.set(id, { isPinned: false, offsetY: view.offsetY ?? previous?.offsetY ?? 0,
                source: 'observed', anchor: view.anchor === undefined ? previous?.anchor : view.anchor, lastUpdatedAt: Date.now() });
        },
        getSessionViewport: id => viewports.get(id) ?? null,
        hasDeferredNewerMessages: () => false,
        maybeDrainDeferredNewerMessages: noop,
        retireLocalSession: noop,
        markRetainedTranscriptsAfterSecondarySocketGap: noop,
        onSessionLiveConsumptionAdmittedForHome: noop,
        getSessionOlderMessagesAvailability: () => false,
        commitAckedOutboundUserMessage: noop,
        awaitBootstrapForegroundAcquisition: async () => true,
        prepareSessionDraftSurface: async lifetime => {
            if (!lifetime.isCurrent()) return false;
            await ensureSessionDraftRepositoryHydrated(lifetime.scope);
            return lifetime.isCurrent();
        },
        materializeExistingSessionDraft: async (_id, lifetime) => {
            if (lifetime?.isCurrent()) await ensureSessionDraftRepositoryHydrated(lifetime.scope);
        },
        markSessionViewed: async ({ sessionId, serverId }, options) => {
            if (serverId !== story.serverId) return false;
            const session = storage.getState().sessions[sessionId];
            if (!session) return false;
            const seq = options?.sessionSeq ?? session.seq;
            if ((session.lastViewedSessionSeq ?? 0) >= seq) return false;
            sessions.updateSession(sessionId, { lastViewedSessionSeq: seq, unreadSince: null });
            return true;
        },
        refreshSessions: noRefresh,
        refreshArtifactsByIds: noRefresh,
        refreshMachines: noRefresh,
        refreshMachinesThrottled: noRefresh,
        fetchMoreSessions: noRefresh,
        fetchSessionListQueryPage,
        hydrateSessionApprovalArtifacts: noRefresh,
        ...theme,
    } satisfies DemoSyncImplementation;

    const adapter = new Proxy<DemoSyncImplementation>(implementation, {
        get(target, key, receiver) {
            if (Reflect.has(target, key)) return Reflect.get(target, key, receiver);
            if (typeof key !== 'string' || key === 'then') return undefined;
            return () => Promise.reject(demoUnavailableError(key));
        },
    });

    return {
        // The proxy supplies the asynchronous methods omitted by the explicit implementation.
        sync: adapter as SyncPublic,
        syncCreate: async () => { throw demoUnavailableError('Account creation'); },
        syncHydrateLocalState: noop,
        syncRestore: noRefresh,
        syncSwitchServer: async () => { throw demoUnavailableError('Home switch'); },
    };
}
