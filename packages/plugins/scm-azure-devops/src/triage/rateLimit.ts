import { readTriageResponseHeaderV1 } from '@happier-dev/triage-protocol/v1';
import { parseRetryAfterNotBeforeMsV1 } from '@happier-dev/triage-sources/runtime';

import type { AzureDevOpsRateLimitEvidence } from './types.js';

/**
 * Read Azure DevOps' own rate-limit evidence, case-insensitively, exactly as returned.
 *
 * Nothing here is converted to a deadline and nothing is invented: `remaining`, `limit`,
 * `delay` and `resource` are diagnostics that never authorize a wait or a persisted limiter.
 */
export function readAzureDevOpsRateLimitEvidence(
  headers: Readonly<Record<string, string>>,
): AzureDevOpsRateLimitEvidence {
  return {
    retryAfter: readTriageResponseHeaderV1(headers, 'retry-after'),
    resetEpochSeconds: readNonNegativeNumber(readTriageResponseHeaderV1(headers, 'x-ratelimit-reset')),
    remaining: readNonNegativeNumber(readTriageResponseHeaderV1(headers, 'x-ratelimit-remaining')),
    limit: readNonNegativeNumber(readTriageResponseHeaderV1(headers, 'x-ratelimit-limit')),
    delaySeconds: readNonNegativeNumber(readTriageResponseHeaderV1(headers, 'x-ratelimit-delay')),
    resource: readTriageResponseHeaderV1(headers, 'x-ratelimit-resource'),
  };
}

/**
 * Convert provider evidence into one absolute epoch-millisecond fact using the injected clock.
 *
 * Explicit `Retry-After` wins; otherwise a valid **future** `X-RateLimit-Reset` is used. With
 * neither, the result is `null` — Azure publishes no documented minimum, so inventing one
 * would be a guessed schedule rather than provider evidence.
 *
 * The instant is Azure's own and is not bounded here. Azure can return a reset far ahead, but
 * how long we are willing to wait on a provider statement is one pacing policy owned by the
 * single consumer that honours it (`plugins/triage` `refresh/refreshEligibility.ts`); a
 * source-owned ceiling here would be one of five owners of the same rule and would hide a
 * skewed reset from the one place that can bound it for every source.
 */
export function resolveAzureDevOpsRetryNotBeforeMs(
  evidence: AzureDevOpsRateLimitEvidence,
  nowMs: number,
): number | null {
  if (!Number.isFinite(nowMs)) return null;

  const retryAfterMs = parseRetryAfterNotBeforeMsV1(evidence.retryAfter, nowMs);
  if (retryAfterMs !== null) {
    return retryAfterMs;
  }
  if (evidence.resetEpochSeconds !== null) {
    const resetMs = evidence.resetEpochSeconds * 1000;
    if (resetMs > nowMs) return Math.round(resetMs);
  }
  return null;
}

function readNonNegativeNumber(raw: string | null): number | null {
  if (raw === null) return null;
  if (!/^\d+(?:\.\d+)?$/u.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}
