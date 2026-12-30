import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { computeActionInputApprovalDigestV1 } from '../actions/actionInputApprovalDigestV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { MachineInstallationPublicFactsV1Schema } from '../machines/identity/installationKeySchemas.js';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { HomeComputeSizeV1Schema } from '../machines/managed/homeComputeV1.js';
import { BrokerJobV1Schema, BrokerPressV1Schema, BrokerRentalRoutingV1Schema, createBrokerPressSigningInputV1,
    verifyBrokerOwnerSignatureV1 } from './brokerJobV1.js';
import { openBrokerAnswerV1 } from './brokerOAuthV1.js';
import { BrokerRentalRetentionV1Schema, BrokerRentalStartV1Schema, deriveHomeBrokerRentalManagedIdV1 } from './brokerRentalStartV1.js';

const receipt = () => z.strictObject({
    v: z.literal(1),
    brokerId: BrokerPressV1Schema.shape.brokerId,
    homeId: BrokerPressV1Schema.shape.homeId,
    operationId: BrokerPressV1Schema.shape.operationId,
    entryDigest: BrokerRentalRoutingV1Schema.shape.entryDigest,
    managedId: BrokerRentalRoutingV1Schema.shape.managedId,
    size: HomeComputeSizeV1Schema,
    retention: BrokerRentalRetentionV1Schema,
    installation: MachineInstallationPublicFactsV1Schema,
});
export const BrokerRentalReceiptV1Schema = lazyZodSchema(receipt);
export const SignedBrokerRentalReceiptV1Schema = lazyZodSchema(() => z.strictObject({
    receipt: BrokerRentalReceiptV1Schema, signature: z.string(),
}));
export type BrokerRentalReceiptV1 = z.output<typeof BrokerRentalReceiptV1Schema>;

export function createBrokerRentalReceiptSigningInputV1(value: BrokerRentalReceiptV1): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({ domain: 'happier:broker:rental-installation:v1', receipt: value }));
}

export type BrokerRentalReceiptExpectationV1 = Omit<BrokerRentalReceiptV1, 'v' | 'installation'>;

export async function verifyBrokerRentalReceiptV1(value: unknown, signingPublicKey: string, expected: BrokerRentalReceiptExpectationV1) {
    const parsed = SignedBrokerRentalReceiptV1Schema.safeParse(value);
    if (!parsed.success) return null;
    const { receipt, signature } = parsed.data;
    if (receipt.brokerId !== expected.brokerId || receipt.homeId !== expected.homeId || receipt.operationId !== expected.operationId
        || receipt.entryDigest !== expected.entryDigest || receipt.managedId !== expected.managedId
        || receipt.size !== expected.size
        || createCanonicalJsonSigningInput(receipt.retention) !== createCanonicalJsonSigningInput(expected.retention)) return null;
    return await verifyBrokerOwnerSignatureV1(signingPublicKey, signature, createBrokerRentalReceiptSigningInputV1(receipt)) ? receipt : null;
}

/** Verify the Account’s original press again before treating a Home-carried answer as a recipient. */
export async function openVerifiedBrokerRentalReceiptV1(input: Readonly<{
    originalJob: unknown;
    sealedAnswer: string;
    answerKey: Uint8Array;
    accountId: string;
    accountSigningPublicKey: string;
    pin: Readonly<{ homeId: string; brokerId: string; rentalReceiptPublicKey: string }>;
    managedId: string;
}>): Promise<BrokerRentalReceiptV1 | null> {
    const job = BrokerJobV1Schema.safeParse(input.originalJob);
    if (!job.success) return null;
    const { request, signature } = job.data.press;
    const { pin } = input;
    if (request.homeId !== pin.homeId || request.brokerId !== pin.brokerId
        || request.requester.accountId !== input.accountId || request.actionId !== MANAGED_ACQUIRE_ACTION_ID_V1
        || request.inputDigest !== computeActionInputApprovalDigestV1(request.actionId, job.data.input)
        || !await verifyBrokerOwnerSignatureV1(input.accountSigningPublicKey, signature, createBrokerPressSigningInputV1(request))) return null;
    const start = BrokerRentalStartV1Schema.safeParse(job.data.input);
    if (!start.success || start.data.renterSigningPublicKey !== input.accountSigningPublicKey
        || start.data.home.homeServerIdentityId !== pin.homeId) return null;
    const retention = BrokerRentalRetentionV1Schema.safeParse(start.data.retention);
    if (!retention.success) return null;
    const entry = start.data.entries.find(({ entryDigest }, index) =>
        deriveHomeBrokerRentalManagedIdV1(pin.homeId, input.accountId, request.operationId, index) === input.managedId
        && request.entries.some(pin => pin.entryDigest === entryDigest));
    if (!entry) return null;
    const answer = openBrokerAnswerV1(input.answerKey, request.operationId, start.data.kind, input.sealedAnswer, SignedBrokerRentalReceiptV1Schema);
    return verifyBrokerRentalReceiptV1(answer, pin.rentalReceiptPublicKey, {
        homeId: pin.homeId, brokerId: pin.brokerId, operationId: request.operationId, managedId: input.managedId,
        entryDigest: entry.entryDigest, size: start.data.funding.size, retention: retention.data,
    });
}
