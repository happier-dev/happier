import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { RegistryItemPointerV1Schema } from './registryContentRefV1.js';

export const RegistryCopyMemberKeyV1Schema = z.string().check(z.uuid());

/** Private source-item publication identity, separate from recipient copy lineage. */
export const StorePublishedAsV1Schema = lazyZodSchema(() => z.strictObject({
  indexUrl: z.string().check(z.minLength(1)),
  listingId: z.string().check(z.minLength(1)),
}));
export type StorePublishedAsV1 = z.infer<typeof StorePublishedAsV1Schema>;

/** Private copy metadata. The public locator also stands on its own. */
export const RegistryCopyLineageV1Schema = lazyZodSchema(() => z.strictObject({
  source: RegistryItemPointerV1Schema,
  baseContentHash: z.string().check(z.regex(/^[0-9a-f]{64}$/u)),
  memberKey: z.optional(RegistryCopyMemberKeyV1Schema),
}));
export type RegistryCopyLineageV1 = z.infer<typeof RegistryCopyLineageV1Schema>;
