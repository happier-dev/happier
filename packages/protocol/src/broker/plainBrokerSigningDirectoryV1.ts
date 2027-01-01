import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, verifyAccountMlDsa65 } from '../crypto/accountMlDsa65.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { z } from '../zodRuntimePolicy.js';
import { brokerCanonicalBytesV1, brokerIdentifierSchemaV1 } from './brokerEntryV1.js';

export const ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1 = '/v1/account/broker-signing-key';

export function decodePlainBrokerSigningPublicKeyV1(key: string) {
    return decodeCanonicalBase64UrlFixedLength(key, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
}

const plainBrokerSigningPublicKeySchema = () => z.string().check(z.refine(key => decodePlainBrokerSigningPublicKeyV1(key) !== null));

export const PlainBrokerSigningCurrentV1Schema = lazyZodSchema(() => z.strictObject({
    signingPublicKey: z.nullable(plainBrokerSigningPublicKeySchema()),
}));

const PlainBrokerSigningNominationV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    homeId: brokerIdentifierSchemaV1,
    accountId: brokerIdentifierSchemaV1,
    signingPublicKey: plainBrokerSigningPublicKeySchema(),
    expectedPriorSigningPublicKey: z.nullable(plainBrokerSigningPublicKeySchema()),
}).check(z.refine(statement => statement.signingPublicKey !== statement.expectedPriorSigningPublicKey)));
export type PlainBrokerSigningNominationV1 = z.output<typeof PlainBrokerSigningNominationV1Schema>;

export const SignedPlainBrokerSigningNominationV1Schema = lazyZodSchema(() => z.strictObject({
    statement: PlainBrokerSigningNominationV1Schema,
    signature: z.string().check(z.refine(signature =>
        decodeCanonicalBase64UrlFixedLength(signature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES) !== null)),
}));
export type SignedPlainBrokerSigningNominationV1 = z.output<typeof SignedPlainBrokerSigningNominationV1Schema>;

export const PlainBrokerSigningNominationConflictV1Schema = lazyZodSchema(() => z.strictObject({
    error: z.enum(['account_not_plain', 'plain_broker_signer_changed']),
}));

export function createPlainBrokerSigningNominationInputV1(statement: PlainBrokerSigningNominationV1): Uint8Array {
    return brokerCanonicalBytesV1({ domain: 'happier:plain-broker-signing-directory:v1', statement });
}

export async function verifyPlainBrokerSigningNominationV1(nomination: SignedPlainBrokerSigningNominationV1): Promise<boolean> {
    const publicKey = decodePlainBrokerSigningPublicKeyV1(nomination.statement.signingPublicKey);
    const signature = decodeCanonicalBase64UrlFixedLength(nomination.signature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
    return publicKey !== null && signature !== null
        && await verifyAccountMlDsa65(createPlainBrokerSigningNominationInputV1(nomination.statement), signature, publicKey);
}
