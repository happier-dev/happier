import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { defineStoredReadProjection } from '../../json/storedReadSchema.js';
import { AccountPrincipalRefV1Schema, TeamPrincipalRefV1Schema } from '../../teams/principal.js';

export const ProjectSourceOwnerV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  AccountPrincipalRefV1Schema, TeamPrincipalRefV1Schema,
]));
// Unlike presentation extras, an ambiguous persisted owner cannot be dropped into validity.
defineStoredReadProjection(ProjectSourceOwnerV1Schema, () => ProjectSourceOwnerV1Schema, { storedOnly: true });
export type ProjectSourceOwnerV1 = z.infer<typeof ProjectSourceOwnerV1Schema>;

/** Shared create fields for direct Source creation and repository-free Deployment setup. */
export const projectSourceCreateFieldsV1 = {
  name: z.string().check(z.trim(), z.minLength(1)),
  requestKey: z.string().check(z.minLength(1)),
};

/** The id of a Project made together with its first Environment, known before either is saved because the content names it. */
const preparedProjectPrefix = 'project-';
export const newProjectSourceIdV1 = (preparedEnvironmentId: string) => `${preparedProjectPrefix}${preparedEnvironmentId}`;

/** The native preparation's random UUID. Signed preparation uses a deterministic v8 id and is private. */
export function isRandomProjectSourceIdV1(value: string): boolean {
  if (!value.startsWith(preparedProjectPrefix)) return false;
  const environmentId = value.slice(preparedProjectPrefix.length);
  return environmentId === environmentId.toLowerCase() && z.uuid({ version: 'v4' }).safeParse(environmentId).success;
}

/** Source identity without repository, attachments or executable resource contents. */
export const ProjectSourceIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)),
  revision: z.number().check(z.int(), z.positive()),
  name: projectSourceCreateFieldsV1.name,
  owner: ProjectSourceOwnerV1Schema,
}));
export type ProjectSourceIdentityV1 = z.infer<typeof ProjectSourceIdentityV1Schema>;

/** Display labels from the Source read's existing admitted Team snapshot; never grants. */
export const ProjectSourceAudienceTeamV1Schema = lazyZodSchema(() => z.strictObject({
  teamId: TeamPrincipalRefV1Schema.shape.teamId, name: z.string(),
}));
export type ProjectSourceAudienceTeamV1 = z.infer<typeof ProjectSourceAudienceTeamV1Schema>;
