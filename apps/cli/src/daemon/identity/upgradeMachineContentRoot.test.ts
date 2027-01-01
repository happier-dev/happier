import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { randomBytes, X509Certificate } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair, signEd25519Message, verifyEd25519Signature } from '@happier-dev/protocol/crypto/ed25519';
import { AccountPqEnrollmentMutationRequestV1Schema, computeAccountPqEnrollmentPredecessorInstallationId, createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput, enrollAccountFromRecoverySecretV1, verifyAccountPqEnrollmentV1,
    type AccountPqEnrollmentV1Schema } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65, verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { preparePendingMachineContentRootDeliveryV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeCryptoV1';
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2AuthRequestSchema, KeyChallengeV2IssueRequestSchema } from '@happier-dev/protocol/auth/keyChallenge';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import {
    buildMachineContentRootUpgradePathV1,
    createMachineContentRootAccountKeyProofV1,
    createMachineContentRootDirectAcknowledgementInputV1,
    MachineContentRootUpgradeOperationV1Schema,
    type MachineContentRootUpgradeOperationV1,
    type MachineContentRootUpgradeSlotV1,
    verifyMachineContentRootRequestV1,
} from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import type { z } from 'zod/mini';
import { withTempDir } from '@/testkit/fs/tempDir';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';

const { io } = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io }));

const accountId = 'account-incumbent';
const homeId = 'srv_predecessor';
const serverUrl = 'https://predecessor.test';
const machineId = 'machine-incumbent';
const signedSignIn = 'sign-in-current';
const token = (sid?: string) => `e30.${Buffer.from(JSON.stringify({ sub: accountId, ...(sid ? { sid, provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } } : { extras: { session: 'released-session' } }) })).toString('base64url')}.fixture`;

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
});

async function withPredecessorInstallation<T>(use: (fixture: Awaited<ReturnType<typeof readFixture>>) => Promise<T>, stored?: 'data key') {
    return await withTempDir('machine-root-incumbent-', async home => {
        vi.stubEnv('HAPPIER_HOME_DIR', home);
        vi.stubEnv('HAPPIER_SERVER_URL', serverUrl);
        vi.stubEnv('HAPPIER_API_TOKEN', undefined);
        vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', undefined);
        vi.resetModules();
        return await use(await readFixture(stored));
    });
}

async function readFixture(stored?: 'data key') {
    const { configuration } = await import('@/configuration');
    const { readStoredCredentials } = await import('@/persistence');
    const secret = new Uint8Array(32).fill(17);
    const incumbent = deriveEd25519KeyPair(new Uint8Array(32).fill(42));
    const identity = {
        version: 1 as const, installationId: 'incumbent-installation', createdAt: 1,
        publicKey: encodeBase64(incumbent.publicKey, 'base64url'),
        privateKey: encodeBase64(incumbent.secretKey, 'base64url'),
    };
    const credentialsFile = join(configuration.serversDir, configuration.activeServerId, 'access.key');
    await mkdir(dirname(credentialsFile), { recursive: true });
    // The two shapes `writeCredentialsLegacy` and `writeCredentialsDataKey` have written since 0.2.0.
    const contentKey = deriveAccountMachineKeyFromRecoverySecret(secret);
    await writeFile(credentialsFile, JSON.stringify({ token: token(), ...(stored === 'data key'
        ? { encryption: { publicKey: encodeBase64(tweetnacl.box.keyPair.fromSecretKey(contentKey).publicKey), machineKey: encodeBase64(contentKey) } }
        : { secret: encodeBase64(secret) }) }), { mode: 0o600 });
    await writeFile(configuration.installationIdentityFile, JSON.stringify(identity), { mode: 0o600 });
    const credentials = await readStoredCredentials();
    if (!credentials) throw new Error('0.2 credential fixture did not load');
    return { credentials, secret, identity, incumbent, readStoredCredentials,
        scope: { serverId: configuration.activeServerId, serverHttpBaseUrl: serverUrl, homeId,
            credentials, signal: new AbortController().signal, installation: { machineId, identity } } };
}

