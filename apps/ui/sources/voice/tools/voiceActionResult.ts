import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { COMPUTER_CAPTURE_ACTION_ID, COMPUTER_INPUT_ACTION_ID, COMPUTER_QUERY_ACTION_ID, isSessionSpawnNewActionIdV1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { isRecord } from '@happier-dev/protocol/common/records';
import { utf8ByteLength } from '@happier-dev/protocol/bugs/reports/utf8';
import { normalizeSpawnSessionErrorDetail } from '@happier-dev/protocol/spawnSession';
import { SessionMessageReplyMutationResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { ComputerActionResultV1Schema, ComputerCaptureResponseV1Schema, ComputerQueryResponseV1Schema } from '@happier-dev/protocol/computer/v1';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { SessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { PrimaryTurnStatusV1, SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { readSessionSpawnNewFailure, resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { splitVoiceApprovalAsk, type VoiceApprovalAsk } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { resolveSessionMemoryOffSpokenOutcome } from '@/voice/context/spokenActionOutcome';
import type { VoiceSpawnAlternative } from './actionImpl/sessionSpawnAlternative';

export type VoiceSpawnObservedSession = Readonly<{
  id: string;
  latestTurnStatus: PrimaryTurnStatusV1;
  lastRuntimeIssue?: Pick<SessionRuntimeIssueV1, 'code'>;
}>;

/**
 * LiveKit reliable data packets admit 64 KiB. The SDK JSON-encodes the serialized
 * callback output, at most doubling its UTF-8 size by escaping quotes/backslashes.
 * Reserve the actual call-id envelope and the larger generic Action success wrapper.
 */
export function voiceToolDiscoveryResultByteBudget(callId = ''): number {
  const packetBytes = utf8ByteLength(JSON.stringify({ type: 'client_tool_result', tool_call_id: callId,
    result: '', is_error: false }));
  const successWrapperBytes = utf8ByteLength(JSON.stringify({ ok: true, result: null })) - 'null'.length;
  return Math.floor((64 * 1024 - packetBytes) / 2) - successWrapperBytes;
}

export function jsonOk(payload?: Record<string, unknown>): string {
  return JSON.stringify({ ok: true, ...(payload ?? {}) });
}

export function jsonError(errorCode: string, errorMessage?: string, payload?: Record<string, unknown>): string {
  return JSON.stringify({
    ok: false,
    errorCode,
    errorMessage: (errorMessage ?? errorCode) || 'unknown_error',
    ...(payload ?? {}),
  });
}

function jsonOkFromUnknown(value: unknown): string {
  if (isRecord(value)) {
    if (typeof value.ok === 'boolean') return JSON.stringify(value);
    return jsonOk(value);
  }
  return jsonOk({ result: value });
}

export function readVoiceActionNestedFailure(actionId: ActionId, value: unknown): Extract<ActionExecuteResult, { ok: false }> | null {
  const carrier = isRecord(value) ? value : {};
  if (carrier.ok === false && carrier.status === 'partial') return null;
  const computerSchema = actionId === COMPUTER_INPUT_ACTION_ID ? ComputerActionResultV1Schema
    : actionId === COMPUTER_CAPTURE_ACTION_ID ? ComputerCaptureResponseV1Schema
    : actionId === COMPUTER_QUERY_ACTION_ID ? ComputerQueryResponseV1Schema : undefined;
  const computer = computerSchema?.safeParse(value);
  if (computer?.success) {
    const settlement = computer.data;
    if (settlement.status === 'failed') return { ok: false, errorCode: settlement.code, error: settlement.code };
    if (settlement.status === 'target_selection_required') {
      return { ok: false, errorCode: settlement.status, error: settlement.status };
    }
    if (settlement.status === 'interrupted') {
      const errorCode = settlement.completion === 'unknown'
        ? 'outcome_unknown'
        : settlement.interruptionCause ?? settlement.code ?? 'tool_cancelled';
      const inputResult = 'inputResult' in settlement ? settlement.inputResult : undefined;
      return {
        ok: false,
        errorCode,
        error: errorCode,
        ...(settlement.code === undefined && inputResult === undefined
          ? {}
          : { details: {
              ...(settlement.code === undefined ? {} : { code: settlement.code }),
              ...(inputResult === undefined ? {} : { inputResult }),
            } }),
      };
    }
  }
  if (actionId === 'session.message.reply') {
    const reply = SessionMessageReplyMutationResultV1Schema.safeParse(value);
    if (reply.success && !reply.data.ok) {
      return { ok: false, errorCode: reply.data.error, error: reply.data.error };
    }
  }
  if (carrier.success === false) {
    const errorCode = String(carrier.errorCode ?? carrier.code ?? 'unknown_error');
    return {
      ok: false,
      errorCode,
      error: errorCode,
      ...(carrier.details === undefined ? {} : { details: carrier.details }),
    };
  }
  if (carrier.ok !== false) return null;
  return {
    ok: false,
    errorCode: String(carrier.errorCode ?? 'unknown_error'),
    error: String(carrier.errorMessage ?? carrier.errorCode ?? 'unknown_error'),
    ...(carrier.details === undefined ? {} : { details: carrier.details }),
  };
}

/** Remove this serializer's spoken spawn context before the canonical Action wire check. */
export function projectVoiceActionExecutionResult(actionId: ActionId, value: unknown): unknown {
  if (!isSessionSpawnNewActionIdV1(actionId) || !isRecord(value)) return value;
  if (value.ok !== false && (value.ok !== true || !isRecord(value.result) || value.result.type !== 'error')) return value;
  const { agentTarget: _agentTarget, alternativeAgent: _alternativeAgent, errorMessage: _errorMessage, ...execution } = value;
  return execution;
}

export function serializeVoiceActionExecuteResult(
  actionId: ActionId,
  result: ActionExecuteResult & VoiceApprovalAsk,
  options?: Readonly<{
    failurePayload?: Record<string, unknown>;
    executedPayload?: Record<string, unknown>;
    canonicalResult?: boolean;
    agentTarget?: AgentExecutionTargetV1;
    alternativeAgent?: VoiceSpawnAlternative;
    spawnFailure?: Extract<SessionSpawnNewActionResultV1, { type: 'error' }> | null;
    spawnObservedSession?: VoiceSpawnObservedSession;
  }>,
): string {
  const spawnFailure = isSessionSpawnNewActionIdV1(actionId)
    ? options?.spawnFailure === undefined ? readSessionSpawnNewFailure(result) : options.spawnFailure
    : null;
  const alternative = options?.alternativeAgent;
  const spawnContext = spawnFailure ? {
    ...(options?.agentTarget ? { agentTarget: options.agentTarget } : {}),
    ...(alternative ? { alternativeAgent: alternative } : {}),
    errorMessage: `${options?.agentTarget ? `${options.agentTarget.identity.localId}: ` : ''}${resolveSessionSpawnNewResultFailureMessage(spawnFailure)}${
      alternative ? ` ${alternative.label} is ready on this Machine. Would you like to use ${alternative.label} instead?` : ''}`,
  } : undefined;
  if (!result.ok) {
    const memoryOff = resolveSessionMemoryOffSpokenOutcome(result);
    if (options?.canonicalResult) {
      return JSON.stringify({ ...result, ...(memoryOff ? { error: memoryOff } : {}), ...spawnContext });
    }
    const details = isRecord(result.details) ? result.details : {};
    const errorDetail = normalizeSpawnSessionErrorDetail(details.errorDetail);
    return jsonError(result.errorCode, memoryOff ?? spawnContext?.errorMessage ?? (options?.agentTarget
      ? `${options.agentTarget.identity.localId}: ${result.errorCode}` : result.errorCode), {
      actionId,
      ...(result.failureCause ? { failureCause: result.failureCause } : {}),
      ...(result.details === undefined ? {} : { details: result.details }),
      ...(options?.agentTarget ? { agentTarget: options.agentTarget } : {}),
      ...spawnContext,
      // The Action-input owner has already projected these content-free repair facts.
      ...(typeof details.sessionId === 'string' ? { sessionId: details.sessionId } : {}),
      ...(errorDetail ? { errorDetail } : {}),
      ...(options?.failurePayload ?? {}),
    });
  }

  const domainResult = isRecord(result.result) ? result.result : {};
  if (spawnContext) {
    // The Action owner validated this settlement; presentation adds the bound
    // Agent without changing the domain result or inferring a startup cause.
    return options?.canonicalResult ? JSON.stringify({ ...result, ...spawnContext }) : jsonOk({ ...domainResult, ...spawnContext });
  }
  if (domainResult.ok === false && domainResult.status === 'partial') {
    return JSON.stringify(options?.canonicalResult ? result : domainResult);
  }

  const nestedFailure = readVoiceActionNestedFailure(actionId, result.result);
  if (nestedFailure) {
    if (options?.canonicalResult) return JSON.stringify(nestedFailure);
    return jsonError(nestedFailure.errorCode, nestedFailure.error, {
      actionId,
      ...(nestedFailure.details === undefined ? {} : { details: nestedFailure.details }),
      ...(options?.failurePayload ?? {}),
    });
  }

  if (options?.spawnObservedSession) {
    const observed = { ...domainResult, session: options.spawnObservedSession };
    return options.canonicalResult ? JSON.stringify({ ...result, result: observed }) : jsonOk(observed);
  }
  if (options?.canonicalResult) {
    const executedPayload = options.executedPayload;
    const pending = result.voiceApprovalGuidance !== undefined
      || (executedPayload !== undefined && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success);
    return JSON.stringify(executedPayload && !pending ? { ...result, result: executedPayload } : result);
  }
  if (result.voiceApprovalGuidance !== undefined) {
    return jsonOk({ ...domainResult, ...splitVoiceApprovalAsk(result).ask });
  }
  if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) {
    return jsonOkFromUnknown(result.result);
  }

  return options?.executedPayload
    ? jsonOk(options.executedPayload)
    : jsonOkFromUnknown(result.result);
}
