import { randomBytes, randomUUID } from 'node:crypto';
import fastify from 'fastify';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { deriveAccountMlDsa65PublicKey, signInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { ArmedWorkflowRunMaterialV1Schema, projectWorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import {
    createPrivateProvisionBrokerArmSigningInputV1, createPrivateProvisionBrokerArmWithdrawalSigningInputV1,
    PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1, PrivateProvisionBrokerArmV1Schema,
    PrivateProvisionBrokerOperationReceiptV1Schema, digestPrivateProvisionBrokerLaunchV1,
    openPrivateProvisionBrokerArmV1, sealPrivateProvisionBrokerArmV1, verifyPrivateProvisionBrokerArmWithdrawalReceiptV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { privateProvisionBrokerE2bPoolCredentialBinding } from './privateProvisionBrokerPoolCredential';
import { connectPrivateProvisionBrokerStore } from './privateProvisionBrokerStore';
import { registerPrivateProvisionBrokerRoutes } from './privateProvisionBrokerRoutes';

const random = (length: number) => new Uint8Array(randomBytes(length));

function frame(value: unknown, flag = 0): Uint8Array {
    const json = new TextEncoder().encode(JSON.stringify(value));
    const bytes = new Uint8Array(5 + json.length);
    bytes[0] = flag;
    new DataView(bytes.buffer).setUint32(1, json.length);
    bytes.set(json, 5);
    return bytes;
}
function nativeCommandOutput(stdout: string): Uint8Array {
    const chunks = [
        frame({ event: { start: { pid: 42 } } }),
        frame({ event: { data: { stdout, stderr: '' } } }),
        frame({ event: { end: { exited: true, exitCode: 0 } } }),
        frame({}, 2),
    ];
    return new Uint8Array(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))));
}

async function createSignedArm(input: Readonly<{
    brokerId: string;
    homeId: string;
    accountId: string;
    fundingGrantId: string;
    keyId: string;
    publicKey: Uint8Array;
    privateKey: Uint8Array;
    recoverySecret: Uint8Array;
    invalidEscrow?: boolean;
    scheduledAt?: number;
}>) {
    const signingSeed = deriveAccountSigningSeedV2(input.recoverySecret);
    const armId = randomUUID();
    const accountSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
    const delegateSeed = random(32);
    try {
        const delegation = await signRestrictedArmingDelegationV1({
            scope: {
                v: 1, homeId: input.homeId, accountId: input.accountId, automationId: 'automation-a', templateVersion: 4,
                armingGrantId: armId, presetId: 'preset-a', resources: [], capability: 'restrictedEnrollmentAndFirstRun',
                delegate: { kind: 'home', keyId: armId,
                    mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(delegateSeed), 'base64url') },
            },
            accountMlDsa65Pk: accountSigningPublicKey, recoverySecret: input.recoverySecret, randomBytes: random,
        });
        if (!delegation) throw new Error('Expected a signed arm delegation');
        const launch = { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1,
            name: 'Funded preset', choices: { templateId: 'broker-funded-template', timeoutSeconds: 300 } } as const;
        const scope = {
            v: 1 as const, brokerId: input.brokerId, homeId: input.homeId, accountId: input.accountId,
            fundingGrantId: input.fundingGrantId, armId, automationId: 'automation-a', templateVersion: 4,
            presetId: 'preset-a', runId: randomUUID(), operationId: randomUUID(), managedId: randomUUID(), triggerId: 'once-trigger',
            trigger: { kind: 'schedule' as const, enabled: true,
                schedule: { kind: 'once' as const, scheduledAt: input.scheduledAt ?? Date.now() + 60_000 } },
            provider: launch.provider,
            launchDigest: digestPrivateProvisionBrokerLaunchV1(launch), issuedAt: Date.now(), armingDelegation: delegation,
        };
        const ownerRecipient = await createXWingDraft11Recipient(random(32));
        let envelope;
        try {
            const material = {
                v: 1,
                scope: { homeId: input.homeId, accountId: input.accountId, automationId: scope.automationId,
                    templateVersion: scope.templateVersion, armingGrantId: armId, presetId: scope.presetId },
                definition: { workspace: { directory: '/test' }, executionTarget: { kind: 'session' },
                    inlineDefinition: { version: 1, blocks: [{ kind: 'wait', id: 'wait',
                        document: { text: 'Wait', references: [], attachments: [] } }] } },
                launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
                runKeyCensus: { ownerAccountId: input.accountId,
                    ownerAccountCurrentness: { mode: 'e2ee', version: 1, contentKeyFingerprint: 'test-content-key' },
                    ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(ownerRecipient.publicKey),
                        bindingFingerprint: computeContentPublicKeyFingerprint(ownerRecipient.publicKey) } },
                scopedPreset: { homeId: input.homeId, id: scope.presetId, revision: 1, setupRevision: 1,
                    copyDataKey: encodeBase64(randomBytes(32)),
                    content: { v: 1, name: 'Funded preset', setup: { scripts: [] },
                        funding: { kind: 'happierCredits', meter: 'awakeSeconds' }, launch } },
            };
            const parsedMaterial = ArmedWorkflowRunMaterialV1Schema.safeParse(material);
            if (!parsedMaterial.success) throw new Error(`Invalid signed-arm material fixture: ${parsedMaterial.error.message}`);
            envelope = input.invalidEscrow ? { keyId: input.keyId, ciphertext: 'AA' }
                : await sealPrivateProvisionBrokerArmV1({ keyId: input.keyId, publicKey: input.publicKey }, scope, {
                    material: parsedMaterial.data,
                    delegateSigningSeed: encodeBase64(delegateSeed, 'base64url'),
                }, random);
        } finally {
            ownerRecipient.secretKey.fill(0);
        }
        const unsigned = { ...scope, envelope };
        const accountSignature = encodeBase64(await signInitialAccountMlDsa65Proof(
            createPrivateProvisionBrokerArmSigningInputV1(unsigned), input.recoverySecret, random,
        ), 'base64url');
        const arm = PrivateProvisionBrokerArmV1Schema.parse({ ...unsigned, accountSignature });
        if (!input.invalidEscrow && !await openPrivateProvisionBrokerArmV1({
            keyId: input.keyId, publicKey: input.publicKey, privateKey: input.privateKey,
        }, arm)) throw new Error('Expected the signed test arm to contain readable escrow');
        return { arm, accountSigningPublicKey };
    } finally {
        signingSeed.fill(0);
        delegateSeed.fill(0);
    }
}

