import { ReviewRoundBindingV1Schema } from '../../reviews/reviewRoundAddressV1.js';
import { WorkspaceAddressV2Schema } from '../../workspaces/workspaceRefV1.js';
import {
  SessionStoredTranscriptRowV1Schema, SessionTranscriptPageCursorV1Schema,
} from '../../sessions/messages/sessionStoredMessageContent.js';
import { MachinePoolCapacityWaitV1Schema } from '../../machines/pools/capacityWaitV1.js';
import { ExecutionRunReviewProgressV1Schema } from '../../runtime/agentExecutionRunV1.js';
import { RunStartContentOmissionsV1Schema } from '../../sessions/messages/sessionCapabilityNoticeV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { createAnswerReadSchema, exactAnswerPart, optionalAnswerSection } from '../../json/storedReadSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionStartSignInLabelsV1Schema } from '../../sessions/creation/sessionStartSignInLabelsV1.js';
import { SessionUsageLimitRecoveryAuthSelectionV1Schema, SessionUsageLimitRecoveryV1Schema } from '../../sessions/state/valueSchemas/usageLimitRecovery.js';
import { ExternalActionRequesterInvocationBaseV1Schema as ExternalActionRequesterInvocationV1Schema } from '../../sessions/creation/externalActionRequesterInvocationBaseV1.js';
import { FOREIGN_PAGE_REFUSAL_CAUSE } from '../../actions/executor/foreignPageActionIds.js';
import { ApprovalProfileIdV1Schema } from '../../actions/approvalProfileIdV1.js';
import { FiniteCommandFailureDetailsV1Schema } from '../../actions/operations/finiteCommandFailureV1.js';
import { ActionFailureCauseV1Schema } from '../../actions/actionExecutionResult.js';
import { SessionStartFolderMissingDetailsSchema } from '../../sessions/creation/sessionCreationTargetPreparationV1.js';
import { HelperQuietReportDecisionV1Schema } from '../../teams/managedDefaults.js';
import { ExecutionRunPreparedInstructionsForSchema } from './runPrimitives.js';
import { ExecutionRunAttentionKindSchema, ExecutionRunPermissionRequestIdentitySchema, projectExecutionRunPermissionRequestWitness } from './runPrimitives.js';
import { ExecutionRunTransportErrorCodeSchema, ExecutionRunUsageV1Schema } from './runPrimitives.js';
export { ExecutionRunTransportErrorCodeSchema, type ExecutionRunTransportErrorCode } from './runPrimitives.js';

import { PluginSourceCustodyV1Schema } from '../../plugins/runtime/sourceCustody.js';
import { BackendTargetRefSchema } from '../../backends/targets/backendTargetRef.js';
import {
  ExecutionRunClassSchema,
  ExecutionRunDisplaySchema,
  ExecutionRunIntentSchema,
  ExecutionRunIoModeSchema,
  ExecutionRunLaunchOriginSchema,
  ExecutionRunResumeHandleSchema,
  ExecutionRunRetentionPolicySchema,
  ExecutionRunVoiceAgentIntentInputV1Schema,
  type ExecutionRunClass,
  type ExecutionRunDisplay,
  type ExecutionRunIntent,
  type ExecutionRunIoMode,
  type ExecutionRunLaunchOrigin,
  type ExecutionRunResumeHandle,
  type ExecutionRunRetentionPolicy,
} from './startRequest.js';
import {
  ExecutionRunListRequestSchema as ExecutionRunListRequestSchemaBase,
  ExecutionRunStatusSchema as ExecutionRunStatusSchemaBase,
  type ExecutionRunListRequest as ExecutionRunListRequestBase,
  type ExecutionRunStatus as ExecutionRunStatusBase,
} from './listRequest.js';
import { ExecutionRunTerminalStatusSchema } from './waitForTerminal.js';
import {
  ExecutionRunInteractionV1Schema,
  type ExecutionRunInteractionV1,
} from './executionRunInteractionV1.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { ResolvedMcpToolIdentityV1Schema } from '../../mcp/servers/tools/mcpToolIdentityV1.js';
import { ExecutionRunRequestedConfigurationSchema, ExecutionRunResolvedSelectionSchema } from './requestedConfiguration.js';
import {
  ExecutionRunLifecycleV1Schema,
  type ExecutionRunLifecycleV1,
} from './executionRunLifecycleV1.js';
import { OperationUpdateRequiredV1AnswerSchema, OperationUpdateRequiredV1Schema } from '../../compat/operationUpdateRequiredV1.js';
import { ExecutionRunOutputObservationSchema, ExecutionRunOutputRefV1Schema } from '../../reviews/reviewNarration.js';
import { ExecutionRunFollowOutputV1Schema } from '../../sessions/follow/sessionFollowInputV1.js';
import { ProviderAgentTargetKeySchema } from '../../providers/ids.js';
import { ProviderBoundModelRefSchema } from '../../providers/selection/v1.js';
import { ProviderErrorV1Schema } from '../../providers/errors.js';
import { MachineAvailabilityDiagnosticV1Schema } from '../../machines/machineAccessV1.js';
import { ReviewFindingsV2Schema } from '../../messages/structured/reviewFindingsV2.js';
import { InteractionTransientQuestionV1Schema } from '../../plugins/interactions/transientV1.js';
import { readSessionRuntimeIssueCode, SessionRuntimeIssueV1Schema } from '../../sessions/control/runtimeIssueV1.js';
import { projectSessionRuntimeIssueMetadataV1 } from '../../sessions/control/runtimeIssueMetadataV1.js';
import { SessionTeamCredentialBindingMutationRejectionV1Schema } from '../../teams/credentials/sessionBindingRejectionV1.js';
import { ActionInputIssueSchema } from '../../actions/executor/actionInputValidation.js';
import { ActionErrorClassV1Schema, type ActionErrorClassV1 } from '../../actions/actionErrorClassV1.js';
import { WorkflowTargetUnavailableReasonV1Schema } from '../../workflows/workflowTargetUnavailableReasonV1.js';
import { ExecutionRunPreflightFailureV1Schema } from './preflight.js';
import { ConnectedServicesDefaultUnavailableDetailsV1Schema, ConnectedServiceUxDiagnosticV1Schema, readConnectedServiceUxDiagnosticFromError } from '../../connect/connectedServiceUxDiagnostics.js';
import { ApiTokenGrantDenialReasonV1Schema } from '../../auth/apiTokenGrantDenialReasonV1.js';
import { AgentStartRefusalV1Schema } from '../../account/settings/admitAgentStartV1.js';
import { readRoleLeftOutV1, RoleLeftOutV1Schema } from '../../prompts/roles/roleLeftOutV1.js';
import { CrewRowPresetUnavailableV1Schema } from '../../sessions/crews/crewArtifactV1.js';
import { AccountRoleOverridesUnavailableReasonV1Schema } from '../../prompts/roles/roleOverrideRecordV1.js';

