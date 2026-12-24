import {
  addSafeEpochMilliseconds,
  normalizeNonNegativeSafeMilliseconds,
  parseCompactDurationMs,
  parseProviderTimestampMs,
  parseRetryAfterHeader,
  type ProviderResetTiming,
} from './quotaTiming.js';

export type ProviderResetTextEvidenceParser = (
  text: string,
  context: Readonly<{ nowMs: number }>,
) => ProviderResetTiming | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readCaseInsensitive(record: Record<string, unknown> | null, name: string): unknown {
  if (!record) return undefined;
  const expected = name.toLowerCase();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === expected) return value;
  }
  return undefined;
}

function timingFromDuration(value: unknown, nowMs: number): ProviderResetTiming | null {
  const durationMs = parseCompactDurationMs(value);
  const resetAtMs = durationMs === null ? null : addSafeEpochMilliseconds(nowMs, durationMs);
  return durationMs === null || resetAtMs === null ? null : { retryAfterMs: durationMs, resetAtMs };
}

function timingFromSeconds(value: unknown, nowMs: number): ProviderResetTiming | null {
  const text = normalizeString(value);
  const numeric = typeof value === 'number' ? value : text === null ? Number.NaN : Number(text);
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  const durationMs = normalizeNonNegativeSafeMilliseconds(numeric * 1_000);
  const resetAtMs = durationMs === null ? null : addSafeEpochMilliseconds(nowMs, durationMs);
  return durationMs === null || resetAtMs === null ? null : { retryAfterMs: durationMs, resetAtMs };
}

function timingFromMilliseconds(value: unknown): ProviderResetTiming | null {
  const text = normalizeString(value);
  const numeric = typeof value === 'number' ? value : text === null ? Number.NaN : Number(text);
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  const retryAfterMs = normalizeNonNegativeSafeMilliseconds(numeric);
  return retryAfterMs === null ? null : { retryAfterMs, resetAtMs: null };
}

function timingFromTimestamp(value: unknown, nowMs: number): ProviderResetTiming | null {
  const resetAtMs = parseProviderTimestampMs(value);
  const normalizedNowMs = normalizeNonNegativeSafeMilliseconds(nowMs);
  if (resetAtMs === null || normalizedNowMs === null) return null;
  const retryAfterMs = normalizeNonNegativeSafeMilliseconds(Math.max(0, resetAtMs - normalizedNowMs));
  return retryAfterMs === null ? null : { retryAfterMs, resetAtMs };
}

function timingFromEpochMilliseconds(value: unknown, nowMs: number): ProviderResetTiming | null {
  if (typeof value !== 'number') return null;
  const resetAtMs = normalizeNonNegativeSafeMilliseconds(value);
  const normalizedNowMs = normalizeNonNegativeSafeMilliseconds(nowMs);
  if (resetAtMs === null || normalizedNowMs === null) return null;
  const retryAfterMs = normalizeNonNegativeSafeMilliseconds(Math.max(0, resetAtMs - normalizedNowMs));
  return retryAfterMs === null ? null : { retryAfterMs, resetAtMs };
}

function extractResetDelayText(value: unknown): string | null {
  const text = normalizeString(value);
  if (!text) return null;
  // "Try again in ~42 min" (approximate count) and "Server requested 18000s retry delay".
  const match = /\b(?:reset|resets|retry|try again)\s+(?:after|in)\s+~?\s*([0-9][0-9a-zA-Z.\s]*)/iu.exec(text)
    ?? /\b([0-9][0-9.]*\s*(?:ms|s|sec|seconds?|m|min|minutes?|h|hours?))\s+retry\s+delay\b/iu.exec(text);
  return match?.[1]?.trim() ?? null;
}

