import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { RegistryFormatV1Schema } from './registrySourcesV1.js';
import { RegistryPackageContentRefV1Schema, RegistryRemoteContentRefV1Schema } from './registryContentRefV1.js';

/** Where an installed registry item came from; persisted in Account settings and item records. */
export const RegistryRemoteProvenanceV1Schema = lazyZodSchema(() => z.strictObject({
  sourceId: z.string().check(z.minLength(1)), format: RegistryFormatV1Schema, sourceUrl: z.string().check(z.minLength(1)),
  itemId: z.string(), ref: RegistryRemoteContentRefV1Schema, importedAt: z.number().check(z.int(), z.nonnegative()),
}));
export type RegistryRemoteProvenanceV1 = z.infer<typeof RegistryRemoteProvenanceV1Schema>;
export const RegistryProvenanceV1Schema = lazyZodSchema(() => z.union([
  RegistryRemoteProvenanceV1Schema,
  z.strictObject({ sourceId: z.string().check(z.minLength(1)), format: z.literal('happier-catalog'),
    sourceUrl: z.optional(z.never()), itemId: z.string(), ref: RegistryPackageContentRefV1Schema,
    importedAt: z.number().check(z.int(), z.nonnegative()) }),
]));
export type RegistryProvenanceV1 = z.infer<typeof RegistryProvenanceV1Schema>;
