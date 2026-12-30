import type { ProviderAccountUsageSnapshotV1 } from './providerAccountUsagePrimitives.js';
import { PROVIDER_ACCOUNT_USAGE_DAY_MS, ProviderAccountUsageRecordIdSchema } from './providerAccountUsagePrimitives.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { isConnectedServiceQuotaObservationFresh, resolveConnectedServiceQuotaFreshUntilMs } from './quotaObservationTime.js';
import type { ConnectedServiceQuotaMeterV1 } from './connectedServiceSchemas.js';
import type { ProviderAccountUsageDaySummaryV1 } from './providerAccountUsageDaySummary.js';

export const ProviderAccountUsagePaceWindowV1Schema = lazyZodSchema(() => z.strictObject({
  recordId: ProviderAccountUsageRecordIdSchema, meterId: z.string().check(z.minLength(1)),
  resetAtMs: z.number().check(z.int(), z.nonnegative()), windowStartAtMs: z.number().check(z.int(), z.nonnegative()), windowDurationMs: z.number().check(z.int(), z.positive()),
}));
export type ProviderAccountUsagePaceWindowV1 = z.infer<typeof ProviderAccountUsagePaceWindowV1Schema>;
export const ProviderAccountUsagePaceV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('available'), window: ProviderAccountUsagePaceWindowV1Schema, usedFraction: z.number().check(z.nonnegative()), elapsedFraction: z.number().check(z.positive(), z.maximum(1)), evenPaceFraction: z.number().check(z.positive(), z.maximum(1)), pace: z.number().check(z.nonnegative()), projectedResetUtilizationFraction: z.number().check(z.nonnegative()), qualification: z.enum(['confirmed', 'estimated']), sampleCount: z.number().check(z.int(), z.positive()), empiricalRange: z.optional(z.strictObject({ min: z.number().check(z.nonnegative()), max: z.number().check(z.nonnegative()) })),
    observedCurve: z.optional(z.array(z.strictObject({ observedAtMs: z.number().check(z.int(), z.nonnegative()), usedFraction: z.number().check(z.nonnegative()) }))),
    depletesAtMs: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))),
  }),
  z.strictObject({ status: z.literal('unavailable'), reason: z.enum(['not_loaded','stale','unknown_window','zero_elapsed','outside_window','unknown_utilization','inconsistent_counters','counter_reset','reset_changed','denominator_changed','entitlement_changed','non_renewing_end']) }),
]));
export type ProviderAccountUsagePaceV1 = z.infer<typeof ProviderAccountUsagePaceV1Schema>;
/** Observations and entitlement facts required by the pace owner. */
export type ProviderAccountUsagePaceReading = Pick<ProviderAccountUsageSnapshotV1,
  'recordId' | 'fetchedAtMs' | 'observedAtMs' | 'staleAfterMs' | 'state' | 'confidence' | 'planLabel' | 'subscription' | 'meters'>;
const ProviderAccountUsageBestUsedWeekV1Schema = lazyZodSchema(() => z.strictObject({
  window: ProviderAccountUsagePaceWindowV1Schema,
  usedFraction: z.number().check(z.minimum(0), z.maximum(1)),
  meterLabel: z.string(),
  planLabel: z.optional(z.string()),
}));
type ProviderAccountUsageBestUsedWeek = z.infer<typeof ProviderAccountUsageBestUsedWeekV1Schema>;

export const ProviderAccountUsageUnusedCapacityV1Schema = lazyZodSchema(() => z.strictObject({
  historyStatus: z.enum(['not_loaded', 'unavailable', 'partial', 'returned_page']),
  bestUsedWeek: z.optional(ProviderAccountUsageBestUsedWeekV1Schema),
  windows: z.array(z.strictObject({ window: ProviderAccountUsagePaceWindowV1Schema, value: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('available'), unusedAmount: z.number().check(z.nonnegative()), unusedFraction: z.number().check(z.minimum(0), z.maximum(1)), unit: z.string().check(z.minLength(1)), observedAtMs: z.number().check(z.int(), z.nonnegative()), sampleCount: z.number().check(z.int(), z.positive()), qualification: z.enum(['confirmed', 'estimated']), method: z.enum(['terminal_observation', 'linear_pace_at_last_observation']) }),
    z.strictObject({ status: z.literal('insufficient_basis'), reason: z.string().check(z.minLength(1)) }),
  ]) })),
}));

export function readProviderAccountUsageMeterWindow(meter: ConnectedServiceQuotaMeterV1) {
  const reset = meter.resetAtMs;
  const legacyReset = meter.resetsAt;
  const resetAtMs = reset ?? legacyReset;
  const duration = meter.windowDurationMs;
  if (resetAtMs == null || duration == null || duration <= 0 || resetAtMs < duration) return null;
  if (reset != null && legacyReset != null && reset !== legacyReset) return null;
  return { resetAtMs, windowStartAtMs: resetAtMs - duration, windowDurationMs: duration };
}

function readSnapshotComparison(snapshot: ProviderAccountUsagePaceReading) {
  const subscription = snapshot.subscription;
  return { planLabel: snapshot.planLabel ?? null, status: subscription?.status ?? null, renewal: subscription?.renewal ?? null,
    periodStartAtMs: subscription?.currentPeriodStartAtMs ?? null, periodEndAtMs: subscription?.currentPeriodEndAtMs ?? null };
}

