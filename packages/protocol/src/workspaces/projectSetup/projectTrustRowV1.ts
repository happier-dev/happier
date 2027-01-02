import * as z from '../../zodRuntimePolicy.js';

import { isAccountScopedBlobCiphertextForKind } from '../../crypto/accountScopedCipherEnvelope.js';
import { createAnswerReadSchema, createStoredReadSchema, defineStoredReadProjection, replaceStoredObject } from '../../json/storedReadSchema.js';
import { lazyDefinition } from '../../lazyZodSchema.js';
import { WorkflowRepositoryDigestV1Schema, WorkflowRepositoryPathV1Schema } from '../../workflows/workflowDefinitionRefV1.js';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { computeActionInputApprovalDigestV1 } from '../../actions/actionInputApprovalDigestV1.js';
import type { ReviewedActionChildHttpProofV1 } from '../../actions/externalActionApi.js';

export const PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1 = 'project_setup_trust' as const;
export const PROJECT_TRUST_ROUTE_V1 = '/v1/account/project-trust' as const;
export const PROJECT_WORKFLOW_TRUST_PURPOSE_V1 = 'workflows' as const;
export const PROJECT_TRUST_INVENTORY_PURPOSE_V1 = 'all' as const;
export const PROJECT_TRUST_MIGRATION_LIST_PATH_V1 = `${PROJECT_TRUST_ROUTE_V1}/list?purpose=${PROJECT_TRUST_INVENTORY_PURPOSE_V1}` as const;

const OpaqueIdSchema = lazyDefinition(() => z.string().check(z.minLength(1), z.refine(value => value === value.trim())));
const RevisionSchema = lazyDefinition(() => z.number().check(z.int(), z.gte(0), z.lte(Number.MAX_SAFE_INTEGER)));
export const QualifiedProjectTrustProjectV1Schema = lazyDefinition(() => z.strictObject({
  serverId: OpaqueIdSchema,
  projectId: OpaqueIdSchema,
}));
export type QualifiedProjectTrustProjectV1 = z.infer<typeof QualifiedProjectTrustProjectV1Schema>;
export type ProjectTrustRowScopeV1 = Readonly<{
  project: QualifiedProjectTrustProjectV1;
  purpose?: typeof PROJECT_WORKFLOW_TRUST_PURPOSE_V1;
}>;

/** Scope of the installed checkout owner's signed read for the original requester. */
export const PROJECT_CHECKOUT_TEARDOWN_TRUST_READ_ROLE_V1 = 'project.checkout.teardown.trust.read' as const;
export const REPOSITORY_WORKFLOW_START_TRUST_GRANT_ROLE_V1 = 'workflow.repository.start.trust.grant' as const;

/** One approving Account's current reviewed effect; neither Machine nor digest is a row key. */
export const ProjectTrustValueV1Schema = lazyDefinition(() => z.strictObject({
  project: QualifiedProjectTrustProjectV1Schema,
  reviewedEffectDigest: z.string().check(z.minLength(1)),
  approvedAtMs: RevisionSchema,
}));
export type ProjectTrustValueV1 = z.infer<typeof ProjectTrustValueV1Schema>;
export const StoredProjectTrustValueV1Schema = createStoredReadSchema(ProjectTrustValueV1Schema);

// This value has no version field. A later restriction needs its own row or purpose.
export const ProjectWorkflowTrustValueV1Schema = lazyDefinition(() => z.strictObject({
  project: QualifiedProjectTrustProjectV1Schema,
  digestsByPath: z.record(WorkflowRepositoryPathV1Schema, WorkflowRepositoryDigestV1Schema),
  earlierDigestsByPath: z.optional(z.record(WorkflowRepositoryPathV1Schema, z.array(WorkflowRepositoryDigestV1Schema))),
}));
export type ProjectWorkflowTrustValueV1 = z.infer<typeof ProjectWorkflowTrustValueV1Schema>;
export const StoredProjectWorkflowTrustValueV1Schema: z.ZodMiniObject<typeof ProjectWorkflowTrustValueV1Schema.shape, z.core.$loose> =
  lazyDefinition(() => z.looseObject(ProjectWorkflowTrustValueV1Schema.shape));
