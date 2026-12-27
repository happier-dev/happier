import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAccountEncryptionMigrateRequestBindingDigestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1, PlainAccountPasswordCredentialV1Schema, encodePasswordCredentialFieldV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { createPasswordCredentialMutationDigestV1, createPasswordCredentialTargetDigestV1 } from '@happier-dev/protocol/auth/passwordMutationChallenge';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installBrowserIrohSharedWorkerBoundary } from '@/dev/testkit/mocks/browserIrohSharedWorker';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('account-certificate-step-up');

const { createAccountEncryptionFirstKeyFixture } = await import('@/dev/testkit/fixtures/accountEncryptionFirstKey');
const { initializeRealAppRuntimeForTests } = await import('@/dev/testkit/harness/realAppRuntimeHarness');
await initializeRealAppRuntimeForTests();
const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const {
    readAccountPasswordEnrollmentExternalAuthCallbackContext,
    resumeAccountEncryptionFirstKeyExternalAuth,
    startAccountEncryptionFirstKeyExternalAuth,
    startAccountPasswordEnrollmentExternalAuth,
} = await import('./accountEncryptionFirstKeyExternalAuth');

const serverIdentityId = 'srv_certificate_step_up';
const ordinaryUrl = 'http://127.0.0.1:39112';
const gateway = 'https://gateway.example.test:8443/home';
const gatewayOrigin = new URL(gateway).origin;
const evidencePath = '/v1/auth/mtls';
const migratePath = '/v1/account/encryption/migrate';
const passwordPreparationPath = '/v1/auth/password/mutation/challenge';
const normalizedNativeEmail = 'owner@example.test';
const relay = installBrowserIrohSharedWorkerBoundary({
    async respond(request) {
        const [head, body] = request.split('\r\n\r\n', 2);
        const [line, ...fields] = head.split('\r\n');
        const [method, path] = line.split(' ');
        const headers = new Headers();
        for (const field of fields) {
            const separator = field.indexOf(':');
            headers.append(field.slice(0, separator), field.slice(separator + 1).trim());
        }
        return await homes.request(new URL(path, ordinaryUrl), { method, headers, ...(body ? { body } : {}) })
            ?? new Response(null, { status: 404 });
    },
});
const sharedWorker = globalThis.SharedWorker;
let storage: ReturnType<typeof installLocalStorageMock>;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

beforeEach(() => {
    // The test runner restores globals after each case. The real browser owner keeps one client for this tab.
    vi.stubGlobal('SharedWorker', sharedWorker);
    vi.stubGlobal('location', new URL('https://client.example.test/settings/account/security'));
    resetServerFeaturesClientForTests();
    storage = installLocalStorageMock();
});

afterEach(async () => {
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    storage.restore();
});

