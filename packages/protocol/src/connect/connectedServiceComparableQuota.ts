import type { TeamCredentialQuotaReadResult } from '../providers/brokerRouteGrantV1.js';
import type { ProviderAccountUsageSnapshotV1 } from './providerAccountUsagePrimitives.js';
import { buildQualifiedConnectedAccountLocalSubjectId, type QualifiedConnectedAccountRef } from './qualifiedConnectedAccountPersistence.js';
import type { ConnectedServiceAuthGroupMemberStateV1, ConnectedServiceQuotaLimitSelectionV1, ConnectedServiceQuotaMeterV1 } from './connectedServiceSchemas.js';
import { isConnectedServiceQuotaCreditMeter, resolveConnectedServiceQuotaMeterLimitIdentity, selectConnectedServiceQuotaMetersForLimitSelection } from './connectedServiceQuotaLimitSelection.js';
import { readConnectedServiceLimitCategoryV1 } from './connectedServiceLimitCategory.js';
import { resolveConnectedServiceQuotaMeterLabel } from './connectedServiceQuotaMeterLabel.js';
import { hasConnectedServiceQuotaObservationTime, resolveConnectedServiceQuotaFreshUntilMs } from './quotaObservationTime.js';

export type QuotaUtilizationMeterLike = Readonly<{
  status?: 'ok' | 'unavailable' | 'estimated';
  used: number | null;
  limit: number | null;
  utilizationPct: number | null;
  usedPct?: number | null;
  remainingPct?: number | null;
}>;

/** Compare only windows with a measurable remaining fraction, keeping source order for ties. */
export function selectLeastRemainingQuotaMeter<T>(
    meters: Iterable<T>,
    readRemainingPct: (meter: T) => number | null,
): { meter: T; remainingPct: number } | null {
    let selected: { meter: T; remainingPct: number } | null = null;
    for (const meter of meters) {
        const remainingPct = readRemainingPct(meter);
        if (remainingPct !== null && (!selected || remainingPct < selected.remainingPct)) {
            selected = { meter, remainingPct };
        }
    }
    return selected;
}

export function clampQuotaPct(value: number): number {
  return Math.max(0, Math.min(100, value));
}

export function deriveQuotaUtilizationPct(meter: QuotaUtilizationMeterLike): number | null {
  if (meter.status === 'unavailable') return null;
  if (typeof meter.utilizationPct === 'number' && Number.isFinite(meter.utilizationPct)) {
    return clampQuotaPct(meter.utilizationPct);
  }

  if (typeof meter.usedPct === 'number' && Number.isFinite(meter.usedPct)) {
    return clampQuotaPct(meter.usedPct);
  }

  if (typeof meter.remainingPct === 'number' && Number.isFinite(meter.remainingPct)) {
    return clampQuotaPct(100 - meter.remainingPct);
  }

  if (
    typeof meter.used === 'number' &&
    typeof meter.limit === 'number' &&
    Number.isFinite(meter.used) &&
    Number.isFinite(meter.limit) &&
    meter.limit > 0
  ) {
    return clampQuotaPct((meter.used / meter.limit) * 100);
  }

  return null;
}

/** Unavailable observations retain their reset/source facts, but assert no numeric usage. */
export function deriveQuotaMeterValues(meter: QuotaUtilizationMeterLike): Readonly<{
  usedPct: number | null;
  remainingPct: number | null;
  used: number | null;
  limit: number | null;
}> {
  const available = meter.status !== 'unavailable';
  const usedPct = deriveQuotaUtilizationPct(meter);
  const remainingPct = !available ? null
    : typeof meter.remainingPct === 'number' && Number.isFinite(meter.remainingPct)
    ? clampQuotaPct(meter.remainingPct)
    : usedPct === null ? null : clampQuotaPct(100 - usedPct);
  return { usedPct, remainingPct, used: available ? meter.used : null, limit: available ? meter.limit : null };
}

