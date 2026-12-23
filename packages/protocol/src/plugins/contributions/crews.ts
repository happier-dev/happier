import { PortableCrewV1Schema } from '../../artifacts/portableCrewV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { asProtocolZod } from '../actions/internalProtocolZodAdapter.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';

export const PluginCrewContributionV1Schema = lazyZodSchema(() => z.strictObject({
  id: asProtocolZod(PluginContributionLocalIdSchema),
  copy: PortableCrewV1Schema,
}));
export type PluginCrewContributionV1 = z.infer<typeof PluginCrewContributionV1Schema>;
