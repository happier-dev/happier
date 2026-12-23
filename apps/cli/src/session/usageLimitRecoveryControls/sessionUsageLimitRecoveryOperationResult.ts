import { normalizeSessionUsageLimitRecoveryOperationResultV1, SessionUsageLimitRecoveryOperationResultV1Schema } from '@happier-dev/protocol/sessions/control/sessionUsageLimitRecoveryOperationResultV1';
import type { ConnectedServiceUxDiagnosticV1, SessionUsageLimitRecoveryOperationResultErrorStatusV1, SessionUsageLimitRecoveryOperationResultOkStatusV1, SessionUsageLimitRecoveryOperationResultV1 } from '@happier-dev/protocol';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { isRpcError, isRpcMethodNotAvailableError } from '@happier-dev/protocol/rpcErrors';
import { isAxiosError } from 'axios';
import { isNetworkConnectionErrorCode } from '@/api/client/classifyServerEndpointError';

type ResultMetadata = Record<string, unknown>;

type ResultWithLocalMetadata = SessionUsageLimitRecoveryOperationResultV1 & Readonly<{
  metadata?: ResultMetadata;
}>;

export type ExplicitUserPromptRecoveryDecision =
  | Readonly<{ status: 'ready' }>
  | Readonly<{ status: 'waiting' | 'action_required' | 'unavailable'; errorCode: string }>;

function readRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readMetadata(value: unknown): ResultMetadata | null {
  const raw = readRecord(value);
  const metadata = readRecord(raw?.metadata);
  return metadata;
}

function attachLocalMetadata(
  result: SessionUsageLimitRecoveryOperationResultV1,
  metadata: ResultMetadata | null | undefined,
): ResultWithLocalMetadata {
  if (!metadata) return result;
  return Object.defineProperty({ ...result }, 'metadata', {
    enumerable: false,
    configurable: false,
    writable: false,
    value: metadata,
  }) as ResultWithLocalMetadata;
}

export function normalizeUsageLimitRecoveryOperationResult(
  value: unknown,
  params: Readonly<{
    sessionId?: string | null;
    metadata?: ResultMetadata | null;
  }> = {},
): ResultWithLocalMetadata {
  const result = normalizeSessionUsageLimitRecoveryOperationResultV1(value, {
    sessionId: params.sessionId,
  });
  return attachLocalMetadata(result, params.metadata ?? readMetadata(value));
}

/** Preserve the reset outcome when a subsequent recovery step cannot settle. */
export function reportResetLifecycleChange(result: ResultWithLocalMetadata, errorCode: string, cause?: unknown): ResultWithLocalMetadata {
  return { ...result, diagnostics: { ...result.diagnostics, recoveryLifecycleErrorCode: readActionErrorCodeV1(cause) ?? errorCode } };
}

/** An unreached Machine stays unavailable. A typed refusal from Home or the Machine keeps its own cause. */
export function projectUsageLimitRecoveryMachineFailure(error: unknown): Readonly<{ ok: false; errorCode: string; error: string }> {
  const typed = isRpcMethodNotAvailableError(error) || isAxiosError(error) ? null
    : (isRpcError(error) ? error.failureCause?.errorCode : null) ?? readActionErrorCodeV1(error);
  const errorCode = typed && !isNetworkConnectionErrorCode(typed)
    ? typed : 'session_usage_limit_recovery_control_target_machine_unavailable';
  return { ok: false, errorCode, error: errorCode };
}

export function resolveExplicitUserPromptRecoveryDecision(params: Readonly<{
  sessionId: string;
  result: unknown;
  hasBlockingRecoveryEvidence: boolean;
}>): ExplicitUserPromptRecoveryDecision {
  const normalized = normalizeUsageLimitRecoveryOperationResult(params.result, {
    sessionId: params.sessionId,
  });

  if (normalized.ok) {
    if (normalized.status === 'waiting') {
      return { status: 'waiting', errorCode: 'session_user_message_recovery_pending' };
    }
    if (
      normalized.status === 'ready'
      || normalized.status === 'resumed'
      || normalized.status === 'cancelled'
      || normalized.status === 'already_ready'
      || normalized.status === 'no_recovery_needed'
    ) {
      return { status: 'ready' };
    }
    return {
      status: 'action_required',
      errorCode: 'session_user_message_recovery_action_required',
    };
  }

  const recoveryIsAbsent = normalized.status === 'inactive'
    || normalized.errorCode === 'unsupported_session_runtime_method';
  if (recoveryIsAbsent && !params.hasBlockingRecoveryEvidence) {
    return { status: 'ready' };
  }
  if (normalized.status === 'malformed_response' || normalized.status === 'session_unreachable') {
    return { status: 'unavailable', errorCode: normalized.errorCode };
  }
  return { status: 'action_required', errorCode: normalized.errorCode };
}

export function buildUsageLimitRecoveryOperationSuccess(
  params: Readonly<{
    sessionId: string;
    status: SessionUsageLimitRecoveryOperationResultOkStatusV1;
    issueFingerprint?: string;
    retryAfterMs?: number;
    uxDiagnostic?: ConnectedServiceUxDiagnosticV1;
    metadata?: ResultMetadata | null;
  }>,
): ResultWithLocalMetadata {
  return attachLocalMetadata(
    SessionUsageLimitRecoveryOperationResultV1Schema.parse({
      ok: true,
      status: params.status,
      sessionId: params.sessionId,
      ...(params.issueFingerprint ? { issueFingerprint: params.issueFingerprint } : {}),
      ...(typeof params.retryAfterMs === 'number' ? { retryAfterMs: params.retryAfterMs } : {}),
      ...(params.uxDiagnostic ? { uxDiagnostic: params.uxDiagnostic } : {}),
    }),
    params.metadata,
  );
}

export function buildUsageLimitRecoveryOperationError(
  params: Readonly<{
    errorCode: string;
    status: SessionUsageLimitRecoveryOperationResultErrorStatusV1;
    sessionId?: string | null;
    issueFingerprint?: string;
    retryAfterMs?: number;
    uxDiagnostic?: ConnectedServiceUxDiagnosticV1;
    metadata?: ResultMetadata | null;
  }>,
): ResultWithLocalMetadata {
  return attachLocalMetadata(
    SessionUsageLimitRecoveryOperationResultV1Schema.parse({
      ok: false,
      status: params.status,
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      errorCode: params.errorCode,
      ...(params.issueFingerprint ? { issueFingerprint: params.issueFingerprint } : {}),
      ...(typeof params.retryAfterMs === 'number' ? { retryAfterMs: params.retryAfterMs } : {}),
      ...(params.uxDiagnostic ? { uxDiagnostic: params.uxDiagnostic } : {}),
    }),
    params.metadata,
  );
}
