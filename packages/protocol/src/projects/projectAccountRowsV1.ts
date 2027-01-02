import * as z from '../zodRuntimePolicy.js';
import { lazyDefinition } from '../lazyZodSchema.js';
import { createAnswerReadSchema, answerReader, createStoredReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { isAccountScopedBlobCiphertextForKind } from '../crypto/accountScopedCipherEnvelope.js';
import { ManagedWorkspaceRefV2WriteSchema, WorkspaceRefV2MachineWriteSchema } from '../workspaces/workspaceRefV1.js';
import { WorkspaceExecutionSettingsV1Schema } from '../workspaces/projectWorkerPreferencesV1.js';
import { WorkspaceSyncRelationshipV1Schema } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import { PromptStackEntryV1Schema } from '../prompts/library/promptStacksV1.js';
import { SecretReferenceOverlayV1Schema } from '../profiles/secretReferenceOverlayV1.js';
import { ProjectAtmosphereSchema } from '../account/settings/homeAtmosphere.js';
import { ProjectAccountWorkspaceRefKeyV1Schema } from './workspaceRefKeyV1.js';
import { ProjectSetupSelectionV1Schema, ProjectSetupContentRefV1Schema, ProjectSetupContentV1Schema } from './projectSetupV1.js';
import { ProjectSessionDefaultsV1Schema } from './projectSessionDefaultsV1.js';
import { WorkflowRepositoryDigestV1Schema, WorkflowRepositoryPathV1Schema } from '../workflows/workflowDefinitionRefV1.js';
export { ProjectAccountWorkspaceRefKeyV1Schema } from './workspaceRefKeyV1.js';

export const PROJECT_ACCOUNT_ROWS_ROUTE_V1 = '/v1/account/project-rows' as const;
/** Stable Context entry for a Project's review instructions, even if the document is renamed. */
export const REVIEW_INSTRUCTIONS_PROJECT_CONTEXT_ENTRY_ID_V1 = 'review-instructions';
export const ProjectAccountRowInvalidParamsResponseV1Schema = createAnswerReadSchema(lazyDefinition(() => z.strictObject({ error: z.literal('invalid-params') })));
export const ProjectAccountRowInternalErrorResponseV1Schema = createAnswerReadSchema(lazyDefinition(() => z.strictObject({ error: z.literal('internal') })));
export const PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1 = '@happier/account/project-rows/v1/' as const;
export const PROJECT_ACCOUNT_ROW_BLOB_KIND_V1 = 'project_account_row' as const;
const IdSchema = lazyDefinition(() => z.string().check(z.minLength(1), z.refine(value => value === value.trim())));
const RevisionSchema = lazyDefinition(() => z.int().check(z.minimum(0), z.maximum(Number.MAX_SAFE_INTEGER)));
export const ProjectAccountRowExpectedRevisionV1Schema = lazyDefinition(() => z.union([RevisionSchema, z.literal('absent')]));
export const ProjectAccountRelationshipGraphKeyV1Schema = lazyDefinition(() => z.strictObject({ kind: z.literal('relationship-graph') }));
export const ProjectAccountOrganizationKeyV1Schema = lazyDefinition(() => z.strictObject({ kind: z.literal('project-organization'), serverId: IdSchema, projectKey: IdSchema }));
/** The person's Services organization on one Home (its pinned services): one private row, outside Project rows. */
export const ProjectAccountServicesOrganizationKeyV1Schema = lazyDefinition(() => z.strictObject({ kind: z.literal('services-organization'), serverId: IdSchema }));
export const ProjectAccountSessionDefaultsKeyV1Schema = lazyDefinition(() => z.strictObject({ kind: z.literal('project-session-defaults'), serverId: IdSchema, projectKey: IdSchema }));
export const ProjectAccountKeywordListsKeyV1Schema = lazyDefinition(() => z.strictObject({ kind: z.literal('project-keyword-lists'), serverId: IdSchema, projectKey: IdSchema }));
export const ProjectAccountRowKeyV1Schema = lazyDefinition(() => z.discriminatedUnion('kind', [
    ProjectAccountWorkspaceRefKeyV1Schema, ProjectAccountRelationshipGraphKeyV1Schema, ProjectAccountOrganizationKeyV1Schema,
    ProjectAccountServicesOrganizationKeyV1Schema, ProjectAccountSessionDefaultsKeyV1Schema, ProjectAccountKeywordListsKeyV1Schema,
]));
/** Every row kind, for the Account's own whole-record work (an encryption-mode migration). */
export const PROJECT_ACCOUNT_ROW_KINDS_V1 = ['workspace-ref', 'relationship-graph', 'project-organization', 'services-organization', 'project-session-defaults', 'project-keyword-lists'] as const;
/** Project navigation includes Services organization, but never demanded Session choices. */
export const PROJECT_ACCOUNT_ROW_CENSUS_LIST_KINDS_V1 = PROJECT_ACCOUNT_ROW_KINDS_V1.filter(kind => !isProjectAccountDemandOnlyRowKindV1(kind));
export function isProjectAccountDemandOnlyRowKindV1(kind: ProjectAccountRowKeyV1['kind']): boolean {
    return kind === 'project-session-defaults' || kind === 'project-keyword-lists';
}
/** What a list without `kinds` returns: the Project census an older reader parses. Newer kinds are listed by asking. */
export const PROJECT_ACCOUNT_ROW_DEFAULT_LIST_KINDS_V1 = ['workspace-ref', 'relationship-graph', 'project-organization'] as const;
export type ProjectAccountRowKeyV1 = z.infer<typeof ProjectAccountRowKeyV1Schema>;
export const ProjectAccountRelationshipGraphV1Schema = lazyDefinition(() => z.strictObject({ relationships: z.array(WorkspaceSyncRelationshipV1Schema) }));
export type ProjectAccountRelationshipGraphV1 = z.infer<typeof ProjectAccountRelationshipGraphV1Schema>;
export const ProjectKeywordListIdsV1Schema = lazyDefinition(() =>
    z.array(IdSchema).check(z.refine(ids => new Set(ids).size === ids.length, 'Duplicate Keyword List')));
export const ProjectAccountKeywordListsV1Schema = lazyDefinition(() => z.strictObject({ keywordListIds: ProjectKeywordListIdsV1Schema }));
export type ProjectAccountKeywordListsV1 = z.infer<typeof ProjectAccountKeywordListsV1Schema>;
export const ProjectAccountOrganizationV1Schema = lazyDefinition(() => z.strictObject({
    atmosphere: z.optional(z.union([z.literal('home'), ProjectAtmosphereSchema])),
    hidden: z.optional(z.boolean()), pinned: z.optional(z.boolean()),
    label: z.optional(z.string().check(z.minLength(1), z.refine(value => value === value.trim()))),
    /** Native accounting display place, carried only inside an E2EE organization envelope. */
    nativeUsageRootPath: z.optional(z.string().check(z.minLength(1))),
    environmentBindings: z.optional(SecretReferenceOverlayV1Schema),
    setupSelection: z.optional(ProjectSetupSelectionV1Schema),
    setupContent: z.optional(ProjectSetupContentRefV1Schema),
    promptStack: z.optional(z.array(z.strictObject({ ...PromptStackEntryV1Schema.shape,
        ref: z.strictObject({ ...PromptStackEntryV1Schema.shape.ref.shape }),
    }))),
}));
export type ProjectAccountOrganizationV1 = z.infer<typeof ProjectAccountOrganizationV1Schema>;
export const ProjectAccountOrganizationActionViewV1Schema = lazyDefinition(() =>
    z.omit(ProjectAccountOrganizationV1Schema, { nativeUsageRootPath: true }));

export function projectProjectAccountOrganizationActionViewV1(value: ProjectAccountOrganizationV1):
    z.infer<typeof ProjectAccountOrganizationActionViewV1Schema> {
    const { nativeUsageRootPath: _nativeUsageRootPath, ...view } = value;
    return view;
}
/** Pinned services, newest first: the Environments the person keeps at the top of the Services column. */
export const ProjectAccountServicesOrganizationV1Schema = lazyDefinition(() => z.strictObject({
    pinnedEnvironmentIds: z.array(IdSchema).check(z.refine(ids => new Set(ids).size === ids.length, 'Duplicate pinned Environment')),
}));
export type ProjectAccountServicesOrganizationV1 = z.infer<typeof ProjectAccountServicesOrganizationV1Schema>;
/** Navigation recency lives in authoring memory, outside structural row revisions. */
export const ProjectAccountWorkspaceRefV1Schema = lazyDefinition(() => {
    const { lastOpenedAtMs: _lastOpenedAtMs, ...machineFields } = WorkspaceRefV2MachineWriteSchema.shape;
    const { lastOpenedAtMs: _managedLastOpenedAtMs, ...managedFields } = ManagedWorkspaceRefV2WriteSchema.shape;
    const label = z.optional(z.nullable(z.string().check(z.minLength(1))));
    return z.union([z.strictObject({ ...machineFields, label }), z.strictObject({ ...managedFields, label })]);
});
export type ProjectAccountWorkspaceRefV1 = z.infer<typeof ProjectAccountWorkspaceRefV1Schema>;
/** What an encrypted person's own device sends to a computer that can't open their rows: their folders there, and the setup they saved for those Projects. */
export const ProjectRequestRowsV1Schema = lazyDefinition(() => z.strictObject({
    workspaceRefs: z.array(ProjectAccountWorkspaceRefV1Schema),
    setups: z.optional(z.array(z.strictObject({ key: ProjectAccountOrganizationKeyV1Schema,
        value: z.extend(z.pick(ProjectAccountOrganizationV1Schema, { setupSelection: true, setupContent: true, environmentBindings: true }), {
            /** What `setupContent` points to. That computer can't open the document, so the person's device did. */
            openedSetup: z.optional(z.omit(ProjectSetupContentV1Schema, { kind: true })),
            /** The digest of the setup steps the person agreed to. That computer computes the digest of the steps it finds and compares. */
            trustedSetup: z.optional(z.string().check(z.minLength(1))),
            /** The digests, by path, of the Workflow files this request uses, as the person agreed to them. That computer compares them with the files it runs. */
            trustedWorkflows: z.optional(z.record(WorkflowRepositoryPathV1Schema, WorkflowRepositoryDigestV1Schema)),
            /** Where the person's work in a folder of this Project runs, by folder id. `null` says that they saved nothing for it. */
            executionSettings: z.optional(z.record(IdSchema, z.nullable(WorkspaceExecutionSettingsV1Schema))),
        }) }))),
}));
export type ProjectRequestRowsV1 = z.infer<typeof ProjectRequestRowsV1Schema>;
/** Named, because every sealed start holds one: written out each time, the declarations grow past what the compiler can write. */
export interface StartProjectV1 {
    rows: ProjectRequestRowsV1;
    secrets?: Record<string, string> | undefined;
}
/** The one Project a Session on another person's computer works in, as its person has it, with the values of the secrets it names by variable. */
export const StartProjectV1Schema: z.ZodMiniType<StartProjectV1> = lazyDefinition(() => z.strictObject({
    rows: ProjectRequestRowsV1Schema,
    secrets: z.optional(z.record(z.string().check(z.minLength(1)), z.string())),
}));
export const ProjectAccountRowPayloadV1Schema = lazyDefinition(() => z.union([
    z.strictObject({ key: ProjectAccountWorkspaceRefKeyV1Schema, value: ProjectAccountWorkspaceRefV1Schema })
        .check(z.refine(payload => payload.key.id === payload.value.id && payload.key.serverId === payload.value.serverId, 'Workspace row identity mismatch')),
    z.strictObject({ key: ProjectAccountRelationshipGraphKeyV1Schema, value: ProjectAccountRelationshipGraphV1Schema }),
    z.strictObject({ key: ProjectAccountOrganizationKeyV1Schema, value: ProjectAccountOrganizationV1Schema }),
    z.strictObject({ key: ProjectAccountServicesOrganizationKeyV1Schema, value: ProjectAccountServicesOrganizationV1Schema }),
    z.strictObject({ key: ProjectAccountSessionDefaultsKeyV1Schema, value: ProjectSessionDefaultsV1Schema }),
    z.strictObject({ key: ProjectAccountKeywordListsKeyV1Schema, value: ProjectAccountKeywordListsV1Schema }),
]));
export type ProjectAccountRowPayloadV1 = z.infer<typeof ProjectAccountRowPayloadV1Schema>;
export const StoredProjectAccountRowPayloadV1Schema: typeof ProjectAccountRowPayloadV1Schema = createStoredReadSchema(ProjectAccountRowPayloadV1Schema);
function createProjectAccountRowContentSchema<Payload extends z.core.$ZodType>(payload: Payload) {
    return z.discriminatedUnion('t', [
        z.strictObject({ t: z.literal('plain'), v: payload }),
        exactAnswerPart(z.strictObject({ t: z.literal('encrypted'), c: z.string().check(z.minLength(1)) })),
    ]);
}
export const ProjectAccountRowContentV1Schema = lazyDefinition(() => createProjectAccountRowContentSchema(ProjectAccountRowPayloadV1Schema));
export type ProjectAccountRowContentV1 = z.infer<typeof ProjectAccountRowContentV1Schema>;
export const StoredProjectAccountRowContentV1Schema: typeof ProjectAccountRowContentV1Schema = createStoredReadSchema(ProjectAccountRowContentV1Schema);

/** Opened private payloads must belong to the exact requested physical row. */
export function assertProjectAccountRowPayloadBindingV1(key: ProjectAccountRowKeyV1, input: unknown): ProjectAccountRowPayloadV1 {
    return assertAdmittedProjectAccountRowPayloadBindingV1(key, StoredProjectAccountRowPayloadV1Schema.parse(input));
}

export function assertAdmittedProjectAccountRowPayloadBindingV1(
    key: ProjectAccountRowKeyV1, payload: ProjectAccountRowPayloadV1,
): ProjectAccountRowPayloadV1 {
    if (formatProjectAccountRowPhysicalKeyV1(payload.key) !== buildProjectAccountRowPhysicalKeyV1(key)) {
        throw new Error('Project Account row identity mismatch');
    }
    return payload;
}
export function assertProjectAccountRowContentForModeV1(input: unknown, mode: 'plain' | 'e2ee'): ProjectAccountRowContentV1 {
    return assertAdmittedProjectAccountRowContentForModeV1(StoredProjectAccountRowContentV1Schema.parse(input), mode);
}
export function assertAdmittedProjectAccountRowContentForModeV1(
    content: ProjectAccountRowContentV1, mode: 'plain' | 'e2ee',
): ProjectAccountRowContentV1 {
    if ((mode === 'plain' && content.t !== 'plain') || (mode === 'e2ee' && (content.t !== 'encrypted'
        || !isAccountScopedBlobCiphertextForKind({ kind: PROJECT_ACCOUNT_ROW_BLOB_KIND_V1, ciphertext: content.c })))) {
        throw new Error('Project Account row mode mismatch');
    }
    return content;
}
export function buildProjectAccountRowPhysicalKeyV1(input: ProjectAccountRowKeyV1): string {
    return formatProjectAccountRowPhysicalKeyV1(ProjectAccountRowKeyV1Schema.parse(input));
}

function formatProjectAccountRowPhysicalKeyV1(key: ProjectAccountRowKeyV1): string {
    if (key.kind === 'relationship-graph') return `${PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1}graph`;
    if (key.kind === 'workspace-ref') return `${PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1}ref/${encodeURIComponent(key.serverId)}/${encodeURIComponent(key.id)}`;
    if (key.kind === 'services-organization') return `${PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1}services/${encodeURIComponent(key.serverId)}`;
    if (key.kind === 'project-session-defaults') return `${PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1}session-defaults/${encodeURIComponent(key.serverId)}/${encodeURIComponent(key.projectKey)}`;
    if (key.kind === 'project-keyword-lists') return `${PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1}keyword-lists/${encodeURIComponent(key.serverId)}/${encodeURIComponent(key.projectKey)}`;
    return `${PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1}organization/${encodeURIComponent(key.serverId)}/${encodeURIComponent(key.projectKey)}`;
}
export function parseProjectAccountRowPhysicalKeyV1(physicalKey: string): ProjectAccountRowKeyV1 | null {
    if (!physicalKey.startsWith(PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1)) return null;
    const parts = physicalKey.slice(PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1.length).split('/');
    let input: unknown;
    try {
        if (parts.length === 1 && parts[0] === 'graph') input = { kind: 'relationship-graph' };
        else if (parts.length === 3 && parts[0] === 'ref') input = { kind: 'workspace-ref', serverId: decodeURIComponent(parts[1]!), id: decodeURIComponent(parts[2]!) };
        else if (parts.length === 2 && parts[0] === 'services') input = { kind: 'services-organization', serverId: decodeURIComponent(parts[1]!) };
        else if (parts.length === 3 && parts[0] === 'organization') input = { kind: 'project-organization', serverId: decodeURIComponent(parts[1]!), projectKey: decodeURIComponent(parts[2]!) };
        else if (parts.length === 3 && parts[0] === 'session-defaults') input = { kind: 'project-session-defaults', serverId: decodeURIComponent(parts[1]!), projectKey: decodeURIComponent(parts[2]!) };
        else if (parts.length === 3 && parts[0] === 'keyword-lists') input = { kind: 'project-keyword-lists', serverId: decodeURIComponent(parts[1]!), projectKey: decodeURIComponent(parts[2]!) };
        else return null;
    } catch { return null; }
    const parsed = ProjectAccountRowKeyV1Schema.safeParse(input);
    return parsed.success && buildProjectAccountRowPhysicalKeyV1(parsed.data) === physicalKey ? parsed.data : null;
}
/** Server-visible display relationship only; titles and other Session content stay private. */
export const ProjectAccountAuthoringSessionV1Schema = lazyDefinition(() => z.strictObject({ serverId: IdSchema, sessionId: IdSchema }));
export type ProjectAccountAuthoringSessionV1 = z.infer<typeof ProjectAccountAuthoringSessionV1Schema>;
export const ProjectAccountRowV1Schema = lazyDefinition(() => z.strictObject({ key: ProjectAccountRowKeyV1Schema, revision: RevisionSchema,
    content: z.nullable(ProjectAccountRowContentV1Schema), authoringSession: z.optional(ProjectAccountAuthoringSessionV1Schema) }));
export type ProjectAccountRowV1 = z.infer<typeof ProjectAccountRowV1Schema>;
/** Retained payloads project through their stored owner; encrypted envelopes stay exact. */
const ProjectAccountRowStoredReadV1Schema = lazyDefinition(() => z.strictObject({
    ...ProjectAccountRowV1Schema.shape,
    content: z.nullable(createProjectAccountRowContentSchema(StoredProjectAccountRowPayloadV1Schema)),
}));
export const ProjectAccountRowReadRequestV1Schema = lazyDefinition(() => z.strictObject({ key: ProjectAccountRowKeyV1Schema,
    includeAuthoringSession: z.optional(z.literal(true)) }));
export const ProjectAccountRowListRequestV1Schema = lazyDefinition(() => z.strictObject({
    kinds: z.optional(z.array(z.enum(PROJECT_ACCOUNT_ROW_KINDS_V1))), serverId: z.optional(IdSchema),
    includeAuthoringSession: z.optional(z.literal(true)),
    validator: z.optional(z.string().check(z.regex(/^W\/"project-rows-v1-[a-f0-9]{64}"$/))),
}));
export type ProjectAccountRowListRequestV1 = z.infer<typeof ProjectAccountRowListRequestV1Schema>;
export const ProjectAccountRowMutationRequestV1Schema = lazyDefinition(() => z.strictObject({
    mutations: z.array(z.strictObject({ key: ProjectAccountRowKeyV1Schema, expectedRevision: ProjectAccountRowExpectedRevisionV1Schema, content: z.nullable(ProjectAccountRowContentV1Schema) })).check(z.minLength(1)),
    expectedRefs: z.array(z.strictObject({ key: ProjectAccountWorkspaceRefKeyV1Schema, expectedRevision: ProjectAccountRowExpectedRevisionV1Schema })),
    topologyChange: z.boolean(),
}));
export type ProjectAccountRowMutationRequestV1 = z.infer<typeof ProjectAccountRowMutationRequestV1Schema>;
export const ProjectAccountRowFailureV1Schema = lazyDefinition(() => z.union([
    z.strictObject({ status: z.enum(['account-not-found', 'account-mode-mismatch', 'invalid-stored-content', 'invalid-request', 'graph-required', 'graph-deletion-forbidden']) }),
    z.strictObject({ status: z.literal('account-inconsistent'), reason: z.string() }),
    z.strictObject({ status: z.literal('conflict'), key: ProjectAccountRowKeyV1Schema, revision: z.int().check(z.minimum(-1), z.maximum(Number.MAX_SAFE_INTEGER)) }),
]));
export type ProjectAccountRowFailureV1 = z.infer<typeof ProjectAccountRowFailureV1Schema>;
export const ProjectAccountRowAuthoringSessionRequestV1Schema = lazyDefinition(() => z.strictObject({
    key: ProjectAccountWorkspaceRefKeyV1Schema, session: ProjectAccountAuthoringSessionV1Schema,
}));
export type ProjectAccountRowAuthoringSessionRequestV1 = z.infer<typeof ProjectAccountRowAuthoringSessionRequestV1Schema>;
export const ProjectAccountRowAuthoringSessionResponseV1Schema = createAnswerReadSchema(lazyDefinition(() => z.union([
    z.strictObject({ status: z.literal('recorded'), row: ProjectAccountRowV1Schema }),
    z.strictObject({ status: z.literal('absent') }), ProjectAccountRowFailureV1Schema,
])));
export type ProjectAccountRowAuthoringSessionResponseV1 = z.infer<typeof ProjectAccountRowAuthoringSessionResponseV1Schema>;
export const ProjectAccountRowReadResponseV1Schema = lazyDefinition(() => z.union([
    z.strictObject({ status: z.literal('present'), row: ProjectAccountRowStoredReadV1Schema }),
    z.strictObject({ status: z.literal('absent') }),
    z.strictObject({ status: z.literal('deleted'), revision: RevisionSchema }), ProjectAccountRowFailureV1Schema,
]));
export type ProjectAccountRowReadResponseV1 = z.infer<typeof ProjectAccountRowReadResponseV1Schema>;
export const ProjectAccountRowListResponseV1Schema = createAnswerReadSchema(lazyDefinition(() => z.union([
    z.strictObject({ status: z.literal('listed'), rows: z.array(ProjectAccountRowStoredReadV1Schema), coverage: z.literal('complete') }), ProjectAccountRowFailureV1Schema,
])));
export type ProjectAccountRowListResponseV1 = z.infer<typeof ProjectAccountRowListResponseV1Schema>;
export const ProjectAccountRowMutationResponseV1Schema = createAnswerReadSchema(lazyDefinition(() => z.union([
    z.strictObject({ status: z.literal('updated'), rows: z.array(ProjectAccountRowV1Schema), cursor: RevisionSchema }), ProjectAccountRowFailureV1Schema,
])));
export type ProjectAccountRowMutationResponseV1 = z.infer<typeof ProjectAccountRowMutationResponseV1Schema>;
export const ProjectAccountRowChangeHintV1Schema = lazyDefinition(() => z.strictObject({
    projectAccountRow: z.literal(true), key: exactAnswerPart(ProjectAccountRowKeyV1Schema), revision: RevisionSchema,
}));

const projectAccountRowChangeHintAnswer = answerReader(ProjectAccountRowChangeHintV1Schema);

/** Advisory metadata can evolve independently of the exact Account row address. */
export function readProjectAccountRowChangeHintV1(change: Readonly<{ kind: string; entityId: string; hint?: unknown }>) {
    if (change.kind !== 'account' || !change.entityId.startsWith(PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1)) return null;
    const hint = change.hint;
    // A Project row cannot also carry an Account settings change.
    if (hint !== null && typeof hint === 'object' && 'settingsVersion' in hint) return null;
    const parsed = projectAccountRowChangeHintAnswer.safeParse(hint);
    if (!parsed.success) return null;
    try {
        return formatProjectAccountRowPhysicalKeyV1(parsed.data.key) === change.entityId ? parsed.data : null;
    } catch (error) {
        if (error instanceof URIError) return null;
        throw error;
    }
}