/** Operands for one derivation pass; never retained across quota reads or clock changes. */
export class ProviderAccountUsageDerivationOperands {
  private readonly windows = new Map<ConnectedServiceQuotaMeterV1, ReturnType<typeof readProviderAccountUsageMeterWindow>>();
  private readonly snapshots = new Map<ProviderAccountUsagePaceReading, ReturnType<typeof readSnapshotComparison>>();
  private readonly denominators = new Map<ConnectedServiceQuotaMeterV1, string>();

  readWindow(meter: ConnectedServiceQuotaMeterV1) {
    const value = this.windows.get(meter);
    if (value !== undefined) return value;
    const window = readProviderAccountUsageMeterWindow(meter);
    this.windows.set(meter, window);
    return window;
  }

  readSnapshot(snapshot: ProviderAccountUsagePaceReading) {
    let value = this.snapshots.get(snapshot);
    if (!value) { value = readSnapshotComparison(snapshot); this.snapshots.set(snapshot, value); }
    return value;
  }

  readDenominator(meter: ConnectedServiceQuotaMeterV1): string {
    let value = this.denominators.get(meter);
    if (value === undefined) {
      value = JSON.stringify([meter.limit, meter.unit, meter.modelId ?? null, meter.providerLimitId ?? null, meter.limitScope ?? null, meter.scope ?? null]);
      this.denominators.set(meter, value);
    }
    return value;
  }
}

export function resolveProviderAccountUsagePaceWindow(snapshot: ProviderAccountUsagePaceReading, meterId: string, operands?: ProviderAccountUsageDerivationOperands): ProviderAccountUsagePaceWindowV1 | null {
  const meter = snapshot.meters.find(value => value.meterId === meterId);
  if (!meter) return null;
  const window = operands ? operands.readWindow(meter) : readProviderAccountUsageMeterWindow(meter);
  return window ? { recordId: snapshot.recordId, meterId, resetAtMs: window.resetAtMs,
    windowStartAtMs: window.windowStartAtMs, windowDurationMs: window.windowDurationMs } : null;
}

// Retained Codex five-hour clocks moved up to 24 s on a continuous usage curve.
// The smallest confirmed rollover moved 18,000 s and the nearest early-reset-shaped
// change moved 1,648 s with an uncertain Account. A 60 s tolerance separates these.
const PROVIDER_RESET_DRIFT_MS = 60_000;

/** Clock comparison for an already qualified scope. A short meter still has distinct cycles. */
export function sameProviderAccountUsageResetClock(left: number | null, right: number | null, durationMs?: number): boolean {
  if (left === null || right === null) return left === right;
  const driftMs = Math.abs(left - right);
  return driftMs <= PROVIDER_RESET_DRIFT_MS && (durationMs === undefined || driftMs < durationMs / 2);
}

/** A serialized observation identifier for transport. Compare window identity with its first reading. */
export function providerAccountUsagePaceWindowIdentityKey(window: ProviderAccountUsagePaceWindowV1): string {
  return JSON.stringify([window.recordId, window.meterId, window.windowStartAtMs, window.resetAtMs, window.windowDurationMs]);
}

export function sameProviderAccountUsagePaceWindow(anchor: ProviderAccountUsagePaceWindowV1, candidate: ProviderAccountUsagePaceWindowV1): boolean {
  return anchor.recordId === candidate.recordId && anchor.meterId === candidate.meterId
    && anchor.windowDurationMs === candidate.windowDurationMs
    && sameProviderAccountUsageResetClock(anchor.resetAtMs, candidate.resetAtMs, anchor.windowDurationMs);
}

export function providerAccountUsagePaceWindowScopeKey(window: ProviderAccountUsagePaceWindowV1): string {
  return JSON.stringify([window.recordId, window.meterId]);
}

/** Compare within the caller's qualified scope, always with the group's first admitted clock. */
export class ProviderAccountUsageWindowGroups<T> {
  private readonly byScope = new Map<string, { anchor: number | null; duration: number | undefined; value: T }[]>();
  private readonly admitted: T[] = [];

  find(scope: string, resetAtMs: number | null, durationMs?: number, qualifies: (value: T) => boolean = () => true): T | undefined {
    return this.byScope.get(scope)?.find(group => group.duration === durationMs && qualifies(group.value)
      && sameProviderAccountUsageResetClock(group.anchor, resetAtMs, durationMs))?.value;
  }

  add(scope: string, resetAtMs: number | null, durationMs: number | undefined, value: T): T {
    const group = { anchor: resetAtMs, duration: durationMs, value };
    const existing = this.byScope.get(scope);
    if (existing) existing.push(group);
    else this.byScope.set(scope, [group]);
    this.admitted.push(value);
    return value;
  }

  values(): readonly T[] {
    return this.admitted;
  }
}

export type ProviderAccountUsageRecentHistoryRangesV1 =
  | Readonly<{ status: 'available'; ranges: Readonly<{ startAtMs: number; endAtMs: number }>[] }>
  | Readonly<{ status: 'unavailable'; reason: 'unknown_window' | 'unproven_clock_bounds' }>;