async function prepareStepUp(gatewayHomeId: string, gatewayFeaturesRedirect?: true) {
    const fixture = await createAccountEncryptionFirstKeyFixture();
    installHomeGovernanceBoundaries(homes);
    const id = await homes.addHome({
        name: 'Certificate Home', serverUrl: ordinaryUrl, serverIdentityId,
        accountId: fixture.accountId, credentials: fixture.currentCredentials,
    });
    let gatewayAvailable = false;
    homes.answer(id, '/v1/auth/entry', {
        select() {
            // Restore and scoped ordinary admission have selected Iroh. The HTTPS
            // ingress becomes reachable when the Account asks for its sign-in methods.
            gatewayAvailable = true;
            return undefined;
        },
        body: {
            v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
            actions: [{ kind: 'authenticate', methodId: 'mtls', action: 'login', mode: 'keyless',
                origin: 'home', presentation: { displayName: 'Client certificate' } }],
        },
    });
    homes.answer(id, passwordPreparationPath, { body: {
        targetCredential: PlainAccountPasswordCredentialV1Schema.parse({
            v: 1,
            kind: 'password_verifier',
            kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: {
                v: 1, algorithm: 'scrypt', parameters: { n: 2 ** 14, r: 8, p: 5, keyLength: 32 },
                salt: encodePasswordCredentialFieldV1(new Uint8Array(16)),
                digest: encodePasswordCredentialFieldV1(new Uint8Array(32)),
            } },
        }),
    } });
    homes.answer(id, migratePath, { body: { success: true, mode: 'e2ee', accountVersion: 9, settingsVersion: 4 } });
    // Ordinary carrier can serve Account traffic, but lacks acceptable certificate evidence.
    homes.answer(id, evidencePath, { status: 401, body: { error: 'certificate_required' } });
    const gatewayRequests: Array<{ path: string; token: string | null; init?: RequestInit }> = [];
    connection = await restoreServerAccountForTest({
        serverUrl: ordinaryUrl, serverIdentityId, accountId: fixture.accountId, credentials: fixture.currentCredentials,
        async prepareHome() {
            await adoptHomeProfile({ source: 'url', descriptorAuthority: 'current_connection_observation', descriptor: {
                v: 1, homeServerIdentityId: serverIdentityId, canonicalServerUrl: ordinaryUrl, revision: 1,
                endpoints: [
                    { kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] },
                    { kind: 'https', url: gateway },
                ],
            } });
        },
        additionalRequestOrigins: [gateway],
        request: async (url, init) => {
            const address = String(url);
            if (new URL(address).origin !== gatewayOrigin) return await homes.request(url, init);
            if (!gatewayAvailable) throw new TypeError('HTTPS gateway temporarily unavailable');
            const path = new URL(address).pathname;
            const token = new Headers(init?.headers).get('authorization');
            gatewayRequests.push({ path, token, ...(init ? { init } : {}) });
            if (path === '/home/v1/features') {
                if (gatewayFeaturesRedirect) {
                    return new Response(null, { status: 302, headers: { Location: '/home/relocated-features' } });
                }
                return Response.json(createRootLayoutFeaturesResponse({
                    capabilities: { serverIdentity: { serverIdentityId: gatewayHomeId } },
                }));
            }
            if (path === '/home/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/home' + evidencePath) {
                return Response.json({ success: true, pending: 'gateway-proof' });
            }
            return await homes.request(address.replace(gateway, ordinaryUrl), init);
        },
    });
    const target = { serverId: connection.serverId, serverUrl: ordinaryUrl };
    const relayStart = relay.writtenRequests().length;
    return {
        fixture, target, gatewayRequests,
        setGatewayUnavailable: () => { gatewayAvailable = false; },
        relayRequests: () => relay.writtenRequests().slice(relayStart),
        pending: async () => (await TokenStorage.readPendingExternalAuthStateForServerUrl(
            target.serverUrl, { serverId: target.serverId },
        )).value,
    };
}

function startFirstKey({ fixture, target }: Awaited<ReturnType<typeof prepareStepUp>>) {
    return startAccountEncryptionFirstKeyExternalAuth({
        ...fixture, linkedProviderIds: ['mtls'], returnTo: '/settings/account/security', target,
    });
}

