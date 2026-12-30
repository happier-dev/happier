import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../crypto/accountMlDsa65WireSizes.js';
import { AccountPqEnrollmentFactsV1Schema, AccountPqEnrollmentKeyFieldsV1Schema } from '../crypto/accountPqEnrollmentSchemasV1.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';

export const canonicalSha256 = lazyZodSchema(() => z.string().check(z.regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u)));
export const canonicalSignature = lazyZodSchema(() => z.string().check(
    z.length(Math.ceil(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES * 4 / 3)),
    z.refine(value => {
        const bytes = decodeBase64(value, 'base64url');
        return bytes.byteLength === ACCOUNT_ML_DSA_65_SIGNATURE_BYTES && encodeBase64(bytes, 'base64url') === value;
    }),
));
export const passwordRevision = lazyZodSchema(() => z.nullable(z.number().check(z.int(), z.minimum(1))));
export const scope = lazyZodSchema(() => z.strictObject({
    homeId: AccountPqEnrollmentFactsV1Schema.shape.homeId,
    accountId: AccountPqEnrollmentFactsV1Schema.shape.accountId,
}));
export const AccountRecoveryRotationFactsV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(2),
    ...scope.shape,
    ed25519Pk: AccountPqEnrollmentFactsV1Schema.shape.ed25519Pk,
    ...AccountPqEnrollmentKeyFieldsV1Schema.shape,
    previousBindingDigest: canonicalSha256,
    historyDigest: canonicalSha256,
    expectedPasswordRevision: passwordRevision,
    passwordEnvelopeDigest: z.nullable(canonicalSha256),
}).check(z.refine(value => (value.expectedPasswordRevision === null) === (value.passwordEnvelopeDigest === null))));
export type AccountRecoveryRotationFactsV1 = z.infer<typeof AccountRecoveryRotationFactsV1Schema>;

export const AccountRecoveryRotationBindingV1Schema = lazyZodSchema(() => z.strictObject({
    binding: AccountRecoveryRotationFactsV1Schema,
    possessionSignature: canonicalSignature,
}));
export type AccountRecoveryRotationBindingV1 = z.infer<typeof AccountRecoveryRotationBindingV1Schema>;
