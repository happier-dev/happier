import { InternalTaskBaseUnavailableV1Schema, InternalTaskStartAdmissionV1Schema } from '../todos/todoStartV1.js';
import { WORKSPACE_FILE_UNSUPPORTED } from '../workspaces/manifestSchema.js';
import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { SCM_OPERATION_ERROR_CODES } from '../scm/operationError.js';
import { preservedBoundedNfcString } from '../strings/preservedBoundedNfcString.js';
import { WorkflowAuthoredProducerRefSchema, WorkflowAuthoredResultReferenceSchema } from './workflowReferenceV1.js';
import { MachinePoolSelectionOriginV1Schema } from '../machines/pools/selectionOriginV1.js';
import { SessionPlacementSelectionV1Schema, SessionPresetPlacementV1Schema, SessionProjectFilesSourceV1Schema, SessionProjectFilesV1Schema } from '../sessions/creation/sessionPlacementSelectionV1.js';

/**
 * Authored workspace **selection** for a workflow definition (SPACE §3.2).
 *
 * This module owns only the authored half of the workspace contract — what the
 * user chose in the editor and what round-trips through a saved definition. The
 * resolved descriptor (machine, exact directory, checkout root, materialization
 * correspondence) and its unavailable/conflict outcomes are runtime
 * materialization facts owned by the workspace resolution adapter, and are
 * deliberately not declared here: a definition must never carry a resolved
 * absolute path as if it were authored content.
 *
 * Selection meanings, all resolved at materialization time:
 *
 * - `inherit` resolves the stable workflow default, never the last-finishing
 *   sibling or a previous iteration.
 * - `project_checkout` resolves the originally selected project directory. That
 *   directory may itself already be a linked worktree; "project folder" does
 *   not mean branch `main`.
 * - `from_step` resolves the named producer invocation's recorded exact
 *   directory, including its dirty, staged and untracked state. No Git
 *   operation is implied.
 * - `new_worktree` creates a checkout from the source's **committed** state at
 *   materialization. Staged, uncommitted and untracked changes stay at the
 *   source.
 */

export const WorkflowWorktreeSourceSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  /** Committed HEAD captured during workflow initialization, before the first agent can mutate the project. */
  z.strictObject({ kind: z.literal('original') }),
  /** Committed HEAD of the resolved workflow default at this invocation's materialization. */
  z.strictObject({ kind: z.literal('workflow') }),
  /** Committed HEAD of the named producer's workspace at this invocation's materialization. */
  z.strictObject({ kind: z.literal('step'), producer: WorkflowAuthoredProducerRefSchema }),
]));
export type WorkflowWorktreeSource = z.infer<typeof WorkflowWorktreeSourceSchema>;

export const WorkflowWorkspaceSelectionSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('inherit') }),
  z.strictObject({ kind: z.literal('project_checkout') }),
  z.strictObject({ kind: z.literal('from_step'), producer: WorkflowAuthoredProducerRefSchema }),
  z.strictObject({ kind: z.literal('new_worktree'), source: WorkflowWorktreeSourceSchema,
    displayName: z.optional(z.string().check(z.trim(), z.minLength(1))),
    baseRef: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1)))),
    /** An absent optional result uses the ordinary configured base. A present result must be a committed revision. */
    baseRevision: z.optional(WorkflowAuthoredResultReferenceSchema),
    /** The native Task read or Job list that admitted this work. */
    taskStart: z.optional(WorkflowAuthoredProducerRefSchema),
  }),
]));
export type WorkflowWorkspaceSelection = z.infer<typeof WorkflowWorkspaceSelectionSchema>;

const WorkflowWorkspacePathSchema = lazyZodSchema(() => z.string().check(z.minLength(1)));
/** A terminal Workflow result may publish the committed revision for a replay on another computer. */
export const WORKFLOW_CONTINUATION_REVISION_RESULT_V1 = 'continuationRevision';
/** An authored terminal Action can carry its report alongside its typed result. Settlement replaces the report with display text. */
export const WORKFLOW_FINAL_REPORT_RESULT_V1 = 'returnedReport';

/** Text shown for legacy results and for the report inside a settled JSON result. */
export function readWorkflowReturnedResultTextV1(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const report: unknown = Object.getOwnPropertyDescriptor(value, WORKFLOW_FINAL_REPORT_RESULT_V1)?.value;
  return typeof report === 'string' ? report : null;
}

export const WorkflowCommittedRevisionV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[0-9a-f]{40,64}$/)));