/** A provider-reported balance, or the difference of two measured amounts. */
export function deriveQuotaMeterAmounts(meter: Pick<ConnectedServiceQuotaMeterV1, 'status' | 'used' | 'limit' | 'remaining'>) {
    const finite = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value) ? value : null;
    if (meter.status === 'unavailable') return { used: null, limit: null, remaining: null };
    const used = finite(meter.used);
    const limit = finite(meter.limit);
    const remaining = finite(meter.remaining) ?? (limit !== null && used !== null ? finite(limit - used) : null);
    return { used, limit, remaining };
}

function readRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function readMetadataString(meter: ConnectedServiceQuotaMeterV1, key: string): string | null {
    const topLevel = readRecord(meter)?.[key];
    if (typeof topLevel === 'string') return topLevel;
    const details = readRecord(meter.details);
    const detailValue = details?.[key];
    return typeof detailValue === 'string' ? detailValue : null;
}

export function readConnectedServiceQuotaMeterLimitCategory(meter: ConnectedServiceQuotaMeterV1): ReturnType<typeof readConnectedServiceLimitCategoryV1> {
    return readConnectedServiceLimitCategoryV1(
        readMetadataString(meter, 'limitCategory')
        ?? readMetadataString(meter, 'category')
        ?? readMetadataString(meter, 'stateFamily'),
    );
}

function isConnectedServiceQuotaAllowanceRankable(meter: ConnectedServiceQuotaMeterV1): boolean {
    if (meter.status === 'unavailable' || isConnectedServiceQuotaCreditMeter(meter)) return false;

    const category = readConnectedServiceQuotaMeterLimitCategory(meter);
    if (category && !['usage_limit', 'rate_limit'].includes(category)) {
        return false;
    }

    const confidence = readMetadataString(meter, 'confidence')
        ?? readMetadataString(meter, 'evidenceConfidence')
        ?? readMetadataString(meter, 'sourceConfidence');
    if (confidence && !['exact', 'derived', 'estimated', 'high', 'medium', 'reliable', 'confirmed'].includes(confidence)) {
        return false;
    }

    const reliability = readMetadataString(meter, 'reliability');
    if (reliability && !['reliable', 'confirmed'].includes(reliability)) {
        return false;
    }

    return true;
}

export function isConnectedServiceQuotaMeterPercentRankable(meter: ConnectedServiceQuotaMeterV1): boolean {
    return isConnectedServiceQuotaAllowanceRankable(meter) && deriveQuotaUtilizationPct(meter) !== null;
}

/**
 * The window that speaks for a whole plan: the longest one that can be compared as a percentage, and the
 * tightest of those when several run equally long. A window without a known length never outranks one with it.
 */
export function pickConnectedServiceQuotaHeadlineWindow<T extends Readonly<{
    comparable: boolean; remainingFraction: number | null; windowDurationMs: number | null;
}>>(windows: readonly T[]): T | null {
    let best: T | null = null;
    for (const window of windows) {
        if (!window.comparable || window.remainingFraction === null) continue;
        const duration = window.windowDurationMs ?? -1;
        const bestDuration = best?.windowDurationMs ?? -1;
        if (!best || duration > bestDuration
            || duration === bestDuration && window.remainingFraction < best.remainingFraction!) best = window;
    }
    return best;
}

type ConnectedServiceQuotaComparableFamily = Readonly<{
    key: string;
    category: 'usage_limit' | 'rate_limit';
}>;

function resolveComparableFamily(meter: ConnectedServiceQuotaMeterV1): ConnectedServiceQuotaComparableFamily | null {
    const categoryRaw = readConnectedServiceQuotaMeterLimitCategory(meter) ?? 'usage_limit';
    if (categoryRaw !== 'usage_limit' && categoryRaw !== 'rate_limit') return null;

    // Model families are not a comparability boundary: account views keep every family's windows,
    // and the composer gauge narrows to the active model's family before this grouping.
    const unit = typeof meter.unit === 'string' && meter.unit.trim().length > 0 ? meter.unit.trim() : 'unknown';
    return {
        category: categoryRaw,
        key: `${categoryRaw}:${unit}`,
    };
}

