import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';

import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import type { AutomationOverlapPolicyV1 } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { automationRunGrantXWingContextV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { deriveKeptWorkflowObservationKeyV1, readRestrictedWorkflowRunClaimPlaintext } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, HOME_BROKER_JOBS_PATH_V1, BrokerEntrySuccessV1Schema, computeBrokerSealedSecretDigestV1,
    createBrokerEntrySealContextV1, createBrokerEntrySigningInputV1, verifyBrokerOwnerSignatureV1, type BrokerEntryHeaderV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_PERMISSIONS_PATH_V1, BROKER_WITHDRAW_PERMISSION_PATH_V1, computeBrokerPermissionDelegateDigestV1, computeBrokerPermissionDigestV1,
    createBrokerPermissionDelegateContextV1, createBrokerPermissionSigningInputV1, createBrokerPermissionWithdrawalSigningInputV1, deriveBrokerRentalEventIdsV1,
    type BrokerEventPermissionV1, type BrokerPermissionV1, type BrokerRentalEventProofV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BROKER_RENTAL_SCHEDULED_COMPLETE_PATH_V1, BrokerRentalScheduledDeliveryV1Schema } from '@happier-dev/protocol/broker/brokerRentalScheduledDeliveryV1';
import {
    BrokerMachineCredentialSuccessV1Schema, createBrokerMachineCredentialAnswerSigningInputV1, createBrokerMachineCredentialSealContextV1,
} from '@happier-dev/protocol/broker/brokerMachineCredentialV1';
import { deriveHomeBrokerRentalManagedIdV1, sealBrokerRentalOperandV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { deriveBrokerScheduledJobOperationIdV1 } from '@happier-dev/protocol/broker/brokerScheduledJobOperationIdV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import type { AutomationArmingResourceV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import { createPluginInstallationManifestPublisherSigningInputV1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { createPublisherBodyHash } from '@/app/plugins/installations/publisherProofSignature';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openXWingBoxV1WithPortableKem } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1, SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { PRIVATE_WEBHOOK_VERIFICATION_PATH_V1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { signStandardWebhook } from '@/app/plugins/webhooks/sep3415WebhookIngress.testkit';
import { openMachineSecretGrantBoxV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { openPrivateProvisionBrokerArmV1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { beforeAll, expect, it, vi } from 'vitest';

import { createBoatWeb } from '@/app/workers/hostedBoatWeb.testkit';
import { homeGuestCliEnv } from '@/app/workers/hostedE2bWeb.testkit';
import { createHostedPlainGuest } from '@/app/workers/hostedPlainGuest.testkit';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { sealBrokerEntrySecret } from './privateBrokerEntrySecret';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { createSignedArm } from './privateProvisionBroker.testFixture';

async function createRentalFixture() {
    const homeId = 'srv_' + 'b'.repeat(32);
    const brokerId = 'scheduled-rentals';
    const accountId = randomUUID();
    const token = randomBytes(32).toString('base64url');
    const storage = await createBrokerTestDatabase();
    const wrapping = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'schedule-key', publicKey: wrapping.publicKey, privateKey: wrapping.secretKey };
    const recoverySecret = randomBytes(32);
    const accountSeed = deriveAccountSigningSeedV2(recoverySecret);
    const operatorSeed = randomBytes(32);
    const receiptSeed = randomBytes(32);
    const guestSeed = randomBytes(32);
    const guestKeys = await createXWingDraft11Recipient(guestSeed);
    const guestSigner = installationKeyPairFixture(randomBytes(32));
    const guestFacts = createHostedPlainGuest(homeId, guestSigner).facts;
    for (const [name, value] of Object.entries(homeGuestCliEnv())) vi.stubEnv(name, value);
    const provider = createBoatWeb(homeId, Date.now, () => createHostedPlainGuest(homeId, guestSigner, {
        ...guestFacts, installationXWingPk: encodeBase64(guestKeys.publicKey, 'base64url'),
    }));
    let broker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>> | undefined;
    const cleanup = async () => {
        await broker?.close();
        await storage.close();
        vi.unstubAllEnvs();
        for (const seed of [key.privateKey, recoverySecret, accountSeed, operatorSeed, receiptSeed, guestSeed, guestKeys.secretKey, guestSigner.secretKey]) seed.fill(0);
    };
    try {
        const publicKeyOf = async (seed: Uint8Array) => encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url');
        const sign = async (bytes: Uint8Array, seed: Uint8Array) => encodeBase64(await signAccountMlDsa65(bytes, seed, randomBytes), 'base64url');
        const operatorKey = await publicKeyOf(operatorSeed);
        const running = broker = await createPrivateDeploymentBroker({
            databaseUrl: storage.url, brokerId, key, proofLifetimeMs: 55_000,
            submissionTokens: [{ homeId, token }], rentalOperatorSigningPublicKey: operatorKey,
            fetchProvider: provider.request, resolveProviderAddresses: async () => ['1.1.1.1'],
        });
        const post = (url: string, payload: object) => running.app.inject({
            method: 'POST', url, payload, headers: { authorization: 'Bearer ' + token },
        });
        const scope = { v: 1 as const, homeId, brokerId };
        const entryHeader = { ...scope, accountId: randomUUID(), entryId: randomUUID(), entryVersion: 1, ownerSigningPublicKey: operatorKey,
            ref: { service: { pluginId: 'happier.machine.boat', localId: 'boat-account' }, accountId: 'operator-boat' },
            authenticationModeId: 'token', destination: null, settings: { rental: { authority: 'operator', provider: {
                id: 'operator-boat', provider: { pluginId: 'happier.machine.boat', localId: 'boat' }, state: 'active', allowedSizes: ['small'],
            } } } } satisfies BrokerEntryHeaderV1;
        const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(entryHeader, key.keyId),
            { credentialValues: { token: 'key-of-operator' }, configurationValues: {} });
        const entry = { ...entryHeader, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
        const enrolledEntry = await post(BROKER_ENTRIES_PATH_V1, { entry, sealedSecret, signature: await sign(createBrokerEntrySigningInputV1(entry), operatorSeed) });
        expect(enrolledEntry.statusCode, enrolledEntry.body).toBe(201);
        const { entryDigest } = BrokerEntrySuccessV1Schema.parse(enrolledEntry.json());
        const scheduledFor = Date.now() - 1_000;
        const durationMs = 300_000;
        const actionId = MANAGED_ACQUIRE_ACTION_ID_V1;
        const enrollThirdParty = async () => {
            const stranger = randomBytes(32);
            try {
                const header = { ...entryHeader, ownerSigningPublicKey: await publicKeyOf(stranger), accountId: randomUUID(), entryId: randomUUID(),
                    settings: { rental: { ...entryHeader.settings.rental, authority: 'team' } } } satisfies BrokerEntryHeaderV1;
                const secret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(header, key.keyId),
                    { credentialValues: { token: 'another-accounts-key' }, configurationValues: {} });
                const enrolled = { ...header, sealedSecretDigest: computeBrokerSealedSecretDigestV1(secret) };
                const result = await post(BROKER_ENTRIES_PATH_V1, { entry: enrolled, sealedSecret: secret,
                    signature: await sign(createBrokerEntrySigningInputV1(enrolled), stranger) });
                expect(result.statusCode, result.body).toBe(201);
                return BrokerEntrySuccessV1Schema.parse(result.json()).entryDigest;
            } finally {
                stranger.fill(0);
            }
        };
        const signInRef = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'workflow-sign-in' };
        async function enrollWorkflowSignIn(replaces?: string, accessToken = 'signed-access-token') {
            const header = {
                ...scope, accountId, entryId: randomUUID(), entryVersion: replaces ? 2 : 1,
                ownerSigningPublicKey: await publicKeyOf(accountSeed), ref: signInRef,
                authenticationModeId: 'native-import', destination: null, settings: {},
                ...(replaces ? { replaces } : {}),
            } satisfies BrokerEntryHeaderV1;
            const secret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(header, key.keyId), {
                credentialValues: { accessToken, refreshToken: 'never-forward-refresh-token',
                    expiresAtMs: String(Date.now() + 300_000) }, configurationValues: {},
            });
            const entry = { ...header, sealedSecretDigest: computeBrokerSealedSecretDigestV1(secret) };
            const response = await post(BROKER_ENTRIES_PATH_V1, { entry, sealedSecret: secret,
                signature: await sign(createBrokerEntrySigningInputV1(entry), accountSeed) });
            expect(response.statusCode).toBe(201);
            return BrokerEntrySuccessV1Schema.parse(response.json()).entryDigest;
        }
        // Use the persisted output of the Broker's same-identity OAuth activation. This imported sign-in has no callback.
        const activateSameProviderAccount = (original: string, successor: string | null) => storage.database.query(
            `UPDATE broker_credential_binding SET replaced_by_digest = $2, envelope = NULL,
                target = '{"kind":"entry","oauth":"replaced"}'::jsonb WHERE entry_digest = $1`,
            [original, successor],
        );
        const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
        function signInResource(entryDigest?: string): Extract<AutomationArmingResourceV1, { kind: 'connectedService' }> {
            return { kind: 'connectedService', ownerAccountId: accountId, ref: signInRef,
                ...(entryDigest ? { brokerPin: { entryDigest, credentialRevision } } : {}) };
        }
        /** The person's webhook secret and the signed permission that lets one of its events start `input`. */
        const prepareEvent = async (arm: Awaited<ReturnType<typeof createSignedArm>>['arm'], input: object, providerDigest: string,
            overlapPolicy: AutomationOverlapPolicyV1 | null) => {
            const secret = randomBytes(32);
            const endpoint = { routeId: randomUUID(), endpointId: randomUUID(), endpointRevision: 1 };
            const ownerSigningPublicKey = await publicKeyOf(accountSeed);
            const header = { ...scope, accountId, entryId: randomUUID(), entryVersion: 1, ownerSigningPublicKey,
                ref: { service: { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, localId: SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 }, accountId: endpoint.endpointId },
                authenticationModeId: 'webhook', destination: null,
                settings: { webhookVerifier: { ...endpoint, kind: 'standard_webhooks_v1' } } } satisfies BrokerEntryHeaderV1;
            const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(header, key.keyId),
                { signingSecret: `whsec_${secret.toString('base64')}` });
            const entry = { ...header, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            const enrolled = await post(BROKER_ENTRIES_PATH_V1, { entry, sealedSecret, signature: await sign(createBrokerEntrySigningInputV1(entry), accountSeed) });
            expect(enrolled.statusCode, enrolled.body).toBe(201);
            const verifierEntryDigest = BrokerEntrySuccessV1Schema.parse(enrolled.json()).entryDigest;
            const target = { input, source: { eventRef: { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, localId: 'mcp-event' },
                sourceSelectorId: randomUUID(), sourceContractVersion: 1, sourceInstanceId: 'mcp:linear-server:issues.opened' },
                sourceIdentity: 'linear-server:issues.opened', filter: null, maximumObservationAgeMs: null,
                ...(overlapPolicy === null ? {} : { overlapPolicy }) };
            const issuedAt = Math.floor(Date.now() / 1_000) * 1_000;
            const permissionHeader: Omit<BrokerEventPermissionV1, 'sealedDelegateDigest'> = {
                ...scope, permissionId: arm.armId, ownerAccountId: accountId,
                entries: [verifierEntryDigest, providerDigest].sort().map(entryDigest => ({ entryDigest })),
                subject: { kind: 'event', requester: { accountId, sessionId: null }, verifierEntryDigest, endpoint, events: ['issues.opened'], filter: {},
                    trigger: { automationId: arm.automationId, triggerId: arm.triggerId, triggerRevision: 0, automationTemplateVersion: arm.templateVersion } },
                actions: [{ actionId, rule: { kind: 'event', targetDigest: computeActionInputApprovalDigestV1(actionId, target) } }],
                issuedAt, startsAt: issuedAt, withdrawalPublicKey: ownerSigningPublicKey, receiptPublicKey: await publicKeyOf(receiptSeed),
            };
            const sealedDelegate = await sealBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(permissionHeader, key.keyId),
                { receiptSeed: encodeBase64(receiptSeed, 'base64url'), target });
            const permission = { ...permissionHeader, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate) };
            const ref = { permissionId: arm.armId, permissionDigest: computeBrokerPermissionDigestV1(permission) };
            const saved = await post(BROKER_PERMISSIONS_PATH_V1, { permission, sealedDelegate,
                signature: await sign(createBrokerPermissionSigningInputV1(permission), accountSeed) });
            if (overlapPolicy === null) {
                expect(saved.statusCode, saved.body).toBe(403);
                expect(saved.json()).toMatchObject({ ok: false, errorCode: 'automation_rearm_required' });
            } else {
                expect(saved.statusCode, saved.body).toBe(201);
            }
            const verify = async (eventId: string) => {
                const rawBody = Buffer.from(JSON.stringify({ eventId, name: 'issues.opened', timestamp: new Date().toISOString(), data: { issueId: 'ENG-777' } }));
                const webhookId = randomUUID();
                const webhookTimestamp = String(Math.floor(Date.now() / 1_000));
                const verified = await post(PRIVATE_WEBHOOK_VERIFICATION_PATH_V1, { ...scope, accountId, endpoint, verifierEntryDigest,
                    eventPermissions: [ref], rawBodyBase64: rawBody.toString('base64'), headers: { 'webhook-id': webhookId, 'webhook-timestamp': webhookTimestamp,
                        'webhook-signature': signStandardWebhook({ keyBytes: secret, webhookId, webhookTimestamp, rawBody }) } });
                expect(verified.statusCode, verified.body).toBe(200);
                const { rentalEvents = [] } = verified.json() as { rentalEvents?: BrokerRentalEventProofV1[] };
                return rentalEvents;
            };
            const withdraw = async () => {
                const request = { ...scope, ...ref, ownerAccountId: accountId, issuedAt: Date.now() };
                return post(BROKER_WITHDRAW_PERMISSION_PATH_V1, { request,
                    signature: await sign(createBrokerPermissionWithdrawalSigningInputV1(request), accountSeed) });
            };
            return { verify, withdraw };
        };
        const prepareWorkflow = async (wrongVersion: boolean, selectedDigest = entryDigest, otherRenterEncryptionKey?: string,
            wrongSigner = false, checkFirst = false, armingResources: AutomationArmingResourceV1[] = []) => {
            const otherRecoverySecret = wrongSigner ? randomBytes(32) : null;
            const { arm, runId } = await createSignedArm({ ...key, brokerId, homeId, accountId,
                recoverySecret: otherRecoverySecret ?? recoverySecret, scheduledAt: scheduledFor,
                funding: { kind: 'home', size: 'small' },
                armingResources,
            }).finally(() => otherRecoverySecret?.fill(0));
            const renterSigningPublicKey = await publicKeyOf(accountSeed);
            const opened = await openPrivateProvisionBrokerArmV1(key, arm);
            if (!opened) throw new Error('Expected the test arm to contain its Workflow');
            const permissionId = arm.armId;
            const { inlineDefinition } = opened.material.definition;
            const definition = checkFirst && inlineDefinition ? { ...opened.material.definition,
                inlineDefinition: { ...inlineDefinition, observationFingerprint: { kind: 'literal' as const, value: 'A' } },
            } : opened.material.definition;
            const material = { ...opened.material, definition,
                scope: wrongVersion ? { ...opened.material.scope, templateVersion: arm.templateVersion + 1 } : opened.material.scope };
            const sealedOperand = await sealBrokerRentalOperandV1({
                wrappingKey: { keyId: key.keyId, publicKey: encodeBase64(key.publicKey, 'base64url') }, operandId: permissionId,
                value: { ...opened, material, armingDelegation: arm.armingDelegation }, randomBytes,
            });
            if (!sealedOperand) throw new Error('Expected the Broker pin to seal the operand');
            const recipient = opened.material.runKeyCensus.ownerWriteRecipient;
            if (recipient?.kind !== 'other') throw new Error('Expected an encrypted Account recipient');
            const renterEncryptionPublicKey = otherRenterEncryptionKey ?? encodeBase64(decodeBase64(recipient.publicKey), 'base64url');
            const input = {
                kind: 'rental-start', entries: [{ entryDigest: selectedDigest, providerId: 'operator-boat' }], renterSigningPublicKey, renterEncryptionPublicKey,
                funding: arm.funding, retention: { kind: 'scheduled-run', durationMs }, home: arm.home, sealedOperand,
            };
            return { arm, runId, permissionId, material, input, renterSigningPublicKey, selectedDigest };
        };
        const prepareSignedEvent = async (armingResources: AutomationArmingResourceV1[],
            overlapPolicy: AutomationOverlapPolicyV1 | null = 'skip_duplicate') => {
            const { arm, input, selectedDigest } = await prepareWorkflow(false, undefined, undefined, false, false, armingResources);
            const { verify, withdraw } = await prepareEvent(arm, input, selectedDigest, overlapPolicy);
            const jobFor = (proof: BrokerRentalEventProofV1) => {
                const ids = deriveBrokerRentalEventIdsV1(proof.occurrence);
                return { ...ids, job: { ...proof, input, rentalRouting: { entryDigest: selectedDigest, holdId: randomUUID(),
                    managedId: deriveHomeBrokerRentalManagedIdV1(homeId, accountId, ids.operationId, 0),
                    lease: { id: randomUUID(), endsAt: proof.occurrence.verifiedAt + 120_000 } } } };
            };
            return { verify, withdraw, jobFor };
        };
        const prepare = async (...args: Parameters<typeof prepareWorkflow>) => {
            const { arm, runId, permissionId, material, input, renterSigningPublicKey, selectedDigest } = await prepareWorkflow(...args);
            const header: Omit<Extract<BrokerPermissionV1, { endsAt: number }>, 'sealedDelegateDigest'> = {
                ...scope, permissionId, ownerAccountId: accountId, entries: [{ entryDigest: selectedDigest }],
                subject: { kind: 'schedule', requester: { accountId, sessionId: null }, automationId: arm.automationId,
                    triggerId: arm.triggerId, triggerRevision: 0, schedule: arm.trigger.schedule },
                actions: [{ actionId, rule: { kind: 'exact', inputDigest: computeActionInputApprovalDigestV1(actionId, input) } }],
                computer: { renterSigningPublicKey }, issuedAt: scheduledFor - 1_000,
                startsAt: scheduledFor, endsAt: scheduledFor + durationMs,
                withdrawalPublicKey: arm.withdrawalPublicKey, receiptPublicKey: await publicKeyOf(receiptSeed),
            };
            const sealedDelegate = await sealBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(header, key.keyId),
                { receiptSeed: encodeBase64(receiptSeed, 'base64url') });
            const permission = { ...header, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate) };
            const ref = { permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) };
            const saved = await post(BROKER_PERMISSIONS_PATH_V1, { permission, sealedDelegate,
                signature: await sign(createBrokerPermissionSigningInputV1(permission), accountSeed) });
            expect(saved.statusCode, saved.body).toBe(201);
            const operationId = deriveBrokerScheduledJobOperationIdV1({
                brokerId, homeId, accountId, permissionId, triggerId: arm.triggerId, triggerRevision: 0, actionId, scheduledFor,
            });
            const managedId = deriveHomeBrokerRentalManagedIdV1(homeId, accountId, operationId, 0);
            const job = {
                occurrence: { ...scope, kind: 'schedule', ownerAccountId: accountId, permission: ref, actionId, scheduledFor }, input,
                rentalRouting: { entryDigest: selectedDigest, managedId, holdId: randomUUID(), lease: { id: randomUUID(), endsAt: scheduledFor + 120_000 } },
            };
            return { job, managedId, runId, arm, runKeySeed: material.runKeySeed, runScope: material.scope,
                async withdraw() {
                    const request = { ...scope, ...ref, ownerAccountId: accountId, issuedAt: Date.now() };
                    return post(BROKER_WITHDRAW_PERMISSION_PATH_V1, { request,
                        signature: await sign(createBrokerPermissionWithdrawalSigningInputV1(request), accountSeed) });
                },
            };
        };

        return { post, scope, scheduledFor, durationMs, prepare, prepareSignedEvent, enrollThirdParty, enrollWorkflowSignIn, activateSameProviderAccount, signInResource, credentialRevision, provider, guestSeed, guestKeys, guestSigner, receiptPublicKey: await publicKeyOf(receiptSeed), cleanup };
    } catch (error) {
        await cleanup();
        throw error;
    }
}

