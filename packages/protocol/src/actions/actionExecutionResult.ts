import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { SessionGoalControlFailureV1Schema } from '../sessions/work/state/sessionGoalControlFailureV1.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../connect/connectedAccountPurposeIdentity.js';
import { asProtocolZod, projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { isRpcError, MACHINE_RPC_TIMEOUT_ERROR_CODE, RPC_ERROR_CODES } from '../rpc/errorIdentity.js';
import { ActionErrorClassV1Schema, readActionErrorCodeV1, type ActionErrorClassV1 } from './actionErrorClassV1.js';
import { isPluginError } from '../plugins/errorPredicate.js';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '../plugins/errors.js';
import { ActionApprovalRequestCreatedResultSchema } from './actionApprovalRequestCreatedResultV1.js';
export { ActionApprovalRequestCreatedResultSchema, ActionApprovalRequestCreatedResultAnswerSchema, ActionApprovalRequestCreatedResultProtocolSchema,
  type ActionApprovalRequestCreatedResult } from './actionApprovalRequestCreatedResultV1.js';
import { ActionOperationIdentifierV1Schema } from './operations/identifierV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { MachineSetupRetryV1Schema } from '../machines/setup/machineSetupOperationV1.js';
import { WorkflowDefinitionIdV1Schema } from '../workflows/workflowIdsV1.js';
import { ActionFailureCauseV1Schema, ActionFailurePhaseV1Schema, readActionFailureCauseV1,
  readUnexpectedActionErrorDiagnosticV1, SAVED_CONTENT_AUTHORSHIP_REQUIRED, SavedContentAuthorshipDetailsV1Schema,
  type ActionFailureCauseV1 } from './actionFailureCauseV1.js';
export { ActionFailureCauseV1ProtocolSchema, ActionFailureCauseV1Schema, readActionFailureCauseV1,
  readUnexpectedActionErrorDiagnosticV1, UNKNOWN_ACTION_FAILURE_CAUSE_V1, type ActionFailureCauseV1 } from './actionFailureCauseV1.js';
export { SAVED_CONTENT_AUTHORSHIP_REQUIRED, SavedContentAuthorshipDetailsV1Schema, SavedContentAuthorshipKindSchema,
  type SavedContentAuthorshipKind } from './actionFailureCauseV1.js';
export { readActionErrorCodeV1 } from './actionErrorClassV1.js';
export { readActionFailurePresentationV1, projectActionFailureForAgentV1, type ActionFailurePresentationV1 } from './actionFailurePresentation.js';

/** An older requester admission needs to be issued again before it can create an Ask. */
export const REQUESTER_READMISSION_REQUIRED_REASON_V1 = 'requester_readmission_required';

export const RequesterAccountMaterialUnavailableDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  requirement: z.enum(['requester_actions_policy', 'requester_account_settings', 'saved_secret']),
}));
export type RequesterAccountMaterialUnavailableDetailsV1 = z.infer<typeof RequesterAccountMaterialUnavailableDetailsV1Schema>;

/** Content-free causes owned by the current-Session scope guard, never authority. */
export const ActionCurrentSessionScopeFailureDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  cause: z.enum(['default_session_unavailable', 'current_session_only', 'session_scope_unavailable',
    'action_scope_restricted', 'caller_context_unavailable', 'caller_identity_mismatch',
    'subtree_observation_unavailable', 'target_outside_led_subtree']),
  retryable: z.optional(z.literal(true)),
}));
export type ActionCurrentSessionScopeFailureDetailsV1 = Readonly<z.infer<typeof ActionCurrentSessionScopeFailureDetailsV1Schema>>;

/** Approval conflicts expose only the compared subject's fixed field names. */
export const ApprovalRequestConflictFailureDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  mismatches: z.array(z.enum(['v', 'actionId', 'requestInputDigest', 'actionArgs',
    'executionOriginV1', 'requesterConfirmation', 'createdBy', 'deciderRequirement'])).check(z.minLength(1)),
}));
export type ApprovalRequestConflictFieldV1 = z.infer<typeof ApprovalRequestConflictFailureDetailsV1Schema>['mismatches'][number];

