import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 as action, type SharedArtifactFolderActionIdV1 } from '../prompts/library/artifactFolderActionIdsV1.js';
import { bindHomeDomainHttpRequestV1 } from '../actions/homeDomainHttpBinding.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ProjectAccountOrganizationKeyV1Schema } from '../projects/projectAccountRowsV1.js';
import { PrincipalRefV1Schema } from '../teams/principal.js';
import {
  ResourceAccessGrantRowV1Schema, ResourceAccessLevelV1Schema, ResourceCallerAccessV1Schema,
  ResourceContributedAccessLevelV1Schema, type ResourceAccessLevelV1, type ResourceContributedAccessLevelV1,
} from '../teams/resourceGrantAccessV1.js';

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
export const ArtifactSharedFolderListResponseV1AnswerSchema: typeof ArtifactSharedFolderListResponseV1Schema =
  createAnswerReadSchema(ArtifactSharedFolderListResponseV1Schema);
export type ArtifactSharedFolderListResponseV1 = z.infer<typeof ArtifactSharedFolderListResponseV1Schema>;
export const ArtifactSharedFolderParentInputV1Schema = lazyZodSchema(() => z.strictObject({ parentId: z.nullable(id) }));

export const ArtifactSharedFolderGrantRemoveInputV1Schema = lazyZodSchema(() => z.strictObject({ principal: PrincipalRefV1Schema }));
export const ARTIFACT_SHARED_FOLDER_GRANT_CHOICES_V1: readonly ResourceAccessLevelV1[] = ResourceAccessLevelV1Schema.options;

/** Present legacy grants as View while preserving the original level on the wire and in storage. */
export function presentArtifactSharedFolderGrantLevelV1(level: ResourceContributedAccessLevelV1): ResourceAccessLevelV1 {
  return level === 'comment' ? 'view' : level;
}

export const ArtifactSharedFolderGrantSetInputV1Schema = lazyZodSchema(() => z.extend(ArtifactSharedFolderGrantRemoveInputV1Schema, {
  accessLevel: ResourceContributedAccessLevelV1Schema,
}));
const grant = lazyZodSchema(() => z.extend(ResourceAccessGrantRowV1Schema, { accessLevel: ResourceContributedAccessLevelV1Schema }));
export const ArtifactSharedFolderGrantsV1Schema = lazyZodSchema(() => z.strictObject({
  folder: z.nullable(ArtifactSharedFolderV1Schema), grants: z.array(grant),
}));
export const ArtifactSharedFolderGrantsV1AnswerSchema: typeof ArtifactSharedFolderGrantsV1Schema =
  createAnswerReadSchema(ArtifactSharedFolderGrantsV1Schema);
export type ArtifactSharedFolderGrantsV1 = z.infer<typeof ArtifactSharedFolderGrantsV1Schema>;

const preparation = lazyZodSchema(() => z.array(z.strictObject({
  artifactId: id, recipientAccountIds: z.array(id),
})));
export type ArtifactSharedFolderKeyPreparationV1 = z.infer<typeof preparation>[number];
export const ArtifactSharedFolderGrantsMutationResponseV1Schema = lazyZodSchema(() => z.extend(ArtifactSharedFolderGrantsV1Schema, {
  prepare: preparation,
}));
export const ArtifactSharedFolderReparentResponseV1Schema = lazyZodSchema(() => z.strictObject({
  folder: ArtifactSharedFolderV1Schema, prepare: preparation, accessGained, insideOthersFolder,
}));

const placementAudience = lazyZodSchema(() => z.strictObject({ accountId: id, displayName: z.nullable(z.string()) }));
export type ArtifactSharedFolderPersonV1 = z.infer<typeof placementAudience>;
/** Newly eligible people the mover can see, using the same audience projection as the preview. */
const accessGained = lazyZodSchema(() => z.optional(z.array(placementAudience)));
/** The Home lists them for the folder, but the owner's record doesn't name them. They wait until the owner shares the item or the folder with them. */
const accessWaiting = accessGained;
/** The new folder, or one above it that the caller may not see, belongs to somebody else. */
const insideOthersFolder = lazyZodSchema(() => z.optional(z.boolean()));
const gainedResult = lazyZodSchema(() => z.object({ accessGained }));
/** The Accounts a placement's or move's own result names as new. */
export const readGainedAccessV1 = (result: unknown): string[] =>
  gainedResult.safeParse(result).data?.accessGained?.map(person => person.accountId) ?? [];

/** Placement and its audience follow the existing folder grants reader scope. */
export const ArtifactSharedFolderPlacementV1Schema = lazyZodSchema(() => z.strictObject({
  folder: z.nullable(ArtifactSharedFolderV1Schema),
  inheritedAudience: z.optional(z.array(z.strictObject({
    folderId: id, folderName: name,
    grants: z.array(z.pick(grant, { principal: true, display: true, groupName: true, accessLevel: true })),
  }))),
}));
export const ArtifactSharedFolderPlacementV1AnswerSchema: typeof ArtifactSharedFolderPlacementV1Schema =
  createAnswerReadSchema(ArtifactSharedFolderPlacementV1Schema);
