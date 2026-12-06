import { isNodeTlsCertificateErrorCode } from '../connectivity/nodeTlsCertificateErrorCode.js';
import { AccountErasureReviewV1Schema } from '../auth/accountErasureReview.js';
import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { SessionGoalControlFailureV1Schema } from '../sessions/work/state/sessionWorkStateRpc.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../connect/connectedAccountPurposeIdentity.js';
import { asProtocolZod, projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { isRpcError, MACHINE_RPC_TIMEOUT_ERROR_CODE, RPC_ERROR_CODES } from '../rpc/errorIdentity.js';
import { ActionErrorClassV1Schema, readActionErrorCodeV1, type ActionErrorClassV1 } from './actionErrorClassV1.js';
import { isPluginError } from '../plugins/errorPredicate.js';
import { ApprovalProfileResolutionV1Schema } from './approvalProfiles.js';
import { ActionOperationIdentifierV1Schema } from './operations/identifierV1.js';
import { ActionIdSchema } from './actionIds.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { DeploymentTargetRoleFailureV1Schema } from '../plugins/contributions/deploymentTargetRoleFailureV1.js';
import { ManagedRefusalCodeV1Schema } from '../machines/managed/managedRefusalCodeV1.js';
import { MachineSetupRetryV1Schema } from '../machines/setup/machineSetupOperationV1.js';
import { REASONING_EFFORT_NOT_ALLOWED, TeamReasoningEffortRefusalV1Schema, type TeamReasoningEffortRefusalV1 } from '../providers/catalog/reasoningEffort.js';
import { WorkflowTargetUnavailableDiagnosticV1Schema, type WorkflowTargetUnavailableDiagnosticV1 } from '../workflows/workflowTargetUnavailableReasonV1.js';
export { readActionErrorCodeV1 } from './actionErrorClassV1.js';
export { readActionFailurePresentationV1, projectActionFailureForAgentV1, type ActionFailurePresentationV1 } from './actionFailurePresentation.js';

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
const ActionAutomationNoticesV1Schema = lazyZodSchema(() => z.array(ActionAutomationNoticeV1Schema));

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
export const ActionOperationAcceptedResultSchema = lazyZodSchema(() => z.strictObject({
  status: z.literal('accepted'),
  operationId: ActionOperationIdentifierV1Schema,
  machineId: z.string().check(z.trim(), z.minLength(1)),
}));
export type ActionOperationAcceptedResult = z.infer<typeof ActionOperationAcceptedResultSchema>;

/** A policy-deferred Action has not failed or executed; the present user owns the next step. */
export const ActionApprovalRequestCreatedResultSchema = lazyZodSchema(() => z.strictObject({
  approvalProfile: z.optional(ApprovalProfileResolutionV1Schema),
  accountErasure: z.optional(AccountErasureReviewV1Schema),
  kind: z.literal('approval_request_created'),
  artifactId: z.string().check(z.trim(), z.minLength(1)),
  actionId: z.string().check(z.trim(), z.minLength(1)),
}));

export type ActionApprovalRequestCreatedResult = Readonly<
  z.infer<typeof ActionApprovalRequestCreatedResultSchema>
>;
export const ActionApprovalRequestCreatedResultProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(ActionApprovalRequestCreatedResultSchema));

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
  failureCause: z.optional(ActionFailureCauseV1Schema),
  goalControlFailure: z.optional(SessionGoalControlFailureV1Schema),
  automationNotices: z.optional(ActionAutomationNoticesV1Schema),
}));

export type ActionExecuteFailure = Readonly<Omit<z.infer<typeof ActionExecuteFailureSchema>, 'automationNotices'> & {
  automationNotices?: readonly ActionAutomationNoticeV1[] | undefined;
}>;

const CodexLaunchPathIdentitySchema = lazyZodSchema(() => z.strictObject({
  codexHome: z.nullable(z.string().check(z.regex(/^[0-9a-f]{64}$/u))),
  sqliteHome: z.nullable(z.string().check(z.regex(/^[0-9a-f]{64}$/u))),
}));