/**
 * Host-selected project facts carried at Workflow admission. Saved and inline
 * definitions never contain this machine-local target, so they remain
 * portable. The target daemon expands it into the accepted descriptor below
 * before any workflow filesystem or agent effect.
 */
export const WorkflowProjectTargetV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: preservedBoundedNfcString(191, 'Workflow Machine ids'),
  directory: WorkflowWorkspacePathSchema,
  workspaceRefId: zMini.optional(preservedBoundedNfcString(191, 'Workspace ids')),
  sessionPlacement: z.optional(SessionPlacementSelectionV1Schema),
}));
export type WorkflowProjectTargetV1 = z.infer<typeof WorkflowProjectTargetV1Schema>;

/** A Workflow check with invocation placement starts from the invoking Machine's home. */
export const WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 = '~';

/** Nobody chose a folder, so a clone that would take the chosen folder's repository has none to take. */
export function withoutUnchosenWorkflowCloneV1(target: WorkflowProjectTargetV1): WorkflowProjectTargetV1 {
  const placement = target.sessionPlacement;
  if (!placement || placement.kind === 'in_place' || placement.projectFilesSource
    || placement.projectFiles?.kind !== 'git_clone' || placement.projectFiles.source) return target;
  return { ...target, sessionPlacement: { ...placement, projectFiles: { kind: 'none' } } };
}

/**
 * Where a trigger set or a Run started by hand runs: a Machine's Project, or only a saved cloud computer. That computer is made for the Run and
 * works in its own home folder, so a person without any computer of their own has no Machine to name here.
 */
export const WorkflowTriggerProjectV1Schema = lazyZodSchema(() => z.union([
  WorkflowProjectTargetV1Schema,
  z.strictObject({
    machineId: z.optional(z.never()), workspaceRefId: z.optional(z.never()),
    directory: z.literal(WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1),
    sessionPlacement: SessionPresetPlacementV1Schema,
  }),
]));
export type WorkflowTriggerProjectV1 = z.infer<typeof WorkflowTriggerProjectV1Schema>;

/** Saved Machine placement chooses the Run host before its workspace is admitted. */
export function resolveWorkflowProjectTargetMachineV1(project: WorkflowProjectTargetV1): WorkflowProjectTargetV1;
export function resolveWorkflowProjectTargetMachineV1(project: WorkflowTriggerProjectV1): WorkflowTriggerProjectV1;
export function resolveWorkflowProjectTargetMachineV1(project: WorkflowRunsOnTargetV1): WorkflowRunsOnTargetV1;
export function resolveWorkflowProjectTargetMachineV1(project: WorkflowRunsOnTargetV1): WorkflowRunsOnTargetV1 {
  const selected = project.sessionPlacement;
  if (selected?.kind !== 'machine' || selected.target.machineId === project.machineId) return project;
  const { workspaceRefId: _previousMachineWorkspace, ...intent } = project;
  return { ...intent, sessionPlacement: selected, machineId: selected.target.machineId };
}

/** A Machine Pool and the files its computer gets. The Pool picks a computer when the Run starts. */
export const WorkflowPoolPlacementV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('pool'),
  homeId: SessionPresetPlacementV1Schema.shape.homeId,
  poolId: MachinePoolSelectionOriginV1Schema.shape.poolId,
  projectFiles: z.optional(SessionProjectFilesV1Schema),
  projectFilesSource: z.optional(SessionProjectFilesSourceV1Schema),
}));
export type WorkflowPoolPlacementV1 = z.infer<typeof WorkflowPoolPlacementV1Schema>;

/** A start-time choice for fresh Sessions. The Run itself keeps its own workspace. */
export const WorkflowNewSessionPlacementV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pool'), homeId: WorkflowPoolPlacementV1Schema.shape.homeId,
    poolId: WorkflowPoolPlacementV1Schema.shape.poolId }),
]));
export type WorkflowNewSessionPlacementV1 = z.infer<typeof WorkflowNewSessionPlacementV1Schema>;

/**
 * What a person picks for "Runs on", for a Run now or for a trigger set: a Machine, a saved cloud computer, or a Machine Pool that the existing Pool
 * placement owner (`machines.pools.resolve`) resolves once, when the Run starts, to one computer or a new one.
 * This is the Run's default workspace. Fresh Session placement is a separate choice.
 */