describe('private provision broker arm route', () => {
    it('rejects a foreign Account signature before pinning the exact arm', async () => {
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const brokerKey = await createXWingDraft11Recipient(random(32));
        const brokerId = 'private-broker';
        const homeId = `srv_${'p'.repeat(32)}`;
        const accountId = 'account-a';
        const fundingGrantId = 'funding-a';
        const recoverySecret = random(32);
        const foreignSecret = random(32);
        const store = await connectPrivateProvisionBrokerStore(pool);
        const app = fastify();
        try {
            const { arm, accountSigningPublicKey } = await createSignedArm({
                brokerId, homeId, accountId, fundingGrantId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey, recoverySecret,
            });
            await store.pinVerifiedEnrollment({
                brokerId, homeId, accountId, fundingGrantId, wrappingKeyId: 'private-provision-key',
                wrappingPublicKey: encodeBase64(brokerKey.publicKey, 'base64url'), accountSigningPublicKey,
            });
            await store.pinOperatorFundingGrant({
                brokerId, homeId, accountId, fundingGrantId, billingAdjustmentKey: 'operator-grant-a', providerId: 'e2b',
                e2bTemplateId: 'broker-funded-template', resourceTier: 'standard_2vcpu_4gb', rateMicrosPerHour: 400_000, maxLeaseSeconds: 3_600,
                reservedCredits: 1_000, maxSpendMicros: 400_000,
            });
            registerPrivateProvisionBrokerRoutes(app, {
                brokerId, key: { keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey }, store,
                authenticatedHome: request => request.headers['x-private-home'] === homeId ? homeId : undefined,
            });
            const post = (payload: object, authenticatedHome: string | null = homeId) => app.inject({
                method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
                ...(authenticatedHome ? { headers: { 'x-private-home': authenticatedHome } } : {}), payload,
            });

            const untrustedTransport = await post({ arm }, null);
            expect(untrustedTransport.statusCode).toBe(403);
            await expect(store.readPinnedArm({ brokerId, armId: arm.armId })).resolves.toBeUndefined();

            const { accountSignature: _accountSignature, ...unsignedArm } = arm;
            const foreignSignature = encodeBase64(await signInitialAccountMlDsa65Proof(
                createPrivateProvisionBrokerArmSigningInputV1(unsignedArm), foreignSecret, random,
            ), 'base64url');
            const forged = await post({ arm: { ...arm, accountSignature: foreignSignature } });
            expect(forged.statusCode).toBe(403);
            expect(forged.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            await expect(store.readPinnedArm({ brokerId, armId: arm.armId })).resolves.toBeUndefined();

            const { arm: unreadableArm } = await createSignedArm({
                brokerId, homeId, accountId, fundingGrantId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey,
                recoverySecret, invalidEscrow: true,
            });
            const unreadable = await post({ arm: unreadableArm });
            expect(unreadable.statusCode).toBe(400);
            await expect(store.readPinnedArm({ brokerId, armId: unreadableArm.armId })).resolves.toBeUndefined();

            const absentPoolCredential = await post({ arm });
            expect(absentPoolCredential.statusCode).toBe(400);
            await expect(store.readPinnedArm({ brokerId, armId: arm.armId })).resolves.toBeUndefined();
            await store.pinProviderCredential({
                brokerId,
                providerId: 'e2b',
                envelope: await sealPrivateBrokerCredentialV1(
                    { keyId: 'private-provision-key', publicKey: brokerKey.publicKey },
                    privateProvisionBrokerE2bPoolCredentialBinding(brokerId),
                    'synthetic-e2b-pool-token',
                    random,
                ),
            });
            const accepted = await post({ arm });
            expect(accepted.statusCode).toBe(200);
            expect(accepted.json()).toEqual({ state: 'armed' });
            await expect(store.readPinnedArm({ brokerId, armId: arm.armId })).resolves.toMatchObject({
                withdrawn: false, arm: { armId: arm.armId, automationId: arm.automationId, triggerId: arm.triggerId },
            });
        } finally {
            recoverySecret.fill(0);
            foreignSecret.fill(0);
            await app.close();
            await pool.end();
            await storage.close();
        }
    });

    it('uses the shared broker factory Home token before accepting a signed arm', async () => {
        const storage = await createBrokerTestDatabase();
        const brokerKey = await createXWingDraft11Recipient(random(32));
        const brokerId = 'private-broker';
        const homeId = `srv_${'q'.repeat(32)}`;
        const accountId = 'account-a';
        const fundingGrantId = 'funding-a';
        const recoverySecret = random(32);
        const accountBRecoverySecret = random(32);
        const submissionToken = randomBytes(32).toString('base64url');
        const bootstrapPool = new Pool({ connectionString: storage.url });
        const bootstrapStore = await connectPrivateProvisionBrokerStore(bootstrapPool);
        let closeBroker: (() => Promise<void>) | undefined;
        try {
            const { arm: rejectedArm, accountSigningPublicKey } = await createSignedArm({
                brokerId, homeId, accountId, fundingGrantId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey, recoverySecret,
            });
            const { arm } = await createSignedArm({
                brokerId, homeId, accountId, fundingGrantId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey, recoverySecret,
            });
            const { arm: crossAccountArm } = await createSignedArm({
                brokerId, homeId, accountId: 'account-b', fundingGrantId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey,
                privateKey: brokerKey.secretKey, recoverySecret: accountBRecoverySecret,
            });
            await bootstrapStore.pinVerifiedEnrollment({
                brokerId, homeId, accountId, fundingGrantId, wrappingKeyId: 'private-provision-key',
                wrappingPublicKey: encodeBase64(brokerKey.publicKey, 'base64url'), accountSigningPublicKey,
            });
            await bootstrapStore.pinOperatorFundingGrant({
                brokerId, homeId, accountId, fundingGrantId, billingAdjustmentKey: 'operator-grant-a', providerId: 'e2b',
                e2bTemplateId: 'broker-funded-template', resourceTier: 'standard_2vcpu_4gb', rateMicrosPerHour: 400_000, maxLeaseSeconds: 3_600,
                reservedCredits: 1_000, maxSpendMicros: 400_000,
            });
            await bootstrapStore.pinProviderCredential({
                brokerId,
                providerId: 'e2b',
                envelope: await sealPrivateBrokerCredentialV1(
                    { keyId: 'private-provision-key', publicKey: brokerKey.publicKey },
                    privateProvisionBrokerE2bPoolCredentialBinding(brokerId),
                    'synthetic-e2b-pool-token',
                    random,
                ),
            });
            await bootstrapPool.end();
            const broker = await createPrivateDeploymentBroker({
                databaseUrl: storage.url, brokerId, submissionTokens: [{ homeId, token: submissionToken }],
                key: { keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey },
            });
            closeBroker = broker.close;
            const submit = (token: string, value: typeof arm) => broker.app.inject({
                method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${token}` }, payload: { arm: value },
            });
            expect((await submit(randomBytes(32).toString('base64url'), rejectedArm)).statusCode).toBe(403);
            expect((await submit(submissionToken, crossAccountArm)).statusCode).toBe(403);

            const accepted = await submit(submissionToken, arm);
            expect(accepted.statusCode).toBe(200);
            expect(accepted.json()).toEqual({ state: 'armed' });
            await closeBroker();
            closeBroker = undefined;
            const inspectPool = new Pool({ connectionString: storage.url });
            const inspectStore = await connectPrivateProvisionBrokerStore(inspectPool);
            try {
                await expect(inspectStore.readPinnedArm({ brokerId, armId: rejectedArm.armId })).resolves.toBeUndefined();
                await expect(inspectStore.readPinnedArm({ brokerId, armId: crossAccountArm.armId })).resolves.toBeUndefined();
                await expect(inspectStore.readPinnedArm({ brokerId, armId: arm.armId })).resolves.toMatchObject({ withdrawn: false });
            } finally {
                await inspectPool.end();
            }
        } finally {
            recoverySecret.fill(0);
            accountBRecoverySecret.fill(0);
            await closeBroker?.();
            await bootstrapPool.end().catch(() => undefined);
            await storage.close();
        }
    });

    it('admits only a due exact Run and derives the native E2B allocation from broker-private facts', async () => {
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const sql = vi.spyOn(pool, 'query');
        const brokerKey = await createXWingDraft11Recipient(random(32));
        const brokerId = 'private-broker';
        const homeId = `srv_${'o'.repeat(32)}`;
        const accountId = 'account-a';
        const fundingGrantId = 'funding-a';
        const recoverySecret = random(32);
        const installationSigning = deriveEd25519KeyPair(random(32));
        const installationRecipient = await createXWingDraft11Recipient(random(32));
        const installation = {
            installationId: randomUUID(),
            installationEd25519Pk: encodeBase64(installationSigning.publicKey, 'base64url'),
            installationXWingPk: encodeBase64(installationRecipient.publicKey, 'base64url'),
        };
        const native = {
            sandboxID: 'sandbox-private-broker', templateID: 'broker-funded-template', clientID: 'funded-project', envdVersion: '0.5.3',
            envdAccessToken: 'guest-access-token', state: 'running', endAt: '2027-01-01T00:00:00.000Z',
            metadata: { 'happier-managed-id': 'placeholder' }, lifecycle: { onTimeout: 'kill', autoResume: false },
        };
        let sandboxState: 'running' | 'paused' = 'running';
        let sandboxAbsent = false;
        let createdManagedId: string | undefined;
        let expectedMachineId: string | undefined;
        const requests: Request[] = [];
        const providerFetch = vi.fn<typeof fetch>(async (input, init) => {
            const request = new Request(input, init);
            requests.push(request);
            const url = new URL(request.url);
            if (url.pathname === '/v2/sandboxes' && request.method === 'POST') {
                const body = await request.clone().json() as { metadata?: { 'happier-managed-id'?: string } };
                createdManagedId = body.metadata?.['happier-managed-id'];
                return Response.json({ ...native, state: sandboxState,
                    metadata: { 'happier-managed-id': createdManagedId } }, { status: 201 });
            }
            if (url.pathname === '/v2/sandboxes' && request.method === 'GET') return Response.json([]);
            if (url.pathname === `/sandboxes/${native.sandboxID}` && request.method === 'GET') {
                if (sandboxAbsent) return Response.json([], { status: 404 });
                return Response.json({ ...native, state: sandboxState,
                    metadata: { 'happier-managed-id': createdManagedId } });
            }
            if (url.pathname === `/v2/sandboxes/${native.sandboxID}/connect` && request.method === 'POST') {
                sandboxState = 'running';
                return Response.json({ sandboxID: native.sandboxID, envdAccessToken: native.envdAccessToken });
            }
            if (url.pathname === '/process.Process/Start') {
                const bytes = new Uint8Array(await request.arrayBuffer());
                const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1);
                const process = JSON.parse(new TextDecoder().decode(bytes.subarray(5, 5 + size))) as {
                    process?: { cmd?: string; args?: string[] };
                };
                const output = process.process?.cmd === 'sh' && process.process.args?.[1]?.includes("'auth' 'enroll-remote'")
                    ? { kind: 'remote_home_enrollment_result', protocolVersion: 1, success: true,
                        homeServerIdentityId: homeId, machineId: expectedMachineId,
                        encryptionType: 'tokenOnly', pairingAuthentication: 'restrictedBootstrap', remoteProfileId: 'private-broker-profile' }
                    : installation;
                return new Response(nativeCommandOutput(Buffer.from(JSON.stringify(output)).toString('base64')), {
                    headers: { 'content-type': 'application/connect+json' },
                });
            }
            throw new Error(`Unexpected broker provider request ${request.method} ${url.pathname}`);
        });
        const store = await connectPrivateProvisionBrokerStore(pool);
        const app = fastify();
        try {
            const { arm, accountSigningPublicKey } = await createSignedArm({
                brokerId, homeId, accountId, fundingGrantId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey,
                privateKey: brokerKey.secretKey, recoverySecret, scheduledAt: Date.now() - 1_000,
            });
            await store.pinVerifiedEnrollment({ brokerId, homeId, accountId, fundingGrantId,
                wrappingKeyId: 'private-provision-key', wrappingPublicKey: encodeBase64(brokerKey.publicKey, 'base64url'), accountSigningPublicKey });
            await store.pinOperatorFundingGrant({ brokerId, homeId, accountId, fundingGrantId, billingAdjustmentKey: 'operator-grant-a',
                providerId: 'e2b', e2bTemplateId: 'broker-funded-template', resourceTier: 'standard_2vcpu_4gb',
                rateMicrosPerHour: 400_000, maxLeaseSeconds: 300, reservedCredits: 1_000, maxSpendMicros: 400_000 });
            await store.pinHomeConnectionDescriptor({ brokerId, fundingGrantId, homeId, descriptor: {
                v: 1, homeServerIdentityId: homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
            } });
            await store.pinProviderCredential({ brokerId, providerId: 'e2b', envelope: await sealPrivateBrokerCredentialV1(
                { keyId: 'private-provision-key', publicKey: brokerKey.publicKey },
                privateProvisionBrokerE2bPoolCredentialBinding(brokerId), 'synthetic-e2b-pool-token', random,
            ) });
            registerPrivateProvisionBrokerRoutes(app, {
                brokerId, key: { keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey },
                store, authenticatedHome: request => request.headers['x-private-home'] === homeId ? homeId : undefined,
                fetchProvider: providerFetch,
            });
            const post = (payload: object) => app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload });
            expect((await post({ arm })).statusCode).toBe(200);
            const request = {
                v: 1, operation: 'managed.provision', brokerId, armId: arm.armId, operationId: arm.operationId,
                triggerId: arm.triggerId, occurrence: { v: 1, kind: 'schedule', scheduledFor: arm.trigger.schedule.scheduledAt },
                runId: arm.runId, managedId: arm.managedId,
            } as const;
            expectedMachineId = deriveManagedRestrictedMachineIdV1({
                homeId, accountId, managedId: arm.managedId, installationId: installation.installationId,
            });
            const beforeProvision = sql.mock.calls.length;
            const provisioned = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: request });
            expect(provisioned.statusCode, requests.map(request => `${request.method} ${new URL(request.url).pathname}`).join(', '))
                .toBe(200);
            expect.soft(sql.mock.calls.length - beforeProvision, 'fresh provision settles without reading back its signed receipt').toBe(3);
            const receipt = PrivateProvisionBrokerOperationReceiptV1Schema.parse(provisioned.json());
            expect(receipt).toMatchObject({ armId: arm.armId, runId: arm.runId, managedId: arm.managedId,
                installation, nativeResult: { kind: 'bound' } });
            expect(receipt.expiresAt).toBeGreaterThan(Date.now());
            const create = requests.find(candidate => candidate.method === 'POST' && new URL(candidate.url).pathname === '/v2/sandboxes');
            expect(create).toBeDefined();
            const createBody = await create!.json() as Record<string, unknown>;
            expect(createBody).toMatchObject({ templateID: 'broker-funded-template', autoPause: false });
            expect(createBody).not.toHaveProperty('autoPauseMemory');
            expect(JSON.stringify(receipt)).not.toContain('synthetic-e2b-pool-token');
            const replay = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: request });
            expect(replay.statusCode).toBe(200);
            expect(replay.json()).toEqual(receipt);

            sandboxState = 'paused';
            const lifecycle = { v: 1, operation: 'managed.lifecycle', brokerId, armId: arm.armId,
                operationId: arm.operationId, runId: arm.runId, managedId: arm.managedId } as const;
            const woken = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { ...lifecycle, intent: 'start' } });
            expect(woken.statusCode).toBe(200);
            expect(woken.json()).toEqual({ state: 'started' });
            const connect = requests.find(candidate => candidate.method === 'POST'
                && new URL(candidate.url).pathname === `/v2/sandboxes/${native.sandboxID}/connect`);
            expect(connect).toBeDefined();
            expect(await connect!.json()).toEqual({ timeout: expect.any(Number) });

            const completed = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: {
                    v: 1, operation: 'managed.provision.complete', brokerId, armId: arm.armId,
                    operationId: arm.operationId, runId: arm.runId, managedId: arm.managedId,
                    token: 'home-issued-restricted-token', intentRevision: 4,
                } });
            expect(completed.statusCode).toBe(200);
            expect(completed.json()).toEqual({ state: 'completed' });

            const pendingCleanup = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { ...lifecycle, intent: 'cleanup' } });
            expect(pendingCleanup.statusCode).toBe(200);
            expect(pendingCleanup.json()).toEqual({ state: 'cleanup_pending', reason: 'private_allocation_active' });
            sandboxAbsent = true;
            const cleaned = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { ...lifecycle, intent: 'cleanup' } });
            expect(cleaned.statusCode).toBe(200);
            expect(cleaned.json()).toEqual({ state: 'cleaned' });

            const forged = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { ...request, runId: randomUUID() } });
            expect(forged.statusCode).toBe(403);
            expect(requests.filter(candidate => candidate.method === 'POST' && new URL(candidate.url).pathname === '/v2/sandboxes')).toHaveLength(1);

            const withdrawalScope = {
                v: 1, brokerId, homeId, accountId, armId: arm.armId, automationId: arm.automationId,
                templateVersion: arm.templateVersion, triggerId: arm.triggerId,
            } as const;
            const unsignedWithdrawal = { ...withdrawalScope, operation: 'withdraw', issuedAt: Date.now() } as const;
            const withdrawal = { ...unsignedWithdrawal, accountSignature: encodeBase64(await signInitialAccountMlDsa65Proof(
                createPrivateProvisionBrokerArmWithdrawalSigningInputV1(unsignedWithdrawal), recoverySecret, random,
            ), 'base64url') };
            const beforeWithdrawal = sql.mock.calls.length;
            const withdrawn = await post({ withdrawal });
            expect(withdrawn.statusCode).toBe(200);
            expect.soft(sql.mock.calls.length - beforeWithdrawal, 'fresh withdrawal settles without reading back its signed receipt').toBe(4);
            expect(await verifyPrivateProvisionBrokerArmWithdrawalReceiptV1(withdrawn.json(), {
                ...withdrawalScope, delegatePublicKey: arm.armingDelegation.delegate.mlDsa65Pk,
            })).toBe(true);
            expect((await post({ withdrawal })).json()).toEqual(withdrawn.json());
        } finally {
            sql.mockRestore();
            recoverySecret.fill(0);
            installationSigning.secretKey.fill(0);
            installationRecipient.secretKey.fill(0);
            await app.close();
            await pool.end();
            await storage.close();
        }
    });
});
