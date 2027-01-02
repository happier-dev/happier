import { ScmCommitOidSchema } from '../scm/commitPublication.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import { preservedBoundedNfcString } from '../strings/preservedBoundedNfcString.js';
import { QualifiedProjectKeyV1Schema, WorkspaceAddressV1Schema, WorkspaceAddressV2Schema } from '../workspaces/workspaceRefV1.js';
import { WorkflowInputNameSchema } from './workflowReferenceV1.js';

export type WorkflowDefinitionRefV1 =
  | Readonly<{ kind: 'artifact'; artifactId: string }>
  | Readonly<{ kind: 'builtin'; id: string }>
  | Readonly<{ kind: 'plugin'; contribution: PluginContributionIdentityV1 }>
  | Readonly<{ kind: 'repo'; path: string }>;

export const WORKFLOW_REPOSITORY_DIRECTORY_V1 = '.happier/workflows' as const;
export const WorkflowDefinitionContentUnavailableReasonV1Schema = lazyZodSchema(() => z.enum([
  'invalid_header', 'revision_mismatch', 'missing_body', 'invalid_body', 'not_found', 'history_not_readable',
]));
export type WorkflowDefinitionContentUnavailableReasonV1 = z.infer<typeof WorkflowDefinitionContentUnavailableReasonV1Schema>;
/** Source refusals from reading and checking a repository Workflow before it starts. */
export const WORKFLOW_REPOSITORY_SOURCE_REFUSAL_CODES_V1 = ['source_unavailable', 'approval_required', 'invalid_input'] as const;
export type WorkflowRepositorySourceRefusalCodeV1 = typeof WORKFLOW_REPOSITORY_SOURCE_REFUSAL_CODES_V1[number];

export function isWorkflowRepositorySourceRefusalCodeV1(code: unknown): code is WorkflowRepositorySourceRefusalCodeV1 {
  return WORKFLOW_REPOSITORY_SOURCE_REFUSAL_CODES_V1.some(current => current === code);
}

export function workflowRepositoryFileNameV1(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

const REPOSITORY_REF_PREFIX = 'repo:';
/** A canonical cross-platform file name within the checkout's Workflow directory. */
const repositoryWorkflowPath = String.raw`\.happier/workflows/[^/\\:\x00-\x1f]+\.ya?ml$(?![\s\S])`;
export const WorkflowRepositoryPathV1Schema = lazyZodSchema(() => z.string().check(z.regex(new RegExp(`^${repositoryWorkflowPath}`, 'u'))));
export const WorkflowRepositoryRefV1Schema = lazyZodSchema(() => z.string().check(z.regex(new RegExp(`^${REPOSITORY_REF_PREFIX}${repositoryWorkflowPath}`, 'u'))));
export const WorkflowRepositoryDigestV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[0-9a-f]{64}$(?![\s\S])/u)));

export const WorkflowRepositorySourceLocationV1Schema = lazyZodSchema(() => z.strictObject({
  // Exact commit of the definition bytes, when selected by the trigger.
  commit: z.optional(ScmCommitOidSchema),
  // Null records detached HEAD. Absence preserves older or unavailable observations.
  branch: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  checkout: z.optional(z.strictObject({
    projectKey: QualifiedProjectKeyV1Schema.shape.projectKey,
    workspace: WorkspaceAddressV2Schema,
  })),
}));

/** The address a Run viewer needs to place a Suite result. It never includes a folder. */
export const WorkflowSuiteRepositorySourceV1Schema = lazyZodSchema(() => z.strictObject({
  branch: WorkflowRepositorySourceLocationV1Schema.shape.branch,
  checkout: z.strictObject({
    projectKey: QualifiedProjectKeyV1Schema.shape.projectKey,
    workspace: z.pick(WorkspaceAddressV1Schema, { serverId: true, workspaceId: true }),
  }),
}));

const repositoryApprovingAccountId = preservedBoundedNfcString(191, 'Account ids');

export const WorkflowAcceptedRepositorySourceV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('repo'),
  workflow: WorkflowRepositoryRefV1Schema,
  digest: WorkflowRepositoryDigestV1Schema,
  /** The Account whose approval admitted these exact bytes and their frozen repository children. */
  versionApproval: z.optional(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('start'), accountId: repositoryApprovingAccountId, inputNames: z.optional(z.array(WorkflowInputNameSchema)) }),
    z.strictObject({ kind: z.literal('schedule'), accountId: repositoryApprovingAccountId }),
    z.strictObject({ kind: z.literal('pullRequest'), accountId: repositoryApprovingAccountId,
      eventInputNames: z.optional(z.array(WorkflowInputNameSchema)) }),
  ])),
  ...WorkflowRepositorySourceLocationV1Schema.shape,
}));
export type WorkflowAcceptedRepositorySourceV1 = z.infer<typeof WorkflowAcceptedRepositorySourceV1Schema>;

export function hasWorkflowPullRequestEventInputs(
  approval: WorkflowAcceptedRepositorySourceV1['versionApproval'],
  sealedEventValues: readonly unknown[] | undefined,
): boolean {
  return !!sealedEventValues?.length || (approval?.kind === 'pullRequest' && !!approval.eventInputNames?.length);
}

