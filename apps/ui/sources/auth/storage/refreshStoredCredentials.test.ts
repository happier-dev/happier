import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from './tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from './tokenStorage.web.testHelpers';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('refresh_stored_credentials');

const { TokenStorage } = await import('./tokenStorage');
const { refreshStoredCredentialsForServer } = await import('./refreshStoredCredentials');

const token = (expirySeconds: number, nonce: string) =>
    `e30.${Buffer.from(JSON.stringify({ sub: 'account-1', exp: expirySeconds, nonce })).toString('base64url')}.sig`;

describe('refreshStoredCredentialsForServer', () => {
    let restoreStorage: () => void;
    let restoreLocks: () => void;

    beforeEach(() => {
        restoreStorage = installLocalStorageMock().restore;
        restoreLocks = installWebLockManagerMock().restore;
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        restoreStorage();
        restoreLocks();
    });

    it('silently renews a paired app opened after 45 days and preserves its Home custody', async () => {
        const serverUrl = 'https://refresh-app.test';
        const serverId = 'srv_refresh_app';
        const old = { token: token(Math.floor(Date.now() / 1000) - 45 * 24 * 60 * 60, 'old'),
            refreshCredential: 'hpr1.signin.old-secret',
            encryption: { publicKey: 'public', machineKey: 'machine' } };
        const nextToken = token(Math.floor(Date.now() / 1000) + 24 * 60 * 60, 'next');
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, old)).toBe(true);
        const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
            expect(init?.headers).toBeDefined();
            expect(JSON.parse(String(init?.body))).toEqual({ refreshCredential: old.refreshCredential });
            return new Response(JSON.stringify({ token: nextToken, refreshCredential: 'hpr1.signin.new-secret' }),
                { status: 200, headers: { 'Content-Type': 'application/json' } });
        });
        vi.stubGlobal('fetch', fetch);
        const renewed = await refreshStoredCredentialsForServer({ serverUrl, serverId, credentials: old });
        expect(renewed).toEqual({ ...old, token: nextToken, refreshCredential: 'hpr1.signin.new-secret' });
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual(renewed);
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});
