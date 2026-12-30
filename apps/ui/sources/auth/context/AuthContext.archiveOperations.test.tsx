import { existsSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import * as SecureStore from 'expo-secure-store';
import { createDeferred, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';

vi.mock('expo-file-system', async () => (await import('@/dev/testkit/mocks/expoCoverFileSystem')).createExpoCoverFileSystemBoundary());

// Install genuine HTTP/Socket boundaries before collecting the immutable real owners.
await initializeAuthRouteRuntimeForTests();
const { AuthProvider, getCurrentAuth, setCurrentAuth } = await import('./AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { upsertServerProfile, setServerProfileIdentityForUrl, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const storage = getStorage();

function buildTokenWithSub(sub: string): string {
    return `hdr.${Buffer.from(JSON.stringify({ sub })).toString('base64')}.sig`;
}

async function prepareHomes(previousToken = buildTokenWithSub('account-a')) {
    const homes = [];
    for (const name of ['a', 'b']) {
        const profile = await upsertServerProfile({ serverUrl: `https://home-${name}.example.test`, name: `Home ${name}` });
        const serverId = `srv_archive_home_${name}`;
        await setServerProfileIdentityForUrl(profile.serverUrl, serverId);
        homes.push({ serverId, serverUrl: profile.serverUrl });
    }
    const [homeA, homeB] = homes;
    if (!homeA || !homeB) throw new Error('Expected both Home fixtures');
    const credentialsA = { token: previousToken };
    const credentialsB = { token: buildTokenWithSub('account-b') };
    await TokenStorage.setCredentialsForServerUrl(homeA.serverUrl, homeA, credentialsA);
    await TokenStorage.setCredentialsForServerUrl(homeB.serverUrl, homeB, credentialsB);
    storage.getState().beginSessionArchive({ serverId: homeA.serverId, sessionId: 'session' });
    storage.getState().beginSessionArchive({ serverId: homeB.serverId, sessionId: 'session' });
    const archivesA = storage.getState().sessionArchiveOperations[homeA.serverId];
    const archivesB = storage.getState().sessionArchiveOperations[homeB.serverId];
    if (!archivesA || !archivesB) throw new Error('Expected pending archives on both Homes');
    return { homeA, homeB, credentialsA, credentialsB, archivesA, archivesB };
}

describe('AuthContext archive operation retirement', () => {
    beforeEach(async () => {
        await disconnectActiveServerConnection();
        storage.setState(storage.getInitialState(), true);
        setCurrentAuth(null);
    });

    afterEach(async () => {
        await standardCleanup();
        await disconnectActiveServerConnection();
        vi.restoreAllMocks();
        setCurrentAuth(null);
    });

    it.each([
        { accountId: 'account-a', previousKind: 'valid', previousToken: buildTokenWithSub('account-a'), replacesAccount: false, urlOnly: false },
        { accountId: 'account-new', previousKind: 'valid', previousToken: buildTokenWithSub('account-a'), replacesAccount: true, urlOnly: true },
        { accountId: 'account-new', previousKind: 'malformed', previousToken: 'malformed-previous-token', replacesAccount: true, urlOnly: false },
    ])('retires only the replaced Home archive operations (account=$accountId, previous=$previousKind)', async ({ accountId, previousToken, replacesAccount, urlOnly }) => {
        const { homeA, homeB, credentialsB, archivesA, archivesB } = await prepareHomes(previousToken);
        await setActiveServerId(homeB.serverId);
        const screen = await renderScreen(<AuthProvider initialCredentials={credentialsB}><></></AuthProvider>);
        try {
            await act(async () => {
                await getCurrentAuth()!.loginWithCredentials({ token: buildTokenWithSub(accountId).replace(/sig$/, 'refreshed') }, {
                    target: urlOnly ? { serverUrl: homeA.serverUrl } : homeA,
                });
            });
            expect(storage.getState().sessionArchiveOperations[homeA.serverId]).toBe(replacesAccount ? undefined : archivesA);
            expect(storage.getState().sessionArchiveOperations[homeB.serverId]).toBe(archivesB);
            expect(getCurrentAuth()?.credentials).toEqual(credentialsB);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['focused-home', 'all-credentials'] as const)('retires archive operations only for the Homes forgotten by %s logout', async (scope) => {
        const { homeA, homeB, credentialsA, archivesB } = await prepareHomes();
        await setActiveServerId(homeA.serverId);
        const screen = await renderScreen(<AuthProvider initialCredentials={credentialsA}><></></AuthProvider>);
        try {
            await act(async () => { await getCurrentAuth()!.logout({ scope }); });
            expect(storage.getState().sessionArchiveOperations[homeA.serverId]).toBeUndefined();
            expect(storage.getState().sessionArchiveOperations[homeB.serverId]).toBe(scope === 'all-credentials' ? undefined : archivesB);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['focused-home', 'all-credentials'] as const)('removes private native cover files after %s logout before Sync connects', async (scope) => {
        const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...originalPlatform, value: 'ios' });
        try {
            const { homeA, homeB, credentialsA, credentialsB } = await prepareHomes();
            await setActiveServerId(homeA.serverId);
            const screen = await renderScreen(<AuthProvider initialCredentials={credentialsA}><></></AuthProvider>);
            try {
                const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
                expect(getActiveServerAccountScope()).toBeNull();
                const { createNativeAccountCoverFiles } = await import('@/sync/runtime/files/nativeCacheFileSink');
                const address = { artifactId: 'private-design', revision: '1', theme: 'light' } as const;
                const signal = new AbortController().signal;
                const png = 'iVBORw0KGgo=';
                const { Paths } = await import('expo-file-system');
                const { serverAccountScopeKeySuffix } = await import('@/sync/domains/scope/serverAccountScope');
                const { storedHomeIds } = await import('@/sync/domains/state/forgetStoredAccounts');
                await (await import('@/sync/domains/state/warmCacheEncryptionKey')).prepareWarmCacheEncryptionKey();
                const aScopes = storedHomeIds(homeA.serverId).map(serverId => ({ serverId, accountId: 'account-a' }));
                expect(aScopes.length).toBeGreaterThan(1);
                const bScope = { serverId: homeB.serverId, accountId: 'account-b' };
                const fileFolder = (account: typeof bScope) =>
                    join(String(Paths.cache), 'happier-artifact-covers', encodeURIComponent(serverAccountScopeKeySuffix(account)));
                for (const account of [...aScopes, bScope]) {
                    await createNativeAccountCoverFiles(account).write(address, png, signal);
                    expect(existsSync(fileFolder(account))).toBe(true);
                }

                await act(async () => { await expect(getCurrentAuth()!.logout({ scope, localOnly: true })).resolves.toMatchObject({ kind: 'completed' }); });

                expect(aScopes.map(account => existsSync(fileFolder(account)))).not.toContain(true);
                expect(existsSync(fileFolder(bScope))).toBe(scope === 'focused-home');
                expect(await TokenStorage.getCredentialsForServerUrl(homeB.serverUrl, homeB))
                    .toEqual(scope === 'focused-home' ? credentialsB : null);
            } finally {
                await screen.unmount();
            }
        } finally {
            Object.defineProperty(Platform, 'OS', originalPlatform);
        }
    });

    it('retries native cover removal when the device refuses a file during sign-out everywhere', async () => {
        const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...descriptor, value: 'ios' });
        try {
            const { homeA, credentialsA } = await prepareHomes();
            await setActiveServerId(homeA.serverId);
            const { createNativeAccountCoverFiles } = await import('@/sync/runtime/files/nativeCacheFileSink');
            const { Directory } = await import('expo-file-system');
            const { Modal } = await import('@/modal');
            const account = { serverId: homeA.serverId, accountId: 'account-a' };
            const { serverAccountScopeKeySuffix } = await import('@/sync/domains/scope/serverAccountScope');
            const folder = encodeURIComponent(serverAccountScopeKeySuffix(account));
            const signal = new AbortController().signal;
            const address = { artifactId: 'retry-cover', revision: '1', theme: 'light' } as const;
            await (await import('@/sync/domains/state/warmCacheEncryptionKey')).prepareWarmCacheEncryptionKey();
            const files = createNativeAccountCoverFiles(account);
            await files.write(address, 'iVBORw0KGgo=', signal);
            expect(await files.read(address, signal)).toBeTruthy();

            const remove = Directory.prototype.delete;
            let refused = false;
            vi.spyOn(Directory.prototype, 'delete').mockImplementation(function (this: InstanceType<typeof Directory>) {
                if (this.name === folder && !refused) {
                    refused = true;
                    throw new Error('device refused removal');
                }
                remove.call(this);
            });
            const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(true);
            const screen = await renderScreen(<AuthProvider initialCredentials={credentialsA}><></></AuthProvider>);
            try {
                await act(async () => { await expect(getCurrentAuth()!.logout({ scope: 'all-credentials', localOnly: true })).resolves.toMatchObject({ kind: 'completed' }); });
                await vi.waitFor(async () => expect(await files.read(address, signal)).toBeNull());
                expect(refused).toBe(true);
                expect(confirm).toHaveBeenCalledOnce();
            } finally {
                await screen.unmount();
            }
        } finally {
            Object.defineProperty(Platform, 'OS', descriptor);
        }
    });

    it('offers the removal again after a sign-out everywhere, and spares an Account that signed in meanwhile', async () => {
        const { homeA, homeB, credentialsA, credentialsB } = await prepareHomes();
        await setActiveServerId(homeA.serverId);
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const { loadAccountSettings, saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const stored = await import('@/sync/domains/state/forgetStoredAccounts');
        const { Modal } = await import('@/modal');
        const [a, b] = [{ serverId: homeA.serverId, accountId: 'account-a' }, { serverId: homeB.serverId, accountId: 'account-b' }];
        // The browser refuses its database once.
        const forget = vi.spyOn(stored, 'forgetStoredAccounts').mockRejectedValueOnce(new Error('QuotaExceededError'));
        const confirm = vi.spyOn(Modal, 'confirm').mockImplementationOnce(async () => {
            // Another tab signs in at Home B while the question is open.
            await TokenStorage.setCredentialsForServerUrl(homeB.serverUrl, homeB, credentialsB);
            saveAccountSettings(b, settingsParse({ wrapChatCodeBlocks: true }), 4);
            return true;
        });
        const screen = await renderScreen(<AuthProvider initialCredentials={credentialsA}><></></AuthProvider>);
        try {
            saveAccountSettings(a, settingsParse({ wrapChatCodeBlocks: true }), 3);
            await act(async () => { await expect(getCurrentAuth()!.logout({ scope: 'all-credentials' })).resolves.toMatchObject({ kind: 'completed' }); });
            await vi.waitFor(() => expect(loadAccountSettings(a).version).toBeNull());
            expect(confirm).toHaveBeenCalledOnce();
            expect(forget).toHaveBeenCalledTimes(2);
            expect(loadAccountSettings(b).version).toBe(4);
        } finally { await screen.unmount(); }
    });

    it.each([['focused-home', true], ['all-credentials', false]] as const)('after a %s logout this device still holds the saved settings: %s', async (scope, kept) => {
        const { homeA, homeB, credentialsA } = await prepareHomes();
        await setActiveServerId(homeA.serverId);
        const { createAccountSettingsScope } = await import('@/sync/domains/settings/scope/accountSettingsScope');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const { loadAccountSettings, loadPendingAccountSettings, saveAccountSettings, savePendingAccountSettings } =
            await import('@/sync/domains/state/accountSettingsPersistence');
        const { lastSignInMethodState } = await import('@/sync/domains/state/onboardingUiState');
        const { loadSessionListWarmCacheEntries, saveSessionListWarmCacheEntries } = await import('@/sync/domains/state/warmCachePersistence');
        const { buildSessionListCacheEntryFromRenderable } = await import('@/sync/domains/state/warmCacheAdapters');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const savedSession = buildSessionListCacheEntryFromRenderable(buildSessionListRenderableFromSession(createSessionFixture({ id: `session-${scope}` })));
        const savedSessions = (account: { serverId: string; accountId: string }) => Object.keys(loadSessionListWarmCacheEntries(account.serverId, account.accountId));
        const scopes = [createAccountSettingsScope(homeA.serverId, 'account-a')!, createAccountSettingsScope(homeB.serverId, 'account-b')!];
        const screen = await renderScreen(<AuthProvider initialCredentials={credentialsA}><></></AuthProvider>);
        try {
            for (const account of scopes) {
                saveSessionListWarmCacheEntries(account.serverId, account.accountId, { [`session-${scope}`]: savedSession });
                expect(savedSessions(account)).toEqual([`session-${scope}`]);
                saveAccountSettings(account, settingsParse({ wrapChatCodeBlocks: true }), 3);
                savePendingAccountSettings(account, { wrapChatCodeBlocks: true });
            }
            lastSignInMethodState.set('method', 'email_password');
            await act(async () => { await getCurrentAuth()!.logout({ scope }); });
            expect(lastSignInMethodState.read('method') ?? null).toBe(kept ? 'email_password' : null);
            // The list of Sessions goes with the sign-in; the other Home keeps its own while that one stays signed in.
            expect(scopes.map(savedSessions)).toEqual([[], kept ? [`session-${scope}`] : []]);
            for (const account of scopes) {
                expect(loadAccountSettings(account).version).toBe(kept ? 3 : null);
                expect(loadPendingAccountSettings(account)).toEqual(kept ? { wrapChatCodeBlocks: true } : {});
            }
        } finally { await screen.unmount(); }
    });

    it('keeps login persistence and archive retirement on the initiating Home when focus changes during a credential guard read', async () => {
        const { homeA, homeB, credentialsA, credentialsB, archivesB } = await prepareHomes();
        await setActiveServerId(homeA.serverId);
        const screen = await renderScreen(<AuthProvider initialCredentials={credentialsA}><></></AuthProvider>);
        const readGate = createDeferred<void>();
        const readSecureStore = SecureStore.getItemAsync;
        let held = false;
        // Native credentials may already be cached. Delay the first-key custody
        // storage read instead, before any credential persistence can occur.
        vi.spyOn(SecureStore, 'getItemAsync').mockImplementation(async (key) => {
            const raw = await readSecureStore(key);
            if (!held && key.includes('pending_external_auth')) {
                held = true;
                await readGate.promise;
            }
            return raw;
        });
        const newCredentials = { token: buildTokenWithSub('account-new') };
        let login: Promise<unknown> | undefined;
        try {
            await act(async () => {
                login = getCurrentAuth()!.loginWithCredentials(newCredentials);
                void login.catch(() => undefined);
                await vi.waitFor(() => expect(held).toBe(true));
                await setActiveServerId(homeB.serverId);
                readGate.resolve();
                await login;
            });
            expect(await TokenStorage.getCredentialsForServerUrl(homeA.serverUrl, homeA)).toEqual(newCredentials);
            expect(await TokenStorage.getCredentialsForServerUrl(homeB.serverUrl, homeB)).toEqual(credentialsB);
            expect(storage.getState().sessionArchiveOperations[homeA.serverId]).toBeUndefined();
            expect(storage.getState().sessionArchiveOperations[homeB.serverId]).toBe(archivesB);
            // Focus restoration is asynchronous; this hidden Home must never
            // publish its newly persisted bearer into that other Home's bridge.
            expect(getCurrentAuth()?.credentials).not.toEqual(newCredentials);
        } finally {
            readGate.resolve();
            await act(async () => { await login?.catch(() => undefined); });
            await screen.unmount();
        }
    });

    it('preserves the original secure-store failure when offering the recovery key throws', async () => {
        const { homeA, homeB, credentialsB } = await prepareHomes();
        await setActiveServerId(homeB.serverId);
        const { completeHomeCredentialAuthentication } = await import('@/components/account/auth/completeHomeCredentialAuthentication');
        const { SecretKeyBackupModal } = await import('@/components/account/SecretKeyBackupModal');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { Modal } = await import('@/modal');
        const screen = await renderScreen(<AuthProvider initialCredentials={credentialsB}><></></AuthProvider>);
        const auth = getCurrentAuth()!;
        const recoverySecret = new Uint8Array(32).fill(42);
        const credentials = { token: buildTokenWithSub('account-new'), secret: encodeBase64(recoverySecret, 'base64url') };
        const completed = vi.fn();
        let original: unknown;
        let keyWasUsable = false;
        let presentedSecret: Uint8Array | undefined;
        vi.spyOn(SecureStore, 'setItemAsync').mockRejectedValue(new Error('Native credential write failed'));
        vi.spyOn(Modal, 'show').mockImplementationOnce((modal) => {
            if (modal.component === SecretKeyBackupModal && modal.props?.secret instanceof Uint8Array) {
                presentedSecret = modal.props.secret;
                keyWasUsable = encodeBase64(presentedSecret, 'base64url') === credentials.secret;
            }
            throw new Error('Dialog host unavailable');
        });
        try {
            await act(async () => {
                const failure = await completeHomeCredentialAuthentication({
                    target: homeA, signInMethodId: 'mtls',
                    outcome: { credentials, recoverySecret },
                    loginWithCredentials: async (...args) => {
                        try {
                            return await auth.loginWithCredentials(...args);
                        } catch (error) {
                            original = error;
                            throw error;
                        }
                    },
                    onCompleted: completed,
                }).catch((error: unknown) => error);
                expect(original).toMatchObject({ message: 'Failed to save credentials' });
                expect(failure).toBe(original);
                expect(keyWasUsable).toBe(true);
                expect(presentedSecret?.every((byte) => byte === 0)).toBe(true);
                expect(recoverySecret.every((byte) => byte === 0)).toBe(true);
                expect(completed).not.toHaveBeenCalled();
            });
        } finally {
            await screen.unmount();
        }
    });

    it('preserves archive operations when the credential write fails', async () => {
        const { homeA, homeB, credentialsB, archivesA, archivesB } = await prepareHomes();
        await setActiveServerId(homeB.serverId);
        const screen = await renderScreen(<AuthProvider initialCredentials={credentialsB}><></></AuthProvider>);
        vi.spyOn(SecureStore, 'setItemAsync').mockRejectedValue(new Error('Native credential write failed'));
        try {
            await act(async () => {
                await expect(getCurrentAuth()!.loginWithCredentials({ token: buildTokenWithSub('account-new') }, { target: homeA })).rejects.toThrow();
            });
            expect(storage.getState().sessionArchiveOperations[homeA.serverId]).toBe(archivesA);
            expect(storage.getState().sessionArchiveOperations[homeB.serverId]).toBe(archivesB);
        } finally {
            await screen.unmount();
        }
    });
});