it('skips the upgrade write when the Home does not serve the route', async () => {
    await withPredecessorInstallation(async ({ scope }) => {
        const network = (await import('axios')).default;
        vi.spyOn(network, 'get').mockImplementation(async (_url, options) => {
            expect(options?.validateStatus?.(404)).toBe(true);
            return { status: 404 };
        });
        const post = vi.spyOn(network, 'post').mockRejectedValue(new Error('Unexpected upgrade write'));
        const { upgradeOwnMachineContentRoot } = await import('./upgradeMachineContentRoot');
        await upgradeOwnMachineContentRoot(scope);
        expect(post).not.toHaveBeenCalled();
    });
});

it('presents the configured Home certificate when acknowledging the Machine content root', async () => {
    await withPredecessorInstallation(async ({ scope }) => {
        const [serverIdentity, clientIdentity] = await Promise.all([
            createEphemeralTlsServerFixture(),
            createEphemeralTlsServerFixture({ usage: 'client' }),
        ]);
        const [key, cert, ca, serverCa, leaf] = await Promise.all([
            readFile(serverIdentity.privateKeyPath),
            readFile(serverIdentity.leafCertificatePath),
            readFile(clientIdentity.caCertificatePath),
            readFile(serverIdentity.caCertificatePath, 'utf8'),
            readFile(clientIdentity.leafCertificatePath),
        ]);
        const trustedCAs = getCACertificates('default');
        const home = fastify({ https: { key, cert, ca, requestCert: true, rejectUnauthorized: true }, forceCloseConnections: true });
        const observed: string[] = [];
        home.get(buildMachineContentRootUpgradePathV1(machineId), async (request, reply) => {
            const socket = request.raw.socket;
            expect(request.headers.authorization).toBe(`Bearer ${scope.credentials.token}`);
            if (socket instanceof TLSSocket && socket.authorized) observed.push(socket.getPeerCertificate().fingerprint256);
            return reply.code(404).send();
        });
        try {
            const origin = await home.listen({ host: '127.0.0.1', port: 0 });
            setDefaultCACertificates([...trustedCAs, serverCa]);
            vi.stubEnv('HAPPIER_SERVER_URL', undefined);
            vi.stubEnv('NO_PROXY', '127.0.0.1');
            const { addServerProfile } = await import('@/server/serverProfiles');
            const { reloadConfiguration } = await import('@/configuration');
            reloadConfiguration();
            const profile = await addServerProfile({ name: 'Certificate Home', serverUrl: origin, webappUrl: origin, use: true,
                clientCertificate: { origin, certificatePath: clientIdentity.leafCertificatePath, keyPath: clientIdentity.privateKeyPath } });
            reloadConfiguration();
            const { upgradeOwnMachineContentRoot } = await import('./upgradeMachineContentRoot');
            await upgradeOwnMachineContentRoot({ ...scope, serverId: profile.id, serverHttpBaseUrl: origin });
            expect(observed).toEqual([new X509Certificate(leaf).fingerprint256]);
        } finally {
            setDefaultCACertificates(trustedCAs);
            await Promise.all([home.close(), serverIdentity.cleanup(), clientIdentity.cleanup()]);
        }
    });
}, 120_000);