/** A refusal offers choices, never credential material or permission to use a route. */
export const ExecutionRunChildChoiceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), agentTargetKey: ProviderAgentTargetKeySchema,
  parentRouteCompatibility: z.enum(['incompatible', 'unverified']),
  parentModelSelection: z.nullable(ProviderBoundModelRefSchema),
  options: z.tuple([z.literal('agentDefault'), z.literal('explicitModel')]),
}));
export type ExecutionRunChildChoiceV1 = z.infer<typeof ExecutionRunChildChoiceV1Schema>;
export function projectExecutionRunChildChoiceV1(input: Readonly<{
  agentTargetKey: string; parentModelSelection?: z.infer<typeof ProviderBoundModelRefSchema> | null;
  parentRouteCompatibility?: 'incompatible' | 'unverified';
}>): ExecutionRunChildChoiceV1 {
  return ExecutionRunChildChoiceV1Schema.parse({ v: 1, agentTargetKey: input.agentTargetKey,
    parentModelSelection: input.parentModelSelection ?? null, parentRouteCompatibility: input.parentRouteCompatibility ?? 'incompatible',
    options: ['agentDefault', 'explicitModel'] });
}

export const ExecutionRunStartRunCreationSchema = lazyZodSchema(() => z.enum(['noRunCreated', 'outcomeUnknown']));
export type ExecutionRunStartRunCreation = z.infer<typeof ExecutionRunStartRunCreationSchema>;

const ExecutionRunStartLocalityPhaseSchema = lazyZodSchema(() =>
  z.enum(['target_machine_locality', 'target_session_locality']));

export type ExecutionRunStartLocalityPhase = z.infer<typeof ExecutionRunStartLocalityPhaseSchema>;

const ExecutionRunStartRefusalV1Schema = lazyZodSchema(() => z.strictObject({
  code: WorkflowTargetUnavailableReasonV1Schema,
  phase: z.literal('agent_start_context'),
}));

const ExecutionRunStartFailureEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  runCreation: ExecutionRunStartRunCreationSchema,
  errorClass: z.optional(ActionErrorClassV1Schema),
  refusal: z.optional(ExecutionRunStartRefusalV1Schema),
}));

// Run-start failures forward repair facts, never prose from an arbitrary rejected input.
export const ExecutionRunContextRefusalReasonSchema = lazyZodSchema(() =>
  z.enum(['seed_budget_too_small', 'summary_refused', 'unavailable']));

const ExecutionRunRefusalReasonSchema = lazyZodSchema(() => z.union([
  ExecutionRunContextRefusalReasonSchema, SessionTeamCredentialBindingMutationRejectionV1Schema.shape.reason,
  AccountRoleOverridesUnavailableReasonV1Schema,
]));

const ExecutionRunStartTargetUnavailableReasonSchema = lazyZodSchema(() => z.enum([
  'agent_contribution_unavailable',
  'local_account_admission_unavailable',
  'direct_machine_transport_unavailable',
  'permission_request_store_unsupported',
  'workflow_observation_sink_unsupported',
  'local_session_rpc_unavailable',
  'session_transport_resolution_failed',
  'direct_machine_mismatch',
  'admitted_machine_mismatch',
  'session_resume_failed',
]));
export type ExecutionRunStartTargetUnavailableReason = z.infer<typeof ExecutionRunStartTargetUnavailableReasonSchema>;

const ExecutionRunStartFailureReasonSchema = lazyZodSchema(() => z.union([
  ExecutionRunRefusalReasonSchema, ExecutionRunStartTargetUnavailableReasonSchema, ApiTokenGrantDenialReasonV1Schema,
]));

const ExecutionRunStartDetailsReasonSchema = lazyZodSchema(() => z.union([
  ExecutionRunStartFailureReasonSchema, CrewRowPresetUnavailableV1Schema.shape.reason,
]));

const ExecutionRunStartRefusalCauseSchema = lazyZodSchema(() => z.literal(FOREIGN_PAGE_REFUSAL_CAUSE));

const ExecutionRunStartInputIssuesSchema = lazyZodSchema(() => z.array(z.omit(ActionInputIssueSchema, { message: true })));

/**
 * Strict, versioned evidence emitted by the execution-run start owner. A caller
 * may consider a fresh attempt only after `noRunCreated` and its own durable
 * policy authorizes one; absent, malformed, or contradictory evidence must be
 * treated as `outcomeUnknown`.
 */
export const ExecutionRunStartFailureDetailsV1Schema: z.ZodMiniObject<{
    executionRunStart: typeof ExecutionRunStartFailureEvidenceV1Schema;
    phase: z.ZodMiniOptional<typeof ExecutionRunStartLocalityPhaseSchema>;
    agentStartRefusal: z.ZodMiniOptional<typeof AgentStartRefusalV1Schema>;
    executionRunPreflight: z.ZodMiniOptional<typeof ExecutionRunPreflightFailureV1Schema>;
    updateRequired: z.ZodMiniOptional<typeof OperationUpdateRequiredV1Schema>;
    machineAvailability: z.ZodMiniOptional<typeof MachineAvailabilityDiagnosticV1Schema>;
    machinePoolCapacityWait: z.ZodMiniOptional<typeof MachinePoolCapacityWaitV1Schema>;
    childChoice: z.ZodMiniOptional<typeof ExecutionRunChildChoiceV1Schema>;
    providerError: z.ZodMiniOptional<typeof ProviderErrorV1Schema>;
    uxDiagnostic: z.ZodMiniOptional<typeof ConnectedServiceUxDiagnosticV1Schema>;
    issues: z.ZodMiniOptional<typeof ExecutionRunStartInputIssuesSchema>;
    cause: z.ZodMiniOptional<typeof ExecutionRunStartRefusalCauseSchema>;
    code: z.ZodMiniOptional<typeof CrewRowPresetUnavailableV1Schema.shape.code>;
    reason: z.ZodMiniOptional<typeof ExecutionRunStartDetailsReasonSchema>;
    presetId: z.ZodMiniOptional<typeof CrewRowPresetUnavailableV1Schema.shape.presetId>;
    presetName: z.ZodMiniOptional<typeof CrewRowPresetUnavailableV1Schema.shape.presetName>;
    roleLeftOut: z.ZodMiniOptional<typeof RoleLeftOutV1Schema>;
    missing: z.ZodMiniOptional<typeof SessionStartFolderMissingDetailsSchema.shape.missing>;
    directory: typeof SessionStartFolderMissingDetailsSchema.shape.directory;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  executionRunStart: ExecutionRunStartFailureEvidenceV1Schema,
  phase: z.optional(ExecutionRunStartLocalityPhaseSchema),
  agentStartRefusal: z.optional(AgentStartRefusalV1Schema),
  executionRunPreflight: z.optional(ExecutionRunPreflightFailureV1Schema),
  updateRequired: z.optional(OperationUpdateRequiredV1Schema),
  machineAvailability: z.optional(MachineAvailabilityDiagnosticV1Schema),
  machinePoolCapacityWait: z.optional(MachinePoolCapacityWaitV1Schema),
  childChoice: z.optional(ExecutionRunChildChoiceV1Schema),
  providerError: z.optional(ProviderErrorV1Schema),
  uxDiagnostic: z.optional(ConnectedServiceUxDiagnosticV1Schema),
  issues: z.optional(ExecutionRunStartInputIssuesSchema),
  cause: z.optional(ExecutionRunStartRefusalCauseSchema),
  code: z.optional(CrewRowPresetUnavailableV1Schema.shape.code),
  reason: z.optional(ExecutionRunStartDetailsReasonSchema),
  presetId: z.optional(CrewRowPresetUnavailableV1Schema.shape.presetId),
  presetName: z.optional(CrewRowPresetUnavailableV1Schema.shape.presetName),
  roleLeftOut: z.optional(RoleLeftOutV1Schema),
  missing: z.optional(SessionStartFolderMissingDetailsSchema.shape.missing),
  directory: SessionStartFolderMissingDetailsSchema.shape.directory,
}));
export type ExecutionRunStartFailureDetailsV1 = z.infer<typeof ExecutionRunStartFailureDetailsV1Schema>;

