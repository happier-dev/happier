import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { automationRunGrantXWingContextV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { ArmedWorkflowRunMaterialV1Schema, projectWorkflowMaterializationLaunchFacts, readRestrictedWorkflowRunClaimPlaintext } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { openMachineSecretGrantBoxV1, signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import {
    createPrivateProvisionBrokerArmSigningInputV1,
    createPrivateProvisionBrokerReceiptSigningInputV1,
    derivePrivateProvisionBrokerIdsV1,
    PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
    type PrivateProvisionBrokerArmV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';

import { failAutomationRunWithoutContentInTx } from '@/app/automations/automationRunSucceeded';
import { BROKER_RENTAL_LEASE_KIND } from '@/app/sandboxes/homeComputeProviderStorage';

import { readMachineIdsMadeForOneRunInTx } from '@/app/machines/machineAccess';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { deleteAccountForErasure, finishPendingAccountErasures } from '@/app/plugins/data/accountDataErase';
import { recordSandboxCreditEntryInTx, reserveHostedSandboxLease } from '@/app/sandboxes/sandboxLedger';
import { startHostedPresetWorker } from '@/app/workers/hostedPresetWorker';
import { BROKER_RENTAL_HOME_PATH_V1 } from '@/app/deployments/privateBroker/privateBrokerRentalWire';
import { createPrivateProvisionBrokerReceipt } from '@/app/deployments/privateBroker/privateProvisionBrokerEffect';
import { computeProviderSettings } from '@/app/deployments/privateBroker/privateProvisionBroker.testFixture';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { publishManagedPresetAcquisitionWakeInTx } from './managedWake';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { admitHostedPresetSandbox, enrollHostedPresetSandboxInTx } from './hostedPresetController';
import { listHostedManagedMachineIdsForAccountInTx } from './hostedMachineCleanup';
import { storeOpaquePresetLaunch } from './managedRows';

describe('Private hosted preset enrollment', () => {
    it.each(['new', 'stopped', 'suspended', 'refused', 'receipt missing', 'receipt not signed by the Broker', 'receipt of another computer', 'receipt of another Run'] as const)('uses only the selected Broker to start the scoped Home guest (%s)', async (guestState) => {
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
            const admitRun = () => inTx(async tx => {
                await tx.automationRun.create({ data: {
                    id: runId, accountId, linkedAccountId: accountId, automationId, scheduledAt: new Date(scheduledAt), dueAt: new Date(scheduledAt),
                    triggerId: arm.triggerId, causeTriggerKind: 'schedule', causeTriggerRevision: 1,
                    causeScheduledFor: new Date(scheduledAt), causeOccurredAt: new Date(scheduledAt),
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: arm.triggerId, evidence: occurrence }),
                    executionInputEnvelope: 'broker-test-workflow',
                    admittedPresetPlacement: { kind: 'hosted', homeId, presetId, templateVersion: 1 },
                } });
                await publishManagedPresetAcquisitionWakeInTx(tx, { homeId, presetId, hostedAccountId: accountId }, runId);
            });
            if (guestState !== 'new') await admitRun();
            const job = { kind: 'hosted_runtime_controller_job' as const, homeId, requesterAccountId: accountId,
                requestId: runId, presetId, privateProvision: { arm, scheduledFor: scheduledAt } };
            if (guestState !== 'refused' && guestState !== 'new') {
                const admission = await admitHostedPresetSandbox({ job });
                expect(admission.machine.id).toBe(managedId);
                await expect(admitHostedPresetSandbox({ job })).resolves.toMatchObject({ machine: { id: managedId }, replayed: true });
            }
            expect(await db.hostedSandboxLease.count({ where: { managedMachineId: managedId } })).toBe(0);
            const installationMlDsa65PublicKey = installationKeyPairFixture(randomBytes(32)).publicKey;
            const guestRecipient = await createXWingDraft11Recipient(randomBytes(32));
            const installation = { installationId: randomUUID(), installationMlDsa65Pk: base64(installationMlDsa65PublicKey),
                installationXWingPk: base64(guestRecipient.publicKey) };
            const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId, managedId, installationId: installation.installationId });
            const nativeResource = { sandboxId: 'exact-native-guest' };
            const expiresAt = scheduledAt + maxLeaseSeconds * 1_000;
            const pool = { providerRates: { e2b: 0.4 }, globalDailyLimitUsd: 50, maxLeaseSeconds, now: () => new Date(scheduledAt) };
            const resourceTier = 'standard_2vcpu_4gb';
            await inTx(tx => recordSandboxCreditEntryInTx(tx, {
                accountId, kind: 'purchased', credits: 10_000, key: 'private-enrollment-test-credit',
            }));
            const wrongReceipt = guestState.startsWith('receipt');
            const material = ArmedWorkflowRunMaterialV1Schema.parse({
                v: 1, scope: { homeId, accountId, automationId, templateVersion: 1, armingGrantId, presetId },
                definition: { workspace: { directory: '/test' }, executionTarget: { kind: 'session' }, inlineDefinition: { version: 1,
                    blocks: [{ kind: 'wait', id: 'wait', document: { text: 'Look at the report', references: [], attachments: [] } }] } },
                launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
                runKeySeed: encodeBase64(randomBytes(32)),
                runKeyCensus: { ownerAccountId: accountId,
                    ownerAccountCurrentness: { mode: 'e2ee', version: 1, contentKeyFingerprint: 'test-content-key' },
                    ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(currentRecipient.publicKey),
                        bindingFingerprint: computeContentPublicKeyFingerprint(currentRecipient.publicKey) } },
            });
            const signReceipt = (scheduledFor: number, computer: typeof installation) => createPrivateProvisionBrokerReceipt({ arm,
                operation: { scheduledFor, expiresAt }, material: { material, delegateSigningSeed: base64(delegateSigningSeed) }, installation: computer,
                nativeResult: { kind: 'bound', resource: { contributionRef: provider, schemaVersion: 1, value: nativeResource } } });
            const receipt = await signReceipt(scheduledAt, installation);
            if (!receipt) throw new Error('Expected the Broker to sign for the computer it made');
            const { receiptSignature: _receiptSignature, ...body } = receipt;
            const { installationBinding, installation: { installationId } } = receipt;
            const enroll = (privateReceipt = receipt) => {
                const request = { job, managedId, nativeResource, installationMlDsa65PublicKey,
                    privateProvision: { arm, scheduledFor: scheduledAt, receipt: privateReceipt } };
                return inTx(tx => enrollHostedPresetSandboxInTx(tx, request));
            };
            if (guestState !== 'refused' && guestState !== 'new') {
                await expect(enroll({ ...receipt, hostedRunDelivery: { ...receipt.hostedRunDelivery, managedId: randomUUID() } })).rejects.toThrow();
                await expect(enroll({ ...receipt, receiptSignature: base64(await signAccountMlDsa65(
                    createPrivateProvisionBrokerReceiptSigningInputV1(body), signingSeed, randomBytes)) }))
                    .rejects.toMatchObject({ code: 'automation_rearm_required' });
            }
            expect(await db.machine.findUnique({ where: { id: machineId } })).toBeNull();
            const replaysEnrollment = guestState === 'stopped' || guestState === 'suspended';
            if (replaysEnrollment || wrongReceipt) {
                // The replay began before enrollment and already owns its credit hold.
                await reserveHostedSandboxLease({ now: pool.now(), accountId, managedMachineId: managedId,
                    provider: 'first', resourceTier, maxSeconds: maxLeaseSeconds });
                await enroll();
                await db.managedMachine.update({ where: { id: managedId }, data: {
                    observation: { availability: 'present', power: replaysEnrollment ? guestState : 'stopped', observedAt: Date.now() },
                } });
            }
            if (wrongReceipt) {
                // Another writer changed what the Home kept about the computer after it registered.
                const stored = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId }, select: { admittedInput: true } });
                const state = structuredClone(stored.admittedInput) as { privateProvisionBroker: Record<string, unknown> };
                if (guestState === 'receipt missing') delete state.privateProvisionBroker.receipt;
                // The Broker really signed these two, but for something else.
                else if (guestState === 'receipt of another computer') {
                    state.privateProvisionBroker.receipt = await signReceipt(scheduledAt, { ...installation, installationId: randomUUID() });
                } else if (guestState === 'receipt of another Run') {
                    state.privateProvisionBroker.receipt = await signReceipt(scheduledAt + 60_000, installation);
                } else state.privateProvisionBroker.receipt = { ...receipt, receiptSignature: base64(await signAccountMlDsa65(
                    createPrivateProvisionBrokerReceiptSigningInputV1(body), signingSeed, randomBytes)) };
                await db.managedMachine.update({ where: { id: managedId }, data: { admittedInput: state as Prisma.InputJsonObject,
                    observation: { availability: 'present', power: 'running', observedAt: Date.now() } } });
                await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date() } });
            }
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.test');
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'worker-submit-token');
            const standingRequested = Promise.withResolvers<void>();
            const releaseStanding = Promise.withResolvers<void>();
            const restoredId = randomUUID();
            const requestsWhileStarting: string[] = [];
            let cleanupConfirmed = guestState !== 'refused';
            const brokerCalls = vi.fn(async (url: URL, init: RequestInit) => {
                expect(init.method).toBe('POST');
                expect(new Headers(init.headers).get('authorization')).toBe('Bearer worker-submit-token');
                const request = JSON.parse(String(init.body));
                // Account erasure's deployment_access step: the Broker acknowledges the Account close.
                if (request.operation === 'account.close') {
                    expect(url.href).toBe(`https://private-broker.test${DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1}`);
                    return Response.json({ ok: true });
                }
                expect(url.href).toBe(`https://private-broker.test${PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1}`);
                if (request.operation === 'managed.provision') {
                    if (guestState === 'new') requestsWhileStarting.push('provision');
                    if (guestState === 'refused') return Response.json({ ok: false, error: 'provider_unavailable',
                        errorCode: 'provider_unavailable' }, { status: 409 });
                    return Response.json(receipt);
                }
                if (request.operation === 'managed.lifecycle' && request.intent === 'cleanup') {
                    return Response.json(cleanupConfirmed ? { state: 'cleaned' } : { state: 'cleanup_pending', reason: 'private_allocation_active' });
                }
                if (request.operation === 'managed.lifecycle' && request.intent === 'stop') {
                    return Response.json({ state: 'stopped' });
                }
                if (guestState === 'new' || request.operation === 'managed.lifecycle') {
                    await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date() } });
                }
                return Response.json({ state: request.operation === 'managed.lifecycle' ? 'started' : 'completed' });
            });
            vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
                // The worker inventories the Home's separately connected compute providers on startup.
                const address = new URL(url);
                const inventory = address.origin === 'https://api.e2b.app' && address.pathname === '/v2/sandboxes'
                    && init.method === 'GET'
                    && new URLSearchParams(address.searchParams.get('metadata') ?? '').get('happier-home-id') === homeId;
                if (inventory) return Response.json([]);
                if (address.pathname === BROKER_RENTAL_HOME_PATH_V1) {
                    const body = JSON.parse(String(init.body));
                    if (body.command === 'due' && body.managedIds.length === 0) {
                        if (guestState !== 'new' || requestsWhileStarting.length > 0) {
                            return Response.json({ ok: true, result: { standingManagedIds: [] } });
                        }
                        requestsWhileStarting.push('standing');
                        standingRequested.resolve();
                        await releaseStanding.promise;
                        return Response.json({ ok: true, result: { standingManagedIds: [restoredId] } });
                    }
                    if (body.command === 'due' && body.managedIds[0] === restoredId) {
                        requestsWhileStarting.push('restored');
                        return Response.json({ ok: true, result: { rentals: [{ managedId: restoredId, availability: 'absent' }] } });
                    }
                }
                return brokerCalls(address, init);
            });
            const workerErrors: unknown[] = [];
            const worker = startHostedPresetWorker({
                serverRole: 'all', onError: error => workerErrors.push(error), now: pool.now,
                provisionSandbox: async () => { throw new Error('Public provider must not handle this allocation'); },
            });
            try {
                if (guestState === 'new') {
                    await standingRequested.promise;
                    await admitRun();
                    await vi.waitFor(() => expect(requestsWhileStarting).toEqual(['standing', 'provision']), { timeout: 5_000 });
                    releaseStanding.resolve();
                }
                await worker.settled();
                if (guestState === 'new') expect(requestsWhileStarting).toEqual(['standing', 'provision', 'restored']);
            } finally {
                releaseStanding.resolve();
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
            if (wrongReceipt) {
                expect(await db.automationRunAssignment.count({ where: { runId } })).toBe(0);
                expect(await db.automationRun.findUnique({ where: { id: runId } })).toMatchObject({
                    state: 'failed', errorCode: 'automation_rearm_required',
                });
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
                ...(replaysEnrollment ? [{ ...brokerCorrelation, operation: 'managed.lifecycle', intent: 'start' }] : []),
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
            // What the Home hands on opens as this Run's start, on this computer only.
            const { hostedRunDelivery: delivery } = receipt;
            const open = (recipientXWingSeed: Uint8Array) => openMachineSecretGrantBoxV1({ sealedContent: delivery.sealedContent,
                recipientXWingSeed, context: automationRunGrantXWingContextV1(delivery) });
            const opened = await open(guestRecipient.secretKey);
            const start = opened && readRestrictedWorkflowRunClaimPlaintext(opened, delivery);
            expect(start).toMatchObject({ runId, definition: material.definition });
            expect(await open(randomBytes(32))).toBeNull();
            // The person's own devices read the Run with the key sealed for them.
            const runKey = openEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', recipient: currentRecipient, kem: await loadXWingDraft11(),
                envelope: decodeBase64(start?.recipientKeyEnvelopes[0]?.encryptedDataKey ?? '') });
            expect(runKey).toEqual(start?.runDataKey);
            expect(await inTx(tx => listHostedManagedMachineIdsForAccountInTx(tx, accountId))).toEqual([managedId]);
            await db.managedMachine.update({ where: { id: managedId }, data: {
                retention: { kind: 'until-delete' },
                ...(replaysEnrollment ? { desired: 'stop' } : {}),
            } });
            if (guestState === 'new') {
                // Only the lifecycle sweep is working on this computer now. Its Run is over, but a Session is still answering.
                const runBeforeSweep = await db.automationRun.findUniqueOrThrow({ where: { id: runId },
                    select: { state: true, workflowCustodyState: true } });
                await db.automationRun.update({ where: { id: runId }, data: { state: 'succeeded', workflowCustodyState: 'settled' } });
                const answering = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}',
                    encryptionMode: 'e2ee', latestTurnStatus: 'in_progress', runtimeMachineTarget: { machineId },
                } });
                const original = await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
                const sweep = async () => {
                    const sweeping = startHostedPresetWorker({ serverRole: 'all', onError: error => workerErrors.push(error), now: pool.now });
                    try { await sweeping.settled(); } finally { await sweeping.stop(); }
                };
                await db.hostedSandboxLease.update({ where: { managedMachineId: managedId },
                    data: { status: 'hibernated', hibernatedAt: pool.now() } });
                await db.managedMachine.update({ where: { id: managedId }, data: {
                    desired: 'stop', observation: { observedAt: scheduledAt, availability: 'present', power: 'suspended' },
                } });
                await sweep();
                const stops = readBrokerRequests().filter(request => request.intent === 'stop');
                expect.soft(stops).toHaveLength(0);
                // Restore the provider's report before checking the separate Start path.
                await db.managedMachine.update({ where: { id: managedId }, data: {
                    desired: 'start', observation: { observedAt: scheduledAt, availability: 'present', power: 'suspended' },
                } });
                await sweep();
                expect.soft(readBrokerRequests().filter(request => request.intent === 'start')).toHaveLength(1);
                expect.soft(await db.managedMachine.findUnique({ where: { id: managedId }, select: { observation: true } }))
                    .toMatchObject({ observation: { power: 'running' } });
                // Keep the original allocation asleep during the query count so the sweep only observes the added answers.
                await db.hostedSandboxLease.update({ where: { managedMachineId: managedId },
                    data: { status: 'hibernated', hibernatedAt: pool.now() } });
                await db.managedMachine.update({ where: { id: managedId }, data: {
                    desired: 'stop', observation: { observedAt: scheduledAt, availability: 'present', power: 'suspended' },
                } });

                await db.session.delete({ where: { id: answering.id } });
                await db.automationRun.update({ where: { id: runId }, data: runBeforeSweep });

                const addAnsweringComputers = async (count: number) => {
                    for (let index = 0; index < count; index++) {
                        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: '{}' } });
                        const run = await db.automationRun.create({ data: { accountId, automationId, linkedAccountId: accountId,
                            state: 'succeeded', workflowCustodyState: 'settled', causeKind: 'manual',
                            causeOccurredAt: pool.now(), occurrenceKey: randomUUID(), scheduledAt: pool.now(), dueAt: pool.now(),
                        } });
                        await db.managedMachine.create({ data: { homeId, custodianAccountId: accountId, presetId,
                            admittedActionRequestId: run.id, enrolledMachineId: machine.id, allocation: 'bound',
                            desired: 'stop', observation: { observedAt: scheduledAt, availability: 'present', power: 'stopped' },
                            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                            admittedInput: { privateProvisionBroker: { arm, receipt, scheduledFor: scheduledAt } },
                            launch: original.launch as Prisma.InputJsonValue,
                        } });
                        await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}',
                            encryptionMode: 'e2ee', latestTurnStatus: 'in_progress', runtimeMachineTarget: { machineId: machine.id },
                        } });
                    }
                };
                const countAnsweringReads = async () => {
                    let reads = 0;
                    const stopObserving = observeSqliteRequests({ before: ({ model, args }) => {
                        if (model === 'Session' && JSON.stringify(args).includes('pendingUserActionRequestCount')) reads++;
                    } });
                    try { await sweep(); } finally { stopObserving(); }
                    return reads;
                };
                const cleanupsBefore = readBrokerRequests().filter(request => request.intent === 'cleanup').length;
                await addAnsweringComputers(2);
                const forTwo = await countAnsweringReads();
                await addAnsweringComputers(18);
                const forTwenty = await countAnsweringReads();
                expect.soft([forTwo, forTwenty]).toEqual([1, 1]);
                expect(readBrokerRequests().filter(request => request.intent === 'cleanup')).toHaveLength(cleanupsBefore);
                await db.managedMachine.updateMany({ where: { id: { not: managedId }, homeId, custodianAccountId: accountId },
                    data: { archivedAt: pool.now() } });
            }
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

    it('visits the rental of a Run stopped while a rental pass is still answering', async () => {
        const homeId = `srv_${'r'.repeat(32)}`;
        const harness = await createLightSqliteHarness({ tempDirPrefix: 'broker-rental-stop-',
            initAuth: true, initEncrypt: true, env: { ...computeProviderSettings(['first'], 'e2b'), HAPPIER_SERVER_IDENTITY_ID: homeId } });
        const restoredRequested = Promise.withResolvers<void>();
        const releaseRestored = Promise.withResolvers<void>();
        try {
            const { accountId } = await createRotatedE2eeAccount({ seed: 82 });
            const now = new Date();
            const automation = await db.automation.create({ data: { accountId, name: 'Rental', enabled: false, templateCiphertext: 'fixture' } });
            const run = await db.automationRun.create({ data: { accountId, linkedAccountId: accountId, automationId: automation.id,
                scheduledAt: now, dueAt: now, causeKind: 'manual', causeOccurredAt: now, occurrenceKey: randomUUID() } });
            const managedId = randomUUID();
            const restoredId = randomUUID();
            await db.managedMachine.create({ data: { id: managedId, homeId, custodianAccountId: accountId, admittedActionRequestId: run.id,
                admittedInput: {}, launch: {}, desired: 'stop', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
            await inTx(tx => recordSandboxCreditEntryInTx(tx, { accountId, kind: 'purchased', credits: 10_000, key: 'broker-stop-test-credit' }));

            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.test');
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'worker-submit-token');
            const visited: string[] = [];
            let restoredAnswered = false;
            vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
                const address = new URL(url);
                if (address.origin === 'https://api.e2b.app' && address.pathname === '/v2/sandboxes' && init.method === 'GET') {
                    return Response.json([]);
                }
                expect(address.pathname).toBe(BROKER_RENTAL_HOME_PATH_V1);
                const { command, managedIds } = JSON.parse(String(init.body));
                expect(command).toBe('due');
                if (managedIds.length === 0) return Response.json({ ok: true, result: { standingManagedIds: [restoredId] } });
                const [id] = managedIds;
                visited.push(id);
                if (id === restoredId) {
                    restoredRequested.resolve();
                    await releaseRestored.promise;
                    restoredAnswered = true;
                } else {
                    expect(restoredAnswered).toBe(true);
                }
                return Response.json({ ok: true, result: { rentals: [{ managedId: id, availability: 'absent' }] } });
            });
            const errors: unknown[] = [];
            const worker = startHostedPresetWorker({ serverRole: 'all', onError: error => errors.push(error) });
            try {
                // The first pass has taken its lease snapshot and is still waiting for the restored rental.
                await restoredRequested.promise;
                const hold = await reserveHostedSandboxLease({ accountId, managedMachineId: managedId, provider: 'first',
                    now, resourceTier: 'standard_2vcpu_4gb', maxSeconds: 300 });
                await db.hostedSandboxLease.update({ where: { id: hold.id }, data: { status: 'hibernated', hibernatedAt: now,
                    resource: { kind: BROKER_RENTAL_LEASE_KIND, homeId } } });
                const stopped = await inTx(tx => failAutomationRunWithoutContentInTx({ tx, accountId, runId: run.id,
                    previousState: 'queued', where: {}, errorCode: 'machine_offline', settleWorkflowCustody: true, now }));
                expect(stopped.changed).toBe(true);
                releaseRestored.resolve();
                await worker.settled();
                expect(visited).toEqual([restoredId, managedId]);
                expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: hold.id } })).toMatchObject({ status: 'settled' });
                expect(errors).toEqual([]);
            } finally {
                releaseRestored.resolve();
                await worker.stop();
            }
        } finally {
            vi.unstubAllGlobals();
            vi.unstubAllEnvs();
            await harness.close();
        }
    }, 30_000);
});
