import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from './tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from './tokenStorage.web.testHelpers';
import { encodeBase64 } from '@/encryption/base64';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';

const runtimeFetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/utils/system/runtimeFetch', () => ({
    runtimeFetch: (...args: unknown[]) => runtimeFetchMock(...args),
    runtimeFetchManualResponse: (...args: unknown[]) => runtimeFetchMock(...args),
}));

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('refresh_stored_credentials');

const { TokenStorage } = await import('./tokenStorage');
const { refreshStoredCredentialsForServer, renewRefusedHomeSignIn, tokenExpiresSoon } = await import('./refreshStoredCredentials');
await import('@/auth/flows/getToken');

const token = (expirySeconds: number, nonce: string) =>
    `e30.${Buffer.from(JSON.stringify({ sub: 'account-1', exp: expirySeconds, nonce })).toString('base64url')}.sig`;

const asPasswordSignIn = (signed: string) => {
    const claims = JSON.parse(Buffer.from(signed.split('.')[1]!, 'base64url').toString());
    claims.provenance = { v: 2, kind: 'account', authority: 'present_user',
        evidence: [{ kind: 'home_method', methodId: 'email_password' }] };
    return `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
};

describe('refreshStoredCredentialsForServer', () => {
    it('treats a current signed bearer without expiry as due for silent renewal', () => {
        const signed = createAccountTokenForTests('account-1', {
            currentAccount: true, signInId: 'sign-in-1', expiresAtSeconds: null,
        });
        expect(tokenExpiresSoon(signed)).toBe(true);
    });
    let restoreStorage: () => void;
    let restoreLocks: () => void;

    beforeEach(() => {
        restoreStorage = installLocalStorageMock().restore;
        restoreLocks = installWebLockManagerMock().restore;
        runtimeFetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        runtimeFetchMock.mockReset();
        restoreStorage();
        restoreLocks();
    });

    it('reissues a current pre-sign-in bearer on first use', async () => {
        const serverUrl = 'https://refresh-legacy-app.test';
        const serverId = 'srv_refresh_legacy_app';
        const old = { token: token(Math.floor(Date.now() / 1000) + 3600, 'legacy') };
        const nextToken = token(Math.floor(Date.now() / 1000) + 24 * 60 * 60, 'reissued');
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, old)).toBe(true);
        const request = vi.fn(async (_path: string, init: RequestInit) => {
            expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${old.token}`);
            return Response.json({ token: nextToken, refreshCredential: 'hpr1.signin.first' });
        });
        await expect(refreshStoredCredentialsForServer({ serverUrl, serverId, credentials: old, request })).resolves.toEqual(old);
        expect(request).not.toHaveBeenCalled();
        const result = await refreshStoredCredentialsForServer({ serverUrl, serverId, credentials: old, bootstrap: true, request });
        expect(request).toHaveBeenCalledOnce();
        expect(result).toEqual({ ...old, token: nextToken, refreshCredential: 'hpr1.signin.first' });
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

    it.each([
        { name: 'renews a signed bearer after 45 days', oldAgeDays: 45, force: false },
        { name: 'renews a signed bearer after a 401', oldAgeDays: -1, force: true },
        { name: 'renews a password sign-in by key after 45 days when it never got a refresh credential', oldAgeDays: 45, force: false, password: true },
        { name: 'leaves a released bearer for admitted exchange during eager renewal', oldAgeDays: null, force: false },
        { name: 'renews a refused released bearer by key', oldAgeDays: null, force: true },
        { name: 'keeps a refused released bearer when the Home also refuses the key renewal', oldAgeDays: null, force: true, refused: true },
    ])('$name', async ({ oldAgeDays, force, password, refused }) => {
        const serverUrl = 'https://refresh-keyed-app.test';
        const serverId = 'srv_refresh_keyed_app';
        const secret = new Uint8Array(32).fill(11);
        const now = Math.floor(Date.now() / 1000);
        const signIn = { currentAccount: true, signInId: 'keyed-sign-in' };
        const oldToken = createAccountTokenForTests('account-1', oldAgeDays === null
            ? { expiresAtSeconds: null }
            : { ...signIn, expiresAtSeconds: now - oldAgeDays * 24 * 60 * 60 });
        const old = { token: password ? asPasswordSignIn(oldToken) : oldToken, secret: encodeBase64(secret) };
        const nextToken = createAccountTokenForTests('account-1', {
            ...signIn, expiresAtSeconds: now + 30 * 24 * 60 * 60,
        });
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, old)).toBe(true);
        const paths: string[] = [];
        runtimeFetchMock.mockImplementation(async (input: string) => {
            const path = new URL(String(input)).pathname;
            paths.push(path);
            if (refused && path === '/v1/auth') return new Response(JSON.stringify({ error: 'Invalid token' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
            const body = path === '/v1/features'
                ? createRootLayoutFeaturesResponse({ capabilities: { auth: { methods: [], keyChallenge: { v2: true },
                    signup: { methods: [] }, login: { methods: [], requiredProviders: [] },
                    recovery: { providerReset: { providers: [] } }, ui: { autoRedirect: { enabled: false, providerId: null } },
                    providers: {}, misconfig: [] }, serverIdentity: { serverIdentityId: serverId } } })
                : path === '/v1/auth/challenge'
                    ? { challengeId: 'challenge-keyed-renew', nonce: 'nonce-keyed-renew',
                        issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                        audience: { origin: serverUrl, serverIdentityId: serverId } }
                    : { success: true, token: nextToken };
            return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
        });
        const waitsForExchange = oldAgeDays === null && !force;
        const expected = waitsForExchange || refused ? old : { ...old, token: nextToken };
        if (refused) expect(await renewRefusedHomeSignIn({ serverUrl, serverId, token: old.token })).toEqual({ kind: 'refused', retainCredentials: true });
        else expect(await refreshStoredCredentialsForServer({ serverUrl, serverId, credentials: old, force })).toEqual(expected);
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual(expected);
        expect(paths).toEqual(waitsForExchange ? [] : ['/v1/features', '/v1/auth/challenge', '/v1/auth']);
    });
});
