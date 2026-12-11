import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ProjectAccountOrganizationKeyV1Schema } from '../projects/projectAccountRowsV1.js';
import { PrincipalRefV1Schema } from '../teams/principal.js';
import { ResourceAccessGrantRowV1Schema, ResourceCallerAccessV1Schema,
  ResourceContributedAccessLevelV1Schema } from '../teams/resourceGrantAccessV1.js';

const id = lazyZodSchema(() => z.string().check(z.minLength(1)));
const name = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const projectKey = lazyZodSchema(() => ProjectAccountOrganizationKeyV1Schema.shape.projectKey);

export const ArtifactSharedFolderV1Schema = lazyZodSchema(() => z.strictObject({
  id, name, parentId: z.nullable(id), projectKey: z.nullable(projectKey),
  ownerAccountId: id, access: ResourceCallerAccessV1Schema,
}));
export type ArtifactSharedFolderV1 = z.infer<typeof ArtifactSharedFolderV1Schema>;

export const ArtifactSharedFolderCreateInputV1Schema = lazyZodSchema(() => z.strictObject({
  name, parentId: z.optional(z.nullable(id)), projectKey: z.optional(z.nullable(projectKey)),
}));
export type ArtifactSharedFolderCreateInputV1 = z.infer<typeof ArtifactSharedFolderCreateInputV1Schema>;

export const ArtifactSharedFolderListQueryV1Schema = lazyZodSchema(() => z.strictObject({ projectKey: z.optional(projectKey) }));
export const ArtifactSharedFolderListResponseV1Schema = lazyZodSchema(() => z.strictObject({ folders: z.array(ArtifactSharedFolderV1Schema) }));
export const ArtifactSharedFolderParentInputV1Schema = lazyZodSchema(() => z.strictObject({ parentId: z.nullable(id) }));

export const ArtifactSharedFolderGrantRemoveInputV1Schema = lazyZodSchema(() => z.strictObject({ principal: PrincipalRefV1Schema }));
export const ArtifactSharedFolderGrantSetInputV1Schema = lazyZodSchema(() => z.extend(ArtifactSharedFolderGrantRemoveInputV1Schema, {
  accessLevel: ResourceContributedAccessLevelV1Schema,
}));
const grant = lazyZodSchema(() => z.extend(ResourceAccessGrantRowV1Schema, { accessLevel: ResourceContributedAccessLevelV1Schema }));
export const ArtifactSharedFolderGrantsV1Schema = lazyZodSchema(() => z.strictObject({
  folder: z.nullable(ArtifactSharedFolderV1Schema), grants: z.array(grant),
}));
export type ArtifactSharedFolderGrantsV1 = z.infer<typeof ArtifactSharedFolderGrantsV1Schema>;

const preparation = lazyZodSchema(() => z.array(z.strictObject({
  artifactId: id, recipientAccountIds: z.array(id),
})));
export type ArtifactSharedFolderKeyPreparationV1 = z.infer<typeof preparation>[number];
export const ArtifactSharedFolderGrantsMutationResponseV1Schema = lazyZodSchema(() => z.extend(ArtifactSharedFolderGrantsV1Schema, {
  prepare: preparation,
}));
export const ArtifactSharedFolderReparentResponseV1Schema = lazyZodSchema(() => z.strictObject({
  folder: ArtifactSharedFolderV1Schema, prepare: preparation,
}));

/** Placement stays invisible to Artifact-only readers. */
export const ArtifactSharedFolderPlacementV1Schema = lazyZodSchema(() => z.strictObject({
  folder: z.nullable(ArtifactSharedFolderV1Schema),
}));
export const ArtifactSharedFolderPlaceArtifactResponseV1Schema = lazyZodSchema(() => z.extend(ArtifactSharedFolderPlacementV1Schema, {
  prepare: preparation,
}));
export const ArtifactSharedFolderPlaceArtifactInputV1Schema = lazyZodSchema(() => z.strictObject({ folderId: z.nullable(id) }));
export const ArtifactSharedFolderPlacementPreviewQueryV1Schema = lazyZodSchema(() => z.strictObject({
  includeAccessDowngrade: z.optional(z.literal('1')),
}));
const placementAudience = lazyZodSchema(() => z.strictObject({ accountId: id, displayName: z.nullable(z.string()) }));
export const ArtifactSharedFolderPlacementPreviewV1Schema = lazyZodSchema(() => z.strictObject({
  currentFolderId: z.nullable(id),
  accessLost: z.array(placementAudience),
  accessDowngraded: z.optional(z.array(z.extend(placementAudience, {
    fromAccess: ResourceContributedAccessLevelV1Schema,
    toAccess: ResourceContributedAccessLevelV1Schema,
  }))),
}));

export const ArtifactSharedFolderFailureV1Schema = lazyZodSchema(() => z.strictObject({ error: z.enum([
  'artifact_folder_not_found', 'artifact_folder_access_forbidden', 'artifact_folder_cycle',
  'artifact_folder_owner_grant_invalid', 'artifact_folder_subject_not_found', 'artifact_folder_subject_ineligible',
]) }));
export type ArtifactSharedFolderFailureV1 = z.infer<typeof ArtifactSharedFolderFailureV1Schema>;
