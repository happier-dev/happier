import type { ScmHostingRepositorySummary } from '../../scm/repositoryProvisioning.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ReviewRequiredReviewerAccountIdsV1Schema } from '../../reviews/reviewCreationAudienceV1.js';
import { ProjectSessionDefaultsPatchV1Schema, ProjectSessionDefaultsLeafV1Schema } from '../projectSessionDefaultsStorageV1.js';
import { createStoredReadSchema, createAnswerReadSchema, exactAnswerPart } from '../../json/storedReadSchema.js';
import {
  ScmCredentialFreeRepositorySelectorV1Schema as ProjectSourceRepositorySelectorV1Schema,
  ScmRepositoryContainedSubdirV1Schema,
} from '../../scm/repositoryClone.js';
import { PrincipalRefV1Schema, TeamPrincipalRefV1Schema } from '../../teams/principal.js';
import { ResourceTeamShareScopeV1Schema } from '../../teams/resourceGrantAccessV1.js';
import { ProjectSourceIdentityV1Schema, ProjectSourceOwnerV1Schema, ProjectSourceAudienceTeamV1Schema, projectSourceCreateFieldsV1 } from './projectSourceIdentityV1.js';
export { ProjectSourceOwnerV1Schema, type ProjectSourceOwnerV1 } from './projectSourceIdentityV1.js';
import { PromptArtifactRefV1Schema, PromptDocArtifactRefV1Schema } from '../../prompts/library/promptArtifactRefsV1.js';
import { PromptStackEntryV1Schema, PromptStackEntryAuthoringV1Schema, PromptStackSetEnabledIntentV1Schema } from '../../prompts/library/promptStacksV1.js';
import { readScmHostingRepositoryIdentity } from '../../scm/hostingRepositoryIdentity.js';
import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import { ActionOperationIdentifierV1Schema } from '../../actions/operations/identifierV1.js';
import { SharedSavedSecretReferenceSelectionV1Schema } from '../../account/settings/savedSecretReferenceV1.js';
import { DeploymentArtifactContentReferenceV1Schema } from '../../deployments/deploymentArtifactContentReferenceV1.js';
import { ArtifactAccessGrantMutationResponseV1Schema } from '../../artifacts/artifactAccessV1.js';
import { MachineAccessGrantV1Schema, MachineAccessReadinessV1Schema } from '../../machines/machineAccessV1.js';
import { ProjectSetupContentRevisionV1Schema, ProjectSetupPublicationAttributionV1Schema } from '../projectSetupV1.js';
import { WorkspaceAddressV2Schema } from '../../workspaces/workspaceRefV1.js';
import { ProjectSourcesReadInputV1Schema, type ProjectSourcesReadInputV1 } from './projectSourceRefV1.js';
export { ProjectSourcesReadInputV1Schema, type ProjectSourcesReadInputV1 } from './projectSourceRefV1.js';

export const PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'projects:sources' as const;
export const PROJECT_SOURCE_ROW_CHANGE_ENTITY_PREFIX_V1 = `${PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1}:row:`;

export function isProjectSourceAccountChangeEntityIdV1(entityId: string): boolean {
  return entityId === PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 || entityId.startsWith(PROJECT_SOURCE_ROW_CHANGE_ENTITY_PREFIX_V1);
}

export function isProjectSourceRowOnlyWakeV1(entityIds: readonly string[] | undefined): boolean {
  return entityIds?.some(id => id.startsWith(PROJECT_SOURCE_ROW_CHANGE_ENTITY_PREFIX_V1)) === true
    && entityIds.every(isProjectSourceAccountChangeEntityIdV1);
}

export { ProjectSourceRepositorySelectorV1Schema };
export type ProjectSourceRepositorySelectorV1 = z.infer<typeof ProjectSourceRepositorySelectorV1Schema>;

/** Project hosted discovery into the credential-free saved selector's owned fields. */
export function projectSourceRepositorySelectorFromHostingSummaryV1(repository: ScmHostingRepositorySummary,
  protocol: ProjectSourceRepositorySelectorV1['protocol']): ProjectSourceRepositorySelectorV1 {
  return ProjectSourceRepositorySelectorV1Schema.parse({
    provider: z.object(ProjectSourceRepositorySelectorV1Schema.shape.provider.shape).parse(repository.provider),
    repository: z.object(ProjectSourceRepositorySelectorV1Schema.shape.repository.shape).parse(repository), protocol,
  });
}