/** All admitted summary days and missing-day coverage are required, independently of the displayed range. */
export function resolveProviderAccountUsageRecentHistoryRangesV1(input: Readonly<{
  current: ProviderAccountUsageSnapshotV1 | null; daySummaries: readonly ProviderAccountUsageDaySummaryV1[];
  missingDays?: readonly Readonly<{ dayStartAtMs: number }>[]; nowMs: number; includeResetWitness?: boolean;
}>): ProviderAccountUsageRecentHistoryRangesV1 {
  const current = input.current;
  if (!current) return { status: 'unavailable', reason: 'unknown_window' };
  const operands = new ProviderAccountUsageDerivationOperands();
  const windows = current.meters.flatMap(meter => {
    if (input.includeResetWitness) {
      const window = resolveProviderAccountUsagePaceWindow(current, meter.meterId, operands);
      return window ? [window] : [];
    }
    const pace = deriveProviderAccountUsagePace({ snapshot: current, meterId: meter.meterId, nowMs: input.nowMs }, operands);
    return pace.status === 'available' ? [pace.window] : [];
  });
  if (!windows.length && !current.meters.some(meter => resolveProviderAccountUsagePaceWindow(current, meter.meterId, operands))) {
    return { status: 'unavailable', reason: 'unknown_window' };
  }
  if (input.missingDays?.length || input.daySummaries.some(day => !day.observedAtRange)) {
    return { status: 'unavailable', reason: 'unproven_clock_bounds' };
  }
  // History can rule out a provisional pace, but cannot revive a
  // reading that already failed the pace owner's current-window checks.
  if (!windows.length) return { status: 'available', ranges: [] };
  const endAtMs = Math.max(input.nowMs, current.fetchedAtMs) + 1;
  const startAtMs = Math.min(...windows.map(window => window.windowStartAtMs));
  const ranges = startAtMs < endAtMs ? [{ startAtMs, endAtMs }] : [];
  // The accepted witness can itself precede its provider-clock window.
  ranges.push({ startAtMs: current.fetchedAtMs, endAtMs: current.fetchedAtMs + 1 });
  for (const day of input.daySummaries) {
    const observed = day.observedAtRange!;
    if (windows.some(window => observed.endAtMs > window.windowStartAtMs && observed.startAtMs <= current.observedAtMs)) {
      ranges.push({ startAtMs: day.dayStartAtMs, endAtMs: day.dayStartAtMs + PROVIDER_ACCOUNT_USAGE_DAY_MS });
    }
  }
  const merged: { startAtMs: number; endAtMs: number }[] = [];
  for (const range of ranges.sort((left, right) => left.startAtMs - right.startAtMs)) {
    const previous = merged.at(-1);
    if (previous && range.startAtMs <= previous.endAtMs) previous.endAtMs = Math.max(previous.endAtMs, range.endAtMs);
    else merged.push({ ...range });
  }
  return { status: 'available', ranges: merged };
}

/**
 * Clock interval in which unchanged observations have the same pace/ended-window facts. Not read authority.
 * `boundaries: 'windows'` leaves out the current observation's freshness boundary: only window resets,
 * whose ended-window facts need the history a read projects.
 */
export function getProviderAccountUsageDerivationInterval(input: Readonly<{
  current: ProviderAccountUsageSnapshotV1 | null; history: readonly ProviderAccountUsageSnapshotV1[]; nowMs: number;
  boundaries?: 'all' | 'windows';
}>): Readonly<{ fromMs: number; untilMs: number }> | null {
  if (!Number.isFinite(input.nowMs) || input.nowMs < 0) return null;
  let fromMs = 0;
  let untilMs = Number.POSITIVE_INFINITY;
  const boundary = (atMs: number) => {
    if (!Number.isFinite(atMs) || atMs < 0) return;
    if (atMs <= input.nowMs) fromMs = Math.max(fromMs, atMs);
    else untilMs = Math.min(untilMs, atMs);
  };
  if (input.current) {
    if (input.boundaries !== 'windows') {
      boundary(input.current.observedAtMs);
      const freshUntilMs = resolveConnectedServiceQuotaFreshUntilMs(input.current.observedAtMs, input.current.staleAfterMs);
      if (freshUntilMs !== null) boundary(freshUntilMs);
    }
    for (const meter of input.current.meters) {
      const window = resolveProviderAccountUsagePaceWindow(input.current, meter.meterId);
      if (window) boundary(window.resetAtMs);
    }
  }
  // Unused capacity includes a historical window only once it actually ends,
  // including meters no longer present in the current observation.
  for (const snapshot of input.history) for (const meter of snapshot.meters) {
    const window = resolveProviderAccountUsagePaceWindow(snapshot, meter.meterId);
    if (window) boundary(window.resetAtMs);
  }
  return { fromMs, untilMs };
}

function fraction(meter: ConnectedServiceQuotaMeterV1): number | null {
  if (meter.status === 'unavailable') return null;
  if (meter.used != null && meter.limit != null) return meter.limit > 0 && meter.used >= 0 ? meter.used / meter.limit : null;
  if (meter.usedPct != null) return meter.usedPct / 100;
  if (meter.utilizationPct != null) return meter.utilizationPct / 100;
  if (meter.remainingPct != null) return 1 - meter.remainingPct / 100;
  return null;
}

type UsageCurveObservations = Map<number, { usedFraction: number; min: number; max: number }>;

function addUsageCurveObservation(observations: UsageCurveObservations, observedAtMs: number, usedFraction: number): void {
  const sameClock = observations.get(observedAtMs);
  observations.set(observedAtMs, {
    usedFraction,
    min: Math.min(sameClock?.min ?? usedFraction, usedFraction),
    max: Math.max(sameClock?.max ?? usedFraction, usedFraction),
  });
}

type UsageCurvePoint = Readonly<{ observedAtMs: number; usedFraction: number }>;