export { ActionRefusalDiagnosticV1Schema, type ActionRefusalReasonV1, createActionRefusalDetailsV1, actionTargetUnavailable } from './actionRefusalDiagnostic.js';

/** Check outcomes annotate the original Action result; they never replace its outcome. */
export const ActionAutomationNoticeV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ code: z.literal('action_automations_not_checked'), reason: z.string().check(z.minLength(1)) }),
  z.strictObject({ code: z.literal('action_automation_skipped'), reason: z.string().check(z.minLength(1)),
    automationId: z.string().check(z.minLength(1)), triggerId: z.string().check(z.minLength(1)),
    workflowId: z.string().check(z.minLength(1)) }),
]));
export type ActionAutomationNoticeV1 = Readonly<z.infer<typeof ActionAutomationNoticeV1Schema>>;
export const ACTION_AUTOMATION_MATCHING_UNAVAILABLE_V1 = 'matching_unavailable';
export const ActionAutomationNoticesV1Schema = lazyZodSchema(() => z.array(ActionAutomationNoticeV1Schema));

export function readActionAutomationNoticesV1(value: unknown): readonly ActionAutomationNoticeV1[] | undefined {
  if (value === undefined) return undefined;
  const parsed = ActionAutomationNoticesV1Schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Known shared-check recovery reasons; other producers' notices retain their original reason. */
export function readActionAutomationSkipReasonV1(
  notice: Extract<ActionAutomationNoticeV1, { code: 'action_automation_skipped' }>,
): 'machineRequired' | 'actorConsentUnavailableForRequester' | null {
  switch (notice.reason) {
    case 'machineRequired':
    case 'actorConsentUnavailableForRequester':
      return notice.reason;
    default:
      return null;
  }
}

export function withActionAutomationNoticesV1(result: ActionExecuteResult,
  notices: readonly ActionAutomationNoticeV1[] | void): ActionExecuteResult {
  if (!notices?.length) return result;
  const seen = new Set(result.automationNotices?.map(createCanonicalJsonSigningInput));
  const added = notices.filter(notice => {
    const key = createCanonicalJsonSigningInput(notice);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return added.length ? { ...result, automationNotices: [...(result.automationNotices ?? []), ...added] } : result;
}

/** Keep authored recovery facts; the output owner supplies its domain fallback. */
export function projectActionFailureRecoveryV1<T extends Record<string, unknown>>(
  details: T, fallback: Readonly<{ requiredFact: string; remedy: string }>,
): T & { requiredFact: string; remedy: string } {
  return { ...details,
    requiredFact: typeof details.requiredFact === 'string' ? details.requiredFact : fallback.requiredFact,
    remedy: typeof details.remedy === 'string' ? details.remedy : fallback.remedy,
  };
}

const goalControlDiagnosticStages = ['client_creation', 'initialize', 'thread/goal/get', 'thread/goal/set',
  'thread/goal/clear', 'host_publication'] as const;
export type SessionGoalControlDiagnosticStage = typeof goalControlDiagnosticStages[number];

const goalControlNativeErrorCodes = new Set([
  'plugin_exec_native_launch_unavailable', 'PLUGIN_EXEC_CLIENT_PROTOCOL_ERROR',
  'CODEX_REALTIME_ENABLED_LAUNCH_UNAVAILABLE',
]);
function readGoalControlNativeErrorCode(value: unknown): string | null {
  return typeof value === 'string' && goalControlNativeErrorCodes.has(value) ? value : null;
}

/** Only stage and the existing content-free exception vocabulary cross Goal controls. */
export function projectSessionGoalControlDiagnosticDetails(
  stage: SessionGoalControlDiagnosticStage,
  error: unknown,
): Readonly<{ stage: SessionGoalControlDiagnosticStage; errorClass: ActionErrorClassV1 | 'PluginError'; errorCode: string | null }> {
  const { errorClass, errorCode } = readUnexpectedActionErrorDiagnosticV1(error);
  return { stage, errorClass: isPluginError(error) ? 'PluginError' : errorClass,
    errorCode: errorCode ?? readGoalControlNativeErrorCode(
      error && typeof error === 'object' && 'code' in error ? error.code : undefined) };
}

/** Plugin diagnostics may contain private data; never forward their opaque details. */
export function readSessionGoalControlDiagnosticDetails(
  value: unknown,
): ReturnType<typeof projectSessionGoalControlDiagnosticDetails> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Readonly<Record<string, unknown>>;
  const stage = goalControlDiagnosticStages.find(stage => stage === record.stage);
  if (!stage || typeof record.errorClass !== 'string') return null;
  const details = projectSessionGoalControlDiagnosticDetails(stage, {
    name: record.errorClass,
    code: record.errorClass === 'JsonRpcApplicationError' && typeof record.errorCode === 'string'
      ? Number(record.errorCode) : record.errorCode,
  });
  // Serialized diagnostics are data, not thrown PluginError authority.
  if (record.errorClass === 'PluginError') return { ...details, errorClass: 'PluginError' as const };
  return details.errorClass === record.errorClass ? details : null;
}

/** Historical, content-free admission facts. Not credential authority or a live readiness claim. */
export const ActionOperationCredentialUseV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kind: z.enum(['connected_account', 'team_resource']),
  label: z.nullable(z.string().check(z.minLength(1))),
  owner: z.nullable(z.union([
    z.strictObject({ kind: z.literal('account'), accountId: z.string().check(z.minLength(1)) }),
    z.strictObject({ kind: z.literal('team'), teamId: z.string().check(z.minLength(1)) }),
  ])),
  service: asProtocolZod(PluginContributionIdentityV1Schema),
  why: z.strictObject({
    kind: z.literal('purpose_binding'),
    purpose: QualifiedConnectedAccountPurposeV1Schema,
    target: z.enum(['account', 'group', 'listed_account']),
  }),
  currentness: z.strictObject({
    kind: z.literal('current_at_materialization'),
    resourceRevision: z.optional(z.number().check(z.int(), z.minimum(0))),
  }),
}).check(z.superRefine((value, ctx) => {
  if (value.owner && (value.kind === 'team_resource') !== (value.owner.kind === 'team')) {
    ctx.addIssue({ code: 'custom', path: ['owner'], message: 'Owner must describe the admitted credential kind' });
  }
  if (value.kind !== 'team_resource' && value.currentness.resourceRevision !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['currentness'], message: 'Resource revision requires a Team resource' });
  }
})));
export type ActionOperationCredentialUseV1 = z.infer<typeof ActionOperationCredentialUseV1Schema>;

