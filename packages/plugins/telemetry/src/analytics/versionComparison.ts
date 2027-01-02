import { normalUpperQuantile, rateComparisonAlpha } from '@happier-dev/databases/stats-comparisons';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1, type AnalyticsEventV1, type VersionComparisonInputV1,
    type VersionComparisonResultV1 } from '@happier-dev/database-protocol';

export type { VersionComparisonInputV1, VersionComparisonResultV1 };
export type VersionComparisonQuery = VersionComparisonInputV1 & { partition: string; readAt: number; signal?: AbortSignal };
export type VersionMeasure = VersionComparisonInputV1['goal'];
export type FlagVersionComparisonInput = Pick<VersionComparisonInputV1,
    'enrollmentStartsAt' | 'enrollmentEndsAt' | 'evidenceEndsAt' | 'furtherGoals' | 'limits' | 'gaps'> & {
    goal?: VersionMeasure;
    flag: { key: string; firstRevision: number; lastRevision: number };
    versions: readonly { version: string }[];
};
export function canAffectFlagVersionComparison(input: FlagVersionComparisonInput, event: AnalyticsEventV1,
    context: Extract<NonNullable<AnalyticsEventV1['versionContext']>[number], { kind: 'flag' }>): boolean {
    const { key, firstRevision, lastRevision } = input.flag;
    if (event.at < input.enrollmentStartsAt || !context.visitorId || context.key !== key
        || context.revision < firstRevision || context.revision > lastRevision
        || !input.versions.some(({ version }) => version === context.version)) return false;
    if (context.outcome === 'shown' || context.outcome === 'couldnt_show') return true;
    return comparisonMeasures(input).some(({ step }) => {
        if (!step) return false;
        if (event.name === TELEMETRY_ANALYTICS_SCHEMAS_V1.names.pageEventMissingName) return event.properties?.event === step.event;
        if (event.name !== step.event) return false;
        const filter = step.propertyFilter;
        return !filter || event.properties?.[filter.key] === filter.value
            || (filter.key === 'path' && event.path === filter.value);
    });
}

type FlagVersionComparisonQuery = FlagVersionComparisonInput & Pick<VersionComparisonQuery, 'partition' | 'readAt' | 'signal'>;
export type ScopedVersionComparisonQuery = VersionComparisonQuery | FlagVersionComparisonQuery;
type LimitJudgment = VersionComparisonResultV1['limits'][number]['contrasts'][number]['judgment'];
type FlagMeasure = { id: string; versions: { version: string; n: number; value: number | null }[] };
export type FlagVersionComparisonResult = {
    flag: FlagVersionComparisonInput['flag'];
    readAt: number;
    gaps: VersionComparisonInputV1['gaps'];
    versions: { version: string; displayed: number; couldntShow: number }[];
    goals: FlagMeasure[];
    limits: (FlagMeasure & { judgment: LimitJudgment })[];
};
export type ScopedVersionComparisonResult<T extends ScopedVersionComparisonQuery> =
    T extends FlagVersionComparisonQuery ? FlagVersionComparisonResult : VersionComparisonResultV1;

type Range = { lower: number; upper: number };
export type VisitorMoments = { n: number; sum: number; squares: number; missing: number };
export type VersionCohortRow = {
    at: number; version: string; assigned: number; displayed: number; couldntShow: number; waiting: number;
    measures: VisitorMoments[];
};

export const versionCohortDayMs = 86_400_000;

export function comparisonMeasures(input: Pick<FlagVersionComparisonInput, 'goal' | 'furtherGoals' | 'limits'>): readonly VersionMeasure[] {
    return [...(input.goal ? [input.goal] : []), ...input.furtherGoals, ...input.limits.map(({ measure }) => measure)];
}

export function withRetentionGap<T extends ScopedVersionComparisonQuery>(input: T, cutoffExclusive: number): T {
    if (cutoffExclusive <= input.enrollmentStartsAt) return input;
    return {
        ...input,
        gaps: [...input.gaps, { reason: 'retention', since: input.enrollmentStartsAt, until: cutoffExclusive }],
    };
}

export function evidenceThrough(input: ScopedVersionComparisonQuery): number {
    return Math.min(input.evidenceEndsAt, input.readAt, 'flag' in input ? Infinity : input.savedEvidence?.readAt ?? Infinity);
}

function evidenceGaps(input: ScopedVersionComparisonQuery): VersionComparisonInputV1['gaps'] {
    return input.gaps.filter(gap => gap.since < evidenceThrough(input) && (gap.until ?? Infinity) > input.enrollmentStartsAt);
}

function wilson(rate: number, n: number, z: number): Range {
    const correction = z * z / n;
    const center = rate + correction / 2;
    const radius = z * Math.sqrt((rate * (1 - rate) + correction / 4) / n);
    return { lower: Math.max(0, (center - radius) / (1 + correction)), upper: Math.min(1, (center + radius) / (1 + correction)) };
}