function readUsageCurveEvidence(observations: UsageCurveObservations):
  { points: UsageCurvePoint[] } | { counterDrop: readonly [UsageCurvePoint, UsageCurvePoint] } {
  const points: UsageCurvePoint[] = [];
  let priorObservedAtMs = 0;
  let priorHigh = Number.NEGATIVE_INFINITY;
  for (const [observedAtMs, observed] of [...observations].sort(([left], [right]) => left - right)) {
    // Equal provider clocks give no ordering, but each reading is evidence for later clocks.
    if (observed.min < priorHigh) return { counterDrop: [
      { observedAtMs: priorObservedAtMs, usedFraction: priorHigh }, { observedAtMs, usedFraction: observed.min },
    ] };
    priorObservedAtMs = observedAtMs;
    priorHigh = observed.max;
    points.push({ observedAtMs, usedFraction: observed.usedFraction });
  }
  return { points };
}

/** Preserve the actual observations establishing a drop when the day endpoint no longer shows it. */
export function findProviderAccountUsageCounterDropWitnesses(window: ProviderAccountUsagePaceWindowV1,
  samples: readonly ProviderAccountUsageSnapshotV1[]): ProviderAccountUsageSnapshotV1[] {
  if (samples.length < 2) return [];
  const observations: UsageCurveObservations = new Map();
  const usedFraction = (snapshot: ProviderAccountUsageSnapshotV1) => {
    const meter = snapshot.meters.find(value => value.meterId === window.meterId);
    return meter ? fraction(meter) : null;
  };
  for (const sample of samples) {
    if (sample.observedAtMs < window.windowStartAtMs || sample.observedAtMs > window.resetAtMs) continue;
    const used = usedFraction(sample);
    if (used !== null) addUsageCurveObservation(observations, sample.observedAtMs, used);
  }
  const evidence = readUsageCurveEvidence(observations);
  if ('points' in evidence) return [];
  return evidence.counterDrop.map(point => samples.find(sample =>
    sample.observedAtMs === point.observedAtMs && usedFraction(sample) === point.usedFraction)!);
}

function hasInconsistentCounters(meter: ConnectedServiceQuotaMeterV1): boolean {
  if (meter.remaining == null || meter.limit == null || meter.used == null) return false;
  const total = meter.used + meter.remaining;
  // Decimal credits permit representation/addition error, not a percentage
  // discrepancy or a product quota threshold.
  const roundingError = Number.EPSILON * Math.abs(meter.used) + Number.EPSILON * Math.abs(meter.remaining) + Number.EPSILON * Math.abs(meter.limit);
  return !Number.isFinite(total) || Math.abs(total - meter.limit) > roundingError;
}

function exceedsNonRenewingEntitlement(snapshot: ProviderAccountUsagePaceReading, window: ProviderAccountUsagePaceWindowV1): boolean {
  const subscription = snapshot.subscription;
  return subscription?.renewal === 'off' && subscription.currentPeriodEndAtMs != null && subscription.currentPeriodEndAtMs < window.resetAtMs;
}

/** Shared pace/reset comparability; cycle dates themselves are checked by the caller. */
export function readProviderAccountUsageWindowComparabilityReason(input: Readonly<{ previous: ProviderAccountUsageSnapshotV1; current: ProviderAccountUsageSnapshotV1; meterId: string }>, operands = new ProviderAccountUsageDerivationOperands()): 'unknown_window' | 'entitlement_changed' | 'denominator_changed' | null {
  return compareWindowObservations(input.current, input.meterId, operands)(input.previous);
}

/** One limit window under unchanged terms. A plan that ends before the reset still has one window, just no forecast. */
export function sharesProviderAccountUsageWindowTerms(input: Readonly<{ previous: ProviderAccountUsageSnapshotV1; current: ProviderAccountUsageSnapshotV1; meterId: string }>, operands = new ProviderAccountUsageDerivationOperands()): boolean {
  return compareWindowTerms(input.current, input.meterId, operands)(input.previous) === null;
}

function compareWindowObservations(current: ProviderAccountUsagePaceReading, meterId: string, operands: ProviderAccountUsageDerivationOperands) {
  const compareTerms = compareWindowTerms(current, meterId, operands);
  const window = resolveProviderAccountUsagePaceWindow(current, meterId, operands);
  const endsBeforeReset = window !== null && exceedsNonRenewingEntitlement(current, window);
  return (previous: ProviderAccountUsageSnapshotV1) => {
    const reason = compareTerms(previous);
    return reason !== 'unknown_window' && endsBeforeReset ? 'entitlement_changed' : reason;
  };
}