export const ProjectSourceGrantV1Schema = lazyZodSchema(() => z.strictObject({ principal: PrincipalRefV1Schema, level: z.literal('view') }));
export type ProjectSourceGrantV1 = z.infer<typeof ProjectSourceGrantV1Schema>;
const SetupAttachmentAuthoringV1Schema = lazyZodSchema(() => z.strictObject({
  purpose: z.literal('setup'),
  ref: z.strictObject({ ...PromptArtifactRefV1Schema.shape, kind: z.literal('doc') }),
  contentRevision: ProjectSetupContentRevisionV1Schema,
}));
const DesignSystemRefV1Schema = lazyZodSchema(() => z.strictObject({
  ...PromptArtifactRefV1Schema.shape, kind: z.literal('design_system'),
}));
export const ProjectDesignSystemAttachmentV1Schema = lazyZodSchema(() => z.strictObject({
  purpose: z.literal('design_system'),
  ref: DesignSystemRefV1Schema,
  revision: z.strictObject({ kind: z.enum(['pinned', 'published']), bodyVersion: z.number().check(z.int(), z.positive()) }),
}));
export type ProjectDesignSystemAttachmentV1 = z.infer<typeof ProjectDesignSystemAttachmentV1Schema>;
const ProjectCrewRefV1Schema = lazyZodSchema(() => z.strictObject({
  ...PromptArtifactRefV1Schema.shape, kind: z.literal('crew'),
}));
export const ProjectCrewAttachmentV1Schema = lazyZodSchema(() => z.strictObject({
  purpose: z.literal('crew'), ref: ProjectCrewRefV1Schema,
}));
export const ProjectDesignBreakpointsV1Schema = lazyZodSchema(() => z.array(z.number().check(z.int(), z.positive()))
  .check(z.minLength(1), z.refine(widths => new Set(widths).size === widths.length, { message: 'Breakpoint widths must be unique.' })));
export const SourceAttachmentV1Schema = lazyZodSchema(() => z.discriminatedUnion('purpose', [
  z.strictObject({ purpose: z.literal('context'), entry: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(PromptStackEntryV1Schema, { ref: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(PromptArtifactRefV1Schema) })) }),
  z.strictObject({ purpose: z.literal('dashboard'), ref: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(PromptArtifactRefV1Schema) }),
  z.strictObject({ ...SetupAttachmentAuthoringV1Schema.shape, ...ProjectSetupPublicationAttributionV1Schema.shape }),
  z.strictObject({ purpose: z.literal('onboarding_task'), ref: PromptDocArtifactRefV1Schema }),
  ProjectDesignSystemAttachmentV1Schema,
  ProjectCrewAttachmentV1Schema,
]));
export type SourceAttachmentV1 = z.infer<typeof SourceAttachmentV1Schema>;
const SourceAttachmentAuthoringV1Schema = lazyZodSchema(() => z.discriminatedUnion('purpose', [
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SourceAttachmentV1Schema._zod.def.options[0], { entry: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(PromptStackEntryAuthoringV1Schema, { ref: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(PromptArtifactRefV1Schema) })) })),
  SourceAttachmentV1Schema._zod.def.options[1],
  SetupAttachmentAuthoringV1Schema,
  SourceAttachmentV1Schema._zod.def.options[3],
  ProjectDesignSystemAttachmentV1Schema,
  ProjectCrewAttachmentV1Schema,
]));
// Source folders use clone's containment admission, with one canonical root representation.
const ProjectSourceSubdirV1Schema = lazyZodSchema(() => z.pipe(z.union([
  z.string().check(z.trim(), z.length(0)), ScmRepositoryContainedSubdirV1Schema,
]), z.transform(value => value.replaceAll('\\', '/').split('/').filter(part => part && part !== '.').join('/') || undefined)));
export function normalizeProjectSourceSubdirV1(value: string | null | undefined): string | undefined {
  return value == null ? undefined : ProjectSourceSubdirV1Schema.parse(value);
}
export const ProjectSourceV1Schema = lazyZodSchema(() => z.strictObject({
  ...ProjectSourceIdentityV1Schema.shape,
  repository: z.optional(ProjectSourceRepositorySelectorV1Schema),
  defaultRef: z.optional(z.string().check(z.trim(), z.minLength(1))), subdir: z.optional(ProjectSourceSubdirV1Schema),
  audience: z.array(exactAnswerPart(ProjectSourceGrantV1Schema)), createdByAccountId: z.nullable(z.string().check(z.minLength(1))),
  /** Server-observed creation time in epoch milliseconds. Older Source rows may omit it. */
  createdAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  attachments: z.optional(z.array(SourceAttachmentV1Schema)),
  designBreakpoints: z.optional(ProjectDesignBreakpointsV1Schema),
  telemetryCollectorGrant: z.optional(exactAnswerPart(DeploymentArtifactContentReferenceV1Schema)),
  /** Demand-read labels; not authorable or persisted on the Source. */
  audienceTeams: z.optional(z.array(ProjectSourceAudienceTeamV1Schema)),
}));
export type ProjectSourceV1 = z.infer<typeof ProjectSourceV1Schema>;