export const WorkflowRunsOnTargetV1Schema = lazyZodSchema(() => z.union([
  WorkflowTriggerProjectV1Schema,
  z.strictObject({
    machineId: z.optional(z.never()), workspaceRefId: z.optional(z.never()),
    directory: z.literal(WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1),
    sessionPlacement: WorkflowPoolPlacementV1Schema,
  }),
]));
export type WorkflowRunsOnTargetV1 = z.infer<typeof WorkflowRunsOnTargetV1Schema>;

/** Where a Run works on the exact computer its Pool gave it, with the files the placement brings. */
export function placeWorkflowPoolRunV1(target: Readonly<{ serverId: string; machineId: string }>,
  { projectFiles, projectFilesSource }: Pick<WorkflowPoolPlacementV1, 'projectFiles' | 'projectFilesSource'>): WorkflowProjectTargetV1 {
  return { machineId: target.machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1,
    ...(projectFiles || projectFilesSource ? { sessionPlacement: { kind: 'machine', target: { serverId: target.serverId, machineId: target.machineId },
      ...(projectFiles ? { projectFiles } : {}),
      ...(projectFilesSource ? { projectFilesSource } : {}) } } : {}) };
}

export const WorkflowResolvedInvocationRefV1Schema = lazyZodSchema(() => z.strictObject({
  producer: WorkflowAuthoredProducerRefSchema,
  invocationRecordId: preservedBoundedNfcString(191, 'Workflow invocation record ids'),
}));

export const WorkflowWorkspaceDescriptorV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: preservedBoundedNfcString(191, 'Workflow Machine ids'),
  directory: WorkflowWorkspacePathSchema,
  checkoutRootPath: WorkflowWorkspacePathSchema,
  workspaceRefId: zMini.optional(preservedBoundedNfcString(191, 'Workspace ids')),
  sourceInvocation: z.optional(WorkflowResolvedInvocationRefV1Schema),
  checkout: z.optional(z.strictObject({
    kind: z.literal('git_worktree'),
    branchName: z.string().check(z.minLength(1)),
  })),
}));
export type WorkflowWorkspaceDescriptorV1 = z.infer<typeof WorkflowWorkspaceDescriptorV1Schema>;

/** Immutable machine-local workspace facts sealed into the accepted Run. */
export const WorkflowAcceptedWorkspaceTargetV1Schema = lazyZodSchema(() => z.strictObject({
  project: WorkflowWorkspaceDescriptorV1Schema,
  newSessionPlacement: z.optional(WorkflowNewSessionPlacementV1Schema),
  sessionPlacement: z.optional(SessionPlacementSelectionV1Schema),
  /** Effective authored override or trusted private preset default, frozen at admission. */
  projectFiles: z.optional(SessionProjectFilesV1Schema),
  originalCommittedRevision: z.optional(WorkflowCommittedRevisionV1Schema),
  /** Exact pull request head admitted by the trigger coordinator. */
  expectedHeadSha: z.optional(WorkflowCommittedRevisionV1Schema),
}));
export type WorkflowAcceptedWorkspaceTargetV1 = z.infer<typeof WorkflowAcceptedWorkspaceTargetV1Schema>;
export const WORKFLOW_ENCRYPTED_REMOTE_SESSION_REQUIRES_OWN_LEAD_V1 = 'workflow_encrypted_remote_session_requires_own_lead';
export const WORKFLOW_API_TOKEN_REMOTE_SESSION_REQUIRES_LEAD_V1 = 'workflow_api_token_remote_session_requires_lead';

export const WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 = 'project_files_copy_unavailable';
export const WORKFLOW_PROJECT_FILES_COPY_SOURCE_OFFLINE_V1 = 'project_files_copy_source_offline';
export const WORKFLOW_PROJECT_FILES_COPY_SOURCE_UNREADABLE_V1 = 'project_files_copy_source_unreadable';

export const WORKFLOW_PROJECT_FILES_COPY_REFUSALS_V1 = [
  WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1,
  WORKFLOW_PROJECT_FILES_COPY_SOURCE_OFFLINE_V1,
  WORKFLOW_PROJECT_FILES_COPY_SOURCE_UNREADABLE_V1,
  'machines_unreachable',
  'machines_unreachable_no_relay',
] as const;
type WorkflowProjectFilesCopyRefusalV1 = typeof WORKFLOW_PROJECT_FILES_COPY_REFUSALS_V1[number];

export function isWorkflowProjectFilesCopyRefusalV1(code: string | undefined): code is WorkflowProjectFilesCopyRefusalV1 {
  return WORKFLOW_PROJECT_FILES_COPY_REFUSALS_V1.some(refusal => refusal === code);
}