export function readExecutionRunStartRunCreation(details: unknown): ExecutionRunStartRunCreation {
  const evidence = details && typeof details === 'object' && !Array.isArray(details)
    ? (details as Record<string, unknown>).executionRunStart
    : undefined;
  const parsed = ExecutionRunStartFailureEvidenceV1Schema.safeParse(evidence);
  // The Home answers with the Machine's availability only when it dispatched nothing there.
  if (evidence === undefined && MachineAvailabilityDiagnosticV1Schema.safeParse(details).success) return 'noRunCreated';
  return parsed.success ? parsed.data.runCreation : 'outcomeUnknown';
}

/** A Voice runtime's settled startup refusal, even if its failed Run was retained. */
export const VOICE_RUNTIME_START_REFUSAL_PHASE = 'voice.runtime_start_refusal';

export function withExecutionRunStartFailureDetails(
  details: unknown,
  runCreation: ExecutionRunStartRunCreation,
  errorClass?: ActionErrorClassV1,
): ExecutionRunStartFailureDetailsV1 {
  const evidence = details && typeof details === 'object' && 'executionRunStart' in details
    ? details.executionRunStart : undefined;
  const phase = ExecutionRunStartLocalityPhaseSchema.safeParse(details && typeof details === 'object'
    && 'phase' in details ? details.phase : undefined);
  const agentStartRefusal = AgentStartRefusalV1Schema.safeParse(details && typeof details === 'object'
    && 'agentStartRefusal' in details ? details.agentStartRefusal : details);
  const parsedClass = ActionErrorClassV1Schema.safeParse(errorClass ?? (
    evidence && typeof evidence === 'object' && 'errorClass' in evidence ? evidence.errorClass : undefined));
  const refusal = ExecutionRunStartRefusalV1Schema.safeParse((evidence && typeof evidence === 'object'
    && 'refusal' in evidence ? evidence.refusal : undefined)
    ?? (details && typeof details === 'object' && 'code' in details && details.code === 'target_unavailable'
      && 'reason' in details ? { code: details.reason, phase: 'agent_start_context' } : undefined));
  const updateRequired = details && typeof details === 'object' && !Array.isArray(details)
    ? OperationUpdateRequiredV1AnswerSchema.safeParse(
        (details as Readonly<Record<string, unknown>>).updateRequired,
      )
    : null;
  const machineAvailability = MachineAvailabilityDiagnosticV1Schema.safeParse(details && typeof details === 'object'
    && 'machineAvailability' in details ? details.machineAvailability : details);
  const poolWait = MachinePoolCapacityWaitV1Schema.safeParse(details && typeof details === 'object'
    && 'machinePoolCapacityWait' in details ? details.machinePoolCapacityWait : undefined);
  const childChoice = ExecutionRunChildChoiceV1Schema.safeParse(details && typeof details === 'object'
    && 'childChoice' in details ? details.childChoice : undefined);
  const providerError = ProviderErrorV1Schema.safeParse(details && typeof details === 'object'
    && 'providerError' in details ? details.providerError : undefined);
  const issues = ExecutionRunStartInputIssuesSchema.safeParse(details && typeof details === 'object'
    && 'issues' in details ? details.issues : undefined);
  const preflight = ExecutionRunPreflightFailureV1Schema.safeParse(details && typeof details === 'object'
    && 'executionRunPreflight' in details ? details.executionRunPreflight : undefined);
  const cause = ExecutionRunStartRefusalCauseSchema.safeParse(details && typeof details === 'object'
    && 'cause' in details ? details.cause : undefined);
  const uxDiagnostic = readConnectedServiceUxDiagnosticFromError(details);
  const crewRowPreset = CrewRowPresetUnavailableV1Schema.safeParse(details).data;
  const roleLeftOut = readRoleLeftOutV1(details);
  const missingFolder = SessionStartFolderMissingDetailsSchema.safeParse(details);
  const reason = ExecutionRunStartFailureReasonSchema.safeParse(details && typeof details === 'object'
    && 'reason' in details ? details.reason : undefined);
  return {
    executionRunStart: { v: 1, runCreation, ...(parsedClass.success ? { errorClass: parsedClass.data } : {}),
      ...(refusal.success ? { refusal: refusal.data } : {}) },
    ...(phase.success ? { phase: phase.data } : {}),
    ...(agentStartRefusal.success ? { agentStartRefusal: agentStartRefusal.data } : {}),
    ...(updateRequired?.success ? { updateRequired: updateRequired.data } : {}),
    ...(machineAvailability.success ? { machineAvailability: machineAvailability.data } : {}),
    ...(poolWait.success ? { machinePoolCapacityWait: poolWait.data } : {}),
    ...(childChoice.success ? { childChoice: childChoice.data } : {}),
    ...(providerError.success ? { providerError: providerError.data } : {}),
    ...(issues.success ? { issues: issues.data } : {}),
    ...(preflight.success ? { executionRunPreflight: preflight.data } : {}),
    ...(cause.success ? { cause: cause.data } : {}),
    ...(uxDiagnostic ? { uxDiagnostic } : {}),
    ...(roleLeftOut ? { roleLeftOut } : {}),
    ...(missingFolder.success ? missingFolder.data : {}),
    ...(crewRowPreset ?? (reason.success ? { reason: reason.data } : {})),
  };
}

/** The caller's current route cannot reach the Machine that hosts the shared Session. */
export function refuseSharedSessionRunStartV1() {
  return {
    ok: false as const, errorCode: 'execution_run_not_allowed',
    error: "This Run can't be started from here, because the shared Session runs on its owner's computer. Start the Run from the Session in Happier.",
    details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
  };
}

export const ExecutionRunStatusSchema = ExecutionRunStatusSchemaBase;
export type ExecutionRunStatus = ExecutionRunStatusBase;
export const ExecutionRunListRequestSchema: typeof ExecutionRunListRequestSchemaBase = ExecutionRunListRequestSchemaBase;
export type ExecutionRunListRequest = ExecutionRunListRequestBase;

/** The turn ended on a tool Happier refused, without an answer; `refusedTool` names it. */
export const EXECUTION_RUN_TOOL_REFUSED = 'execution_run_tool_refused';
/** The Run's Agent is one the person set up, and its computer can't open their Agent settings. */
export const EXECUTION_RUN_OWN_AGENT_UNAVAILABLE = 'own_agent_unavailable_on_machine';

