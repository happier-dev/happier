import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { LaunchProfileRevisionV1Schema } from '../../profiles/launchProfileRevisionV1.js';
import { MANAGED_DEFAULT_SOURCES_V1 } from '../../teams/managedDefaults.js';

const StartSourceV1Schema = lazyZodSchema(() => z.enum([...MANAGED_DEFAULT_SOURCES_V1, 'composer', 'row', 'account']));

/** Sources of the birth choices in the Session's creation correspondence. */
export const SessionStartProvenanceV1Schema = lazyZodSchema(() => z.strictObject({
  profileId: z.optional(z.string()),
  profileRevision: z.optional(LaunchProfileRevisionV1Schema),
  target: StartSourceV1Schema,
  model: z.optional(StartSourceV1Schema),
  permission: z.optional(StartSourceV1Schema),
  approval: z.optional(StartSourceV1Schema),
  placement: z.optional(StartSourceV1Schema),
  directory: z.optional(StartSourceV1Schema),
  configuration: z.optional(StartSourceV1Schema),
}));
export type SessionStartProvenanceV1 = z.infer<typeof SessionStartProvenanceV1Schema>;

export function projectSessionStartProvenanceForMachineVersionV1(
  provenance: SessionStartProvenanceV1,
  protocolVersion: 1 | 2 | undefined,
): SessionStartProvenanceV1 | undefined {
  if (protocolVersion === undefined) return undefined;
  if (protocolVersion === 2 || provenance.profileRevision === undefined) return provenance;
  const { profileRevision: _revision, ...original } = provenance;
  return original;
}

/** Where the composer got the already selected values it is submitting. */
export type SessionStartComposerSourcesV1 = Readonly<Pick<SessionStartProvenanceV1, 'target'>
  & Required<Pick<SessionStartProvenanceV1, 'model' | 'permission' | 'directory'>>>;