/** Closed cause; never exception messages, native output or arbitrary paths. */
type KnownActionFailureCauseV1 = Readonly<{
  phase: string;
  errorClass: ActionErrorClassV1;
  errorCode: string | null;
  httpStatus: number | null;
  /** Provider-authored code, independent of Happier error classification. */
  nativeErrorCode?: string;
  /** Producer-projected public reason code; never raw vendor close prose. */
  nativeErrorReason?: string;
  /** SHA-256 of normalized paths relative to the native runtime user's home. */
  codexLaunchPathIdentity?: z.infer<typeof CodexLaunchPathIdentitySchema>;
  /** Only the requester's refused Team Session start carries these values. */
  reasoningEffort?: TeamReasoningEffortRefusalV1;
  diagnostic?: WorkflowTargetUnavailableDiagnosticV1;
}>;
export const UNKNOWN_ACTION_FAILURE_CAUSE_V1 = Object.freeze({
  kind: 'unknown', phase: 'dispatch', errorClass: 'UnknownThrownValue', errorCode: 'unknown_failure_cause', httpStatus: null,
} as const);
export type ActionFailureCauseV1 = KnownActionFailureCauseV1 | typeof UNKNOWN_ACTION_FAILURE_CAUSE_V1;
const ActionFailurePhaseV1Schema = lazyZodSchema(() => z.union([z.literal('dispatch'), z.literal('execution_authorization'), ActionIdSchema,
  z.string().check(z.regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/u))]));

const ActionNativeErrorCodeV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[a-z0-9_.:-]+$/iu)));

export const ActionFailureCauseV1Schema: z.ZodMiniType<ActionFailureCauseV1> = lazyZodSchema(() => z.union([z.strictObject({
  phase: ActionFailurePhaseV1Schema,
  errorClass: ActionErrorClassV1Schema,
  errorCode: z.nullable(z.string()),
  nativeErrorCode: z.optional(ActionNativeErrorCodeV1Schema),
  nativeErrorReason: z.optional(ActionNativeErrorCodeV1Schema),
  codexLaunchPathIdentity: z.optional(CodexLaunchPathIdentitySchema),
  reasoningEffort: z.optional(TeamReasoningEffortRefusalV1Schema),
  diagnostic: z.optional(WorkflowTargetUnavailableDiagnosticV1Schema),
  httpStatus: z.nullable(z.number().check(z.int(), z.minimum(100), z.maximum(599))),
}).check(z.refine(value => value.reasoningEffort === undefined || value.errorCode === REASONING_EFFORT_NOT_ALLOWED),
  z.refine(value => value.diagnostic === undefined || value.errorCode === 'target_unavailable'),
  z.refine(value => value.codexLaunchPathIdentity === undefined || value.phase === 'codex.app_server_initialize'),
  z.refine(value => readActionErrorCodeV1({ code: value.errorCode }) === value.errorCode || readUnexpectedActionErrorDiagnosticV1({
  name: value.errorClass, code: value.errorCode,
}).errorCode === value.errorCode || (value.errorCode !== null
  && readUnexpectedActionErrorDiagnosticV1({ name: 'JsonRpcApplicationError', code: Number(value.errorCode) })
    .errorCode === value.errorCode))), z.strictObject({
  kind: z.literal(UNKNOWN_ACTION_FAILURE_CAUSE_V1.kind),
  phase: z.literal(UNKNOWN_ACTION_FAILURE_CAUSE_V1.phase),
  errorClass: z.literal(UNKNOWN_ACTION_FAILURE_CAUSE_V1.errorClass),
  errorCode: z.literal(UNKNOWN_ACTION_FAILURE_CAUSE_V1.errorCode),
  httpStatus: z.null(),
})]));

/** The same cause validator supplies nested authored Action result schemas. */
export const ActionFailureCauseV1ProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(ActionFailureCauseV1Schema));

