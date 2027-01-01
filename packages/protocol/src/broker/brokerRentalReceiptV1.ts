import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { computeActionInputApprovalDigestV1 } from '../actions/actionInputApprovalDigestV1.js';
import { QualifiedConnectedAccountCredentialPayloadV1Schema, type QualifiedConnectedAccountCredentialPayloadV1 }
    from '../connect/qualifiedConnectedAccountCredentialPayloadV1.js';
import { openMachineSecretGrantBoxV1, sealMachineSecretGrantBoxV1 } from '../deployments/machineSecretGrantV1.js';
import { ConnectedServiceCredentialRevisionV1Schema } from '../connect/connectedServiceSchemas.js';
import { QualifiedConnectedAccountRefSchema } from '../connect/qualifiedConnectedAccountPersistence.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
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


export const BrokerRentalSessionSignInRequestV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('rental-session-sign-in'),
    managedId: BrokerRentalRoutingV1Schema.shape.managedId,
    machineId: z.string().check(z.minLength(1)),
    ...MachineInstallationPublicFactsV1Schema.shape,
    sessionId: z.string().check(z.minLength(1)),
}));
export type BrokerRentalSessionSignInRequestV1 = z.output<typeof BrokerRentalSessionSignInRequestV1Schema>;

const rentalSessionSignInScope = lazyZodSchema(() => z.strictObject({
    ...BrokerRentalSessionSignInRequestV1Schema.shape,
    brokerId: BrokerPressV1Schema.shape.brokerId,
    homeId: BrokerPressV1Schema.shape.homeId,
    accountId: BrokerPressV1Schema.shape.requester.shape.accountId,
    operationId: BrokerPressV1Schema.shape.operationId,
    entryDigest: BrokerRentalRoutingV1Schema.shape.entryDigest,
    ref: asProtocolZod(QualifiedConnectedAccountRefSchema),
    authenticationModeId: z.string().check(z.minLength(1)),
}));
export type BrokerRentalSessionSignInScopeV1 = z.output<typeof rentalSessionSignInScope>;

export const BrokerRentalSessionSignInPacketV1Schema = lazyZodSchema(() => z.strictObject({
    scope: rentalSessionSignInScope,
    sealedCredential: z.string().check(z.base64()),
    signature: z.string(),
}));
export type BrokerRentalSessionSignInPacketV1 = z.output<typeof BrokerRentalSessionSignInPacketV1Schema>;

/** The requesting device selects the account and stores its verified Broker packet in the Session grant. */
export const BrokerRentalSessionSignInDeliveryV1Schema = lazyZodSchema(() => z.strictObject({
    account: asProtocolZod(QualifiedConnectedAccountRefSchema),
    authenticationModeId: z.string().check(z.minLength(1)),
    credentialRevision: ConnectedServiceCredentialRevisionV1Schema,
    packet: BrokerRentalSessionSignInPacketV1Schema,
}));
export type BrokerRentalSessionSignInDeliveryV1 = z.output<typeof BrokerRentalSessionSignInDeliveryV1Schema>;

function rentalSessionSignInContext(scope: BrokerRentalSessionSignInScopeV1): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({ domain: 'happier:broker:rental-session-sign-in:v1', scope }));
}
export function createBrokerRentalSessionSignInSignatureInputV1(
    scope: BrokerRentalSessionSignInScopeV1, sealedCredential: string,
): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({ domain: 'happier:broker:rental-session-sign-in-packet:v1', scope, sealedCredential }));
}
export async function verifyBrokerRentalSessionSignInPacketV1(input: unknown, signingPublicKey: string,
    expected: BrokerRentalSessionSignInScopeV1): Promise<BrokerRentalSessionSignInPacketV1 | null> {
    const packet = BrokerRentalSessionSignInPacketV1Schema.safeParse(input).data;
    if (!packet || createCanonicalJsonSigningInput(packet.scope) !== createCanonicalJsonSigningInput(expected)) return null;
    const { scope, signature, sealedCredential } = packet;
    return await verifyBrokerOwnerSignatureV1(signingPublicKey, signature, createBrokerRentalSessionSignInSignatureInputV1(scope, sealedCredential))
        ? packet : null;
}

export async function sealBrokerRentalSessionSignInV1(input: Readonly<{
    scope: BrokerRentalSessionSignInScopeV1;
    credential: QualifiedConnectedAccountCredentialPayloadV1;
    recipientXWingPublicKey: Uint8Array;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<string> {
    const plaintext = new TextEncoder().encode(JSON.stringify(input.credential));
    try {
        return await sealMachineSecretGrantBoxV1({ ...input, plaintext, context: rentalSessionSignInContext(input.scope) });
    } finally {
        plaintext.fill(0);
    }
}

export async function openBrokerRentalSessionSignInV1(input: Readonly<{
    packet: BrokerRentalSessionSignInPacketV1;
    recipientXWingSeed: Uint8Array;
}>): Promise<QualifiedConnectedAccountCredentialPayloadV1 | null> {
    const { packet, recipientXWingSeed } = input;
    const plaintext = await openMachineSecretGrantBoxV1({ sealedContent: packet.sealedCredential,
        context: rentalSessionSignInContext(packet.scope), recipientXWingSeed });
    if (!plaintext) return null;
    try {
        return QualifiedConnectedAccountCredentialPayloadV1Schema.safeParse(JSON.parse(new TextDecoder().decode(plaintext))).data ?? null;
    } catch {
        return null;
    } finally {
        plaintext.fill(0);
    }
}