export const ExecutionRunRefusedToolSchema = lazyZodSchema(() => z.looseObject({
  name: z.string().check(z.minLength(1)),
  /** The Run may only read, so every other tool like it is refused too. */
  readOnly: z.boolean(),
  reasonCode: z.optional(z.string()),
}));
export type ExecutionRunRefusedTool = z.infer<typeof ExecutionRunRefusedToolSchema>;

export const ExecutionRunErrorSchema: z.ZodMiniObject<{
    code: z.ZodMiniString<string>;
    message: z.ZodMiniOptional<z.ZodMiniString<string>>;
    inputDispatch: z.ZodMiniOptional<z.ZodMiniLiteral<"not_attempted">>;
    details: z.ZodMiniOptional<z.ZodMiniObject<{
        reason: typeof ExecutionRunRefusalReasonSchema;
    }, z.core.$strict>>;
    runtimeIssueV1: z.ZodMiniOptional<typeof SessionRuntimeIssueV1Schema>;
    uxDiagnostic: z.ZodMiniOptional<typeof ConnectedServiceUxDiagnosticV1Schema>;
    providerError: z.ZodMiniOptional<typeof ProviderErrorV1Schema>;
    failureCause: z.ZodMiniOptional<typeof ActionFailureCauseV1Schema>;
    refusedTool: z.ZodMiniOptional<typeof ExecutionRunRefusedToolSchema>;
    finiteCommandFailure: z.ZodMiniOptional<typeof FiniteCommandFailureDetailsV1Schema>;
    poolName: z.ZodMiniOptional<z.ZodMiniString<string>>;
}, z.core.$loose> = lazyZodSchema(() => z.looseObject({
  code: z.string().check(z.minLength(1)),
  message: z.optional(z.string()),
  /** Present only when the Run owner knows it never dispatched the initial input. */
  inputDispatch: z.optional(z.literal('not_attempted')),
  details: z.optional(z.strictObject({ reason: ExecutionRunRefusalReasonSchema })),
  runtimeIssueV1: z.optional(SessionRuntimeIssueV1Schema),
  uxDiagnostic: z.optional(ConnectedServiceUxDiagnosticV1Schema),
  providerError: z.optional(ProviderErrorV1Schema),
  failureCause: z.optional(ActionFailureCauseV1Schema),
  refusedTool: z.optional(ExecutionRunRefusedToolSchema),
  finiteCommandFailure: z.optional(FiniteCommandFailureDetailsV1Schema),
  poolName: z.optional(z.string()),
}));
export type ExecutionRunError = z.infer<typeof ExecutionRunErrorSchema>;

export const ExecutionRunTranscriptSchema = lazyZodSchema(() => z.looseObject({
  persistenceMode: z.enum(['ephemeral', 'persistent']),
  epoch: z.number().check(z.int(), z.minimum(0)),
}));
export type ExecutionRunTranscript = z.infer<typeof ExecutionRunTranscriptSchema>;

/** Native acceptance and terminal evidence for one retained runtime turn. */
export const ExecutionRunTurnResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), value: z.string() }),
  z.strictObject({ kind: z.literal('json'), value: StrictJsonValueSchema }),
  z.strictObject({ kind: z.literal('decision'), value: z.string() }),
]));
export type ExecutionRunTurnResultV1 = z.infer<typeof ExecutionRunTurnResultV1Schema>;

const executionRunInputTurnWitnessFields = () => ({
  turnId: z.string().check(z.minLength(1)),
  // An Agent-started turn has no originating message.
  inputIds: z.array(z.string().check(z.minLength(1))),
  state: z.enum(['active', 'completed', 'failed', 'cancelled']),
});

export const ExecutionRunInputTurnV1Schema = lazyZodSchema(() => z.strictObject({
  ...executionRunInputTurnWitnessFields(),
  /** The host accepted a person’s Stop for this exact cancelled turn. */
  stoppedByPerson: z.optional(z.literal(true)),
  /** Number of admitted Workflow images verified by the provider for this exact input. */
  consumedWorkflowImageCount: z.optional(z.number().check(z.int(), z.positive())),
  result: z.optional(ExecutionRunTurnResultV1Schema),
  error: z.optional(ExecutionRunErrorSchema),
}));
export type ExecutionRunInputTurnV1 = z.infer<typeof ExecutionRunInputTurnV1Schema>;

const ExecutionRunInputTurnsV1Schema = lazyZodSchema(() => z.strictObject({
  occurrenceId: z.string().check(z.minLength(1)),
  current: z.optional(ExecutionRunInputTurnV1Schema),
  last: z.optional(ExecutionRunInputTurnV1Schema),
}));

export const ExecutionRunPermissionAttentionSchema = lazyZodSchema(() => z.strictObject({
  kind: ExecutionRunAttentionKindSchema,
  requestIds: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
  // These identities and native choices are used to answer the actual permission request.
  requests: z.optional(z.array(exactAnswerPart(ExecutionRunPermissionRequestIdentitySchema)).check(z.minLength(1))),
  /** When both kinds are pending, the primary kind is permission_required. */
  questionRequestIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
}).check(z.refine(value => value.questionRequestIds === undefined || (value.kind === 'permission_required'
  && new Set(value.questionRequestIds).size === value.questionRequestIds.length
  && value.questionRequestIds.length < value.requestIds.length
  && value.questionRequestIds.every(id => value.requestIds.includes(id))),
{ message: 'Mixed attention must identify its question subset' }), z.refine(value => value.requests === undefined || value.requests.length === value.requestIds.length
  && new Set(value.requestIds).size === value.requestIds.length
  && new Set(value.requests.map(request => request.requestId)).size === value.requests.length
  && value.requests.every(request => value.requestIds.includes(request.requestId)), { message: 'Permission occurrence identities must match request ids' })));

/** Attention where the Home reads it in clear, also when an earlier computer sends more. */
const ExecutionRunAttentionWitnessSchema = lazyZodSchema(() => z.pipe(ExecutionRunPermissionAttentionSchema,
  z.transform(({ requests, ...attention }) => ({ ...attention,
    ...(requests ? { requests: requests.map(projectExecutionRunPermissionRequestWitness) } : {}) }))));

/** Attention without the request identities needed to answer the Run. */
export const ExecutionRunAttentionKindsSchema = lazyZodSchema(() => z.array(z.enum(['permission', 'user_action'])).check(z.maxLength(2)));

export function projectExecutionRunAttentionKinds(attention: z.infer<typeof ExecutionRunPermissionAttentionSchema> | undefined): z.infer<typeof ExecutionRunAttentionKindsSchema> | undefined {
  if (!attention) return undefined;
  if (attention.kind === 'user_action_required') return ['user_action'];
  return attention.questionRequestIds ? ['permission', 'user_action'] : ['permission'];
}
const ExecutionRunUsageLimitRecoverySchema = lazyZodSchema(() => z.strictObject({
  ...z.pick(SessionUsageLimitRecoveryV1Schema, { status: true, resetAtMs: true, nextCheckAtMs: true }).shape,
  reason: z.enum(['usage_limit', 'rate_limit', 'capacity', 'temporary_throttle']),
}));

