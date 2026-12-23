import { RegistryContentRefV1Schema } from './registryContentRefV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/** Persisted item state; format readers consume this without importing the checker. */
export const RegistryUpstreamV1Schema = lazyZodSchema(() => z.strictObject({
  state: z.enum(['current', 'update_available', 'removed_from_source']),
  latest: z.optional(RegistryContentRefV1Schema),
}));
export type RegistryUpstreamV1 = z.infer<typeof RegistryUpstreamV1Schema>;