/** Weighted capacity needs a measurable cap and balance in a known allowance family. */
export function resolveComparableConnectedServiceQuotaAmount(meter: ConnectedServiceQuotaMeterV1) {
    if (!isConnectedServiceQuotaAllowanceRankable(meter) || (meter.unit === 'unknown' && !meter.currency)) return null;
    const family = resolveComparableFamily(meter);
    const { limit, remaining } = deriveQuotaMeterAmounts(meter);
    if (!family || limit === null || limit <= 0 || remaining === null) return null;
    return { family: family.key, limit, remaining: Math.max(0, Math.min(limit, remaining)) };
}

export function selectComparableConnectedServiceQuotaMeters(
    meters: ReadonlyArray<ConnectedServiceQuotaMeterV1>,
): ConnectedServiceQuotaMeterV1[] {
    const rankable = meters.filter(isConnectedServiceQuotaMeterPercentRankable);
    const groups = new Map<string, {
        category: 'usage_limit' | 'rate_limit';
        firstIndex: number;
        meters: ConnectedServiceQuotaMeterV1[];
    }>();

    rankable.forEach((meter, index) => {
        const family = resolveComparableFamily(meter);
        if (!family) return;
        const existing = groups.get(family.key);
        if (existing) {
            existing.meters.push(meter);
        } else {
            groups.set(family.key, {
                category: family.category,
                firstIndex: index,
                meters: [meter],
            });
        }
    });

    const orderedGroups = Array.from(groups.values()).sort((a, b) => {
        if (a.category !== b.category) return a.category === 'usage_limit' ? -1 : 1;
        if (a.meters.length !== b.meters.length) return b.meters.length - a.meters.length;
        return a.firstIndex - b.firstIndex;
    });
    return orderedGroups[0]?.meters ?? [];
}


export type ComparableQuotaReading = Readonly<{
    meterId: string;
    providerLimitId?: string;
    label: string;
    windowDurationMs: number | null;
    remainingPct: number;
    resetsAt: number | null;
    exhausted: boolean;
    estimated: boolean;
    status: ConnectedServiceQuotaMeterV1['status'];
}>;

export function readComparableQuota(meters: readonly ConnectedServiceQuotaMeterV1[], nowMs: number): ComparableQuotaReading[] {
    const comparable = selectComparableConnectedServiceQuotaMeters(meters);
    return comparable.flatMap(({ meterId }) => {
        const meter = comparable.find(candidate => candidate.meterId === meterId);
        if (!meter) return [];
        const remainingPct = deriveQuotaMeterValues(meter).remainingPct;
        if (remainingPct === null) return [];
        const resetsAt = meter.resetsAt ?? null;
        const resetPassed = resetsAt !== null && resetsAt <= nowMs;
        return [{
            meterId,
            ...(meter.providerLimitId ? { providerLimitId: meter.providerLimitId } : {}),
            label: resolveConnectedServiceQuotaMeterLabel(meterId, meter.label),
            windowDurationMs: meter.windowDurationMs ?? null,
            remainingPct,
            resetsAt: resetPassed ? null : resetsAt,
            exhausted: !resetPassed && (remainingPct <= 0 || meter.isExhausted === true),
            estimated: meter.status === 'estimated',
            status: meter.status,
        }];
    });
}

type QuotaWindow = Pick<ComparableQuotaReading, 'meterId' | 'providerLimitId' | 'label' | 'windowDurationMs' | 'remainingPct' | 'resetsAt'>;
export type ComparableQuotaContribution = QuotaWindow & Readonly<{ observations: number }>;
export type ComparableQuotaFreshness = Readonly<{ capturedAtMs: number; staleAfterMs: number }>;