// Approximate sampling error of a mean across independent visitors. Large samples are specified at Start.
function standardError({ n, sum, squares }: VisitorMoments): number | null {
    if (n < 2) return null;
    return Math.sqrt(Math.max(0, squares - (sum / n) * sum) / (n * (n - 1)));
}

export function isCountMeasure(measure: VersionMeasure): measure is Extract<VersionMeasure, { kind: 'rate' | 'frequency' }> {
    return measure.kind === 'rate' || measure.kind === 'frequency';
}

export function estimateValue({ n, sum, missing }: Omit<VisitorMoments, 'squares'>, measure?: VersionMeasure): number | null {
    return n && (!missing || (measure && measure.kind !== 'latency')) && Number.isFinite(sum) ? sum / n : null;
}

function estimate(sample: VisitorMoments, measure: VersionMeasure | undefined, z: number, unversionedEvents?: number) {
    const { n, missing } = sample;
    const rate = !measure || measure.kind === 'rate';
    const value = unversionedEvents ? null : estimateValue(sample, measure);
    const error = value === null || missing || rate ? null : standardError(sample);
    const range = value === null || missing ? null : rate ? wilson(value, n, z)
        : error !== null && Number.isFinite(error) && error > 0
            ? { lower: value - z * error, upper: value + z * error } : null;
    return { n, missing, value, range, error };
}

function contrast(challenger: ReturnType<typeof estimate>, original: ReturnType<typeof estimate>, rate: boolean, z: number) {
    const { value: b, range: boundsB } = challenger;
    const { value: a, range: boundsA } = original;
    if (b === null || a === null || challenger.missing || original.missing) return { difference: null, range: null };
    const difference = b - a;
    if (rate && boundsA && boundsB) {
        // Newcombe method 10 combines the opposite Wilson bounds in quadrature.
        return { difference, range: {
            lower: difference - Math.hypot(b - boundsB.lower, boundsA.upper - a),
            upper: difference + Math.hypot(boundsB.upper - b, a - boundsA.lower),
        } };
    }
    const error = challenger.error === null || original.error === null ? 0 : Math.hypot(challenger.error, original.error);
    return { difference, range: Number.isFinite(error) && error > 0
        ? { lower: difference - z * error, upper: difference + z * error } : null };
}

function judgeWorsening(direction: VersionMeasure['direction'], range: Range | null, permittedWorsening: number): LimitJudgment {
    if (!range) return 'uncertain';
    const best = direction === 'higher' ? -range.upper : range.lower;
    const worst = direction === 'higher' ? -range.lower : range.upper;
    return worst <= permittedWorsening ? 'within' : best > permittedWorsening ? 'worse' : 'uncertain';
}

function logFactorial(n: number): number {
    if (n < 16) {
        let sum = 0;
        for (let k = 2; k <= n; k++) sum += Math.log(k);
        return sum;
    }
    // Stirling series through 1/n^5, used only to compare an observed probability to the mode.
    return (n + 0.5) * Math.log(n) - n + Math.log(2 * Math.PI) / 2
        + (1 / 12 - (1 / 360 - 1 / (1260 * n * n)) / (n * n)) / n;
}

function exactBinomialPValue(observed: number, n: number, share: number): number {
    if (!n) return 1;
    const mode = Math.min(n, Math.floor((n + 1) * share));
    const odds = share / (1 - share);
    const threshold = Math.exp(logFactorial(mode) + logFactorial(n - mode)
        - logFactorial(observed) - logFactorial(n - observed) + (observed - mode) * Math.log(odds)) * (1 + 1e-7);
    if (threshold >= 1) return 1;
    // Sum probability mass no greater than the observed mass. Weights relative to the mode avoid underflow at the start.
    let all = 1;
    let tail = 0;
    for (const direction of [-1, 1]) {
        let weight = 1;
        for (let k = mode; direction < 0 ? k > 0 : k < n; k += direction) {
            weight *= direction < 0 ? k / ((n - k + 1) * odds) : ((n - k) * odds) / (k + 1);
            if (!weight) break;
            all += weight;
            if (weight <= threshold) tail += weight;
        }
    }
    return tail / all;
}

const blank = (): VisitorMoments => ({ n: 0, sum: 0, squares: 0, missing: 0 });

function addMoments(total: VisitorMoments, sample: VisitorMoments) {
    total.n += sample.n;
    total.sum += sample.sum;
    total.squares += sample.squares;
    total.missing += sample.missing;
}

