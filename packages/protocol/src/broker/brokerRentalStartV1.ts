import { z } from '../zodRuntimePolicy.js';

import { AutomationEventPositiveSafeIntegerV1Schema } from '../automations/automationColumnBoundsV1.js';
import { AutomationTriggerReferenceV1Schema } from '../automations/automationTriggerIdentity.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { HomeConnectionDescriptorV1Schema } from '../auth/homeConnectionDescriptorV1.js';
import { AccountPqEnrollmentBindingV1Schema } from '../crypto/accountPqEnrollment.js';
import { encodeBase64 } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { sealXWingBoxV1 } from '../crypto/xWingBoxV1.js';
import { loadXWingDraft11 } from '../crypto/xWingDraft11.js';
import { DeploymentIdentifierV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { derivePrivateBrokerOccurrenceIdV1 } from '../deployments/privateBrokerOccurrenceIdV1.js';
import { HomeComputerFundingV1Schema } from '../machines/managed/homeComputeV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { BrokerPressV1Schema, BrokerEntrySuccessV1Schema, BrokerSealedSecretV1Schema } from './brokerJobV1.js';
import { BrokerPermissionPublicKeyV1Schema } from './brokerPermissionV1.js';

const positiveDate = z.int().check(z.positive(), z.lte(8_640_000_000_000_000));
export const BrokerRentalLeaseV1Schema = z.strictObject({
    id: z.string().check(z.minLength(1)), endsAt: positiveDate,
});
export const BrokerRentalRetentionV1Schema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('run'), endsAt: positiveDate }),
    z.strictObject({ kind: z.literal('computer'), storageMs: positiveDate }),
]);

export type BrokerRentalRetentionV1 = z.output<typeof BrokerRentalRetentionV1Schema>;
export const BrokerRentalScheduledRunRetentionV1Schema = z.strictObject({ kind: z.literal('scheduled-run'), durationMs: positiveDate });

export const BrokerRentalWorkflowStartV1Schema = lazyZodSchema(() => z.strictObject({
    ...AutomationTriggerReferenceV1Schema.shape,
    templateVersion: AutomationEventPositiveSafeIntegerV1Schema,
}));
export type BrokerRentalWorkflowStartV1 = z.output<typeof BrokerRentalWorkflowStartV1Schema>;

/** Locator for the admitted rental whose operation is also the pressed Workflow Run id. */
export const BrokerRentalWorkflowRunV1Schema = lazyZodSchema(() => z.strictObject({
    managedId: DeploymentIdentifierV1Schema,
    operationId: BrokerPressV1Schema.shape.operationId,
}));
export type BrokerRentalWorkflowRunV1 = z.output<typeof BrokerRentalWorkflowRunV1Schema>;

export const BrokerRentalStartV1Schema = z.strictObject({
    kind: z.literal('rental-start'),
    entries: z.array(z.strictObject({
        entryDigest: BrokerEntrySuccessV1Schema.shape.entryDigest,
        providerId: z.string().check(z.minLength(1)),
    })).check(z.minLength(1), z.refine(entries => new Set(entries.map(entry => entry.entryDigest)).size === entries.length)),
    renterSigningPublicKey: z.string(),
    /** When present, only an encrypted account-machine registration can satisfy this Start. */
    renterEncryptionPublicKey: z.optional(AccountPqEnrollmentBindingV1Schema.shape.xWingDraft11Pk),
    withdrawalPublicKey: z.optional(BrokerPermissionPublicKeyV1Schema),
    funding: HomeComputerFundingV1Schema,
    region: z.optional(z.string().check(z.minLength(1))),
    retention: z.union([BrokerRentalRetentionV1Schema, BrokerRentalScheduledRunRetentionV1Schema]),
    home: HomeConnectionDescriptorV1Schema,
    sealedOperand: BrokerSealedSecretV1Schema,
    workflow: z.optional(BrokerRentalWorkflowStartV1Schema),
}).check(z.refine(start => start.workflow === undefined || start.retention.kind === 'run'));
export type BrokerRentalStartV1 = z.output<typeof BrokerRentalStartV1Schema>;

export function brokerRentalOperandContext(operationId: string, keyId: string): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({
        domain: 'happier:broker:rental-operand:v1', operationId, keyId,
    }));
}

export async function sealBrokerRentalOperandV1(input: Readonly<{
    wrappingKey: Readonly<{ keyId: string; publicKey: string }>;
    operandId: string;
    value: unknown;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<z.output<typeof BrokerSealedSecretV1Schema> | null> {
    const { keyId, publicKey } = input.wrappingKey;
    const recipientPublicKey = decodeCanonicalBase64UrlFixedLength(publicKey, XWING_DRAFT11_PUBLIC_KEY_BYTES);
    if (!recipientPublicKey) return null;
    const kem = await loadXWingDraft11();
    const plaintext = new TextEncoder().encode(createCanonicalJsonSigningInput(input.value));
    try {
        return { keyId, ciphertext: encodeBase64(sealXWingBoxV1({ plaintext, recipientPublicKey, kem,
            purpose: 'private-deployment-broker', context: brokerRentalOperandContext(input.operandId, keyId),
            randomBytes: input.randomBytes }), 'base64url') };
    } finally {
        plaintext.fill(0);
    }
}

export function deriveHomeBrokerRentalManagedIdV1(homeId: string, accountId: string, operationId: string, candidateIndex: number): string {
    return derivePrivateBrokerOccurrenceIdV1('happier:home:broker-rental:v1', homeId, accountId, operationId, candidateIndex);
}