/** Current Source row facts and permission-qualified Team counts from the change feed. */
export const ProjectSourceRowChangeHintV1Schema = lazyZodSchema(() => z.strictObject({
  projectSourceChange: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('metadata'),
      source: z.pick(ProjectSourceV1Schema, { id: true, revision: true, name: true, defaultRef: true, subdir: true }),
    }),
    z.strictObject({
      kind: z.literal('catalog'),
      source: z.optional(ProjectSourceV1Schema),
      canManage: z.boolean(),
      teams: z.array(z.strictObject({
        teamId: z.string().check(z.minLength(1)),
        count: z.number().check(z.int(), z.nonnegative()),
        sharedWithTeamScope: z.optional(z.enum(['team', 'group', 'team_and_group'])),
      })),
    }),
  ]),
}));
export type ProjectSourceRowChangeHintV1 = z.infer<typeof ProjectSourceRowChangeHintV1Schema>;

export function readProjectDesignSystemAttachmentV1(source: ProjectSourceV1 | undefined): ProjectDesignSystemAttachmentV1 | undefined {
  return source?.attachments?.find(attachment => attachment.purpose === 'design_system');
}

/** Only the saved repository selector supplies the logical Source's hosting identity. */
export function readProjectSourceRepositoryIdentityV1(selector: ProjectSourceRepositorySelectorV1 | null | undefined) {
  return selector ? readScmHostingRepositoryIdentity({ ...selector.provider, nameWithOwner: selector.repository.nameWithOwner }) : null;
}
export const ProjectSourceV1StoredSchema: typeof ProjectSourceV1Schema = createStoredReadSchema(ProjectSourceV1Schema);
export const ProjectSourceListItemV1Schema = lazyZodSchema(() => z.extend(ProjectSourceV1Schema, {
  sharedWithTeamScope: z.optional(ResourceTeamShareScopeV1Schema),
}));
export type ProjectSourceListItemV1 = z.infer<typeof ProjectSourceListItemV1Schema>;
const id = z.string().check(z.minLength(1));
const revision = z.number().check(z.int(), z.positive());
export const ProjectSourcesListInputV1Schema = lazyZodSchema(() => z.strictObject({ serverId: id, query: z.optional(z.string()), audience: z.optional(PrincipalRefV1Schema), sharedWithTeamId: z.optional(id), cursor: z.optional(id), limit: z.optional(z.number().check(z.int(), z.positive())) }));
export const ProjectSourcesCreateInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...z.pick(ProjectSourceV1Schema, { name: true, repository: true, defaultRef: true, subdir: true }).shape,
  owner: z.optional(ProjectSourceOwnerV1Schema),
  serverId: id, requestKey: projectSourceCreateFieldsV1.requestKey, audience: z.optional(z.array(ProjectSourceGrantV1Schema)),
}));
export const ProjectSourceAttachmentIntentV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('attach'), attachment: SourceAttachmentAuthoringV1Schema }),
  z.strictObject({ kind: z.literal('detach'), purpose: z.literal('context'), attachmentId: id }),
  z.strictObject({ kind: z.literal('detach'), purpose: z.literal('dashboard'), ref: (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(PromptArtifactRefV1Schema) }),
  z.strictObject({ kind: z.literal('detach'), purpose: z.literal('setup'), ref: z.strictObject({ ...PromptArtifactRefV1Schema.shape, kind: z.literal('doc') }) }),
  z.strictObject({ kind: z.literal('detach'), purpose: z.literal('onboarding_task'), ref: PromptDocArtifactRefV1Schema }),
  z.strictObject({ kind: z.literal('detach'), purpose: z.literal('design_system'), ref: DesignSystemRefV1Schema }),
  z.strictObject({ kind: z.literal('detach'), purpose: z.literal('crew'), ref: ProjectCrewRefV1Schema }),
  z.strictObject({ kind: z.literal('reorder'), attachmentId: id, beforeId: z.nullable(id) }),
  z.strictObject({ kind: z.literal('budget'), attachmentId: id, maxChars: z.nullable(z.number().check(z.int(), z.positive())) }),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(PromptStackSetEnabledIntentV1Schema, { entryId: true }), { attachmentId: id })),
]));
export type ProjectSourceAttachmentIntentV1 = z.infer<typeof ProjectSourceAttachmentIntentV1Schema>;
export const ProjectSourcePatchV1Schema = lazyZodSchema(() => z.strictObject({
  sessionDefaults: z.optional(ProjectSessionDefaultsPatchV1Schema),
  requiredReviewerAccountIds: z.optional(ReviewRequiredReviewerAccountIdsV1Schema),
  name: z.optional(ProjectSourceV1Schema.shape.name), repository: z.optional(z.nullable(ProjectSourceRepositorySelectorV1Schema)),
  owner: z.optional(ProjectSourceOwnerV1Schema),
  defaultRef: z.optional(z.nullable(ProjectSourceV1Schema.shape.defaultRef._zod.def.innerType)),
  subdir: z.optional(z.pipe(z.nullable(ProjectSourceV1Schema.shape.subdir._zod.def.innerType), z.transform(value => value ?? null))),
  audience: z.optional(z.array(ProjectSourceGrantV1Schema)), attachment: z.optional(ProjectSourceAttachmentIntentV1Schema),
  designBreakpoints: z.optional(z.nullable(ProjectDesignBreakpointsV1Schema)),
  telemetryCollectorGrant: z.optional(z.nullable(DeploymentArtifactContentReferenceV1Schema)),
}));
export const ProjectSourcesUpdateInputV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: id, sourceId: id, expectedRevision: revision, patch: ProjectSourcePatchV1Schema,
  // Reviewer settings admit one Source audience before taking its revision CAS.
}).check(z.refine(({ patch }) => patch.requiredReviewerAccountIds === undefined || Object.keys(patch).length === 1)));
/** Prospective sharing audience; the Source owner admits it before recipient preparation. */
export const ProjectSourcePublicationPatchV1Schema = lazyZodSchema(() => z.pick(ProjectSourcePatchV1Schema, { owner: true, audience: true }));
export type ProjectSourcePublicationPatchV1 = z.infer<typeof ProjectSourcePublicationPatchV1Schema>;
export const ProjectSourcesDeleteInputV1Schema = lazyZodSchema(() => z.strictObject({ serverId: id, sourceId: id, expectedRevision: revision }));
export const ProjectSourcesMoveToTeamInputV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: id, sourceId: id, expectedRevision: revision, teamId: id, requestKey: id,
}));
export const PROJECT_SOURCE_MOVE_CONTINUITY_FAILURES_V1 = [
  'source_move_computers_unavailable', 'source_move_documents_unavailable', 'source_move_secrets_unavailable',
] as const;
export type ProjectSourceMoveContinuityFailureV1 = typeof PROJECT_SOURCE_MOVE_CONTINUITY_FAILURES_V1[number];

