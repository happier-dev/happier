import { classifyProviderLimitEvidence } from '@happier-dev/plugin-sdk/connected-accounts';
import { readProviderErrorDiagnosticFacts } from '@happier-dev/plugin-sdk/sessions';
import { readRecord, trimStringValue } from '../wire/fields.js';

export type CodexAppServerErrorPayload = Readonly<{
  message: string | null;
  providerResponseMessage: string | null;
  hasStructuredProviderError: boolean;
  additionalDetails: string | null;
  codexErrorInfo: string | null;
  upstreamErrorCode?: string;
  upstreamErrorType?: string;
  transportFailureWithoutResponse: boolean;
  httpStatus?: number;
  requestId?: string;
}>;

export function isCodexModelUnavailableCode(code: unknown): code is 'model_not_found' | 'model_not_supported' {
  return code === 'model_not_found' || code === 'model_not_supported';
}

/** Project only closed model and recognized vendor identifiers into turn diagnostics. */
export function readCodexUpstreamDiagnosticCode(value: unknown): string | undefined {
  const { code } = readProviderErrorDiagnosticFacts({ code: value });
  if (isCodexModelUnavailableCode(code)) return code;
  const evidence = classifyProviderLimitEvidence({ code }).provenance;
  return evidence.kind === 'structured' ? evidence.providerCode : undefined;
}

function readCodexUpstreamIdentifierCandidate(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  return typeof value === 'string' ? value : undefined;
}

export function readCodexAppServerErrorPayload(
  value: unknown,
): CodexAppServerErrorPayload | null {
  const record = readRecord(value);
  if (!record) return null;

  const directError = readRecord(record.error);
  const turn = readRecord(record.turn);
  const turnError = readRecord(turn?.error);
  const data = readRecord(record.data);
  const dataTurn = readRecord(data?.turn);
  const error =
    directError ??
    turnError ??
    readRecord(data?.error) ??
    readRecord(dataTurn?.error) ??
    data ??
    (typeof record.message === 'string' ? record : null) ??
    (value instanceof Error ? record : null);
  if (!error) return null;

  const errorInfo = error.codexErrorInfo ?? error.codex_error_info;
  const structuredInfo = readRecord(errorInfo);
  // Native rust-v0.162.1 v2/shared.rs: all four transport variants carry
  // optional HTTP status; admit them through the same structured reader.
  const transportError = [
    [
      'HttpConnectionFailed',
      structuredInfo?.httpConnectionFailed ??
        structuredInfo?.http_connection_failed,
    ],
    [
      'ResponseStreamConnectionFailed',
      structuredInfo?.responseStreamConnectionFailed ??
        structuredInfo?.response_stream_connection_failed,
    ],
    [
      'ResponseStreamDisconnected',
      structuredInfo?.responseStreamDisconnected ??
        structuredInfo?.response_stream_disconnected,
    ],
    [
      'ResponseTooManyFailedAttempts',
      structuredInfo?.responseTooManyFailedAttempts ??
        structuredInfo?.response_too_many_failed_attempts,
    ],
  ].find(([, details]) => readRecord(details));
  const httpFailure = readRecord(transportError?.[1]);
  const httpStatus =
    httpFailure?.httpStatusCode ?? httpFailure?.http_status_code;
  // Codex 0.162.1 can embed the upstream JSON in a native diagnostic string.
  // Decode the envelope when it survives native formatting.
  const message = trimStringValue(error.message) ?? (value instanceof Error ? value.message : null);
  let upstreamEnvelope = readRecord(error.error);
  let providerResponseMessage: string | null = null;
  if (!upstreamEnvelope && message) {
    const start = message.indexOf('{');
    const end = message.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        upstreamEnvelope = readRecord(readRecord(JSON.parse(message.slice(start, end + 1)))?.error);
        if (start === 0 && end === message.length - 1) {
          providerResponseMessage = trimStringValue(upstreamEnvelope?.message);
        }
      } catch {
        /* Malformed provider text supplies no structured evidence. */
      }
    }
  }

  const upstreamError = upstreamEnvelope ?? error;
  const requestId = trimStringValue(error.requestId ?? error.request_id);
  // The native modelNotFound variant carries the refusal without HTTP transport details.
  const upstreamErrorCode = errorInfo === 'modelNotFound'
    ? 'model_not_found'
    : readCodexUpstreamIdentifierCandidate(upstreamError.code ?? upstreamError.errorCode ?? upstreamError.providerErrorCode);
  const upstreamType = readCodexUpstreamIdentifierCandidate(upstreamError.type ?? upstreamError.errorType);
  const upstreamErrorType = upstreamType ?? (typeof errorInfo === 'string' ? errorInfo : undefined);
  return {
    ...(requestId ? { requestId } : {}),
    message,
    providerResponseMessage,
    hasStructuredProviderError: upstreamEnvelope !== null || upstreamErrorCode !== undefined || upstreamType !== undefined,
    additionalDetails: trimStringValue(
      error.additionalDetails ?? error.additional_details,
    ),
    codexErrorInfo: transportError
      ? trimStringValue(transportError[0])
      : trimStringValue(errorInfo),
    ...(upstreamErrorCode === undefined ? {} : { upstreamErrorCode }),
    ...(upstreamErrorType === undefined ? {} : { upstreamErrorType }),
    // Retry exhaustion alone does not identify the cause. These native
    // transport variants without an HTTP response do identify endpoint loss.
    transportFailureWithoutResponse: httpFailure !== null &&
      (httpStatus === null || httpStatus === undefined) &&
      transportError?.[0] !== 'ResponseTooManyFailedAttempts',
    ...(typeof httpStatus === 'number' &&
    Number.isInteger(httpStatus) &&
    httpStatus >= 100 &&
    httpStatus <= 599
      ? { httpStatus }
      : {}),
  };
}