function compareWindowTerms(current: ProviderAccountUsagePaceReading, meterId: string, operands: ProviderAccountUsageDerivationOperands) {
  // A missing label is neutral. Keep the first label actually supplied in this comparison.
  let witnessedPlanLabel: string | null = null;
  return (previous: ProviderAccountUsageSnapshotV1): 'unknown_window' | 'entitlement_changed' | 'denominator_changed' | null => {
    const before = previous.meters.find(value => value.meterId === meterId);
    const after = current.meters.find(value => value.meterId === meterId);
    if (previous.recordId !== current.recordId || !before || !after) return 'unknown_window';
    const previousFacts = operands.readSnapshot(previous);
    const currentFacts = operands.readSnapshot(current);
    const observedLabel = witnessedPlanLabel ?? currentFacts.planLabel;
    const planLabelChanged = previousFacts.planLabel !== null && observedLabel !== null
      && previousFacts.planLabel !== observedLabel;
    if (planLabelChanged || previousFacts.status !== currentFacts.status
      || previousFacts.renewal !== currentFacts.renewal) return 'entitlement_changed';
    const previousPeriod = previous.subscription;
    const currentPeriod = current.subscription;
    if (previousFacts.periodStartAtMs !== currentFacts.periodStartAtMs || previousFacts.periodEndAtMs !== currentFacts.periodEndAtMs) {
      // Billing dates and quota reset dates can run on different clocks.
      const previousEnd = previousFacts.periodEndAtMs;
      const currentStart = currentFacts.periodStartAtMs;
      const currentEnd = currentFacts.periodEndAtMs;
      const samePlan = previousFacts.planLabel !== null && previousFacts.planLabel === currentFacts.planLabel;
      const renewed = previousPeriod?.status === 'subscribed' && currentPeriod?.status === 'subscribed'
        && previousPeriod.renewal === 'on' && currentPeriod.renewal === 'on'
        && previousEnd !== null && currentEnd !== null
        && previous.observedAtMs <= previousEnd && previousPeriod.observedAtMs < previousEnd
        && previousEnd <= current.observedAtMs && previousEnd <= currentPeriod.observedAtMs
        && current.observedAtMs < currentEnd && currentPeriod.observedAtMs < currentEnd
        && (currentStart === null || (previousEnd <= currentStart && currentStart <= Math.min(current.observedAtMs, currentPeriod.observedAtMs)))
        && (samePlan || currentStart === previousEnd);
      if (!renewed) return 'entitlement_changed';
    }
    if (operands.readDenominator(before) !== operands.readDenominator(after)) return 'denominator_changed';
    witnessedPlanLabel = observedLabel ?? previousFacts.planLabel;
    return null;
  };
}

/** A ratio at the witnessed observation, not an assumed extrapolation to now. */
export function deriveProviderAccountUsagePace(input: Readonly<{ snapshot: ProviderAccountUsagePaceReading; meterId: string; nowMs: number; history?: readonly ProviderAccountUsageSnapshotV1[] }>, operands = new ProviderAccountUsageDerivationOperands()): ProviderAccountUsagePaceV1 {
  return deriveWitnessedPace(input, false, operands);
}

export type ProviderAccountUsageHeadroomV1 =
  | Readonly<{ status: 'available'; window: ProviderAccountUsagePaceWindowV1; remainingFraction: number; qualification: 'confirmed' | 'estimated' }>
  | Extract<ProviderAccountUsagePaceV1, { status: 'unavailable' }>;

/** Present quota needs a witnessed meter and window, but not positive elapsed time for a forecast. */
export function deriveProviderAccountUsageHeadroom(input: Readonly<{ snapshot: ProviderAccountUsageSnapshotV1; meterId: string; nowMs: number }>): ProviderAccountUsageHeadroomV1 {
  const { snapshot, meterId, nowMs } = input;
  if (snapshot.state === 'not_loaded' || snapshot.state === 'loaded_empty') return { status: 'unavailable', reason: 'not_loaded' };
  if (snapshot.state !== 'loaded_data' || !isConnectedServiceQuotaObservationFresh({ observedAtMs: snapshot.observedAtMs, nowMs, maxAgeMs: snapshot.staleAfterMs })) return { status: 'unavailable', reason: 'stale' };
  const window = resolveProviderAccountUsagePaceWindow(snapshot, meterId);
  if (!window) return { status: 'unavailable', reason: 'unknown_window' };
  if (exceedsNonRenewingEntitlement(snapshot, window)) return { status: 'unavailable', reason: 'non_renewing_end' };
  if (snapshot.observedAtMs < window.windowStartAtMs || snapshot.observedAtMs > window.resetAtMs || nowMs >= window.resetAtMs) return { status: 'unavailable', reason: 'outside_window' };
  const meter = snapshot.meters.find(value => value.meterId === meterId)!;
  const used = fraction(meter);
  if (used === null) return { status: 'unavailable', reason: 'unknown_utilization' };
  if (hasInconsistentCounters(meter)) return { status: 'unavailable', reason: 'inconsistent_counters' };
  return { status: 'available', window, remainingFraction: Math.max(0, Math.min(1, 1 - used)),
    qualification: snapshot.confidence === 'confirmed' && meter.status === 'ok' ? 'confirmed' : 'estimated' };
}

/** The accepted B lifecycle reset witness, shared by notifications and recorded-history projections. */
export function hasProviderAccountUsageWitnessedReset(input: Readonly<{ previous: ProviderAccountUsageSnapshotV1; current: ProviderAccountUsageSnapshotV1; meterId: string; nowMs: number }>, operands = new ProviderAccountUsageDerivationOperands()): boolean {
  const { previous, current, meterId, nowMs } = input;
  if (previous.recordId !== current.recordId || previous.observedAtMs >= current.observedAtMs
    || previous.state !== 'loaded_data' || current.state !== 'loaded_data'
    || !isConnectedServiceQuotaObservationFresh({ observedAtMs: current.observedAtMs, nowMs, maxAgeMs: current.staleAfterMs })) return false;
  const beforeWindow = resolveProviderAccountUsagePaceWindow(previous, meterId, operands);
  const afterWindow = resolveProviderAccountUsagePaceWindow(current, meterId, operands);
  if (!beforeWindow || !afterWindow || afterWindow.windowDurationMs !== beforeWindow.windowDurationMs
    || sameProviderAccountUsagePaceWindow(beforeWindow, afterWindow)
    || !sameProviderAccountUsageResetClock(beforeWindow.resetAtMs, afterWindow.windowStartAtMs, beforeWindow.windowDurationMs)) return false;
  const before = deriveProviderAccountUsagePace({ snapshot: previous, meterId, nowMs: previous.observedAtMs }, operands);
  const after = deriveProviderAccountUsagePace({ snapshot: current, meterId, nowMs }, operands);
  return (before.status === 'available' || before.reason === 'zero_elapsed'
      || (before.reason === 'outside_window' && previous.observedAtMs === beforeWindow.resetAtMs))
    && (after.status === 'available' || after.reason === 'zero_elapsed')
    && readProviderAccountUsageWindowComparabilityReason({ previous, current, meterId }, operands) === null;
}

