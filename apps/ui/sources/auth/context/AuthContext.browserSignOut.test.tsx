import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { AUTHORING_MEMORY_ROUTE_V1, AuthoringMemoryListResponseV1Schema } from '@happier-dev/protocol/account/authoringMemory';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

installTokenStorageWebPlatformMocks();
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { initializeAuthRouteRuntimeForTests } = await import('@/dev/testkit/harness/authRouteRuntimeHarness');
await initializeAuthRouteRuntimeForTests();

let restoreStorage: (() => void) | undefined;
afterEach(async () => {
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection();
    const { forceCloseDatabase } = await import('fake-indexeddb');
    const { openBrowserRecordDatabase } = await import('@/sync/domains/state/browserRecordStorage');
    const browserRecords = await openBrowserRecordDatabase().catch(() => null);
    if (browserRecords) {
        const closed = new Promise<void>(resolve => browserRecords.addEventListener('close', () => resolve(), { once: true }));
        forceCloseDatabase(browserRecords as unknown as Parameters<typeof forceCloseDatabase>[0]);
        await closed;
    }
    const { resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    resetRuntimeFetch();
    restoreStorage?.();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it.each(['focused-home', 'all-credentials'] as const)('leaves locally with an unreachable Home for %s sign-out', async (scope) => {
    const { IDBFactory, IDBKeyRange } = await import('fake-indexeddb');
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    const events = new EventTarget();
    const homeUrl = 'https://offline-home.test';
    vi.stubGlobal('window', {
        location: { origin: homeUrl },
        addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
    });
    vi.stubGlobal('document', {});
    restoreStorage = installLocalStorageMock().restore;

    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(async () => new Response(null, { status: 503 }));
    const profiles = await import('@/sync/domains/server/serverProfiles');
    const profile = await profiles.upsertServerProfile({ serverUrl: homeUrl });
    const home = { serverUrl: homeUrl, serverId: 'srv_offline_home' };
    await profiles.setServerProfileIdentityForUrl(homeUrl, home.serverId);
    await profiles.setActiveServerId(profile.id, { scope: 'device' });
    const service = { endpoint: 'https://account-service.test', serverIdentityId: 'srv_account_service' };
    const pendingService = { endpoint: 'https://other-account-service.test', serverIdentityId: 'srv_other_account_service' };
    const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const credentials = { token: createAccountTokenForTests('home-account') };
    const serviceCredentials = { token: createAccountTokenForTests('service-account') };
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, home, credentials)).toBe(true);
    expect(await TokenStorage.accountDirectoryAuthCredentials.set(service, serviceCredentials)).toBe(true);
    expect(await TokenStorage.setPendingAccountDirectoryAuth({
        ...pendingService, canonicalServerUrl: pendingService.endpoint,
        credentialTarget: 'account_directory', purpose: 'account_directory',
        provider: 'github', mode: 'keyless', proof: 'proof',
        createdAt: Date.now(), expiresAt: Date.now() + 60_000,
        entryIntent: { kind: 'enter', target: { kind: 'automatic' } },
    })).toBe(true);
    const { AuthProvider, getCurrentAuth } = await import('./AuthContext');
    const screen = await renderScreen(<AuthProvider initialCredentials={credentials}><></></AuthProvider>);
    try {
        await act(async () => {
            await expect(getCurrentAuth()!.logout({ scope })).resolves.toMatchObject({ kind: 'completed', homeSignOut: 'unconfirmed' });
        });
        expect(getCurrentAuth()!.isAuthenticated).toBe(false);
        expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, home)).toBeNull();
        expect(await TokenStorage.readHomeAutomaticSignInIntent(home)).toBe('signed_out');
        if (scope === 'focused-home') {
            expect(await TokenStorage.accountDirectoryAuthCredentials.get(service)).toEqual(serviceCredentials);
            expect(await TokenStorage.readHomeAutomaticSignInIntent(service)).toBe('eligible');
            expect(await TokenStorage.getPendingAccountDirectoryAuth(pendingService)).toMatchObject(pendingService);
        } else {
            expect(await TokenStorage.accountDirectoryAuthCredentials.get(service)).toBeNull();
            expect(await TokenStorage.getPendingAccountDirectoryAuth(pendingService)).toBeNull();
            expect(await TokenStorage.readHomeAutomaticSignInIntent(service)).toBe('signed_out');
            expect(await TokenStorage.readHomeAutomaticSignInIntent(pendingService)).toBe('signed_out');
        }
    } finally {
        await screen.unmount();
    }
});

