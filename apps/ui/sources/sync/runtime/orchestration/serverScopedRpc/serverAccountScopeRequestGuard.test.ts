import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { type AuthCredentials } from '@/auth/storage/tokenStorage';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

import { runWithServerAccountScopeRequestGuard } from './serverAccountScopeRequestGuard';

installTokenStorageWebPlatformMocks();
const { TokenStorage } = await import('@/auth/storage/tokenStorage');

function credentials(accountId: string, signInId: string, issued: 'first' | 'renewed', key: number): AuthCredentials {
    return {
        token: createAccountTokenForTests(accountId, {
            currentAccount: true, signInId,
            expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS - (issued === 'first' ? 1 : 0),
        }),
        refreshCredential: `hpr1.${signInId}.${issued}`,
        secret: Buffer.alloc(32, key).toString('base64url'),
    };
}

describe('guarded Home requests', () => {
    let restoreStorage: () => void;
    let restoreLocks: () => void;

    beforeEach(() => {
        restoreStorage = installLocalStorageMock().restore;
        restoreLocks = installWebLockManagerMock().restore;
    });

    afterEach(() => {
        retireActiveServerAccountScopeLifetime();
        publishAppliedActiveServerRuntimeAvailability(false);
        storage.setState(storage.getInitialState(), true);
        restoreLocks();
        restoreStorage();
    });

    it.each(['another Account', 'sign-out', 'replaced keys', 'another sign-in', 'caller cancel', 'scope retirement'] as const)(
        'survives renewal and aborts on %s', async withdrawal => {
            const home = await upsertServerProfile({ name: withdrawal, serverUrl: `https://${withdrawal.replaceAll(' ', '-').toLowerCase()}.guard.test` });
            const scope = { serverId: home.id, accountId: 'original-account' };
            const target = { serverId: home.id };
            const caller = new AbortController();
            publishAppliedActiveServerSnapshot({ ...target, serverUrl: home.serverUrl, generation: 1 });
            storage.setState({ profileScope: scope });
            const store = async (value: AuthCredentials) => {
                expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, target, value)).toBe(true);
            };
            await store(credentials(scope.accountId, 'initial-sign-in', 'first', 1));

            await runWithServerAccountScopeRequestGuard({ scope, signal: caller.signal, staleError: () => new Error('stale') }, async guard => {
                await store(credentials(scope.accountId, 'initial-sign-in', 'renewed', 1));
                expect(guard.signal.aborted).toBe(false);
                guard.check();

                switch (withdrawal) {
                    case 'another Account': await store(credentials('another-account', 'initial-sign-in', 'renewed', 1)); break;
                    case 'sign-out': expect(await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, target)).toBe(true); break;
                    case 'replaced keys': await store(credentials(scope.accountId, 'initial-sign-in', 'renewed', 2)); break;
                    case 'another sign-in': await store(credentials(scope.accountId, 'other-sign-in', 'renewed', 1)); break;
                    case 'caller cancel': caller.abort(); break;
                    case 'scope retirement': retireActiveServerAccountScopeLifetime(); break;
                }

                expect(guard.signal.aborted).toBe(true);
                expect(guard.check).toThrow('stale');
            });
        },
    );
});
