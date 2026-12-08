import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { projectNativeJsonValueForTransport } from '../json/strictJsonValue.js';
import { RegistryItemPointerV1Schema } from './registryContentRefV1.js';

export const RegistryCopyMemberKeyV1Schema = z.string().check(z.uuid());

/** Private copy metadata. The public locator also stands on its own. */
export const RegistryCopyLineageV1Schema = lazyZodSchema(() => z.strictObject({
  source: RegistryItemPointerV1Schema,
  baseContentHash: z.string().check(z.regex(/^[0-9a-f]{64}$/u)),
  memberKey: z.optional(RegistryCopyMemberKeyV1Schema),
}));

export function hashRegistryCopyContentV1(content: unknown): string {
  return computeSha256HexDigest(createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(content)));
}
