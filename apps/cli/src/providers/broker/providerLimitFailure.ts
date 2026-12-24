import type { ConnectedAccountQuotaFailureRequestV1 } from '@happier-dev/protocol';

import { parseRetryAfterHeader } from '@/daemon/connectedServices/quotas/normalization';

const LIMIT_STATUSES: readonly number[] = [402, 403, 429];
/** The longest wait the request-auth wire carries. */
const MAX_RETRY_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Reads which limit a refused request names, by the same rules as the managed
 * gateway's transport (cliproxyapi `lease_transport.go`). Request-auth recovery
 * alone decides what the named limit means for the Account or its pool.
 */
export async function readProviderLimitFailure(response: Readonly<{
  status: number;
  headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  readBody(): Promise<string>;
}>): Promise<ConnectedAccountQuotaFailureRequestV1['normalizedFailure'] | null> {
  const { status } = response;
  if (!LIMIT_STATUSES.includes(status)) return null;
  const body = await response.readBody();
  let error: Readonly<Record<string, unknown>> = {};
  try { error = record(record(JSON.parse(body)).error); } catch { /* An unreadable refusal names no limit. */ }
  const metadata = record(error.metadata);
  const source = text(metadata.limit_source);
  const reason = text(metadata.reason);
  const code = source ? (reason ? `${source}:${reason}` : source) : text(error.code) || text(error.type);
  // The request-auth wire accepts at most 128 characters.
  const providerCode = code.length <= 128 ? code : '';
  // A 403 is about permission unless it names the key's own spending limit.
  if (status !== 429 && !providerCode || status === 403 && metadata.scope !== 'key_limit') return null;
  // A budget names its reset in the body, the free requests of a day only in this header.
  const resetAtMs = source && !metadata.resets_at
    ? Number(response.headers['x-ratelimit-reset'] ?? Number.NaN) : Date.parse(text(metadata.resets_at));
  const { retryAfterMs } = parseRetryAfterHeader(response.headers['retry-after'], { nowMs: Date.now() });
  return { class: 'quota', evidence: { httpStatus: status, limitCategory: status === 429 ? 'rate_limit' : 'usage_limit',
    // The status alone does not say who owns the limit.
    quotaScope: 'unknown', evidenceSource: { kind: 'structured' },
    ...(providerCode ? { providerCode } : {}), ...(Number.isSafeInteger(resetAtMs) && resetAtMs >= 0 ? { resetAtMs } : {}),
    ...(retryAfterMs !== null && retryAfterMs <= MAX_RETRY_AFTER_MS ? { retryAfterMs } : {}) } };
}