/** Optional diagnostic reads degrade explicitly; unknown content is never retained. */
export function readActionFailureCauseV1(value: unknown): ActionFailureCauseV1 {
  const parsed = ActionFailureCauseV1Schema.safeParse(value);
  if (parsed.success) return parsed.data;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return UNKNOWN_ACTION_FAILURE_CAUSE_V1;
  const record = value as Readonly<Record<string, unknown>>;
  const phase = ActionFailurePhaseV1Schema.safeParse(record.phase);
  const errorClass = ActionErrorClassV1Schema.safeParse(record.errorClass);
  if (!phase.success && !errorClass.success) return UNKNOWN_ACTION_FAILURE_CAUSE_V1;
  const settledPhase = phase.success ? phase.data : 'dispatch';
  const settledClass = errorClass.success ? errorClass.data : 'UnknownThrownValue';
  // Normalize each authored leaf independently; a bad code cannot erase status.
  const native = ActionNativeErrorCodeV1Schema.safeParse(record.nativeErrorCode);
  const nativeErrorCode = native.success ? native.data
    : typeof record.errorCode === 'string' && /^\d+$/u.test(record.errorCode) ? record.errorCode : undefined;
  const nativeReason = ActionNativeErrorCodeV1Schema.safeParse(record.nativeErrorReason);
  const candidate = { phase: settledPhase, errorClass: settledClass,
    errorCode: record.errorCode, httpStatus: null };
  const code = ActionFailureCauseV1Schema.safeParse(candidate);
  const status = ActionFailureCauseV1Schema.safeParse({ ...candidate, errorCode: null, httpStatus: record.httpStatus });
  return { phase: settledPhase, errorClass: settledClass,
    errorCode: code.success ? code.data.errorCode : null,
    httpStatus: status.success ? status.data.httpStatus : null,
    ...(nativeErrorCode === undefined ? {} : { nativeErrorCode }),
    ...(nativeReason.success ? { nativeErrorReason: nativeReason.data } : {}) };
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
    if (projected !== undefined) return readActionFailureCauseV1(
      projected && typeof projected === 'object' && 'actionCause' in projected ? projected.actionCause : projected,
    );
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
  | Readonly<{ ok: true; result: unknown }>
  | ActionExecuteFailure);

