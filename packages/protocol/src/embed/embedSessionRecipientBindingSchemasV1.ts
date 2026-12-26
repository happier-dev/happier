import { ApiTokenXWingContentPublicKeySchema } from '../auth/accountApiTokenCredentialV1.js';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const EmbedSessionRecipientBindingV1Schema = lazyZodSchema(() => z.string().check(z.refine(
  value => readEncryptedDataKeyEnvelopeV1Base64Tag(value) === ENCRYPTED_DATA_KEY_SELF_TAG,
)));

/** Version 2 is `embedSessionRecipientBindingV2`'s readable statement: `v2.<payload>.<signature>`. */
export const EmbedSessionRecipientBindingV2StringSchema = lazyZodSchema(() => z.string().check(z.regex(/^v2\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/u)));
export const EmbedSessionRecipientBindingSchema = lazyZodSchema(() => z.union([
  EmbedSessionRecipientBindingV1Schema, EmbedSessionRecipientBindingV2StringSchema,
]));

const TargetIdSchema = lazyZodSchema(() => z.string().check(z.minLength(1)));
/** An API-token grant's targets; null means everything the Account can open. */
export const EmbedSessionTargetsV1Schema = lazyZodSchema(() => z.nullable(z.strictObject({
  sessions: z.array(TargetIdSchema),
  machines: z.array(TargetIdSchema),
  environments: z.optional(z.array(TargetIdSchema)),
})));
export type EmbedSessionTargetsV1 = z.infer<typeof EmbedSessionTargetsV1Schema>;

/** What the Home stores about the key of one Embed or limited token. An older key has no binding. */
export const EmbedSessionRecipientStateV1Schema = lazyZodSchema(() => z.strictObject({
  publicKey: ApiTokenXWingContentPublicKeySchema,
  binding: z.optional(EmbedSessionRecipientBindingSchema),
}));
export type EmbedSessionRecipientStateV1 = z.infer<typeof EmbedSessionRecipientStateV1Schema>;
