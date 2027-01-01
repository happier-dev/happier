import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import fastify from 'fastify';
import { Pool } from 'pg';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { signInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { automationRunGrantXWingContextV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { readRestrictedWorkflowRunClaimPlaintext } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { openMachineSecretGrantBoxV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import {
    createPrivateProvisionBrokerArmSigningInputV1, signPrivateProvisionBrokerArmWithdrawalV1, signPrivateProvisionBrokerPressV1,
    PRIVATE_PROVISION_BROKER_KEY_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
    PrivateProvisionBrokerOperationReceiptV1Schema, verifyPrivateProvisionBrokerArmWithdrawalReceiptV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedGetOutputV1Schema, managedMachineActionEndpointPathV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { hydrateManagedOpaquePresetMachineV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';

import { registerAccountErasureRoute } from '@/app/api/routes/auth/registerAccountErasureRoute';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { cancelAutomationRun } from '@/app/automations/automationRunService';
import { cancelWorkflowRun } from '@/app/workflows/workflowRunService';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerManagedMachineRoutes } from '@/app/machines/managed/managedRoutes';
import { projectManagedMachine } from '@/app/machines/managed/managedMachineProjection';
import { auth } from '@/app/auth/auth';
import { recordSandboxCreditEntryInTx } from '@/app/sandboxes/sandboxLedger';
import { registerHomeComputeRoutes } from '@/app/sandboxes/registerHomeComputeRoutes';
import { storeOpaquePresetLaunch } from '@/app/machines/managed/managedRows';
import { deleteAccountForErasure, finishPendingAccountErasures } from '@/app/plugins/data/accountDataErase';
import { homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { answerPlatformProbe } from '@/app/workers/hostedPlainGuest.testkit';
import { BROKER_RENTAL_HOME_PATH_V1 } from './privateBrokerRentalWire';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { computeProviderSettings, createSignedArm } from './privateProvisionBroker.testFixture';
import { closeBrokerAccount } from './privateBrokerAccountStore';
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
function nativeCommandOutput(stdout: string): Uint8Array<ArrayBuffer> {
    const chunks = [
        frame({ event: { start: { pid: 42 } } }),
        frame({ event: { data: { stdout, stderr: '' } } }),
        frame({ event: { end: { exited: true, exitCode: 0 } } }),
        frame({}, 2),
    ];
    return new Uint8Array(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))));
}

describe('private provision broker arm route', () => {
    // The first Home database of a file migrates its template; the cases below then only copy it.
    beforeAll(async () => {
        Object.assign(process.env, homeGuestCliEnv());
        const warm = await createLightSqliteHarness({ tempDirPrefix: 'private-provision-template-' });
        await warm.close();
    }, 120_000);

    it('pins only an arm whose signature and sealed setup say the same, and turns it off only with its own key', async () => {
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const brokerKey = await createXWingDraft11Recipient(random(32));
        const brokerId = 'private-broker';
        const homeId = `srv_${'p'.repeat(32)}`;
        const accountId = 'account-a';
        const recoverySecret = random(32);
        const foreignSecret = random(32);
        const store = await connectPrivateProvisionBrokerStore(pool);
        const app = fastify();
        const earlierKey = await createXWingDraft11Recipient(random(32));
        const signArm = ({ previousKey, ...overrides }: Partial<Parameters<typeof createSignedArm>[0]> & { previousKey?: boolean } = {}) => {
            const { publicKey, secretKey: privateKey } = previousKey ? earlierKey : brokerKey;
            return createSignedArm({ brokerId, homeId, accountId, recoverySecret,
                keyId: previousKey ? 'earlier-key' : 'private-provision-key', publicKey, privateKey, ...overrides });
        };
        try {
            const { arm, reference } = await signArm();
            registerPrivateProvisionBrokerRoutes(app, {
                brokerId, key: { keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey }, store,
                previousKeys: [{ keyId: 'earlier-key', publicKey: earlierKey.publicKey, privateKey: earlierKey.secretKey }],
                authenticatedHome: request => request.headers['x-private-home'] === homeId ? homeId : undefined,
            });
            const post = (payload: object, authenticatedHome: string | null = homeId) => app.inject({
                method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
                ...(authenticatedHome ? { headers: { 'x-private-home': authenticatedHome } } : {}), payload,
            });

            const untrustedTransport = await post({ arm }, null);
            expect(untrustedTransport.statusCode).toBe(403);
            await expect(store.readForm(brokerId, arm.armId)).resolves.toBeUndefined();

            const { accountSignature: _accountSignature, ...unsignedArm } = arm;
            const foreignSignature = encodeBase64(await signInitialAccountMlDsa65Proof(
                createPrivateProvisionBrokerArmSigningInputV1(unsignedArm), foreignSecret, random,
            ), 'base64url');
            const forged = await post({ arm: { ...arm, accountSignature: foreignSignature } });
            expect(forged.statusCode).toBe(403);
            expect(forged.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            await expect(store.readForm(brokerId, arm.armId)).resolves.toBeUndefined();

            const refused = {
                unreadable: (await signArm({ invalidEscrow: true })).arm,
                // The person signed something else than they sealed.
                otherPayer: (await signArm({ change: { funding: { ...arm.funding, teamId: 'team-a' } } })).arm,
                otherSize: (await signArm({ change: { funding: { kind: 'home', size: 'small' } } })).arm,
                otherSetup: (await signArm({ change: { setupDigest: arm.setupDigest } })).arm,
                longerThanADay: { ...arm, maxLeaseSeconds: 86_401 },
                otherHome: { ...arm, home: { ...arm.home, homeServerIdentityId: `srv_${'x'.repeat(32)}` } },
            };
            for (const [why, value] of Object.entries(refused)) {
                const response = await post({ arm: value });
                expect(response.statusCode, `${why}: ${response.body}`).toBe(400);
                await expect(store.readForm(brokerId, value.armId)).resolves.toBeUndefined();
            }
            for (const changed of [{ funding: { ...arm.funding, teamId: 'team-a' } }, { funding: { kind: 'home', size: 'small' } },
                { maxLeaseSeconds: 299 }, { startsAt: arm.startsAt - 1 }, { setupDigest: `sha256:${'0'.repeat(64)}` }]) {
                expect((await post({ arm: { ...arm, ...changed } })).statusCode, 'a change after the signature').toBe(403);
            }
            const accepted = await post({ arm });
            expect(accepted.statusCode).toBe(200);
            expect(accepted.json()).toEqual({ state: 'armed' });
            await expect(store.readForm(brokerId, arm.armId)).resolves.toMatchObject({
                withdrawn: false, form: { homeId, accountId },
            });
            expect((await post({ arm })).json(), 'a repeated save').toEqual({ state: 'armed' });

            // Nobody else can turn it off, also not with the Account key: only the App that made it has this one.
            const other = await signArm({ previousKey: true });
            const byAnother = await signPrivateProvisionBrokerArmWithdrawalV1(
                { ...reference, withdrawalSigningSeed: other.reference.withdrawalSigningSeed }, Date.now(), random);
            expect((await post({ withdrawal: byAnother })).statusCode).toBe(403);
            await expect(store.readForm(brokerId, arm.armId)).resolves.toMatchObject({ withdrawn: false });
            const withdrawn = await post({ withdrawal: await signPrivateProvisionBrokerArmWithdrawalV1(reference, Date.now(), random) });
            expect(await verifyPrivateProvisionBrokerArmWithdrawalReceiptV1(withdrawn.json(), reference)).toBe(true);
            await expect(store.readForm(brokerId, arm.armId)).resolves.toMatchObject({ withdrawn: true, form: { serializedArm: '' } });
            const again = await signPrivateProvisionBrokerArmWithdrawalV1(reference, Date.now(), random);
            expect((await post({ withdrawal: again })).json(), 'a lost receipt').toEqual(withdrawn.json());
            expect((await post({ arm })).statusCode, 'what is off stays off').toBe(409);

            // The Broker has a new key since. New forms use it; the ones from before still work and can be turned off.
            const key = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_KEY_HTTP_PATH_V1, payload: {} });
            expect(key.json()).toEqual({ brokerId, keyId: 'private-provision-key', publicKey: encodeBase64(brokerKey.publicKey, 'base64url') });
            expect((await post({ arm: other.arm })).json()).toEqual({ state: 'armed' });
            const otherWithdrawn = await post({ withdrawal: await signPrivateProvisionBrokerArmWithdrawalV1(other.reference, Date.now(), random) });
            expect(await verifyPrivateProvisionBrokerArmWithdrawalReceiptV1(otherWithdrawn.json(), other.reference)).toBe(true);
        } finally {
            recoverySecret.fill(0);
            foreignSecret.fill(0);
            await app.close();
            await pool.end();
            await storage.close();
        }
    });

    it('makes a computer only for the authenticated Home, the exact operation and an entry of its own list', async () => {
        const storage = await createBrokerTestDatabase();
        const brokerKey = await createXWingDraft11Recipient(random(32));
        const brokerId = 'private-broker';
        const homeId = `srv_${'q'.repeat(32)}`;
        const otherHomeId = `srv_${'r'.repeat(32)}`;
        const accountId = 'account-a';
        const recoverySecret = random(32);
        const accountBRecoverySecret = random(32);
        const submissionToken = randomBytes(32).toString('base64url');
        const otherSubmissionToken = randomBytes(32).toString('base64url');
        const providerFetch = vi.fn<typeof fetch>(async () => { throw new Error('provider must not be called'); });
        let closeBroker: (() => Promise<void>) | undefined;
        try {
            const { arm: rejectedArm } = await createSignedArm({
                brokerId, homeId, accountId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey, recoverySecret,
            });
            const { arm, reference, scheduledFor } = await createSignedArm({
                brokerId, homeId, accountId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey, recoverySecret,
                scheduledAt: Date.now() - 1_000,
            });
            const { arm: oldArm, scheduledFor: oldDue, operationId: oldOperation, reference: oldReference } = await createSignedArm({
                brokerId, homeId, accountId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey, recoverySecret,
                scheduledAt: Date.now() - 1_000, legacyWithoutRunKeySeed: true,
            });
            const { arm: otherHomeArm } = await createSignedArm({
                brokerId, homeId: otherHomeId, accountId: 'account-b', keyId: 'private-provision-key', publicKey: brokerKey.publicKey,
                privateKey: brokerKey.secretKey, recoverySecret: accountBRecoverySecret,
            });
            const broker = await createPrivateDeploymentBroker({
                databaseUrl: storage.url, brokerId, computeEnv: computeProviderSettings(['first'], 'e2b'), fetchProvider: providerFetch,
                submissionTokens: [{ homeId, token: submissionToken }, { homeId: otherHomeId, token: otherSubmissionToken }],
                key: { keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey },
            });
            closeBroker = broker.close;
            const submit = (token: string, value: typeof arm) => broker.app.inject({
                method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${token}` }, payload: { arm: value },
            });
            expect((await submit(randomBytes(32).toString('base64url'), rejectedArm)).statusCode).toBe(403);
            expect((await submit(submissionToken, otherHomeArm)).statusCode).toBe(403);

            const accepted = await submit(submissionToken, arm);
            expect(accepted.statusCode).toBe(200);
            expect(accepted.json()).toEqual({ state: 'armed' });
            const provision = (token: string, changed: object = {}) => broker.app.inject({
                method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, brokerId, operation: 'managed.provision', provider: 'elsewhere', leaseExpiresAt: Date.now() + 60_000,
                    armId: arm.armId, scheduledFor, ...changed },
            });
            expect((await provision(otherSubmissionToken)).statusCode).toBe(403);
            expect((await provision(submissionToken, { armId: rejectedArm.armId })).statusCode).toBe(409);
            const unknownEntry = await provision(submissionToken);
            expect(unknownEntry.statusCode, unknownEntry.body).toBe(200);
            expect(unknownEntry.json()).toEqual({ state: 'nothing_made', code: 'provider_unavailable' });
            // The clock of the person's device may run a little ahead.
            const pressedAt = Date.now() + 60_000;
            const press = await signPrivateProvisionBrokerPressV1(reference, pressedAt, random);
            const wrongSignature = await signPrivateProvisionBrokerPressV1({
                ...reference, withdrawalSigningSeed: encodeBase64(random(32), 'base64url'),
            }, pressedAt, random);
            const wrongTime = await provision(submissionToken, { scheduledFor: pressedAt - 1, press });
            const wrongSigner = await provision(submissionToken, { scheduledFor: pressedAt, press: wrongSignature });
            for (const refused of [wrongTime, wrongSigner]) {
                expect(refused.statusCode, refused.body).toBe(409);
                expect(refused.json()).toMatchObject({ errorCode: 'broker_operation_unavailable' });
            }
            // A valid off-schedule press advances to provider selection.
            const valid = await provision(submissionToken, { scheduledFor: pressedAt, press });
            expect(valid.statusCode, valid.body).toBe(200);
            expect(valid.json()).toEqual({ state: 'nothing_made', code: 'provider_unavailable' });
            const withdrawal = await signPrivateProvisionBrokerArmWithdrawalV1(reference, Date.now(), random);
            const retired = await broker.app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${submissionToken}` }, payload: { withdrawal } });
            expect(retired.statusCode, retired.body).toBe(200);
            const retiredPress = await signPrivateProvisionBrokerPressV1(reference, Date.now(), random);
            const afterWithdrawal = await provision(submissionToken, {
                scheduledFor: retiredPress.pressedAt, press: retiredPress, provider: 'first',
            });
            expect(afterWithdrawal.statusCode, afterWithdrawal.body).toBe(403);
            expect(afterWithdrawal.json()).toMatchObject({ errorCode: 'broker_operation_unavailable' });
            const previousPool = new Pool({ connectionString: storage.url });
            try {
                const previousStore = await connectPrivateProvisionBrokerStore(previousPool);
                expect(await previousStore.pinForm({ brokerId, homeId, accountId, armId: oldArm.armId,
                    serializedArm: JSON.stringify(oldArm) })).toBe(true);
                const stale = await provision(submissionToken, { armId: oldArm.armId, scheduledFor: oldDue, provider: 'first' });
                expect(stale.statusCode).toBe(409);
                expect(stale.json()).toMatchObject({ ok: false, errorCode: 'automation_rearm_required' });
                await expect(previousStore.readOperation(oldOperation)).resolves.toBeUndefined();
                const withdrawal = await signPrivateProvisionBrokerArmWithdrawalV1(oldReference, Date.now(), random);
                const retired = await broker.app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
                    headers: { authorization: `Bearer ${submissionToken}` }, payload: { withdrawal } });
                expect(retired.statusCode).toBe(200);
                await expect(verifyPrivateProvisionBrokerArmWithdrawalReceiptV1(retired.json(), oldReference)).resolves.toBe(true);
            } finally {
                await previousPool.end();
            }
            expect(providerFetch).not.toHaveBeenCalled();
            await closeBroker();
            closeBroker = undefined;
            const inspectPool = new Pool({ connectionString: storage.url });
            const inspectStore = await connectPrivateProvisionBrokerStore(inspectPool);
            try {
                await expect(inspectStore.readForm(brokerId, rejectedArm.armId)).resolves.toBeUndefined();
                await expect(inspectStore.readForm(brokerId, otherHomeArm.armId)).resolves.toBeUndefined();
                await expect(inspectStore.readForm(brokerId, arm.armId)).resolves.toMatchObject({ withdrawn: true });
            } finally {
                await inspectPool.end();
            }
        } finally {
            recoverySecret.fill(0);
            accountBRecoverySecret.fill(0);
            await closeBroker?.();
            await storage.close();
        }
    });

    it('ends a provider-refused create at its cleanup, also after Account close', async () => {
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        const brokerKey = await createXWingDraft11Recipient(random(32));
        const brokerId = 'private-broker';
        const homeId = `srv_${'s'.repeat(32)}`;
        const accountId = 'account-refused';
        const recoverySecret = random(32);
        // Nothing exists at the provider, so answering this cleanup must not reach it.
        const providerFetch = vi.fn<typeof fetch>(async () => { throw new Error('provider must not be called'); });
        const app = fastify();
        try {
            const store = await connectPrivateProvisionBrokerStore(pool);
            const { arm, scheduledFor, operationId } = await createSignedArm({
                brokerId, homeId, accountId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey,
                privateKey: brokerKey.secretKey, recoverySecret, scheduledAt: Date.now() - 1_000,
            });
            registerPrivateProvisionBrokerRoutes(app, {
                brokerId, key: { keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey },
                store, authenticatedHome: request => request.headers['x-private-home'] === homeId ? homeId : undefined,
                fetchProvider: providerFetch, computeEnv: computeProviderSettings(['first', 'second'], 'e2b'),
            });
            const armed = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { arm } });
            expect(armed.statusCode, armed.body).toBe(200);
            const leaseExpiresAt = Date.now() + 300_000;
            const consume = (provider: string) => store.consumeProvision({ brokerId, armId: arm.armId, scheduledFor, operationId,
                leaseExpiresAt, maxLeaseSeconds: arm.maxLeaseSeconds, provider,
                launch: { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, schemaVersion: 1, choices: {} } });
            await expect(consume('first')).resolves.toMatchObject({ kind: 'admitted' });
            await store.recordNativeProvisionResult(operationId, 'first', { kind: 'rejected', code: 'credential_unavailable' });

            const cleanup = (erasureAccountId?: string) => app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { v: 1, operation: 'managed.lifecycle', brokerId, armId: arm.armId,
                    scheduledFor, intent: 'cleanup',
                    ...(erasureAccountId ? { erasureAccountId } : {}) } });
            // The Home was told that nothing is there, so from here on no entry makes anything for this operation.
            expect((await cleanup()).json()).toEqual({ state: 'cleaned' });
            await expect(consume('second')).resolves.toBeNull();

            await closeBrokerAccount(pool, { homeId, accountId }, client => store.eraseAccountForms(client, homeId, accountId));

            for (let attempt = 0; attempt < 2; attempt += 1) {
                const answered = await cleanup(accountId);
                expect(answered.statusCode, answered.body).toBe(200);
                expect(answered.json()).toEqual({ state: 'cleaned' });
            }
            expect((await cleanup('account-other')).statusCode).toBe(403);
            expect(providerFetch).not.toHaveBeenCalled();
            expect((await store.readForm(brokerId, arm.armId))?.form.serializedArm).toBe('');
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
        'empty wallet', 'Home Stop', 'finished Run', 'uncertain Home create', 'Home plan lapse'] as const)(
        'reconciles the exact funded E2B allocation after %s', async scenario => {
        const homeStop = scenario === 'Home Stop';
        const finishedRun = scenario === 'finished Run';
        const homeLapse = scenario === 'Home plan lapse';
        const emptyWallet = scenario === 'empty wallet';
        const uncertainHomeCreate = scenario === 'uncertain Home create';
        const storage = await createBrokerTestDatabase();
        const pool = new Pool({ connectionString: storage.url });
        let poolReleased = false;
        const sql = vi.spyOn(pool, 'query');
        const brokerKey = await createXWingDraft11Recipient(random(32));
        const brokerId = 'private-broker';
        const homeId = `srv_${'o'.repeat(32)}`;
        const recoverySecret = random(32);
        const installationSigning = installationKeyPairFixture(random(32));
        const installationRecipient = await createXWingDraft11Recipient(random(32));
        const installation = {
            installationId: randomUUID(),
            installationMlDsa65Pk: encodeBase64(installationSigning.publicKey, 'base64url'),
            installationXWingPk: encodeBase64(installationRecipient.publicKey, 'base64url'),
        };
        const native = {
            sandboxID: 'sandbox-private-broker', templateID: 'happier-base', clientID: 'funded-project', envdVersion: '0.5.3',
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
        const guestCommands: string[] = [];
        let archiveDownloads = 0;
        const missingAllocation = scenario === 'expired allocation never found' || scenario === 'expired allocation with provider error';
        const providerFetch = vi.fn<typeof fetch>(async (input, init) => {
            const request = new Request(input, init);
            requests.push(request);
            const url = new URL(request.url);
            // What a new computer needs before its first command: the image in this size, and Happier from its Home.
            const template = /^\/templates\/(?:aliases\/)?(happier-base-[\w-]+)$/.exec(url.pathname)?.[1];
            if (template) return Response.json({ templateID: template, buildID: 'build-1', public: false, names: [template], aliases: [template],
                builds: [{ buildID: 'build-1', status: 'ready', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }] });
            if (url.pathname.startsWith('/v1/runtime/guest-cli/payloads/')) { archiveDownloads += 1; return new Response('archive'); }
            if (url.pathname === '/files') return Response.json([{ path: url.searchParams.get('path') }]);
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
            // A computer that already runs gets its full time again when somebody starts it (629658ffad0).
            if (url.pathname === `/sandboxes/${native.sandboxID}/timeout` && request.method === 'POST') return new Response(null, { status: 204 });
            if (url.pathname === `/sandboxes/${native.sandboxID}/pause` && request.method === 'POST') {
                sandboxState = 'paused';
                return new Response(null, { status: 204 });
            }
            if (url.pathname === '/process.Process/Start') {
                if (scenario !== 'success' && durableBeforeBootstrap === undefined) {
                    durableBeforeBootstrap = (await storage.database.query<{ operation: object }>(`SELECT to_jsonb(broker_computer_operation) AS operation
                        FROM broker_computer_operation WHERE operation_id = $1`, [expectedOperationId])).rows[0]?.operation ?? null;
                }
                if (scenario === 'canceled by caller') {
                    const observeAbort = () => { guestSawCancellation = true; releaseBootstrap.resolve(); };
                    request.signal.addEventListener('abort', observeAbort, { once: true });
                    bootstrapReached.resolve();
                    await releaseBootstrap.promise;
                    request.signal.removeEventListener('abort', observeAbort);
                    bootstrapEnded.resolve();
                }
                if (scenario !== 'success' && !homeStop && !finishedRun && !homeLapse && !uncertainHomeCreate && scenario !== 'failed bootstrap') {
                    return Response.json({ error: 'guest bootstrap unavailable' }, { status: 503 });
                }
                const bytes = new Uint8Array(await request.arrayBuffer());
                const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1);
                const process = JSON.parse(new TextDecoder().decode(bytes.subarray(5, 5 + size))) as {
                    process?: { cmd?: string; args?: string[] };
                };
                const command = [process.process?.cmd ?? '', ...(process.process?.args ?? [])].join(' ');
                guestCommands.push(command);
                if (!/installation-public-key|enroll-remote|\bdaemon\b.*\bstart\b/s.test(command)) {
                    // Putting Happier on the computer: the unpacking itself has its own tests.
                    return new Response(nativeCommandOutput(Buffer.from(answerPlatformProbe(command)
                        ?? (command.includes('mktemp -d') && !command.includes('sha256') ? '/root/.happier/bootstrap-upload.one\n' : '')).toString('base64')), {
                        headers: { 'content-type': 'application/connect+json' },
                    });
                }
                const output = command.includes('enroll-remote')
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
            if (scenario === 'failed bootstrap' || armWithdrawnBeforeAdmission || eraseBeforeAllocation || eraseDuringBrokerOutage || homeStop || finishedRun || homeLapse || emptyWallet || uncertainHomeCreate) {
                home = await createLightSqliteHarness({ tempDirPrefix: 'private-provision-worker-', initAuth: true, initEncrypt: true,
                    env: { ...computeProviderSettings(['first'], 'e2b'), HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'nobody' }) } });
                // The fixture rotates the recovery seed by twelve before publishing its current key.
                recoverySecret.fill(94);
            }
            const owner = home ? await createRotatedE2eeAccount({ seed: 82 }) : undefined;
            const accountId = owner?.accountId ?? 'account-a';
            // A saved Workflow with another one inside, as the person's device opened both.
            const [savedRef, insideRef] = [randomUUID(), randomUUID()];
            const version = (blocks: readonly unknown[]) => ({ definition: WorkflowDefinitionV1Schema.parse({ version: 1, blocks }),
                revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: { kind: 'person' as const, accountId } });
            const workflowCopy = {
                target: { ref: savedRef, metadata: { title: 'Nightly' }, ...version([{ kind: 'workflow', id: 'inside', workflowRef: insideRef, input: {} }]) },
                children: { [insideRef]: version([{ kind: 'wait', id: 'inner', document: { text: 'Wait', references: [], attachments: [] } }]) },
            };
            if (scenario === 'success') {
                workflowCopy.target.definition = WorkflowDefinitionV1Schema.parse({ ...workflowCopy.target.definition,
                    observationFingerprint: { kind: 'literal', value: 'A' },
                });
            }
            const { arm, reference, scheduledFor, runId, operationId, managedId } = await createSignedArm({ workflowCopy,
                brokerId, homeId, accountId, keyId: 'private-provision-key', publicKey: brokerKey.publicKey,
                privateKey: brokerKey.secretKey, recoverySecret, scheduledAt: Date.now() - 1_000,
            });
            registerPrivateProvisionBrokerRoutes(app, {
                brokerId, key: { keyId: 'private-provision-key', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey },
                store, authenticatedHome: request => request.headers['x-private-home'] === homeId ? homeId : undefined,
                fetchProvider: providerFetch, computeEnv: computeProviderSettings(['first'], 'e2b'),
            });
            const post = (payload: object) => app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload });
            expect((await post({ arm })).statusCode).toBe(200);
            expect.soft((await post({ arm })).statusCode, 'retrying the signed form succeeds').toBe(200);
            const signWithdrawal = () => signPrivateProvisionBrokerArmWithdrawalV1(reference, Date.now(), random);
            if (armWithdrawnBeforeAdmission) expect((await post({ withdrawal: await signWithdrawal() })).statusCode).toBe(200);
            const request = {
                v: 1, operation: 'managed.provision', brokerId, armId: arm.armId, scheduledFor, provider: 'first', leaseExpiresAt: Date.now() + 600_000,
            } as const;
            expectedOperationId = operationId;
            expectedMachineId = deriveManagedRestrictedMachineIdV1({
                homeId, accountId, managedId, installationId: installation.installationId,
            });
            const beforeProvision = sql.mock.calls.length;
            const lifecycle = { v: 1, operation: 'managed.lifecycle', brokerId, armId: arm.armId, scheduledFor } as const;
            const cleanup = () => app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { ...lifecycle, intent: 'cleanup' } });
            if (eraseBeforeAllocation) {
                expect((await store.readForm(brokerId, arm.armId))?.form.serializedArm).toContain(arm.envelope.ciphertext);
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
                    const inspected = await (await connectPrivateProvisionBrokerStore(inspectPool)).readForm(brokerId, arm.armId);
                    expect.soft(inspected?.form.serializedArm ?? '').not.toContain(arm.envelope.ciphertext);
                } finally {
                    await inspectPool.end();
                }
                return;
            }
            const fundedPresetContent = { v: 1, name: 'Funded sandbox', funding: { kind: 'home', size: 'standard' } } as const;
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
                const scheduledAt = new Date(scheduledFor);
                await db.automationRun.create({ data: { id: runId, accountId, automationId: arm.automationId, scheduledAt, dueAt: scheduledAt,
                    triggerId: arm.triggerId, causeTriggerKind: 'schedule', causeTriggerRevision: 1,
                    causeScheduledFor: scheduledAt, causeOccurredAt: scheduledAt,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: arm.triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } }),
                    executionInputEnvelope: 'broker-test-workflow',
                    admittedPresetPlacement: { kind: 'hosted', homeId, presetId: arm.presetId, templateVersion: arm.templateVersion },
                } });
                await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                    accountId, kind: 'purchased', credits: 10_000, key: 'funded-broker-test-credit',
                }));
                // Someone who never had hours is told that this Home starts none; here they are used up.
                if (emptyWallet) await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                    accountId, kind: 'adjustment', bucket: 'purchased', credits: -10_000, key: 'spent-broker-test-credit',
                }));
                const run = () => db.automationRun.findUniqueOrThrow({ where: { id: runId } });
                const lease = () => db.hostedSandboxLease.findUnique({ where: { managedMachineId: managedId } });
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
                        await closeBrokerAccount(pool, { homeId, accountId }, client => store.eraseAccountForms(client, homeId, accountId));
                        return Response.json({ ok: true });
                    }
                    if (eraseDuringBrokerOutage && address.hostname.endsWith('polar.sh') && address.pathname === '/v1/subscriptions/') {
                        outsideAttempts.push('billing');
                        expect(await db.account.findUnique({ where: { id: accountId } })).toBeNull();
                        if (!billingAvailable) return Response.json({}, { status: 503 });
                        return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
                    }
                    expect(address.origin).toBe('https://test-broker.invalid');
                    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-home-submission');
                    const payload = JSON.parse(String(init?.body));
                    if (address.pathname === BROKER_RENTAL_HOME_PATH_V1 && payload.command === 'due' && payload.managedIds.length === 0) {
                        expect(payload.homeId).toBe(homeId);
                        return brokerAvailable ? Response.json({ ok: true, result: { standingManagedIds: [] } })
                            : Response.json({}, { status: 503 });
                    }
                    expect(address.pathname).toBe(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1);
                    homeRequests.push(payload);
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
                    if (emptyWallet || armWithdrawnBeforeAdmission) {
                        expect(createdManagedId).toBeUndefined();
                        expect(await run()).toMatchObject({ state: 'failed',
                            errorCode: emptyWallet ? 'insufficient_credits' : 'broker_operation_unavailable' });
                        // The Home asks its own hours first. The Broker's refusal frees them again.
                        const asked = emptyWallet ? [] : [{ ...request, leaseExpiresAt: expect.any(Number) }, { ...lifecycle, intent: 'cleanup' }];
                        expect(homeRequests).toEqual(asked);
                        if (emptyWallet) expect(await lease()).toBeNull();
                        else expect(await lease()).toMatchObject({ status: 'failed', settledCredits: 0 });
                        if (armWithdrawnBeforeAdmission) expect(brokerResponses).toEqual([403, 200]);
                        await expect(store.readOperation(operationId)).resolves.toBeUndefined();
                        if (armWithdrawnBeforeAdmission) {
                            await expect(deleteAccountForErasure({ accountId })).resolves.toEqual({
                                status: 'deleted', unconfirmedExternalSteps: [],
                            });
                            expect(accountCloses).toEqual([true]);
                            await expect(store.readForm(brokerId, arm.armId)).resolves.toMatchObject({ withdrawn: true, form: { serializedArm: '' } });
                            expect(await db.managedMachine.findUnique({ where: { id: managedId } })).toBeNull();
                            expect(homeRequests).toEqual(asked);
                            await expect(store.readOperation(operationId)).resolves.toBeUndefined();
                            expect(requests).toEqual([]);
                        }
                        return;
                    }
                    const held = await lease();
                    expect(holdAtCreate).toMatchObject({ status: 'reserved', resourceTier: 'large_4vcpu_8gb', expiresAt: held?.expiresAt });
                    const provisionRequest = { ...request, leaseExpiresAt: held?.expiresAt.getTime() };
                    const allocation = await store.readOperation(operationId);
                    expect(allocation?.expiresAt).toBe(scheduledFor + arm.maxLeaseSeconds * 1_000);
                    expect(homeRequests[0]).toEqual(provisionRequest);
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
                        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } }))
                            .toMatchObject({ admittedInput: { hostedLifecycle: { state: 'stopped', lapsedAt: planEndsAt.getTime() } } });
                        return;
                    }
                    if (finishedRun) {
                        expect(errors).toEqual([]);
                        const { enrolledMachineId } = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
                        await db.machine.update({ where: { id: enrolledMachineId! }, data: { active: true, lastActiveAt: new Date(), daemonStateVersion: 1 } });
                        await db.hostedSandboxLease.update({ where: { managedMachineId: managedId }, data: { startedAt: new Date(Date.now() - 60_000) } });
                        const cleanups = () => homeRequests.filter(sent => 'intent' in sent && sent.intent === 'cleanup').length;
                        const worker = startHostedPresetWorker({ serverRole: 'all', onError: error => errors.push(error) });
                        try {
                            await worker.settled();
                            // A Run that waits for its person's answer goes on later, on this computer.
                            const waiting = await db.automationRun.update({ where: { id: runId }, data: {
                                state: 'waiting_for_review', workflowCustodyState: 'pending', managedCreationId: managedId } });
                            await drainWorker();
                            expect(cleanups()).toBe(0);
                            // Its own end is the wake. While the Broker can't be reached the computer stays, and so does its hold.
                            brokerAvailable = false;
                            await cancelWorkflowRun({ accountId, runId, expectedRevision: waiting.revision });
                            await worker.settled();
                            expect(cleanups()).toBeGreaterThan(0);
                            expect(errors.splice(0)).not.toEqual([]);
                            expect(await lease()).toMatchObject({ status: 'running', expiresAt: held!.expiresAt });
                        } finally { await worker.stop(); }
                        brokerAvailable = true;
                        // A stopped Run waits for nothing. One that ended by itself waits while a Session on it still answers:
                        // its last messages are not at the Home yet.
                        await db.automationRun.update({ where: { id: runId }, data: { state: 'succeeded' } });
                        const binding = { homeId, accountId, sessionId: 'finished-run-session', machineId: enrolledMachineId!, installationId: installation.installationId };
                        await db.session.create({ data: { id: binding.sessionId, tag: binding.sessionId, accountId, metadata: '{}',
                            runtimeMachineTarget: binding, latestTurnStatus: 'in_progress' } });
                        const asked = cleanups();
                        await drainWorker();
                        expect(cleanups()).toBe(asked);
                        expect(sandboxAbsent).toBe(false);
                        await db.session.update({ where: { id: binding.sessionId }, data: { latestTurnStatus: 'completed' } });
                        // An Agent that still asks its person holds nothing: the Run it asked for is over.
                        const asking = { ...binding, sessionId: 'finished-run-question' };
                        await db.session.create({ data: { id: asking.sessionId, tag: asking.sessionId, accountId, metadata: '{}',
                            runtimeMachineTarget: asking, latestTurnStatus: 'in_progress', pendingPermissionRequestCount: 1 } });
                        await drainWorker();
                        expect(errors).toEqual([]);
                        expect(sandboxAbsent).toBe(true);
                        const settled = await lease();
                        expect(settled).toMatchObject({ status: 'settled' });
                        // The minute it ran is paid; the rest of the hold comes back.
                        expect(settled!.settledCredits).toBeGreaterThan(0);
                        expect(settled!.settledCredits).toBeLessThan(held!.reservedCredits / 2);
                        const paid = await db.sandboxCreditEntry.findMany({ where: { accountId, credits: { lt: 0 } } });
                        expect(paid.reduce((sum, entry) => sum - entry.credits, 0)).toBe(settled!.settledCredits);
                        return;
                    }
                    if (homeStop) {
                        expect(errors).toEqual([]);
                        expect(held).toMatchObject({ status: 'running', accountId });
                        // The funded guest's daemon starts after its Home registration, as on the Home-native path.
                        const enrolledAt = guestCommands.findIndex(command => command.includes('enroll-remote'));
                        expect(enrolledAt).toBeGreaterThanOrEqual(0);
                        expect(guestCommands.slice(enrolledAt + 1)).toEqual([expect.stringMatching(/\bdaemon\b.*\bstart\b/s)]);
                        const machine = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
                        expect(machine).toMatchObject({ allocation: 'bound', desired: 'start', controllerMachineId: null });
                        const startWorker = () => startHostedPresetWorker({ serverRole: 'all', onError: error => errors.push(error), });
                        const worker = startWorker();
                        const homeApp = createAuthenticatedTestApp({ authentication: 'real' });
                        registerManagedMachineRoutes(homeApp);
                        registerHomeComputeRoutes(homeApp);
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
                                    .toMatchObject({ allocation: 'bound', resource: { value: { sandboxId: native.sandboxID } },
                                        launch: { name: 'Funded sandbox', provider: { localId: 'e2b' } } });
                                const stop = async (actor: string) => power('stop', machine.intentRevision, await auth.createToken(actor, undefined, {
                                    signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                                }));
                                const other = await createRotatedE2eeAccount({ seed: 39 });
                                expect((await stop(other.accountId)).statusCode).toBe(403);
                                expect(sandboxState).toBe('running');
                                const operatorStop = async (actor: string) => homeApp.inject({ method: 'POST', url: '/v1/home/compute/machines/stop',
                                    headers: { authorization: `Bearer ${await auth.createToken(actor, undefined, {
                                        signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
                                    })}` }, payload: { managedId: machine.id } });
                                expect((await operatorStop(other.accountId)).statusCode).toBe(403);
                                const operator = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
                                const stopped = await operatorStop(operator.id);
                                expect(stopped.statusCode, stopped.body).toBe(200);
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
                    const row = () => db.managedMachine.findUnique({ where: { id: managedId } });
                    if (scenario !== 'failed bootstrap') {
                        // A failed bootstrap ends its Run, so Home's cleanup already settled it (asserted below).
                        expect(held).toMatchObject({ status: 'reserved', startedAt: null });
                        expect(await row()).toMatchObject({ allocation: 'may-exist' });
                    }
                    expect(durableBeforeBootstrap).toMatchObject({ result: { kind: 'bound' } });
                    expect(JSON.stringify(durableBeforeBootstrap)).toContain(native.sandboxID);
                    if (scenario === 'failed bootstrap') {
                        expect(await run()).toMatchObject({ state: 'failed', errorCode: 'provider_unavailable' });
                        expect(homeRequests).toEqual([provisionRequest, { ...lifecycle, intent: 'cleanup' }]);
                        // A failed creation has no Broker receipt; Home still owns its Delete and Cancel.
                        expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } })))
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
                    expect(homeRequests).toEqual([provisionRequest]);
                    // Erasure keeps a live allocation only because the Broker is unreachable.
                    if (eraseDuringBrokerOutage) brokerAvailable = false;
                    await expect(cancelAutomationRun({ accountId, runId })).resolves.toMatchObject({ state: 'cancelled' });
                    await drainWorker();
                    expect(homeRequests).toEqual([provisionRequest, { ...lifecycle, intent: 'cleanup' }]);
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
                        expect(pending.value).toContain(`"scheduledFor":${scheduledFor}`);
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
                            // Both settings are missing for one sweep, then the same Broker is back.
                            const origin = process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN;
                            const submitToken = process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN;
                            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', undefined);
                            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', undefined);
                            outsideAttempts.length = 0;
                            await finishPendingAccountErasures();
                            expect(outsideAttempts).toEqual(['billing']);
                            const retained = await db.simpleCache.findUniqueOrThrow({ where: marker });
                            expect(JSON.parse(retained.value)).toEqual(JSON.parse(pending.value));
                            expect(sandboxAbsent).toBe(false);
                            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', origin);
                            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', submitToken);
                        }
                        const otherAccount = await createRotatedE2eeAccount({ seed: 93 });
                                        const otherSecret = new Uint8Array(32).fill(105);
                        const other = await createSignedArm({ brokerId, homeId, accountId: otherAccount.accountId,
                            keyId: 'private-provision-key', publicKey: brokerKey.publicKey,
                            privateKey: brokerKey.secretKey, recoverySecret: otherSecret });
                        otherSecret.fill(0);
                                                expect((await post({ arm: other.arm })).statusCode).toBe(200);
                        await expect(store.readForm(brokerId, arm.armId)).resolves.toMatchObject({
                            form: { serializedArm: expect.stringContaining(arm.envelope.ciphertext) },
                        });
                        brokerAvailable = true;
                        dropErasureCleanupReply = true;
                        homeRequests.length = 0;
                        const operation = await store.readOperation(operationId);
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
                        const shredded = await store.readForm(brokerId, arm.armId);
                        expect.soft(shredded?.form.serializedArm === '', 'Broker must shred the erased Account arm before acknowledging cleanup').toBe(true);
                        await expect(db.simpleCache.findUnique({ where: marker })).resolves.not.toBeNull();
                        billingAvailable = true;
                        const nativeCalls = requests.length;
                        await finishPendingAccountErasures();
                        expect(homeRequests).toHaveLength(2);
                        expect(accountCloses).toEqual([false, true]);
                        const erasureCleanup = { ...lifecycle, intent: 'cleanup', erasureAccountId: accountId };
                        expect(homeRequests).toEqual([erasureCleanup, erasureCleanup]);
                        const foreignCleanup = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                            headers: { 'x-private-home': homeId }, payload: { ...erasureCleanup, erasureAccountId: otherAccount.accountId } });
                        expect(foreignCleanup.statusCode).toBe(403);
                        const mismatchedCleanup = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                            headers: { 'x-private-home': homeId }, payload: { ...erasureCleanup, armId: other.arm.armId } });
                        expect(mismatchedCleanup.statusCode).toBe(403);
                        expect.soft(requests, 'Cleanup replay must use the persisted Broker outcome').toHaveLength(nativeCalls);
                        await expect(db.simpleCache.findUnique({ where: marker })).resolves.toBeNull();
                        await expect(store.readForm(brokerId, other.arm.armId)).resolves.toMatchObject({
                            withdrawn: false,
                            form: { serializedArm: expect.stringContaining(other.arm.envelope.ciphertext) },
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
            const beforeSubmission = Date.now();
            const provisioned = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: request });
            const afterSubmission = Date.now();
            if (missingAllocation) {
                expect(provisioned.statusCode).not.toBe(200);
                const persisted = await store.readOperation(operationId);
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
                const creates = requests.filter(candidate => candidate.method === 'POST' && new URL(candidate.url).pathname === '/v2/sandboxes');
                expect(creates).toHaveLength(1);
                if (scenario === 'lost create response') {
                    const body = await creates[0].json();
                    if (!body || typeof body !== 'object' || !('timeout' in body) || typeof body.timeout !== 'number' || !('autoPause' in body)) {
                        throw new Error('Expected a sandbox create body with timeout and autoPause');
                    }
                    const { timeout, autoPause } = body;
                    expect(autoPause).toBe(false);
                    expect(timeout).toBeLessThan(3600);
                    expect(cleaned.json()).toMatchObject({ providerResource: { sandboxId: native.sandboxID } });
                }
                return;
            }
            expect(provisioned.statusCode, requests.map(request => `${request.method} ${new URL(request.url).pathname}`).join(', '))
                .toBe(200);
            expect.soft(sql.mock.calls.length - beforeProvision, 'fresh provision reads the form, admits, records the native result and settles without reading back its receipt').toBe(4);
            const receipt = PrivateProvisionBrokerOperationReceiptV1Schema.parse(provisioned.json());
            expect(receipt).toMatchObject({ armId: arm.armId, scheduledFor, hostedRunDelivery: { runId, managedId },
                installation, nativeResult: { kind: 'bound' } });
            expect(receipt.expiresAt).toBeGreaterThan(Date.now());
            // The new computer opens the start the Broker sealed for it, as its first claim does.
            const { hostedRunDelivery: delivery } = receipt;
            const opened = await openMachineSecretGrantBoxV1({ sealedContent: delivery.sealedContent,
                recipientXWingSeed: installationRecipient.secretKey, context: automationRunGrantXWingContextV1(delivery) });
            expect(opened && readRestrictedWorkflowRunClaimPlaintext(opened, delivery)).toMatchObject({
                accountId, runId, automationRunId: runId, definition: { inlineDefinition: { blocks: [{ id: 'wait' }] } }, workflowCopy,
                recipientKeyEnvelopes: [{ recipientAccountId: accountId }],
                observationReservation: { triggerId: arm.triggerId, key: expect.any(String) },
            });
            expect(receipt.expiresAt).toBeLessThan(request.leaseExpiresAt);
            const create = requests.find(candidate => candidate.method === 'POST' && new URL(candidate.url).pathname === '/v2/sandboxes');
            expect(create).toBeDefined();
            const createBody = await create!.json() as Record<string, unknown>;
            expect(createBody).toMatchObject({
                templateID: expect.stringMatching(/^happier-base-/),
                autoPause: false,
                timeout: expect.any(Number),
            });
            expect(createBody.timeout).toBeGreaterThanOrEqual(Math.ceil((receipt.expiresAt - afterSubmission) / 1000));
            expect(createBody.timeout).toBeLessThanOrEqual(Math.ceil((receipt.expiresAt - beforeSubmission) / 1000));
            expect(createBody).not.toHaveProperty('autoPauseMemory');
            expect(create!.headers.get('x-api-key')).toBe('key-of-first');
            expect(JSON.stringify(receipt)).not.toContain('key-of-first');
            const replay = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: request });
            expect(replay.statusCode).toBe(200);
            expect(replay.json()).toEqual(receipt);

            sandboxState = 'paused';
            const wakeClock = vi.spyOn(Date, 'now').mockReturnValue(receipt.expiresAt - 22_500);
            try {
                const woken = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                    headers: { 'x-private-home': homeId }, payload: { ...lifecycle, intent: 'start' } });
                expect(woken.statusCode).toBe(200);
                expect(woken.json()).toEqual({ state: 'started' });
                const connect = requests.find(candidate => candidate.method === 'POST'
                    && new URL(candidate.url).pathname === `/v2/sandboxes/${native.sandboxID}/connect`);
                expect(connect).toBeDefined();
                expect(await connect!.json()).toEqual({ timeout: 23 });
            } finally { wakeClock.mockRestore(); }

            const completed = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: {
                    v: 1, operation: 'managed.provision.complete', brokerId, armId: arm.armId, scheduledFor,
                    token: 'home-issued-restricted-token', intentRevision: 4,
                } });
            expect(completed.statusCode).toBe(200);
            expect(completed.json()).toEqual({ state: 'completed' });
            expect(archiveDownloads, 'the sign-in goes to the Happier that is there already').toBe(1);

            const cleaned = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: { ...lifecycle, intent: 'cleanup' } });
            expect(cleaned.statusCode).toBe(200);
            expect(cleaned.json()).toMatchObject({ state: 'cleaned', providerResource: { sandboxId: native.sandboxID } });

            const again = await app.inject({ method: 'POST', url: PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
                headers: { 'x-private-home': homeId }, payload: request });
            expect(again.statusCode, 'its computer is gone, and none is made again for this due time').toBe(403);
            expect(requests.filter(candidate => candidate.method === 'POST' && new URL(candidate.url).pathname === '/v2/sandboxes')).toHaveLength(1);

            const withdrawal = await signWithdrawal();
            const beforeWithdrawal = sql.mock.calls.length;
            const withdrawn = await post({ withdrawal });
            expect(withdrawn.statusCode).toBe(200);
            expect.soft(sql.mock.calls.length - beforeWithdrawal, 'a withdrawal reads the form, then closes it in one transaction').toBe(1);
            expect(await verifyPrivateProvisionBrokerArmWithdrawalReceiptV1(withdrawn.json(), reference)).toBe(true);
            expect(await verifyPrivateProvisionBrokerArmWithdrawalReceiptV1((await post({ withdrawal })).json(), reference), 'a lost receipt').toBe(true);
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