/** Admission acknowledgement; completion stays with the existing operation owner. */
export const ActionOperationAcceptedResultSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  status: z.literal('accepted'),
  operationId: ActionOperationIdentifierV1Schema,
  machineId: z.string().check(z.trim(), z.minLength(1)),
})));
export type ActionOperationAcceptedResult = z.infer<typeof ActionOperationAcceptedResultSchema>;

/** Content-free diagnosis of a Home mutation whose acknowledgement was lost. */
export const AccountActionHttpFailureDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  category: z.enum(['transport_timeout', 'transport_error', 'acknowledgement_schema']),
}));
export type AccountActionHttpFailureDetailsV1 = z.infer<typeof AccountActionHttpFailureDetailsV1Schema>;

/** Closed transport vocabulary shared by reverse delivery and durable approval history. */
export const ClientActionRpcFailureCodeV1Schema = lazyZodSchema(() => z.enum([
  ...Object.values(RPC_ERROR_CODES), MACHINE_RPC_TIMEOUT_ERROR_CODE,
  'machine_socket_unavailable', 'machine_rpc_result_decrypt_failed', 'cancelled',
]));
const clientHttpStatus = z.nullable(z.number().check(z.int(), z.minimum(100), z.maximum(599)));
const clientErrorCode = z.string().check(z.refine(value =>
  readUnexpectedActionErrorDiagnosticV1({ name: 'Error', code: value }).errorCode === value
  || readUnexpectedActionErrorDiagnosticV1({ name: 'JsonRpcApplicationError', code: Number(value) }).errorCode === value));
