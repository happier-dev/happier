import { ActionInputPathSchema } from '../../actions/actionInputHints.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';
import { asProtocolZod } from './internalProtocolZodAdapter.js';

/** One declared operand projection shared by Action input and Event payload. */
export const PluginSubjectProjectionV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('plugin'),
  subjectKindId: asProtocolZod(PluginContributionLocalIdSchema),
  identityField: ActionInputPathSchema,
}));
export type PluginSubjectProjectionV1 = z.infer<typeof PluginSubjectProjectionV1Schema>;
