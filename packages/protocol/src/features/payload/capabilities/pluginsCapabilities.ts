import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

import { PluginUiArtifactHostingCapabilityV1ReadSchema } from '../../../plugins/availability/uiArtifactHostingCapabilityV1.js';

export const PluginsCapabilitiesSchema = lazyZodSchema(() => z.object({
  uiArtifactHosting: PluginUiArtifactHostingCapabilityV1ReadSchema,
  /** Channel plugins whose app this Home runs itself, so a person can use it instead of creating their own. */
  homeChannelApps: z.optional(z.array(z.string())),
}));

export const DEFAULT_PLUGINS_CAPABILITIES = Object.freeze({
  uiArtifactHosting: { enabled: false as const },
});