export const WorkflowListedRepositorySourceV1Schema = lazyZodSchema(() => z.strictObject({
  ...z.omit(WorkflowAcceptedRepositorySourceV1Schema, { kind: true, versionApproval: true }).shape,
  path: WorkflowRepositoryPathV1Schema,
}));

export function projectWorkflowListedRepositorySourceV1({ kind: _kind, versionApproval: _versionApproval, ...source }: WorkflowAcceptedRepositorySourceV1) {
  const ref = parseWorkflowDefinitionRefV1(source.workflow);
  if (ref?.kind === 'repo') return { ...source, path: ref.path };
}

const ArtifactIdSchema = lazyZodSchema(() => z.string().check(z.uuid()));
const BuiltinIdSchema = lazyZodSchema(() => z.string().check(z.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$(?![\s\S])/u)));

/** Routing identities are canonical, never trimmed or repaired. Catalog availability is separate. */
export function parseWorkflowDefinitionRefV1(value: unknown): WorkflowDefinitionRefV1 | null {
  if (typeof value !== 'string') return null;
  if (value.startsWith('builtin:')) {
    const parsed = BuiltinIdSchema.safeParse(value.slice('builtin:'.length));
    return parsed.success ? { kind: 'builtin', id: parsed.data } : null;
  }
  if (value.startsWith('plugin:')) {
    const contribution = parseQualifiedPluginContributionKey(value.slice('plugin:'.length));
    return contribution ? { kind: 'plugin', contribution } : null;
  }
  if (value.startsWith(REPOSITORY_REF_PREFIX)) {
    const parsed = WorkflowRepositoryRefV1Schema.safeParse(value);
    return parsed.success ? { kind: 'repo', path: parsed.data.slice(REPOSITORY_REF_PREFIX.length) } : null;
  }
  return ArtifactIdSchema.safeParse(value).success ? { kind: 'artifact', artifactId: value } : null;
}

export function formatWorkflowDefinitionRefV1(ref: WorkflowDefinitionRefV1): string {
  const value = ref.kind === 'artifact' ? ref.artifactId
    : ref.kind === 'builtin' ? `builtin:${ref.id}`
      : ref.kind === 'repo' ? `${REPOSITORY_REF_PREFIX}${ref.path}`
        : `plugin:${buildQualifiedPluginContributionKey(ref.contribution)}`;
  if (!parseWorkflowDefinitionRefV1(value)) throw new TypeError('Invalid Workflow reference');
  return value;
}

export const WorkflowDefinitionRefV1StringSchema = lazyZodSchema(() => z.string().check(z.refine((value) => parseWorkflowDefinitionRefV1(value) !== null, 'Invalid canonical Workflow reference')));
export const WorkflowAutomationDefinitionRefV1StringSchema = WorkflowDefinitionRefV1StringSchema;
export const PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1 = 'repository';
export const WorkflowAutomationDefinitionBindingV1StringSchema = lazyZodSchema(() =>
  z.union([z.literal(PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1), WorkflowAutomationDefinitionRefV1StringSchema]));

export const COMPOSER_MESSAGE_PURPOSE_V1 = 'composer-message';
export const COMPOSER_SESSION_START_PURPOSE_V1 = 'composer-session-start';
export const AUTOMATION_COMPOSER_PURPOSES_V1 = [COMPOSER_MESSAGE_PURPOSE_V1, COMPOSER_SESSION_START_PURPOSE_V1] as const;
export type AutomationComposerPurposeV1 = typeof AUTOMATION_COMPOSER_PURPOSES_V1[number];
export const AutomationComposerPurposeV1Schema = lazyZodSchema(() => z.enum(AUTOMATION_COMPOSER_PURPOSES_V1));

export function isAutomationComposerPurposeV1(value: unknown): value is AutomationComposerPurposeV1 {
  return AUTOMATION_COMPOSER_PURPOSES_V1.some(purpose => purpose === value);
}

export function automationComposerPurposeForTargetV1(kind: string): AutomationComposerPurposeV1 | undefined {
  if (kind === 'composerMessage') return COMPOSER_MESSAGE_PURPOSE_V1;
  if (kind === 'composerSessionStart') return COMPOSER_SESSION_START_PURPOSE_V1;
}

export const AutomationDefinitionStoredBindingV1StringSchema = lazyZodSchema(() =>
  z.union([WorkflowAutomationDefinitionBindingV1StringSchema, AutomationComposerPurposeV1Schema]));

export function isRepositoryWorkflowBindingV1(value: unknown): boolean {
  return value === PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1 || parseWorkflowDefinitionRefV1(value)?.kind === 'repo';
}

export function projectWorkflowAutomationDefinitionBindingV1(ref: string | null, mode: 'plain' | 'e2ee'): string | null {
  return mode === 'e2ee' && parseWorkflowDefinitionRefV1(ref)?.kind === 'repo' ? PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1 : ref;
}

export const WORKFLOW_REPOSITORY_SCHEDULE_REQUIRED_V1 = 'workflow_repository_schedule_required';
export const WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 = 'workflow_repository_checkout_required';
export const WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1 = 'workflow_repository_sign_in_required';
export type WorkflowDefinitionRefV1String = z.infer<typeof WorkflowDefinitionRefV1StringSchema>;