export const ProjectSourcesFailureV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({ ok: z.literal(false), error: z.enum(['source_unavailable', 'source_access_denied', 'source_invalid', 'source_conflict', 'team_authentication_required', ...PROJECT_SOURCE_MOVE_CONTINUITY_FAILURES_V1, 'artifact_unavailable', 'artifact_wrong_kind', 'source_backend_unavailable', 'managed_default_machine_not_member_usable', 'setting_declaration_unavailable', 'setting_target_mismatch', 'invalid_setting_value']), effectAttempted: z.optional(z.boolean()), signInTeamId: z.optional(id), current: z.optional(ProjectSourceV1Schema) })));
export type ProjectSourcesFailureV1 = z.infer<typeof ProjectSourcesFailureV1Schema>;
const ProjectSourcesReadSuccessV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true), source: ProjectSourceV1Schema, canManage: z.boolean(),
  /** Source owner side only (the Account owner, or the owning Team's settings managers); audience admins never manage the owner. Absent = not disclosed. */
  canManageOwner: z.optional(z.boolean()),
  /** Source owner side only (the Account owner, or the owning Team's settings managers); audience admins never write defaults. Absent = no authority. */
  canManageSessionDefaults: z.optional(z.boolean()), sessionDefaults: z.optional(ProjectSessionDefaultsLeafV1Schema),
  /** Configured requirement visible to Source managers. */
  requiredReviewerAccountIds: z.optional(ReviewRequiredReviewerAccountIdsV1Schema),
  /** A Source that carries a setup: the link this Home renders for it (null when the Home cannot render one). */
  setupLink: z.optional(z.nullable(z.string().check(z.minLength(1)))) }));