function readFlagEvidence(input: FlagVersionComparisonQuery, rows: readonly VersionCohortRow[]): FlagVersionComparisonResult {
    const measures = comparisonMeasures(input);
    const byVersion = new Map(input.versions.map(({ version }) => [
        version, { version, displayed: 0, couldntShow: 0, measures: measures.map(blank) },
    ]));
    for (const row of rows) {
        const version = byVersion.get(row.version);
        if (!version) continue;
        version.displayed += row.displayed;
        version.couldntShow += row.couldntShow;
        row.measures.forEach((sample, index) => addMoments(version.measures[index]!, sample));
    }
    const totals = [...byVersion.values()];
    const measured = measures.map((measure, index) => ({
        id: measure.id, versions: totals.map(({ version, measures: samples }) => ({
            version, n: samples[index]!.n, value: estimateValue(samples[index]!, measure),
        })),
    }));
    const goals = (input.goal ? 1 : 0) + input.furtherGoals.length;
    const z = normalUpperQuantile(rateComparisonAlpha / (input.versions.length - 1));
    return {
        flag: input.flag, readAt: evidenceThrough(input), gaps: evidenceGaps(input),
        versions: totals.map(({ version, displayed, couldntShow }) => ({ version, displayed, couldntShow })),
        goals: measured.slice(0, goals),
        limits: input.limits.map(({ measure, permittedWorsening }, limitIndex) => {
            const index = goals + limitIndex;
            const rate = measure.kind === 'rate';
            const [original, challenger] = totals.map(({ measures: samples }) => estimate(samples[index]!, measure, z));
            const range = original && challenger ? contrast(challenger, original, rate, z).range : null;
            return { ...measured[index]!, judgment: judgeWorsening(measure.direction, range, permittedWorsening) };
        }),
    };
}

export function projectVersionComparison<T extends ScopedVersionComparisonQuery>(
    input: T, rows: readonly VersionCohortRow[], unversionedArrivals: readonly number[] = [],
): ScopedVersionComparisonResult<T> {
    // The branch and return type use the same scope discriminator.
    return ('flag' in input ? readFlagEvidence(input, rows) : compareVersions(input, rows, unversionedArrivals)) as ScopedVersionComparisonResult<T>;
}

