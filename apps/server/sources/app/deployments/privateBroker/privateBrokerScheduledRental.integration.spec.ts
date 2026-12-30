import { randomBytes, randomUUID } from 'node:crypto';

import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { automationRunGrantXWingContextV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { deriveKeptWorkflowObservationKeyV1, readRestrictedWorkflowRunClaimPlaintext } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, BrokerEntrySuccessV1Schema, computeBrokerSealedSecretDigestV1,
    createBrokerEntrySealContextV1, createBrokerEntrySigningInputV1, type BrokerEntryHeaderV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_PERMISSIONS_PATH_V1, computeBrokerPermissionDelegateDigestV1, computeBrokerPermissionDigestV1,
    createBrokerPermissionDelegateContextV1, createBrokerPermissionSigningInputV1, type BrokerPermissionV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BROKER_RENTAL_SCHEDULED_COMPLETE_PATH_V1, BrokerRentalScheduledDeliveryV1Schema } from '@happier-dev/protocol/broker/brokerRentalScheduledDeliveryV1';
import { deriveHomeBrokerRentalManagedIdV1, sealBrokerRentalOperandV1 } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { deriveBrokerScheduledJobOperationIdV1 } from '@happier-dev/protocol/broker/brokerScheduledJobOperationIdV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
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
    const guestFacts = createHostedPlainGuest(homeId).facts;
    for (const [name, value] of Object.entries(homeGuestCliEnv())) vi.stubEnv(name, value);
    const provider = createBoatWeb(homeId, Date.now, () => createHostedPlainGuest(homeId, undefined, {
        ...guestFacts, installationXWingPk: encodeBase64(guestKeys.publicKey, 'base64url'),
    }));
    let broker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>> | undefined;
    const cleanup = async () => {
        await broker?.close();
        await storage.close();
        vi.unstubAllEnvs();
        for (const seed of [key.privateKey, recoverySecret, accountSeed, operatorSeed, receiptSeed, guestSeed, guestKeys.secretKey]) seed.fill(0);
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
        const prepare = async (wrongVersion: boolean, selectedDigest = entryDigest, otherRenterEncryptionKey?: string, wrongSigner = false, checkFirst = false) => {
            const otherRecoverySecret = wrongSigner ? randomBytes(32) : null;
            const { arm, runId } = await createSignedArm({ ...key, brokerId, homeId, accountId,
                recoverySecret: otherRecoverySecret ?? recoverySecret, scheduledAt: scheduledFor,
                funding: { kind: 'home', size: 'small' } }).finally(() => otherRecoverySecret?.fill(0));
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
            return { job, managedId, runId, arm, runKeySeed: material.runKeySeed, runScope: material.scope };
        };

        return { post, scope, scheduledFor, durationMs, prepare, enrollThirdParty, provider, guestSeed, cleanup };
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
        const claim = readRestrictedWorkflowRunClaimPlaintext(plaintext, runScope);
        expect(claim).toMatchObject({
            accountId: valid.arm.accountId, runId: valid.runId, templateVersion: valid.arm.templateVersion,
        });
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