/** An aggregate is fresh only while every subtotal that contributed windows is fresh. */
export function intersectComparableQuotaFreshness(
    contributions: Iterable<Readonly<{ windows: readonly unknown[]; freshness?: ComparableQuotaFreshness }>>,
): ComparableQuotaFreshness | undefined {
    let capturedAtMs = 0;
    let freshUntilMs = Infinity;
    for (const { windows, freshness } of contributions) {
        if (windows.length === 0) continue;
        if (!freshness) return undefined;
        capturedAtMs = Math.max(capturedAtMs, freshness.capturedAtMs);
        freshUntilMs = Math.min(freshUntilMs, freshness.capturedAtMs + freshness.staleAfterMs);
    }
    return capturedAtMs > 0 && Number.isSafeInteger(freshUntilMs) && capturedAtMs < freshUntilMs
        ? { capturedAtMs, staleAfterMs: freshUntilMs - capturedAtMs }
        : undefined;
}

export function mergeComparableQuotaWindows(
    readings: Iterable<QuotaWindow & Readonly<{ observations?: number; estimated?: boolean }>>,
) {
    const windows = new Map<string, QuotaWindow & { sum: number; observations: number; estimated: boolean }>();
    for (const reading of readings) {
        const { meterId, providerLimitId, label, windowDurationMs, remainingPct, resetsAt } = reading;
        const key = JSON.stringify([meterId, label, windowDurationMs]);
        const observations = reading.observations ?? 1;
        const old = windows.get(key);
        if (!old) {
            windows.set(key, { meterId, ...(providerLimitId ? { providerLimitId } : {}), label, windowDurationMs, remainingPct, resetsAt,
                sum: remainingPct * observations, observations, estimated: reading.estimated === true });
            continue;
        }
        windows.set(key, {
            ...old,
            sum: old.sum + remainingPct * observations,
            observations: old.observations + observations,
            resetsAt: resetsAt !== null && (old.resetsAt === null || resetsAt < old.resetsAt) ? resetsAt : old.resetsAt,
            estimated: old.estimated || reading.estimated === true,
        });
    }
    return Array.from(windows, ([key, { sum, ...window }]) => ({
        ...window,
        key,
        remainingPct: sum / window.observations,
    }));
}

/** Until when the vendor refuses an account, and which of its limits it named. */
export type QuotaRefusal = Readonly<{ untilMs: number; providerLimitId?: string }>;

/** What a pool keeps about an account the vendor refused. The name belongs to the last failure, so only a used-up limit has one here. */
export function readQuotaRefusal(state: Readonly<Pick<ConnectedServiceAuthGroupMemberStateV1,
    'quotaExhaustedUntilMs' | 'lastFailureKind' | 'lastFailureProviderLimitId'>>): QuotaRefusal | null {
    const { quotaExhaustedUntilMs: untilMs, lastFailureKind, lastFailureProviderLimitId: providerLimitId } = state;
    if (!untilMs) return null;
    return { untilMs, ...(lastFailureKind === 'usage_limit' && providerLimitId ? { providerLimitId } : {}) };
}

/**
 * An account the vendor refused is not read again before its reset, so its reading still shows what was left before.
 * The refusal takes the limit it names. Without a name this reading uses, it is the window that ends nearest to the reset.
 */