export type WorkflowAcceptedWorkspaceTargetPreparation =
  | Readonly<{ ok: true; workspaceTarget: WorkflowAcceptedWorkspaceTargetV1 }>
  | Readonly<{ ok: false; code: 'workspace_unavailable' | 'workspace_conflict' | 'committed_revision_unavailable' | 'workflow_in_place_not_available' | 'agent_isolation_unavailable' | WorkflowProjectFilesCopyRefusalV1
    | 'automation_rearm_required' }>
  | Readonly<{ ok: false; code: typeof WORKSPACE_FILE_UNSUPPORTED; message?: string }>;

export const WorkflowWorkspaceCreationIntentV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('git_worktree'),
  sourceDirectory: WorkflowWorkspacePathSchema,
  baseRef: z.string().check(z.trim(), z.minLength(1)),
  displayName: z.string().check(z.minLength(1)),
  branchMode: z.literal('new'),
  taskStart: z.optional(InternalTaskStartAdmissionV1Schema),
}));
export type WorkflowWorkspaceCreationIntentV1 = z.infer<typeof WorkflowWorkspaceCreationIntentV1Schema>;

/** Ordinary Session creation tag shared by Workflow startup and recovery. */
export function readWorkflowStepSessionCreationKey(runId: string, invocationRecordId: string): string {
  return `workflow:${runId}:${invocationRecordId}`;
}

/** Private row-local workspace and fresh Session correspondence. */
export const WorkflowWorkspaceProgressV1Schema = lazyZodSchema(() => z.strictObject({
  creationIntent: z.optional(WorkflowWorkspaceCreationIntentV1Schema),
  descriptor: z.optional(WorkflowWorkspaceDescriptorV1Schema),
  sessionCreationKey: z.optional(z.string().check(z.minLength(1))),
}).check(z.refine((value) => value.descriptor !== undefined || (value.creationIntent !== undefined && value.sessionCreationKey === undefined), {
  message: 'Workspace progress requires creation intent or a resolved descriptor',
})));
export type WorkflowWorkspaceProgressV1 = z.infer<typeof WorkflowWorkspaceProgressV1Schema>;

/** Preserve the admitted folder while making a replacement's remote start distinct. */
export function rekeyWorkflowReplacementWorkspaceV1(
  workspace: WorkflowWorkspaceProgressV1 | undefined,
  leadMachineId: string | undefined,
  runId: string,
  recordId: string,
): WorkflowWorkspaceProgressV1 | undefined {
  if (!workspace?.sessionCreationKey || !workspace.descriptor || !leadMachineId
    || workspace.descriptor.machineId === leadMachineId) return workspace;
  return { ...workspace, sessionCreationKey: readWorkflowStepSessionCreationKey(runId, recordId) };
}

export const WorkflowWorkspaceResolutionV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), workspace: WorkflowWorkspaceDescriptorV1Schema }),
  z.strictObject({
    ok: z.literal(false),
    code: z.enum([
      'conversation_workspace_mismatch', 'source_workspace_unavailable',
      'committed_revision_unavailable', 'workspace_unavailable',
      'workspace_conflict', 'scm_unavailable',
      'git_selection_unavailable', 'unsupported',
      SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED, SCM_OPERATION_ERROR_CODES.REMOTE_NOT_FOUND,
      SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, SCM_OPERATION_ERROR_CODES.COMMAND_TIMEOUT,
      SCM_OPERATION_ERROR_CODES.COMMAND_OUTPUT_LIMIT_EXCEEDED, SCM_OPERATION_ERROR_CODES.COMMAND_OUTCOME_UNKNOWN,
    ]),
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.literal('task_base_unavailable'),
    refusal: z.strictObject({
      status: z.literal('refused'),
      reason: z.literal('task_base_unavailable'),
      baseUnavailable: InternalTaskBaseUnavailableV1Schema,
    }),
  }),
]));
export type WorkflowWorkspaceResolutionV1 = z.infer<typeof WorkflowWorkspaceResolutionV1Schema>;

/** The producer reference a workspace selection resolves, when it names one. */
export function readWorkflowWorkspaceProducerRef(
  selection: WorkflowWorkspaceSelection,
): z.infer<typeof WorkflowAuthoredProducerRefSchema> | null {
  if (selection.kind === 'from_step') return selection.producer;
  if (selection.kind === 'new_worktree' && selection.source.kind === 'step') return selection.source.producer;
  return null;
}