export const ExecutionRunPublicStateSchema: z.ZodMiniObject<{
    runId: z.ZodMiniString<string>;
    resultRecipientSessionId: z.ZodMiniOptional<z.ZodMiniString<string>>;
    resultOutstanding: z.ZodMiniOptional<z.ZodMiniBoolean<boolean>>;
    resultReturnedAt: z.ZodMiniOptional<z.ZodMiniNumber<number>>;
    resultHostMachineId: z.ZodMiniOptional<z.ZodMiniString<string>>;
    originWorkflowRunId: z.ZodMiniOptional<z.ZodMiniString<string>>;
    workflowOwnsRunFailure: z.ZodMiniOptional<z.ZodMiniLiteral<true>>;
    startedByAccountId: z.ZodMiniOptional<z.ZodMiniString<string>>;
    callId: z.ZodMiniString<string>;
    sidechainId: z.ZodMiniString<string>;
    workspace: z.ZodMiniOptional<typeof WorkspaceAddressV2Schema>;
    intent: typeof ExecutionRunIntentSchema;
    backendTarget: typeof BackendTargetRefSchema;
    display: z.ZodMiniOptional<typeof ExecutionRunDisplaySchema>;
    launchOrigin: z.ZodMiniOptional<typeof ExecutionRunLaunchOriginSchema>;
    profileId: z.ZodMiniOptional<z.ZodMiniString<string>>;
    profileSourceCustody: z.ZodMiniOptional<typeof PluginSourceCustodyV1Schema>;
    requestedConfiguration: z.ZodMiniOptional<typeof ExecutionRunRequestedConfigurationSchema>;
    requestedSpeed: z.ZodMiniOptional<z.ZodMiniString<string>>;
    effectiveSpeed: z.ZodMiniOptional<z.ZodMiniString<string>>;
    resolvedSelection: z.ZodMiniOptional<typeof ExecutionRunResolvedSelectionSchema>;
    permissionMode: z.ZodMiniString<string>;
    approvalProfileId: z.ZodMiniOptional<z.ZodMiniNullable<typeof ApprovalProfileIdV1Schema>>;
    retentionPolicy: typeof ExecutionRunRetentionPolicySchema;
    promoted: z.ZodMiniOptional<z.ZodMiniBoolean<boolean>>;
    sideQuestionContextMode: z.ZodMiniOptional<z.ZodMiniEnum<{ "native_fork": "native_fork"; "replay": "replay"; "none": "none" }>>;
    sideQuestionEffectiveModelId: z.ZodMiniOptional<z.ZodMiniString<string>>;
    runClass: typeof ExecutionRunClassSchema;
    ioMode: typeof ExecutionRunIoModeSchema;
    status: typeof ExecutionRunStatusSchema;
    turnInFlight: z.ZodMiniOptional<z.ZodMiniBoolean<boolean>>;
    usageLimitRecovery: z.ZodMiniOptional<typeof ExecutionRunUsageLimitRecoverySchema>;
    inputTurns: z.ZodMiniOptional<typeof ExecutionRunInputTurnsV1Schema>;
    interaction: z.ZodMiniOptional<typeof ExecutionRunInteractionV1Schema>;
    attention: z.ZodMiniOptional<typeof ExecutionRunPermissionAttentionSchema>;
    waitingFor: z.ZodMiniOptional<z.ZodMiniEnum<{ "project_setup_answer": "project_setup_answer" }>>;
    lifecycle: z.ZodMiniOptional<typeof ExecutionRunLifecycleV1Schema>;
    reviewChoicesReceipt: z.ZodMiniOptional<ReturnType<typeof z.base64>>;
    reviewSavedWorkAvailable: z.ZodMiniOptional<z.ZodMiniLiteral<true>>;
    reviewRound: z.ZodMiniOptional<typeof ReviewRoundBindingV1Schema>;
    reviewProgress: z.ZodMiniOptional<typeof ExecutionRunReviewProgressV1Schema>;
    availableActionIds: z.ZodMiniOptional<z.ZodMiniArray<z.ZodMiniString<string>>>;
    resumeHandle: z.ZodMiniOptional<typeof ExecutionRunResumeHandleSchema>;
    transcript: z.ZodMiniOptional<typeof ExecutionRunTranscriptSchema>;
    voicePolicy: typeof ExecutionRunVoiceAgentIntentInputV1Schema.shape.voicePolicy;
    voiceImageDestination: z.ZodMiniOptional<z.ZodMiniString<string>>;
    startedAtMs: z.ZodMiniNumber<number>;
    finishedAtMs: z.ZodMiniOptional<z.ZodMiniNumber<number>>;
    error: z.ZodMiniOptional<typeof ExecutionRunErrorSchema>;
    connectedServicesDefaultWarning: z.ZodMiniOptional<typeof ConnectedServicesDefaultUnavailableDetailsV1Schema>;
    startContentOmissions: z.ZodMiniOptional<typeof RunStartContentOmissionsV1Schema>;
    signIn: z.ZodMiniOptional<typeof SessionStartSignInLabelsV1Schema>;
}, z.core.$loose> = lazyZodSchema(() => z.looseObject({
  runId: z.string().check(z.minLength(1)),
  /** Owner-only result delivery on Run reads. */
  resultRecipientSessionId: z.optional(z.string().check(z.minLength(1))),
  resultOutstanding: z.optional(z.boolean()),
  resultReturnedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  resultHostMachineId: z.optional(z.string().check(z.minLength(1))),
  /** Retained host launch provenance, never authored execution input. */
  originWorkflowRunId: z.optional(z.string().check(z.minLength(1))),
  workflowOwnsRunFailure: z.optional(z.literal(true)),
  startedByAccountId: z.optional(z.string().check(z.minLength(1))),
  callId: z.string().check(z.minLength(1)),
  sidechainId: z.string().check(z.minLength(1)),
  workspace: z.optional(WorkspaceAddressV2Schema),
  intent: ExecutionRunIntentSchema,
  backendTarget: BackendTargetRefSchema,
  display: z.optional(ExecutionRunDisplaySchema),
  launchOrigin: z.optional(ExecutionRunLaunchOriginSchema),
  profileId: z.optional(z.string().check(z.minLength(1))),
  profileSourceCustody: z.optional(PluginSourceCustodyV1Schema),
  requestedConfiguration: z.optional(ExecutionRunRequestedConfigurationSchema),
  /** The speed the start asked for, such as standard or fast; not_set when it named none. Beside
   *  requestedConfiguration, because released readers refuse that one without a model or effort. */
  requestedSpeed: z.optional(z.string().check(z.minLength(1))),
  /** Latest inference speed reported for a turn of this Run. Missing when the runtime supplies no evidence. */
  effectiveSpeed: z.optional(z.string().check(z.minLength(1))),
  resolvedSelection: z.optional(ExecutionRunResolvedSelectionSchema),
  // Policy/class fields are required for client surfaces (e.g. to decide if send/resume controls apply).
  permissionMode: z.string().check(z.minLength(1)),
  approvalProfileId: z.optional(z.nullable(ApprovalProfileIdV1Schema)),
  retentionPolicy: ExecutionRunRetentionPolicySchema,
  promoted: z.optional(z.boolean()),
  /** Context actually opened for a side question after provider selection. */
  sideQuestionContextMode: z.optional(z.enum(['native_fork', 'replay', 'none'])),
  sideQuestionEffectiveModelId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  runClass: ExecutionRunClassSchema,
  ioMode: ExecutionRunIoModeSchema,
  status: ExecutionRunStatusSchema,
  turnInFlight: z.optional(z.boolean()),
  usageLimitRecovery: z.optional(ExecutionRunUsageLimitRecoverySchema),
  /** Current/last native turn only; reconstructed history never supplies this proof. */
  inputTurns: z.optional(ExecutionRunInputTurnsV1Schema),
  /**
   * Present only for a live run currently backed by the retained Agent Session
   * adapter. Its absence means read-only; clients must not infer interaction
   * from status, intent, run class, or Agent id.
   */
  interaction: z.optional(ExecutionRunInteractionV1Schema),
  /** Current permission-store evidence for this exact live Run occurrence. */
  attention: z.optional(ExecutionRunPermissionAttentionSchema),
  /** What holds a running Run before its Agent has started. The question itself stays with its operation. */
  waitingFor: z.optional(z.enum(['project_setup_answer'])),
  /** Canonical host lifecycle; clients must not infer recovery from status or resumeHandle. */
  lifecycle: z.optional(ExecutionRunLifecycleV1Schema),
  /** A settled finite reviewer has prepared work that may be retried in a new round. */
  reviewChoicesReceipt: z.optional(z.base64()),
  reviewSavedWorkAvailable: z.optional(z.literal(true)),
  reviewRound: z.optional(ReviewRoundBindingV1Schema),
  /** Latest native progress for the live Review. Carries counts only. */
  reviewProgress: z.optional(ExecutionRunReviewProgressV1Schema),
  availableActionIds: z.optional(z.array(z.string().check(z.minLength(1)))),
  resumeHandle: optionalAnswerSection(ExecutionRunResumeHandleSchema),
  transcript: z.optional(ExecutionRunTranscriptSchema),
  /** Retained admission policy; reconnecting clients must not replace it with current preferences. */
  voicePolicy: ExecutionRunVoiceAgentIntentInputV1Schema.shape.voicePolicy,
  voiceImageDestination: z.optional(z.string().check(z.minLength(1))),
  startedAtMs: z.number().check(z.int(), z.nonnegative()),
  finishedAtMs: z.optional(z.number().check(z.int(), z.nonnegative())),
  error: z.optional(ExecutionRunErrorSchema),
  // Warning details carry a bounded catalog reason, never an identity, selection, or credential.
  connectedServicesDefaultWarning: z.optional(ConnectedServicesDefaultUnavailableDetailsV1Schema),
  startContentOmissions: z.optional(RunStartContentOmissionsV1Schema),
  signIn: z.optional(SessionStartSignInLabelsV1Schema),
}));
export type ExecutionRunPublicState = z.infer<typeof ExecutionRunPublicStateSchema>;