function deriveWitnessedPace(input: Readonly<{ snapshot: ProviderAccountUsagePaceReading; meterId: string; nowMs: number; history?: readonly ProviderAccountUsageSnapshotV1[] }>, terminal: boolean, operands: ProviderAccountUsageDerivationOperands): ProviderAccountUsagePaceV1 {
  const { snapshot, meterId, nowMs } = input;
  const unavailable = (reason: Extract<ProviderAccountUsagePaceV1, { status: 'unavailable' }>['reason']): ProviderAccountUsagePaceV1 => ({ status: 'unavailable', reason });
  if (snapshot.state === 'not_loaded' || snapshot.state === 'loaded_empty') return unavailable('not_loaded');
  if (snapshot.state !== 'loaded_data' || !isConnectedServiceQuotaObservationFresh({ observedAtMs: snapshot.observedAtMs, nowMs, maxAgeMs: snapshot.staleAfterMs })) return unavailable('stale');
  const window = resolveProviderAccountUsagePaceWindow(snapshot, meterId, operands);
  if (!window) return unavailable('unknown_window');
  if (exceedsNonRenewingEntitlement(snapshot, window)) return unavailable('non_renewing_end');
  const elapsedFraction = (snapshot.observedAtMs - window.windowStartAtMs) / window.windowDurationMs;
  if (elapsedFraction === 0) return unavailable('zero_elapsed');
  if (elapsedFraction < 0 || elapsedFraction > 1 || (terminal ? nowMs > window.resetAtMs : nowMs >= window.resetAtMs)) return unavailable('outside_window');
  const meter = snapshot.meters.find(value => value.meterId === meterId)!;
  const usedFraction = fraction(meter);
  if (usedFraction == null) return unavailable('unknown_utilization');
  if (hasInconsistentCounters(meter)) return unavailable('inconsistent_counters');
  const rates = new Map<string, number>();
  const observations: UsageCurveObservations = new Map();
  const compare = compareWindowObservations(snapshot, meterId, operands);
  let first = window;
  let firstFetchedAtMs = Infinity;
  const windows: ProviderAccountUsagePaceWindowV1[] = [];
  for (const previous of input.history ?? []) {
    if (previous.recordId !== snapshot.recordId || previous.observedAtMs > snapshot.observedAtMs || previous.observedAtMs < window.windowStartAtMs) continue;
    // Equal provider clocks share one curve point. Only readings already fetched can qualify it.
    if (previous.observedAtMs === snapshot.observedAtMs && previous.fetchedAtMs > snapshot.fetchedAtMs) continue;
    const previousMeter = previous.meters.find(value => value.meterId === meterId);
    if (!previousMeter) continue;
    const previousWindow = resolveProviderAccountUsagePaceWindow(previous, meterId, operands);
    // A completed cycle can have its final observation at the next cycle's
    // exact start. It is not a sample of the current actual window.
    if (previousWindow && previous.observedAtMs <= previousWindow.resetAtMs
      && (previousWindow.resetAtMs <= window.windowStartAtMs
        || (previousWindow.windowDurationMs === window.windowDurationMs
          && sameProviderAccountUsageResetClock(previousWindow.resetAtMs, window.windowStartAtMs, window.windowDurationMs)))) continue;
    const incompatible = compare(previous);
    if (incompatible) return unavailable(incompatible);
    if (!previousWindow) return unavailable('unknown_window');
    if (previous.fetchedAtMs < firstFetchedAtMs) {
      first = previousWindow;
      firstFetchedAtMs = previous.fetchedAtMs;
    }
    windows.push(previousWindow);
    if (hasInconsistentCounters(previousMeter)) return unavailable('inconsistent_counters');
    const previousFraction = fraction(previousMeter);
    if (previousFraction == null) continue;
    addUsageCurveObservation(observations, previous.observedAtMs, previousFraction);
    const previousElapsed = (previous.observedAtMs - window.windowStartAtMs) / window.windowDurationMs;
    if (previousElapsed > 0 && previousElapsed <= 1) rates.set(JSON.stringify([previous.observedAtMs, previousFraction]), previousFraction / previousElapsed);
  }
  if (!sameProviderAccountUsagePaceWindow(first, window) || windows.some(candidate => !sameProviderAccountUsagePaceWindow(first, candidate))) {
    return unavailable('reset_changed');
  }
  const pace = usedFraction / elapsedFraction;
  rates.set(JSON.stringify([snapshot.observedAtMs, usedFraction]), pace);
  addUsageCurveObservation(observations, snapshot.observedAtMs, usedFraction);
  const curve = readUsageCurveEvidence(observations);
  if ('counterDrop' in curve) return unavailable('counter_reset');
  const depletesAtMs = pace > 1 ? Math.round(window.windowStartAtMs + window.windowDurationMs / pace) : null;
  const values = [...rates.values()];
  return { status: 'available', window, usedFraction, elapsedFraction, evenPaceFraction: elapsedFraction, pace, projectedResetUtilizationFraction: pace, qualification: snapshot.confidence === 'confirmed' && meter.status === 'ok' ? 'confirmed' : 'estimated', sampleCount: values.length, ...(values.length > 1 ? { empiricalRange: { min: Math.min(...values), max: Math.max(...values) } } : {}),
    observedCurve: curve.points,
    depletesAtMs: depletesAtMs !== null && depletesAtMs < window.resetAtMs ? depletesAtMs : null,
  };
}

