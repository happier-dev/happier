import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

import { PluginUiArtifactHostingCapabilityV1ReadSchema } from '../../../plugins/availability/uiArtifactHostingCapabilityV1.js';

export const PluginsCapabilitiesSchema = lazyZodSchema(() => z.object({
  uiArtifactHosting: PluginUiArtifactHostingCapabilityV1ReadSchema,
  /** Channel plugins whose app this Home runs itself, so a person can use it instead of creating their own. */
  homeChannelApps: z.optional(z.array(z.string())),
  /** Operator apps configured at the Home’s Broker, as plugin identities. */
  brokerOperatorChannelApps: z.optional(z.array(z.string())),
  /** Providers can send webhooks to this Home: it accepts them and has a public address. */
  publicWebhooks: z.optional(z.boolean()),
}));

export const DEFAULT_PLUGINS_CAPABILITIES = Object.freeze({
  uiArtifactHosting: { enabled: false as const },
});