export const ProjectSourcesReadOutputV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([ProjectSourcesReadSuccessV1Schema, ProjectSourcesFailureV1Schema])));
export const PROJECT_SOURCES_READ_BATCH_PATH_V1 = '/v1/projects/sources/read';
export const ProjectSourcesReadBatchInputV1Schema = lazyZodSchema(() => z.strictObject({ sourceIds: z.array(id).check(z.minLength(1)) }));
export const ProjectSourcesReadBatchOutputV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  results: z.array(z.strictObject({ sourceId: id, result: ProjectSourcesReadOutputV1Schema })),
})));
export const ProjectSourcesCreateOutputV1Schema: typeof ProjectSourcesReadOutputV1Schema = ProjectSourcesReadOutputV1Schema;
/** The Action can also link the saved Source to an accepted private checkout. */
export const ProjectSourcesCreateActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...ProjectSourcesCreateInputV1Schema.shape,
  checkout: z.optional(WorkspaceAddressV2Schema),
}));
export type ProjectSourcesCreateActionInputV1 = z.infer<typeof ProjectSourcesCreateActionInputV1Schema>;
export const ProjectSourceCheckoutLinkV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ status: z.literal('linked'), workspaceId: id }),
  z.strictObject({ status: z.literal('unlinked'), errorCode: id }),
]));
export type ProjectSourceCheckoutLinkV1 = z.infer<typeof ProjectSourceCheckoutLinkV1Schema>;
export const ProjectSourcesCreateActionOutputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...ProjectSourcesReadSuccessV1Schema.shape,
    checkout: z.optional(ProjectSourceCheckoutLinkV1Schema) }),
  ProjectSourcesFailureV1Schema,
]));
const ProjectSourceMoveDocumentRecipientsV1Schema = lazyZodSchema(() => z.array(z.strictObject({ accountId: id, displayName: z.nullable(id) })));
export const ProjectSourceMoveDocumentRefusalDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  documentRecipientsAwaitingSignIn: ProjectSourceMoveDocumentRecipientsV1Schema,
}));
export const ProjectSourcesUpdateOutputV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ ...ProjectSourcesReadSuccessV1Schema.shape, documentRecipientsAwaitingSignIn: z.optional(ProjectSourceMoveDocumentRecipientsV1Schema) }),
  z.strictObject({ ...ProjectSourcesFailureV1Schema.shape, details: z.optional(ProjectSourceMoveDocumentRefusalDetailsV1Schema) }),
])));
export const ProjectSourcesDeleteOutputV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), sourceId: id, revision }),
  ProjectSourcesFailureV1Schema,
])));
export const ProjectSourcesListOutputV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([z.strictObject({ ok: z.literal(true), sources: z.array(ProjectSourceListItemV1Schema), coverage: z.strictObject({ complete: z.boolean(), nextCursor: z.nullable(id) }) }), ProjectSourcesFailureV1Schema])));
// Existing Action-operation addresses are observations, never transfer custody.
const ProjectSourceMoveChildOperationV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: id, machineId: id, operationId: ActionOperationIdentifierV1Schema,
}));
/** Known owner acknowledgements for visible recovery, never transfer or replay authority. */
export const ProjectSourceMoveResourceEffectsV1Schema = lazyZodSchema(() => z.strictObject({
  machineGrants: z.array(z.extend(MachineAccessGrantV1Schema, { readiness: MachineAccessReadinessV1Schema })),
  secretCopies: z.array(z.extend(SharedSavedSecretReferenceSelectionV1Schema, {
    sourceRef: SharedSavedSecretReferenceSelectionV1Schema.shape.ref,
    sourceRevision: SharedSavedSecretReferenceSelectionV1Schema.shape.resourceRevision,
  })),
  artifacts: z.array(z.strictObject({ artifactId: ArtifactAccessGrantMutationResponseV1Schema.shape.artifactId,
    preparation: ArtifactAccessGrantMutationResponseV1Schema.shape.preparation })),
  bindingArtifacts: z.array(z.strictObject({ environmentId: id, ...DeploymentArtifactContentReferenceV1Schema.shape })),
  bindings: z.array(z.strictObject({ environmentId: id, revision })),
  renewedTokenIds: z.array(id),
  renewedTriggers: z.array(z.strictObject({ automationId: id, triggerId: id, revision })),
}));
export type ProjectSourceMoveResourceEffectsV1 = z.infer<typeof ProjectSourceMoveResourceEffectsV1Schema>;
export const ProjectSourcesMoveToTeamOutputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('completed'), source: z.extend(ProjectSourceV1Schema, { owner: TeamPrincipalRefV1Schema }),
    childOperations: z.array(ProjectSourceMoveChildOperationV1Schema), resourceEffects: z.optional(ProjectSourceMoveResourceEffectsV1Schema),
    documentRecipientsAwaitingSignIn: z.optional(ProjectSourceMoveDocumentRecipientsV1Schema) }),
  z.strictObject({ kind: z.enum(['held', 'partial', 'outcome_unknown']), source: z.optional(ProjectSourceV1Schema),
    childOperations: z.array(ProjectSourceMoveChildOperationV1Schema), resourceEffects: z.optional(ProjectSourceMoveResourceEffectsV1Schema),
    failure: z.optional(ActionExecuteFailureSchema) }),
  ProjectSourcesFailureV1Schema,
]));
export type ProjectSourcesListInputV1 = z.infer<typeof ProjectSourcesListInputV1Schema>;
export type ProjectSourcesCreateInputV1 = z.infer<typeof ProjectSourcesCreateInputV1Schema>;
export type ProjectSourcesUpdateInputV1 = z.infer<typeof ProjectSourcesUpdateInputV1Schema>;
export type ProjectSourcesDeleteInputV1 = z.infer<typeof ProjectSourcesDeleteInputV1Schema>;
export type ProjectSourcesMoveToTeamInputV1 = z.infer<typeof ProjectSourcesMoveToTeamInputV1Schema>;
export type ProjectSourcesListOutputV1 = z.infer<typeof ProjectSourcesListOutputV1Schema>;
export type ProjectSourcesReadOutputV1 = z.infer<typeof ProjectSourcesReadOutputV1Schema>;
export type ProjectSourcesCreateOutputV1 = z.infer<typeof ProjectSourcesCreateOutputV1Schema>;
export type ProjectSourcesUpdateOutputV1 = z.infer<typeof ProjectSourcesUpdateOutputV1Schema>;
export type ProjectSourcesDeleteOutputV1 = z.infer<typeof ProjectSourcesDeleteOutputV1Schema>;
type ProjectSourcesMoveToTeamParsedV1 = z.infer<typeof ProjectSourcesMoveToTeamOutputV1Schema>;
/** A move reports the Action failure it met as that owner typed it. */
export type ProjectSourcesMoveToTeamOutputV1 =
  | Exclude<ProjectSourcesMoveToTeamParsedV1, { kind: 'held' | 'partial' | 'outcome_unknown' }>
  | (Omit<Extract<ProjectSourcesMoveToTeamParsedV1, { kind: 'held' | 'partial' | 'outcome_unknown' }>, 'failure'> & { failure?: ActionExecuteFailure | undefined });

