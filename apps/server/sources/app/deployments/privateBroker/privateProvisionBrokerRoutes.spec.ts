import { randomBytes, randomUUID } from 'node:crypto';
import fastify from 'fastify';
import { Pool } from 'pg';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { deriveAccountMlDsa65PublicKey, signInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { ArmedWorkflowRunMaterialV1Schema, projectWorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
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
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedGetOutputV1Schema, managedMachineActionEndpointPathV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { hydrateManagedOpaquePresetMachineV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';

import { registerAccountErasureRoute } from '@/app/api/routes/auth/registerAccountErasureRoute';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { cancelAutomationRun } from '@/app/automations/automationRunService';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerManagedMachineRoutes } from '@/app/machines/managed/managedRoutes';
import { projectManagedMachine } from '@/app/machines/managed/managedMachineProjection';
import { auth } from '@/app/auth/auth';
import { recordSandboxCreditEntryInTx } from '@/app/sandboxes/sandboxLedger';
import { storeOpaquePresetLaunch } from '@/app/machines/managed/managedRows';
import { deleteAccountForErasure, finishPendingAccountErasures } from '@/app/plugins/data/accountDataErase';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { privateProvisionBrokerE2bPoolCredentialBinding } from './privateProvisionBrokerPoolCredential';
import { connectPrivateProvisionBrokerStore } from './privateProvisionBrokerStore';
import { registerPrivateProvisionBrokerRoutes } from './privateProvisionBrokerRoutes';

const random = (length: number) => new Uint8Array(randomBytes(length));

function deferredSignal() {
    let resolve!: () => void;
    const promise = new Promise<void>(complete => { resolve = complete; });
    return { promise, resolve };
}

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
                        funding: { kind: 'home', size: 'small' }, launch } },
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
        // The parsed contract admits every schedule kind; this fixture always signs a once trigger.
        return { arm: { ...arm, trigger: scope.trigger }, accountSigningPublicKey };
    } finally {
        signingSeed.fill(0);
        delegateSeed.fill(0);
    }
}