/** No prose, stack, query, identity or arbitrary receiver data may enter saved client failures. */
export const ClientActionFailureDetailsV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ reason: z.enum(['client_rpc_transport_failure', 'client_rpc_invalid_response']),
    errorCode: z.nullable(ClientActionRpcFailureCodeV1Schema),
    errorClass: z.optional(ActionErrorClassV1Schema), httpStatus: z.optional(clientHttpStatus) }),
  z.strictObject({ reason: z.literal('client_execution_exception'), errorClass: ActionErrorClassV1Schema,
    errorCode: z.nullable(clientErrorCode), httpStatus: clientHttpStatus }),
  z.strictObject({ reason: z.literal('client_account_scope_changed') }),
]));

/**
 * The canonical outcome shape shared by Action execution projections.
 *
 * It is deliberately separate from the daemon-heavy executor type graph so
 * browser-facing SDK declarations do not pull the aggregate Actions barrel.
 */
export const ActionExecuteFailureSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  errorCode: z.string().check(z.trim(), z.minLength(1)),
  error: z.string().check(z.trim(), z.minLength(1)),
  requestId: z.optional(z.string().check(z.minLength(1))),
  // Producer evidence for approval settlement; absence after dispatch is unknown.
  effectAttempted: z.optional(z.boolean()),
  // Failure details remain an existing opaque Action contract. Their owning
  // producers decide their shape; this public envelope only excludes extra
  // top-level transit metadata.
  details: z.optional(z.unknown()),
  /** Exact invocation for which the Workflow owner confirmed Retry is available. */
  setupRetry: z.optional(MachineSetupRetryV1Schema),
  /** The definition was saved; the Home refused to arm its schedule. */
  workflowScheduleRecovery: z.optional(z.strictObject({
    definitionId: WorkflowDefinitionIdV1Schema,
    createdByRequest: z.optional(z.literal(true)),
  })),
  failureCause: z.optional(ActionFailureCauseV1Schema),
  goalControlFailure: z.optional(SessionGoalControlFailureV1Schema),
  automationNotices: z.optional(ActionAutomationNoticesV1Schema),
}));
export const ActionExecuteFailureAnswerSchema: typeof ActionExecuteFailureSchema =
  createAnswerReadSchema(ActionExecuteFailureSchema);

export type ActionExecuteFailure = Readonly<Omit<z.infer<typeof ActionExecuteFailureSchema>, 'automationNotices'> & {
  automationNotices?: readonly ActionAutomationNoticeV1[] | undefined;
}>;

export const APPROVAL_NOT_SUPPORTED_REASONS_V1 = {
  requestCreationUnavailable: 'request_creation_unavailable',
  requesterSignInRequired: 'requester_sign_in_required',
  continuationUnavailable: 'continuation_unavailable',
} as const;

type ApprovalNotSupportedReasonV1 = typeof APPROVAL_NOT_SUPPORTED_REASONS_V1[keyof typeof APPROVAL_NOT_SUPPORTED_REASONS_V1];

/** Approval hosts know which part of the approval flow they could not serve. */
export function createApprovalNotSupportedFailureV1(reason: ApprovalNotSupportedReasonV1): ActionExecuteFailure {
  const errorCode = 'approvals_not_supported';
  return { ok: false, errorCode, error: errorCode,
    failureCause: {
      phase: reason === APPROVAL_NOT_SUPPORTED_REASONS_V1.continuationUnavailable ? 'approval.continuation' : 'approval.artifact_create',
      errorClass: 'Error', errorCode, httpStatus: null, nativeErrorReason: reason,
    },
  };
}

function readDeclaredActionFailureCode(error: unknown): string | null {
  try {
    const failure = parseActionExecuteFailure(error);
    const code = failure?.errorCode ?? (isRpcError(error) ? error.rpcErrorCode : isPluginError(error) ? error.code : null);
    return readActionErrorCodeV1({ code });
  } catch { return null; /* A diagnostic accessor cannot replace the original failure. */ }
}

