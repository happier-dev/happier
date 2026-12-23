import { computeAccountEncryptionMigrateKeyFingerprintV1, createAccountEncryptionMigrateRequestBindingDigestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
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
const { abandonAccountEncryptionFirstKeyExternalAuth, guardAccountEncryptionFirstKeyCredentialMutation,
    resumeAccountEncryptionFirstKeyExternalAuth, retryPendingAccountEncryptionFirstKeyExternalAuth } = await import('./accountEncryptionFirstKeyExternalAuth');
const { createPlainAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');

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

/** A setup whose migration response never reached this device: the only copy of the key is its pending record. */
async function interruptedSetup(name: string, committed: boolean) {
    const localStorage = installLocalStorageMock();
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const serverUrl = `https://interrupted-${name}.example.test`;
    const fixture = await createAccountEncryptionFirstKeyFixture({ accountId: `interrupted-${name}` });
    const serverId = await homes.addHome({ name: 'Interrupted Home', serverUrl, serverIdentityId: `srv_interrupted_${name}`,
        accountId: fixture.accountId, credentials: fixture.currentCredentials });
    const target = { serverId, serverUrl };
    const now = Date.now();
    const signingKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(Buffer.from(fixture.request.keyProof!.publicKey, 'base64url'));
    const home = { reachable: true, accountSeq: 9, committedSeq: null as number | null };
    homes.answer(serverId, '/v1/account/encryption/currentness', { select: () => home.reachable
        ? { body: home.committedSeq === null ? createPlainAccountEncryptionCurrentnessFixture()
            : { ...createAccountEncryptionCurrentnessFixtureForCredentials(fixture.proposedCredentials), signingKeyFingerprint } }
        : { dispatchThenFail: true } });
    // The Home replays its receipt only while nothing else has changed on the Account.
    homes.answer(serverId, 'POST /v1/account/encryption/migrate', { select: () => {
        if (home.committedSeq === null) {
            if (committed) home.committedSeq = home.accountSeq;
            return { dispatchThenFail: true };
        }
        return home.committedSeq === home.accountSeq
            ? { body: { success: true, mode: 'e2ee', accountVersion: home.committedSeq, settingsVersion: 4 } }
            : { status: 400, body: { error: 'migration_inventory_changed' } };
    } });
    const pending = 'first-key-step-up-pending';
    expect(await TokenStorage.setPendingExternalAuth({
        ...target, provider: 'email_password', proof: 'first-key-step-up-proof', secret: fixture.proposedCredentials.secret,
        returnTo: '/settings/account/security',
        accountEncryptionFirstKey: { accountId: fixture.accountId, pending, requestJson: JSON.stringify(fixture.request),
            requestDigest: createAccountEncryptionMigrateRequestBindingDigestV1({
                request: fixture.request, accountId: fixture.accountId, sourceMode: 'plain' }),
            createdAt: now, expiresAt: now + ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS },
    }, target)).toBe(true);
    const persistCredentials: Parameters<typeof retryPendingAccountEncryptionFirstKeyExternalAuth>[0]['persistCredentials'] = async credentials => ({
        kind: await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, credentials) ? 'completed' : 'failed' });
    await expect(resumeAccountEncryptionFirstKeyExternalAuth({ provider: 'email_password', pending, target,
        currentCredentials: fixture.currentCredentials, persistCredentials })).rejects.toThrow();
    // Any other Account change, such as one Session update from a running daemon.
    home.accountSeq += 1;
    return {
        home, fixture, target,
        finish: () => retryPendingAccountEncryptionFirstKeyExternalAuth({ target, currentCredentials: fixture.currentCredentials, persistCredentials }),
        abandon: async () => {
            const guard = await guardAccountEncryptionFirstKeyCredentialMutation(target);
            if (guard.kind !== 'finish_encryption_setup') throw new Error('Expected the interrupted setup to keep its key');
            return await abandonAccountEncryptionFirstKeyExternalAuth(guard.recovery);
        },
        readPendingSecret: async () => (await TokenStorage.readPendingExternalAuthStateForServerUrl(serverUrl, { serverId })).value?.secret ?? null,
        readCredentials: () => TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId }),
        dispose: async () => { await homes.reset(); localStorage.restore(); },
    };
}

it('finishes an interrupted setup after another Account change makes the Home refuse the replay', async () => {
    const setup = await interruptedSetup('finish', true);
    try {
        await expect(setup.finish()).resolves.toMatchObject({ mode: 'e2ee' });
        expect(await setup.readCredentials()).toEqual(setup.fixture.proposedCredentials);
        expect(await setup.readPendingSecret()).toBeNull();
    } finally { await setup.dispose(); }
});

it('never discards the key an interrupted setup already committed, or one the Home cannot confirm', async () => {
    const setup = await interruptedSetup('abandon', true);
    try {
        await expect(setup.abandon()).resolves.toEqual({ kind: 'key_in_use' });
        expect(await setup.readPendingSecret()).toBe(setup.fixture.proposedCredentials.secret);
        setup.home.reachable = false;
        await expect(setup.abandon()).resolves.toEqual({ kind: 'home_unreachable' });
        expect(await setup.readPendingSecret()).toBe(setup.fixture.proposedCredentials.secret);
    } finally { await setup.dispose(); }
});

it('discards the key of an interrupted setup the Home never committed', async () => {
    const setup = await interruptedSetup('uncommitted', false);
    try {
        await expect(setup.abandon()).resolves.toEqual({ kind: 'abandoned' });
        expect(await setup.readPendingSecret()).toBeNull();
    } finally { await setup.dispose(); }
});