export type ProjectSourceSelectionV1 = Readonly<{
  selector?: ProjectSourceRepositorySelectorV1;
  defaultRef?: string;
  subdir?: string;
}>;
export type ProjectSourceAdmissionV1 = Readonly<{
  kind: 'admitted'; selector: ProjectSourceRepositorySelectorV1; ref?: string; subdir?: string; sourceRevision: number;
}> | Readonly<{ kind: 'refused'; code: string }>;

function effectiveSourceSelection(selection: ProjectSourceSelectionV1, overrides: Readonly<{ ref?: string; subdir?: string }>) {
  const selector = ProjectSourceRepositorySelectorV1Schema.parse(selection.selector);
  const identity = readProjectSourceRepositoryIdentityV1(selector);
  if (!identity) throw new Error('source_invalid');
  const locator = (value: string | undefined) => value === undefined ? null
    : value.includes('://') ? new URL(value.trim()).href : value.trim();
  const ref = overrides.ref ?? selection.defaultRef;
  const selectedSubdir = overrides.subdir ?? selection.subdir;
  const subdir = normalizeProjectSourceSubdirV1(selectedSubdir);
  return { selector: { ...selector, provider: { ...selector.provider, baseUrl: identity.deployment },
      repository: { ...selector.repository, nameWithOwner: identity.repository } }, ref: ref?.trim(), subdir,
    // Display names, visibility, web links and discovered defaultBranch are metadata.
    // Clone protocol/locators and the resolved hosting binding select execution.
    comparison: [selector.provider.id, identity.kind, identity.deployment, identity.repository, selector.protocol,
      selector.protocol === 'ssh' ? null : locator(selector.repository.cloneUrl),
      selector.protocol === 'https' ? null : locator(selector.repository.sshUrl), ref?.trim() ?? null, subdir ?? null] };
}