let fixture: Awaited<ReturnType<typeof createRentalFixture>>;
beforeAll(async () => {
    fixture = await createRentalFixture();
    return fixture.cleanup;
});

async function startAuthorizedRental(checkFirst = false) {
    const { prepare, post, provider } = fixture;
    const valid = await prepare(false, undefined, undefined, false, checkFirst);
    const start = await post(BROKER_JOBS_PATH_V1, valid.job);
    expect(start.statusCode, start.body).toBe(200);
    const sandbox = [...provider.sandboxes.values()].find(item => item.managedId === valid.managedId);
    if (!sandbox) throw new Error('Expected the Broker to provision the admitted allocation');
    return { valid, start, sandbox };
}

it('refuses a signed schedule whose sealed Run uses another Account encryption key', async () => {
    const { prepare, post, provider } = fixture;
    const other = await createXWingDraft11Recipient(randomBytes(32));
    other.secretKey.fill(0);
    const { job } = await prepare(false, undefined, encodeBase64(other.publicKey, 'base64url'));
    const before = provider.state.created;
    const result = await post(BROKER_JOBS_PATH_V1, job);
    expect(result.statusCode, result.body).toBe(403);
    expect(result.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
    expect(provider.state.created).toBe(before);
});

it('refuses a signed schedule with a Workflow delegation signed by another Account key', async () => {
    const { prepare, post, provider } = fixture;
    const { job } = await prepare(false, undefined, undefined, true);
    const before = provider.state.created;
    const result = await post(BROKER_JOBS_PATH_V1, job);
    expect(result.statusCode, result.body).toBe(403);
    expect(result.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
    expect(provider.state.created).toBe(before);
});

it('refuses a scheduled Workflow whose rotated sign-in lacks standing permission', async () => {
    const { enrollWorkflowSignIn, prepare, post, provider, signInResource } = fixture;
    const original = await enrollWorkflowSignIn();
    const { job } = await prepare(false, undefined, undefined, false, false, [signInResource()]);
    const replacement = await enrollWorkflowSignIn(original);
    expect(replacement === original).toBe(false);

    const before = provider.state.created;
    const result = await post(BROKER_JOBS_PATH_V1, job);
    expect(result.statusCode).toBe(403);
    expect(result.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
    expect(provider.state.created).toBe(before);
});

it('seals the approved access-only sign-in and Run key to the same rental, then replays the settled delivery', async () => {
    const { enrollWorkflowSignIn, prepare, post, provider, guestSeed, signInResource, credentialRevision } = fixture;
    const original = await enrollWorkflowSignIn();
    const { job, runId } = await prepare(false, undefined, undefined, false, false, [signInResource(original)]);
    const before = provider.state.created;
    const first = await post(BROKER_JOBS_PATH_V1, job);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.body).not.toContain('signed-access-token');
    expect(first.body).not.toContain('never-forward-refresh-token');
    const { hostedRunDelivery } = BrokerRentalScheduledDeliveryV1Schema.parse(first.json().result);
    const { sealedContent, ...runScope } = hostedRunDelivery;
    const plaintext = await openMachineSecretGrantBoxV1({
        sealedContent, recipientXWingSeed: guestSeed, context: automationRunGrantXWingContextV1(runScope),
    });
    if (!plaintext) throw new Error('The confirmed guest must be able to open its Run');
    try {
        const approved = signInResource().ref;
        const legacyContent = { kind: 'connectedService' as const, authenticationModeId: 'native-import', credentialRevision,
            payload: { v: 1 as const, values: { accessToken: 'unapproved-token' } } };
        const claim = readRestrictedWorkflowRunClaimPlaintext(plaintext, runScope, {
            accounts: [{ account: approved, content: legacyContent },
                { account: { ...approved, accountId: 'not-in-the-permission' }, content: legacyContent }],
            providerKeys: [{ ref: 'saved-key', content: { value: 'legacy-provider-key' } }] });
        expect(claim?.runId).toBe(runId);
        expect(claim?.runDataKey).toHaveLength(32);
        expect(claim?.brokerRefresh).toMatchObject({
            brokerId: fixture.scope.brokerId, managedId: hostedRunDelivery.managedId, permission: job.occurrence.permission,
            entries: [{ account: approved, entryDigest: original }],
        });
        expect(claim?.signIns?.accounts).toEqual([{ account: signInResource().ref, content: {
            kind: 'connectedService', authenticationModeId: 'native-import', credentialRevision,
            payload: { v: 1, values: { accessToken: 'signed-access-token', expiresAtMs: expect.any(String) } },
        } }]);
        expect(claim?.signIns?.providerKeys).toEqual([{ ref: 'saved-key', content: { value: 'legacy-provider-key' } }]);
    } finally { plaintext.fill(0); }
    await enrollWorkflowSignIn(original);
    const replay = await post(BROKER_JOBS_PATH_V1, job);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toEqual(first.json());
    expect(provider.state.created).toBe(before + 1);
});

it('starts one computer with the pinned sign-in for a signed event, and still answers that Run after a withdrawal', async () => {
    const { enrollWorkflowSignIn, prepareSignedEvent, post, provider, guestSeed, signInResource } = fixture;
    const entryDigest = await enrollWorkflowSignIn();
    const { verify, withdraw, jobFor } = await prepareSignedEvent([signInResource(entryDigest)]);
    const [proof, ...others] = await verify('evt_rental');
    const [again] = await verify('evt_rental');
    if (!proof || !again) throw new Error('Expected the signed occurrence of the event');
    expect(others).toEqual([]);
    const { job, runId } = jobFor(proof);
    expect(jobFor(again).runId).toBe(runId);
    const before = provider.state.created;
    const first = await post(BROKER_JOBS_PATH_V1, job);
    expect(first.statusCode, first.body).toBe(200);
    const { hostedRunDelivery: { sealedContent, ...runScope } } = BrokerRentalScheduledDeliveryV1Schema.parse(first.json().result);
    const plaintext = await openMachineSecretGrantBoxV1({ sealedContent, recipientXWingSeed: guestSeed, context: automationRunGrantXWingContextV1(runScope) });
    if (!plaintext) throw new Error('The confirmed guest must be able to open its Run');
    try {
        const claim = readRestrictedWorkflowRunClaimPlaintext(plaintext, runScope, { accounts: [], providerKeys: [] });
        expect(claim?.runId).toBe(runId);
        expect(claim?.signIns?.accounts).toMatchObject([{ account: signInResource().ref, content: { payload: { values: { accessToken: 'signed-access-token' } } } }]);
    } finally { plaintext.fill(0); }
    expect((await withdraw()).statusCode).toBe(200);
    expect(await verify('evt_after_withdrawal')).toEqual([]);
    expect(provider.state.created).toBe(before + 1);
});

it('starts nothing for an event without its own signature, without picked sign-ins, or after a withdrawal', async () => {
    const { prepareSignedEvent, post, provider, signInResource } = fixture;
    const before = provider.state.created;
    const refuse = async (job: object, errorCode?: string) => {
        const result = await post(BROKER_JOBS_PATH_V1, job);
        expect(result.statusCode, result.body).toBe(403);
        if (errorCode) expect(result.json()).toMatchObject({ ok: false, errorCode });
    };
    const withoutPick = await prepareSignedEvent([signInResource()]);
    const [unpinned] = await withoutPick.verify('evt_without_pick');
    const open = await prepareSignedEvent([]);
    const [proof] = await open.verify('evt_open');
    if (!unpinned || !proof) throw new Error('Expected the signed occurrences');
    await refuse(withoutPick.jobFor(unpinned).job, 'broker_signer_unavailable');
    const { job } = open.jobFor(proof);
    const { signature: _signature, ...unsigned } = job;
    await refuse(unsigned);
    await refuse({ ...job, occurrence: { ...job.occurrence, verifiedAt: job.occurrence.verifiedAt + 1 } }, 'broker_signer_unavailable');
    await refuse({ ...job, signature: unpinned.signature }, 'broker_signer_unavailable');
    expect((await open.withdraw()).statusCode).toBe(200);
    await refuse(job, 'broker_credential_withdrawn');
    expect(provider.state.created).toBe(before);
});

it('requires a new arm when the owner-signed rental target has no overlap choice', async () => {
    await fixture.prepareSignedEvent([], null);
});

it.each(['changed', 'missing'] as const)('refuses a rental proof with a %s overlap choice', async change => {
    const { prepareSignedEvent, post, provider } = fixture;
    const before = provider.state.created;
    const open = await prepareSignedEvent([]);
    const [proof] = await open.verify('evt_policy_' + change);
    if (!proof) throw new Error('Expected the signed occurrence');
    const { job } = open.jobFor(proof);
    const { overlapPolicy: _overlapPolicy, ...withoutPolicy } = job.occurrence as typeof job.occurrence & { overlapPolicy?: AutomationOverlapPolicyV1 };
    const occurrence = change === 'changed' ? { ...withoutPolicy, overlapPolicy: 'keep_latest' } : withoutPolicy;
    const result = await post(BROKER_JOBS_PATH_V1, { ...job, occurrence });
    expect(result.statusCode, result.body).toBe(403);
    if (change === 'changed') expect(result.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
    expect(provider.state.created).toBe(before);
});

it('delivers the exact held Run’s pinned sign-in again to its confirmed rental', async () => {
    const { enrollWorkflowSignIn, prepare, post, guestSigner, guestKeys, receiptPublicKey, signInResource } = fixture;
    const initialAccessToken = 'signed-access-token';
    const entryDigest = await enrollWorkflowSignIn(undefined, initialAccessToken);
    const { job, managedId, runId, withdraw } = await prepare(false, undefined, undefined, false, false, [signInResource(entryDigest)]);
    const started = await post(BROKER_JOBS_PATH_V1, job);
    expect(started.statusCode, started.body).toBe(200);
    const { installationBinding } = BrokerRentalScheduledDeliveryV1Schema.parse(started.json().result);
    const { machineId, installationId } = installationBinding;
    const deliver = (changes: Partial<typeof original> = {}) => {
        const delivery = { ...original, ...changes, operationId: randomUUID() };
        const proof = {
            v: 1 as const, alg: 'ml-dsa-65-machine-installation-v1' as const, machineId, installationId,
            issuedAt: Date.now(), nonce: randomUUID(), method: 'POST' as const, path: HOME_BROKER_JOBS_PATH_V1,
            bodySha256Base64Url: createPublisherBodyHash(delivery),
        };
        const signature = signMachineInstallationMessage(createPluginInstallationManifestPublisherSigningInputV1({ proof }), guestSigner.secretKey);
        const publisher = Buffer.from(JSON.stringify({ proof: { ...proof, signatureBase64Url: encodeBase64(signature, 'base64url') } })).toString('base64url');
        return { delivery, response: post(BROKER_JOBS_PATH_V1, { delivery, publisher }) };
    };
    const original = {
        ...fixture.scope, accountId: job.occurrence.ownerAccountId, entryDigest,
        permission: job.occurrence.permission, run: { managedId, runId },
    };
    const { delivery, response } = deliver();
    const delivered = await response;
    expect(delivered.statusCode, delivered.body).toBe(200);
    const { sealedCredential, deliverySignature } = BrokerMachineCredentialSuccessV1Schema.parse(delivered.json()).result;
    const context = createBrokerMachineCredentialSealContextV1(delivery, installationId);
    expect(await verifyBrokerOwnerSignatureV1(receiptPublicKey, deliverySignature,
        createBrokerMachineCredentialAnswerSigningInputV1(context, sealedCredential))).toBe(true);
    const clear = await openXWingBoxV1WithPortableKem({
        recipient: guestKeys, envelope: decodeBase64(sealedCredential, 'base64url'), purpose: 'team-credential', context,
    });
    if (!clear) throw new Error('The confirmed Run cannot open its credential');
    try {
        expect(JSON.parse(new TextDecoder().decode(clear))).toMatchObject({ values: { accessToken: initialAccessToken } });
        expect(JSON.parse(new TextDecoder().decode(clear)).values).not.toHaveProperty('refreshToken');
    } finally { clear.fill(0); }
    expect((await deliver({ accountId: randomUUID() }).response).statusCode).toBe(403);
    expect((await deliver({ run: { managedId, runId: randomUUID() } }).response).statusCode).toBe(403);
    const withdrawn = await withdraw();
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    const denied = await deliver().response;
    expect(denied.statusCode, denied.body).toBe(403);
    expect(denied.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
});

it('refuses a sign-in resource that names another Account before renting a computer', async () => {
    const { enrollWorkflowSignIn, prepare, post, provider, signInResource } = fixture;
    const original = await enrollWorkflowSignIn();
    const { job } = await prepare(false, undefined, undefined, false, false, [
        { ...signInResource(original), ownerAccountId: randomUUID() },
    ]);
    const before = provider.state.created;
    const response = await post(BROKER_JOBS_PATH_V1, job);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
    expect(provider.state.created).toBe(before);
});

it.each(['broker_credential_withdrawn', 'broker_credential_replaced'] as const)(
    'reports a retired schedule pin as %s before renting', async errorCode => {
    const { enrollWorkflowSignIn, activateSameProviderAccount, prepare, post, provider, signInResource } = fixture;
    const original = await enrollWorkflowSignIn();
    const { job } = await prepare(false, undefined, undefined, false, false, [signInResource(original)]);
    if (errorCode === 'broker_credential_withdrawn') {
        await enrollWorkflowSignIn(original);
    } else {
        await activateSameProviderAccount(original, null);
    }
    const before = provider.state.created;
    const response = await post(BROKER_JOBS_PATH_V1, job);
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toMatchObject({ ok: false, errorCode });
    expect(provider.state.created).toBe(before);
});

it('follows the Broker-verified same-provider successor of the signed schedule pin', async () => {
    const { enrollWorkflowSignIn, activateSameProviderAccount, prepare, post, guestSeed, signInResource } = fixture;
    const original = await enrollWorkflowSignIn();
    const { job } = await prepare(false, undefined, undefined, false, false, [signInResource(original)]);
    const successor = await enrollWorkflowSignIn(undefined, 'reconnected-access-token');
    await activateSameProviderAccount(original, successor);

    const response = await post(BROKER_JOBS_PATH_V1, job);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain('reconnected-access-token');
    const { hostedRunDelivery } = BrokerRentalScheduledDeliveryV1Schema.parse(response.json().result);
    const { sealedContent, ...runScope } = hostedRunDelivery;
    const plaintext = await openMachineSecretGrantBoxV1({
        sealedContent, recipientXWingSeed: guestSeed, context: automationRunGrantXWingContextV1(runScope),
    });
    if (!plaintext) throw new Error('The confirmed guest must be able to open its Run');
    try {
        expect(readRestrictedWorkflowRunClaimPlaintext(plaintext, runScope)?.signIns?.accounts).toMatchObject([
            { account: signInResource().ref, content: { payload: { values: { accessToken: 'reconnected-access-token' } } } },
        ]);
    } finally { plaintext.fill(0); }
});

it('refuses another scheduled occurrence before provisioning a computer', async () => {
    const { prepare, post, provider, scheduledFor } = fixture;
    const { job } = await prepare(false);
    const before = provider.state.created;
    const result = await post(BROKER_JOBS_PATH_V1, { ...job, occurrence: { ...job.occurrence, scheduledFor: scheduledFor + 1 } });
    expect(result.statusCode).toBe(403);
    expect(result.json()).toMatchObject({ ok: false, errorCode: 'scheduled_occurrence_mismatch' });
    expect(provider.state.created).toBe(before);
});

it('refuses a Workflow version outside the renter-signed delegation before provisioning', async () => {
    const { prepare, post, provider } = fixture;
    const { job } = await prepare(true);
    const before = provider.state.created;
    const result = await post(BROKER_JOBS_PATH_V1, job);
    expect(result.statusCode).toBe(403);
    expect(result.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
    expect(provider.state.created).toBe(before);
});

it('refuses a schedule signed by the renter for a validly signed third Account entry', async () => {
    const { enrollThirdParty, prepare, post, provider } = fixture;
    const { job } = await prepare(false, await enrollThirdParty());
    const before = provider.state.created;
    const result = await post(BROKER_JOBS_PATH_V1, job);
    expect(result.statusCode, result.body).toBe(403);
    expect(result.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
    expect(provider.state.created).toBe(before);
});

it.each([true, false])('delivers a saved schedule without another Save (Check First: %s)', async checkFirst => {
    const { scheduledFor, durationMs, guestSeed } = fixture;
    const { valid, start, sandbox } = await startAuthorizedRental(checkFirst);
    expect(start.json()).toMatchObject({ ok: true, result: { managedId: valid.managedId, endsAt: scheduledFor + durationMs,
        installationBinding: sandbox.guest.facts, hostedRunDelivery: {
            managedId: valid.managedId, runId: valid.runId, templateVersion: valid.arm.templateVersion,
            automationId: valid.arm.automationId, armingGrantId: valid.arm.armId,
        },
    } });
    expect(start.json().result).not.toHaveProperty('sealedAnswer');
    const { hostedRunDelivery } = BrokerRentalScheduledDeliveryV1Schema.parse(start.json().result);
    const { sealedContent, ...runScope } = hostedRunDelivery;
    const plaintext = await openMachineSecretGrantBoxV1({
        sealedContent, recipientXWingSeed: guestSeed, context: automationRunGrantXWingContextV1(runScope),
    });
    expect(plaintext).not.toBeNull();
    if (!plaintext) throw new Error('The confirmed guest must be able to open the sealed Run');
    try {
        const { signInResource, credentialRevision } = fixture;
        const claim = readRestrictedWorkflowRunClaimPlaintext(plaintext, runScope, { accounts: [{
            account: signInResource().ref,
            content: { kind: 'connectedService', authenticationModeId: 'native-import', credentialRevision,
                payload: { v: 1, values: { accessToken: 'unapproved-token' } } },
        }] });
        expect(claim).toMatchObject({
            accountId: valid.arm.accountId, runId: valid.runId, templateVersion: valid.arm.templateVersion,
        });
        expect(claim?.signIns?.accounts ?? []).toEqual([]);
        if (checkFirst) {
            const { triggerId } = valid.arm;
            const observationKey = deriveKeptWorkflowObservationKeyV1(valid.runKeySeed, { ...valid.runScope, triggerId });
            try {
                const key = encodeBase64(observationKey);
                expect(claim?.observationReservation).toEqual({ triggerId, key });
                expect(start.body).not.toContain(key);
            } finally {
                observationKey.fill(0);
            }
        } else {
            expect(claim).not.toHaveProperty('observationReservation');
        }
    } finally {
        plaintext.fill(0);
    }
});

it('refuses replacement keys for the retained installation before sending native sign-in', async () => {
    const { post, scope } = fixture;
    const { valid, sandbox } = await startAuthorizedRental();
    const alternate = createHostedPlainGuest(scope.homeId);
    sandbox.guest = createHostedPlainGuest(scope.homeId, undefined, { ...alternate.facts, installationId: sandbox.guest.facts.installationId });
    const completion = await post(BROKER_RENTAL_SCHEDULED_COMPLETE_PATH_V1, {
        ...scope, managedId: valid.managedId, token: 'would-enroll-the-bound-guest', intentRevision: 1,
    });
    expect(completion.statusCode).toBe(409);
    expect(completion.json()).toMatchObject({ ok: false, errorCode: 'resource_mismatch' });
    expect(sandbox.guest.commands).toContain('installation-public-key');
    expect(sandbox.guest.commands).not.toContain('enroll-remote');
});

it('returns the native registration refusal after checking the retained installation', async () => {
    const { post, scope } = fixture;
    const { valid, sandbox } = await startAuthorizedRental();
    const guest = sandbox.guest;
    sandbox.guest = { ...guest, async run(command, stdin) {
        if (command.includes('enroll-remote')) {
            guest.commands.push('enroll-remote');
            return '{}';
        }
        return await guest.run(command, stdin);
    } };
    const completion = await post(BROKER_RENTAL_SCHEDULED_COMPLETE_PATH_V1, {
        ...scope, managedId: valid.managedId, token: 'enroll-the-bound-guest', intentRevision: 1,
    });
    expect(guest.commands).toContain('enroll-remote');
    expect(completion.statusCode).toBe(409);
    expect(completion.json()).toMatchObject({ ok: false, errorCode: 'machine_registration_unconfirmed' });
});
