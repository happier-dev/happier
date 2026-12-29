import { randomBytes } from 'node:crypto';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { loadHomeCompute, readHomeComputerLaunch } from '@/app/sandboxes/homeComputeProviders';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod/mini';

import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { PrivateBrokerPublicKeyV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { verifyRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import {
    createPrivateProvisionBrokerArmWithdrawalReceiptSigningInputV1,
    derivePrivateProvisionBrokerIdsV1,
    digestPrivateProvisionBrokerSetupV1,
    openPrivateProvisionBrokerArmV1,
    readPrivateProvisionBrokerArmDelegateV1,
    readPrivateProvisionBrokerArmForStartV1,
    readPrivateProvisionLatestEndV1,
    PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_KEY_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
    PrivateProvisionBrokerArmV1Schema,
    PrivateProvisionBrokerArmWithdrawalReceiptV1Schema,
    PrivateProvisionBrokerArmWithdrawalV1Schema,
    PrivateProvisionBrokerLifecycleRequestV1Schema,
    PrivateProvisionBrokerOperationCompletionAcceptedV1Schema,
    PrivateProvisionBrokerOperationCompletionV1Schema,
    PrivateProvisionBrokerOperationReceiptV1Schema,
    type PrivateProvisionBrokerOccurrenceV1,
    type PrivateProvisionBrokerOperationResultV1Schema,
    type PrivateProvisionBrokerPublicKeyV1,
    verifyPrivateProvisionBrokerOperationReceiptV1,
    PrivateProvisionBrokerOperationRequestV1Schema,
    verifyPrivateProvisionBrokerArmV1,
    verifyPrivateProvisionBrokerPressV1,
    verifyPrivateProvisionBrokerArmWithdrawalV1,
    type PrivateProvisionBrokerArmV1,
    type PrivateProvisionBrokerArmWithdrawalReceiptV1,
    type PrivateProvisionBrokerOperationReceiptV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';

import {
    completePrivateProvisionBrokerOperation,
    provisionPrivateProvisionBrokerOperation,
    renewPrivateProvisionBrokerOperation,
    runPrivateProvisionBrokerLifecycle,
} from './privateProvisionBrokerEffect';
import { isPrivateBrokerDueOccurrence } from './privateBrokerSchedule';
import type { connectPrivateProvisionBrokerStore } from './privateProvisionBrokerStore';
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
export type PrivateProvisionBrokerKey = PrivateBrokerPublicKeyV1 & Readonly<{ privateKey: Uint8Array }>;

/** Admission checked and pinned these exact bytes; only a form that is over is empty. */
function readPinnedArm(serialized: string): PrivateProvisionBrokerArmV1 | null {
    return serialized === '' ? null : PrivateProvisionBrokerArmV1Schema.parse(JSON.parse(serialized));
}

async function readDelegateSeed(arm: PrivateProvisionBrokerArmV1, encoded: string): Promise<Uint8Array | null> {
    const seed = decodeCanonicalBase64UrlFixedLength(encoded, 32);
    if (!seed) return null;
    if (encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url') === arm.armingDelegation.delegate.mlDsa65Pk) return seed;
    seed.fill(0);
    return null;
}

/** What was signed in the clear, for the Home to read, is what was sealed for the Broker. */
async function sealsWhatItShows(arm: PrivateProvisionBrokerArmV1, key: PrivateProvisionBrokerKey): Promise<boolean> {
    const opened = await openPrivateProvisionBrokerArmV1(key, arm);
    const preset = opened?.material.scopedPreset;
    if (!opened || !preset) return false;
    const { scope, hostedWakeCredential } = opened.material;
    if (hostedWakeCredential !== undefined || scope.homeId !== arm.homeId || scope.accountId !== arm.accountId
        || scope.automationId !== arm.automationId || scope.templateVersion !== arm.templateVersion
        || scope.armingGrantId !== arm.armId || scope.presetId !== arm.presetId
        || preset.homeId !== arm.homeId || preset.id !== arm.presetId
        || createCanonicalJsonSigningInput(preset.content.funding ?? null) !== createCanonicalJsonSigningInput(arm.funding)
        || digestPrivateProvisionBrokerSetupV1(preset) !== arm.setupDigest) return false;
    const seed = await readDelegateSeed(arm, opened.delegateSigningSeed);
    seed?.fill(0);
    return seed !== null;
}

/** Signed with the key only the Broker can have opened, so nobody in between can say that a Workflow is off. */
async function createWithdrawalReceipt(
    arm: PrivateProvisionBrokerArmV1, key: PrivateProvisionBrokerKey,
): Promise<PrivateProvisionBrokerArmWithdrawalReceiptV1 | null> {
    const signingSeed = await readPrivateProvisionBrokerArmDelegateV1(key, arm);
    const seed = signingSeed && await readDelegateSeed(arm, signingSeed);
    if (!seed) return null;
    try {
        const { brokerId, homeId, accountId, armId, automationId, templateVersion, triggerId } = arm;
        const unsigned = { v: 1 as const, brokerId, homeId, accountId, armId, automationId, templateVersion, triggerId, state: 'withdrawn' as const };
        return PrivateProvisionBrokerArmWithdrawalReceiptV1Schema.parse({ ...unsigned, receiptSignature: encodeBase64(await signAccountMlDsa65(
            createPrivateProvisionBrokerArmWithdrawalReceiptSigningInputV1(unsigned), seed, length => new Uint8Array(randomBytes(length)),
        ), 'base64url') });
    } finally {
        seed.fill(0);
    }
}

async function verifyStoredProvisionReceipt(result: unknown, occurrence: PrivateProvisionBrokerOccurrenceV1) {
    const stored = PrivateProvisionBrokerOperationReceiptV1Schema.safeParse(result);
    return stored.success && await verifyPrivateProvisionBrokerOperationReceiptV1(stored.data, occurrence) ? stored.data : null;
}

function createRequestAbortSignal(reply: FastifyReply) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    reply.raw.once('close', abort);
    if (reply.raw.destroyed) abort();
    return { signal: controller.signal, dispose: () => reply.raw.off('close', abort) };
}

/** Registers the independently authenticated, broker-owned managed-machine arm authority. */
export function registerPrivateProvisionBrokerRoutes(app: FastifyInstance, settings: Readonly<{
    brokerId: string;
    key: PrivateProvisionBrokerKey;
    /** Keys this Broker had before. They open the Workflows people signed while one of them was current. */
    previousKeys?: readonly PrivateProvisionBrokerKey[];
    store: PrivateProvisionBrokerStore;
    authenticatedHome: (request: FastifyRequest) => string | undefined;
    fetchProvider?: typeof fetch;
    /** The operator's compute providers and their keys, in the form a Home has them. */
    computeEnv?: NodeJS.ProcessEnv;
}>) {
    const env = settings.computeEnv ?? {};
    const keyOf = (arm: PrivateProvisionBrokerArmV1) =>
        [settings.key, ...settings.previousKeys ?? []].find(key => key.keyId === arm.envelope.keyId);

    app.post(PRIVATE_PROVISION_BROKER_KEY_HTTP_PATH_V1, async (): Promise<PrivateProvisionBrokerPublicKeyV1> => ({
        brokerId: settings.brokerId, keyId: settings.key.keyId, publicKey: encodeBase64(settings.key.publicKey, 'base64url'),
    }));

    app.post(PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1, { bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 }, async (request, reply) => {
        const parsed = requestSchema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send(brokerUnavailable());

        if ('arm' in parsed.data) {
            const { arm } = parsed.data;
            const { brokerId, armId, homeId, accountId } = arm;
            if (brokerId !== settings.brokerId) return reply.code(400).send(brokerUnavailable());
            if (homeId !== settings.authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
            const key = keyOf(arm);
            if (!key || arm.armingDelegation.capability !== 'restrictedEnrollmentAndFirstRun' || !await verifyPrivateProvisionBrokerArmV1(arm)
                || !await verifyRestrictedArmingDelegationV1({ delegation: arm.armingDelegation, accountMlDsa65Pk: arm.accountSigningPublicKey })) {
                return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
            }
            if (!await sealsWhatItShows(arm, key)) return reply.code(400).send(brokerUnavailable());
            const pinned = await settings.store.pinForm({ brokerId, armId, homeId, accountId,
                serializedArm: createCanonicalJsonSigningInput(arm) }).catch(() => null);
            return pinned === null ? reply.code(503).send(brokerUncertain())
                : pinned ? { state: 'armed' } : reply.code(409).send(brokerUnavailable());
        }

        const { withdrawal } = parsed.data;
        if (withdrawal.brokerId !== settings.brokerId) return reply.code(400).send(brokerUnavailable());
        if (withdrawal.homeId !== settings.authenticatedHome(request)) return reply.code(403).send(brokerUnavailable());
        try {
            const current = await settings.store.readForm(settings.brokerId, withdrawal.armId);
            // The answer to an earlier request. It says only that this form is off, and only its own Home gets it.
            if (current?.withdrawalReceipt && current.form.homeId === withdrawal.homeId) {
                return PrivateProvisionBrokerArmWithdrawalReceiptV1Schema.parse(current.withdrawalReceipt);
            }
            const arm = current && readPinnedArm(current.form.serializedArm);
            if (!arm || !await verifyPrivateProvisionBrokerArmWithdrawalV1(withdrawal, arm)) {
                return reply.code(403).send(brokerFailure('broker_signer_unavailable'));
            }
            const key = keyOf(arm);
            const receipt = key ? await createWithdrawalReceipt(arm, key) : null;
            await settings.store.withdrawForm(arm.brokerId, arm.armId, receipt);
            return receipt ?? reply.code(503).send(brokerUncertain());
        } catch {
            return reply.code(503).send(brokerUncertain());
        }
    });

    app.post(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1, async (request, reply) => {
        const parsed = operationRequestSchema.safeParse(request.body);
        if (!parsed.success || parsed.data.brokerId !== settings.brokerId) return reply.code(400).send(brokerUnavailable());
        const operation = parsed.data;
        const authenticatedHome = settings.authenticatedHome(request);
        if (!authenticatedHome) return reply.code(403).send(brokerUnavailable());
        const { brokerId, armId, scheduledFor } = operation;
        const { store } = settings;
        const current = await store.readForm(brokerId, armId).catch(() => null);
        if (current === null) return reply.code(503).send(brokerUncertain());
        if (!current) return reply.code(409).send(brokerUnavailable());
        if (current.form.homeId !== authenticatedHome) return reply.code(403).send(brokerUnavailable());
        const { operationId } = derivePrivateProvisionBrokerIdsV1(current.form, scheduledFor);
        const fetchProvider = settings.fetchProvider ?? globalThis.fetch;

        if (operation.operation !== 'managed.provision') {
            const erasure = operation.operation === 'managed.lifecycle' && operation.erasureAccountId !== undefined;
            if (erasure && current.form.accountId !== operation.erasureAccountId) return reply.code(403).send(brokerUnavailable());
            const abort = createRequestAbortSignal(reply);
            try {
                if (operation.operation === 'managed.lifecycle' && operation.intent === 'cleanup') {
                    // A due time without a computer is closed for good, so no late request can still make one.
                    const cleaned = await store.closeUnmade({ brokerId, armId, operationId, scheduledFor, erasure })
                        ? { state: 'cleaned' } : await store.readCleaned(operationId);
                    if (cleaned) return cleaned;
                }
                const persisted = await store.readOperation(operationId);
                const arm = readPinnedArm(current.form.serializedArm);
                if (!persisted || !arm) return reply.code(409).send(brokerUnavailable());

                if (operation.operation === 'managed.provision.complete') {
                    if (persisted.completion != null) {
                        return PrivateProvisionBrokerOperationCompletionAcceptedV1Schema.parse(persisted.completion);
                    }
                    const completed = await completePrivateProvisionBrokerOperation({
                        env, arm, operation: persisted, request: operation, signal: abort.signal, fetchProvider });
                    if (!completed) return reply.code(409).send(brokerUnavailable());
                    return PrivateProvisionBrokerOperationCompletionAcceptedV1Schema.parse(await store.settleCompletion(operationId, completed));
                }
                const key = operation.leaseExpiresAt === undefined ? undefined : keyOf(arm);
                const delegateSigningSeed = key && await readPrivateProvisionBrokerArmDelegateV1(key, arm);
                if (operation.leaseExpiresAt !== undefined && !delegateSigningSeed) return reply.code(409).send(brokerUnavailable());
                const effect = { store, env, arm, operation: persisted, signal: abort.signal, fetchProvider };
                const lifecycle = operation.leaseExpiresAt !== undefined && delegateSigningSeed
                    ? await renewPrivateProvisionBrokerOperation({ ...effect, delegateSigningSeed, leaseExpiresAt: operation.leaseExpiresAt })
                    : await runPrivateProvisionBrokerLifecycle({ ...effect, request: operation });
                if (!lifecycle) return reply.code(409).send(brokerUnavailable());
                if (lifecycle.state === 'cleaned') await store.settleCleanup({ brokerId, armId, operationId, outcome: lifecycle, erasure });
                return erasure && lifecycle.state === 'cleaned' ? { state: 'cleaned' } : lifecycle;
            } catch (error) {
                if (error instanceof ManagedMachineNativeRefusal) return reply.code(409).send(brokerFailure(error.code));
                return reply.code(503).send(brokerUncertain());
            } finally {
                abort.dispose();
            }
        }

        const arm = readPinnedArm(current.form.serializedArm);
        if (!arm || current.withdrawn) return reply.code(403).send(brokerUnavailable());
        // A press is the person's own signed start. Its time only names it: the device's clock may differ from this one.
        const scheduled = isPrivateBrokerDueOccurrence({ schedule: arm.trigger.schedule, startsAt: arm.startsAt }, scheduledFor, Date.now());
        if (!scheduled && !(operation.press && await verifyPrivateProvisionBrokerPressV1(operation.press, arm, scheduledFor))) {
            return reply.code(409).send(brokerUnavailable());
        }
        const key = keyOf(arm);
        const material = key && await readPrivateProvisionBrokerArmForStartV1(key, arm);
        if (material === 'automation_rearm_required') return reply.code(409).send(brokerFailure(material));
        if (!material) return reply.code(409).send(brokerUnavailable());
        const compute = await loadHomeCompute(env).catch(() => null);
        if (!compute) return reply.code(503).send(brokerUncertain());
        // The Home only names the entry. What it stands for comes from the Broker's own list.
        const entry = compute.providers.find(item => item.entry.id === operation.provider);
        const selection = entry && readHomeComputerLaunch(entry, arm.funding.size);
        const launch = selection && selection !== 'policy_excluded' ? selection : null;
        const refusalCode = selection === 'policy_excluded' ? 'home_compute_policy_excluded' : 'provider_unavailable';
        const occurrence = { arm, scheduledFor };
        const consumed = await store.consumeProvision({ brokerId, armId, operationId, scheduledFor, launch, refusalCode,
            leaseExpiresAt: operation.leaseExpiresAt, maxLeaseSeconds: arm.maxLeaseSeconds,
            occurrenceExpiresAt: scheduled ? readPrivateProvisionLatestEndV1(occurrence) : undefined,
            provider: operation.provider }).catch(() => undefined);
        if (consumed === undefined) return reply.code(503).send(brokerUncertain());
        if (!consumed) return launch ? reply.code(403).send(brokerUnavailable()) : reply.code(409).send(brokerFailure(refusalCode));
        if (consumed.kind === 'replay') {
            return await verifyStoredProvisionReceipt(consumed.result, occurrence) ?? reply.code(503).send(brokerUncertain());
        }
        const nothingMade = (code: string) => ({ state: 'nothing_made', code }) satisfies z.input<typeof PrivateProvisionBrokerOperationResultV1Schema>;
        if (consumed.kind === 'refused') return nothingMade(consumed.code);
        const abort = createRequestAbortSignal(reply);
        try {
            let receipt: PrivateProvisionBrokerOperationReceiptV1 | null;
            let refusal: string | undefined;
            try {
                receipt = await provisionPrivateProvisionBrokerOperation({
                    arm,
                    operation: consumed.operation,
                    scheduled: operation.press === undefined,
                    material,
                    env,
                    ...(consumed.nativeResult ? { retainedResult: consumed.nativeResult } : {}),
                    async reportResult(result) {
                        await store.recordNativeProvisionResult(operationId, operation.provider, result);
                        if (result.kind === 'rejected') refusal = result.code;
                    },
                    signal: abort.signal,
                    fetchProvider,
                });
            } catch (error) {
                if (refusal) return nothingMade(refusal);
                if (error instanceof ManagedMachineNativeRefusal) return reply.code(409).send(brokerFailure(error.code));
                return reply.code(503).send(brokerUncertain());
            }
            if (!receipt) return reply.code(503).send(brokerUncertain());
            if (await store.settleProvision(operationId, receipt).catch(() => false)) return receipt;
            // A concurrent finisher or lost UPDATE acknowledgement can leave a different durable receipt.
            const durable = await store.readOperation(operationId).catch(() => undefined);
            return await verifyStoredProvisionReceipt(durable?.result, occurrence) ?? reply.code(503).send(brokerUncertain());
        } finally {
            abort.dispose();
        }
    });
}