/**
 * Run state on the Session socket, which the server reads in clear in every
 * Account mode. Turns and open requests carry only their witness; results, errors, what a
 * request offers, the Run's title and label, and Voice's policy (with the person's own greeting) stay on Run reads, also when
 * an earlier computer sends them.
 */
export const ExecutionRunSessionUpdateStateSchema = lazyZodSchema(() => z.looseObject({
  ...ExecutionRunPublicStateSchema.shape,
  resultRecipientSessionId: z.optional(z.pipe(z.unknown(), z.transform((): undefined => undefined))),
  resultOutstanding: z.optional(z.pipe(z.unknown(), z.transform((): undefined => undefined))),
  resultReturnedAt: z.optional(z.pipe(z.unknown(), z.transform((): undefined => undefined))),
  resultHostMachineId: z.optional(z.pipe(z.unknown(), z.transform((): undefined => undefined))),
  workspace: z.optional(z.pipe(z.unknown(), z.transform((): undefined => undefined))),
  attention: z.optional(ExecutionRunAttentionWitnessSchema),
  display: z.optional(z.pipe(z.unknown(), z.transform((): undefined => undefined))),
  voicePolicy: z.optional(z.pipe(z.unknown(), z.transform((): undefined => undefined))),
  error: z.optional(z.pipe(ExecutionRunErrorSchema, z.transform((error): ExecutionRunError => ({
    code: readSessionRuntimeIssueCode(error.code) ?? error.runtimeIssueV1?.source ?? 'unknown',
    ...(error.runtimeIssueV1 ? { runtimeIssueV1: projectSessionRuntimeIssueMetadataV1(error.runtimeIssueV1) } : {}),
  })))),
  inputTurns: z.optional(z.strictObject({
    occurrenceId: z.string().check(z.minLength(1)),
    current: z.optional(z.strictObject(executionRunInputTurnWitnessFields())),
    last: z.optional(z.strictObject(executionRunInputTurnWitnessFields())),
  })),
}));
export type ExecutionRunSessionUpdateState = z.infer<typeof ExecutionRunSessionUpdateStateSchema>;

/** Retained lifetime and current work are separate: an idle interactive run remains sendable. */
export function isExecutionRunActive(run: Readonly<{
  status?: string | null;
  runClass?: string | null;
  turnInFlight?: boolean | null;
}>): boolean {
  // A bounded run still owns outcome processing after its provider turn settles. Older producers
  // and provisioning runs without a turn observation remain conservatively active.
  return run.status === 'running' && (run.runClass !== 'long_lived' || run.turnInFlight !== false);
}


export const ExecutionRunListResponseSchema: z.ZodMiniObject<{
    runs: z.ZodMiniArray<typeof ExecutionRunPublicStateSchema>;
    runsOmittedForProof: z.ZodMiniOptional<z.ZodMiniNumber<number>>;
}, z.core.$loose> = lazyZodSchema(() => z.looseObject({
  runs: z.array(ExecutionRunPublicStateSchema),
  runsOmittedForProof: z.optional(z.number().check(z.int(), z.minimum(1))),
}));
export type ExecutionRunListResponse = z.infer<typeof ExecutionRunListResponseSchema>;

export const ExecutionRunTranscriptCursorSchema = lazyZodSchema(() => z.object({
  beforeSeq: z.optional(z.number().check(z.int(), z.minimum(0), z.maximum(Number.MAX_SAFE_INTEGER))),
}));

export const ExecutionRunGetRequestSchema = lazyZodSchema(() => z.looseObject({
  runId: z.string().check(z.minLength(1)),
  includeStructured: z.optional(z.boolean()),
  transcript: z.optional(ExecutionRunTranscriptCursorSchema),
  /** Content-free callers explicitly omit the result body; legacy reads retain it by default. */
  includeLatestToolResult: z.optional(z.boolean()),
  /** Await this exact current/last input turn before returning the Run snapshot. */
  waitForInputId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  waitForOutput: z.optional(ExecutionRunOutputObservationSchema),
}));
export type ExecutionRunGetRequest = z.infer<typeof ExecutionRunGetRequestSchema>;

export const ExecutionRunQuestionOfferSchema = lazyZodSchema(() => z.strictObject({
  requestId: z.string().check(z.minLength(1)),
  questions: z.array(InteractionTransientQuestionV1Schema).check(z.minLength(1)),
}));

