import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE, RPC_ERROR_CODES } from '../rpc/errorIdentity.js';
import { isNodeTlsCertificateErrorCode } from '../connectivity/nodeTlsCertificateErrorCode.js';
import { ActionErrorClassV1Schema, readActionErrorCodeV1, type ActionErrorClassV1 } from './actionErrorClassV1.js';
import { ActionIdSchema } from './actionIds.js';
import { QualifiedConnectedAccountPurposeBindingAccountTargetV1Schema } from '../connect/connectedAccountPurposeBindings.js';
import { DeploymentTargetRoleFailureV1Schema } from '../plugins/contributions/deploymentTargetRoleFailureV1.js';
import { ManagedRefusalCodeV1Schema } from '../machines/managed/managedRefusalCodeV1.js';
import { REASONING_EFFORT_NOT_ALLOWED, TeamReasoningEffortRefusalV1Schema, type TeamReasoningEffortRefusalV1 } from '../providers/catalog/reasoningEffort.js';
import { WorkflowTargetUnavailableDiagnosticV1Schema, type WorkflowTargetUnavailableDiagnosticV1 } from '../workflows/workflowTargetUnavailableReasonV1.js';
import { WorkflowValidationIssueV1Schema, type WorkflowValidationIssueCode } from '../workflows/workflowValidationIssueV1.js';

import type { openExternalActionRequestV2 } from './externalActionEncryption.js';

/** The failure-cause phase under which a receiving daemon reports an envelope it could not admit. */
export const EXTERNAL_ACTION_ENVELOPE_ADMISSION_PHASE_V1 =
  'external_action.envelope_admission';

/** Where strict opening of an encrypted request stopped (the opener's own phase witness). */
export type ExternalActionStrictOpenPhaseV1 = Parameters<
  NonNullable<Parameters<typeof openExternalActionRequestV2>[0]['onFailure']>
>[0]['phase'];

/**
 * The step a refused envelope stopped at, as a person can act on it: Home's authorization of the
 * request, this Machine preparing the requester's own access, opening the encrypted request, or an
 * operation this Machine does not support.
 */
export type ExternalActionEnvelopeRefusalStepV1 =
  | 'authorization'
  | 'requester'
  | 'open'
  | 'unsupported';

/** A reviewed child's derivation refusal travels as `reviewed_input_<reason>`; the reason is its producer's. */
const REVIEWED_INPUT_PREFIX = 'reviewed_input_';


const STRICT_OPEN_STEP = {
  envelope_parse: 'open',
  envelope_binding: 'open',
  ciphertext_open: 'open',
  plaintext_parse: 'open',
  plaintext_binding: 'open',
  plaintext_limit: 'open',
  limited_api_token: 'authorization',
  contributed_action_admission: 'authorization',
  external_session_cloud_binding: 'authorization',
  browser_session_admission: 'authorization',
  terminal_session_admission: 'authorization',
  machine_runtime_demand: 'authorization',
  reset_admission: 'authorization',
  approval_decision_admission: 'authorization',
  deployment_read_admission: 'authorization',
  deployment_link_admission: 'authorization',
  deployment_metadata_admission: 'authorization',
  deployment_preparation_admission: 'authorization',
  deployment_native_admission: 'authorization',
  registry_app_update_admission: 'authorization',
  project_session_defaults_admission: 'authorization',
  quiet_report_home_read: 'authorization',
  in_place_workspace_admission: 'authorization',
  managed_admission: 'authorization',
  discussion_admission: 'authorization',
  session_batch_admission: 'authorization',
} as const satisfies Record<
  ExternalActionStrictOpenPhaseV1,
  ExternalActionEnvelopeRefusalStepV1
>;

type StrictOpenRefusalReasonV1 =
  `strict_open_${ExternalActionStrictOpenPhaseV1}`;

/**
 * The closed vocabulary for why a receiving daemon refused an envelope it could not admit. Each name is the
 * private phase the refusal already logs; none carries input, keys, digests or paths. A typed code owned by
 * another owner (requester settings, Home refusals) is passed through by its caller and never named here.
 */
const ENVELOPE_REFUSAL_STEP = {
  authorization_required: 'authorization',
  authorization_schema: 'authorization',
  authorization_signing_key: 'authorization',
  authorization_principal: 'authorization',
  authorization_home: 'authorization',
  authorization_receiving_installation: 'authorization',
  authorization_verifier: 'authorization',
  authorization_machine: 'authorization',
  authorization_installation: 'authorization',
  authorization_action: 'authorization',
  authorization_account_mode: 'authorization',
  authorization_envelope_digest: 'authorization',
  authorization_request_id: 'authorization',
  authorization_target: 'authorization',
  opened_input_admission_mismatch: 'authorization',
  requester_operation_read_mismatch: 'requester',
  requester_prepare_unavailable: 'requester',
  requester_prepare_refused: 'requester',
  token_content_access_unavailable: 'requester',
  managed_controller_codec_unopenable: 'open',
  managed_creation_codec_unopenable: 'open',
  reviewed_input_unavailable: 'open',
  encryption_principal_missing: 'open',
  encryption_receiver_mismatch: 'open',
  strict_open_refused: 'open',
  response_seal_material_unusable: 'open',
  protected_operands_unsupported: 'unsupported',
  host_resource_watch_unsupported: 'unsupported',
  invocation_content_unsupported: 'unsupported',
} as const satisfies Record<string, ExternalActionEnvelopeRefusalStepV1>;