it('acknowledges the retained 0.2 installation when authenticated Account currentness reports enrollment', async () => {
    vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', '1');
    await withPredecessorInstallation(async ({ scope, secret, incumbent, identity, readStoredCredentials }) => {
        const { readSettings, writeSettings } = await import('@/persistence');
        const { resolveServerProfileHomeIdentityId } = await import('@/server/serverProfiles');
        const { updateMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
        const settings = await readSettings();
        await writeSettings({ ...settings, servers: { ...settings.servers,
            [scope.serverId]: { id: scope.serverId, name: 'Released Home', serverUrl, webappUrl: serverUrl, createdAt: 1, updatedAt: 1 },
        } });
        await updateMachineRegistration(current => ({ ...current, machineId, accountId }));
        await expect(resolveServerProfileHomeIdentityId(scope.serverId)).resolves.toBeNull();
        const accountKey = deriveEd25519KeyPair(secret);
        const facts = { accountId, homeId, ed25519Pk: encodeBase64(accountKey.publicKey, 'base64url'),
            predecessorInstallations: [computeAccountPqEnrollmentPredecessorInstallationId(machineId, incumbent.publicKey)] };
        let enrollment: z.infer<typeof AccountPqEnrollmentV1Schema> | undefined;
        const predecessorCurrentness = { mode: 'e2ee' as const, version: 1, updatedAt: 1,
            signingKeyFingerprint: 'signer', contentKeyFingerprint: 'content', accountScopedWriteV2At: null };
        const challenge = {
            challengeId: 'incumbent-challenge', nonce: 'incumbent-nonce',
            issuedAt: '2026-12-06T09:00:00.000Z', expiresAt: '2026-12-06T09:01:00.000Z',
            audience: { origin: serverUrl, serverIdentityId: homeId },
        };
        // Home begins with the released Machine shape: no sign-in selector or upgrade slot.
        const row = { id: machineId, installationId: identity.installationId, signInId: null as string | null, ready: false };
        const publishedMachine = { id: machineId, managedMachineRef: null, metadata: null, metadataVersion: 0,
            daemonState: null, daemonStateVersion: 0, dataEncryptionKey: null, installationId: identity.installationId };
        const network = (await import('axios')).default;
        vi.spyOn(network, 'get').mockImplementation(async url => {
            if (url.endsWith('/content-root-upgrade') && enrollment) return { status: 200, data: { enrollment, slot: null } };
            if (url.endsWith('/account/profile')) return { status: 200, data: { id: accountId } };
            if (url.endsWith('/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
            if (url.endsWith('/currentness')) return { status: 200, data: predecessorCurrentness };
            // Re-pairing reads the Account's current seal recipient, which the Home serves once the Account enrolled.
            if (url.endsWith(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) && enrollment) return { status: 200, data: {
                ...predecessorCurrentness, pqEnrollmentAvailable: true, signedXWingRecipient: enrollment,
                recipientEd25519Pk: enrollment.binding.ed25519Pk } };
            if (url.endsWith(`/machines/${machineId}`)) return { status: 200, data: { machine: publishedMachine } };
            throw new Error(`Unexpected GET ${url}`);
        });
        vi.spyOn(network, 'patch').mockImplementation(async (url, raw: unknown) => {
            if (!url.endsWith('/v1/account/encryption')) throw new Error(`Unexpected PATCH ${url}`);
            const body = AccountPqEnrollmentMutationRequestV1Schema.parse(raw);
            if (body.operation === 'prepare_pq_enrollment') return { status: 200, data: { status: 'ready', ...facts } };
            if (body.operation !== 'enroll_pq') throw new Error(`Unexpected enrollment: ${body.operation}`);
            const { operation: _, incumbentSignature, possessionSignature, ...keys } = body;
            enrollment = { binding: { v: 1, ...facts, ...keys }, incumbentSignature, possessionSignature };
            expect(await verifyAccountPqEnrollmentV1(enrollment, facts)).not.toBeNull();
            return { status: 200, data: { status: 'enrolled', enrollment } };
        });
        let issuedForAccount: string | undefined;
        vi.spyOn(network, 'post').mockImplementation(async (url, body: unknown) => {
            if (!enrollment) throw new Error('Expected enrolled Account before Machine re-pair');
            const { binding } = enrollment;
            if (url.endsWith('/auth/challenge')) {
                issuedForAccount = KeyChallengeV2IssueRequestSchema.parse(body).expectedAccountId;
                return { status: 200, data: challenge };
            }
            if (url.endsWith('/v1/auth')) {
                const proof = KeyChallengeV2AuthRequestSchema.parse(body);
                // Home persists the issuance selector and demands an exact match on redemption.
                if (proof.expectedAccountId !== issuedForAccount) return { status: 401, data: { error: 'Invalid signature' } };
                expect(proof).toMatchObject({ expectedAccountId: accountId, requireExistingAccount: true, credentialKind: 'terminal' });
                const signed = createKeyChallengeProofSigningInputV3({
                    proofSuite: 'ml-dsa-65', purpose: 'account', credentialKind: 'terminal', locator: accountKey.publicKey,
                    challenge: { ...challenge, expectedAccountId: issuedForAccount, requireExistingAccount: true },
                });
                expect(await verifyAccountMlDsa65(signed, decodeBase64(proof.signature),
                    decodeBase64(binding.mlDsa65Pk, 'base64url'))).toBe(true);
                return { status: 200, data: { success: true, token: token(signedSignIn) } };
            }
            if (url.endsWith('/v1/machines')) {
                expect(body).toMatchObject({ id: row.id, installationId: row.installationId, rePairSignIn: true });
                row.signInId = signedSignIn;
                return { status: 200, data: { machineSignInRePair: true, machine: publishedMachine } };
            }
            if (url.endsWith('/content-root-upgrade')) {
                const operation = MachineContentRootUpgradeOperationV1Schema.parse(body);
                if (operation.op !== 'acknowledge' || !('ack' in operation)) throw new Error('Expected direct ACK');
                expect(operation.request.request).toMatchObject({ homeId, machineId, signInId: row.signInId });
                expect(operation.ack).toMatchObject({ source: 'local-recovery', accountXWingPk: binding.xWingDraft11Pk });
                expect(verifyMachineContentRootRequestV1(operation.request, incumbent.publicKey)).toBe(true);
                const message = createMachineContentRootDirectAcknowledgementInputV1(operation.ack);
                expect(verifyEd25519Signature(message, decodeBase64(operation.installationSignature, 'base64url'), incumbent.publicKey)).toBe(true);
                expect(await verifyAccountMlDsa65(message, decodeBase64(operation.accountSignature!, 'base64url'),
                    decodeBase64(binding.mlDsa65Pk, 'base64url'))).toBe(true);
                row.ready = true;
                return { status: 200, data: { phase: 'ready' } };
            }
            throw new Error(`Unexpected POST ${url}`);
        });
        const { ApiMachineClient } = await import('@/api/apiMachine');
        const machine = { id: machineId, encryptionMode: 'e2ee' as const, metadata: null, metadataVersion: 0,
            daemonState: null, daemonStateVersion: 0, encryptionKey: secret, encryptionVariant: 'legacy' as const };
        const accountSocket = createApiSessionSocketStub();
        bindApiSessionSocketMock(io, accountSocket);
        const client = new ApiMachineClient(scope.credentials.token, machine, undefined, {
            loadMachine: async () => machine,
            resolveCurrentServerIdentityId: () => homeId,
        });
        try {
            await expect(client.resolveAuthenticatedAccountId()).resolves.toBe(accountId);
            await vi.waitFor(() => expect(enrollment).toBeDefined());
            const observe = vi.fn();
            const account = client.readSessionHostAccountCurrentnessSource({ accountId, credentialEpoch: 0 });
            expect(account).toBeDefined();
            const detach = account?.subscribe(observe);
            try {
                const currentness = { ...predecessorCurrentness, version: 2, pqEnrollmentAvailable: true as const };
                // The authenticated witness can arrive before Machine Account feed catch-up.
                accountSocket.trigger('update', { id: 'enrollment', seq: 2, createdAt: 2,
                    body: { t: 'update-account', id: accountId, encryptionCurrentness: currentness } });
                expect(observe).toHaveBeenLastCalledWith(currentness);
            } finally {
                detach?.();
            }
            await vi.waitFor(() => expect(row, 'retained Machine ACK').toMatchObject({
                id: machineId, signInId: signedSignIn, ready: true,
            }), { timeout: 3_000 });
            expect(await readStoredCredentials()).toMatchObject({ token: token(signedSignIn), encryption: { type: 'legacy', secret } });
        } finally {
            await client.shutdown();
        }
    });
}, 90_000);

/** An enrollment of this Account and computer, signed with one recovery secret. */
async function enrollWith(secret: Uint8Array, installationPublicKey: Uint8Array) {
    const locator = deriveEd25519KeyPair(secret);
    const signingSeed = deriveAccountSigningSeedV2(secret);
    const binding = { v: 1 as const, homeId, accountId, ed25519Pk: encodeBase64(locator.publicKey, 'base64url'),
        predecessorInstallations: [computeAccountPqEnrollmentPredecessorInstallationId(machineId, installationPublicKey)],
        mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
        xWingDraft11Pk: encodeBase64(await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(secret)), 'base64url') };
    return { binding,
        incumbentSignature: encodeBase64(signEd25519Message(createAccountPqEnrollmentSigningInput(binding), locator.secretKey), 'base64url'),
        possessionSignature: encodeBase64(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signingSeed, randomBytes), 'base64url') };
}

it('saves no root the Home made up and keeps working with its 0.2 key', async () => {
    await withPredecessorInstallation(async ({ scope, incumbent, readStoredCredentials }) => {
        const before = await readStoredCredentials();
        // The Home invents an Account key and enrolls it under the real Account ID.
        const homeSecret = new Uint8Array(32).fill(77);
        const enrollment = await enrollWith(homeSecret, incumbent.publicKey);
        let slot: MachineContentRootUpgradeSlotV1 | null = null;
        const sent: MachineContentRootUpgradeOperationV1[] = [];
        const network = (await import('axios')).default;
        vi.spyOn(network, 'get').mockImplementation(async () => ({ status: 200, data: { enrollment, slot } }));
        vi.spyOn(network, 'post').mockImplementation(async (_url, body: unknown) => {
            sent.push(MachineContentRootUpgradeOperationV1Schema.parse(body));
            return { status: 200, data: { phase: 'pending' } };
        });
        const { upgradeOwnMachineContentRoot } = await import('./upgradeMachineContentRoot');
        await upgradeOwnMachineContentRoot(scope);
        const asked = sent[0];
        if (asked?.op !== 'request') throw new Error('Expected the computer to ask');

        // It answers the computer's real request with its own root, sealed exactly as a trusted device seals it.
        const answer = await preparePendingMachineContentRootDeliveryV1({ homeId, accountId, machineId, recoverySecret: homeSecret,
            randomBytes: length => new Uint8Array(randomBytes(length)), state: { enrollment, slot: { phase: 'pending', request: { ...asked,
                accountKeyProof: createMachineContentRootAccountKeyProofV1(asked.request, deriveAccountMachineKeyFromRecoverySecret(homeSecret)) } } } });
        if (!answer) throw new Error('Expected the Home to seal its own root');
        slot = { phase: 'delivered', request: asked, sealed: answer.sealed };
        await upgradeOwnMachineContentRoot(scope);

        expect(await readStoredCredentials(), 'the stored 0.2 key is unchanged').toEqual(before);
        expect(sent, 'nothing is acknowledged').toEqual([asked]);
    }, 'data key');
}, 90_000);

it('gets the Account key for a paired 0.2 computer from a trusted device, replacing a waiting request without a key proof', async () => {
    await withPredecessorInstallation(async ({ scope, secret, incumbent, identity, readStoredCredentials }) => {
        const contentRoot = deriveAccountContentRootV2(secret);
        const enrollment = await enrollWith(secret, incumbent.publicKey);
        // The Home's slot for this Machine; the Home only stores what the computer and the trusted device send.
        let slot: MachineContentRootUpgradeSlotV1 | null = null;
        const sent: MachineContentRootUpgradeOperationV1[] = [];
        const network = (await import('axios')).default;
        vi.spyOn(network, 'get').mockImplementation(async url => {
            expect(url).toBe(`${serverUrl}${buildMachineContentRootUpgradePathV1(machineId)}`);
            return { status: 200, data: { enrollment, slot: slot && { ...slot, zzNewField: true }, zzNewField: true } };
        });
        vi.spyOn(network, 'post').mockImplementation(async (_url, body: unknown) => {
            const operation = MachineContentRootUpgradeOperationV1Schema.parse(body);
            sent.push(operation);
            if (operation.op === 'request') slot = { phase: 'pending', request: operation };
            return { status: 200, data: { phase: operation.op === 'request' ? 'pending' : 'ready' } };
        });
        const { upgradeOwnMachineContentRoot } = await import('./upgradeMachineContentRoot');
        const answerFromTrustedDevice = async () => slot && await preparePendingMachineContentRootDeliveryV1({ state: { enrollment, slot },
            homeId, accountId, machineId, recoverySecret: secret, randomBytes: length => new Uint8Array(randomBytes(length)) });

        await upgradeOwnMachineContentRoot(scope);
        const asked = sent[0];
        if (asked?.op !== 'request') throw new Error('Expected the computer to ask');
        const { accountKeyProof: _proof, ...unproven } = asked;
        slot = { phase: 'pending', request: unproven };
        expect(await answerFromTrustedDevice(), 'a request without the proof gets nothing').toBeNull();

        await upgradeOwnMachineContentRoot(scope);
        expect(sent, 'the computer replaces it').toEqual([asked, asked]);
        await upgradeOwnMachineContentRoot(scope);
        expect(sent, 'and then waits').toHaveLength(2);

        const answer = await answerFromTrustedDevice();
        if (!answer) throw new Error('Expected the trusted device to answer');
        slot = { phase: 'delivered', request: asked, sealed: answer.sealed };
        await upgradeOwnMachineContentRoot(scope);
        const upgraded = await readStoredCredentials();
        expect(upgraded).toMatchObject({ encryption: { type: 'dataKey', contentRoot } });
        expect(sent, 'the daemon that asked does not confirm').toHaveLength(2);

        await upgradeOwnMachineContentRoot({ ...scope, credentials: upgraded! });
        expect(sent.at(-1)).toMatchObject({ op: 'acknowledge', delivery: answer.sealed.delivery });
        expect(asked.request).toMatchObject({ installationId: identity.installationId, signInId: null });
    }, 'data key');
}, 90_000);

it.each(['retained', 'new'] as const)('acknowledges the %s recovery-login Machine with Account proof before discarding the recovery secret', async pairing => {
    await withPredecessorInstallation(async ({ secret, identity, incumbent, readStoredCredentials }) => {
        const { updateMachineRegistration } = await import('@/daemon/machineIdentity/machineRegistrationStore');
        if (pairing === 'retained') {
            await updateMachineRegistration(current => ({ ...current, machineId, accountId, confirmedByServer: true }));
        }
        const facts = { accountId, homeId, ed25519Pk: encodeBase64(deriveEd25519KeyPair(secret).publicKey, 'base64url'),
            predecessorInstallations: pairing === 'retained'
                ? [computeAccountPqEnrollmentPredecessorInstallationId(machineId, incumbent.publicKey)] : [] };
        let enrollment: z.infer<typeof AccountPqEnrollmentV1Schema> | undefined;
        await enrollAccountFromRecoverySecretV1({ ...facts, recoverySecret: secret, randomBytes, credentialIsCurrent: async () => true,
            mutate: async body => {
                if (body.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
                const { operation: _, incumbentSignature, possessionSignature, ...keys } = body;
                enrollment = { binding: { v: 1, ...facts, ...keys }, incumbentSignature, possessionSignature };
                return { status: 'enrolled', enrollment };
            },
        });
        if (!enrollment) throw new Error('Expected the Home fixture to be PQ-enrolled');
        const { binding } = enrollment;
        const features = FeaturesResponseSchema.parse({
            features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: homeId } },
        });
        vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
            if (url === `${serverUrl}/v1/features` || url === `${serverUrl}/v1/features/authenticated`) {
                return Response.json(features);
            }
            throw new Error(`Unexpected fetch ${url}`);
        });
        const currentness = { mode: 'e2ee' as const, version: 2, updatedAt: 1,
            signingKeyFingerprint: 'signer', contentKeyFingerprint: 'content', accountScopedWriteV2At: null,
            pqEnrollmentAvailable: true as const, signedXWingRecipient: enrollment, recipientEd25519Pk: binding.ed25519Pk };
        const publishedMachine = { id: machineId, managedMachineRef: null, metadata: null, metadataVersion: 0,
            daemonState: null, daemonStateVersion: 0, dataEncryptionKey: null, installationId: identity.installationId };
        const network = (await import('axios')).default;
        let registered = false;
        const acknowledgements: Array<{ source: string; status: number }> = [];
        let readySlot: { phase: 'ready'; request: unknown; acknowledgement: unknown; installationSignature: string } | null = null;
        vi.spyOn(network, 'get').mockImplementation(async url => {
            if (url.endsWith('/content-root-upgrade')) {
                expect(registered).toBe(true);
                return { status: 200, data: { enrollment, slot: readySlot } };
            }
            if (url.endsWith('/account/profile')) return { status: 200, data: { id: accountId } };
            if (url.endsWith('/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
            if (url.endsWith('/currentness') || url.endsWith(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1)) {
                return { status: 200, data: currentness };
            }
            if (url.includes('/v1/machines/')) {
                if ((registered || pairing === 'retained') && url.endsWith(`/machines/${publishedMachine.id}`)) {
                    return { status: 200, data: { machine: publishedMachine } };
                }
                throw Object.assign(new Error('Machine not found'), { isAxiosError: true, response: { status: 404 } });
            }
            throw new Error(`Unexpected GET ${url}`);
        });
        vi.spyOn(network, 'post').mockImplementation(async (url, body: unknown) => {
            if (url.endsWith('/auth/challenge')) return { status: 200, data: {
                challengeId: 'recovery-challenge', nonce: 'recovery-nonce',
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                audience: { origin: serverUrl, serverIdentityId: homeId },
            } };
            if (url.endsWith('/v1/auth')) {
                expect(KeyChallengeV2AuthRequestSchema.parse(body)).toMatchObject({
                    proofSuite: 'ml-dsa-65', requireExistingAccount: true,
                });
                return { status: 200, data: { success: true, token: token(signedSignIn) } };
            }
            if (url.endsWith('/v1/machines')) {
                expect(body).toMatchObject({ id: expect.any(String), installationId: identity.installationId });
                const request = body as { id: string; rePairSignIn?: boolean };
                if (pairing === 'retained') {
                    expect(request).toMatchObject({ id: machineId, rePairSignIn: true });
                } else {
                    expect(request.id).not.toBe(machineId);
                    expect(request.rePairSignIn).toBeUndefined();
                }
                publishedMachine.id = request.id;
                registered = true;
                return { status: 200, data: { ...(request.rePairSignIn ? { machineSignInRePair: true } : {}), machine: publishedMachine } };
            }
            if (!url.endsWith('/content-root-upgrade')) throw new Error(`Unexpected POST ${url}`);
            const operation = MachineContentRootUpgradeOperationV1Schema.parse(body);
            if (operation.op !== 'acknowledge' || !('ack' in operation)) throw new Error('Expected direct ACK');
            expect(operation.request.request).toMatchObject({ homeId, accountId, machineId: publishedMachine.id, signInId: signedSignIn,
                installationId: identity.installationId });
            expect(verifyMachineContentRootRequestV1(operation.request, incumbent.publicKey)).toBe(true);
            const message = createMachineContentRootDirectAcknowledgementInputV1(operation.ack);
            expect(verifyEd25519Signature(message, decodeBase64(operation.installationSignature, 'base64url'), incumbent.publicKey)).toBe(true);
            expect(operation.ack.accountXWingPk).toBe(binding.xWingDraft11Pk);
            const accepted = operation.ack.source === 'local-recovery' && operation.accountSignature
                && await verifyAccountMlDsa65(message, decodeBase64(operation.accountSignature, 'base64url'), decodeBase64(binding.mlDsa65Pk, 'base64url'));
            acknowledgements.push({ source: operation.ack.source, status: accepted ? 200 : 403 });
            if (!accepted) return { status: 403, data: { error: 'machine_upgrade_forbidden' } };
            readySlot = { phase: 'ready', request: operation.request, acknowledgement: operation.ack,
                installationSignature: operation.installationSignature };
            return { status: 200, data: { phase: 'ready' } };
        });
        const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
        const { handleAuthEmailNativeCommand } = await import('@/cli/commands/auth/nativeEmail');
        await handleAuthEmailNativeCommand(['recovery-key', 'login', '--key', formatRecoveryKey(secret),
            ...(pairing === 'retained' ? ['--force', '--keep-machine-id'] : [])]);
        expect(stdout).toHaveBeenCalledWith('Recovery-key authentication successful.');
        const credentials = await readStoredCredentials();
        expect(credentials).toMatchObject({ token: token(signedSignIn), encryption: { type: 'dataKey' } });
        expect(acknowledgements).toEqual([{ source: 'local-recovery', status: 200 }]);
    });
}, 90_000);