/** Execution identity excludes Source display metadata and CAS revisions. */
export function projectProjectSourceSelectionSemanticInputV1(selection: ProjectSourceSelectionV1) {
  return effectiveSourceSelection(selection, {}).comparison;
}

/** Source owns effective selection admission; its existing authenticated reader owns visibility. */
export async function admitProjectSourceSelectionV1(input: Readonly<{
  serverId: string; sourceId: string; captured: ProjectSourceSelectionV1; ref?: string; subdir?: string; signal?: AbortSignal;
  readSource(input: ProjectSourcesReadInputV1): Promise<ProjectSourcesReadOutputV1 | Readonly<{ ok: false; errorCode: string }>>;
}>): Promise<ProjectSourceAdmissionV1> {
  input.signal?.throwIfAborted();
  const current = await input.readSource(ProjectSourcesReadInputV1Schema.parse({ serverId: input.serverId, sourceId: input.sourceId }));
  input.signal?.throwIfAborted();
  if (!current.ok) return { kind: 'refused', code: 'error' in current ? current.error : current.errorCode };
  if (current.source.id !== input.sourceId) return { kind: 'refused', code: 'source_invalid' };
  if (current.source.repository === undefined) return { kind: 'refused', code: 'needs_repository' };
  if (input.captured.selector === undefined) return { kind: 'refused', code: 'source_selection_changed' };
  try {
    const captured = effectiveSourceSelection(input.captured, input);
    const fresh = effectiveSourceSelection({ selector: current.source.repository,
      defaultRef: current.source.defaultRef, subdir: current.source.subdir }, input);
    if (JSON.stringify(captured.comparison) !== JSON.stringify(fresh.comparison)) return { kind: 'refused', code: 'source_selection_changed' };
    return { kind: 'admitted', selector: captured.selector, ref: captured.ref, subdir: captured.subdir, sourceRevision: current.source.revision };
  } catch { return { kind: 'refused', code: 'source_invalid' }; }
}
