import { lazyZodSchema } from '../lazyZodSchema.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { z } from '../zodRuntimePolicy.js';
import { ProviderWireProtocolSchema } from './capabilities/v1.js';
import { ProviderAgentTargetKeySchema, ProviderLocalIdSchema } from './ids.js';

/**
 * Exact executable Provider source application. External clients need no
 * consuming Agent. Worker authorities additionally require the target below.
 * Source credentials and purpose bindings still resolve from Home admission.
 */
export const ProviderBrokerSourceApplicationBindingV1Schema = lazyZodSchema(() => z.strictObject({
  agentTargetKey: z.optional(ProviderAgentTargetKeySchema),
  implementationIdentity: asProtocolZod(PluginContributionIdentityV1Schema),
  endpointTemplateId: ProviderLocalIdSchema,
  protocol: ProviderWireProtocolSchema,
}));
export type ProviderBrokerSourceApplicationBindingV1 = z.infer<typeof ProviderBrokerSourceApplicationBindingV1Schema>;

/** Session and Run authorities additionally bind the consuming Agent. */
export const ProviderBrokerApplicationBindingV1Schema = lazyZodSchema(() => z.extend(ProviderBrokerSourceApplicationBindingV1Schema, {
  agentTargetKey: ProviderAgentTargetKeySchema,
}));
export type ProviderBrokerApplicationBindingV1 = z.infer<typeof ProviderBrokerApplicationBindingV1Schema>;