export type ExternalActionEnvelopeRefusalReasonV1<ReviewedReason extends string> =
  | keyof typeof ENVELOPE_REFUSAL_STEP
  | StrictOpenRefusalReasonV1
  | `${typeof REVIEWED_INPUT_PREFIX}${ReviewedReason}`;

/**
 * The step of a cause the receiving daemon reported as an envelope refusal, or null when the cause is not one
 * or names a reason this vocabulary does not know (an older or newer daemon).
 */
export function readExternalActionEnvelopeRefusalStepV1(
  cause: ActionFailureCauseV1 | null | undefined,
): ExternalActionEnvelopeRefusalStepV1 | null {
  if (
    !cause ||
    'kind' in cause ||
    cause.phase !== EXTERNAL_ACTION_ENVELOPE_ADMISSION_PHASE_V1
  )
    return null;
  const reason = cause.nativeErrorReason;
  if (!reason) return null;
  if (Object.hasOwn(ENVELOPE_REFUSAL_STEP, reason))
    return ENVELOPE_REFUSAL_STEP[reason as keyof typeof ENVELOPE_REFUSAL_STEP];
  if (reason.startsWith('strict_open_')) {
    const phase = reason.slice('strict_open_'.length);
    return Object.hasOwn(STRICT_OPEN_STEP, phase)
      ? STRICT_OPEN_STEP[phase as ExternalActionStrictOpenPhaseV1]
      : null;
  }
  if (
    reason.startsWith(REVIEWED_INPUT_PREFIX) &&
    reason.length > REVIEWED_INPUT_PREFIX.length
  )
    return 'open';
  return null;
}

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
  /** Derived child invocation request ID when a nested child Action produced this cause. */
  requestId?: string;
  /** Provider-authored code, independent of Happier error classification. */
  nativeErrorCode?: string;
  /** Producer-projected public reason code; never raw vendor close prose. */
  nativeErrorReason?: string;
  /** Private to the requester when the exact detached Run input rejected a Provider key. */
  connectedAccountTarget?: z.infer<typeof QualifiedConnectedAccountPurposeBindingAccountTargetV1Schema>;
  /** SHA-256 of normalized paths relative to the native runtime user's home. */
  codexLaunchPathIdentity?: z.infer<typeof CodexLaunchPathIdentitySchema>;
  /** Only the requester's refused Team Session start carries these values. */
  reasoningEffort?: TeamReasoningEffortRefusalV1;
  diagnostic?: WorkflowTargetUnavailableDiagnosticV1;
  /** Workflow-owned issue code, without authored data or schema paths. */
  workflowInputReason?: WorkflowValidationIssueCode;
  /** Content-free repair facts declared by the saved item authorship refusal. */
  details?: z.infer<typeof SavedContentAuthorshipDetailsV1Schema>;
}>;
export const UNKNOWN_ACTION_FAILURE_CAUSE_V1 = Object.freeze({
  kind: 'unknown', phase: 'dispatch', errorClass: 'UnknownThrownValue', errorCode: 'unknown_failure_cause', httpStatus: null,
} as const);
export type ActionFailureCauseV1 = KnownActionFailureCauseV1 | typeof UNKNOWN_ACTION_FAILURE_CAUSE_V1;
export const ActionFailurePhaseV1Schema = lazyZodSchema(() => z.union([z.literal('dispatch'), z.literal('execution_authorization'), ActionIdSchema,
  z.string().check(z.regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/u))]));

const ActionNativeErrorCodeV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[A-Za-z0-9_.:-]+$/u)));

export const SAVED_CONTENT_AUTHORSHIP_REQUIRED = 'saved_content_authorship_required';
export const SavedContentAuthorshipKindSchema = lazyZodSchema(() => z.enum(['workflow', 'environment', 'domain', 'preset', 'pluginArchive']));
export type SavedContentAuthorshipKind = z.infer<typeof SavedContentAuthorshipKindSchema>;
export const SavedContentAuthorshipDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  savedContentKind: SavedContentAuthorshipKindSchema,
  finishDeviceUpdate: z.optional(z.literal(true)),
}));

