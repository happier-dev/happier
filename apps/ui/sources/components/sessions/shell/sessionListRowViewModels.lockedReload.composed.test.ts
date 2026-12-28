import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { projectLegacySessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';

// Device storage outlives the App's modules, so it is what a reload starts from.
const stored = vi.hoisted(() => new Map<string, string>());
vi.mock('react-native-mmkv', () => ({
    MMKV: class {
        private readonly prefix: string;
        constructor(config?: Readonly<{ id?: string }>) { this.prefix = `${config?.id ?? 'mmkv.default'}|`; }
        getString(key: string) { return stored.get(this.prefix + key); }
        set(key: string, value: string) { stored.set(this.prefix + key, value); }
        delete(key: string) { stored.delete(this.prefix + key); }
        getAllKeys() { return [...stored.keys()].filter(key => key.startsWith(this.prefix)).map(key => key.slice(this.prefix.length)); }
        clearAll() { for (const key of this.getAllKeys()) this.delete(key); }
        trim() {}
    },
}));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const homeUrl = 'https://locked-names.test';
// Encrypted Team Sessions a Home-managed Account may see but never open.
const sessions = ['one', 'two'].map(id => V2SessionRecordSchema.parse({
    id: `locked-${id}`, seq: 3, createdAt: 1, updatedAt: 2, active: false, activeAt: 2, archivedAt: null,
    encryptionMode: 'e2ee', dataEncryptionKey: null, metadataLayoutVersion: 1, metadataVersion: 4,
    metadata: 'Y2lwaGVydGV4dA==', agentStateVersion: 5, agentState: null,
    share: { accessLevel: 'view', canApprovePermissions: false },
    effectiveAccess: { v: 1, level: 'view', sources: [{ kind: 'team', teamId: 'team-1', requiredByTeamPolicy: false }],
        capabilities: projectLegacySessionAccessCapabilitiesV1({ level: 'view', canApprovePermissions: false }) },
}));

/** One App start with a sidebar that shows every row it holds, and what each row says. */
async function startApp(connect: () => Promise<void>) {
    const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    installDisconnectedServerSocketBoundary();
    const { prepareWarmCacheEncryptionKey } = await import('@/sync/domains/state/warmCacheEncryptionKey');
    await prepareWarmCacheEncryptionKey();
    const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
    const { storage } = await import('@/sync/domains/state/storage');
    const { useSessionContentDemand } = await import('@/sync/domains/session/useSessionContentDemand');
    const { sessionAddressKey } = await import('@/sync/domains/session/sessionAddress');
    const { buildSessionListRowViewModels } = await import('./sessionListRowViewModels');
    const { sessionDisplayTitle } = await import('@/utils/sessions/sessionDisplayTitle');
    const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
    await loadSyncSingletonForTests();
    const readRows = () => Object.entries(storage.getState().sessionListRowsByServerId).flatMap(([serverId, rows]) =>
        Object.values(rows).map(row => {
            const [viewModel] = buildSessionListRowViewModels({
                listItems: [{ type: 'session', sessionId: row.id, serverId, storageKind: 'persisted', groupKind: 'date', groupKey: 'date' }],
                reachableSessionDisplayById: new Map(),
                rowRenderableByKey: new Map([[sessionAddressKey({ serverId, sessionId: row.id }), row]]),
                pinnedSessionKeys: new Set(), sessionTags: {}, selectedSessionId: null,
                showServerBadge: false, showPinnedServerBadge: false,
            });
            return { id: row.id, content: row.encryptedContentAvailability ?? null,
                name: viewModel?.isIdentityLoading === false ? sessionDisplayTitle(row, serverId) : 'loading' };
        }));
    function Sidebar() {
        const rows = storage(state => state.sessionListRowsByServerId);
        useSessionContentDemand(Object.entries(rows).flatMap(([serverId, byId]) =>
            Object.keys(byId).map(sessionId => ({ serverId, sessionId }))), { tag: 'test.sidebar', hydrate: 'viewport' });
        return null;
    }
    const screen = await renderScreen(React.createElement(Sidebar));
    await connect();
    return {
        storage, readRows,
        async close() {
            await screen.unmount();
            const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
            const { stopAllEndpointSupervisorsForTests } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
            await disconnectActiveServerConnection();
            await stopAllEndpointSupervisorsForTests();
        },
    };
}

it('names Sessions this Account cannot open after a reload instead of drawing them as still loading', async () => {
    const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { createSessionReadBatchHttpBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
    const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
    const transport = createSessionReadBatchHttpBoundary(request => {
        if (request.path === '/v2/sessions') return Response.json({ sessions, hasNext: false, nextCursor: null });
        const session = sessions.find(({ id }) => request.path === `/v2/sessions/${id}`);
        return session ? Response.json({ session })
            : createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
    });
    let home: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
    const signedIn = await startApp(async () => {
        home = await serveAccountHomes({ route: request => transport.handle(request),
            homes: [{ key: 'home', serverUrl: homeUrl, accountId: 'locked-names', currentAccount: true }] });
    });
    const settled = (app: typeof signedIn) => vi.waitFor(() => {
        const opened = app.storage.getState().sessions;
        expect(sessions.map(({ id }) => opened[id]?.encryptedContentAvailability))
            .toEqual(sessions.map(() => 'recipient_encryption_setup_required'));
    }, { timeout: 15_000 });
    await settled(signedIn);
    await vi.waitFor(() => expect([...stored.entries()].some(([key, value]) =>
        key.includes('session-list-warm-cache') && value.includes('recipient_encryption_setup_required'))).toBe(true), { timeout: 15_000 });
    await signedIn.close();

    vi.resetModules();
    const { t } = await import('@/text');
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    let restoredFromDevice: string[] = [];
    const reloaded = await startApp(async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        // The list answers before the single Sessions the sidebar asked for.
        const listApplied = new Promise<void>(resolve => {
            const stop = storage.subscribe(state => {
                const rows = Object.values(state.sessionListRowsByServerId).flatMap(byId => Object.values(byId));
                if (rows.length === 0 || rows.some(row => (row.encryptedContentAvailability ?? null) !== null)) return;
                stop(); resolve();
            });
        });
        setRuntimeFetch(async (url, init) => {
            if (new URL(String(url)).pathname === '/v2/sessions/read-batch') await listApplied;
            return home!.fetch(url, init);
        });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrl);
        const connected = restoreConnectionToActiveServer(credentials!);
        restoredFromDevice = Object.values(storage.getState().sessionListRowsByServerId).flatMap(rows => Object.keys(rows));
        await connected;
    });
    try {
        // The rows came from the device before the Home answered.
        expect(restoredFromDevice.sort()).toEqual(sessions.map(({ id }) => id).sort());
        await settled(reloaded);
        await vi.waitFor(() => expect(reloaded.readRows().map(row => row.content))
            .toEqual(sessions.map(() => 'recipient_encryption_setup_required')), { timeout: 15_000 });

        expect(reloaded.readRows().map(row => row.name)).toEqual(sessions.map(() => t('session.access.lockedTitleFallback')));
    } finally { await reloaded.close(); }
}, 120_000);
