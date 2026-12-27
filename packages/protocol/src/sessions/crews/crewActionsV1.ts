import { ArtifactCallerAccessV1Schema } from '../../artifacts/artifactAccessV1.js';
import { ArtifactHeaderV1Schema, ArtifactListInputV1Schema } from '../../artifacts/artifactActionsV1.js';
import { ArtifactOwnerV1Schema } from '../../artifacts/artifactOwnerV1.js';
import { ArtifactRevisionV1Schema } from '../../artifacts/artifactRevisionV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import type { CrewActionIdV1 } from './crewActionIdsV1.js';
import { CrewArtifactHeaderV1Schema, CrewArtifactV1Schema, CrewStoreCopyV1Schema } from './crewArtifactV1.js';

const identity = { crewId: z.string().check(z.minLength(1)) };
/** Whose it is, and what its manager may do. A Team's crew has no owner Account, so `access` alone can't say either. */
const readOwnership = () => {
  const { owner, ownerDisplayName, canManageGrants, canDelete } = ArtifactHeaderV1Schema.shape;
  return { access: ArtifactCallerAccessV1Schema, owner, ownerDisplayName, canManageGrants, canDelete };
};
const saved = { ...identity, revision: ArtifactRevisionV1Schema };
const CrewActionSummaryV1Schema = lazyZodSchema(() => {
  const { title: name, description, icon, startable, marks, storeCopy } = CrewArtifactHeaderV1Schema.shape;
  return z.strictObject({ ...identity, name, description, icon, startable, marks, storeCopy, ...readOwnership() });
});

export const CrewActionInputSchemasV1 = {
  'crews.list': lazyZodSchema(() => z.strictObject({
    cursor: ArtifactListInputV1Schema.shape.cursor,
    limit: ArtifactListInputV1Schema.shape.limit,
    search: ArtifactListInputV1Schema.shape.search,
    sharedWithTeamId: ArtifactListInputV1Schema.shape.sharedWithTeamId,
  })),
  'crews.get': z.strictObject(identity),
  'crews.create': lazyZodSchema(() => z.strictObject({
    crew: CrewArtifactV1Schema,
    crewId: z.optional(z.uuid()),
    owner: z.optional(ArtifactOwnerV1Schema),
    storeCopy: z.optional(CrewStoreCopyV1Schema),
  })),
  'crews.update': lazyZodSchema(() => z.strictObject({
    ...identity, expectedRevision: ArtifactRevisionV1Schema, crew: CrewArtifactV1Schema,
    sessionId: z.optional(z.string().check(z.minLength(1))),
    editedRowIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
    reparentedFrom: z.optional(z.record(z.string().check(z.minLength(1)), z.string().check(z.minLength(1)))),
  }).check(z.refine(({ sessionId, editedRowIds }) => (sessionId === undefined) === (editedRowIds === undefined), {
    path: ['editedRowIds'], message: 'A Session update requires the reviewed row ids',
  }))),
  'crews.delete': lazyZodSchema(() => z.strictObject({
    ...identity, expectedRevision: ArtifactRevisionV1Schema,
  })),
} as const satisfies Record<CrewActionIdV1, z.ZodMiniType>;

export const CrewActionOutputSchemasV1 = {
  'crews.list': lazyZodSchema(() => z.strictObject({
    items: z.array(CrewActionSummaryV1Schema), nextCursor: ArtifactListInputV1Schema.shape.cursor,
    lockedArtifactIds: z.optional(z.array(ArtifactHeaderV1Schema.shape.artifactId)),
  })),
  'crews.get': lazyZodSchema(() => z.strictObject({
    ...saved, crew: CrewArtifactV1Schema, ...readOwnership(),
    storeCopy: z.optional(CrewStoreCopyV1Schema),
  })),
  'crews.create': lazyZodSchema(() => z.strictObject(saved)),
  'crews.update': lazyZodSchema(() => z.strictObject({
    ...saved, sessionEditAcknowledged: z.optional(z.boolean()),
  })),
  'crews.delete': z.strictObject({ deleted: z.literal(true) }),
} as const satisfies Record<CrewActionIdV1, z.ZodMiniType>;

/** Parsed by the Action ingress. The Artifact adapter consumes this admitted command. */
export type CrewActionRequestV1 = {
  [Id in CrewActionIdV1]: Readonly<{ actionId: Id; input: z.output<(typeof CrewActionInputSchemasV1)[Id]> }>;
}[CrewActionIdV1];
