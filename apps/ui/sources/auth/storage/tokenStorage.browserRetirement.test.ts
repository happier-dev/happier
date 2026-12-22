import { expect, it, vi } from 'vitest';

import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { homeProfileForTests, installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from './tokenStorage.testHelpers';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('browser_home_retirement');

const { TokenStorage } = await import('./tokenStorage');
const { withHomeMutationAuthority } = await import('@/sync/domains/server/homeMutationLock');
const { captureServerCredentialAccountScopeLifetime, readBoundServerCredentials, resolveServerCredentialAccountScope } = await import(
    '@/sync/domains/scope/serverCredentialAccountScope'
);

it('retires only the held Home credential binding when another browser tab removes its erased Account', async () => {
    const browser = await installBrowserRuntimeForTests({ url: 'https://app.example.test' });
    const { storage, window } = browser;
    const first = homeProfileForTests('first', 'https://first.example.test', { serverIdentityId: 'srv_first' });
    const second = homeProfileForTests('second', 'https://second.example.test', { serverIdentityId: 'srv_second' });
    const firstCredentials = { token: createAccountTokenForTests('erased-account') };
    const secondCredentials = { token: createAccountTokenForTests('retained-account') };

    try {
        await seedPersistedHomeProfilesForTests({ profiles: [first, second], activeServerId: first.id, browserStorage: storage });
        await expect(TokenStorage.setCredentialsForServerUrl(first.serverUrl, { serverId: first.id }, firstCredentials)).resolves.toBe(true);
        await expect(TokenStorage.setCredentialsForServerUrl(second.serverUrl, { serverId: second.id }, secondCredentials)).resolves.toBe(true);
        const [firstRead, secondRead] = await Promise.all([
            resolveServerCredentialAccountScope(first.id),
            resolveServerCredentialAccountScope(second.id),
        ]);
        if (firstRead.kind !== 'bound' || secondRead.kind !== 'bound') {
            throw new Error(`Could not bind both Homes: ${firstRead.kind}, ${secondRead.kind}`);
        }
        const firstLifetime = captureServerCredentialAccountScopeLifetime(firstRead);
        const secondLifetime = captureServerCredentialAccountScopeLifetime(secondRead);
        const persisted = Array.from({ length: storage.length }, (_, index) => {
            const key = storage.key(index)!;
            return { key, oldValue: storage.getItem(key) };
        });

        // A separate module instance represents the writing tab. jsdom does not dispatch
        // a peer storage event for writes made against this window's Storage object.
        vi.resetModules();
        const peer = await import('./tokenStorage');
        await expect(peer.TokenStorage.removeCredentialsForServerUrl(first.serverUrl, {
            serverId: first.id,
            confirmedErasureAccountId: 'erased-account',
        })).resolves.toBe(true);
        await expect(peer.TokenStorage.getCredentialsForServerUrl(first.serverUrl, { serverId: first.id })).resolves.toBeNull();
        expect(firstLifetime.isCurrent()).toBe(true);
        expect(readBoundServerCredentials(firstRead)).toEqual(firstCredentials);

        const browserRemovals = persisted.filter(({ key }) => storage.getItem(key) === null);
        expect(browserRemovals.length).toBeGreaterThan(0);
        for (const removal of browserRemovals) {
            window.dispatchEvent(new window.StorageEvent('storage', { ...removal, storageArea: storage }));
        }
        // The observer settles under the same Home lock that protected the removal.
        await withHomeMutationAuthority(undefined, () => undefined);

        expect(firstLifetime.isCurrent()).toBe(false);
        expect(readBoundServerCredentials(firstRead)).toBeUndefined();
        expect(secondLifetime.isCurrent()).toBe(true);
        expect(readBoundServerCredentials(secondRead)).toEqual(secondCredentials);
        await expect(peer.TokenStorage.getCredentialsForServerUrl(second.serverUrl, { serverId: second.id })).resolves.toEqual(secondCredentials);
    } finally {
        browser.restore();
    }
});
