import * as React from 'react';
import { useOptionalAuth } from '@/auth/context/AuthContext';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { storage, useActiveServerAccountScope, useIsDataReady, useSetting } from '@/sync/domains/state/storage';
import { getActiveServerCertificateEndpoint, getActiveServerHomeCarrier, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { isServerRuntimeTransportPublished } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { captureAccountEncryptionObservationForHome } from '@/sync/http/accountEncryptionObservationBinding';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { createAccountKvJsonTransport } from '@/sync/ops/account/accountKvJsonTransport';
import { subscribeKvPrefixChanges } from '@/sync/engine/socket/kvUpdateDispatcher';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { ACCOUNT_SETTINGS_QUIET_FLUSH_DELAY_MS, scheduleDebouncedPendingSettingsFlush } from '@/sync/engine/pending/pendingSettings';
import { InvalidateSync } from '@/utils/sessions/sync';
import { parseToken } from '@/utils/auth/parseToken';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { CompactAppDestination } from '../destinations/compactAppDestinationCatalog';
import type { useWorkspaceState } from './useWorkspaceState';
import type { WorkspaceAction, WorkspaceTab } from './workspaceState';
import { findWorkspaceRestoredTab, readWorkspaceColdPreview, workspaceRestoredResourceKey } from './workspaceNavigationAdapter';
import { collectWorkspaceTabIntents, projectWorkspaceSharedTabs, type SharedWorkspaceTabs, type WorkspaceTabIntent } from './workspaceSyncedTabs';
import { createWorkspaceTabsSync, type WorkspaceTabsSyncSnapshot } from './workspaceTabsSync';
import { normalizeWorkspaceSingletonTabs, workspaceDestinationAdmissionIdentity, workspaceSingletonDestinationIds } from './workspaceDestinationPolicy';

export type WorkspaceTabSyncStatus = WorkspaceTabsSyncSnapshot['status'] | 'off';
type LocalOwner = ReturnType<typeof useWorkspaceState>;
type Runtime = Readonly<{
    accept: (intents: readonly WorkspaceTabIntent[]) => void;
    policyChanged: () => void;
    reconcileLocal: () => void;
    retainTabAlias: (id: string, restoredId: string) => void;
}>;
type PublishedProjection = Readonly<{
    binding: string;
    credentials: AuthCredentials | null;
    snapshot: WorkspaceTabsSyncSnapshot;
    isCurrent?: () => boolean;
}>;

function enrollmentIntents(record: SharedWorkspaceTabs): readonly WorkspaceTabIntent[] {
    const opened: WorkspaceTabIntent[] = record.order.map(id => ({ type: 'open', tab: record.tabsById[id] }));
    if (record.pairs.length) opened.push({ type: 'pairs', pairs: record.pairs });
    return opened;
}

export function useWorkspaceTabSync(input: Readonly<{
    local: LocalOwner;
    initialTab?: WorkspaceTab;
    catalog: readonly CompactAppDestination[];
    enabled: boolean;
}>): LocalOwner & Readonly<{
    sharedTabs: SharedWorkspaceTabs | null;
    tabSyncStatus: WorkspaceTabSyncStatus;
}> {
    const credentials = useOptionalAuth()?.credentials ?? null;
    const credentialAccountId = React.useMemo(() => {
        try { return credentials ? parseToken(credentials.token) : null; }
        catch { return null; } // Malformed tokens cannot establish an Account binding.
    }, [credentials?.token]);
    const syncEnabled = useSetting('workspaceTabsSyncEnabled') !== false;
    const dataReady = useIsDataReady();
    const scope = useActiveServerAccountScope();
    const server = useActiveServerSnapshot(input.enabled && credentials !== null);
    const carrier = credentials ? getActiveServerHomeCarrier() : null;
    const certificateEndpoint = credentials ? getActiveServerCertificateEndpoint() : null;
    const singletonPolicyKey = React.useMemo(() => JSON.stringify([...workspaceSingletonDestinationIds(input.catalog)].sort()), [input.catalog]);
    const binding = JSON.stringify([scope?.serverId, scope?.accountId, server.serverId, server.serverUrl,
        server.generation, server.runtimeOrigin, server.carrier, certificateEndpoint?.endpoint.leaseId,
        credentials?.token, input.local.windowId,
        input.enabled, input.local.isReady, dataReady, syncEnabled]);
    const latest = React.useRef({ ...input, binding, credentials });
    latest.current = { ...input, binding, credentials };
    const runtime = React.useRef<Runtime | null>(null);
    const [published, setPublished] = React.useState<PublishedProjection>({ binding, credentials,
        snapshot: { status: 'pending', record: null } });
    const accountKey = scope ? JSON.stringify([scope.serverId, scope.accountId]) : null;
    const readyForEnrollment = dataReady && input.local.isReady;
    const preference = React.useRef({ accountKey, enabled: syncEnabled, ready: readyForEnrollment });
    const deliberateEnrollment = React.useRef(false);
    // Hydrating settings before the layout is ready is not an explicit enable.
    if (preference.current.accountKey === accountKey && preference.current.ready && readyForEnrollment
        && !preference.current.enabled && syncEnabled) deliberateEnrollment.current = true;
    if (preference.current.accountKey !== accountKey) deliberateEnrollment.current = false;
    preference.current = { accountKey, enabled: syncEnabled, ready: readyForEnrollment };

    React.useEffect(() => {
        runtime.current = null;
        if (!syncEnabled) return;
        setPublished({ binding, credentials, snapshot: { status: 'pending', record: null } });
        if (!input.enabled || !dataReady || !input.local.isReady || !scope || !credentials
            || credentialAccountId !== scope.accountId || scope.serverId !== server.serverId || !server.serverUrl || !input.local.windowId
            || !isServerRuntimeTransportPublished(server)) {
            setPublished({ binding, credentials, snapshot: { status: 'unavailable', record: null } });
            return;
        }
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || lifetime.scope.serverId !== scope.serverId || lifetime.scope.accountId !== scope.accountId) {
            setPublished({ binding, credentials, snapshot: { status: 'unavailable', record: null } });
            return;
        }
        let stopped = false;
        const shouldContinue = () => {
            const current = getActiveServerSnapshot();
            return !stopped && lifetime.isCurrent() && latest.current.binding === binding && latest.current.credentials === credentials
                && current.serverId === server.serverId && current.serverUrl === server.serverUrl
                && current.generation === server.generation && current.runtimeOrigin === server.runtimeOrigin
                && current.carrier === server.carrier && getActiveServerHomeCarrier() === carrier
                && getActiveServerCertificateEndpoint() === certificateEndpoint;
        };
        const accountEncryptionObservation = captureAccountEncryptionObservationForHome({
            serverId: server.serverId, endpointUrl: server.serverUrl, credentials, isCurrent: shouldContinue,
        });
        const request = createServerFetchAtEndpoint({ endpointUrl: server.serverUrl, serverId: server.serverId,
            ...(server.runtimeOrigin ? { runtimeOrigin: server.runtimeOrigin } : {}),
            ...(carrier ? { homeCarrier: carrier } : {}),
            ...(certificateEndpoint ? { certificateEndpoint } : {}),
            credentials, isCurrent: shouldContinue, accountEncryptionObservation });
        const normalizeRecord = (record: SharedWorkspaceTabs) => normalizeWorkspaceSingletonTabs(record, latest.current.catalog,
            latest.current.local.getState().tabs);
        let refreshRequest: object | null = {};
        let pendingRefreshVersion: number | null = null;
        const publish = (value: WorkspaceTabsSyncSnapshot) => {
            if (!shouldContinue()) return;
            // Once the Home read is current, controller pending only means local edits await upload.
            const caughtUp = value.record !== null && storage.getState().socketStatus === 'connected'
                && refreshRequest === null && pendingRefreshVersion === null;
            const status = value.status === 'unavailable' ? value.status : (caughtUp ? 'synced' : 'pending');
            setPublished(previous => previous.isCurrent === shouldContinue
                && previous.snapshot.record === value.record && previous.snapshot.status === status
                ? previous : { binding, credentials, snapshot: { record: value.record, status }, isCurrent: shouldContinue });
        };
        const controller = createWorkspaceTabsSync({
            transport: createAccountKvJsonTransport({
                credentials, request, key: 'workspace:tabs:v1', shouldContinue,
                readTransport: apiSocket.createReadTransportForCapturedAccount({
                    endpoint: server.serverUrl, serverId: server.serverId, generation: server.generation,
                    runtimeOrigin: server.runtimeOrigin, carrier: server.carrier, homeCarrier: carrier,
                    certificateEndpoint: certificateEndpoint ?? undefined, credentials,
                }),
            }),
            shouldContinue, normalizeRecord,
            destinationIdentity: target => workspaceRestoredResourceKey(target, scope)
                ?? workspaceDestinationAdmissionIdentity(target, latest.current.catalog),
            findRestoreAliases: record => {
                const { initialTab, local, catalog } = latest.current;
                const state = local.getState();
                const focused = state.tabs[state.groups[state.focusedGroupId].activeTabId];
                // An ordinary Session open can mount a preview before the shared slot arrives.
                const focusedPreview = focused.preview && focused.target.kind === 'session' ? focused
                    : initialTab && readWorkspaceColdPreview(state, initialTab.target, initialTab.id, catalog, scope);
                const available = record.order.filter(id => !Object.hasOwn(state.tabs, id));
                const byResource = new Map<string, string>();
                for (const id of available) {
                    const key = workspaceRestoredResourceKey(record.tabsById[id].target, scope);
                    if (key !== null && !byResource.has(key)) byResource.set(key, id);
                }
                const aliases: { id: string; restoredId: string }[] = [];
                for (const tab of [focused, ...Object.values(state.tabs).filter(tab => tab.id !== focused.id)]) {
                    if (Object.hasOwn(record.tabsById, tab.id)) continue;
                    const key = workspaceRestoredResourceKey(tab.target, scope);
                    const restoredId = tab.preview
                        ? tab === focusedPreview
                            ? findWorkspaceRestoredTab(tab.target, available.map(id => record.tabsById[id]), catalog, scope)?.id
                            : undefined
                        : key === null ? undefined : byResource.get(key);
                    if (restoredId === undefined) continue;
                    aliases.push({ id: tab.id, restoredId });
                    if (key !== null) byResource.delete(key);
                }
                return aliases;
            },
            getLocalRecord: () => projectWorkspaceSharedTabs(latest.current.local.getState()),
            onRecord: (_record, localRecord) => {
                if (!shouldContinue()) return;
                latest.current.local.applySharedRecord(localRecord);
            },
            onStatus: publish,
            enroll: () => {
                const local = projectWorkspaceSharedTabs(latest.current.local.getState());
                return enrollmentIntents(local);
            },
        });
        if (deliberateEnrollment.current) {
            const local = projectWorkspaceSharedTabs(input.local.getState());
            controller.enqueue(enrollmentIntents(local));
            deliberateEnrollment.current = false;
        }
        const sharedSync = new InvalidateSync(async () => {
            if (!shouldContinue()) return;
            const request = refreshRequest;
            const pushedVersion = pendingRefreshVersion;
            if (request !== null || (pushedVersion !== null && pushedVersion > controller.getVersion())) {
                try { await controller.refresh(); }
                catch (error) { refreshRequest ??= {}; throw error; }
                if (refreshRequest === request) refreshRequest = null;
            }
            // A successful absence read satisfies its wake even without a returned version.
            if (pendingRefreshVersion === pushedVersion) pendingRefreshVersion = null;
            publish(controller.getSnapshot());
            await controller.flush();
        });
        let timer: ReturnType<typeof setTimeout> | null = null;
        let dirty = false;
        const refresh = () => {
            if (!shouldContinue()) return;
            refreshRequest = {};
            publish(controller.getSnapshot());
            sharedSync.invalidate();
        };
        const mounted: Runtime = { retainTabAlias: (id, restoredId) => {
            if (shouldContinue()) controller.retainTabAlias(id, restoredId);
        }, reconcileLocal: () => {
            if (shouldContinue()) controller.reconcileLocal();
        }, policyChanged: () => {
            // Catalog policy normalizes the observed record locally; the shared record did not change.
            if (!shouldContinue()) return;
            controller.reproject();
        }, accept: intents => {
            if (!shouldContinue()) return;
            controller.enqueue(intents);
            scheduleDebouncedPendingSettingsFlush({ getTimer: () => timer, setTimer: value => { timer = value; },
                markDirty: () => { dirty = true; }, consumeDirty: () => { const value = dirty; dirty = false; return value; },
                flush: () => { if (shouldContinue()) { sharedSync.invalidate(); } },
                delayMs: ACCOUNT_SETTINGS_QUIET_FLUSH_DELAY_MS });
        } };
        runtime.current = mounted;
        const unsubscribeSocket = storage.subscribe((next, previous) => {
            if (!shouldContinue() || next.socketStatus === previous.socketStatus) return;
            if (next.socketStatus === 'connected') {
                const requestAtConnect = refreshRequest;
                // An established reconnect publishes its scoped wake during the same socket callback.
                queueMicrotask(() => {
                    if (refreshRequest === requestAtConnect && storage.getState().socketStatus === 'connected') refresh();
                });
            } else if (previous.socketStatus === 'connected') {
                refreshRequest = {};
                publish(controller.getSnapshot());
            }
        }, { socketStatus: true });
        const unsubscribeReconnect = subscribeHomeAccountChange(event => {
            if (event.source === 'connected') refresh();
        }, { serverIds: [scope.serverId], reconnect: 'refresh' });
        // Ignore self-write echoes already committed at or below the controller's
        // observed CAS version, including pushes arriving before HTTP 200.
        const unsubscribeKv = subscribeKvPrefixChanges('workspace:', changes => {
            if (!shouldContinue()) return;
            let forceRefresh = false;
            let maxVersion: number | null = null;
            for (const change of changes) {
                if (change.key !== null && change.key !== 'workspace:tabs:v1') continue;
                if (change.key === null || change.version === null) {
                    forceRefresh = true;
                    break;
                }
                if (maxVersion === null || change.version > maxVersion) maxVersion = change.version;
            }
            if (forceRefresh) {
                refresh();
                return;
            }
            if (maxVersion !== null && maxVersion > controller.getVersion()) {
                pendingRefreshVersion = pendingRefreshVersion === null ? maxVersion : Math.max(pendingRefreshVersion, maxVersion);
                publish(controller.getSnapshot());
                sharedSync.invalidate();
            }
        }, { credentials, shouldContinue });
        sharedSync.invalidate();
        return () => {
            stopped = true;
            if (runtime.current === mounted) runtime.current = null;
            if (timer) clearTimeout(timer);
            sharedSync.stop(); controller.stop();
            unsubscribeKv(); unsubscribeSocket(); unsubscribeReconnect();
        };
    }, [binding, carrier, certificateEndpoint, credentials]);

    React.useLayoutEffect(() => { runtime.current?.policyChanged(); }, [singletonPolicyKey]);

    const dispatch = React.useCallback((action: WorkspaceAction) => {
        const local = latest.current.local;
        const sync = runtime.current;
        if (!sync) {
            local.dispatch(action);
            return;
        }
        const before = local.getState();
        local.dispatch(action);
        const intents = collectWorkspaceTabIntents(before, local.getState(), action);
        if (intents.length) sync.accept(intents);
        // Presentation-only navigation has no shared intent. Reconsider deferred
        // closes against the already observed record after collecting user edits,
        // so retiring a background instance never becomes a new shared Close.
        sync.reconcileLocal();
    }, []);
    const restoreAction = React.useCallback((action: WorkspaceAction) => {
        latest.current.local.restoreAction(action);
        if (action.type === 'adoptRestoredTab') runtime.current?.retainTabAlias(action.tabId, action.restoredTabId);
        runtime.current?.reconcileLocal();
    }, []);
    const offProjection = React.useMemo(() => syncEnabled ? null : projectWorkspaceSharedTabs(input.local.state), [input.local.state, syncEnabled]);
    const visible = published.binding === binding && published.credentials === credentials && (published.isCurrent?.() ?? true)
        ? published : null;
    return { ...input.local, dispatch, restoreAction, sharedTabs: syncEnabled ? visible?.snapshot.record ?? null : offProjection,
        tabSyncStatus: syncEnabled ? visible?.snapshot.status ?? 'pending' : 'off' };
}
