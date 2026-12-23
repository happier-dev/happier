import { SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 as action, type SharedArtifactFolderActionIdV1 } from '../prompts/library/artifactFolderActionIdsV1.js';
import { bindHomeDomainHttpRequestV1 } from '../actions/homeDomainHttpBinding.js';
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

export const ArtifactSharedFolderListQueryV1Schema = lazyZodSchema(() => z.strictObject({
  projectKey: z.optional(projectKey), includeSummary: z.optional(z.literal('1')),
}));
export type ArtifactSharedFolderListQueryV1 = z.infer<typeof ArtifactSharedFolderListQueryV1Schema>;
const summaryAudience = lazyZodSchema(() => z.pick(ResourceAccessGrantRowV1Schema, { principal: true, display: true, groupName: true }));
const folderSummary = lazyZodSchema(() => z.strictObject({
  itemCount: z.number().check(z.int(), z.nonnegative()), audience: z.array(summaryAudience),
}));
export const ArtifactSharedFolderListResponseV1Schema = lazyZodSchema(() => z.strictObject({
  folders: z.array(z.extend(ArtifactSharedFolderV1Schema, { summary: z.optional(folderSummary) })),
}));
export type ArtifactSharedFolderListResponseV1 = z.infer<typeof ArtifactSharedFolderListResponseV1Schema>;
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
  accessRetained: z.optional(z.array(placementAudience)),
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

const keyPreparation = lazyZodSchema(() => z.strictObject({
  preparedPairs: z.number().check(z.int(), z.nonnegative()),
  skippedPlain: z.number().check(z.int(), z.nonnegative()),
  failedArtifactIds: z.array(id),
}));
export type SharedFolderKeyPreparationOutcome = z.infer<typeof keyPreparation>;

const folderAddress = lazyZodSchema(() => z.strictObject({ folderId: id }));
const artifactAddress = lazyZodSchema(() => z.strictObject({ artifactId: id }));
const placementInput = lazyZodSchema(() => z.extend(ArtifactSharedFolderPlaceArtifactInputV1Schema, artifactAddress.shape));
const folderCollection = '/v1/artifact-folders';
const folderGrantsPath = `${folderCollection}/:folderId/access/grants`;
const placementPath = '/v1/artifacts/:artifactId/folder';

export const ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1 = {
  [action.list]: ArtifactSharedFolderListQueryV1Schema,
  [action.create]: ArtifactSharedFolderCreateInputV1Schema,
  [action.reparent]: lazyZodSchema(() => z.extend(ArtifactSharedFolderParentInputV1Schema, folderAddress.shape)),
  [action.listGrants]: folderAddress,
  [action.setGrant]: lazyZodSchema(() => z.extend(ArtifactSharedFolderGrantSetInputV1Schema, folderAddress.shape)),
  [action.removeGrant]: lazyZodSchema(() => z.extend(ArtifactSharedFolderGrantRemoveInputV1Schema, folderAddress.shape)),
  [action.readPlacement]: artifactAddress,
  [action.previewPlacement]: placementInput,
  [action.setPlacement]: placementInput,
} as const;

export const ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1 = {
  [action.list]: ArtifactSharedFolderListResponseV1Schema,
  [action.create]: ArtifactSharedFolderV1Schema,
  [action.reparent]: lazyZodSchema(() => z.strictObject({ folder: ArtifactSharedFolderV1Schema, keyPreparation })),
  [action.listGrants]: ArtifactSharedFolderGrantsV1Schema,
  [action.setGrant]: lazyZodSchema(() => z.extend(ArtifactSharedFolderGrantsV1Schema, { keyPreparation })),
  [action.removeGrant]: lazyZodSchema(() => z.extend(ArtifactSharedFolderGrantsV1Schema, { keyPreparation })),
  [action.readPlacement]: ArtifactSharedFolderPlacementV1Schema,
  [action.previewPlacement]: ArtifactSharedFolderPlacementPreviewV1Schema,
  [action.setPlacement]: lazyZodSchema(() => z.extend(ArtifactSharedFolderPlacementV1Schema, { keyPreparation })),
} as const;

/** Shared by the Action row and the scoped client request. */
export const ARTIFACT_SHARED_FOLDER_ACTION_OPERATIONS_V1 = {
  [action.list]: {
    method: 'GET', path: folderCollection,
    response: ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1[action.list], prepared: false,
    title: 'List shared folders', description: 'List the shared folders you can access, optionally in a Project.',
  },
  [action.create]: {
    method: 'POST', path: folderCollection,
    response: ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1[action.create], prepared: false,
    title: 'Create shared folder', description: 'Create a shared folder in a Project or inside another shared folder.',
  },
  [action.reparent]: {
    method: 'PUT', path: `${folderCollection}/:folderId/parent`,
    response: ArtifactSharedFolderReparentResponseV1Schema, prepared: true,
    title: 'Move shared folder', description: 'Change a shared folder’s parent and update its inherited access.',
  },
  [action.listGrants]: {
    method: 'GET', path: folderGrantsPath,
    response: ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1[action.listGrants], prepared: false,
    title: 'List shared folder access', description: 'Read the people and groups with direct access to a shared folder.',
  },
  [action.setGrant]: {
    method: 'PUT', path: folderGrantsPath,
    response: ArtifactSharedFolderGrantsMutationResponseV1Schema, prepared: true,
    title: 'Grant shared folder access', description: 'Share a folder and eligible documents inside it with a person, Team, or Group.',
  },
  [action.removeGrant]: {
    method: 'DELETE', path: folderGrantsPath,
    response: ArtifactSharedFolderGrantsMutationResponseV1Schema, prepared: true,
    title: 'Remove shared folder access', description: 'Remove a direct folder grant and the access inherited from it.',
  },
  [action.readPlacement]: {
    method: 'GET', path: placementPath,
    response: ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1[action.readPlacement], prepared: false,
    title: 'Read document shared folder', description: 'Read the shared folder containing a document.',
  },
  [action.previewPlacement]: {
    method: 'POST', path: `${placementPath}/preview?includeAccessDowngrade=1`,
    response: ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1[action.previewPlacement], prepared: false,
    title: 'Preview document folder access', description: 'See who would lose access or receive a lower role if a document moves.',
  },
  [action.setPlacement]: {
    method: 'PUT', path: placementPath,
    response: ArtifactSharedFolderPlaceArtifactResponseV1Schema, prepared: true,
    title: 'Move document to shared folder', description: 'Place or unfile a document and update its inherited access.',
  },
} as const;

export function bindArtifactSharedFolderActionV1<I extends SharedArtifactFolderActionIdV1>(
  actionId: I, input: unknown,
) {
  const operation = ARTIFACT_SHARED_FOLDER_ACTION_OPERATIONS_V1[actionId];
  const request = bindHomeDomainHttpRequestV1({ transport: operation, inputSchema: ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1[actionId], input });
  return { ...request, method: operation.method };
}