defineStoredReadProjection(StoredProjectWorkflowTrustValueV1Schema, () => StoredProjectWorkflowTrustValueV1Schema);

/** A removed path loses all approvals. Only the current digest is used for a working file. */
export function replaceProjectWorkflowTrustDigestsV1(
  prior: Readonly<ProjectWorkflowTrustValueV1>,
  digestsByPath: Record<string, string>,
  storedValue?: ProjectWorkflowTrustValueV1,
): ProjectWorkflowTrustValueV1 {
  const earlierDigestsByPath = Object.fromEntries(Object.entries(digestsByPath).flatMap(([path, digest]) => {
    const previous = prior.digestsByPath[path];
    if (previous === undefined) return [];
    const earlier = new Set(prior.earlierDigestsByPath?.[path]);
    earlier.add(previous);
    earlier.delete(digest);
    return earlier.size ? [[path, Array.from(earlier)] as const] : [];
  }));
  const next = { project: prior.project, digestsByPath,
    ...(Object.keys(earlierDigestsByPath).length ? { earlierDigestsByPath } : {}) };
  return { ...replaceStoredObject(ProjectWorkflowTrustValueV1Schema.shape, storedValue, next), ...next };
}

/** Opened Account ciphertext must belong to the exact qualified row requested. */
export function assertProjectTrustValueForProjectV1(value: unknown, project: QualifiedProjectTrustProjectV1): ProjectTrustValueV1 {
  return assertProjectTrustValueBindingV1(StoredProjectTrustValueV1Schema.parse(value), project);
}

export function assertProjectTrustValueBindingV1<T extends { project: QualifiedProjectTrustProjectV1 }>(value: T, project: QualifiedProjectTrustProjectV1): T {
  if (value.project.serverId !== project.serverId || value.project.projectId !== project.projectId) throw new Error('Project Trust value does not match the qualified Project');
  return value;
}

const EncryptedProjectTrustContentV1Schema = lazyDefinition(() => z.strictObject({ t: z.literal('encrypted'), c: z.string().check(z.minLength(1)) }));
export const ProjectTrustContentV1Schema = lazyDefinition(() => z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('plain'), v: ProjectTrustValueV1Schema }),
  EncryptedProjectTrustContentV1Schema,
]));
export type ProjectTrustContentV1 = z.infer<typeof ProjectTrustContentV1Schema>;
export const StoredProjectTrustContentV1Schema = createStoredReadSchema(ProjectTrustContentV1Schema);
export const ProjectWorkflowTrustContentV1Schema = lazyDefinition(() => z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('plain'), v: StoredProjectWorkflowTrustValueV1Schema }),
  EncryptedProjectTrustContentV1Schema,
]));
export type ProjectWorkflowTrustContentV1 = z.infer<typeof ProjectWorkflowTrustContentV1Schema>;
export const ProjectTrustRowContentV1Schema = lazyDefinition(() => z.union([ProjectWorkflowTrustContentV1Schema, ProjectTrustContentV1Schema]));
export type ProjectTrustRowContentV1 = z.infer<typeof ProjectTrustRowContentV1Schema>;
export const StoredProjectTrustRowContentV1Schema = createStoredReadSchema(ProjectTrustRowContentV1Schema);

export function assertProjectTrustContentForModeV1(input: unknown, mode: 'plain' | 'e2ee'): ProjectTrustContentV1 {
  return assertProjectTrustRowContentForModeV1(StoredProjectTrustContentV1Schema.parse(input), mode);
}

export function assertProjectTrustRowContentForModeV1<T extends ProjectTrustRowContentV1>(content: T, mode: 'plain' | 'e2ee'): T {
  if ((mode === 'plain' && content.t !== 'plain') || (mode === 'e2ee' && (
    content.t !== 'encrypted' || !isAccountScopedBlobCiphertextForKind({ kind: PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, ciphertext: content.c })
  ))) throw new Error('Project Trust content does not match the Account encryption mode');
  return content;
}

