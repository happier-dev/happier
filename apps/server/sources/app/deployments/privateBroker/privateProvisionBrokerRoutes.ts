import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod/mini';

import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, deriveAccountMlDsa65PublicKey, signAccountMlDsa65, verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { openPrivateBrokerCredentialV1, type PrivateBrokerPublicKeyV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { verifyRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import {
    createPrivateProvisionBrokerArmWithdrawalReceiptSigningInputV1,
    createPrivateProvisionBrokerArmWithdrawalSigningInputV1,
    digestPrivateProvisionBrokerLaunchV1,
    openPrivateProvisionBrokerArmV1,
    PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
    PrivateProvisionBrokerArmV1Schema,
    PrivateProvisionBrokerArmWithdrawalReceiptV1Schema,
    PrivateProvisionBrokerArmWithdrawalV1Schema,
    PrivateProvisionBrokerLifecycleRequestV1Schema,
    PrivateProvisionBrokerOperationCompletionAcceptedV1Schema,
    PrivateProvisionBrokerOperationCompletionV1Schema,
    PrivateProvisionBrokerOperationReceiptV1Schema,
    verifyPrivateProvisionBrokerOperationReceiptV1,
    PrivateProvisionBrokerOperationRequestV1Schema,
    verifyPrivateProvisionBrokerArmV1,
    verifyPrivateProvisionBrokerArmWithdrawalReceiptV1,
    type PrivateProvisionBrokerArmV1,
    type PrivateProvisionBrokerArmWithdrawalReceiptV1,
    type PrivateProvisionBrokerOperationReceiptV1,
    type PrivateProvisionBrokerOperationRequestV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

import type { PrivateProvisionArm } from './privateProvisionBrokerStore';
import {
    completePrivateProvisionBrokerOperation,
    provisionPrivateProvisionBrokerOperation,
    runPrivateProvisionBrokerLifecycle,
} from './privateProvisionBrokerEffect';
import { privateProvisionBrokerE2bPoolCredentialBinding } from './privateProvisionBrokerPoolCredential';
import { connectPrivateProvisionBrokerStore } from './privateProvisionBrokerStore';
import { brokerFailure, brokerUnavailable, brokerUncertain } from './runPrivateBrokerOperation';

const armRequestSchema = z.strictObject({ arm: PrivateProvisionBrokerArmV1Schema });
const withdrawalRequestSchema = z.strictObject({ withdrawal: PrivateProvisionBrokerArmWithdrawalV1Schema });
const requestSchema = z.union([armRequestSchema, withdrawalRequestSchema]);
const operationRequestSchema = z.union([
    PrivateProvisionBrokerOperationRequestV1Schema,
    PrivateProvisionBrokerOperationCompletionV1Schema,
    PrivateProvisionBrokerLifecycleRequestV1Schema,
]);

type PrivateProvisionBrokerStore = Awaited<ReturnType<typeof connectPrivateProvisionBrokerStore>>;
type PrivateProvisionBrokerKey = PrivateBrokerPublicKeyV1 & Readonly<{ privateKey: Uint8Array }>;

function parsePinnedArm(serialized: string): PrivateProvisionBrokerArmV1 | null {
    try {
        const parsed = PrivateProvisionBrokerArmV1Schema.safeParse(JSON.parse(serialized));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

function matchesPinnedArm(arm: PrivateProvisionBrokerArmV1, pinned: PrivateProvisionArm): boolean {
    return arm.brokerId === pinned.brokerId && arm.homeId === pinned.homeId && arm.accountId === pinned.accountId
        && arm.fundingGrantId === pinned.fundingGrantId && arm.armId === pinned.armId
        && arm.automationId === pinned.automationId && arm.templateVersion === pinned.templateVersion
        && arm.triggerId === pinned.triggerId && createCanonicalJsonSigningInput(arm) === pinned.serializedArm;
}

function matchesBrokerKey(enrollment: Readonly<{ wrappingKeyId: string; wrappingPublicKey: string }>, key: PrivateProvisionBrokerKey): boolean {
    return enrollment.wrappingKeyId === key.keyId
        && enrollment.wrappingPublicKey === encodeBase64(key.publicKey, 'base64url');
}

async function verifiesArm(arm: PrivateProvisionBrokerArmV1, accountSigningPublicKey: string): Promise<boolean> {
    if (arm.armingDelegation.capability !== 'restrictedEnrollmentAndFirstRun') return false;
    return await verifyPrivateProvisionBrokerArmV1(arm, accountSigningPublicKey)
        && await verifyRestrictedArmingDelegationV1({ delegation: arm.armingDelegation, accountMlDsa65Pk: accountSigningPublicKey });
}

/** Prove that the Account-signed public arm is backed by the broker-readable funded escrow. */
async function hasReadableFundedEscrow(input: Readonly<{
    arm: PrivateProvisionBrokerArmV1;
    key: PrivateProvisionBrokerKey;
    fundingGrant: Readonly<{ providerId: string; e2bTemplateId: string }>;
}>): Promise<boolean> {
    const { arm, key, fundingGrant } = input;
    const opened = await openPrivateProvisionBrokerArmV1(key, arm);
    if (!opened) return false;
    const { material } = opened;
    const preset = material.scopedPreset;
    if (material.hostedWakeCredential !== undefined || !preset
        || material.scope.homeId !== arm.homeId || material.scope.accountId !== arm.accountId
        || material.scope.automationId !== arm.automationId || material.scope.templateVersion !== arm.templateVersion
        || material.scope.armingGrantId !== arm.armId || material.scope.presetId !== arm.presetId
        || preset.homeId !== arm.homeId || preset.id !== arm.presetId
        || preset.content.funding?.kind !== 'happierCredits' || fundingGrant.providerId !== 'e2b'
        || preset.content.launch?.provider.pluginId !== arm.provider.pluginId
        || preset.content.launch?.provider.localId !== arm.provider.localId
        || !preset.content.launch || digestPrivateProvisionBrokerLaunchV1(preset.content.launch) !== arm.launchDigest
        || typeof preset.content.launch.choices !== 'object' || preset.content.launch.choices === null
        || Array.isArray(preset.content.launch.choices) || preset.content.launch.choices.templateId !== fundingGrant.e2bTemplateId) return false;
    const seed = decodeCanonicalBase64UrlFixedLength(opened.delegateSigningSeed, 32);
    if (!seed) return false;
    try {
        return encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url') === arm.armingDelegation.delegate.mlDsa65Pk;
    } finally {
        seed.fill(0);
    }
}

/** The broker must own an E2B credential before retaining an arm that can spend it. */
async function hasReadableE2bPoolCredential(store: PrivateProvisionBrokerStore, key: PrivateProvisionBrokerKey, brokerId: string): Promise<boolean | null> {
    try {
        const credential = await store.readProviderCredential(brokerId, 'e2b');
        return credential !== undefined && await openPrivateBrokerCredentialV1(
            key,
            privateProvisionBrokerE2bPoolCredentialBinding(brokerId),
            credential.envelope,
        ) !== null;
    } catch {
        return null;
    }
}

async function verifiesWithdrawal(input: z.output<typeof PrivateProvisionBrokerArmWithdrawalV1Schema>, accountSigningPublicKey: string): Promise<boolean> {
    const signature = decodeCanonicalBase64UrlFixedLength(input.accountSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
    const accountKey = decodeCanonicalBase64UrlFixedLength(accountSigningPublicKey, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    if (!signature || !accountKey) return false;
    const { accountSignature: _accountSignature, ...unsigned } = input;
    return await verifyAccountMlDsa65(createPrivateProvisionBrokerArmWithdrawalSigningInputV1(unsigned), signature, accountKey);
}

async function createWithdrawalReceipt(input: Readonly<{
    arm: PrivateProvisionBrokerArmV1;
    key: PrivateProvisionBrokerKey;
}>): Promise<PrivateProvisionBrokerArmWithdrawalReceiptV1 | null> {
    const opened = await openPrivateProvisionBrokerArmV1(input.key, input.arm);
    if (!opened) return null;
    const seed = decodeCanonicalBase64UrlFixedLength(opened.delegateSigningSeed, 32);
    if (!seed) return null;
    try {
        const unsigned = {
            v: 1 as const,
            brokerId: input.arm.brokerId,
            homeId: input.arm.homeId,
            accountId: input.arm.accountId,
            armId: input.arm.armId,
            automationId: input.arm.automationId,
            templateVersion: input.arm.templateVersion,
            triggerId: input.arm.triggerId,
            state: 'withdrawn' as const,
        };
        const receipt = PrivateProvisionBrokerArmWithdrawalReceiptV1Schema.parse({
            ...unsigned,
            receiptSignature: encodeBase64(await signAccountMlDsa65(
                createPrivateProvisionBrokerArmWithdrawalReceiptSigningInputV1(unsigned), seed,
                length => new Uint8Array(randomBytes(length)),
            ), 'base64url'),
        });
        return await verifyPrivateProvisionBrokerArmWithdrawalReceiptV1(receipt, {
            v: 1,
            brokerId: input.arm.brokerId,
            homeId: input.arm.homeId,
            accountId: input.arm.accountId,
            armId: input.arm.armId,
            automationId: input.arm.automationId,
            templateVersion: input.arm.templateVersion,
            triggerId: input.arm.triggerId,
            delegatePublicKey: input.arm.armingDelegation.delegate.mlDsa65Pk,
        }) ? receipt : null;
    } finally {
        seed.fill(0);
    }
}

function withdrawalReceiptReference(arm: PrivateProvisionBrokerArmV1) {
    return {
        v: 1 as const,
        brokerId: arm.brokerId,
        homeId: arm.homeId,
        accountId: arm.accountId,
        armId: arm.armId,
        automationId: arm.automationId,
        templateVersion: arm.templateVersion,
        triggerId: arm.triggerId,
        delegatePublicKey: arm.armingDelegation.delegate.mlDsa65Pk,
    };
}

function exactProvisionRequest(arm: PrivateProvisionBrokerArmV1, request: PrivateProvisionBrokerOperationRequestV1): boolean {
    return request.brokerId === arm.brokerId && request.armId === arm.armId && request.operationId === arm.operationId
        && request.triggerId === arm.triggerId && request.runId === arm.runId && request.managedId === arm.managedId
        && arm.trigger.schedule.kind === 'once' && request.occurrence.kind === 'schedule'
        && request.occurrence.scheduledFor === arm.trigger.schedule.scheduledAt;
}

function exactOperationCorrelation(arm: PrivateProvisionBrokerArmV1, input: Readonly<{
    brokerId: string; armId: string; operationId: string; runId: string; managedId: string;
}>): boolean {
    return input.brokerId === arm.brokerId && input.armId === arm.armId && input.operationId === arm.operationId
        && input.runId === arm.runId && input.managedId === arm.managedId;
}

function operationDigest(arm: PrivateProvisionBrokerArmV1, request: PrivateProvisionBrokerOperationRequestV1,
    fundingGrant: Readonly<{
        providerId: string; e2bTemplateId: string; resourceTier: string; rateMicrosPerHour: number;
        maxLeaseSeconds: number; reservedCredits: number; maxSpendMicros: number;
    }>): string {
    return `sha256:${computeSha256HexDigest(createCanonicalJsonSigningInput({
        armId: arm.armId,
        runId: arm.runId,
        operationId: arm.operationId,
        managedId: arm.managedId,
        triggerId: arm.triggerId,
        occurrence: request.occurrence,
        providerLaunchDigest: arm.launchDigest,
        reservation: fundingGrant,
    }))}`;
}

function createRequestAbortSignal(request: FastifyRequest) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    request.raw.once('aborted', abort);
    if (request.raw.aborted) abort();
    return { signal: controller.signal, dispose: () => request.raw.off('aborted', abort) };
}

/** Registers the independently authenticated, broker-owned managed-machine arm authority. */
export function registerPrivateProvisionBrokerRoutes(app: FastifyInstance, settings: Readonly<{
    brokerId: string;
    key: PrivateProvisionBrokerKey;
    store: PrivateProvisionBrokerStore;
    authenticatedHome: (request: FastifyRequest) => string | undefined;
    fetchProvider?: typeof fetch;
}>) {
    app.post(PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1, async (request, reply) => {
        const parsed = requestSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send(brokerUnavailable());

        if ('arm' in parsed.data) {
            const arm = parsed.data.arm;
            if (arm.brokerId !== settings.brokerId) return reply.code(400).send(brokerUnavailable());
            if (arm.homeId !== settings.authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
            const enrollment = await settings.store.readEnrollment({ brokerId: settings.brokerId, fundingGrantId: arm.fundingGrantId })
                .catch(() => null);
            if (enrollment === null) return reply.code(503).send(brokerUncertain());
            if (!enrollment || enrollment.homeId !== arm.homeId || enrollment.accountId !== arm.accountId
                || !matchesBrokerKey(enrollment, settings.key)
                || arm.envelope.keyId !== settings.key.keyId
                || !await verifiesArm(arm, enrollment.accountSigningPublicKey)) {
                return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
            }
            const fundingGrant = await settings.store.readFundingGrant({ brokerId: settings.brokerId, fundingGrantId: arm.fundingGrantId })
                .catch(() => null);
            if (fundingGrant === null) return reply.code(503).send(brokerUncertain());
            if (!fundingGrant || fundingGrant.homeId !== arm.homeId || fundingGrant.accountId !== arm.accountId
                || !await hasReadableFundedEscrow({ arm, key: settings.key, fundingGrant })) {
                return reply.code(400).send(brokerUnavailable());
            }
            const poolCredential = await hasReadableE2bPoolCredential(settings.store, settings.key, settings.brokerId);
            if (poolCredential === null) return reply.code(503).send(brokerUncertain());
            if (!poolCredential) return reply.code(400).send(brokerUnavailable());
            const pinned = await settings.store.pinVerifiedArm({
                brokerId: arm.brokerId,
                homeId: arm.homeId,
                accountId: arm.accountId,
                fundingGrantId: arm.fundingGrantId,
                armId: arm.armId,
                automationId: arm.automationId,
                templateVersion: arm.templateVersion,
                triggerId: arm.triggerId,
                serializedArm: createCanonicalJsonSigningInput(arm),
            }).catch(() => null);
            return pinned === null ? reply.code(503).send(brokerUncertain())
                : pinned ? { state: 'armed' } : reply.code(409).send(brokerUnavailable());
        }

        const withdrawal = parsed.data.withdrawal;
        if (withdrawal.brokerId !== settings.brokerId) return reply.code(400).send(brokerUnavailable());
        if (withdrawal.homeId !== settings.authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
        const current = await settings.store.readPinnedArm({ brokerId: settings.brokerId, armId: withdrawal.armId }).catch(() => null);
        if (current === null) return reply.code(503).send(brokerUncertain());
        if (!current || current.arm.homeId !== withdrawal.homeId || current.arm.accountId !== withdrawal.accountId
            || current.arm.automationId !== withdrawal.automationId || current.arm.templateVersion !== withdrawal.templateVersion
            || current.arm.triggerId !== withdrawal.triggerId) return reply.code(403).send(brokerUnavailable());
        const arm = parsePinnedArm(current.arm.serializedArm);
        if (!arm || !matchesPinnedArm(arm, current.arm)) return reply.code(503).send(brokerUncertain());
        const enrollment = await settings.store.readEnrollment({ brokerId: settings.brokerId, fundingGrantId: arm.fundingGrantId })
            .catch(() => null);
        if (enrollment === null) return reply.code(503).send(brokerUncertain());
        if (!enrollment || enrollment.homeId !== arm.homeId || enrollment.accountId !== arm.accountId
            || !matchesBrokerKey(enrollment, settings.key)
            || !await verifiesWithdrawal(withdrawal, enrollment.accountSigningPublicKey)) {
            return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        }
        const consumed = await settings.store.consumeWithdrawal(current.arm).catch(() => null);
        if (!consumed) return reply.code(409).send(brokerUnavailable());
        if (consumed.kind === 'replay') {
            const receipt = PrivateProvisionBrokerArmWithdrawalReceiptV1Schema.safeParse(consumed.result);
            return receipt.success && await verifyPrivateProvisionBrokerArmWithdrawalReceiptV1(receipt.data, withdrawalReceiptReference(arm))
                ? receipt.data : reply.code(503).send(brokerUncertain());
        }
        const receipt = await createWithdrawalReceipt({ arm, key: settings.key });
        if (!receipt) return reply.code(503).send(brokerUncertain());
        await settings.store.settleWithdrawal({ brokerId: arm.brokerId, armId: arm.armId }, receipt).catch(() => undefined);
        const durable = await settings.store.readWithdrawalOutcome({ brokerId: arm.brokerId, armId: arm.armId }).catch(() => undefined);
        const stored = PrivateProvisionBrokerArmWithdrawalReceiptV1Schema.safeParse(durable);
        return stored.success && await verifyPrivateProvisionBrokerArmWithdrawalReceiptV1(stored.data, withdrawalReceiptReference(arm))
            ? stored.data : reply.code(503).send(brokerUncertain());
    });

    app.post(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1, async (request, reply) => {
        const parsed = operationRequestSchema.safeParse(request.body);
        if (!parsed.success || parsed.data.brokerId !== settings.brokerId) return reply.code(400).send(brokerUnavailable());
        const operation = parsed.data;
        const authenticatedHome = settings.authenticatedHome(request);
        if (!authenticatedHome) return reply.code(403).send(brokerUnavailable());
        const current = await settings.store.readPinnedArm({ brokerId: settings.brokerId, armId: operation.armId }).catch(() => null);
        if (current === null) return reply.code(503).send(brokerUncertain());
        if (!current) return reply.code(409).send(brokerUnavailable());
        if (current.arm.homeId !== authenticatedHome) return reply.code(403).send(brokerUnavailable());
        const arm = parsePinnedArm(current.arm.serializedArm);
        if (!arm || !matchesPinnedArm(arm, current.arm)) return reply.code(503).send(brokerUncertain());

        if (operation.operation !== 'managed.provision') {
            if (!exactOperationCorrelation(arm, operation)) return reply.code(403).send(brokerUnavailable());
            const persisted = await settings.store.readProvisionOperation({ brokerId: settings.brokerId, operationId: operation.operationId })
                .catch(() => null);
            if (persisted === null) return reply.code(503).send(brokerUncertain());
            if (!persisted || !matchesPinnedArm(arm, persisted.arm)) return reply.code(409).send(brokerUnavailable());

            const abort = createRequestAbortSignal(request);
            try {
                if (operation.operation === 'managed.provision.complete') {
                    if (persisted.completion !== null && persisted.completion !== undefined) {
                        const completed = PrivateProvisionBrokerOperationCompletionAcceptedV1Schema.safeParse(persisted.completion);
                        return completed.success ? completed.data : reply.code(503).send(brokerUncertain());
                    }
                    let completed;
                    try {
                        completed = await completePrivateProvisionBrokerOperation({
                            store: settings.store,
                            key: settings.key,
                            brokerId: settings.brokerId,
                            operation: persisted,
                            request: operation,
                            signal: abort.signal,
                            fetchProvider: settings.fetchProvider ?? globalThis.fetch,
                        });
                    } catch {
                        return reply.code(503).send(brokerUncertain());
                    }
                    if (!completed) return reply.code(409).send(brokerUnavailable());
                    const durable = await settings.store.settleCompletion(operation.operationId, completed).catch(() => undefined);
                    const accepted = PrivateProvisionBrokerOperationCompletionAcceptedV1Schema.safeParse(durable);
                    return accepted.success ? accepted.data : reply.code(503).send(brokerUncertain());
                }

                let lifecycle;
                try {
                    lifecycle = await runPrivateProvisionBrokerLifecycle({
                        store: settings.store,
                        key: settings.key,
                        brokerId: settings.brokerId,
                        operation: persisted,
                        request: operation,
                        signal: abort.signal,
                        fetchProvider: settings.fetchProvider ?? globalThis.fetch,
                    });
                } catch {
                    return reply.code(503).send(brokerUncertain());
                }
                return lifecycle ? lifecycle : reply.code(409).send(brokerUnavailable());
            } finally {
                abort.dispose();
            }
        }

        if (current.withdrawn) return reply.code(403).send(brokerUnavailable());
        if (!exactProvisionRequest(arm, operation)) return reply.code(403).send(brokerUnavailable());
        if (Date.now() < arm.trigger.schedule.scheduledAt) return reply.code(409).send(brokerUnavailable());
        const enrollment = await settings.store.readEnrollment({ brokerId: settings.brokerId, fundingGrantId: arm.fundingGrantId })
            .catch(() => null);
        if (enrollment === null) return reply.code(503).send(brokerUncertain());
        if (!enrollment || enrollment.homeId !== arm.homeId || enrollment.accountId !== arm.accountId
            || !matchesBrokerKey(enrollment, settings.key)
            || !await verifiesArm(arm, enrollment.accountSigningPublicKey)) {
            return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        }
        const fundingGrant = await settings.store.readFundingGrant({ brokerId: settings.brokerId, fundingGrantId: arm.fundingGrantId })
            .catch(() => null);
        if (fundingGrant === null) return reply.code(503).send(brokerUncertain());
        if (!fundingGrant || fundingGrant.homeId !== arm.homeId || fundingGrant.accountId !== arm.accountId
            || !await hasReadableFundedEscrow({ arm, key: settings.key, fundingGrant })) {
            return reply.code(409).send(brokerUnavailable());
        }
        const poolCredential = await hasReadableE2bPoolCredential(settings.store, settings.key, settings.brokerId);
        if (poolCredential === null) return reply.code(503).send(brokerUncertain());
        if (!poolCredential) return reply.code(409).send(brokerUnavailable());
        const consumed = await settings.store.consumeProvision({
            brokerId: arm.brokerId,
            homeId: arm.homeId,
            accountId: arm.accountId,
            fundingGrantId: arm.fundingGrantId,
            armId: arm.armId,
            automationId: arm.automationId,
            templateVersion: arm.templateVersion,
            triggerId: arm.triggerId,
            scheduledFor: operation.occurrence.scheduledFor,
            operationId: operation.operationId,
            digest: operationDigest(arm, operation, fundingGrant),
            reservation: fundingGrant,
        }).catch(() => null);
        if (!consumed) return reply.code(403).send(brokerUnavailable());
        if (consumed.kind === 'replay') {
            const receipt = PrivateProvisionBrokerOperationReceiptV1Schema.safeParse(consumed.result);
            return receipt.success && await verifyPrivateProvisionBrokerOperationReceiptV1(receipt.data, arm)
                ? receipt.data : reply.code(503).send(brokerUncertain());
        }
        const abort = createRequestAbortSignal(request);
        try {
            let receipt: PrivateProvisionBrokerOperationReceiptV1 | null;
            try {
                receipt = await provisionPrivateProvisionBrokerOperation({
                    store: settings.store,
                    key: settings.key,
                    brokerId: settings.brokerId,
                    arm,
                    fundingGrant: consumed.fundingGrant,
                    expiresAt: consumed.expiresAt,
                    request: operation,
                    ...(consumed.kind === 'in_progress' ? { recoverUnreportedSubmission: true } : {}),
                    signal: abort.signal,
                    fetchProvider: settings.fetchProvider ?? globalThis.fetch,
                });
            } catch {
                return reply.code(503).send(brokerUncertain());
            }
            if (!receipt) return reply.code(409).send(brokerUnavailable());
            await settings.store.settleProvision(operation.operationId, receipt).catch(() => undefined);
            const durable = await settings.store.readOutcome(operation.operationId).catch(() => undefined);
            const stored = PrivateProvisionBrokerOperationReceiptV1Schema.safeParse(durable?.result);
            return stored.success && await verifyPrivateProvisionBrokerOperationReceiptV1(stored.data, arm)
                ? stored.data : reply.code(503).send(brokerUncertain());
        } finally {
            abort.dispose();
        }
    });
}