export type ArtifactSharedFolderPlacementV1 = z.infer<typeof ArtifactSharedFolderPlacementV1Schema>;
export const ArtifactSharedFolderPlaceArtifactResponseV1Schema = lazyZodSchema(() => z.extend(ArtifactSharedFolderPlacementV1Schema, {
  prepare: preparation, accessGained, insideOthersFolder,
}));
export const ArtifactSharedFolderPlaceArtifactInputV1Schema = lazyZodSchema(() => z.strictObject({ folderId: z.nullable(id) }));
export const ArtifactSharedFolderPlacementPreviewQueryV1Schema = lazyZodSchema(() => z.strictObject({
  includeAccessDowngrade: z.optional(z.literal('1')),
}));
export const ArtifactSharedFolderPlacementPreviewV1Schema = lazyZodSchema(() => z.strictObject({
  /** Omitted when the current folder is hidden. Null means outside all folders. */
  currentFolderId: z.optional(z.nullable(id)),
  accessGained,
  accessWaiting,
  insideOthersFolder,
  /** Also true when the people who lose access are not named to this caller. */
  losesAccess: z.optional(z.boolean()),
  accessLost: z.array(placementAudience),
  accessRetained: z.optional(z.array(placementAudience)),
  accessDowngraded: z.optional(z.array(z.extend(placementAudience, {
    fromAccess: ResourceContributedAccessLevelV1Schema,
    toAccess: ResourceContributedAccessLevelV1Schema,
  }))),
}));

export const ArtifactSharedFolderReparentPreviewV1Schema = lazyZodSchema(() => z.extend(ArtifactSharedFolderPlacementPreviewV1Schema, {
  losesAccess: z.boolean(),
}));
export const ArtifactSharedFolderReparentPreviewV1AnswerSchema: typeof ArtifactSharedFolderReparentPreviewV1Schema =
  createAnswerReadSchema(ArtifactSharedFolderReparentPreviewV1Schema);

export const ArtifactSharedFolderFailureV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({ error: z.enum([
  'artifact_folder_not_found', 'artifact_folder_access_forbidden', 'artifact_folder_item_sharing_restricted', 'artifact_folder_cycle',
  'artifact_folder_owner_grant_invalid', 'artifact_folder_subject_not_found', 'artifact_folder_subject_ineligible',
]) })));
export type ArtifactSharedFolderFailureV1 = z.infer<typeof ArtifactSharedFolderFailureV1Schema>;

const keyPreparation = lazyZodSchema(() => z.strictObject({
  preparedPairs: z.number().check(z.int(), z.nonnegative()),
  skippedPlain: z.number().check(z.int(), z.nonnegative()),
  failedArtifactIds: z.array(id),
  /** Items somebody still can't open because their owner hasn't chosen that person. Trying again changes nothing. */
  waitingArtifactIds: z.optional(z.array(id)),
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
  [action.reparent]: lazyZodSchema(() => z.strictObject({ folder: ArtifactSharedFolderV1Schema, keyPreparation, accessGained, accessWaiting })),
  [action.listGrants]: ArtifactSharedFolderGrantsV1Schema,
  [action.setGrant]: lazyZodSchema(() => z.extend(ArtifactSharedFolderGrantsV1Schema, { keyPreparation })),
  [action.removeGrant]: lazyZodSchema(() => z.extend(ArtifactSharedFolderGrantsV1Schema, { keyPreparation })),
  [action.readPlacement]: ArtifactSharedFolderPlacementV1Schema,
  [action.previewPlacement]: ArtifactSharedFolderPlacementPreviewV1Schema,
  [action.setPlacement]: lazyZodSchema(() => z.extend(ArtifactSharedFolderPlacementV1Schema, { keyPreparation, accessGained, accessWaiting })),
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
    title: 'Move shared folder', description: 'Change a shared folder’s parent and update its inherited access. People in accessWaiting can’t open the documents yet. Share the document itself with them to give them access now. If you change their role on the folder, they get access when you next open each document.',
  },
  [action.listGrants]: {
    method: 'GET', path: folderGrantsPath,
    response: ARTIFACT_SHARED_FOLDER_ACTION_OUTPUT_SCHEMAS_V1[action.listGrants], prepared: false,
    title: 'List shared folder access', description: 'Read the people and groups with direct access to a shared folder.',
  },
  [action.setGrant]: {
    method: 'PUT', path: folderGrantsPath,
    response: ArtifactSharedFolderGrantsMutationResponseV1Schema, prepared: true,
    title: 'Share folder', description: 'Share a folder and eligible documents inside it with a person, Team, or Group.',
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
    title: 'Preview document folder access', description: 'See who would gain access, lose access or receive a lower role if a document moves. People in accessWaiting couldn’t open it at first. Share the document itself with them to give them access now. If you change their role on the folder, they get access when you next open each document.',
  },
  [action.setPlacement]: {
    method: 'PUT', path: placementPath,
    response: ArtifactSharedFolderPlaceArtifactResponseV1Schema, prepared: true,
    title: 'Move document to shared folder', description: 'Place or unfile a document and update its inherited access. People in accessWaiting can’t open it yet. Share the document itself with them to give them access now. If you change their role on the folder, they get access when you next open each document.',
  },
} as const;

export function bindArtifactSharedFolderActionV1<I extends SharedArtifactFolderActionIdV1>(
  actionId: I, input: unknown,
) {
  const operation = ARTIFACT_SHARED_FOLDER_ACTION_OPERATIONS_V1[actionId];
  const request = bindHomeDomainHttpRequestV1({ transport: operation, inputSchema: ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1[actionId], input });
  return { ...request, method: operation.method };
}