/** Raw external exceptions use closed diagnostic codes; authored causes and public carriers remain authoritative. */
export function projectActionFailureCauseV1(
  error: unknown,
  phase?: string,
  options?: Readonly<{ allowUnknownErrorCode?: boolean }>,
): ActionFailureCauseV1 {
  try {
    const projected = error && typeof error === 'object' && 'failureCause' in error
      ? error.failureCause : isPluginError(error) ? error.data.failureCause : undefined;
    if (projected !== undefined) {
      const cause = readActionFailureCauseV1(
        projected && typeof projected === 'object' && 'actionCause' in projected ? projected.actionCause : projected);
      if (!('kind' in cause && cause.kind === 'unknown')) return cause;
    }
  } catch { /* A diagnostic accessor cannot replace the original failure. */ }
  const diagnostic = readUnexpectedActionErrorDiagnosticV1(error);
  let stage: unknown;
  try { stage = error && typeof error === 'object' && 'stage' in error ? error.stage : undefined; }
  catch { /* Preserve the original failure if a diagnostic accessor throws. */ }
  const parsedPhase = ActionFailurePhaseV1Schema.safeParse(phase ?? stage ?? 'dispatch');
  const settledPhase = parsedPhase.success ? parsedPhase.data : 'dispatch';
  const allowUnknownErrorCode = options?.allowUnknownErrorCode === true;
  const errorCode = readDeclaredActionFailureCode(error)
    ?? (allowUnknownErrorCode ? readActionErrorCodeV1(error) : null) ?? diagnostic.errorCode;
  if (errorCode === null || diagnostic.httpStatus === null) {
    try {
      const immediate = error && typeof error === 'object' && 'cause' in error ? error.cause : undefined;
      const child = readUnexpectedActionErrorDiagnosticV1(immediate);
      return { phase: settledPhase, errorClass: diagnostic.errorClass,
        errorCode: errorCode ?? readDeclaredActionFailureCode(immediate)
          ?? (allowUnknownErrorCode ? readActionErrorCodeV1(immediate) : null) ?? child.errorCode,
        httpStatus: diagnostic.httpStatus ?? child.httpStatus };
    } catch { /* A hostile cause accessor cannot replace the original failure. */ }
  }
  return { phase: settledPhase, errorClass: diagnostic.errorClass, errorCode, httpStatus: diagnostic.httpStatus };
}

export type ActionExecuteResult = Readonly<{
  /** Host-only settlement annotation; public failure envelopes remain unchanged. Never Action input. */
  operationCredentialUses?: readonly ActionOperationCredentialUseV1[];
  automationNotices?: readonly ActionAutomationNoticeV1[] | undefined;
}> & (
  | Readonly<{
    ok: true;
    result: unknown;
    /** The Action completed after its Session's saved Allow answered its Ask. */
    allowedInSession?: true;
  }>
  | ActionExecuteFailure);

function selectedTargetOutcomeDiagnostics() {
  return {
    code: z.optional(z.string()),
    reason: z.optional(z.string()),
    failureCause: z.optional(ActionFailureCauseV1Schema),
  };
}

/** The result of one selected effect. The target's owner supplies the evidence for completion. */
export function createSelectedTargetOutcomeSchema<TSchema extends z.core.$ZodType>(target: TSchema) {
  return z.discriminatedUnion('status', [
    z.strictObject({ target, status: z.literal('pending'), ...selectedTargetOutcomeDiagnostics() }),
    z.strictObject({ target, status: z.literal('done') }),
    z.strictObject({ target, status: z.literal('refused'), ...selectedTargetOutcomeDiagnostics() }),
    z.strictObject({ target, status: z.literal('unconfirmed'), ...selectedTargetOutcomeDiagnostics() }),
  ]);
}

export type SelectedTargetOutcome<TTarget> = Readonly<
  z.output<ReturnType<typeof createSelectedTargetOutcomeSchema<z.core.$ZodType<TTarget>>>>
>;

/** The complete public Action settlement, including original operation custody. */
export function createActionExecuteResultSchema<TSchema extends z.core.$ZodType>(resultSchema: TSchema) {
  return z.union([
    z.strictObject({
      ok: z.literal(true),
      result: resultSchema,
      allowedInSession: z.optional(z.literal(true)),
      operationCredentialUses: z.optional(z.array(ActionOperationCredentialUseV1Schema)),
      automationNotices: z.optional(ActionAutomationNoticesV1Schema),
    }),
    z.strictObject({
      ...ActionExecuteFailureSchema.shape,
      operationCredentialUses: z.optional(z.array(ActionOperationCredentialUseV1Schema)),
    }),
  ]);
}

