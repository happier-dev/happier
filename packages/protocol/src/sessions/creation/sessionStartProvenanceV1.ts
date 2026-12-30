import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { MANAGED_DEFAULT_SOURCES_V1 } from '../../teams/managedDefaults.js';

const StartSourceV1Schema = lazyZodSchema(() => z.enum([...MANAGED_DEFAULT_SOURCES_V1, 'composer', 'row', 'account']));

/** Sources of the birth choices in the Session's creation correspondence. */
export const SessionStartProvenanceV1Schema = lazyZodSchema(() => z.strictObject({
  profileId: z.optional(z.string()),
  target: StartSourceV1Schema,
  model: z.optional(StartSourceV1Schema),
  permission: z.optional(StartSourceV1Schema),
  approval: z.optional(StartSourceV1Schema),
  placement: z.optional(StartSourceV1Schema),
  directory: z.optional(StartSourceV1Schema),
  configuration: z.optional(StartSourceV1Schema),
}));
export type SessionStartProvenanceV1 = z.infer<typeof SessionStartProvenanceV1Schema>;

/** Where the composer got the already selected values it is submitting. */
export type SessionStartComposerSourcesV1 = Readonly<Pick<SessionStartProvenanceV1, 'target'>
  & Required<Pick<SessionStartProvenanceV1, 'model' | 'permission' | 'directory'>>>;