/** The complete public Action settlement, including original operation custody. */
export function createActionExecuteResultSchema<TSchema extends z.core.$ZodType>(resultSchema: TSchema) {
  return z.union([
    z.strictObject({
      ok: z.literal(true),
      result: resultSchema,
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
export function isActionOutcomeUnknownErrorCodeV1(code: unknown): boolean {
  return code === 'outcome_unknown' || code === 'outcome_uncertain' || code === UNEXPECTED_ACTION_FAILURE_CODES_V1[1]
    || code === PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE
    || code === 'approval_execution_outcome_unknown'
    || code === RPC_ERROR_CODES.OUTCOME_UNKNOWN
    || code === 'workflow_outcome_unresolved' || code === 'revoke_outcome_unknown'
    // The Project row transport/receipt owner has already classified settlement.
    || code === 'project_account_row_outcome_unknown' || code === 'project_account_row_acknowledgement_invalid';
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

/** Code-only diagnostic shared by the existing Home and daemon log owners. */
export function readUnexpectedActionErrorDiagnosticV1(error: unknown): Readonly<{
  errorClass: ActionErrorClassV1;
  errorCode: string | null;
  httpStatus: number | null;
  stackFrames: readonly Readonly<{ file: string; line: number; column: number }>[];
}> {
  let errorClass: ActionErrorClassV1 = 'UnknownThrownValue';
  let errorCode: string | null = null;
  let httpStatus: number | null = null;
  const stackFrames: Array<{ file: string; line: number; column: number }> = [];
  try {
    errorClass = error instanceof TypeError ? 'TypeError' : error instanceof RangeError ? 'RangeError'
      : error instanceof SyntaxError ? 'SyntaxError' : error instanceof Error ? 'Error' : 'UnknownThrownValue';
    if (error && typeof error === 'object') {
      const name = 'name' in error ? error.name : undefined;
      const parsedClass = ActionErrorClassV1Schema.safeParse(name);
      if (parsedClass.success) errorClass = parsedClass.data;
      const code = 'code' in error ? error.code : 'rpcErrorCode' in error ? error.rpcErrorCode : undefined;
      // Only known public codes; arbitrary fields may be private content.
      if (typeof code === 'string' && (/^P\d{4}$/u.test(code) || [
        'EACCES', 'EPERM', 'ENOENT', 'EEXIST', 'EISDIR', 'EIO', 'ENOSPC', 'EMFILE', 'ENFILE', 'EBUSY', 'EINVAL',
        'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN',
        'ERR_BAD_RESPONSE', 'ERR_INVALID_ARG_VALUE', 'UND_ERR_INVALID_ARG',
        'plugin_exec_system_tool_unavailable', 'guest_payload_missing', 'remote_command_failed',
        'service_unavailable',
        'SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_IOERR', 'SQLITE_FULL', 'SQLITE_CONSTRAINT', 'SQLITE_ERROR',
        'SQLITE_CANTOPEN', 'SQLITE_CORRUPT',
        'session_detail_invalid_response', 'session_detail_projection_unavailable', 'not_authenticated', 'client-upgrade-required',
        'database_transaction_conflict_exhausted', 'database_transaction_timeout', 'database_connection_unavailable',
        'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE', 'socket_connect_timeout', 'socket_disconnected_before_connect', 'socket_destroyed',
        'workspace_sync_child_unavailable',
        'route_conflict', 'invalid_provider_output',
      ].includes(code) || isNodeTlsCertificateErrorCode(code) || Object.values(RPC_ERROR_CODES).some(known => known === code)
        || DeploymentTargetRoleFailureV1Schema.shape.code.safeParse(code).success
        || ManagedRefusalCodeV1Schema.safeParse(code).success
        || (name === 'ManagedMachineControllerError' && (code === 'managed_request_failed'
          || code === 'native_acquisition_unconfirmed')))) errorCode = code;
      // JSON-RPC reserves these protocol/server codes. Preserve only that
      // bounded vocabulary, never native application data or message text.
      if (name === 'JsonRpcApplicationError' && typeof code === 'number' && Number.isInteger(code)
        && ([-32700, -32600, -32601, -32602, -32603].includes(code)
          || (code >= -32099 && code <= -32000))) errorCode = String(code);
      const response = 'response' in error ? error.response : undefined;
      // Only the Home's known availability vocabulary may cross from an HTTP
      // body. An arbitrary server error/code can itself contain private data.
      const data = response && typeof response === 'object' && 'data' in response ? response.data : undefined;
      if ((errorCode === null || errorCode === 'ERR_BAD_RESPONSE') && data && typeof data === 'object') {
        const serverCodes = ['error' in data ? data.error : undefined, 'code' in data ? data.code : undefined];
        for (const serverCode of serverCodes) {
          if (serverCode === 'database_transaction_conflict_exhausted' || serverCode === 'database_transaction_timeout'
            || serverCode === 'database_connection_unavailable') {
            errorCode = serverCode;
            break;
          }
        }
      }
      const status = response && typeof response === 'object' && 'status' in response ? response.status
        : 'status' in error ? error.status : undefined;
      if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) httpStatus = status;
      const stack = 'stack' in error ? error.stack : undefined;
      const message = 'message' in error ? error.message : undefined;
      // V8 renders the entire (possibly multiline) message before its frames.
      // Without that exact header, a source-looking line has no established
      // provenance and must not be persisted as a code-only diagnostic.
      const header = typeof name === 'string' && typeof message === 'string'
        ? (name ? (message ? `${name}: ${message}` : name) : message) : undefined;
      const frames = typeof stack === 'string' && header !== undefined && stack.startsWith(`${header}\n`)
        ? stack.slice(header.length + 1).split('\n') : [];
      for (const frame of frames) {
        const pointer = /^\s*at (?:.*\()?((?:file:\/\/\/|\/|[A-Za-z]:[\\/])[\w./\\:@+-]+\.(?:[cm]?js|tsx?)):(\d+):(\d+)\)?$/u.exec(frame);
        if (pointer) stackFrames.push({ file: pointer[1], line: Number(pointer[2]), column: Number(pointer[3]) });
      }
    }
  } catch { /* Hostile Error accessors cannot replace the original failure. */ }
  return { errorClass, errorCode, httpStatus, stackFrames };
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
export function createActionExecuteFailureError(result: ActionExecuteFailure): Error & ActionExecuteFailure & Readonly<{ code: string }> {
  const failure = projectActionExecuteFailure(result);
  return Object.assign(new Error(failure.error), failure, { code: failure.errorCode });
}

/**
 * A present person (or their approver) answered an Action's confirmation or approval with "no":
 * `approval_rejected` is an explicit rejection, `approval_canceled` is the dialog or request being
 * withdrawn. Either way the Action did not run and nothing failed, so a caller that has no reason to
 * tell the two apart stays quiet. This is the one predicate over those codes; callers that present
 * the two differently (for example "rejected" versus "canceled" wording) still read the code itself.
 */
export function isActionApprovalDeclinedErrorCode(code: unknown): boolean {
  return code === 'approval_rejected' || code === 'approval_canceled';
}

/**
 * A person turned this Action off in Settings, Actions: it did not run and nothing failed. In-app
 * callers present a calm notice that leads to that setting instead of an error, and this is the one
 * predicate over that code.
 */
export function isActionTurnedOffErrorCode(code: unknown): boolean {
  return code === 'action_disabled';
}