/** Content of a pending approval from an exact, structured detached Run read. */
export const ExecutionRunPermissionOfferSchema = lazyZodSchema(() => z.strictObject({
  requestId: z.string().check(z.minLength(1)),
  tool: z.string().check(z.minLength(1)),
  arguments: z.optional(StrictJsonValueSchema),
  createdAt: z.number().check(z.int(), z.nonnegative()),
  mcpTool: z.optional(ResolvedMcpToolIdentityV1Schema),
}));

const ExecutionRunTranscriptPageSchema = lazyZodSchema(() => z.extend(SessionTranscriptPageCursorV1Schema, {
  messages: z.array(SessionStoredTranscriptRowV1Schema),
}));

export const ExecutionRunGetResponseSchema: z.ZodMiniObject<{
    run: typeof ExecutionRunPublicStateSchema;
    terminalOccurrenceId: z.ZodMiniOptional<z.ZodMiniString<string>>;
    transcript: z.ZodMiniOptional<typeof ExecutionRunTranscriptPageSchema>;
    usageLimitRecoveryTarget: z.ZodMiniOptional<typeof SessionUsageLimitRecoveryAuthSelectionV1Schema>;
    startEnvironmentReceipt: z.ZodMiniOptional<ReturnType<typeof z.base64>>;
    latestToolResult: z.ZodMiniOptional<z.ZodMiniUnknown>;
    structuredMeta: z.ZodMiniOptional<z.ZodMiniObject<{
        kind: z.ZodMiniString<string>;
        payload: z.ZodMiniUnknown;
    }, z.core.$loose>>;
    reviewFindings: z.ZodMiniOptional<typeof ReviewFindingsV2Schema>;
    questionOffers: z.ZodMiniOptional<z.ZodMiniArray<typeof ExecutionRunQuestionOfferSchema>>;
    permissionOffers: z.ZodMiniOptional<z.ZodMiniArray<typeof ExecutionRunPermissionOfferSchema>>;
    usage: z.ZodMiniOptional<typeof ExecutionRunUsageV1Schema>;
}, z.core.$loose> = lazyZodSchema(() => z.looseObject({
  run: ExecutionRunPublicStateSchema,
  terminalOccurrenceId: z.optional(z.string().check(z.minLength(1))),
  transcript: z.optional(ExecutionRunTranscriptPageSchema),
  /** The waiting Run's target, supplied only on exact Get to its admitted Account. */
  usageLimitRecoveryTarget: z.optional(exactAnswerPart(SessionUsageLimitRecoveryAuthSelectionV1Schema)),
  startEnvironmentReceipt: z.optional(z.base64()),
  latestToolResult: z.optional(z.unknown()),
  structuredMeta: z.optional(z.looseObject({ kind: z.string(), payload: z.unknown() })),
  reviewFindings: z.optional(ReviewFindingsV2Schema),
  questionOffers: z.optional(z.array(ExecutionRunQuestionOfferSchema)),
  permissionOffers: z.optional(z.array(exactAnswerPart(ExecutionRunPermissionOfferSchema))),
  /** Reported only for a Run a Workflow started, whose step shows it. */
  usage: z.optional(ExecutionRunUsageV1Schema),
}));
export const ExecutionRunGetResponseAnswerSchema: typeof ExecutionRunGetResponseSchema =
  createAnswerReadSchema(ExecutionRunGetResponseSchema);
export type ExecutionRunGetResponse = z.infer<typeof ExecutionRunGetResponseSchema>;

/** Retained source identity only; unlike get, this read never returns Run content. */
const executionRunFollowFrontierRequestFields = () => ({
  runId: z.string().check(z.minLength(1)), outputRefs: z.optional(z.array(ExecutionRunOutputRefV1Schema)),
});
export const ExecutionRunFollowFrontierRequestSchema = lazyZodSchema(() => z.union([
  z.strictObject({ ...executionRunFollowFrontierRequestFields(), sessionId: z.string().check(z.minLength(1)) }),
  z.strictObject({ ...executionRunFollowFrontierRequestFields(), machineId: z.string().check(z.minLength(1)) }),
]));
const executionRunFollowFrontierResponseFields = () => ({
  runId: z.string().check(z.minLength(1)),
  status: ExecutionRunStatusSchema,
  terminalEventId: z.nullable(z.string().check(z.minLength(1))),
  /** Clear Home reads get recovery metadata, never native diagnostic content. */
  runtimeIssueV1: z.optional(z.pipe(SessionRuntimeIssueV1Schema, z.transform(projectSessionRuntimeIssueMetadataV1))),
  attention: z.optional(ExecutionRunAttentionWitnessSchema),
  outputs: z.optional(z.array(ExecutionRunFollowOutputV1Schema)),
});
export const ExecutionRunFollowFrontierResponseSchema = lazyZodSchema(() => z.union([
  z.strictObject({ ...executionRunFollowFrontierResponseFields(), sessionId: z.string().check(z.minLength(1)) }),
  z.strictObject({ ...executionRunFollowFrontierResponseFields(), machineId: z.string().check(z.minLength(1)), sessionId: z.null() }),
]));
export type ExecutionRunFollowFrontierResponse = z.infer<typeof ExecutionRunFollowFrontierResponseSchema>;

/**
 * One public observation disposition for `execution.run.wait` and optional
 * `execution.run.start({ waitForCompletion: true })` composition. It says
 * nothing about starting, stopping, retrying, or re-targeting the run.
 */
const ExecutionRunWaitCompletedResultSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  status: ExecutionRunTerminalStatusSchema,
  result: ExecutionRunGetResponseSchema,
}).check(z.superRefine((value, ctx) => {
  if (value.result.run.status !== value.status) {
    ctx.addIssue({
      code: "custom",
      path: ['result', 'run', 'status'],
      message: 'wait terminal status must match the observed run status',
    });
  }
})));

const ExecutionRunWaitObservationTimeoutSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  status: z.literal('running'),
  disposition: z.literal('observation_timeout'),
  runId: z.string().check(z.minLength(1)),
  timeoutMs: z.number().check(z.positive()),
  observedAtMs: z.number(),
  deadlineAtMs: z.number(),
}));

