import { asRecord, normalizeNonNegativeInteger, normalizeString } from './openCodeParsing.js';

export type OpenCodeRetryStatusError = Error & Readonly<{
  code: 'opencode_session_retry' | 'provider_endpoint_unreachable';
  type: 'opencode_session_retry';
  retryAfterMs?: number;
  nextRetryAtMs?: number;
  metadata?: Readonly<{ attempt: number }>;
  allowanceCode?: 'FreeUsageLimitError' | 'GoUsageLimitError';
  providerId?: string;
}>;

export function buildOpenCodeRetryStatusError(status: unknown): OpenCodeRetryStatusError | null {
  const record = asRecord(status);
  if (!record || normalizeString(record.type) !== 'retry') return null;

  const message = normalizeString(record.message) || 'OpenCode session is waiting before retrying';
  // OpenCode 1.19.0 exposes this pre-response transport error in V1 retry status as a message.
  const endpointUnreachable = message === 'Cannot connect to API: Unable to connect. Is the computer able to access the url?';
  const nextRetryAtMs = normalizeNonNegativeInteger(record.next);
  const attempt = normalizeNonNegativeInteger(record.attempt);
  // OpenCode's retry action encodes the original provider allowance error.
  const action = asRecord(record.action);
  const allowanceCode = action?.reason === 'free_tier_limit' ? 'FreeUsageLimitError'
    : action?.reason === 'account_rate_limit' ? 'GoUsageLimitError' : undefined;
  const providerId = normalizeString(action?.provider);
  const error = new Error(endpointUnreachable ? 'The Provider endpoint is unreachable.' : message) as OpenCodeRetryStatusError;
  error.name = 'OpenCodeRetryStatusError';
  Object.defineProperties(error, {
    code: { value: endpointUnreachable ? 'provider_endpoint_unreachable' : 'opencode_session_retry', enumerable: true },
    type: { value: 'opencode_session_retry', enumerable: true },
    ...(allowanceCode ? { allowanceCode: { value: allowanceCode } } : {}),
    ...(providerId ? { providerId: { value: providerId } } : {}),
  });
  if (nextRetryAtMs !== null) {
    const retryAfterMs = Math.max(0, nextRetryAtMs - Date.now());
    Object.defineProperties(error, {
      nextRetryAtMs: { value: nextRetryAtMs, enumerable: true },
      retryAfterMs: { value: retryAfterMs, enumerable: true },
    });
  }
  if (attempt !== null) {
    Object.defineProperty(error, 'metadata', {
      value: Object.freeze({ attempt }),
      enumerable: true,
    });
  }
  return error;
}