export const ProjectTrustRowV1Schema = lazyDefinition(() => z.strictObject({
  project: QualifiedProjectTrustProjectV1Schema,
  revision: RevisionSchema,
  content: z.nullable(ProjectTrustContentV1Schema),
}));
export type ProjectTrustRowV1 = z.infer<typeof ProjectTrustRowV1Schema>;
export const StoredProjectTrustRowV1Schema = createStoredReadSchema(ProjectTrustRowV1Schema);
const ProjectWorkflowTrustRowV1Schema = lazyDefinition(() => z.strictObject({
  purpose: z.literal(PROJECT_WORKFLOW_TRUST_PURPOSE_V1),
  project: QualifiedProjectTrustProjectV1Schema,
  revision: RevisionSchema,
  content: z.nullable(ProjectWorkflowTrustContentV1Schema),
}));
export const ProjectTrustInventoryRowV1Schema = lazyDefinition(() => z.union([ProjectWorkflowTrustRowV1Schema, ProjectTrustRowV1Schema]));
export type ProjectTrustInventoryRowV1 = z.infer<typeof ProjectTrustInventoryRowV1Schema>;
export const ProjectTrustReadRequestV1Schema = lazyDefinition(() => z.strictObject({ project: QualifiedProjectTrustProjectV1Schema }));
export const ProjectWorkflowTrustReadRequestV1Schema = lazyDefinition(() => z.strictObject({
  purpose: z.literal(PROJECT_WORKFLOW_TRUST_PURPOSE_V1), project: QualifiedProjectTrustProjectV1Schema,
}));
export const ProjectTrustRowReadRequestV1Schema = lazyDefinition(() => z.union([ProjectTrustReadRequestV1Schema, ProjectWorkflowTrustReadRequestV1Schema]));
export const ProjectTrustListRequestV1Schema = lazyDefinition(() => z.strictObject({ project: z.optional(QualifiedProjectTrustProjectV1Schema) }));
const AbsentProjectTrustReadV1Schema = lazyDefinition(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('absent') }),
  z.strictObject({ status: z.literal('deleted'), revision: RevisionSchema }),
]));
export const ProjectTrustReadResponseV1Schema = lazyDefinition(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('present'), revision: RevisionSchema, content: ProjectTrustContentV1Schema }), AbsentProjectTrustReadV1Schema,
]));
export type ProjectTrustReadResponseV1 = z.infer<typeof ProjectTrustReadResponseV1Schema>;
export const ProjectTrustRowReadResponseV1Schema = lazyDefinition(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('present'), revision: RevisionSchema, content: ProjectTrustRowContentV1Schema }), AbsentProjectTrustReadV1Schema,
]));
export const ProjectWorkflowTrustReadResponseV1Schema = lazyDefinition(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('present'), revision: RevisionSchema, content: ProjectWorkflowTrustContentV1Schema }), AbsentProjectTrustReadV1Schema,
]));
export const ProjectTrustListResponseV1Schema = lazyDefinition(() => z.strictObject({ rows: z.array(ProjectTrustRowV1Schema) }));
export type ProjectTrustListResponseV1 = z.infer<typeof ProjectTrustListResponseV1Schema>;
export const ProjectTrustInventoryResponseV1Schema = lazyDefinition(() => z.strictObject({ rows: z.array(ProjectTrustInventoryRowV1Schema) }));
export const ProjectTrustRevocationInputV1Schema = lazyDefinition(() => z.strictObject({
  project: QualifiedProjectTrustProjectV1Schema,
  expectedRevision: z.optional(RevisionSchema),
  expectedEffectDigest: z.optional(z.string().check(z.minLength(1))),
}).check(z.refine(value => (value.expectedRevision === undefined) === (value.expectedEffectDigest === undefined))));
export type ProjectTrustRevocationInputV1 = z.infer<typeof ProjectTrustRevocationInputV1Schema>;

export const ProjectTrustRevocationListRowV1Schema = lazyDefinition(() => z.union([
  z.strictObject({ project: QualifiedProjectTrustProjectV1Schema, revision: RevisionSchema, value: ProjectTrustValueV1Schema }),
  z.strictObject({ project: QualifiedProjectTrustProjectV1Schema, revision: RevisionSchema, purpose: z.literal(PROJECT_WORKFLOW_TRUST_PURPOSE_V1) }),
]));
export type ProjectTrustRevocationListRowV1 = z.infer<typeof ProjectTrustRevocationListRowV1Schema>;