export function projectQuotaRefusals<T extends Readonly<{ meters: readonly ConnectedServiceQuotaMeterV1[] }>>(
    snapshot: T, refusals: readonly QuotaRefusal[], nowMs: number,
): T {
    const untilByLimit = new Map<string | undefined, number>();
    for (const { untilMs, providerLimitId } of refusals) {
        if (untilMs > Math.max(nowMs, untilByLimit.get(providerLimitId) ?? 0)) untilByLimit.set(providerLimitId, untilMs);
    }
    // The same refusal can be known elsewhere without its name.
    const unnamedUntilMs = untilByLimit.get(undefined);
    if ([...untilByLimit].some(([name, untilMs]) => name !== undefined && untilMs === unnamedUntilMs)) untilByLimit.delete(undefined);
    let projected = snapshot;
    for (const [providerLimitId, untilMs] of untilByLimit) {
        const named = projected.meters.filter(meter => providerLimitId !== undefined
            && (resolveConnectedServiceQuotaMeterLimitIdentity(meter) === providerLimitId || meter.meterId === providerLimitId));
        const candidates = named.length > 0 ? named : projected.meters;
        const distance = (reading: ComparableQuotaReading) => reading.resetsAt === null ? Infinity : Math.abs(reading.resetsAt - untilMs);
        const nearest = readComparableQuota(candidates, nowMs).reduce<ComparableQuotaReading | undefined>((best, reading) =>
            best && distance(best) <= distance(reading) ? best : reading, undefined);
        const refused = nearest && selectComparableConnectedServiceQuotaMeters(candidates).find(({ meterId }) => meterId === nearest.meterId);
        if (!refused) continue;
        projected = { ...projected, meters: projected.meters.map(meter => meter === refused ? { ...meter,
            used: meter.limit ?? meter.used, ...(meter.remaining == null ? {} : { remaining: 0 }),
            remainingPct: 0, usedPct: 100, utilizationPct: 100, isExhausted: true, resetsAt: untilMs, resetAtMs: untilMs } : meter) };
    }
    return projected;
}

/**
 * A custodian projects each qualified account once across its admitted shares.
 * A refusal is placed among all limits of the account before the chosen ones are kept.
 */
export function projectComparableQuotaContribution(
    sources: readonly Readonly<{
        account: QualifiedConnectedAccountRef;
        snapshot: Pick<ProviderAccountUsageSnapshotV1, 'state' | 'fetchedAtMs' | 'staleAfterMs'>;
        meters: readonly ConnectedServiceQuotaMeterV1[];
        /** The vendor's refusal of this account of a pool, from the pool's own state. */
        quotaRefusal?: QuotaRefusal | null;
    }>[],
    nowMs: number,
    quotaLimitSelection?: ConnectedServiceQuotaLimitSelectionV1,
): Readonly<{ windows: ComparableQuotaContribution[]; freshness?: ComparableQuotaFreshness }> {
    const byAccount = new Map<string, Pick<typeof sources[number], 'snapshot' | 'meters'> & { refusals: QuotaRefusal[] }>();
    for (const source of sources) {
        const key = buildQualifiedConnectedAccountLocalSubjectId(source.account);
        const account = byAccount.get(key) ?? { snapshot: source.snapshot, meters: source.meters, refusals: [] };
        if (source.quotaRefusal) account.refusals.push(source.quotaRefusal);
        byAccount.set(key, account);
    }
    const readings = Array.from(byAccount.values(), ({ snapshot, meters, refusals }) => {
        const windows = readComparableQuota(selectConnectedServiceQuotaMetersForLimitSelection(
            projectQuotaRefusals({ meters }, refusals, nowMs).meters, quotaLimitSelection), nowMs);
        const { state, fetchedAtMs, staleAfterMs } = snapshot;
        const freshness = state === 'loaded_data' && hasConnectedServiceQuotaObservationTime(fetchedAtMs)
            && resolveConnectedServiceQuotaFreshUntilMs(fetchedAtMs, staleAfterMs) !== null
            ? { capturedAtMs: fetchedAtMs, staleAfterMs } : undefined;
        return { windows, freshness };
    });
    const windows = mergeComparableQuotaWindows(readings.flatMap(reading => reading.windows))
        .map(({ key: _key, estimated: _estimated, ...window }) => window);
    return { windows, freshness: intersectComparableQuotaFreshness(readings) };
}

export function projectTeamCredentialQuotaReadResult(
    contributions: readonly ComparableQuotaContribution[],
): TeamCredentialQuotaReadResult {
    const windows = mergeComparableQuotaWindows(contributions)
        .map(({ key: _key, observations: _observations, estimated: _estimated, ...window }) => ({
            ...window, remainingPct: Math.round(window.remainingPct),
        }));
    return windows.length === 0 ? { ok: false, reasonCode: 'quota_unavailable' } : { ok: true, windows };
}