function inUsageHistoryAdmissionOrder(history: readonly ProviderAccountUsageSnapshotV1[]): readonly ProviderAccountUsageSnapshotV1[] {
  const byFetchedAt = (left: ProviderAccountUsageSnapshotV1, right: ProviderAccountUsageSnapshotV1) => left.fetchedAtMs - right.fetchedAtMs;
  return history.some((snapshot, index) => index > 0 && byFetchedAt(history[index - 1]!, snapshot) > 0)
    ? [...history].sort(byFetchedAt) : history;
}

/** Returned accepted history only; a pre-reset projection is never a measured loss. */
export function deriveProviderAccountUsageUnusedCapacity(input: Readonly<{ history?: readonly ProviderAccountUsageSnapshotV1[]; partial?: boolean; nowMs: number }>, operands = new ProviderAccountUsageDerivationOperands()): z.infer<typeof ProviderAccountUsageUnusedCapacityV1Schema> {
  const groups = new ProviderAccountUsageWindowGroups<{ meterId: string; samples: ProviderAccountUsageSnapshotV1[] }>();
  for (const snapshot of inUsageHistoryAdmissionOrder(input.history ?? [])) for (const meter of snapshot.meters) {
    const window = resolveProviderAccountUsagePaceWindow(snapshot, meter.meterId, operands);
    if (!window) continue;
    const key = providerAccountUsagePaceWindowScopeKey(window);
    // One ended window has one answer. Readings that cannot be compared make it insufficient below.
    const group = groups.find(key, window.resetAtMs, window.windowDurationMs)
      ?? groups.add(key, window.resetAtMs, window.windowDurationMs, { meterId: meter.meterId, samples: [] });
    group.samples.push(snapshot);
  }
  let bestUsedWeek: ProviderAccountUsageBestUsedWeek | undefined;
  const windows = [...groups.values()].flatMap<z.infer<typeof ProviderAccountUsageUnusedCapacityV1Schema>['windows'][number]>(({ meterId, samples }) => {
    // A failed refresh repeats the last reading at the same time. The measured one speaks for the window.
    const sorted = [...samples].sort((a, b) => a.observedAtMs - b.observedAtMs
      || Number(a.state === 'loaded_data') - Number(b.state === 'loaded_data'));
    const latest = sorted[sorted.length - 1]!;
    // Close and report the window with the latest exact provider reading.
    const window = resolveProviderAccountUsagePaceWindow(latest, meterId, operands)!;
    if (window.resetAtMs > input.nowMs) return [];
    const insufficient = (reason: string) => [{ window, value: { status: 'insufficient_basis' as const, reason } }];
    const compare = compareWindowObservations(latest, meterId, operands);
    for (const previous of sorted.slice(0, -1)) {
      const incompatible = compare(previous);
      if (incompatible) return insufficient(incompatible);
    }
    const meter = latest.meters.find(value => value.meterId === meterId)!;
    if (meter.limit == null || meter.limit <= 0 || meter.used == null || !meter.unit) return insufficient('unknown_denominator');
    const terminal = latest.observedAtMs === window.resetAtMs;
    const pace = deriveWitnessedPace({ snapshot: latest, meterId, nowMs: latest.observedAtMs, history: sorted }, terminal, operands);
    if (pace.status === 'unavailable') return insufficient(pace.reason);
    const usedFraction = pace.projectedResetUtilizationFraction;
    // A terminal reading at the limit can qualify. An earlier witnessed hit cannot.
    if (window.windowDurationMs === 7 * PROVIDER_ACCOUNT_USAGE_DAY_MS && usedFraction <= 1
      && (!bestUsedWeek || preferBestUsedWeek(usedFraction, window.resetAtMs, bestUsedWeek))
      && !pace.observedCurve?.some(point => point.observedAtMs < window.resetAtMs && point.usedFraction >= 1)) {
      bestUsedWeek = { window, usedFraction, meterLabel: meter.label, ...(latest.planLabel ? { planLabel: latest.planLabel } : {}) };
    }
    const unusedFraction = Math.max(0, 1 - usedFraction);
    return [{ window, value: { status: 'available', unusedAmount: unusedFraction * meter.limit, unusedFraction, unit: meter.unit,
      observedAtMs: latest.observedAtMs, sampleCount: pace.sampleCount, qualification: terminal ? pace.qualification : 'estimated' as const,
      method: terminal ? 'terminal_observation' : 'linear_pace_at_last_observation' } }];
  });
  return { historyStatus: input.history === undefined ? 'not_loaded' : input.partial ? 'partial' : 'returned_page',
    windows, ...(bestUsedWeek ? { bestUsedWeek } : {}) };
}

function preferBestUsedWeek(usedFraction: number, resetAtMs: number, best: ProviderAccountUsageBestUsedWeek): boolean {
  return usedFraction > best.usedFraction || usedFraction === best.usedFraction && resetAtMs > best.window.resetAtMs;
}

