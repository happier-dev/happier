import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/**
 * Wire shape of an encrypted push field. Kept free of crypto imports so payload
 * schemas (such as Live Activity requests) can carry it without loading ciphers.
 * Sealing and opening live in `encryptedPushContentV1.ts`.
 */
export const EncryptedPushContentV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ v: z.literal(1), key: z.literal('account_notice'), envelope: z.string().check(z.minLength(1)), payload: z.string().check(z.minLength(1)) }),
  z.strictObject({ v: z.literal(1), key: z.literal('session'), payload: z.string().check(z.minLength(1)) }),
]));
export type EncryptedPushContentV1 = z.infer<typeof EncryptedPushContentV1Schema>;

/** The push data field that carries `EncryptedPushContentV1`. */
export const ENCRYPTED_PUSH_CONTENT_DATA_FIELD_V1 = 'encryptedContentV1';
/** The recipient a protected push is sealed for. Bound in the additional data; delivery facts, never routing data. */
export const PUSH_CONTENT_RECIPIENT_BINDING_KEYS_V1 = ['homeServerIdentityId', 'registrationId'] as const;
