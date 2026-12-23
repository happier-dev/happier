import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import {
    installLocalStorageMock,
    installWebLockManagerMock,
    type LocalStorageMockHandle,
} from '@/auth/storage/tokenStorage.web.testHelpers';

// Browser-origin device-local storage is the Home credential custody boundary on
// web. A throwing `getItem` (a storage SecurityError) stands in for every
// secure-storage read failure: a locked keychain, a Desktop custody error.
// TokenStorage, the Home profile registry and the resolver stay real.
installTokenStorageWebPlatformMocks();

const captureExceptionIfEnabled = vi.hoisted(() => vi.fn());

vi.mock('@/utils/system/sentry', async (importOriginal) => ({
    ...(await (importOriginal as () => Promise<typeof import('@/utils/system/sentry')>)()),
    captureExceptionIfEnabled,
}));

// Load the real owners during collection, after the platform boundary mocks are
// registered; their cold transform is not the contract under test.
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
const { readHomeAccountDepartures, subscribeHomeCredentialChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
// Match a boot where another Home consumer observes the vault before scope readers are loaded.
readHomeAccountDepartures(undefined);
const {
    resolveServerCredentialAccountScope,
    readBoundServerCredentials,
    captureServerCredentialAccountScopeLifetime,
    readServerCredentialPresentationAccountId,
} = await import('./serverCredentialAccountScope');

describe('resolveServerCredentialAccountScope', () => {
    let localStorage: LocalStorageMockHandle | null = null;
    let restoreWebLocks: (() => void) | null = null;

    beforeAll(() => {
        restoreWebLocks = installWebLockManagerMock().restore;
    });

    beforeEach(() => {
        // The shared setup re-stubs `localStorage` before every test, so the
        // failing boundary is installed per test, after it.
        localStorage = installLocalStorageMock();
        captureExceptionIfEnabled.mockClear();
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
        localStorage?.restore();
        localStorage = null;
    });

    afterAll(() => {
        restoreWebLocks?.();
        restoreWebLocks = null;
    });

    it('reads a Home credential once for every concurrent reader of that Home', async () => {
        const home = await upsertServerProfile({ name: 'Concurrent readers', serverUrl: 'https://concurrent-credential.test' });
        const token = `e30.${Buffer.from(JSON.stringify({ sub: 'concurrent' })).toString('base64url')}.signature`;
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token });
        const read = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl');
        // A settings screen mounts one credential reader per setting; each must not pay its own storage read.
        const readers = await Promise.all(Array.from({ length: 39 }, () => resolveServerCredentialAccountScope(home.id)));
        expect(read).toHaveBeenCalledTimes(1);
        expect(readers.map((reader) => (reader.kind === 'bound' ? reader.scope.accountId : reader.kind))).toEqual(
            Array.from({ length: 39 }, () => 'concurrent'),
        );
        // Only an in-flight read is shared; a later reader always reads storage again.
        await resolveServerCredentialAccountScope(home.id);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it.each(['a replacement', 'retained renewal', 'another Home change'] as const)(
        'settles a shared credential read around %s without another vault read', async change => {
            const home = await upsertServerProfile({ name: 'Changed credential', serverUrl: 'https://changed-credential.test' });
            const other = await upsertServerProfile({ name: 'Other credential', serverUrl: 'https://another-credential.test' });
            const original = createAccountTokenForTests('original', { currentAccount: true, signInId: 'original-sign-in' });
            const successor = change === 'a replacement'
                ? createAccountTokenForTests('replacement', { currentAccount: true, signInId: 'replacement-sign-in' })
                : createAccountTokenForTests('original', {
                    currentAccount: true, signInId: 'original-sign-in',
                    expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 60,
                });
            await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: original });
            const started = createDeferred<void>();
            const release = createDeferred<void>();
            const getCredentials = TokenStorage.getCredentialsForServerUrl;
            const read = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementationOnce(async (...args) => {
                const credentials = await getCredentials(...args);
                started.resolve();
                await release.promise;
                return credentials;
            });
            const before = resolveServerCredentialAccountScope(home.id);
            try {
                await started.promise;
                const written = change === 'another Home change' ? other : home;
                expect(await TokenStorage.setCredentialsForServerUrl(written.serverUrl, { serverId: written.id }, { token: successor })).toBe(true);
                const after = resolveServerCredentialAccountScope(home.id);
                release.resolve();
                await expect(after).resolves.toMatchObject({
                    kind: 'bound', scope: { accountId: change === 'a replacement' ? 'replacement' : 'original' },
                });
                const settled = await before;
                if (change === 'a replacement') {
                    expect(settled).toEqual({ kind: 'unavailable' });
                } else {
                    if (settled.kind !== 'bound') throw new Error('Expected the original Account');
                    expect(readBoundServerCredentials(settled)?.token).toBe(change === 'retained renewal' ? successor : original);
                }
                // The canonical event supplies the successor while the old storage response is still held.
                expect(read).toHaveBeenCalledOnce();
            } finally {
                release.resolve();
                await before;
            }
        });

    it('retains one exact credential lifetime between readers and retires it on a hidden credential replacement', async () => {
        const home = await upsertServerProfile({ name: 'Retained Account', serverUrl: 'https://retained-credential.test' });
        const token = (subject: string) => `e30.${Buffer.from(JSON.stringify({ sub: subject })).toString('base64url')}.signature`;
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: token('original') });
        const first = await resolveServerCredentialAccountScope(home.id);
        if (first.kind !== 'bound') throw new Error('Expected original credential');
        const lifetime = captureServerCredentialAccountScopeLifetime(first);
        const retire = vi.fn();
        lifetime.onRetire(retire);
        const nextReader = await resolveServerCredentialAccountScope(home.id);
        if (nextReader.kind !== 'bound') throw new Error('Expected retained credential');
        expect(captureServerCredentialAccountScopeLifetime(nextReader)).toBe(lifetime);
        expect(lifetime.isCurrent()).toBe(true);
        expect(readServerCredentialPresentationAccountId(home.id, undefined)).toBe('original');
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: token('replacement') });
        expect(lifetime.isCurrent()).toBe(false);
        expect(retire).toHaveBeenCalledTimes(1);
        expect(readServerCredentialPresentationAccountId(home.id, undefined)).toBeUndefined();
        const replacement = await resolveServerCredentialAccountScope(home.id);
        if (replacement.kind !== 'bound') throw new Error('Expected replacement credential');
        const replaced = captureServerCredentialAccountScopeLifetime(replacement);
        expect(replaced).not.toBe(lifetime);
        expect(replaced.scope.accountId).toBe('replacement');
        expect(readServerCredentialPresentationAccountId(home.id, undefined)).toBe('replacement');
        await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
        expect(replaced.isCurrent()).toBe(false);
        expect(readServerCredentialPresentationAccountId(home.id, undefined)).toBeUndefined();
    });

    it('keeps the Account lifetime when a reader still holds the 0.2 sign-in that was just exchanged', async () => {
        const home = await upsertServerProfile({ name: 'Exchanged sign-in', serverUrl: 'https://exchanged-credential.test' });
        const legacy = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'upgraded' })).toString('base64url')}.signature`,
            secret: Buffer.alloc(32, 7).toString('base64url') };
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, legacy);
        const bound = await resolveServerCredentialAccountScope(home.id);
        if (bound.kind !== 'bound') throw new Error('Expected the 0.2 credential');
        const lifetime = captureServerCredentialAccountScopeLifetime(bound);

        const signed = createAccountTokenForTests('upgraded', { currentAccount: true, signInId: 'upgraded-sign-in' });
        expect(await TokenStorage.commitHomeKeyChallengeRenewal(home.serverUrl, { serverId: home.id }, legacy, signed)).toBe(true);
        expect(lifetime.isCurrent()).toBe(true);

        // A request prepared before the exchange names the Account by its old credential.
        const stale = captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope: bound.scope, credentialKey: bound.credentialKey });
        expect(stale).toBe(lifetime);
        expect(lifetime.isCurrent()).toBe(true);
    });

    it('shares the vault read opened by the typed observer of a local credential write', async () => {
        const home = await upsertServerProfile({ name: 'Credential observer', serverUrl: 'https://credential-observer.test' });
        const original = createAccountTokenForTests('original', { currentAccount: true, signInId: 'original' });
        const successor = createAccountTokenForTests('successor', { currentAccount: true, signInId: 'successor' });
        expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: original })).toBe(true);
        const readStarted = createDeferred<void>();
        const releaseVault = createDeferred<void>();
        const getCredentials = TokenStorage.getCredentialsForServerUrl;
        const read = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementationOnce(async (...args) => {
            const captured = await getCredentials(...args);
            readStarted.resolve();
            await releaseVault.promise;
            return captured;
        });
        const openedByNotice: ReturnType<typeof resolveServerCredentialAccountScope>[] = [];
        const stop = subscribeHomeCredentialChange((event, { accountLeft }) => {
            if (event.serverId === home.id && accountLeft) openedByNotice.push(resolveServerCredentialAccountScope(home.id));
        });
        try {
            expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: successor })).toBe(true);
            expect(openedByNotice).toHaveLength(1);
            await readStarted.promise;
            const anotherReader = resolveServerCredentialAccountScope(home.id);
            releaseVault.resolve();
            for (const resolved of await Promise.all([...openedByNotice, anotherReader])) {
                expect(resolved).toMatchObject({ kind: 'bound', scope: { accountId: 'successor' } });
            }
            expect(read).toHaveBeenCalledOnce();
        } finally {
            releaseVault.resolve();
            stop();
        }
    });

    it('retains the replacement when a delivered credential resolution is captured after departure', async () => {
        const home = await upsertServerProfile({ name: 'Deferred credential handoff', serverUrl: 'https://credential-handoff.test' });
        const original = createAccountTokenForTests('original', { currentAccount: true, signInId: 'original' });
        const replacement = createAccountTokenForTests('replacement', { currentAccount: true, signInId: 'replacement' });
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: original });
        const delivered = await resolveServerCredentialAccountScope(home.id);
        if (delivered.kind !== 'bound') throw new Error('Expected the original credential resolution');
        expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: replacement })).toBe(true);
        const current = await resolveServerCredentialAccountScope(home.id);
        if (current.kind !== 'bound') throw new Error('Expected the replacement credential resolution');
        const replacementLifetime = captureServerCredentialAccountScopeLifetime(current);

        expect(captureServerCredentialAccountScopeLifetime(delivered).isCurrent()).toBe(false);
        expect(readBoundServerCredentials(delivered)).toBeUndefined();
        expect(readServerCredentialPresentationAccountId(home.id, undefined)).toBe('replacement');
        expect(replacementLifetime.isCurrent()).toBe(true);
    });

    it('reports an unreadable credential store as unavailable, never as a sign-out', async () => {
        const home = await upsertServerProfile({
            name: 'Unreadable credential Home',
            serverUrl: 'https://unreadable-credential-home.example.test',
        });

        // A readable store with nothing in it is a confirmed absence.
        await expect(resolveServerCredentialAccountScope(home.id)).resolves.toEqual({ kind: 'signed_out' });
        expect(captureExceptionIfEnabled).not.toHaveBeenCalled();

        const storageFailure = new Error('The operation is insecure.');
        const store = localStorage!.store;
        localStorage!.getItemMock.mockImplementation((key: string) => {
            if (key.includes('auth_credentials')) throw storageFailure;
            return store.get(key) ?? null;
        });

        await expect(resolveServerCredentialAccountScope(home.id)).resolves.toEqual({ kind: 'unavailable' });
        expect(captureExceptionIfEnabled).toHaveBeenCalledTimes(1);
        expect(captureExceptionIfEnabled).toHaveBeenCalledWith(storageFailure, {
            tags: { operation: 'resolve_server_credential_account_scope' },
            extra: { serverId: home.id },
        });

        // Readers that did not ask to see storage failures keep their tolerant
        // contract, so boot and request paths are unchanged by this distinction.
        await expect(TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id }))
            .resolves.toBeNull();
        expect(captureExceptionIfEnabled).toHaveBeenCalledTimes(1);
    });

    it('reports one persistent storage failure once per Home, and again after the store recovers', async () => {
        const home = await upsertServerProfile({
            name: 'Persistently unreadable Home',
            serverUrl: 'https://persistently-unreadable-home.example.test',
        });
        const store = localStorage!.store;
        const failing = (key: string) => {
            if (key.includes('auth_credentials')) throw new Error('The operation is insecure.');
            return store.get(key) ?? null;
        };
        localStorage!.getItemMock.mockImplementation(failing);

        // Every mounted consumer and every profile refresh resolves again.
        await expect(resolveServerCredentialAccountScope(home.id)).resolves.toEqual({ kind: 'unavailable' });
        await expect(resolveServerCredentialAccountScope(home.id)).resolves.toEqual({ kind: 'unavailable' });
        await expect(resolveServerCredentialAccountScope(home.id)).resolves.toEqual({ kind: 'unavailable' });
        expect(captureExceptionIfEnabled).toHaveBeenCalledTimes(1);

        localStorage!.getItemMock.mockImplementation((key: string) => store.get(key) ?? null);
        await expect(resolveServerCredentialAccountScope(home.id)).resolves.toEqual({ kind: 'signed_out' });

        localStorage!.getItemMock.mockImplementation(failing);
        await expect(resolveServerCredentialAccountScope(home.id)).resolves.toEqual({ kind: 'unavailable' });
        expect(captureExceptionIfEnabled).toHaveBeenCalledTimes(2);
    });

    it('returns a readable legacy credential even when a sibling legacy scope cannot be read', async () => {
        // A loopback Home keeps two legacy URL scopes (localhost and 127.0.0.1).
        const home = await upsertServerProfile({
            name: 'Loopback legacy Home',
            serverUrl: 'http://localhost:43917',
        });
        const store = localStorage!.store;
        const readKeys = new Set<string>();
        localStorage!.getItemMock.mockImplementation((key: string) => {
            readKeys.add(key);
            return store.get(key) ?? null;
        });
        await expect(resolveServerCredentialAccountScope(home.id)).resolves.toEqual({ kind: 'signed_out' });
        const credentialKeys = [...readKeys].filter((key) => key.includes('auth_credentials'));
        const legacyKeys = credentialKeys.filter((key) => !key.includes(home.id));
        expect(legacyKeys.length).toBeGreaterThanOrEqual(2);

        const [unreadableLegacyKey, readableLegacyKey] = legacyKeys;
        const payload = Buffer.from(JSON.stringify({ sub: 'legacy-account' })).toString('base64');
        store.set(readableLegacyKey!, JSON.stringify({ token: `header.${payload}.signature`, secret: 'legacy-secret' }));
        localStorage!.getItemMock.mockImplementation((key: string) => {
            if (key === unreadableLegacyKey) throw new Error('The operation is insecure.');
            return store.get(key) ?? null;
        });

        await expect(resolveServerCredentialAccountScope(home.id)).resolves.toMatchObject({
            kind: 'bound',
            scope: { serverId: home.id, accountId: 'legacy-account' },
        });
        expect(captureExceptionIfEnabled).not.toHaveBeenCalled();
    });

    it('treats a malformed credential as signed out and fingerprints each bound credential without its token', async () => {
        const home = await upsertServerProfile({
            name: 'Malformed credential Home',
            serverUrl: 'https://malformed-credential-home.example.test',
        });
        const store = (token: string) => TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token });
        const token = (signature: string) => `e30.${Buffer.from(JSON.stringify({ sub: 'account-a' })).toString('base64url')}.${signature}`;

        // A stored credential that names no Account cannot establish a binding.
        expect(await store('malformed')).toBe(true);
        await expect(resolveServerCredentialAccountScope(home.id)).resolves.toEqual({ kind: 'signed_out' });

        expect(await store(token('first'))).toBe(true);
        const first = await resolveServerCredentialAccountScope(home.id);
        expect(first).toMatchObject({ kind: 'bound', scope: { serverId: home.id, accountId: 'account-a' } });
        const firstKey = first.kind === 'bound' ? first.credentialKey : undefined;
        expect(firstKey).toEqual(expect.any(String));
        expect(firstKey).not.toContain(token('first'));
        // The same stored credential keeps its fingerprint across reads ...
        await expect(resolveServerCredentialAccountScope(home.id)).resolves.toMatchObject({ credentialKey: firstKey });

        // ... and a replacement credential for the same Account does not.
        expect(await store(token('second'))).toBe(true);
        const second = await resolveServerCredentialAccountScope(home.id);
        expect(second).toMatchObject({ kind: 'bound', scope: { accountId: 'account-a' } });
        expect(second.kind === 'bound' ? second.credentialKey : undefined).not.toBe(firstKey);
    });
});