describe('private provision broker arm route', () => {
    // The first Home database of a file migrates its template; the cases below then only copy it.
    beforeAll(async () => {
        const warm = await createLightSqliteHarness({ tempDirPrefix: 'private-provision-template-' });
        await warm.close();
    }, 120_000);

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

    it('authenticates the Home and exact operation before returning the pinned arm funding terms', async () => {
        const storage = await createBrokerTestDatabase();
        const brokerKey = await createXWingDraft11Recipient(random(32));
        const brokerId = 'private-broker';
        const homeId = `srv_${'q'.repeat(32)}`;
        const otherHomeId = `srv_${'r'.repeat(32)}`;
        const accountId = 'account-a';
        const fundingGrantId = 'funding-a';
        const recoverySecret = random(32);
        const accountBRecoverySecret = random(32);
        const submissionToken = randomBytes(32).toString('base64url');
        const otherSubmissionToken = randomBytes(32).toString('base64url');
        const bootstrapPool = new Pool({ connectionString: storage.url });
        const bootstrapStore = await connectPrivateProvisionBrokerStore(bootstrapPool);
        let closeBroker: (() => Promise<void>) | undefined;
        try {
            const { arm: rejectedArm, accountSigningPublicKey } = await createSignedArm({
                brokerId, homeId, accountId, fundingGrantId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey, recoverySecret,
            });
            const { arm } = await createSignedArm({
                brokerId, homeId, accountId, fundingGrantId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey, recoverySecret,
                scheduledAt: Date.now() - 1_000,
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
                databaseUrl: storage.url, brokerId,
                submissionTokens: [{ homeId, token: submissionToken }, { homeId: otherHomeId, token: otherSubmissionToken }],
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
            const readTerms = (token: string, operationId: string) => broker.app.inject({
                method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${token}` },
                payload: {
                    v: 1, brokerId, operation: 'managed.provision.funding', armId: arm.armId, operationId,
                    triggerId: arm.triggerId, occurrence: { v: 1, kind: 'schedule', scheduledFor: arm.trigger.schedule.scheduledAt },
                    runId: arm.runId, managedId: arm.managedId,
                },
            });
            for (const [token, operationId] of [
                [otherSubmissionToken, arm.operationId],
                [submissionToken, randomUUID()],
            ] as const) {
                const rejected = await readTerms(token, operationId);
                expect(rejected.statusCode).toBe(403);
                expect(rejected.json()).toMatchObject({ errorCode: 'broker_operation_unavailable' });
            }
            const terms = await readTerms(submissionToken, arm.operationId);
            expect(terms.statusCode).toBe(200);
            expect(terms.json()).toEqual({ resourceTier: 'standard_2vcpu_4gb', maxLeaseSeconds: 3_600 });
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

    it('answers Account-erasure cleanup of a provider-refused create from its record after Account close', async () => {
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const brokerKey = await createXWingDraft11Recipient(random(32));
        const brokerId = 'private-broker';
        const homeId = `srv_${'s'.repeat(32)}`;
        const accountId = 'account-refused';
        const fundingGrantId = 'funding-refused';
        const recoverySecret = random(32);
        const reservation = { providerId: 'e2b', e2bTemplateId: 'broker-funded-template', resourceTier: 'large_4vcpu_8gb',
            rateMicrosPerHour: 400_000, maxLeaseSeconds: 300, reservedCredits: 1_000, maxSpendMicros: 400_000 } as const;
        // Nothing exists at the provider, so answering this cleanup must not reach it.
        const providerFetch = vi.fn<typeof fetch>(async () => { throw new Error('provider must not be called'); });
        const app = fastify();
        try {
            const store = await connectPrivateProvisionBrokerStore(pool);
            const { arm, accountSigningPublicKey } = await createSignedArm({
                brokerId, homeId, accountId, fundingGrantId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey,
                privateKey: brokerKey.secretKey, recoverySecret, scheduledAt: Date.now() - 1_000,
            });
            await store.pinVerifiedEnrollment({ brokerId, homeId, accountId, fundingGrantId, wrappingKeyId: 'private-provision-key',
                wrappingPublicKey: encodeBase64(brokerKey.publicKey, 'base64url'), accountSigningPublicKey });
            await store.pinOperatorFundingGrant({ brokerId, homeId, accountId, fundingGrantId, billingAdjustmentKey: 'operator-grant-refused', ...reservation });
            await store.pinProviderCredential({ brokerId, providerId: 'e2b', envelope: await sealPrivateBrokerCredentialV1(
                { keyId: 'private-provision-key', publicKey: brokerKey.publicKey },
                privateProvisionBrokerE2bPoolCredentialBinding(brokerId), 'synthetic-e2b-pool-token', random,
            ) });
            registerPrivateProvisionBrokerRoutes(app, {
                brokerId, key: { keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey },
                store, authenticatedHome: request => request.headers['x-private-home'] === homeId ? homeId : undefined,
                fetchProvider: providerFetch,
            });
            const armed = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { arm } });
            expect(armed.statusCode, armed.body).toBe(200);
            const selector = { brokerId, homeId, accountId, fundingGrantId, armId: arm.armId, automationId: arm.automationId,
                templateVersion: arm.templateVersion, triggerId: arm.triggerId } as const;
            await expect(store.consumeProvision({ ...selector, scheduledFor: arm.trigger.schedule.scheduledAt, operationId: arm.operationId,
                digest: 'refused-create', leaseExpiresAt: Date.now() + 300_000, reservation })).resolves.toMatchObject({ kind: 'consumed' });
            await store.recordNativeProvisionResult(arm.operationId, { kind: 'rejected', code: 'credential_unavailable' });

            await store.closeAccountArms(homeId, accountId);

            const cleanup = (erasureAccountId: string) => app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { v: 1, operation: 'managed.lifecycle', brokerId, armId: arm.armId,
                    operationId: arm.operationId, runId: arm.runId, managedId: arm.managedId, intent: 'cleanup', erasureAccountId } });
            for (let attempt = 0; attempt < 2; attempt += 1) {
                const answered = await cleanup(accountId);
                expect(answered.statusCode, answered.body).toBe(200);
                expect(answered.json()).toEqual({ state: 'cleaned' });
            }
            expect((await cleanup('account-other')).statusCode).toBe(403);
            expect(providerFetch).not.toHaveBeenCalled();
            expect((await store.readPinnedArm(arm))?.arm.serializedArm).toBe('');
        } finally {
            recoverySecret.fill(0);
            await app.close();
            await pool.end();
            await storage.close();
        }
    });

    it.each(['success', 'failed bootstrap', 'lost create response', 'canceled by caller',
        'withdrawn arm', 'erasure before allocation', 'erasure during Broker outage', 'erasure across Broker removal',
        'erasure across incomplete Broker configuration', 'expired allocation never found',
        'expired allocation with provider error',
        'empty wallet', 'Home Stop', 'Broker without funding read', 'uncertain Home create', 'Home plan lapse'] as const)(
        'reconciles the exact funded E2B allocation after %s', async scenario => {
        const homeStop = scenario === 'Home Stop';
        const homeLapse = scenario === 'Home plan lapse';
        const emptyWallet = scenario === 'empty wallet';
        const oldBroker = scenario === 'Broker without funding read';
        const uncertainHomeCreate = scenario === 'uncertain Home create';
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        let poolReleased = false;
        const sql = vi.spyOn(pool, 'query');
        const brokerKey = await createXWingDraft11Recipient(random(32));
        const brokerId = 'private-broker';
        const homeId = `srv_${'o'.repeat(32)}`;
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
        let loseStartAnswer = false;
        let holdAtCreate: { status: string; resourceTier: string; expiresAt: Date } | null = null;
        let sandboxAbsent = false;
        let createdManagedId: string | undefined;
        let expectedMachineId: string | undefined;
        let expectedOperationId: string | undefined;
        let durableBeforeBootstrap: unknown;
        const bootstrapReached = deferredSignal();
        const releaseBootstrap = deferredSignal();
        const bootstrapEnded = deferredSignal();
        let guestSawCancellation = false;
        const requests: Request[] = [];
        const guestCommands: string[][] = [];
        const missingAllocation = scenario === 'expired allocation never found' || scenario === 'expired allocation with provider error';
        const providerFetch = vi.fn<typeof fetch>(async (input, init) => {
            const request = new Request(input, init);
            requests.push(request);
            const url = new URL(request.url);
            if (url.pathname === '/v2/sandboxes' && request.method === 'POST') {
                const body = await request.clone().json() as { metadata?: { 'happier-managed-id'?: string } };
                createdManagedId = body.metadata?.['happier-managed-id'];
                if (home && createdManagedId) {
                    holdAtCreate = await db.hostedSandboxLease.findUnique({ where: { managedMachineId: createdManagedId } });
                }
                if (missingAllocation) throw new TypeError('Connection closed before any sandbox was allocated');
                if (scenario === 'lost create response') throw new TypeError('Connection closed after allocation');
                return Response.json({ ...native, state: sandboxState,
                    metadata: { 'happier-managed-id': createdManagedId } }, { status: 201 });
            }
            if (url.pathname === '/v2/sandboxes' && request.method === 'GET') {
                if (scenario === 'expired allocation with provider error') return Response.json({}, { status: 503 });
                return Response.json(createdManagedId && !sandboxAbsent && !missingAllocation
                    ? [{ ...native, metadata: { 'happier-managed-id': createdManagedId } }] : []);
            }
            if (url.pathname === `/sandboxes/${native.sandboxID}` && request.method === 'GET') {
                if (sandboxAbsent) return Response.json([], { status: 404 });
                return Response.json({ ...native, state: sandboxState,
                    metadata: { 'happier-managed-id': createdManagedId } });
            }
            if (url.pathname === `/sandboxes/${native.sandboxID}` && request.method === 'DELETE') {
                // E2B answers a repeated delete of a removed sandbox with 404.
                if (sandboxAbsent) return Response.json({ message: 'not found' }, { status: 404 });
                sandboxAbsent = true;
                return new Response(null, { status: 204 });
            }
            if (url.pathname === `/v2/sandboxes/${native.sandboxID}/connect` && request.method === 'POST') {
                sandboxState = 'running';
                if (loseStartAnswer) return new Response(null, { status: 502 });
                return Response.json({ sandboxID: native.sandboxID, envdAccessToken: native.envdAccessToken });
            }
            if (url.pathname === `/sandboxes/${native.sandboxID}/pause` && request.method === 'POST') {
                sandboxState = 'paused';
                return new Response(null, { status: 204 });
            }
            if (url.pathname === '/process.Process/Start') {
                if (scenario !== 'success' && durableBeforeBootstrap === undefined) {
                    durableBeforeBootstrap = (await storage.database.query<{ operation: object }>(`SELECT to_jsonb(broker_provision_operation) AS operation
                        FROM broker_provision_operation WHERE operation_id = $1`, [expectedOperationId])).rows[0]?.operation ?? null;
                }
                if (scenario === 'canceled by caller') {
                    const observeAbort = () => { guestSawCancellation = true; releaseBootstrap.resolve(); };
                    request.signal.addEventListener('abort', observeAbort, { once: true });
                    bootstrapReached.resolve();
                    await releaseBootstrap.promise;
                    request.signal.removeEventListener('abort', observeAbort);
                    bootstrapEnded.resolve();
                }
                if (scenario !== 'success' && !homeStop && !homeLapse && !uncertainHomeCreate && scenario !== 'failed bootstrap') {
                    return Response.json({ error: 'guest bootstrap unavailable' }, { status: 503 });
                }
                const bytes = new Uint8Array(await request.arrayBuffer());
                const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1);
                const process = JSON.parse(new TextDecoder().decode(bytes.subarray(5, 5 + size))) as {
                    process?: { cmd?: string; args?: string[] };
                };
                guestCommands.push([process.process?.cmd ?? '', ...(process.process?.args ?? [])]);
                const output = process.process?.cmd === 'sh' && process.process.args?.[1]?.includes("'auth' 'enroll-remote'")
                    ? { kind: 'remote_home_enrollment_result', protocolVersion: 1, success: true,
                        homeServerIdentityId: homeId, machineId: expectedMachineId,
                        encryptionType: 'tokenOnly', pairingAuthentication: 'restrictedBootstrap', remoteProfileId: 'private-broker-profile' }
                    : scenario === 'failed bootstrap' ? { invalidInstallation: true } : installation;
                return new Response(nativeCommandOutput(Buffer.from(JSON.stringify(output)).toString('base64')), {
                    headers: { 'content-type': 'application/connect+json' },
                });
            }
            throw new Error(`Unexpected broker provider request ${request.method} ${url.pathname}`);
        });
        const store = await connectPrivateProvisionBrokerStore(pool);
        const app = fastify();
        const armWithdrawnBeforeAdmission = scenario === 'withdrawn arm';
        const eraseBeforeAllocation = scenario === 'erasure before allocation';
        const removeBrokerAfterErasure = scenario === 'erasure across Broker removal';
        const leaveBrokerIncompleteAfterErasure = scenario === 'erasure across incomplete Broker configuration';
        const eraseDuringBrokerOutage = scenario === 'erasure during Broker outage' || removeBrokerAfterErasure
            || leaveBrokerIncompleteAfterErasure;
        let home: Awaited<ReturnType<typeof createLightSqliteHarness>> | undefined;
        try {
            if (scenario === 'failed bootstrap' || armWithdrawnBeforeAdmission || eraseBeforeAllocation || eraseDuringBrokerOutage || homeStop || homeLapse || emptyWallet || oldBroker || uncertainHomeCreate) {
                home = await createLightSqliteHarness({ tempDirPrefix: 'private-provision-worker-', initAuth: true, initEncrypt: true,
                    env: { HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'nobody' }) } });
                // The fixture rotates the recovery seed by twelve before publishing its current key.
                recoverySecret.fill(94);
            }
            const owner = home ? await createRotatedE2eeAccount({ seed: 82 }) : undefined;
            const accountId = owner?.accountId ?? 'account-a';
            const { arm, accountSigningPublicKey } = await createSignedArm({
                brokerId, homeId, accountId, fundingGrantId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey,
                privateKey: brokerKey.secretKey, recoverySecret, scheduledAt: Date.now() - 1_000,
            });
            await store.pinVerifiedEnrollment({ brokerId, homeId, accountId, fundingGrantId,
                wrappingKeyId: 'private-provision-key', wrappingPublicKey: encodeBase64(brokerKey.publicKey, 'base64url'), accountSigningPublicKey });
            await store.pinOperatorFundingGrant({ brokerId, homeId, accountId, fundingGrantId, billingAdjustmentKey: 'operator-grant-a',
                providerId: 'e2b', e2bTemplateId: 'broker-funded-template', resourceTier: 'large_4vcpu_8gb',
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
            const beforeArm = sql.mock.calls.length;
            expect((await post({ arm })).statusCode).toBe(200);
            expect.soft(sql.mock.calls.length - beforeArm, 'arm reads enrollment, funding grant, and pool credential in one joined query before pinning').toBe(2);
            const withdrawalScope = {
                v: 1, brokerId, homeId, accountId, armId: arm.armId, automationId: arm.automationId,
                templateVersion: arm.templateVersion, triggerId: arm.triggerId,
            } as const;
            const signWithdrawal = async () => {
                const unsigned = { ...withdrawalScope, operation: 'withdraw', issuedAt: Date.now() } as const;
                return { ...unsigned, accountSignature: encodeBase64(await signInitialAccountMlDsa65Proof(
                    createPrivateProvisionBrokerArmWithdrawalSigningInputV1(unsigned), recoverySecret, random,
                ), 'base64url') };
            };
            if (armWithdrawnBeforeAdmission) expect((await post({ withdrawal: await signWithdrawal() })).statusCode).toBe(200);
            const request = {
                v: 1, operation: 'managed.provision', brokerId, armId: arm.armId, operationId: arm.operationId,
                triggerId: arm.triggerId, occurrence: { v: 1, kind: 'schedule', scheduledFor: arm.trigger.schedule.scheduledAt },
                runId: arm.runId, managedId: arm.managedId, leaseExpiresAt: Date.now() + 600_000,
            } as const;
            expectedOperationId = request.operationId;
            expectedMachineId = deriveManagedRestrictedMachineIdV1({
                homeId, accountId, managedId: arm.managedId, installationId: installation.installationId,
            });
            const beforeProvision = sql.mock.calls.length;
            const lifecycle = { v: 1, operation: 'managed.lifecycle', brokerId, armId: arm.armId,
                operationId: arm.operationId, runId: arm.runId, managedId: arm.managedId } as const;
            const cleanup = () => app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { ...lifecycle, intent: 'cleanup' } });
            if (eraseBeforeAllocation) {
                expect((await store.readPinnedArm(arm))?.arm.serializedArm).toContain(arm.envelope.ciphertext);
                // The test database serves one connection at a time: release the Home-side pool before the deployed Broker connects.
                await pool.end();
                poolReleased = true;
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://test-broker.invalid');
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'synthetic-home-submission');
                // The Home's Account erasure reaches the deployed Broker, whose account close owns never-admitted arms.
                const broker = await createPrivateDeploymentBroker({
                    databaseUrl: storage.url, brokerId, submissionTokens: [{ homeId, token: 'synthetic-home-submission' }],
                    key: { keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey },
                });
                const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
                    const address = new URL(String(url));
                    if (address.origin !== 'https://test-broker.invalid') {
                        // The deployed Broker reaches E2B through global fetch: record it as a provider call and refuse it.
                        requests.push(new Request(url, init));
                        return Response.json({}, { status: 503 });
                    }
                    const response = await broker.app.inject({ method: 'POST', url: address.pathname,
                        headers: { authorization: new Headers(init?.headers).get('authorization') ?? '', 'content-type': 'application/json' },
                        payload: String(init?.body) });
                    return new Response(response.body, { status: response.statusCode });
                });
                try {
                    await withAuthenticatedTestApp(homeApp => {
                        homeApp.decorate('disconnectAccountSockets', () => {});
                        registerAccountErasureRoute(homeApp);
                    }, async homeApp => {
                        const erased = await homeApp.inject({ method: 'POST', url: ACCOUNT_ERASURE_HTTP_PATH_V1,
                            headers: { 'x-test-user-id': accountId }, payload: { confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 } });
                        expect(erased.statusCode, erased.body).toBe(200);
                        expect(erased.json()).toMatchObject({ status: 'deleted' });
                    });
                    const next = await broker.app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                        headers: { authorization: 'Bearer synthetic-home-submission' }, payload: request });
                    expect.soft(next.statusCode, next.body).toBe(403);
                    expect.soft(requests).toEqual([]);
                } finally {
                    upstream.mockRestore();
                    await broker.close();
                }
                const inspectPool = new Pool({ connectionString: storage.url });
                try {
                    const inspected = await (await connectPrivateProvisionBrokerStore(inspectPool)).readPinnedArm(arm);
                    expect.soft(inspected?.arm.serializedArm ?? '').not.toContain(arm.envelope.ciphertext);
                } finally {
                    await inspectPool.end();
                }
                return;
            }
            const fundedPresetContent = { v: 1, name: 'Funded sandbox', funding: { kind: 'home', size: 'small' },
                launch: { provider: arm.provider, schemaVersion: 1, name: 'Sandbox', choices: {} } } as const;
            if (owner) {
                const census = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
                    ownerAccountId: accountId, accountIds: [], teamIds: [], groupIds: [], envelopes: [],
                }));
                const sealed = await sealManagedMachinePresetContentV1({ homeId, presetId: arm.presetId, mode: 'e2ee',
                    content: fundedPresetContent,
                    recipientCensus: census.recipients, randomBytes, actor: { accountId, readXWingPublicKey: async () => owner.currentRecipient.publicKey } });
                await db.managedMachinePreset.create({ data: { id: arm.presetId, homeId, custodianAccountId: accountId, name: 'Funded sandbox',
                    launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: sealed.content, recipients: [...sealed.recipients] }),
                } });
                await db.automation.create({ data: { id: arm.automationId, accountId, name: 'Funded sandbox', enabled: true,
                    templateVersion: arm.templateVersion, templateCiphertext: 'broker-test-workflow',
                    armedWorkflowGrant: { v: 1, homeId, accountId, automationId: arm.automationId, templateVersion: arm.templateVersion,
                        armingGrantId: arm.armId, resources: [], issuerMode: 'private_provision_broker', brokerArm: arm, tokenEpoch: 0,
                        recipientBindingDigest: encodeBase64(random(32), 'base64url') },
                } });
                const scheduledAt = new Date(request.occurrence.scheduledFor);
                await db.automationRun.create({ data: { id: arm.runId, accountId, automationId: arm.automationId, scheduledAt, dueAt: scheduledAt,
                    triggerId: arm.triggerId, causeTriggerKind: 'schedule', causeTriggerRevision: 1,
                    causeScheduledFor: scheduledAt, causeOccurredAt: scheduledAt,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: arm.triggerId, evidence: request.occurrence }),
                    executionInputEnvelope: 'broker-test-workflow',
                    admittedPresetPlacement: { kind: 'hosted', homeId, presetId: arm.presetId, templateVersion: arm.templateVersion },
                } });
                if (!emptyWallet) {
                    await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                        accountId, kind: 'purchased', credits: 10_000, key: 'funded-broker-test-credit',
                    }));
                }
                const { leaseExpiresAt: _deadline, ...requestCorrelation } = request;
                const fundingRequest = { ...requestCorrelation, operation: 'managed.provision.funding' };
                const run = () => db.automationRun.findUniqueOrThrow({ where: { id: arm.runId } });
                const lease = () => db.hostedSandboxLease.findUnique({ where: { managedMachineId: arm.managedId } });
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://test-broker.invalid');
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'synthetic-home-submission');
                const homeRequests: object[] = [];
                const brokerResponses: number[] = [];
                let brokerAvailable = true;
                let billingAvailable = false;
                let dropErasureCleanupReply = false;
                const cleanupAcknowledgements: string[] = [];
                const outsideAttempts: string[] = [];
                const accountCloses: boolean[] = [];
                const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
                    const address = new URL(String(url));
                    if (address.pathname === DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1) {
                        // Account erasure also closes the Account at the deployed Broker; its close blanks never-admitted arms.
                        accountCloses.push(brokerAvailable);
                        const close = JSON.parse(String(init?.body));
                        expect(close).toEqual({ operation: 'account.close', homeId, accountId });
                        if (!brokerAvailable) return Response.json({}, { status: 503 });
                        await store.closeAccountArms(close.homeId, close.accountId);
                        return Response.json({ ok: true });
                    }
                    if (eraseDuringBrokerOutage && address.hostname.endsWith('polar.sh') && address.pathname === '/v1/subscriptions/') {
                        outsideAttempts.push('billing');
                        expect(await db.account.findUnique({ where: { id: accountId } })).toBeNull();
                        if (!billingAvailable) return Response.json({}, { status: 503 });
                        return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
                    }
                    expect(String(url)).toBe(`https://test-broker.invalid${PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1}`);
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-home-submission');
                    const payload = JSON.parse(String(init?.body));
                    homeRequests.push(payload);
                    if (oldBroker && payload.operation === fundingRequest.operation) {
                        return Response.json({ ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable' }, { status: 400 });
                    }
                    if (!brokerAvailable) {
                        outsideAttempts.push('broker');
                        return Response.json({}, { status: 503 });
                    }
                    const response = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                        headers: { 'x-private-home': homeId, 'content-type': 'application/json' }, payload: String(init?.body) });
                    brokerResponses.push(response.statusCode);
                    if (dropErasureCleanupReply) {
                        expect(response.statusCode).toBe(200);
                        expect(response.json()).toMatchObject({ state: 'cleaned' });
                        dropErasureCleanupReply = false;
                        cleanupAcknowledgements.push(response.json().state);
                        throw new TypeError('Connection closed after Broker confirmed cleanup');
                    }
                    if (uncertainHomeCreate && payload.operation === 'managed.provision') {
                        expect(response.statusCode).toBe(200);
                        throw new TypeError('Connection closed after the provider create');
                    }
                    return new Response(response.body, { status: response.statusCode });
                });
                try {
                    const errors: unknown[] = [];
                    const drainWorker = async () => {
                        const worker = startHostedPresetWorker({ serverRole: 'all', onError: error => errors.push(error),
                        });
                        try { await worker.settled(); } finally { await worker.stop(); }
                    };
                    await drainWorker();
                    if (emptyWallet || oldBroker || armWithdrawnBeforeAdmission) {
                        expect(createdManagedId).toBeUndefined();
                        expect(await lease()).toBeNull();
                        expect(await run()).toMatchObject({ state: 'failed',
                            errorCode: emptyWallet ? 'insufficient_credits' : 'broker_operation_unavailable' });
                        expect(homeRequests).toEqual([fundingRequest]);
                        if (armWithdrawnBeforeAdmission) expect(brokerResponses).toEqual([403]);
                        await expect(store.readOutcome(arm.operationId)).resolves.toBeUndefined();
                        if (armWithdrawnBeforeAdmission) {
                            await expect(deleteAccountForErasure({ accountId })).resolves.toEqual({
                                status: 'deleted', unconfirmedExternalSteps: [],
                            });
                            expect(accountCloses).toEqual([true]);
                            await expect(store.readPinnedArm(arm)).resolves.toMatchObject({ withdrawn: true, arm: { serializedArm: '' } });
                            expect(await db.managedMachine.findUnique({ where: { id: arm.managedId } })).toBeNull();
                            expect(homeRequests).toEqual([fundingRequest]);
                            await expect(store.readOutcome(arm.operationId)).resolves.toBeUndefined();
                            expect(requests).toEqual([]);
                        }
                        return;
                    }
                    const held = await lease();
                    expect(holdAtCreate).toMatchObject({ status: 'reserved', resourceTier: 'large_4vcpu_8gb', expiresAt: held?.expiresAt });
                    const provisionRequest = { ...request, leaseExpiresAt: held?.expiresAt.getTime() };
                    const allocation = await store.readProvisionOperation({ brokerId, operationId: arm.operationId });
                    expect(allocation?.expiresAt).toBe(provisionRequest.leaseExpiresAt);
                    expect(homeRequests.slice(0, 2)).toEqual([fundingRequest, provisionRequest]);
                    if (homeLapse) {
                        expect(errors).toEqual([]);
                        expect(held).toMatchObject({ status: 'running' });
                        const planEndsAt = new Date(Date.now() - 1_000);
                        await db.account.update({ where: { id: accountId }, data: {
                            plan: 'plus', planSource: 'manual', planEndsAt, planRenews: false,
                        } });
                        await drainWorker();
                        expect(errors).toEqual([]);
                        expect(sandboxState).toBe('paused');
                        expect(await lease()).toMatchObject({ status: 'hibernated' });
                        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: arm.managedId } }))
                            .toMatchObject({ admittedInput: { hostedLifecycle: { state: 'stopped', lapsedAt: planEndsAt.getTime() } } });
                        return;
                    }
                    if (homeStop) {
                        expect(errors).toEqual([]);
                        expect(held).toMatchObject({ status: 'running', accountId });
                        // The funded guest's daemon starts after its Home registration, as on the Home-native path.
                        // Registration carries stdin (`sh -c '… auth enroll-remote …'`); daemon start runs as plain argv.
                        const enrolledAt = guestCommands.findIndex(argv => argv[0] === 'sh' && argv[2]?.includes("'auth' 'enroll-remote'"));
                        expect(enrolledAt).toBeGreaterThanOrEqual(0);
                        expect(guestCommands.slice(enrolledAt + 1).map(argv => argv.slice(1))).toContainEqual(['daemon', 'start', '--json']);
                        const machine = await db.managedMachine.findUniqueOrThrow({ where: { id: arm.managedId } });
                        expect(machine).toMatchObject({ allocation: 'bound', desired: 'start', controllerMachineId: null });
                        const startWorker = () => startHostedPresetWorker({ serverRole: 'all', onError: error => errors.push(error), });
                        const worker = startWorker();
                        const homeApp = createAuthenticatedTestApp({ authentication: 'real' });
                        registerManagedMachineRoutes(homeApp);
                        const ownerToken = await auth.createToken(accountId, undefined, {
                            signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                        });
                        const power = async (intent: 'start' | 'stop', expectedRevision: number, token = ownerToken) =>
                            homeApp.inject({ method: 'POST', url: '/v1/machines/managed/controller/admit-control',
                                headers: { authorization: `Bearer ${token}` },
                                payload: { action: MANAGED_POWER_SET_ACTION_ID_V1, requestId: randomUUID(),
                                    input: { homeId, managedId: machine.id, intent, when: 'now', expectedRevision } },
                            });
                        let hibernated: Awaited<ReturnType<typeof lease>> = null;
                        try {
                            try {
                                await worker.settled();
                                // The owner's App and CLI open the funded row from Home's read and the preset content they hold.
                                const read = await homeApp.inject({ method: 'POST', url: managedMachineActionEndpointPathV1('machines.managed.get'),
                                    headers: { authorization: `Bearer ${ownerToken}` }, payload: { homeId, managedId: machine.id } });
                                expect(read.statusCode, read.body).toBe(200);
                                const structural = unwrapManagedMachineReadV1(ManagedGetOutputV1Schema.parse(read.json()));
                                if (!isManagedOpaquePresetMachineV1(structural)) throw new Error('A funded row is an opaque preset row');
                                expect(hydrateManagedOpaquePresetMachineV1({ machine: structural, opened: fundedPresetContent }))
                                    .toMatchObject({ allocation: 'bound', resource: { value: { sandboxId: native.sandboxID } } });
                                const stop = async (actor: string) => power('stop', machine.intentRevision, await auth.createToken(actor, undefined, {
                                    signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                                }));
                                const other = await createRotatedE2eeAccount({ seed: 39 });
                                expect((await stop(other.accountId)).statusCode).toBe(403);
                                expect(sandboxState).toBe('running');
                                const stopped = await stop(accountId);
                                expect(stopped.statusCode).toBe(200);
                                expect(stopped.json()).toMatchObject({ machine: { id: machine.id, desired: 'stop', homeStop: true } });
                                await worker.settled();
                            } finally { await worker.stop(); }
                            expect(errors).toEqual([]);
                            expect(sandboxState).toBe('paused');
                            hibernated = await lease();
                            expect(hibernated).toMatchObject({ status: 'hibernated' });
                            // The owner's Start of the stopped funded Machine reopens the hold and the Broker resumes it.
                            const stoppedRow = await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } });
                            const started = await power('start', stoppedRow.intentRevision);
                            expect(started.statusCode, started.body).toBe(200);
                            expect(started.json()).toMatchObject({ machine: { id: machine.id, desired: 'start', homeStop: true } });
                            // A computer that is gone at the provider: the Start ends, and its hours are free again.
                            sandboxAbsent = true;
                            const goneAt = startWorker();
                            try { await goneAt.settled(); } finally { await goneAt.stop(); }
                            expect(errors.splice(0)).not.toEqual([]);
                            expect(await lease()).toMatchObject({ status: 'hibernated' });
                            const refused = await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } });
                            expect(refused).toMatchObject({ desired: 'stop', observation: { power: 'stopped' } });
                            sandboxAbsent = false;
                            expect((await power('start', refused.intentRevision)).statusCode).toBe(200);
                            // The Home restarts before the provider's answer arrives: the same hold and the same computer go on.
                            loseStartAnswer = true;
                            const interrupted = startWorker();
                            try { await interrupted.settled(); } finally { await interrupted.stop(); }
                            expect(errors.splice(0)).not.toEqual([]);
                            expect(sandboxState).toBe('running');
                            const waiting = await lease();
                            expect(waiting).toMatchObject({ status: 'reserved' });
                            // The person changes their mind meanwhile: the computer that may be running really stops.
                            const pending = await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } });
                            expect((await power('stop', pending.intentRevision)).statusCode).toBe(200);
                            const stopping = startWorker();
                            try { await stopping.settled(); } finally { await stopping.stop(); }
                            expect(errors).toEqual([]);
                            expect(sandboxState).toBe('paused');
                            expect(await lease()).toMatchObject({ status: 'hibernated' });
                            const again = await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } });
                            expect((await power('start', again.intentRevision)).statusCode).toBe(200);
                            const lost = startWorker();
                            try { await lost.settled(); } finally { await lost.stop(); }
                            expect(errors.splice(0)).not.toEqual([]);
                            const hold = await lease();
                            loseStartAnswer = false;
                            const restart = startWorker();
                            try { await restart.settled(); } finally { await restart.stop(); }
                            expect(await lease()).toMatchObject({ status: 'running', fenceToken: hold!.fenceToken });
                        } finally {
                            await homeApp.close();
                        }
                        expect(errors).toEqual([]);
                        expect(sandboxState).toBe('running');
                        expect(await lease()).toMatchObject({ status: 'running', startedAt: expect.any(Date),
                            fenceToken: expect.not.stringMatching(hibernated!.fenceToken) });
                        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } }))
                            .toMatchObject({ desired: 'start', observation: { power: 'running' } });
                        // A plan lapse stops the restarted allocation through the same Home stop worker.
                        await db.account.update({ where: { id: accountId }, data: {
                            plan: 'plus', planSource: 'manual', planEndsAt: new Date(Date.now() - 1_000), planRenews: false,
                        } });
                        const lapse = startWorker();
                        try { await lapse.settled(); } finally { await lapse.stop(); }
                        expect(errors).toEqual([]);
                        expect(sandboxState).toBe('paused');
                        expect(await lease()).toMatchObject({ status: 'hibernated' });
                        return;
                    }
                    // One bootstrap failure; a failure diff names any other error.
                    expect(errors.map(error => error instanceof Error ? error.message : String(error))).toEqual([expect.any(String)]);
                    const row = () => db.managedMachine.findUnique({ where: { id: arm.managedId } });
                    if (scenario !== 'failed bootstrap') {
                        // A failed bootstrap ends its Run, so Home's cleanup already settled it (asserted below).
                        expect(held).toMatchObject({ status: 'reserved', startedAt: null });
                        expect(await row()).toMatchObject({ allocation: 'may-exist' });
                    }
                    expect(durableBeforeBootstrap).toMatchObject({ result: { kind: 'bound' } });
                    expect(JSON.stringify(durableBeforeBootstrap)).toContain(native.sandboxID);
                    if (scenario === 'failed bootstrap') {
                        expect(await run()).toMatchObject({ state: 'failed', errorCode: 'provider_unavailable' });
                        expect(homeRequests).toEqual([fundingRequest, provisionRequest, { ...lifecycle, intent: 'cleanup' }]);
                        // A failed creation has no Broker receipt; Home still owns its Delete and Cancel.
                        expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: arm.managedId } })))
                            .toMatchObject({ homeStop: true });
                        // Home's cleanup ends the failed creation at once: no provider-side delete by hand.
                        expect(sandboxAbsent).toBe(true);
                        expect(await row()).toMatchObject({ allocation: 'confirmed-absent' });
                        expect(await lease()).toMatchObject({ status: 'failed', providerResourceId: native.sandboxID, settledCredits: 0 });
                        const entries = await db.sandboxCreditEntry.findMany({ where: { accountId } });
                        expect(entries.some(entry => entry.kind === 'provider_spend' && entry.credits > 0)).toBe(true);
                        expect(entries.some(entry => entry.credits < 0)).toBe(false);
                        return;
                    }
                    expect(await run()).toMatchObject({ state: 'queued' });
                    expect(await lease()).toMatchObject({ status: 'reserved' });
                    expect(homeRequests).toEqual([fundingRequest, provisionRequest]);
                    // Erasure keeps a live allocation only because the Broker is unreachable.
                    if (eraseDuringBrokerOutage) brokerAvailable = false;
                    await expect(cancelAutomationRun({ accountId, runId: arm.runId })).resolves.toMatchObject({ state: 'cancelled' });
                    await drainWorker();
                    expect(homeRequests).toEqual([fundingRequest, provisionRequest, { ...lifecycle, intent: 'cleanup' }]);
                    if (eraseDuringBrokerOutage) {
                        expect(await row()).toMatchObject({ allocation: 'may-exist' });
                        outsideAttempts.length = 0;
                        brokerAvailable = false;
                        vi.stubEnv('POLAR_ACCESS_TOKEN', 'polar_oat_erasure_test');
                        const result = await deleteAccountForErasure({ accountId });
                        expect(result).toMatchObject({ status: 'deleted', unconfirmedExternalSteps: expect.arrayContaining(['billing', 'cloud_machines']) });
                        expect(outsideAttempts).toEqual(['billing', 'broker']);
                        expect(accountCloses).toEqual([false]);
                        await expect(db.account.findUnique({ where: { id: accountId } })).resolves.toBeNull();
                        await expect(row()).resolves.toBeNull();
                        const marker = { key: `account-erasure.self.v1:${accountId}` };
                        const pending = await db.simpleCache.findUniqueOrThrow({ where: marker });
                        expect(pending.value).toContain(arm.operationId);
                        expect(pending.value).not.toContain(arm.envelope.ciphertext);
                        expect(pending.value).not.toContain(arm.accountSignature);
                        expect(pending.value).not.toContain(native.envdAccessToken);
                        if (leaveBrokerIncompleteAfterErasure) {
                            // Only the origin is removed: the submit token still names a Broker custody that never acknowledged.
                            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
                            billingAvailable = true;
                            await finishPendingAccountErasures();
                            expect(accountCloses).toEqual([false]);
                            const retained = await db.simpleCache.findUniqueOrThrow({ where: marker });
                            expect(JSON.parse(retained.value)).toMatchObject({ pending: expect.arrayContaining(['deployment_access']) });
                            return;
                        }
                        if (removeBrokerAfterErasure) {
                            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
                            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', undefined);
                            billingAvailable = true;
                            outsideAttempts.length = 0;
                            await finishPendingAccountErasures();
                            expect(outsideAttempts).toEqual(['billing']);
                            await expect(db.simpleCache.findUnique({ where: marker })).resolves.toBeNull();
                            expect(sandboxAbsent).toBe(false);
                            return;
                        }
                        const otherAccount = await createRotatedE2eeAccount({ seed: 93 });
                        const otherGrantId = 'funding-foreign';
                        const otherSecret = new Uint8Array(32).fill(105);
                        const other = await createSignedArm({ brokerId, homeId, accountId: otherAccount.accountId,
                            fundingGrantId: otherGrantId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey,
                            privateKey: brokerKey.secretKey, recoverySecret: otherSecret });
                        otherSecret.fill(0);
                        await store.pinVerifiedEnrollment({ brokerId, homeId, accountId: otherAccount.accountId,
                            fundingGrantId: otherGrantId, wrappingKeyId: 'private-provision-key',
                            wrappingPublicKey: encodeBase64(brokerKey.publicKey, 'base64url'),
                            accountSigningPublicKey: other.accountSigningPublicKey });
                        await store.pinOperatorFundingGrant({ brokerId, homeId, accountId: otherAccount.accountId,
                            fundingGrantId: otherGrantId, billingAdjustmentKey: 'operator-grant-foreign',
                            providerId: 'e2b', e2bTemplateId: 'broker-funded-template', resourceTier: 'large_4vcpu_8gb',
                            rateMicrosPerHour: 400_000, maxLeaseSeconds: 300, reservedCredits: 1_000, maxSpendMicros: 400_000 });
                        expect((await post({ arm: other.arm })).statusCode).toBe(200);
                        await expect(store.readPinnedArm(arm)).resolves.toMatchObject({
                            arm: { serializedArm: expect.stringContaining(arm.envelope.ciphertext) },
                        });
                        brokerAvailable = true;
                        dropErasureCleanupReply = true;
                        homeRequests.length = 0;
                        const operation = await store.readProvisionOperation({ brokerId, operationId: arm.operationId });
                        expect(operation?.expiresAt).toBeGreaterThan(Date.now());
                        const clock = vi.spyOn(Date, 'now').mockReturnValue(operation!.expiresAt + 1);
                        try {
                            await finishPendingAccountErasures();
                        } finally {
                            clock.mockRestore();
                        }
                        expect(homeRequests).toHaveLength(1);
                        expect(cleanupAcknowledgements).toEqual(['cleaned']);
                        expect(sandboxAbsent).toBe(true);
                        const shredded = await store.readPinnedArm(arm);
                        expect.soft(shredded?.arm.serializedArm === '', 'Broker must shred the erased Account arm before acknowledging cleanup').toBe(true);
                        await expect(db.simpleCache.findUnique({ where: marker })).resolves.not.toBeNull();
                        billingAvailable = true;
                        const nativeCalls = requests.length;
                        await finishPendingAccountErasures();
                        expect(homeRequests).toHaveLength(2);
                        const erasureCleanup = { ...lifecycle, intent: 'cleanup', erasureAccountId: accountId };
                        expect(homeRequests).toEqual([erasureCleanup, erasureCleanup]);
                        const foreignCleanup = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                            headers: { 'x-private-home': homeId }, payload: { ...erasureCleanup, erasureAccountId: otherAccount.accountId } });
                        expect(foreignCleanup.statusCode).toBe(403);
                        const mismatchedCleanup = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                            headers: { 'x-private-home': homeId }, payload: { ...erasureCleanup, operationId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' } });
                        expect(mismatchedCleanup.statusCode).toBe(403);
                        expect.soft(requests, 'Cleanup replay must use the persisted Broker outcome').toHaveLength(nativeCalls);
                        await expect(db.simpleCache.findUnique({ where: marker })).resolves.toBeNull();
                        await expect(store.readPinnedArm(other.arm)).resolves.toMatchObject({
                            withdrawn: false,
                            arm: { serializedArm: expect.stringContaining(other.arm.envelope.ciphertext) },
                        });
                        expect(requests.filter(candidate => candidate.method === 'POST' && new URL(candidate.url).pathname === '/v2/sandboxes')).toHaveLength(1);
                        return;
                    }
                    expect(sandboxAbsent).toBe(true);
                    expect(await row()).toMatchObject({ allocation: 'confirmed-absent' });
                    expect(await lease()).toMatchObject({ status: 'failed', providerResourceId: native.sandboxID, settledCredits: 0 });
                    expect(requests.filter(candidate => candidate.method === 'POST' && new URL(candidate.url).pathname === '/v2/sandboxes')).toHaveLength(1);
                } finally {
                    upstream.mockRestore();
                    vi.unstubAllEnvs();
                }
                return;
            }
            if (scenario === 'canceled by caller') {
                const url = await app.listen({ host: '127.0.0.1', port: 0 });
                const client = new AbortController();
                const posting = fetch(`${url}${PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1}`, {
                    method: 'POST', signal: client.signal, headers: { 'x-private-home': homeId, 'content-type': 'application/json' },
                    body: JSON.stringify(request),
                }).then(response => response.status, error => error instanceof Error ? error.name : String(error));
                try {
                    await Promise.race([bootstrapReached.promise, posting.then(result => { throw new Error(`Provision settled before guest bootstrap: ${result}`); })]);
                    client.abort();
                    expect(await posting).toBe('AbortError');
                    expect((await cleanup()).json()).toMatchObject({ state: 'cleaned' });
                    expect(sandboxAbsent).toBe(true);
                    await bootstrapEnded.promise;
                    expect(guestSawCancellation).toBe(true);
                    expect(JSON.stringify(durableBeforeBootstrap)).toContain(native.sandboxID);
                } finally {
                    client.abort();
                    releaseBootstrap.resolve();
                    if (durableBeforeBootstrap !== undefined) await bootstrapEnded.promise;
                }
                return;
            }
            const provisioned = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: request });
            if (missingAllocation) {
                expect(provisioned.statusCode).not.toBe(200);
                const persisted = await store.readProvisionOperation({ brokerId, operationId: arm.operationId });
                expect(persisted?.expiresAt).toBeGreaterThan(Date.now());
                expect((await cleanup()).statusCode).toBe(503);
                const clock = vi.spyOn(Date, 'now').mockReturnValue(persisted!.expiresAt + 1);
                try {
                    const requestsBeforeCleanup = requests.length;
                    const response = await cleanup();
                    expect(requests.slice(requestsBeforeCleanup).map(request => ({
                        method: request.method, path: new URL(request.url).pathname,
                    }))).toEqual([{ method: 'GET', path: '/v2/sandboxes' }]);
                    if (scenario === 'expired allocation with provider error') {
                        expect(response.statusCode).toBe(503);
                        expect(response.json()).not.toMatchObject({ state: 'cleaned' });
                    } else {
                        expect(response.statusCode).toBe(200);
                        expect(response.json()).toEqual({ state: 'cleaned' });
                    }
                } finally {
                    clock.mockRestore();
                }
                expect(requests.filter(candidate => candidate.method === 'POST' && new URL(candidate.url).pathname === '/v2/sandboxes')).toHaveLength(1);
                expect(requests.some(candidate => candidate.method === 'DELETE')).toBe(false);
                return;
            }
            if (scenario !== 'success') {
                expect(provisioned.statusCode).not.toBe(200);
                const cleaned = await cleanup();
                expect(cleaned.statusCode).toBe(200);
                expect(cleaned.json()).toMatchObject({ state: 'cleaned' });
                expect(requests.some(candidate => candidate.method === 'GET'
                    && new URL(candidate.url).pathname === '/v2/sandboxes')).toBe(true);
                expect(sandboxAbsent).toBe(true);
                expect(requests.filter(candidate => candidate.method === 'POST' && new URL(candidate.url).pathname === '/v2/sandboxes')).toHaveLength(1);
                return;
            }
            expect(provisioned.statusCode, requests.map(request => `${request.method} ${new URL(request.url).pathname}`).join(', '))
                .toBe(200);
            expect.soft(sql.mock.calls.length - beforeProvision, 'fresh provision records native acquisition and settles without reading back its signed receipt').toBe(4);
            const receipt = PrivateProvisionBrokerOperationReceiptV1Schema.parse(provisioned.json());
            expect(receipt).toMatchObject({ armId: arm.armId, runId: arm.runId, managedId: arm.managedId,
                installation, nativeResult: { kind: 'bound' } });
            expect(receipt.expiresAt).toBeGreaterThan(Date.now());
            expect(receipt.expiresAt).toBeLessThan(request.leaseExpiresAt);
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

            const cleaned = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { ...lifecycle, intent: 'cleanup' } });
            expect(cleaned.statusCode).toBe(200);
            expect(cleaned.json()).toMatchObject({ state: 'cleaned', providerResource: { sandboxId: native.sandboxID } });

            const forged = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { ...request, runId: randomUUID() } });
            expect(forged.statusCode).toBe(403);
            expect(requests.filter(candidate => candidate.method === 'POST' && new URL(candidate.url).pathname === '/v2/sandboxes')).toHaveLength(1);

            const withdrawal = await signWithdrawal();
            const beforeWithdrawal = sql.mock.calls.length;
            const withdrawn = await post({ withdrawal });
            expect(withdrawn.statusCode).toBe(200);
            expect.soft(sql.mock.calls.length - beforeWithdrawal, 'fresh withdrawal uses joined admission read and settles without reading back its signed receipt').toBe(3);
            expect(await verifyPrivateProvisionBrokerArmWithdrawalReceiptV1(withdrawn.json(), {
                ...withdrawalScope, delegatePublicKey: arm.armingDelegation.delegate.mlDsa65Pk,
            })).toBe(true);
            expect((await post({ withdrawal })).json()).toEqual(withdrawn.json());
        } finally {
            sql.mockRestore();
            recoverySecret.fill(0);
            installationSigning.secretKey.fill(0);
            installationRecipient.secretKey.fill(0);
            await home?.close();
            await app.close();
            if (!poolReleased) await pool.end();
            await storage.close();
        }
    });
});