export const ActionExecuteResultSchema = lazyZodSchema(() => createActionExecuteResultSchema(z.unknown()));

/** Failure of confirmation is not proof that an admitted effect did not happen. */
export const UNEXPECTED_ACTION_FAILURE_CODES_V1 = ['action_not_admitted', 'action_outcome_unknown'] as const;

/** Terminal code when cancellation races an already-started plugin Action. */
export const PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE = 'plugin_action_outcome_unknown';

/** A lost acknowledgement is not a definite failure, including approval replay. */
export const ACTION_OUTCOME_UNKNOWN_ERROR_CODES_V1: readonly string[] = [
  'outcome_unknown', 'outcome_uncertain', UNEXPECTED_ACTION_FAILURE_CODES_V1[1],
  PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE,
  'approval_execution_outcome_unknown',
  'execution_run_send_outcome_unknown',
  RPC_ERROR_CODES.OUTCOME_UNKNOWN,
  'workflow_outcome_unresolved', 'revoke_outcome_unknown',
  // The Project row transport/receipt owner has already classified settlement.
  'project_account_row_outcome_unknown', 'project_account_row_acknowledgement_invalid',
];

export function isActionOutcomeUnknownErrorCodeV1(code: unknown): boolean {
  return typeof code === 'string' && ACTION_OUTCOME_UNKNOWN_ERROR_CODES_V1.includes(code);
}

/** Positive evidence that an Action was refused before its effect. */
export function isActionRefusedBeforeEffectV1(failure: Pick<ActionExecuteFailure, 'effectAttempted' | 'errorCode'>): boolean {
  if (failure.errorCode === 'action_failed' || isActionOutcomeUnknownErrorCodeV1(failure.errorCode)) return false;
  if (failure.effectAttempted !== undefined) return failure.effectAttempted === false;
  // Session selection precedes dispatch. Some producers omit the no-effect flag.
  return failure.errorCode === 'session_not_selected';
}

/**
 * The one approval outcome-unknown projection. An effect may have happened, so the result never
 * claims a no-effect fact; the producer's cause, details and requestId survive, and its own code
 * becomes `details.reasonCode`.
 */
export function projectApprovalExecutionOutcomeUnknownV1(failure?: ActionExecuteFailure): ActionExecuteFailure {
  const errorCode = 'approval_execution_outcome_unknown';
  if (!failure) return { ok: false, errorCode, error: errorCode };
  if (failure.errorCode === errorCode) return failure;
  const producerDetails = failure.details === undefined ? {}
    : failure.details && typeof failure.details === 'object' && !Array.isArray(failure.details)
      ? failure.details : { producerDetails: failure.details };
  return { ok: false, errorCode, error: errorCode,
    ...(failure.requestId ? { requestId: failure.requestId } : {}),
    ...(failure.effectAttempted === true ? { effectAttempted: true } : {}),
    ...(failure.failureCause ? { failureCause: failure.failureCause } : {}),
    details: { ...producerDetails, reasonCode: failure.errorCode } };
}

export function projectUnexpectedActionFailureV1(admissionCommitted: boolean | null, requestId?: string): ActionExecuteFailure & Readonly<{
  errorCode: typeof UNEXPECTED_ACTION_FAILURE_CODES_V1[number];
}> {
  const errorCode = admissionCommitted === false ? 'action_not_admitted' : 'action_outcome_unknown';
  return { ok: false, errorCode,
    error: errorCode === 'action_not_admitted'
      ? 'The Action was not admitted; nothing was changed.'
      : 'The Action outcome is unknown. Check its state before trying again.',
    ...(requestId ? { details: { requestId } } : {}),
  };
}

/**
 * Projects an Action failure onto the public envelope. This is intentionally
 * not a generic error parser: known Action fields and opaque details survive,
 * while bridge-private top-level metadata cannot cross the Action boundary.
 */
