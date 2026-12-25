import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { signHostedRestrictedRunGrantOriginV2, signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { signMachineInstallationBindingV2 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import {
    createPrivateProvisionBrokerArmSigningInputV1,
    createPrivateProvisionBrokerReceiptSigningInputV1,
    derivePrivateProvisionBrokerIdsV1,
    PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
    type PrivateProvisionBrokerArmV1,
    type PrivateProvisionBrokerOperationReceiptV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';

import { readMachineIdsMadeForOneRunInTx } from '@/app/machines/machineAccess';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { deleteAccountForErasure, finishPendingAccountErasures } from '@/app/plugins/data/accountDataErase';
import { recordSandboxCreditEntryInTx, reserveHostedSandboxLease } from '@/app/sandboxes/sandboxLedger';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { computeProviderSettings } from '@/app/deployments/privateBroker/privateProvisionBroker.testFixture';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

import { admitHostedPresetSandbox, enrollHostedPresetSandboxInTx } from './hostedPresetController';
import { listHostedManagedMachineIdsForAccountInTx } from './hostedMachineCleanup';
import { storeOpaquePresetLaunch } from './managedRows';

describe('Private hosted preset enrollment', () => {
    it.each(['new', 'stopped', 'refused'] as const)('uses only the selected Broker to start the scoped Home guest (%s)', async (guestState) => {
        const homeId = `srv_${'r'.repeat(32)}`;
        const harness = await createLightSqliteHarness({ tempDirPrefix: 'private-hosted-enrollment-',
            initAuth: true, initEncrypt: true, env: { ...computeProviderSettings(['first'], 'e2b'), HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'nobody' }) } });
        const recoverySecret = new Uint8Array(32).fill(93);
        const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
        const delegateSigningSeed = randomBytes(32);
        try {
            const { accountId, currentRecipient } = await createRotatedE2eeAccount({ seed: 81 });
            const presetId = randomUUID();
            const automationId = randomUUID();
            const armingGrantId = randomUUID();
            const scheduledAt = Date.now();
            const { runId, managedId } = derivePrivateProvisionBrokerIdsV1({ homeId, accountId, armId: armingGrantId }, scheduledAt);
            const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
            const maxLeaseSeconds = 300;
            const funding = { kind: 'home', size: 'small' } as const;
            const census = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
                ownerAccountId: accountId, accountIds: [], teamIds: [], groupIds: [], envelopes: [],
            }));
            const sealed = await sealManagedMachinePresetContentV1({ homeId, presetId, mode: 'e2ee',
                content: { v: 1, name: 'Funded sandbox', funding }, recipientCensus: census.recipients,
                randomBytes, actor: { accountId, readXWingPublicKey: async () => currentRecipient.publicKey } });
            await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: accountId, name: 'Funded sandbox',
                launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee', content: sealed.content,
                    recipients: [...sealed.recipients] }),
            } });

            const base64 = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');
            const delegation = await signRestrictedArmingDelegationV1({ scope: { v: 1, homeId, accountId,
                automationId, templateVersion: 1, armingGrantId, presetId, resources: [],
                capability: 'restrictedEnrollmentAndFirstRun', delegate: { kind: 'home', keyId: armingGrantId,
                    mlDsa65Pk: base64(await deriveAccountMlDsa65PublicKey(delegateSigningSeed)) } },
                accountMlDsa65Pk: base64(await deriveAccountMlDsa65PublicKey(signingSeed)), recoverySecret, randomBytes });
            const expectedAccountMlDsa65Pk = base64(await deriveAccountMlDsa65PublicKey(signingSeed));
            if (!delegation) throw new Error('Expected the signed Account standing delegation');
            const occurrence = { v: 1 as const, kind: 'schedule' as const, scheduledFor: scheduledAt };
            await db.automation.create({ data: {
                id: automationId, accountId, name: 'Funded sandbox', enabled: true, templateVersion: 1,
                templateCiphertext: 'broker-test-workflow',
            } });
            const unauthenticated = { v: 1 as const, homeId, accountId, automationId, templateVersion: 1,
                brokerId: 'private-broker', armId: armingGrantId, startsAt: scheduledAt,
                home: { v: 1 as const, homeServerIdentityId: homeId, canonicalServerUrl: 'https://home.example.test', revision: 1,
                    endpoints: [{ kind: 'https' as const, url: 'https://home.example.test' }] },
                accountSigningPublicKey: expectedAccountMlDsa65Pk, withdrawalPublicKey: delegation.delegate.mlDsa65Pk, presetId, triggerId: AutomationTriggerIdSchema.parse(randomUUID()),
                trigger: { kind: 'schedule' as const, enabled: true, schedule: { kind: 'once' as const, scheduledAt } },
                funding, maxLeaseSeconds, setupDigest: `sha256:${'a'.repeat(64)}`, issuedAt: scheduledAt - 1000, armingDelegation: delegation,
                envelope: { keyId: 'broker-wrap', ciphertext: 'AA' } };
            const arm: PrivateProvisionBrokerArmV1 = { ...unauthenticated, accountSignature: base64(await signAccountMlDsa65(
                createPrivateProvisionBrokerArmSigningInputV1(unauthenticated), signingSeed, randomBytes)) };
            await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: {
                v: 1, homeId, accountId, automationId, templateVersion: 1, armingGrantId, resources: [],
                issuerMode: 'private_provision_broker', brokerArm: arm, tokenEpoch: 0,
                recipientBindingDigest: base64(randomBytes(32)),
            } } });
            await db.automationRun.create({ data: {
                id: runId, accountId, linkedAccountId: accountId, automationId, scheduledAt: new Date(scheduledAt), dueAt: new Date(scheduledAt),
                triggerId: arm.triggerId, causeTriggerKind: 'schedule', causeTriggerRevision: 1,
                causeScheduledFor: new Date(scheduledAt), causeOccurredAt: new Date(scheduledAt),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: arm.triggerId, evidence: occurrence }),
                executionInputEnvelope: 'broker-test-workflow',
                admittedPresetPlacement: { kind: 'hosted', homeId, presetId, templateVersion: 1 },
            } });
            const job = { kind: 'hosted_runtime_controller_job' as const, homeId, requesterAccountId: accountId,
                requestId: runId, presetId, privateProvision: { arm, scheduledFor: scheduledAt } };
            if (guestState !== 'refused') {
                const admission = await admitHostedPresetSandbox({ job });
                expect(admission.machine.id).toBe(managedId);
                await expect(admitHostedPresetSandbox({ job })).resolves.toMatchObject({ machine: { id: managedId }, replayed: true });
            }
            expect(await db.hostedSandboxLease.count({ where: { managedMachineId: managedId } })).toBe(0);
            const installationPublicKey = deriveEd25519KeyPair(randomBytes(32)).publicKey;
            const installation = { installationId: randomUUID(), installationEd25519Pk: base64(installationPublicKey),
                installationXWingPk: base64((await createXWingDraft11Recipient(randomBytes(32))).publicKey) };
            const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId: installation.installationId });
            const scope = { homeId, accountId, machineId, ...installation, automationId, runId, managedId,
                templateVersion: 1, armingGrantId, automationRunId: runId };
            const issuer = { scope, delegation, delegateSigningSeed, randomBytes };
            const installationBinding = await signMachineInstallationBindingV2(issuer);
            const originProof = await signHostedRestrictedRunGrantOriginV2({ ...issuer, sealedContent: 'broker-sealed-run' });
            if (!installationBinding || !originProof) throw new Error('Expected the broker-signed guest proofs');
            const { installationId, installationEd25519Pk: _ed, installationXWingPk: _xwing, ...runScope } = scope;
            const nativeResource = { sandboxId: 'exact-native-guest' };
            const expiresAt = scheduledAt + maxLeaseSeconds * 1_000;
            const pool = { providerRates: { e2b: 0.4 }, globalDailyLimitUsd: 50, maxLeaseSeconds, now: () => new Date(scheduledAt) };
            const resourceTier = 'standard_2vcpu_4gb';
            await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                accountId, kind: 'purchased', credits: 10_000, key: 'private-enrollment-test-credit',
            }));
            const body = { v: 1 as const, brokerId: arm.brokerId, armId: arm.armId, scheduledFor: scheduledAt, expiresAt,
                nativeResult: { kind: 'bound' as const, resource: { contributionRef: provider, schemaVersion: 1, value: nativeResource } },
                installation, installationBinding, hostedRunDelivery: { v: 1 as const, ...runScope, installationId,
                    sealedContent: 'broker-sealed-run', originProof } };
            const receipt: PrivateProvisionBrokerOperationReceiptV1 = { ...body, receiptSignature: base64(await signAccountMlDsa65(
                createPrivateProvisionBrokerReceiptSigningInputV1(body), delegateSigningSeed, randomBytes)) };
            const enroll = (privateReceipt = receipt) => {
                const request = { job, managedId, nativeResource, installationPublicKey,
                    privateProvision: { arm, scheduledFor: scheduledAt, receipt: privateReceipt } };
                return inTx(tx => enrollHostedPresetSandboxInTx(tx, request));
            };
            if (guestState !== 'refused') {
                await expect(enroll({ ...receipt, hostedRunDelivery: { ...receipt.hostedRunDelivery, managedId: randomUUID() } })).rejects.toThrow();
                await expect(enroll({ ...receipt, receiptSignature: base64(await signAccountMlDsa65(
                    createPrivateProvisionBrokerReceiptSigningInputV1(body), signingSeed, randomBytes)) }))
                    .rejects.toMatchObject({ code: 'automation_rearm_required' });
            }
            expect(await db.machine.findUnique({ where: { id: machineId } })).toBeNull();
            if (guestState === 'stopped') {
                // The replay began before enrollment and already owns its credit hold.
                await reserveHostedSandboxLease({ now: pool.now(), accountId, managedMachineId: managedId,
                    provider: 'first', resourceTier, maxSeconds: maxLeaseSeconds });
                await enroll();
                await db.managedMachine.update({ where: { id: managedId }, data: {
                    observation: { availability: 'present', power: 'stopped', observedAt: Date.now() },
                } });
            }
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.test');
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'worker-submit-token');
            let cleanupConfirmed = guestState !== 'refused';
            const brokerCalls = vi.fn(async (url: URL, init: RequestInit) => {
                expect(new Headers(init.headers).get('authorization')).toBe('Bearer worker-submit-token');
                const request = JSON.parse(String(init.body));
                // Account erasure's deployment_access step: the Broker acknowledges the Account close.
                if (request.operation === 'account.close') {
                    expect(url.href).toBe(`https://private-broker.test${DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1}`);
                    return Response.json({ ok: true });
                }
                expect(url.href).toBe(`https://private-broker.test${PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1}`);
                if (request.operation === 'managed.provision') {
                    if (guestState === 'refused') return Response.json({ ok: false, error: 'provider_unavailable',
                        errorCode: 'provider_unavailable' }, { status: 409 });
                    return Response.json(receipt);
                }
                if (request.operation === 'managed.lifecycle' && request.intent === 'cleanup') {
                    return Response.json(cleanupConfirmed ? { state: 'cleaned' } : { state: 'cleanup_pending', reason: 'private_allocation_active' });
                }
                if (guestState === 'new' || request.operation === 'managed.lifecycle') {
                    await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date() } });
                }
                return Response.json({ state: request.operation === 'managed.lifecycle' ? 'started' : 'completed' });
            });
            vi.stubGlobal('fetch', brokerCalls);
            const workerErrors: unknown[] = [];
            const worker = startHostedPresetWorker({
                serverRole: 'all', onError: error => workerErrors.push(error), now: pool.now,
                provisionSandbox: async () => { throw new Error('Public provider must not handle this allocation'); },
            });
            try {
                await worker.settled();
            } finally {
                await worker.stop();
            }
            const readAllBrokerRequests = () => brokerCalls.mock.calls.map(([, request]) => JSON.parse(String(request.body)));
            const readBrokerRequests = () => readAllBrokerRequests().filter(request => request.operation !== 'account.close');
            const readAccountCloses = () => readAllBrokerRequests().filter(request => request.operation === 'account.close');
            if (guestState === 'refused') {
                expect(workerErrors).toEqual([expect.objectContaining({ code: 'provider_unavailable' })]);
                expect(await db.automationRun.findUnique({ where: { id: runId } })).toMatchObject({
                    state: 'failed', errorCode: 'provider_unavailable',
                });
                expect(await db.machine.findUnique({ where: { id: machineId } })).toBeNull();
                expect(await db.hostedSandboxLease.findUnique({ where: { managedMachineId: managedId } }))
                    .toMatchObject({ status: 'reserved', settledCredits: 0 });
                const workerRequests = readBrokerRequests();
                const exactCleanup = { operation: 'managed.lifecycle', intent: 'cleanup', armId: arm.armId, scheduledFor: scheduledAt };
                expect(workerRequests).toEqual([
                    expect.objectContaining({ operation: 'managed.provision', provider: 'first', armId: arm.armId, scheduledFor: scheduledAt, leaseExpiresAt: expiresAt }),
                    expect.objectContaining(exactCleanup),
                ]);
                await expect(deleteAccountForErasure({ accountId })).resolves.toEqual({
                    status: 'deleted', unconfirmedExternalSteps: ['cloud_machines'],
                });
                expect(readBrokerRequests().slice(workerRequests.length)).toEqual([expect.objectContaining(exactCleanup)]);
                await expect(db.managedMachine.findUnique({ where: { id: managedId } })).resolves.toBeNull();
                cleanupConfirmed = true;
                await finishPendingAccountErasures();
                expect(readBrokerRequests().slice(workerRequests.length)).toEqual([
                    expect.objectContaining(exactCleanup), expect.objectContaining(exactCleanup),
                ]);
                // Confirmed on the first pass, so the pending erasure retries only cloud_machines.
                expect(readAccountCloses()).toEqual([{ operation: 'account.close', homeId: expect.any(String), accountId }]);
                await expect(db.simpleCache.findUnique({ where: { key: `account-erasure.self.v1:${accountId}` } })).resolves.toBeNull();
                return;
            }
            expect(workerErrors).toEqual([]);
            expect(await db.hostedSandboxLease.findUnique({ where: { managedMachineId: managedId } }))
                .toMatchObject({ status: 'running', expiresAt: new Date(expiresAt), providerResourceId: nativeResource.sandboxId });
            const registration = await enroll();
            expect(await readMachineIdsMadeForOneRunInTx(db, [machineId])).toEqual(new Set([machineId]));
            expect(registration).toMatchObject({ managedId, enrolledMachineId: machineId, installationId,
                nativeRegistration: { kind: 'hosted', installationBinding, privateProvisionTrust: { accountMlDsa65Pk: expectedAccountMlDsa65Pk }, token: expect.any(String) } });
            const brokerCorrelation = { v: 1, brokerId: arm.brokerId, armId: arm.armId, scheduledFor: scheduledAt };
            expect(readBrokerRequests()).toEqual([
                ...(guestState === 'stopped' ? [{ ...brokerCorrelation, operation: 'managed.lifecycle', intent: 'start' }] : []),
                { ...brokerCorrelation, operation: 'managed.provision', provider: 'first', leaseExpiresAt: expiresAt },
                { ...brokerCorrelation, operation: 'managed.provision.complete', token: expect.any(String),
                    intentRevision: registration.nativeRegistrationIntentRevision },
            ]);
            await expect(enroll()).resolves.toMatchObject({ alreadyEnrolled: true, enrolledMachineId: machineId, nativeRegistration: { kind: 'hosted', installationBinding, privateProvisionTrust: { accountMlDsa65Pk: expectedAccountMlDsa65Pk }, token: expect.any(String) },
                nativeRegistrationIntentRevision: registration.nativeRegistrationIntentRevision });
            expect(await db.managedMachine.findUnique({ where: { id: managedId }, select: { admittedInput: true } })).toMatchObject({
                admittedInput: { privateProvisionBroker: { arm, receipt } },
            });
            expect(await db.automationRunAssignment.findUnique({ where: { runId_machineId: { runId, machineId } } })).toMatchObject({
                admittedMachineInstallationId: installationId,
                restrictedRunGrant: receipt.hostedRunDelivery,
            });
            expect(await inTx(tx => listHostedManagedMachineIdsForAccountInTx(tx, accountId))).toEqual([managedId]);
            await db.managedMachine.update({ where: { id: managedId }, data: {
                retention: { kind: 'until-delete' },
                ...(guestState === 'stopped' ? { desired: 'stop' } : {}),
            } });
            const expiryWorker = startHostedPresetWorker({
                serverRole: 'all', onError: error => workerErrors.push(error),
                now: () => new Date(expiresAt),
            });
            try {
                await expiryWorker.settled();
            } finally {
                await expiryWorker.stop();
            }
            expect(workerErrors).toEqual([]);
            expect(readBrokerRequests().filter((request) => request.intent === 'cleanup')).toEqual([
                { ...brokerCorrelation, operation: 'managed.lifecycle', intent: 'cleanup' },
            ]);
            expect(await db.managedMachine.findUnique({ where: { id: managedId } })).toMatchObject({
                allocation: 'confirmed-absent',
            });
        } finally {
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
            recoverySecret.fill(0);
            signingSeed.fill(0);
            delegateSigningSeed.fill(0);
            await harness.close();
        }
    }, 120_000);
});
