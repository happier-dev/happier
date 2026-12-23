import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/**
 * The requester's own App opened this encrypted Ask and carries its content key, inside the decide call sealed to
 * the admitted installation, to another person's Machine that holds none of the requester's Account keys.
 * The key opens only this Ask. The Machine opens nothing unless the stored row is exactly the revision and body shown.
 */
export const OpenedTargetActionAskV1Schema = lazyZodSchema(() => z.strictObject({
  /** This Ask's own content key (base64); never an Account key or the row's provenance key. */
  dataKey: z.string().check(z.minLength(1)),
  /** The row's wrapped key as stored, so a key for another Artifact is refused before anything opens. */
  dataEncryptionKey: z.string().check(z.minLength(1)),
  headerVersion: z.number().check(z.int(), z.nonnegative()),
  bodyVersion: z.number().check(z.int(), z.nonnegative()),
  /** computeOpenedTargetActionAskBodyDigestV1 of the stored encrypted body the App opened. */
  bodySha256: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
}));
export type OpenedTargetActionAskV1 = z.infer<typeof OpenedTargetActionAskV1Schema>;

/** Home numbers revisions; this binds the shown revision to its exact ciphertext, as Home serves it. */
export function computeOpenedTargetActionAskBodyDigestV1(storedEncryptedBody: string): string {
  return computeSha256HexDigest(storedEncryptedBody);
}