/**
 * Discriminates a failure envelope inside a wider Action result union without
 * re-projecting it. A success row that also reports an `errorCode` (for example
 * an incomplete setup) is not a failure: the envelope requires `ok: false`.
 */
export function isActionExecuteFailure(value: unknown): value is ActionExecuteFailure {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return 'ok' in value && value.ok === false && 'errorCode' in value && typeof value.errorCode === 'string'
    && 'error' in value && typeof value.error === 'string';
}

export function parseActionExecuteFailure(value: unknown): ActionExecuteFailure | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = value as Readonly<Record<string, unknown>>;
  if (result.ok !== false) return null;
  const goalControlFailure = SessionGoalControlFailureV1Schema.safeParse(result.goalControlFailure);
  const setupRetry = result.setupRetry === undefined ? undefined : MachineSetupRetryV1Schema.safeParse(result.setupRetry);
  const workflowScheduleRecovery = ActionExecuteFailureSchema.shape.workflowScheduleRecovery.safeParse(result.workflowScheduleRecovery);
  const automationNotices = readActionAutomationNoticesV1(result.automationNotices);
  const projected = ActionExecuteFailureSchema.safeParse({
    ok: false,
    errorCode: result.errorCode,
    error: result.error,
    ...(result.requestId === undefined ? {} : { requestId: result.requestId }),
    ...(typeof result.effectAttempted === 'boolean' ? { effectAttempted: result.effectAttempted } : {}),
    ...(result.details === undefined ? {} : { details: result.details }),
    ...(result.failureCause === undefined ? {} : { failureCause: readActionFailureCauseV1(result.failureCause) }),
    ...(goalControlFailure.success ? { goalControlFailure: goalControlFailure.data } : {}),
    ...(setupRetry?.success ? { setupRetry: setupRetry.data } : {}),
    ...(workflowScheduleRecovery.success && workflowScheduleRecovery.data ? { workflowScheduleRecovery: workflowScheduleRecovery.data } : {}),
    ...(automationNotices === undefined ? {} : { automationNotices }),
  });
  return projected.success ? projected.data : null;
}

export function projectActionExecuteFailure(result: ActionExecuteFailure, fallbackRequestId?: string): ActionExecuteFailure {
  const projected = parseActionExecuteFailure(result)
    ?? { ok: false as const, errorCode: 'action_failed', error: 'action_failed' };
  return projected.requestId === undefined && fallbackRequestId
    ? { ...projected, requestId: fallbackRequestId }
    : projected;
}

/** Preserve the public failure contract when a Promise consumer uses thrown Errors. */
export function createActionExecuteFailureError(
  result: ActionExecuteFailure,
  fallbackRequestId?: string,
): Error & ActionExecuteFailure & Readonly<{ code: string }> {
  const details = result.errorCode === SAVED_CONTENT_AUTHORSHIP_REQUIRED && result.failureCause === undefined
    ? SavedContentAuthorshipDetailsV1Schema.safeParse(result.details).data : undefined;
  const failure = projectActionExecuteFailure(details === undefined ? result : {
    ...result, failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: result.errorCode, httpStatus: null, details },
  }, fallbackRequestId);
  return Object.assign(new Error(failure.error), failure, { code: failure.errorCode });
}

/**
 * A present person (or their approver) answered an Action's confirmation or approval with "no":
 * The Action did not run. Use the same disposition for built-in approval and a contributed
 * Action's current-intent rejection.
 */
export function readActionApprovalDeclineDisposition(code: unknown): 'rejected' | 'canceled' | null {
  if (code === 'approval_rejected' || code === PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE) return 'rejected';
  if (code === 'approval_canceled') return 'canceled';
  return null;
}

export function isActionApprovalDeclinedErrorCode(code: unknown): boolean {
  return readActionApprovalDeclineDisposition(code) !== null;
}

/**
 * A person turned this Action off in Settings, Actions: it did not run and nothing failed. In-app
 * callers present a calm notice that leads to that setting instead of an error, and this is the one
 * predicate over that code.
 */
export function isActionTurnedOffErrorCode(code: unknown): boolean {
  // The second is the same refusal of a plugin's own Action, as the published plugin contract spells it.
  return code === 'action_disabled' || code === 'plugin_action_disabled';
}
