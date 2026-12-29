import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('expo-file-system', async (importOriginal) => {
    const expo = await importOriginal<typeof import('expo-file-system')>();
    const covers = await (await import('@/dev/testkit/mocks/expoCoverFileSystem')).createExpoCoverFileSystemBoundary();
    return { ...expo, ...covers, Paths: { ...covers.Paths, document: 'file:///document' } };
});

const a = { serverId: 'srv_a', accountId: 'account-a' };
const b = { serverId: 'srv_a', accountId: 'account-b' };
const elsewhere = { serverId: 'srv_ab', accountId: 'account-a' };
const session = { kind: 'session', sessionId: 'session' } as const;
type Scope = typeof a;

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

async function openDevice(os: 'web' | 'ios') {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.resetModules();
    Object.defineProperty((await import('react-native')).Platform, 'OS', { configurable: true, value: os });
    const storage = (await import('./persistenceStorage')).getPersistenceStorage();
    storage.clearAll();
    const drafts = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    const outbox = await import('./pendingOutboxPersistence');
    const attachments = await import('@/components/sessions/attachments/attachmentDraftPersistence');
    const pins = await import('@/sync/domains/workflows/workflowPinnedOutputs');
    const { serverAccountScopeKeySuffix } = await import('@/sync/domains/scope/serverAccountScope');
    const { forgetStoredAccounts } = await import('./forgetStoredAccounts');
    const workflowKey = (scope: Scope) => `workflow-device-draft:${encodeURIComponent(JSON.stringify([serverAccountScopeKeySuffix(scope), 'new']))}`;
    const file = { kind: 'memory', name: 'a.txt', mimeType: 'text/plain', bytes: new Uint8Array([1]) } as const;
    await (await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage')).prepareSessionDraftPersistenceStorage();
    for (const scope of [a, b, elsewhere]) {
        drafts.writeExistingSessionDraft({ scope, sessionId: 'session', patch: { text: 'a draft' } });
        await drafts.flushSessionDraftLocally({ scope });
        await outbox.savePendingOutboxMessage({
            sessionId: 'session', localId: 'message', createdAt: 1, text: 'not sent', rawRecord: {},
            request: { v: 1, body: JSON.stringify({ localId: 'message', messageRole: 'user', content: { t: 'plain', v: {} } }) },
        }, scope);
        await attachments.writeAttachmentDraftRecord('session', scope, [{ id: 'file', source: file, status: 'pending' }]);
        storage.set(workflowKey(scope), '{}');
        pins.pinWorkflowOutput(scope, 'workflow', { occurrencePath: { blockId: 'step', scope: [] }, output: 'a result' });
    }
    storage.set('local-settings', '{}');
    return {
        storage, forgetStoredAccounts,
        held: async (scope: Scope) => ({
            draft: drafts.getSessionComposerDraftSnapshot(scope, session)?.composer.text.value ?? null,
            unsent: (await outbox.loadPendingOutboxForSession('session', scope)).length,
            attachments: (await attachments.readAttachmentDraftRecord('session', scope)).length,
            workflow: storage.getString(workflowKey(scope)) ?? null,
            pins: pins.readWorkflowPinnedOutputs(scope, 'workflow').length,
        }),
    };
}
const everything = { draft: 'a draft', unsent: 1, attachments: 1, workflow: '{}', pins: 1 };
const nothing = { draft: null, unsent: 0, attachments: 0, workflow: null, pins: 0 };

describe.each(['web', 'ios'] as const)('forgetting on %s', (os) => {
    it('removes what waits for one erased Account and nothing of its neighbours', async () => {
        const device = await openDevice(os);
        expect(await device.held(a)).toEqual(everything);
        await device.forgetStoredAccounts({ homeIds: ['srv_a'], accountId: 'account-a' });
        expect(await device.held(a)).toEqual(nothing);
        expect(await device.held(b)).toEqual(everything);
        expect(await device.held(elsewhere)).toEqual(everything);
        expect(device.storage.getString('local-settings')).toBe('{}');
    });

    it('removes the place a sign-in had reached at a Home whose id has capitals', async () => {
        const device = await openDevice(os);
        const { saveChangesCursor, loadChangesCursor } = await import('./persistence');
        const scope = { serverScope: 'srv_Capital', instanceId: 'instance' };
        saveChangesCursor('7', { ...scope, accountId: 'account-a' });
        saveChangesCursor('8', { ...scope, accountId: 'account-b' });
        await device.forgetStoredAccounts({ homeIds: ['srv_Capital'], accountId: 'account-a' });
        expect(loadChangesCursor({ ...scope, accountId: 'account-a' })).toBeNull();
        expect(loadChangesCursor({ ...scope, accountId: 'account-b' })).toBe('8');
    });

    it('spares an Account that signed in again since', async () => {
        const device = await openDevice(os);
        await device.forgetStoredAccounts({ homeIds: ['srv_a'], except: [b] });
        expect(await device.held(a)).toEqual(nothing);
        expect(await device.held(b)).toEqual(everything);
    });

    it('removes what waits for every Account of a forgotten Home', async () => {
        const device = await openDevice(os);
        await device.forgetStoredAccounts({ homeIds: ['srv_a'] });
        expect(await device.held(a)).toEqual(nothing);
        expect(await device.held(b)).toEqual(nothing);
        expect(await device.held(elsewhere)).toEqual(everything);
    });
});

it('forgets browser folder history and Doctor results only for the signed-out Account', async () => {
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', {});
    const device = await openDevice('web');
    const { forgetStoredLists } = await import('./forgetStoredAccounts');
    const { loadAccountSettings, saveAccountSettings } = await import('./accountSettingsPersistence');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    saveAccountSettings(a, settingsDefaults, 12);
    const originalSettings = loadAccountSettings(a);
    expect(originalSettings.version).toBe(12);
    const { loadAuthoringMemoryProjection, saveAuthoringMemoryProjection } = await import('./authoringMemoryPersistence');
    const { readCachedMachineDoctorSnapshot, writeCachedMachineDoctorSnapshot } = await import('@/components/machines/doctorSnapshot/machineDoctorSnapshotCache');
    const serverUrl = 'https://home.example.test';
    const machineId = 'machine';
    for (const scope of [a, b, elsewhere]) {
        saveAuthoringMemoryProjection(scope, {
            recentMachinePaths: [{ machineId, path: `/projects/${scope.serverId}/${scope.accountId}` }],
            lastUsedProfile: 'profile',
            lastEngineSelectionsByScopeV1: {},
        });
        writeCachedMachineDoctorSnapshot({ ...scope, machineId, cachedAt: 1, snapshot: {
            capturedAt: '2026-01-01T00:00:00Z',
            server: { activeServerId: scope.serverId, serverUrl, publicServerUrl: serverUrl, webappUrl: serverUrl },
            accountId: scope.accountId,
            settings: { activeServerId: scope.serverId, servers: [], knownAccountIds: [scope.accountId] },
        } });
        expect(readCachedMachineDoctorSnapshot({ ...scope, machineId })?.snapshot.accountId).toBe(scope.accountId);
    }

    await forgetStoredLists({ homeIds: [a.serverId], accountId: a.accountId });

    expect({
        recent: loadAuthoringMemoryProjection(a)?.recentMachinePaths,
        doctor: readCachedMachineDoctorSnapshot({ ...a, machineId })?.cachedAt ?? null,
    }).toEqual({ recent: [], doctor: null });
    expect(loadAuthoringMemoryProjection(a)?.lastUsedProfile).toBe('profile');
    expect(await device.held(a)).toEqual(everything);
    expect(loadAccountSettings(a)).toEqual(originalSettings);
    expect(device.storage.getString('local-settings')).toBe('{}');
    for (const scope of [b, elsewhere]) {
        expect(loadAuthoringMemoryProjection(scope)?.recentMachinePaths).toEqual([
            { machineId, path: `/projects/${scope.serverId}/${scope.accountId}` },
        ]);
        expect(readCachedMachineDoctorSnapshot({ ...scope, machineId })?.snapshot.accountId).toBe(scope.accountId);
    }
});

describe('saved lists on a phone', () => {
    it.each(['sign-out', 'forget Home'] as const)('removes current and legacy Home covers on %s and keeps another Home', async (operation) => {
        const device = await openDevice('ios');
        await (await import('./warmCacheEncryptionKey')).prepareWarmCacheEncryptionKey();
        const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
        const { upsertServerProfileOnly } = await import('@/sync/domains/server/serverRuntime');
        const { resolveServerProfileScopeId } = await import('@/sync/domains/server/serverProfiles');
        const { createNativeAccountCoverFiles } = await import('@/sync/runtime/files/nativeCacheFileSink');
        const { forgetStoredLists, storedHomeIds } = await import('./forgetStoredAccounts');
        const profile = await upsertServerProfileOnly({ serverUrl: 'https://forgotten-home.test', name: 'Forgotten Home' });
        await setServerProfileIdentityForUrl(profile.serverUrl, 'srv_cover_replacement');
        const current = resolveServerProfileScopeId((await import('@/sync/domains/server/serverProfiles')).getServerProfileById(profile.id)!);
        const homeIds = storedHomeIds(current);
        expect(homeIds).toContain(profile.id);
        expect(current).not.toBe(profile.id);
        const scopes = [current, profile.id, elsewhere.serverId].map(serverId => ({ serverId, accountId: a.accountId }));
        const address = { artifactId: 'design', revision: '1', theme: 'light' } as const;
        const { signal } = new AbortController();
        const readers = scopes.map(scope => createNativeAccountCoverFiles(scope));
        for (const files of readers) expect(await files.write(address, 'iVBORw0KGgo=', signal)).toBeTruthy();
        if (operation === 'forget Home') await device.forgetStoredAccounts({ homeIds });
        else await forgetStoredLists({ homeIds, accountId: a.accountId });
        const results = await Promise.all(readers.map(files => files.read(address, signal)));
        expect(results.slice(0, 2)).toEqual([null, null]);
        expect(results[2]).toBeTruthy();
    });

    async function openPhoneWithLists() {
        const device = await openDevice('ios');
        await (await import('./warmCacheEncryptionKey')).prepareWarmCacheEncryptionKey();
        const lists = await import('./warmCachePersistence');
        const { MMKV } = await import('react-native-mmkv');
        const cache = new MMKV({ id: lists.WARM_CACHE_STORAGE_ID });
        cache.clearAll();
        for (const scope of [a, b]) {
            lists.saveUsageSummaryWarmCache(scope.serverId, scope.accountId, { v: 1, entries: [] });
        }
        return { ...device, MMKV, stored: () => cache.getAllKeys(), forgetStoredLists: (await import('./forgetStoredAccounts')).forgetStoredLists };
    }
    const erased = { homeIds: ['srv_a'], accountId: 'account-a' };

    it.each(['delete', 'getAllKeys'] as const)('an erasure says when the phone refused %s, and removes them when asked again', async (refusal) => {
        const phone = await openPhoneWithLists();
        expect(phone.stored()).toHaveLength(2);
        const original: (this: unknown, ...args: string[]) => unknown = phone.MMKV.prototype[refusal];
        const saved = phone.stored();
        const refused = vi.spyOn(phone.MMKV.prototype, refusal).mockImplementation(function (this: unknown, ...args: string[]) {
            const keys = refusal === 'delete' ? args : original.apply(this, args) as string[];
            if (keys.some(key => saved.includes(key))) throw new Error('storage refused');
            return original.apply(this, args) as never;
        });
        // Leaving in the ordinary way stays best effort.
        expect(() => phone.forgetStoredLists(erased)).not.toThrow();
        expect(await phone.forgetStoredAccounts(erased).then(() => 'removed', () => 'refused')).toBe('refused');
        // Everything else is gone all the same.
        expect(await phone.held(a)).toEqual(nothing);
        refused.mockRestore();
        await phone.forgetStoredAccounts(erased);
        expect(phone.stored()).toEqual([expect.stringContaining('account-b')]);
    });

    it('an erasure says when the key of the saved lists could not be read', async () => {
        const device = await openDevice('ios');
        const locked = vi.spyOn(await import('expo-secure-store'), 'getItemAsync').mockRejectedValue(new Error('keychain locked'));
        try {
            expect(await device.forgetStoredAccounts(erased).then(() => 'removed', () => 'refused')).toBe('refused');
        } finally { locked.mockRestore(); }
    });
});

it('finishes in an embedded page, which stores no lists', async () => {
    vi.stubGlobal('window', { location: { pathname: '/embed/session' }, document: {} });
    vi.stubGlobal('document', {});
    vi.resetModules();
    Object.defineProperty((await import('react-native')).Platform, 'OS', { configurable: true, value: 'web' });
    expect((await import('@/embed/isEmbedWindowContext')).isEmbedWindowContext()).toBe(true);
    const { forgetStoredAccounts } = await import('./forgetStoredAccounts');
    await expect(forgetStoredAccounts({ homeIds: ['srv_a'], accountId: 'account-a' })).resolves.toBeUndefined();
});

it('says when the browser could not remove its records, and removes them when it is asked again', async () => {
    const device = await openDevice('web');
    // The browser gives up on one removal, as it does when its disk is full.
    const refused = vi.spyOn(IDBObjectStore.prototype, 'getAllKeys').mockImplementationOnce(function (this: IDBObjectStore) {
        const request = this.count();
        this.transaction.abort();
        return request as never;
    });
    try {
        expect(await device.forgetStoredAccounts({ homeIds: ['srv_a'] }).then(() => 'removed', () => 'refused')).toBe('refused');
        expect(refused).toHaveBeenCalled();
        await device.forgetStoredAccounts({ homeIds: ['srv_a'] });
        expect(await device.held(a)).toEqual(nothing);
        expect(await device.held(elsewhere)).toEqual(everything);
    } finally { refused.mockRestore(); }
});