it('forgets only the signed-out Account’s Home lists and resumes its local work on web', async () => {
    const { forceCloseDatabase, IDBFactory, IDBKeyRange, IDBObjectStore, IDBOpenDBRequest } = await import('fake-indexeddb');
    const idb = new IDBFactory();
    vi.stubGlobal('indexedDB', idb);
    vi.stubGlobal('IDBKeyRange', IDBKeyRange);
    const events = new EventTarget();
    vi.stubGlobal('window', {
        location: { origin: 'https://retain-account-work.test' },
        addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
    });
    vi.stubGlobal('document', {});
    restoreStorage = installLocalStorageMock().restore;

    const { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } = await import('@happier-dev/protocol/auth/accountSignIns');
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    const settingsWrites: unknown[] = [];
    let acceptsSettings = false;
    const homeSignOuts: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const { pathname } = new URL(String(input));
        if (pathname === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1) {
            homeSignOuts.push(new Headers(init?.headers).get('authorization') ?? '');
            return Response.json({ status: 'signed_out' });
        }
        if (pathname === '/health' || pathname === '/v1/auth/ping') return Response.json({ ok: true });
        if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (pathname === '/v1/account/profile') return Response.json({ id: 'list-account-a' });
        if (pathname === '/v2/account/settings') {
            if (init?.method !== 'POST') return Response.json({ content: { t: 'plain', v: { wrapChatCodeBlocks: false } }, version: 3 });
            if (!acceptsSettings) return new Response(null, { status: 503 });
            settingsWrites.push(JSON.parse(String(init.body)));
            return Response.json({ success: true, version: 4 });
        }
        if (pathname === AUTHORING_MEMORY_ROUTE_V1) return Response.json(AuthoringMemoryListResponseV1Schema.parse({ rows: [] }));
        if (pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json(createPlainProjectAccountRowListFixture());
        if (pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ features: {
            encryption: { plaintextStorage: { enabled: true } }, e2ee: { keylessAccounts: { enabled: true } },
        } }));
        return new Response('{}', { status: 404 });
    });

    const profiles = await import('@/sync/domains/server/serverProfiles');
    const home = await profiles.upsertServerProfile({ serverUrl: 'https://retain-account-work.test' });
    const serverId = 'srv_retain_account_home';
    await profiles.setServerProfileIdentityForUrl(home.serverUrl, serverId);
    await profiles.setActiveServerId(home.id, { scope: 'device' });
    expect(profiles.getActiveServerSnapshot().serverId).toBe(serverId);
    const a = { serverId, accountId: 'list-account-a' };
    const b = { serverId, accountId: 'list-account-b' };
    const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const credentials = { token: createAccountTokenForTests(a.accountId, { currentAccount: true }) };
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { AuthProvider, getCurrentAuth, useAuth } = await import('./AuthContext');
    const { AppPaneProvider, useAppPaneContext } = await import('@/components/appShell/panes/AppPaneProvider');
    const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
    const { storage } = await import('@/sync/domains/state/storage');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const { sync } = await import('@/sync/sync');
    const settings = await import('@/sync/domains/state/accountSettingsPersistence');
    const cache = await import('@/sync/domains/state/warmCachePersistence');
    const drafts = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    const { openBrowserRecordDatabase, readBrowserRecord, updateBrowserRecord } = await import('@/sync/domains/state/browserRecordStorage');
    const { buildSessionListCacheEntryFromRenderable } = await import('@/sync/domains/state/warmCacheAdapters');
    const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
    const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { SkillFoundListResultV1Schema } = await import('@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1');
    const sessionId = 'retained-session';
    const scopeId = createSessionPaneScopeId(sessionId, serverId);
    const file = '/work/plan.md';
    const address = { kind: 'session' as const, sessionId };
    let pane: ReturnType<typeof useAppPaneContext> | undefined;
    function CapturePane() {
        pane = useAppPaneContext();
        React.useEffect(() => () => { pane = undefined; }, []);
        return null;
    }
    function AccountPanes() {
        return useAuth().isAuthenticated ? <AppPaneProvider><CapturePane /></AppPaneProvider> : null;
    }
    const screen = await renderScreen(<AuthProvider initialCredentials={null}><AccountPanes /></AuthProvider>);
    const paneFiles = () => Object.values(pane?.state.scopes[scopeId]?.details.tabsByKey ?? {}).map(tab => tab.title);
    const hubKey = (id: string, accountId: string) => `home-hub-layout-warm-cache-v1:${id}:${accountId}`;
    const pluginKey = (id: string, accountId: string) => `plugin-ui-projection-warm-cache-v1:${id}:${accountId}`;
    const followQuery = 'follow-candidates';
    const isCurrent = () => true;
    const crash = await import('@/utils/system/preRestartBugReportSnapshot');
    const reportLog = await import('@/utils/system/bugReportLogBuffer');
    const reportTrail = await import('@/utils/system/bugReportActionTrail');
    reportLog.installBugReportConsoleCapture();
    const leaveReport = async () => {
        await crash.persistPreRestartBugReportSnapshot({ v: 1, createdAtMs: Date.now(), reason: 'crash', platform: 'web',
            origin: null, isSecureContext: null, errorDetails: 'Crash of Account A', appLogs: 'Log of Account A', userActions: [] });
        console.info('Log of Account A');
        reportTrail.recordBugReportUserAction('Action of Account A');
    };
    const readReport = async () => ({
        crash: await crash.peekPreRestartBugReportSnapshot(),
        log: reportLog.getBugReportLogText().includes('Log of Account A'),
        actions: reportTrail.getBugReportUserActionTrail().map(({ action }) => action).filter(action => action.endsWith('Account A')),
    });
    const emptyReport = { crash: null, log: false, actions: [] };
    const browserLayout = '{"headerVersion":1,"bodyVersion":1,"layout":{"v":1,"order":["Projects"],"hidden":[],"items":[]}}';
    const found = { kind: 'skill' as const, machineId: 'test-machine', observedAt: 123,
        result: SkillFoundListResultV1Schema.parse({ scannedAt: 123, roots: [], items: [] }) };
    const session = buildSessionListCacheEntryFromRenderable(buildSessionListRenderableFromSession(createSessionFixture({ id: sessionId })));
    try {
        await act(async () => {
            await expect(getCurrentAuth()!.loginWithCredentials(credentials, { signInMethodId: 'email_password' })).resolves.toEqual({ kind: 'completed' });
        });
        await vi.waitFor(() => expect(storage.getState().profileScope).toEqual(a));
        await act(async () => {
            pane!.dispatch({ type: 'openDetailsTab', scopeId, openAs: 'pinned',
                tab: { key: `file:${file}`, kind: 'file', title: file, resource: { kind: 'file', path: file } } });
        });
        await act(async () => { await pane!.flushPersistence?.(); });
        expect(paneFiles()).toEqual([file]);

        for (const { serverId: id, accountId } of [a, b, { ...a, serverId: home.id }]) {
            cache.saveSessionListWarmCacheEntries(id, accountId, { [sessionId]: session });
            cache.saveFoundWarmCacheEntry(id, accountId, found);
            await updateBrowserRecord(hubKey(id, accountId), () => ({ value: browserLayout, result: undefined }));
            await updateBrowserRecord(pluginKey(id, accountId), () => ({ value: '{}', result: undefined }));
            await cache.saveCoveredSessionListQueryWarmCacheEntry(id, accountId, followQuery, {
                serverId: id, sessionIds: [sessionId],
                coverage: { cursor: '42', changesFloor: 0, binding: 'follow-fixture', projections: [{ t: 'encrypted', c: 'fixture' }] },
            }, isCurrent);
            expect(await cache.loadCoveredSessionListQueryWarmCacheEntry(id, accountId, followQuery, isCurrent))
                .toMatchObject({ sessionIds: [sessionId] });
        }
        await drafts.prepareLocalSessionDraftScope(a);
        drafts.writeExistingSessionDraft({ scope: a, sessionId, patch: { text: 'Unsent draft' } });
        await drafts.flushSessionDraftLocally({ scope: a });
        settings.saveAccountSettings(b, settingsParse({ wrapChatCodeBlocks: true }), 2);
        await act(async () => {
            await vi.waitFor(() => expect(storage.getState().settingsVersion).toBe(3));
            expect(sync.applyOwnAccountSetting(a, () => ({ wrapChatCodeBlocks: true }))).toBe(true);
            expect(settings.loadPendingAccountSettings(a)).toEqual({ wrapChatCodeBlocks: true });
        });

        await leaveReport();
        expect(await readReport()).toMatchObject({ crash: { errorDetails: 'Crash of Account A' }, log: true, actions: ['Action of Account A'] });
        const catalogueRemovalCommitted = vi.fn();
        const deleteRecord = IDBObjectStore.prototype.delete;
        const observeDelete = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, key) {
            if (key === pluginKey(serverId, a.accountId)) this.transaction.addEventListener('complete', catalogueRemovalCommitted);
            return deleteRecord.call(this, key);
        });
        await act(async () => {
            await expect(getCurrentAuth()!.logout({ target: { serverId, serverUrl: home.serverUrl }, expectedCredentials: credentials }))
                .resolves.toEqual({ kind: 'completed' });
        });
        observeDelete.mockRestore();
        expect(catalogueRemovalCommitted).toHaveBeenCalled();
        expect(await readBrowserRecord(pluginKey(serverId, a.accountId))).toBeUndefined();
        expect(await readBrowserRecord(pluginKey(home.id, a.accountId))).toBeUndefined();
        expect(await readBrowserRecord(pluginKey(serverId, b.accountId))).toBe('{}');
        expect.soft(await readReport()).toEqual(emptyReport);
        expect(homeSignOuts).toEqual([`Bearer ${credentials.token}`]);
        expect.soft(paneFiles()).toEqual([]);
        for (const id of [serverId, home.id]) {
            expect.soft(cache.loadSessionListWarmCacheEntries(id, a.accountId)).toEqual({});
            expect.soft(cache.loadFoundWarmCacheEntry(id, a.accountId, found.kind, found.machineId)).toBeNull();
            expect.soft(await readBrowserRecord(hubKey(id, a.accountId))).toBeUndefined();
            expect.soft(await cache.loadCoveredSessionListQueryWarmCacheEntry(id, a.accountId, followQuery, isCurrent)).toBeUndefined();
        }
        expect.soft(settings.loadAccountSettings(a).version).toBe(3);
        expect.soft(settings.loadPendingAccountSettings(a)).toEqual({ wrapChatCodeBlocks: true });
        expect.soft(drafts.getSessionComposerDraftSnapshot(a, address)).toMatchObject({ composer: { text: { value: 'Unsent draft' } } });
        expect.soft(cache.loadSessionListWarmCacheEntries(serverId, b.accountId)).toHaveProperty(sessionId);
        expect.soft(cache.loadFoundWarmCacheEntry(serverId, b.accountId, found.kind, found.machineId)).toEqual(found);
        expect.soft(await readBrowserRecord(hubKey(serverId, b.accountId))).toBe(browserLayout);
        expect.soft(settings.loadAccountSettings(b).version).toBe(2);
        expect.soft(await cache.loadCoveredSessionListQueryWarmCacheEntry(serverId, b.accountId, followQuery, isCurrent))
            .toMatchObject({ sessionIds: [sessionId] });
        expect(settingsWrites).toEqual([]);

        acceptsSettings = true;
        await act(async () => {
            await expect(getCurrentAuth()!.loginWithCredentials(credentials, { signInMethodId: 'email_password' })).resolves.toEqual({ kind: 'completed' });
        });
        await vi.waitFor(() => expect(storage.getState().profileScope).toEqual(a));
        expect.soft(paneFiles()).toEqual([file]);
        await vi.waitFor(() => expect(settingsWrites).toContainEqual(expect.objectContaining({
            content: { t: 'plain', v: expect.objectContaining({ wrapChatCodeBlocks: true }) },
        })));

        await leaveReport();
        await act(async () => {
            await expect(getCurrentAuth()!.logout({ scope: 'all-credentials' })).resolves.toMatchObject({ kind: 'completed' });
        });
        expect.soft(await readReport()).toEqual(emptyReport);
        expect(settings.loadAccountSettings(a).version).toBeNull();
        expect(settings.loadAccountSettings(b).version).toBeNull();
        expect(drafts.getSessionComposerDraftSnapshot(a, address)).toBeNull();
        expect(cache.loadFoundWarmCacheEntry(serverId, b.accountId, found.kind, found.machineId)).toBeNull();
        expect(await readBrowserRecord(hubKey(serverId, b.accountId))).toBeUndefined();
        expect(await cache.loadCoveredSessionListQueryWarmCacheEntry(serverId, b.accountId, followQuery, isCurrent)).toBeUndefined();

        const { createUiAccountLifecycleAction } = await import('@/sync/ops/actions/accountLifecycleActionDeps');
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        const leave = vi.fn();
        const account = { accountId: a.accountId, serverId, endpointUrl: home.serverUrl, credentials, assertCurrent: () => {} };
        const action = createUiAccountLifecycleAction(account as Parameters<typeof createUiAccountLifecycleAction>[0], leave);
        for (const { actionId, failure } of [
            { actionId: 'account.signOut', failure: 'delete' },
            { actionId: 'account.signOut', failure: 'open' },
            { actionId: 'account.credentials.forgetAll', failure: 'delete' },
            { actionId: 'account.credentials.forgetAll', failure: 'open' },
        ] as const) {
            await act(async () => {
                await expect(getCurrentAuth()!.loginWithCredentials(credentials, { signInMethodId: 'email_password' }))
                    .resolves.toEqual({ kind: 'completed' });
            });
            await vi.waitFor(() => expect(storage.getState().profileScope).toEqual(a));
            const key = pluginKey(serverId, a.accountId);
            await updateBrowserRecord(key, () => ({ value: '{}', result: undefined }));
            const open = idb.open.bind(idb);
            if (failure === 'open') {
                const db = await openBrowserRecordDatabase();
                const closed = new Promise<void>(resolve => db.addEventListener('close', () => resolve(), { once: true }));
                // fake-indexeddb’s declaration takes the constructor, but its implementation closes an instance.
                forceCloseDatabase(db as unknown as Parameters<typeof forceCloseDatabase>[0]);
                await closed;
            }
            const refusal = failure === 'delete'
                ? vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, entryKey) {
                    if (entryKey === key) throw new DOMException('Device rejected removal', 'QuotaExceededError');
                    return deleteRecord.call(this, entryKey);
                })
                : vi.spyOn(idb, 'open').mockImplementation((name, version) => {
                    if (name !== 'happier-local-records') return open(name, version);
                    const request = new IDBOpenDBRequest();
                    Object.defineProperty(request, 'error', { value: new DOMException('Device rejected opening', 'UnknownError') });
                    queueMicrotask(() => request.onerror?.(new Event('error')));
                    return request;
                });
            alert.mockClear();
            confirm.mockClear();
            leave.mockClear();
            try {
                await act(async () => {
                    await expect(action({
                        actionId, input: { serverId, accountId: a.accountId }, context: { surface: 'ui' },
                    } as Parameters<typeof action>[0])).resolves.toMatchObject({
                        ok: true, result: { status: actionId === 'account.signOut' ? 'signed_out' : 'forgotten' },
                    });
                });
                expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId })).toBeNull();
                expect(getCurrentAuth()?.isAuthenticated).toBe(false);
                expect(leave).toHaveBeenCalledWith('/');
                const warning = actionId === 'account.signOut' ? alert : confirm;
                await vi.waitFor(() => expect(warning).toHaveBeenCalledWith(
                    t('settingsAccount.storedDataKeptTitle'),
                    t(actionId === 'account.credentials.forgetAll' ? 'settingsAccount.storedDataKeptBody' : 'settingsAccount.savedListsKeptBody'),
                    ...(actionId === 'account.signOut' ? [] : [expect.any(Object)]),
                ));
            } finally {
                refusal.mockRestore();
            }
            expect(await readBrowserRecord(key)).toBe('{}');
        }

        for (const operation of ['home-sign-out', 'forget-all', 'replace-sign-in'] as const) {
            await act(async () => {
                await expect(getCurrentAuth()!.loginWithCredentials(credentials, { signInMethodId: 'email_password' }))
                    .resolves.toEqual({ kind: 'completed' });
            });
            await vi.waitFor(() => expect(storage.getState().profileScope).toEqual(a));
            const db = await openBrowserRecordDatabase();
            const closed = new Promise<void>(resolve => db.addEventListener('close', () => resolve(), { once: true }));
            // fake-indexeddb’s declaration takes the constructor, but its implementation closes an instance.
            forceCloseDatabase(db as unknown as Parameters<typeof forceCloseDatabase>[0]);
            await closed;
            const open = idb.open.bind(idb);
            const pendingRequests: InstanceType<typeof IDBOpenDBRequest>[] = [];
            const stalledOpen = vi.spyOn(idb, 'open').mockImplementation((name, version) => {
                if (name !== 'happier-local-records') return open(name, version);
                const request = new IDBOpenDBRequest();
                pendingRequests.push(request);
                return request;
            });
            const signOutsBefore = homeSignOuts.length;
            const replacement = { token: createAccountTokenForTests(b.accountId, { currentAccount: true }) };
            let lifecycle: ReturnType<NonNullable<ReturnType<typeof getCurrentAuth>>['logout']> | undefined;
            let completion: Awaited<typeof lifecycle>;
            try {
                await act(async () => {
                    const auth = getCurrentAuth()!;
                    lifecycle = operation === 'replace-sign-in'
                        ? auth.loginWithCredentials(replacement, { signInMethodId: 'email_password' })
                        : auth.logout(operation === 'forget-all' ? { scope: 'all-credentials' } : {});
                    void lifecycle.then(result => { completion = result; }, () => {});
                });
                await vi.waitFor(() => expect(pendingRequests.length).toBeGreaterThan(0));
                if (operation === 'replace-sign-in') {
                    await expect.soft(vi.waitFor(() => { expect(completion?.kind).toBe('completed'); }), operation).resolves.toBeUndefined();
                    await expect.soft(TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId }))
                        .resolves.toMatchObject(replacement);
                } else {
                    await expect.soft(vi.waitFor(() => { expect(getCurrentAuth()?.isAuthenticated).toBe(false); }), operation).resolves.toBeUndefined();
                    await expect.soft(vi.waitFor(() => {
                        expect(homeSignOuts.slice(signOutsBefore)).toEqual([`Bearer ${credentials.token}`]);
                    }), operation).resolves.toBeUndefined();
                    expect.soft(completion, operation).toBeUndefined();
                }
            } finally {
                stalledOpen.mockRestore();
                await act(async () => {
                    for (const request of pendingRequests) {
                        Object.defineProperty(request, 'error', { value: new DOMException('Device rejected opening', 'UnknownError') });
                        request.onerror?.(new Event('error'));
                    }
                    await expect(lifecycle).resolves.toMatchObject({ kind: 'completed' });
                });
            }
        }
    } finally {
        await screen.unmount();
    }
});