export function compareVersions(
    input: VersionComparisonQuery, rows: readonly VersionCohortRow[], unversionedArrivals: readonly number[] = [],
): VersionComparisonResultV1 {
    const measures = comparisonMeasures(input);
    function counts(version: string) {
        return { version, assigned: 0, displayed: 0, couldntShow: 0, unreported: 0 };
    }
    const byVersion = new Map(input.versions.map(({ version }) => [
        version, { counts: counts(version), measures: measures.map(blank) },
    ]));
    const cohorts = new Map<number, VersionComparisonResultV1['cohorts'][number]['versions']>();
    const z = normalUpperQuantile(rateComparisonAlpha / (input.versions.length - 1));
    const gaps = evidenceGaps(input);
    // A versioned arrival in an unavailable interval could change the diagnosis.
    const unversioned = gaps.length ? [] : unversionedArrivals;
    const longestWindowMs = Math.max(...measures.map(({ windowMs }) => windowMs));
    const evidence = (at: number) => gaps.some(gap => gap.since < at + versionCohortDayMs + longestWindowMs
        && (gap.until ?? Infinity) > at) ? 'unavailable' as const : 'known' as const;
    const series: NonNullable<VersionComparisonResultV1['goals'][number]['series']>[] =
        measures.slice(0, 1 + input.furtherGoals.length).map(() => []);
    const ordered = [...rows].sort((a, b) => a.at - b.at);
    for (const [rowIndex, row] of ordered.entries()) {
        const version = byVersion.get(row.version);
        if (!version) continue;
        const unreported = row.assigned - row.displayed - row.couldntShow;
        version.counts.assigned += row.assigned;
        version.counts.displayed += row.displayed;
        version.counts.couldntShow += row.couldntShow;
        version.counts.unreported += unreported;
        row.measures.forEach((sample, index) => addMoments(version.measures[index]!, sample));
        let cohort = cohorts.get(row.at);
        if (!cohort) {
            cohort = input.versions.map(({ version }) => ({ ...counts(version), waiting: 0, goal: null }));
            cohorts.set(row.at, cohort);
        }
        const target = cohort.find(({ version }) => version === row.version)!;
        const main = row.measures[0]!;
        Object.assign(target, { assigned: row.assigned, displayed: row.displayed, couldntShow: row.couldntShow,
            unreported, waiting: row.waiting, goal: unversioned[0] ? null : estimateValue(main, input.goal) });
        if (ordered[rowIndex + 1]?.at !== row.at) {
            series.forEach((points, index) => {
                const versions = [...byVersion].map(([version, { measures: totals }]) => {
                    const { n, value, range } = estimate(totals[index]!, measures[index], z, unversioned[index]);
                    return { version, n, value, range };
                });
                points.push({ at: row.at, evidence: evidence(row.at), versions });
            });
        }
    }
    const versions = [...byVersion.values()].map(({ counts }) => counts);
    const total = versions.reduce((sum, { assigned }) => sum + assigned, 0);
    const arrivalVersions = input.versions.length === 2 ? input.versions.slice(0, 1) : input.versions;
    const arrival = arrivalVersions.map(({ version, share }) => ({
        version, threshold: rateComparisonAlpha / arrivalVersions.length,
        pValue: exactBinomialPValue(byVersion.get(version)!.counts.assigned, total, share / 10_000),
    }));
    const displayEstimates = versions.map(({ displayed, assigned }) =>
        estimate({ n: assigned, sum: displayed, squares: displayed, missing: 0 }, undefined, z));
    const display = versions.slice(1).map(({ version }, i) => ({
        version, ...contrast(displayEstimates[i + 1]!, displayEstimates[0]!, true, z),
    }));
    const readings = measures.map((measure, index) => {
        const { id, unit, kind, direction } = measure;
        const rate = kind === 'rate';
        const unversionedEvents = unversioned[index];
        const samples = [...byVersion.values()].map(({ measures }) => estimate(measures[index]!, measure, z, unversionedEvents));
        return { id, unit, direction, ...(unversionedEvents ? { unversionedEvents } : {}), versions: samples.map(({ n, value, range }, i) => ({ version: versions[i]!.version, n, value, range })),
            contrasts: input.mode === 'sequential' ? [] : versions.slice(1).map(({ version }, i) => (
                { version, ...contrast(samples[i + 1]!, samples[0]!, rate, z) }
            )) };
    });
    const goals = readings.slice(0, 1 + input.furtherGoals.length).map((reading, index) => ({
        ...reading, purpose: index === 0 ? 'main' as const : 'exploratory' as const, series: series[index]!,
    }));
    const limits = input.limits.map(({ permittedWorsening }, index) => {
        const reading = readings[index + goals.length]!;
        return { ...reading, permittedWorsening, contrasts: reading.contrasts.map(item => ({
            ...item, judgment: judgeWorsening(reading.direction, item.range, permittedWorsening),
        })) };
    });
    const [main] = goals;
    const higherIsBetter = main!.direction === 'higher';
    const improved = main!.contrasts.filter(({ range }) => range && (higherIsBetter ? range.lower > 0 : range.upper < 0));
    const qualified = improved.filter(({ version }) => limits.every(limit =>
        limit.contrasts.find(contrast => contrast.version === version)?.judgment === 'within'));
    const direction = higherIsBetter ? 1 : -1;
    let best = qualified[0]?.version ?? null;
    for (const { version } of qualified.slice(1)) {
        const value = main!.versions.find(estimate => estimate.version === version)!.value!;
        const bestValue = main!.versions.find(estimate => estimate.version === best)!.value!;
        if (direction * value > direction * bestValue) best = version;
    }
    const limitExceeded = improved.some(({ version }) => limits.some(limit =>
        limit.contrasts.find(contrast => contrast.version === version)?.judgment === 'worse'));
    const missing = [...byVersion.values()].some(({ counts, measures }, i) =>
        counts.assigned > 0 && (measures[0]!.missing > 0 || main!.versions[i]!.value === null));
    const unversionedRequiredMeasure = main!.unversionedEvents || limits.some(limit => limit.unversionedEvents);
    const resultCase = input.visitorGroup ? 'exploratory' : input.state === 'stopped' ? 'stopped'
        : input.mode === 'sequential' ? 'in-order'
        : input.readAt < input.enrollmentEndsAt ? 'collecting'
        : input.readAt < input.evidenceEndsAt ? 'last-visitors'
        : gaps.length || missing || unversionedRequiredMeasure ? 'missing-evidence'
        : arrival.some(({ pValue, threshold }) => pValue < threshold) ? 'uneven'
        : input.versions.some(({ version, needed }) => byVersion.get(version)!.counts.assigned < (needed ?? 1)) ? 'too-few'
        : display.some(({ range }) => range && (range.upper < 0 || range.lower > 0))
            || versions.some(({ displayed }) => displayed === 0) ? 'display-gap'
        : qualified.length ? qualified.length === 1 ? 'one-winner' : 'several-winners'
        : limitExceeded ? 'limit-exceeded'
        : improved.length ? 'limit-uncertain' : 'too-close';
    const won = resultCase === 'one-winner' || resultCase === 'several-winners';
    return {
        testId: input.testId, round: input.round, allocationRevision: input.allocationRevision, readAt: input.readAt,
        case: resultCase, keepVersion: won ? best : null, qualifyingVersions: won ? qualified.map(({ version }) => version) : [],
        gaps, versions, arrival, display: input.mode === 'sequential' ? [] : display, goals, limits,
        cohorts: [...cohorts].map(([at, versions]) => ({ at, evidence: evidence(at), versions })),
    };
}
