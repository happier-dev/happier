import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

function createPluginUiArtifactHostingCapabilityV1Schema(strict: boolean) {
  const object = strict ? z.strictObject : z.object;
  return z.union([
    object({ enabled: z.literal(false) }),
    object({
      enabled: z.literal(true),
      maxArtifactBytes: z.number().check(z.int(), z.positive()),
      maxAccountBytes: z.number().check(z.int(), z.positive()),
    }).check(z.refine((value) => value.maxAccountBytes >= value.maxArtifactBytes, 'The Account hosting limit must admit one artifact.')),
  ]);
}

export const PluginUiArtifactHostingCapabilityV1ReadSchema = lazyZodSchema(() =>
  z.catch(createPluginUiArtifactHostingCapabilityV1Schema(false), { enabled: false }),
);
/** Authoring remains closed; the feature response reads the same union tolerantly. */
export const PluginUiArtifactHostingCapabilityV1Schema = lazyZodSchema(() => createPluginUiArtifactHostingCapabilityV1Schema(true));
export type PluginUiArtifactHostingCapabilityV1 = z.infer<typeof PluginUiArtifactHostingCapabilityV1Schema>;