function expectGatewayEvidence(
    { fixture, gatewayRequests }: Awaited<ReturnType<typeof prepareStepUp>>,
    purpose: 'account_encryption_first_key' | 'account_password_enrollment',
    requestDigest: string,
) {
    const bearer = `Bearer ${fixture.currentCredentials.token}`;
    // Other reads of the signed-in App may use the approved gateway as well; each verifies the Home first.
    expect(gatewayRequests[0]).toMatchObject({ path: '/home/v1/features', token: null });
    for (const request of gatewayRequests) {
        expect(request).toMatchObject({ token: request.path === '/home/v1/features' ? null : bearer });
    }
    const proofRequests = gatewayRequests.filter(request => request.path === '/home' + evidencePath);
    expect(proofRequests).toHaveLength(1);
    expect(JSON.parse(String(proofRequests[0]?.init?.body))).toEqual({
        purpose, requestDigest, proofHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(homes.requestsFor(evidencePath)).toEqual([]);
}

/** Any reader may ask which Home answers; nothing else leaves for a gateway that is not this Home. */
function expectOnlyPublicVerification({ gatewayRequests }: Awaited<ReturnType<typeof prepareStepUp>>) {
    expect(gatewayRequests.length).toBeGreaterThan(0);
    for (const request of gatewayRequests) expect(request).toMatchObject({ path: '/home/v1/features', token: null });
}

describe('Account certificate step-up carrier', () => {
    it('requests first-key evidence at the approved HTTPS gateway and retains custody after migration over Iroh', async () => {
        const context = await prepareStepUp(serverIdentityId);
        const { fixture, target } = context;
        const started = startFirstKey(context);
        await expect(started).resolves.toMatchObject({
            kind: 'mtls', externalAuthProof: { provider: 'mtls', pending: 'gateway-proof', proof: expect.any(String) },
        });
        const result = await started;
        if (result.kind !== 'mtls') throw new Error('Expected certificate proof');
        const requestDigest = createAccountEncryptionMigrateRequestBindingDigestV1({
            request: fixture.request, accountId: fixture.accountId, sourceMode: 'plain',
        });
        expectGatewayEvidence(context, 'account_encryption_first_key', requestDigest);
        expect(await context.pending()).toMatchObject({
            provider: 'mtls', proof: result.externalAuthProof.proof, secret: fixture.proposedCredentials.secret,
            serverId: target.serverId, serverUrl: 'http://localhost:39112',
            accountEncryptionFirstKey: { requestDigest, pending: 'gateway-proof' },
        });
        context.setGatewayUnavailable();
        const persistenceError = new Error('Device credential storage unavailable');
        await expect(resumeAccountEncryptionFirstKeyExternalAuth({
            provider: 'mtls', pending: result.externalAuthProof.pending, currentCredentials: fixture.currentCredentials,
            target, persistCredentials: async () => { throw persistenceError; },
        })).rejects.toBe(persistenceError);
        expect(context.relayRequests()).toContainEqual(expect.stringContaining(`POST ${migratePath} HTTP/1.1`));
        expect(await context.pending()).toMatchObject({
            accountEncryptionFirstKey: { requestDigest, pending: 'gateway-proof', migrationSubmissionAttempted: true },
        });
    });

    it('prepares password enrollment over Iroh and requests its evidence at the approved HTTPS gateway', async () => {
        installPasswordKdfWorkerBoundary();
        const context = await prepareStepUp(serverIdentityId);
        const { fixture, target } = context;
        const started = startAccountPasswordEnrollmentExternalAuth({
            accountId: fixture.accountId, currentCredentials: fixture.currentCredentials, linkedProviderIds: ['mtls'],
            normalizedNativeEmail, newPassword: 'a synthetic password', returnTo: '/settings/account/security', target,
        });
        await expect(started).resolves.toMatchObject({
            kind: 'mtls', externalAuthProof: { provider: 'mtls', pending: 'gateway-proof', proof: expect.any(String) },
        });
        const result = await started;
        if (result.kind !== 'mtls') throw new Error('Expected certificate proof');
        const requestDigest = createPasswordCredentialMutationDigestV1({
            v: 1, action: 'connect', accountId: fixture.accountId, expectedCredentialRevision: null,
            normalizedNativeEmail, newCredentialDigest: createPasswordCredentialTargetDigestV1(result.targetCredential),
        });
        expectGatewayEvidence(context, 'account_password_enrollment', requestDigest);
        expect(context.relayRequests()).toContainEqual(expect.stringContaining(`POST ${passwordPreparationPath} HTTP/1.1`));
        expect(await context.pending()).toBeNull();
        expect(readAccountPasswordEnrollmentExternalAuthCallbackContext('mtls')).toBeNull();
    });

    it('sends no proof or bearer when the gateway answers for another Home', async () => {
        const fixture = await prepareStepUp('srv_other_home');
        await expect(startFirstKey(fixture)).rejects.toMatchObject({ code: 'first-key-external-auth-unavailable' });
        expectOnlyPublicVerification(fixture);
        expect(homes.requestsFor(evidencePath)).toEqual([]);
    });

    it('sends no proof or bearer when the gateway redirects public Home verification', async () => {
        const fixture = await prepareStepUp(serverIdentityId, true);
        await expect(startFirstKey(fixture)).rejects.toThrow();
        expectOnlyPublicVerification(fixture);
        expect(homes.requestsFor(evidencePath)).toEqual([]);
    });
});