export const ExecutionRunWaitResultSchema: z.ZodMiniUnion<readonly [
    typeof ExecutionRunWaitCompletedResultSchema,
    z.ZodMiniObject<{
        ok: z.ZodMiniLiteral<true>;
        status: z.ZodMiniLiteral<"running">;
        disposition: z.ZodMiniLiteral<"needs_attention">;
        result: typeof ExecutionRunGetResponseSchema;
    }, z.core.$strict>,
    z.ZodMiniObject<{
        ok: z.ZodMiniLiteral<true>;
        status: typeof ExecutionRunStatusSchema;
        disposition: z.ZodMiniLiteral<"snapshot">;
        result: typeof ExecutionRunGetResponseSchema;
    }, z.core.$strict>,
    typeof ExecutionRunWaitObservationTimeoutSchema,
    ReturnType<typeof z.extend<typeof ExecutionRunWaitObservationTimeoutSchema, {
        status: typeof ExecutionRunTerminalStatusSchema;
        result: typeof ExecutionRunGetResponseSchema;
    }>>,
    z.ZodMiniObject<{
        ok: z.ZodMiniLiteral<false>;
        code: z.ZodMiniEnum<{ "cancelled": "cancelled"; "observation_timeout": "observation_timeout" }>;
    }, z.core.$strict>,
    z.ZodMiniObject<{
        ok: z.ZodMiniLiteral<false>;
        code: typeof ExecutionRunTransportErrorCodeSchema;
    }, z.core.$strict>,
]> = lazyZodSchema(() => z.union([
  ExecutionRunWaitCompletedResultSchema,
  z.strictObject({ ok: z.literal(true), status: z.literal('running'), disposition: z.literal('needs_attention'),
    result: ExecutionRunGetResponseSchema }).check(z.superRefine((value, ctx) => {
      if (value.result.run.status !== 'running' || !value.result.run.attention) {
        ctx.addIssue({ code: "custom", path: ['result', 'run'], message: 'attention requires current permission facts' });
      }
    })),
  z.strictObject({ ok: z.literal(true), status: ExecutionRunStatusSchema, disposition: z.literal('snapshot'),
    result: ExecutionRunGetResponseSchema }).check(z.superRefine((value, ctx) => {
      if (value.result.run.status !== value.status) ctx.addIssue({ code: "custom",
        path: ['result', 'run', 'status'], message: 'snapshot status must match the observed run status' });
    })),
  ExecutionRunWaitObservationTimeoutSchema,
  z.extend(ExecutionRunWaitObservationTimeoutSchema, {
    status: ExecutionRunTerminalStatusSchema,
    result: ExecutionRunGetResponseSchema,
  }).check(z.superRefine((value, ctx) => {
    if (value.result.run.status !== value.status) ctx.addIssue({ code: "custom",
      path: ['result', 'run', 'status'], message: 'timeout status must match the observed run status' });
  })),
  z.strictObject({ ok: z.literal(false), code: z.enum(['cancelled', 'observation_timeout']) }),
  z.strictObject({ ok: z.literal(false), code: ExecutionRunTransportErrorCodeSchema }),
]));
export type ExecutionRunWaitResult = z.infer<typeof ExecutionRunWaitResultSchema>;

export const ExecutionRunStartResponseSchema: z.ZodMiniObject<{
    runId: z.ZodMiniString<string>;
    callId: z.ZodMiniString<string>;
    sidechainId: z.ZodMiniString<string>;
    createdByRequest: z.ZodMiniOptional<z.ZodMiniLiteral<true>>;
    workspace: z.ZodMiniOptional<typeof WorkspaceAddressV2Schema>;
    requestedConfiguration: z.ZodMiniOptional<typeof ExecutionRunRequestedConfigurationSchema>;
    resolvedSelection: z.ZodMiniOptional<typeof ExecutionRunResolvedSelectionSchema>;
    wait: z.ZodMiniOptional<typeof ExecutionRunWaitResultSchema>;
    startContentOmissions: z.ZodMiniOptional<typeof RunStartContentOmissionsV1Schema>;
    signIn: z.ZodMiniOptional<typeof SessionStartSignInLabelsV1Schema>;
    quietReport: z.ZodMiniOptional<typeof HelperQuietReportDecisionV1Schema>;
    preparedInstructionsFor: z.ZodMiniOptional<typeof ExecutionRunPreparedInstructionsForSchema>;
    voiceImageDestination: z.ZodMiniOptional<z.ZodMiniString<string>>;
    voiceReady: z.ZodMiniOptional<z.ZodMiniObject<{
        resumeHandle: z.ZodMiniNullable<typeof ExecutionRunResumeHandleSchema>;
        voicePolicy: typeof ExecutionRunVoiceAgentIntentInputV1Schema.shape.voicePolicy;
    }, z.core.$strict>>;
    actionInvocation: z.ZodMiniOptional<typeof ExternalActionRequesterInvocationV1Schema>;
    machineId: z.ZodMiniOptional<z.ZodMiniString<string>>;
    sessionId: z.ZodMiniOptional<z.ZodMiniNullable<z.ZodMiniString<string>>>;
}, z.core.$loose> = lazyZodSchema(() => z.looseObject({
  runId: z.string().check(z.minLength(1)),
  callId: z.string().check(z.minLength(1)),
  sidechainId: z.string().check(z.minLength(1)),
  createdByRequest: z.optional(z.literal(true)),
  workspace: z.optional(WorkspaceAddressV2Schema),
  requestedConfiguration: z.optional(ExecutionRunRequestedConfigurationSchema),
  resolvedSelection: z.optional(ExecutionRunResolvedSelectionSchema),
  wait: z.optional(ExecutionRunWaitResultSchema),
  startContentOmissions: z.optional(RunStartContentOmissionsV1Schema),
  signIn: z.optional(SessionStartSignInLabelsV1Schema),
  /** The managed quiet-report choice made by the detached Run host. */
  quietReport: z.optional(HelperQuietReportDecisionV1Schema),
  preparedInstructionsFor: z.optional(ExecutionRunPreparedInstructionsForSchema),
  /** Model receiving prepared images on this live Voice Run, when supported. */
  voiceImageDestination: z.optional(z.string().check(z.minLength(1))),
  voiceReady: z.optional(z.strictObject({
    resumeHandle: z.nullable(ExecutionRunResumeHandleSchema),
    voicePolicy: ExecutionRunVoiceAgentIntentInputV1Schema.shape.voicePolicy,
  })),
  // The recorded caller and authority are reused when continuing the Run.
  actionInvocation: z.optional(exactAnswerPart(ExternalActionRequesterInvocationV1Schema)),
  /** The Run's computer when recorded for later observation or Stop. */
  machineId: z.optional(z.string().check(z.minLength(1))),
  /** Resolved Session scope of a Workflow start-and-wait receipt. Null means detached. */
  sessionId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
}));
export const ExecutionRunStartResponseAnswerSchema: typeof ExecutionRunStartResponseSchema =
  createAnswerReadSchema(ExecutionRunStartResponseSchema);
export type ExecutionRunStartResponse = z.infer<typeof ExecutionRunStartResponseSchema>;

export const ExecutionRunSendResponseSchema = lazyZodSchema(() => z.looseObject({
  ok: z.literal(true),
  /** What the message met: a Run it woke, or one that was working already. */
  runActivity: z.optional(z.enum(['woken', 'already_working'])),
}));
export type ExecutionRunSendResponse = z.infer<typeof ExecutionRunSendResponseSchema>;

export const ExecutionRunStopResponseSchema = lazyZodSchema(() => z.looseObject({
  ok: z.literal(true),
  status: z.optional(ExecutionRunTerminalStatusSchema),
  outcome: z.optional(z.literal('already_finished')),
  queuedPersonMessageCount: z.optional(z.number().check(z.int(), z.positive())),
}));
export type ExecutionRunStopResponse = z.infer<typeof ExecutionRunStopResponseSchema>;

// Keep the schema-owner imports explicit: these aliases are the public contract types
// consumed by Action Specs and the execution-run package barrel.
export type {
  ExecutionRunClass,
  ExecutionRunDisplay,
  ExecutionRunIntent,
  ExecutionRunIoMode,
  ExecutionRunLaunchOrigin,
  ExecutionRunResumeHandle,
  ExecutionRunRetentionPolicy,
  ExecutionRunLifecycleV1,
};
