import { encodeBase64 } from '../crypto/base64.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { brokerBase64UrlSchemaV1, brokerCanonicalBytesV1, brokerDigestSchemaV1, brokerIdentifierSchemaV1, brokerScopeFieldsV1 } from './brokerEntryV1.js';
import { BrokerPermissionRefV1Schema } from './brokerPermissionReferenceV1.js';

const BrokerMachineCredentialDeliveryV1Schema = lazyZodSchema(() => z.strictObject({
    ...brokerScopeFieldsV1(),
    accountId: brokerIdentifierSchemaV1,
    entryDigest: brokerDigestSchemaV1,
    permission: BrokerPermissionRefV1Schema,
    operationId: z.uuid(),
    refusedAccessTokenFingerprint: z.optional(z.string().check(z.minLength(1))),
}));
type BrokerMachineCredentialDeliveryV1 = z.output<typeof BrokerMachineCredentialDeliveryV1Schema>;

export const BrokerMachineCredentialJobV1Schema = lazyZodSchema(() => z.strictObject({
    delivery: BrokerMachineCredentialDeliveryV1Schema,
    publisher: z.string().check(brokerBase64UrlSchemaV1),
}));
export type BrokerMachineCredentialJobV1 = z.output<typeof BrokerMachineCredentialJobV1Schema>;

export const BrokerMachineCredentialSuccessV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true),
    result: z.strictObject({
        sealedCredential: z.string().check(brokerBase64UrlSchemaV1),
        deliverySignature: z.string().check(brokerBase64UrlSchemaV1),
    }),
}));

export const BROKER_MACHINE_CREDENTIAL_PERMISSION_DENIED = 'broker_machine_credential_permission_denied' as const;

export function createBrokerMachineCredentialSealContextV1(delivery: BrokerMachineCredentialDeliveryV1, installationId: string): Uint8Array {
    return brokerCanonicalBytesV1({ domain: 'happier:broker:machine-credential:v1', delivery, installationId });
}

export function createBrokerMachineCredentialAnswerSigningInputV1(context: Uint8Array, sealedCredential: string): Uint8Array {
    return brokerCanonicalBytesV1({
        domain: 'happier:broker:machine-credential-answer:v1',
        context: encodeBase64(context, 'base64url'),
        sealedCredential,
    });
}
