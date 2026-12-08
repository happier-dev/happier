export type ConnectedServiceQuotaObservationRecency =
  | 'incoming_newer'
  | 'same'
  | 'incoming_older'
  | 'incoming_future';

function normalizeTimestamp(value: number): number | null {
  return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
}

/** Zero is reserved for an addressable quota record that has no provider observation yet. */
export function hasConnectedServiceQuotaObservationTime(observedAtMs: number | undefined): observedAtMs is number {
  return observedAtMs !== undefined && observedAtMs > 0;
}

export function wasConnectedServiceQuotaObserved(snapshot: Readonly<{ state: string; observedAtMs: number }>): boolean {
  return snapshot.state !== 'not_loaded' && hasConnectedServiceQuotaObservationTime(snapshot.observedAtMs);
}

export function isConnectedServiceQuotaObservationAtOrBeforeNow(input: Readonly<{
  observedAtMs: number;
  nowMs: number;
}>): boolean {
  const observedAtMs = normalizeTimestamp(input.observedAtMs);
  const nowMs = normalizeTimestamp(input.nowMs);
  return observedAtMs !== null && nowMs !== null && observedAtMs <= nowMs;
}

/** The exclusive end of the observation's freshness window. */
export function resolveConnectedServiceQuotaFreshUntilMs(
  observedAtMs: number | null | undefined,
  maxAgeMs: number | undefined,
): number | null {
  const observed = observedAtMs == null ? null : normalizeTimestamp(observedAtMs);
  const maxAge = maxAgeMs === undefined ? null : normalizeTimestamp(maxAgeMs);
  return observed === null || maxAge === null ? null : observed + maxAge;
}

export function hasConnectedServiceQuotaFreshnessExpired(freshUntilMs: number | null, nowMs: number): boolean {
  return freshUntilMs !== null && freshUntilMs <= nowMs;
}

type ConnectedServiceQuotaObservationFreshness = Readonly<{
  observedAtMs: number;
  nowMs: number;
  maxAgeMs: number;
}>;

/** When a currently fresh observation loses its authority, or null if already unavailable. */
export function readFreshConnectedServiceQuotaObservationUntilMs(input: ConnectedServiceQuotaObservationFreshness): number | null {
  const observedAtMs = normalizeTimestamp(input.observedAtMs);
  const nowMs = normalizeTimestamp(input.nowMs);
  const freshUntilMs = resolveConnectedServiceQuotaFreshUntilMs(observedAtMs, input.maxAgeMs);
  return observedAtMs !== null
    && nowMs !== null
    && freshUntilMs !== null
    && observedAtMs <= nowMs
    && !hasConnectedServiceQuotaFreshnessExpired(freshUntilMs, nowMs) ? freshUntilMs : null;
}

export function isConnectedServiceQuotaObservationFresh(input: ConnectedServiceQuotaObservationFreshness): boolean {
  return readFreshConnectedServiceQuotaObservationUntilMs(input) !== null;
}

/**
 * Compare quota observation time from the current clock's perspective. Future-dated incoming
 * observations are non-authoritative, while a current observation supersedes a retained future
 * timestamp so a single clock jump cannot poison recency indefinitely.
 */
export function compareConnectedServiceQuotaObservationRecency(input: Readonly<{
  existingObservedAtMs: number;
  incomingObservedAtMs: number;
  nowMs: number;
}>): ConnectedServiceQuotaObservationRecency {
  const existingObservedAtMs = normalizeTimestamp(input.existingObservedAtMs);
  const incomingObservedAtMs = normalizeTimestamp(input.incomingObservedAtMs);
  const nowMs = normalizeTimestamp(input.nowMs);
  if (incomingObservedAtMs === null || nowMs === null || incomingObservedAtMs > nowMs) {
    return 'incoming_future';
  }
  if (existingObservedAtMs === null || existingObservedAtMs > nowMs) return 'incoming_newer';
  if (incomingObservedAtMs > existingObservedAtMs) return 'incoming_newer';
  if (incomingObservedAtMs < existingObservedAtMs) return 'incoming_older';
  return 'same';
}