// google.rpc.ErrorInfo / RetryInfo fields inside error text, in the Go-map rendering
// (`quotaResetDelay:4m42s`) or the HTTP JSON body (`"quotaResetDelay": "4m42s"`).
const EMBEDDED_DELAY_FIELD = /\b(?:quotaResetDelay|retryDelay)"?\s*:\s*"?([^\s\]",}]+)/u;
const EMBEDDED_TIMESTAMP_FIELD = /\bquotaResetTime[Ss]tamp"?\s*:\s*"?([^\s\]",}]+)/u;

function timingFromEmbeddedFields(text: string, nowMs: number): ProviderResetTiming | null {
  return timingFromDuration(EMBEDDED_DELAY_FIELD.exec(text)?.[1], nowMs)
    ?? timingFromTimestamp(EMBEDDED_TIMESTAMP_FIELD.exec(text)?.[1], nowMs);
}

// Z.ai's plan refusals (1308, 1310, 1316 to 1321) name the reset without a zone, on the service's
// UTC+8 clock: recorded answers fit their 5-hour window only that way.
const ZAI_RESET_TEXT = /\b(?:usage limit reached for|weekly\/monthly limit exhausted)\b.*?\bresets? at (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?!\d|\s*(?:z\b|utc|gmt|[+-]\d))/isu;

function timingFromZaiResetText(text: string, nowMs: number): ProviderResetTiming | null {
  const match = ZAI_RESET_TEXT.exec(text);
  return match ? timingFromTimestamp(`${match[1]}T${match[2]}+08:00`, nowMs) : null;
}

// OpenRouter counts an account's free requests per UTC day (openrouter.ai/docs/api_reference/limits).
function timingFromFreeModelDayText(text: string, nowMs: number): ProviderResetTiming | null {
  if (!/\bfree-models-per-day\b/iu.test(text)) return null;
  const now = new Date(nowMs);
  return timingFromEpochMilliseconds(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1), nowMs);
}

function collectStringCandidates(value: unknown, output: string[]): void {
  if (typeof value === 'string') {
    output.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringCandidates(item, output);
    return;
  }
  if (!isRecord(value)) return;
  for (const key of ['message', 'detail', 'details', 'error', 'description']) {
    collectStringCandidates(value[key], output);
  }
}

export function parseProviderResetAt(input: Readonly<{
  nowMs: number;
  headers?: unknown;
  body?: unknown;
  timestampEvidence?: readonly unknown[];
  textEvidenceParsers?: readonly ProviderResetTextEvidenceParser[];
}>): ProviderResetTiming {
  const headers = isRecord(input.headers) ? input.headers : null;
  const body = isRecord(input.body) ? input.body : null;
  const retryAfterMs = readCaseInsensitive(headers, 'retry-after-ms')
    ?? body?.['retry-after-ms']
    ?? body?.retryAfterMs
    ?? body?.retry_after_ms;
  const retryAfterMsTiming = timingFromMilliseconds(retryAfterMs) ?? timingFromDuration(retryAfterMs, input.nowMs);
  if (retryAfterMsTiming) return retryAfterMsTiming;

  const retryAfter = parseRetryAfterHeader(readCaseInsensitive(headers, 'retry-after') ?? body?.['retry-after'], {
    nowMs: input.nowMs,
  });
  if (retryAfter.retryAfterMs !== null || retryAfter.resetAtMs !== null) return retryAfter;

  for (const value of [body?.retryAfterSeconds, body?.retry_after_seconds]) {
    const timing = timingFromSeconds(value, input.nowMs);
    if (timing) return timing;
  }

  for (const value of [
    readCaseInsensitive(headers, 'x-ratelimit-reset-after'),
    body?.quotaResetDelay,
    body?.retryDelay,
    body?.retry_delay,
  ]) {
    const timing = timingFromDuration(value, input.nowMs) ?? timingFromSeconds(value, input.nowMs);
    if (timing) return timing;
  }

  // Keys named in milliseconds are epoch milliseconds, never subject to the seconds/ms heuristic.
  for (const value of [body?.resetsAtMs, body?.resetAtMs]) {
    const timing = timingFromEpochMilliseconds(value, input.nowMs);
    if (timing) return timing;
  }

  for (const value of [
    readCaseInsensitive(headers, 'x-ratelimit-reset'),
    ...(input.timestampEvidence ?? []),
    body?.quotaResetTimeStamp,
    body?.quotaResetTimestamp,
    body?.quota_reset_timestamp,
    body?.resetTime,
    body?.reset_time,
    body?.resetsAt,
    body?.resets_at,
    body?.resetAt,
    body?.reset_at,
  ]) {
    const timing = timingFromTimestamp(value, input.nowMs);
    if (timing) return timing;
  }

  const textCandidates: string[] = [];
  collectStringCandidates(input.body, textCandidates);
  for (const candidate of textCandidates) {
    const embeddedTiming = timingFromEmbeddedFields(candidate, input.nowMs);
    if (embeddedTiming) return embeddedTiming;
    const zaiTiming = timingFromZaiResetText(candidate, input.nowMs);
    if (zaiTiming) return zaiTiming;
    const freeModelDayTiming = timingFromFreeModelDayText(candidate, input.nowMs);
    if (freeModelDayTiming) return freeModelDayTiming;
    for (const parseTextEvidence of input.textEvidenceParsers ?? []) {
      const textEvidenceTiming = parseTextEvidence(candidate, { nowMs: input.nowMs });
      if (textEvidenceTiming) return textEvidenceTiming;
    }
    const timing = timingFromDuration(extractResetDelayText(candidate), input.nowMs);
    if (timing) return timing;
    const timestamp = timingFromTimestamp(candidate, input.nowMs);
    if (timestamp) return timestamp;
  }

  return { retryAfterMs: null, resetAtMs: null };
}
