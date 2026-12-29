import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { readXWingDraft11PublicKeyBase64 } from '../../crypto/xWingDraft11.js';

export const RequesterBootstrapPublicKeyV1Schema = lazyZodSchema(() =>
  z.string().check(z.refine(value => readXWingDraft11PublicKeyBase64(value) !== null)));

/**
 * What a person's device sends to a Machine: their sign-in, never an Account key. A Machine of their own uses the
 * keys its daemon already holds; any other Machine works without them. The schema refuses every other field, so no
 * caller can put a content root, predecessor key pair or recovery secret in a box.
 * `accountXWingPublicKey` is public: a receiver seals the requester's own records (an Ask) to it, and only after the
 * Home's signed proof names it.
 */
export const SessionRequesterBootstrapCredentialsV1Schema = lazyZodSchema(() => z.strictObject({
    token: z.string().check(z.minLength(1)),
    accountXWingPublicKey: z.optional(RequesterBootstrapPublicKeyV1Schema),
}));

/** C41 signs the complete existing Machine RPC envelope, including this private payload. */
export const SessionRequesterInstallationSealedBootstrapV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('installation_sealed_v1'),
  installationId: z.string().check(z.trim(), z.minLength(1)),
  ciphertext: z.string().check(z.regex(/^[A-Za-z0-9_-]+$/u)),
}));
