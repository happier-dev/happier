import { createAccountEncryptionMigrateRequestBindingDigestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { expect, it, vi } from 'vitest';

import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('account-first-key-committed');

const { initializeRealAppRuntimeForTests } = await import('@/dev/testkit/harness/realAppRuntimeHarness');
await initializeRealAppRuntimeForTests();
const { TokenStorage, ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS } = await import('@/auth/storage/tokenStorage');
const { createAccountEncryptionFirstKeyFixture } = await import('@/dev/testkit/fixtures/accountEncryptionFirstKey');
const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { configureConnectedServerSocketBoundary, deliverServerSocketUpdate, restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { isAppliedActiveServerRuntimeAvailable } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { resumeAccountEncryptionFirstKeyExternalAuth } = await import('./accountEncryptionFirstKeyExternalAuth');

it.each(['email_password', 'mtls', 'github'] as const)('stores the committed first key for %s when the Home pushes E2EE before acknowledging the migration', async provider => {
    const localStorage = installLocalStorageMock();
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const serverUrl = `https://first-key-${provider.replaceAll('_', '-')}.example.test`;
    const serverIdentityId = `srv_first_key_${provider}`;
    const fixture = await createAccountEncryptionFirstKeyFixture({ accountId: `first-key-${provider}` });
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    try {
        const serverId = await homes.addHome({ name: 'First-key Home', serverUrl, serverIdentityId, accountId: fixture.accountId });
        const target = { serverId, serverUrl };
        const now = Date.now();
        let homeSocket: Parameters<typeof configureConnectedServerSocketBoundary>[0] | undefined;
        connection = await restoreServerAccountForTest({ ...target, serverIdentityId, accountId: fixture.accountId,
            credentials: fixture.currentCredentials, request: homes.request,
            configureSocket: socket => { configureConnectedServerSocketBoundary(socket); homeSocket = socket; },
        });
        await vi.waitFor(() => expect(homeSocket?.connected).toBe(true));
        await vi.waitFor(() => expect(captureActiveServerAccountScopeLifetime()?.isCurrent()).toBe(true));
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const pending = 'first-key-step-up-pending';
        const readPending = async () => (await TokenStorage.readPendingExternalAuthStateForServerUrl(serverUrl, { serverId })).value;
        expect(await TokenStorage.setPendingExternalAuth({
            ...target, provider, proof: 'first-key-step-up-proof', secret: fixture.proposedCredentials.secret,
            returnTo: '/settings/account/security',
            accountEncryptionFirstKey: {
                accountId: fixture.accountId, pending, requestJson: JSON.stringify(fixture.request),
                requestDigest: createAccountEncryptionMigrateRequestBindingDigestV1({
                    request: fixture.request, accountId: fixture.accountId, sourceMode: 'plain',
                }),
                createdAt: now, expiresAt: now + ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS,
            },
        }, target)).toBe(true);
        homes.answer(serverId, 'POST /v1/account/encryption/migrate', { select: async () => {
            expect((await readPending())?.accountEncryptionFirstKey?.migrationSubmissionAttempted).toBe(true);
            if (!homeSocket) throw new Error('The active user socket must receive the Home update');
            const encryptionCurrentness = { ...createAccountEncryptionCurrentnessFixtureForCredentials(fixture.proposedCredentials),
                version: 9, updatedAt: now };
            deliverServerSocketUpdate(homeSocket, { id: 'first-key-committed', seq: 9, createdAt: now,
                body: { t: 'update-account', id: fixture.accountId, encryptionCurrentness } });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(isAppliedActiveServerRuntimeAvailable()).toBe(true);
            expect(lifetime.isCurrent()).toBe(true);
            // The page can leave independently of the push while the Home's response is in flight.
            retireActiveServerAccountScopeLifetime();
            return { body: { success: true, mode: 'e2ee', accountVersion: 9, settingsVersion: 4 } };
        } });
        await expect(resumeAccountEncryptionFirstKeyExternalAuth({
            provider, pending, target, currentCredentials: fixture.currentCredentials,
            ...(provider !== 'github' ? { scopeGuard: lifetime } : {}),
            persistCredentials: async (credentials, options) => {
                expect(options.target).toEqual(target);
                const written = await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, credentials);
                return { kind: written ? 'completed' : 'failed' };
            },
        })).resolves.toMatchObject({ migration: { mode: 'e2ee' } });
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual(fixture.proposedCredentials);
        expect(await readPending()).toBeNull();
    } finally {
        await connection?.dispose();
        await homes.reset();
        localStorage.restore();
    }
});