type PresentProjectTrustInventoryRowV1 =
  | (ProjectTrustRowV1 & { content: ProjectTrustContentV1 })
  | (z.infer<typeof ProjectWorkflowTrustRowV1Schema> & { content: ProjectWorkflowTrustContentV1 });

/** Offer each approved Project once. A live setup row supplies the reviewed effect when both rows exist. */
export function projectTrustRowsForRevocationV1(rows: readonly ProjectTrustInventoryRowV1[]) {
  const key = ({ project }: ProjectTrustInventoryRowV1) => JSON.stringify([project.serverId, project.projectId]);
  const setupProjects = new Set(rows.filter(row => row.content !== null && !('purpose' in row)).map(key));
  return rows.filter((row): row is PresentProjectTrustInventoryRowV1 =>
    row.content !== null && (!('purpose' in row) || !setupProjects.has(key(row))));
}

export const ProjectTrustMutationRequestV1Schema = lazyDefinition(() => z.strictObject({
  project: QualifiedProjectTrustProjectV1Schema,
  expectedRevision: z.union([RevisionSchema, z.literal('absent')]),
  content: z.nullable(ProjectTrustContentV1Schema),
}));
export type ProjectTrustMutationRequestV1 = z.infer<typeof ProjectTrustMutationRequestV1Schema>;
export const ProjectWorkflowTrustMutationRequestV1Schema = lazyDefinition(() => z.strictObject({
  purpose: z.literal(PROJECT_WORKFLOW_TRUST_PURPOSE_V1),
  project: QualifiedProjectTrustProjectV1Schema,
  expectedRevision: z.union([RevisionSchema, z.literal('absent')]),
  content: z.nullable(ProjectWorkflowTrustContentV1Schema),
}));
export type ProjectWorkflowTrustMutationRequestV1 = z.infer<typeof ProjectWorkflowTrustMutationRequestV1Schema>;
/** The installed approval owner attests the exact Account, approval and sealed trust mutation. */
export function createRepositoryWorkflowTrustApprovalHttpProofV1(input: Readonly<{
  accountId: string;
  artifactId: string;
  mutation: ProjectWorkflowTrustMutationRequestV1;
}>): ReviewedActionChildHttpProofV1 {
  return {
    actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1,
    role: REPOSITORY_WORKFLOW_START_TRUST_GRANT_ROLE_V1,
    inputDigest: computeActionInputApprovalDigestV1(WORKFLOW_RUN_START_ACTION_ID_V1, input),
  };
}
export const ProjectTrustRowMutationRequestV1Schema = lazyDefinition(() => z.union([ProjectTrustMutationRequestV1Schema, ProjectWorkflowTrustMutationRequestV1Schema]));
export type ProjectTrustRowMutationRequestV1 = z.infer<typeof ProjectTrustRowMutationRequestV1Schema>;
export const ProjectTrustMutationResponseV1Schema = createAnswerReadSchema(lazyDefinition(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('updated'), revision: RevisionSchema, cursor: RevisionSchema }),
  z.strictObject({ status: z.literal('notFound') }),
  z.strictObject({ status: z.literal('conflict'), revision: z.number().check(z.int(), z.gte(-1), z.lte(Number.MAX_SAFE_INTEGER)) }),
])));
export type ProjectTrustMutationResponseV1 = z.infer<typeof ProjectTrustMutationResponseV1Schema>;
export const ProjectTrustStorageUnavailableV1Schema = lazyDefinition(() => z.strictObject({
  error: z.literal('project_trust_storage_unavailable'),
  reason: z.enum(['account-not-found', 'account-inconsistent', 'account-mode-mismatch', 'invalid-stored-content']),
}));
export type ProjectTrustStorageUnavailableV1 = z.infer<typeof ProjectTrustStorageUnavailableV1Schema>;
export const ProjectTrustChangeHintV1Schema = lazyDefinition(() => z.strictObject({
  projectTrust: z.literal(true), project: QualifiedProjectTrustProjectV1Schema, revision: RevisionSchema,
  purpose: z.optional(z.literal(PROJECT_WORKFLOW_TRUST_PURPOSE_V1)),
}));