export function projectProviderAccountUsageBestUsedWeek(
  reads: readonly Readonly<{ unusedCapacity?: { bestUsedWeek?: ProviderAccountUsageBestUsedWeek } }>[] | undefined,
): ProviderAccountUsageBestUsedWeek | undefined {
  let best: ProviderAccountUsageBestUsedWeek | undefined;
  for (const { unusedCapacity } of reads ?? []) {
    const week = unusedCapacity?.bestUsedWeek;
    if (week && (!best || preferBestUsedWeek(week.usedFraction, week.window.resetAtMs, best))) best = week;
  }
  return best;
}

export const ProviderAccountUsageEarlierWindowCurvesV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('unavailable'), reason: z.enum(['not_loaded', 'unknown_window']) }),
  z.strictObject({ status: z.literal('available'),
    curves: z.array(z.strictObject({ window: ProviderAccountUsagePaceWindowV1Schema,
      points: z.array(z.strictObject({ elapsedFraction: z.number().check(z.minimum(0), z.maximum(1)), usedFraction: z.number().check(z.nonnegative()) })) })),
    excluded: z.array(z.strictObject({ window: ProviderAccountUsagePaceWindowV1Schema,
      reason: z.enum(['unknown_window', 'entitlement_changed', 'denominator_changed', 'reset_changed', 'inconsistent_counters', 'counter_reset', 'single_reading']) })),
  }),
]));
export type ProviderAccountUsageEarlierWindowCurvesV1 = z.infer<typeof ProviderAccountUsageEarlierWindowCurvesV1Schema>;

/**
 * Earlier ended windows of the current record's meter as curves for a "usual week" comparison. Window
 * identity and comparability are the pace owner's own; nothing is averaged or forecast here.
 */
export function deriveProviderAccountUsageEarlierWindowCurves(input: Readonly<{ current: ProviderAccountUsageSnapshotV1; meterId: string; history?: readonly ProviderAccountUsageSnapshotV1[] }>, operands = new ProviderAccountUsageDerivationOperands()): ProviderAccountUsageEarlierWindowCurvesV1 {
  if (input.history === undefined) return { status: 'unavailable', reason: 'not_loaded' };
  const currentWindow = resolveProviderAccountUsagePaceWindow(input.current, input.meterId, operands);
  if (!currentWindow) return { status: 'unavailable', reason: 'unknown_window' };
  const groups = new ProviderAccountUsageWindowGroups<{ window: ProviderAccountUsagePaceWindowV1; samples: ProviderAccountUsageSnapshotV1[] }>();
  for (const snapshot of inUsageHistoryAdmissionOrder(input.history)) {
    if (snapshot.recordId !== input.current.recordId || !snapshot.meters.some(meter => meter.meterId === input.meterId)) continue;
    const window = resolveProviderAccountUsagePaceWindow(snapshot, input.meterId, operands);
    if (!window || (window.resetAtMs > currentWindow.windowStartAtMs
      && (window.windowDurationMs !== currentWindow.windowDurationMs
        || !sameProviderAccountUsageResetClock(window.resetAtMs, currentWindow.windowStartAtMs, currentWindow.windowDurationMs)))) continue;
    const key = providerAccountUsagePaceWindowScopeKey(window);
    const group = groups.find(key, window.resetAtMs, window.windowDurationMs, ({ samples }) =>
      // A witnessed plan change stays in the window, where the check below excludes it as a whole.
      readProviderAccountUsageWindowComparabilityReason({ previous: samples[0]!, current: snapshot, meterId: input.meterId }, operands) !== 'denominator_changed')
      ?? groups.add(key, window.resetAtMs, window.windowDurationMs, { window, samples: [] });
    group.samples.push(snapshot);
  }
  const curves: { window: ProviderAccountUsagePaceWindowV1; points: { elapsedFraction: number; usedFraction: number }[] }[] = [];
  const excluded: { window: ProviderAccountUsagePaceWindowV1; reason: Extract<ProviderAccountUsageEarlierWindowCurvesV1, { status: 'available' }>['excluded'][number]['reason'] }[] = [];
  for (const { window, samples } of [...groups.values()].sort((a, b) => b.window.resetAtMs - a.window.resetAtMs)) {
    const exclude = (reason: (typeof excluded)[number]['reason']) => { excluded.push({ window, reason }); };
    if (window.windowDurationMs !== currentWindow.windowDurationMs) { exclude('reset_changed'); continue; }
    const compare = compareWindowObservations(input.current, input.meterId, operands);
    const incompatible = samples.map(compare).find(Boolean);
    if (incompatible) { exclude(incompatible); continue; }
    const observations: UsageCurveObservations = new Map();
    let failure: (typeof excluded)[number]['reason'] | null = null;
    for (const sample of samples) {
      const meter = sample.meters.find(value => value.meterId === input.meterId)!;
      if (hasInconsistentCounters(meter)) { failure = 'inconsistent_counters'; break; }
      const used = fraction(meter);
      const elapsedFraction = (sample.observedAtMs - window.windowStartAtMs) / window.windowDurationMs;
      if (used == null || elapsedFraction < 0 || elapsedFraction > 1) continue;
      addUsageCurveObservation(observations, sample.observedAtMs, used);
    }
    if (failure) { exclude(failure); continue; }
    const curve = readUsageCurveEvidence(observations);
    if ('counterDrop' in curve) { exclude('counter_reset'); continue; }
    const { points } = curve;
    if (points.length < 2) { exclude('single_reading'); continue; }
    curves.push({ window, points: points.map(({ observedAtMs, usedFraction }) => ({
      elapsedFraction: (observedAtMs - window.windowStartAtMs) / window.windowDurationMs, usedFraction,
    })) });
  }
  return { status: 'available', curves, excluded };
}