export const ActionFailureCauseV1Schema: z.ZodMiniType<ActionFailureCauseV1> = lazyZodSchema(() => z.union([z.strictObject({
  phase: ActionFailurePhaseV1Schema,
  errorClass: ActionErrorClassV1Schema,
  errorCode: z.nullable(z.string()),
  requestId: z.optional(z.string().check(z.minLength(1))),
  nativeErrorCode: z.optional(ActionNativeErrorCodeV1Schema),
  nativeErrorReason: z.optional(ActionNativeErrorCodeV1Schema),
  connectedAccountTarget: z.optional(QualifiedConnectedAccountPurposeBindingAccountTargetV1Schema),
  codexLaunchPathIdentity: z.optional(CodexLaunchPathIdentitySchema),
  reasoningEffort: z.optional(TeamReasoningEffortRefusalV1Schema),
  diagnostic: z.optional(WorkflowTargetUnavailableDiagnosticV1Schema),
  workflowInputReason: z.optional(WorkflowValidationIssueV1Schema.shape.code),
  details: z.optional(SavedContentAuthorshipDetailsV1Schema),
  httpStatus: z.nullable(z.number().check(z.int(), z.minimum(100), z.maximum(599))),
}).check(z.refine(value => value.reasoningEffort === undefined || value.errorCode === REASONING_EFFORT_NOT_ALLOWED),
  z.refine(value => value.connectedAccountTarget === undefined || value.nativeErrorCode === 'provider_endpoint_unauthorized'),
  z.refine(value => value.diagnostic === undefined || value.errorCode === 'target_unavailable'),
  z.refine(value => value.details === undefined || value.errorCode === SAVED_CONTENT_AUTHORSHIP_REQUIRED),
  z.refine(value => value.workflowInputReason === undefined
    || (value.errorCode === 'invalid_input' && value.phase === 'workflow.trigger_admission')),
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
export const ActionFailureCauseV1AnswerSchema: typeof ActionFailureCauseV1Schema =
  createAnswerReadSchema(ActionFailureCauseV1Schema);

/** The same cause validator supplies nested authored Action result schemas. */
export function projectSharedActionFailureCauseV1(cause: ActionFailureCauseV1 | undefined): ActionFailureCauseV1 | undefined {
  if (!cause || !('connectedAccountTarget' in cause)) return cause;
  const { connectedAccountTarget: _privateTarget, ...shared } = cause;
  return shared;
}

export const ActionFailureCauseV1ProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(ActionFailureCauseV1Schema));

/** Optional diagnostic reads degrade explicitly; unknown content is never retained. */
export function readActionFailureCauseV1(value: unknown): ActionFailureCauseV1 {
  const parsed = ActionFailureCauseV1AnswerSchema.safeParse(value);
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
  const requestId = typeof record.requestId === 'string' && record.requestId.length > 0 ? record.requestId : undefined;
  const candidate = { phase: settledPhase, errorClass: settledClass,
    errorCode: record.errorCode, httpStatus: null };
  const code = ActionFailureCauseV1Schema.safeParse(candidate);
  const status = ActionFailureCauseV1Schema.safeParse({ ...candidate, errorCode: null, httpStatus: record.httpStatus });
  return { phase: settledPhase, errorClass: settledClass,
    errorCode: code.success ? code.data.errorCode : null,
    httpStatus: status.success ? status.data.httpStatus : null,
    ...(requestId === undefined ? {} : { requestId }),
    ...(nativeErrorCode === undefined ? {} : { nativeErrorCode }),
    ...(nativeReason.success ? { nativeErrorReason: nativeReason.data } : {}) };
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
        'ERR_BAD_RESPONSE', 'ERR_INVALID_ARG_VALUE', 'ERR_INVALID_URL', 'UND_ERR_INVALID_ARG',
        'plugin_exec_system_tool_unavailable', 'guest_payload_missing', 'remote_command_failed',
        'service_unavailable',
        'SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_IOERR', 'SQLITE_FULL', 'SQLITE_CONSTRAINT', 'SQLITE_ERROR',
        'SQLITE_CANTOPEN', 'SQLITE_CORRUPT',
        'session_detail_invalid_response', 'session_detail_projection_unavailable', 'not_authenticated', 'client-upgrade-required',
        'session_owner_authority_required', 'session_publisher_authority_lost', 'session_transition_divider_unavailable', 'credential_scope_denied',
        'database_transaction_conflict_exhausted', 'database_transaction_timeout', 'database_connection_unavailable',
        'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE', 'socket_connect_timeout', 'socket_disconnected_before_connect', 'socket_destroyed',
        MACHINE_RPC_TIMEOUT_ERROR_CODE,
        'workspace_sync_child_unavailable', 'bundled_plugin_declaration_changed',
        'route_conflict', 'invalid_provider_output', 're_link_required',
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
