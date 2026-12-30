import type { HealthCheckResultV1 } from '@happier-dev/plugin-sdk';
import { areDeploymentSourceLabelsEqualV1, deploymentSettledReceiptStateV1 } from '@happier-dev/plugin-sdk/protocol';
import { compareDatabaseEvidenceWindowsV1 } from '@happier-dev/databases/stats-comparisons';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { pageview } from './analytics/attribution.js';
import { funnelConversionRate } from './analytics/funnels.js';
import type { AnalyticsStore, AnalyticsWindow } from './analytics/types.js';
import { webVitalEvent, webVitalPageSize } from './analytics/webVitals.js';
import { telemetryComparisonReasons } from './ui/comparisonReasons.js';

type Receipt = Extract<PluginActionResultById['deployments.receipts.list'], { ok: true }>['items'][number];
type SettledReceipt = Pick<Receipt, 'id' | 'startedAtMs'> & { settledAtMs: number };
type ReceiptPage = { items: readonly Receipt[]; nextCursor?: string | null };
type ReadPage = (cursor: string | undefined) => Promise<ReceiptPage>;
type ReceiptSource = {
    label: NonNullable<Parameters<typeof areDeploymentSourceLabelsEqualV1>[0]>;
    projectSourceId?: string;
};
type Window = Pick<AnalyticsWindow, 'since' | 'until'>;
type ProductMeasure = 'events' | 'funnelConversion' | 'product';

const inconclusiveInWords = (reasons: readonly string[]) =>
    `Inconclusive. ${telemetryComparisonReasons(reasons, (_key, words) => words).join(' ')}`;
export const inconclusiveRegression = (reason: string) => ({ status: 'inconclusive' as const, reasons: [reason],
    summary: inconclusiveInWords([reason]) });

/** Names the side on which nothing arrived; every other reason keeps its own words. */
function comparisonInWords(reasons: readonly string[], windows: readonly NonNullable<HealthCheckResultV1['measurements']>[]) {
    const empty = ['observation_window_empty', 'no_traffic'];
    const sides = ['before', 'after'].filter((_, index) => windows[index]!.reasons.some(reason => empty.includes(reason)));
    if (!sides.length) return inconclusiveInWords(reasons);
    const others = reasons.filter(reason => !empty.includes(reason));
    return [`Inconclusive. Nothing was recorded ${sides.join(' or ')} the deployment.`,
        ...(others.length ? telemetryComparisonReasons(others, (_key, words) => words) : [])].join(' ');
}

/** History is read at firing. Receipt ids are display evidence, never metric cohort identities. */
async function* successfulDeployments(readPage: ReadPage): AsyncGenerator<SettledReceipt, void> {
    let cursor: string | undefined;
    do {
        const { items, nextCursor } = await readPage(cursor);
        for (const item of items) {
            if (item.operation !== 'teardown' && item.settledAtMs !== undefined
                && deploymentSettledReceiptStateV1(item.state) === 'succeeded') yield { id: item.id, startedAtMs: item.startedAtMs, settledAtMs: item.settledAtMs };
        }
        cursor = nextCursor ?? undefined;
    } while (cursor);
}

type ResolvedDeploymentRegression = {
    basis: { liveDeploymentId: string; previousDeploymentId: string };
    projectSourceId?: string;
    repositoryComparison?: { projectSourceId: string; beforeSha: string; afterSha: string };
    windows: readonly [Window, Window];
};

export async function resolveDeploymentRegression(input: {
    readPage: ReadPage;
    readSource: (deploymentId: string) => Promise<ReceiptSource | undefined>;
    invokedAtMs: number;
    windowMs: number;
    servingDeploymentId: string | null | undefined;
}): Promise<ResolvedDeploymentRegression | (ReturnType<typeof inconclusiveRegression> & Partial<ResolvedDeploymentRegression['basis']>)> {
    const { readPage, readSource, invokedAtMs, windowMs, servingDeploymentId } = input;
    if (servingDeploymentId === undefined) return inconclusiveRegression('deployment_source_unavailable');
    if (servingDeploymentId === null) return inconclusiveRegression('previous_deployment_required');
    const history = successfulDeployments(readPage);
    let first = await history.next();
    while (!first.done && first.value.id !== servingDeploymentId) {
        first = await history.next();
    }
    if (first.done) return inconclusiveRegression('previous_deployment_required');
    const live = first.value;
    let source: ReceiptSource | undefined;
    // While a rollout runs, the new release already answers or nothing does. The earlier window ends before it.
    let release = live;
    let previous: SettledReceipt | undefined;
    let repositoryComparison: ResolvedDeploymentRegression['repositoryComparison'];
    // A repeat Receipt keeps the previous start of this release. Stop at the first different release.
    for await (const receipt of history) {
        if (receipt.settledAtMs >= live.settledAtMs) continue;
        let older: ReceiptSource | undefined;
        if (source) {
            older = await readSource(receipt.id);
        } else {
            const [liveSource, olderSource] = await Promise.allSettled([
                readSource(live.id),
                readSource(receipt.id),
            ]);
            if (liveSource.status === 'rejected') throw liveSource.reason;
            source = liveSource.value;
            if (!source) return inconclusiveRegression('deployment_source_unavailable');
            if (olderSource.status === 'rejected') throw olderSource.reason;
            older = olderSource.value;
        }
        const sameRelease = areDeploymentSourceLabelsEqualV1(source.label, older?.label);
        if (sameRelease === null) return inconclusiveRegression('deployment_source_unavailable');
        if (!sameRelease) {
            previous = receipt;
            if (source.projectSourceId && older?.projectSourceId === source.projectSourceId
                && source.label.kind === 'repository' && older.label.kind === 'repository') {
                repositoryComparison = { projectSourceId: source.projectSourceId, beforeSha: older.label.sha, afterSha: source.label.sha };
            }
            break;
        }
        release = receipt;
    }
    if (!previous) return inconclusiveRegression('previous_deployment_required');
    const replacedAtMs = release.startedAtMs ?? release.settledAtMs;
    const basis = { liveDeploymentId: live.id, previousDeploymentId: previous.id };
    const elapsed = Math.min(windowMs, invokedAtMs - release.settledAtMs);
    if (elapsed <= 0) return { ...basis, ...inconclusiveRegression('observation_window_empty') };
    // Both windows are equally long and never reach into the release before the previous one.
    const duration = Math.min(elapsed, replacedAtMs - previous.settledAtMs);
    if (duration <= 0) return { ...basis, ...inconclusiveRegression('previous_window_incomplete') };
    const windows = [
        { since: replacedAtMs - duration, until: replacedAtMs },
        { since: invokedAtMs - duration, until: invokedAtMs },
    ] as const;
    return { basis, windows, ...(source?.projectSourceId === undefined ? {} : { projectSourceId: source.projectSourceId }),
        ...(repositoryComparison ? { repositoryComparison } : {}) };
}

export function compareWindows(
    basis: { liveDeploymentId: string; previousDeploymentId: string },
    [before, after]: readonly { measurements: NonNullable<HealthCheckResultV1['measurements']>; evidence: HealthCheckResultV1 }[],
    retainedExposure?: Parameters<typeof compareDatabaseEvidenceWindowsV1>[2],
) {
    const comparison = compareDatabaseEvidenceWindowsV1(before!.measurements, after!.measurements, retainedExposure);
    const evidence = { ...basis, before: before!.evidence, after: after!.evidence };
    // Product events and conversion hurt when they fall; duration, errors, use and spend hurt when they rise.
    const { basis: measuredBasis, measure } = after!.measurements;
    const fallIsWorse = measuredBasis === 'product_events';
    const errorRate = measuredBasis !== 'product_events' && measure === 'errorRate' && after!.measurements.unit === '1';
    return comparison.status === 'comparable'
        ? { ...evidence, status: comparison.status, change: comparison.change, changePercent: comparison.changePercent,
            worsePercent: comparison.changePercent !== null && fallIsWorse ? 0 - comparison.changePercent : comparison.changePercent,
            ...(comparison.changePercentUnavailableReason === undefined ? {}
                : { changePercentUnavailableReason: comparison.changePercentUnavailableReason }),
            // Any error after none is worse; a conversion rate cannot fall below zero.
            ...(comparison.changePercent !== null || !errorRate && measure !== 'funnelConversion' ? {}
                : { fromZero: errorRate && comparison.change > 0 ? 'regression' as const : 'clean' as const }) }
        : { ...evidence, ...comparison, summary: comparisonInWords(comparison.reasons, [before!.measurements, after!.measurements]) };
}

type Trend = Awaited<ReturnType<AnalyticsStore['queryTrend']>>;
type Breakdown = Awaited<ReturnType<AnalyticsStore['queryBreakdown']>>;
type Funnel = Pick<Awaited<ReturnType<AnalyticsStore['queryFunnel']>>, 'steps' | 'medianSecondsToConvert'>;
type ProductWindow = {
    trend: Pick<Trend, 'totalEvents' | 'uniqueActors'>;
    breakdowns: Record<'path' | 'referrer' | 'event' | 'browser' | 'device', Breakdown | null>;
};
export const productAnalyticsBreakdownLimit = 9;

async function readCompleteEventBreakdown(
    first: Breakdown,
    readNext: (offset: number) => Promise<Breakdown | null>,
): Promise<Breakdown | null> {
    if (!first.hasMore) return first;
    if (!first.rows.length) return null;

    const rows = [...first.rows];
    const seen = new Set(rows.map(row => row.key));
    let page = first;
    while (page.hasMore) {
        const next = await readNext(rows.length);
        if (!next?.rows.length) return null;
        for (const row of next.rows) {
            if (seen.has(row.key)) return null;
            seen.add(row.key);
            rows.push(row);
        }
        page = next;
    }
    return { rows, hasMore: false };
}

function compareCounts(
    before: Breakdown | null,
    after: Breakdown | null,
    valueOf: (row: Breakdown['rows'][number]) => number,
) {
    if (!before || !after) return undefined;
    const previous = new Map(before.rows.map(row => [row.key, valueOf(row)]));
    const current = new Map(after.rows.map(row => [row.key, valueOf(row)]));
    const keys = new Set([...previous.keys(), ...current.keys()]);
    return [...keys].map(key => {
        const beforeValue = previous.get(key) ?? (before.hasMore ? null : 0);
        const afterValue = current.get(key) ?? (after.hasMore ? null : 0);
        const difference = beforeValue === null || afterValue === null ? null : afterValue - beforeValue;
        return { row: { key, before: beforeValue, after: afterValue,
            change: difference === null || !beforeValue ? null : difference / beforeValue }, difference };
    }).sort((a, b) => {
        if (a.difference === null || b.difference === null) {
            return Number(a.difference === null) - Number(b.difference === null) || a.row.key.localeCompare(b.row.key);
        }
        return Number(b.difference < 0) - Number(a.difference < 0)
            || Math.abs(b.difference) - Math.abs(a.difference) || a.row.key.localeCompare(b.row.key);
    }).map(({ row }) => row);
}

/** Every named event that moved, falls first; page views are the total's own bulk and speed measurements are sent by the script, so neither is a named event. */
const compareNamedEvents = (before: Breakdown | null, after: Breakdown | null) =>
    compareCounts(before, after, row => row.events)?.filter(row => row.key !== pageview && row.key !== webVitalEvent);

/** A fall within the counting error of a small number is none. */
const eventsFell = (before: number, after: number) => before - after > 2 * Math.sqrt(before);

/** Judges the total and its named events: a rising total can hide a named event that fell, such as sign-ups. */
function judgeEvents(
    result: ReturnType<typeof compareWindows> | ReturnType<typeof inconclusiveRegression>,
    [before, after]: readonly [number, number],
    { events, displayed }: { events: NonNullable<ReturnType<typeof compareNamedEvents>>; displayed: NonNullable<ReturnType<typeof compareNamedEvents>> },
) {
    if (result.status !== 'comparable') return result;
    const total = after < before && !eventsFell(before, after) ? { ...result, worsePercent: 0 } : result;
    const falls = events.flatMap(({ key, before, after, change }) =>
        before !== null && after !== null && change !== null && eventsFell(before, after)
            ? [{ name: key, changePercent: change * 100 }] : []);
    const worst = falls.sort((a, b) => a.changePercent - b.changePercent)[0];
    // Fell, but so rare before that even none at all would tell nothing.
    const tooFew = displayed.flatMap(({ key, before, after }) => before !== null && after !== null && after < before && !eventsFell(before, 0)
        ? [`${key} (${before} before, ${after} after)`] : []);
    return { ...total, ...(worst && (total.worsePercent === null || -worst.changePercent > total.worsePercent)
        ? { worsePercent: -worst.changePercent, worseEvent: worst } : {}),
    ...(tooFew.length ? { summary: `Too few to judge: ${tooFew.join(', ')}.` } : {}) };
}

function projectProductDetails(
    [before, after]: readonly [ProductWindow, ProductWindow],
    [beforeFunnel, afterFunnel]: readonly [Funnel | undefined, Funnel | undefined],
) {
    const actorsOf = (row: Breakdown['rows'][number]) => row.uniqueActors ?? row.events;
    const dimension = (key: 'path' | 'referrer' | 'browser') =>
        compareCounts(before.breakdowns[key], after.breakdowns[key], actorsOf);
    const beforeDevice = before.breakdowns.device;
    const afterDevice = after.breakdowns.device;
    const share = (rows: Breakdown['rows'], key: string) => {
        const total = rows.reduce((sum, row) => sum + actorsOf(row), 0);
        const row = rows.find(row => row.key === key);
        return total && row ? actorsOf(row) / total : 0;
    };
    const funnel = beforeFunnel?.steps[0]?.actors && afterFunnel?.steps[0]?.actors
        && beforeFunnel.steps.length === afterFunnel.steps.length
        ? {
            funnel: beforeFunnel.steps.map((beforeStep, index) => {
                const afterStep = afterFunnel.steps[index]!;
                return {
                    before: beforeStep.conversionFromStart,
                    after: afterStep.conversionFromStart,
                    actors: { before: beforeStep.actors, after: afterStep.actors },
                    dropoffFromPrevious: { before: beforeStep.dropoffFromPrevious, after: afterStep.dropoffFromPrevious },
                    medianSecondsFromPrevious: {
                        before: beforeStep.medianSecondsFromPrevious,
                        after: afterStep.medianSecondsFromPrevious,
                    },
                };
            }),
            medianSecondsToConvert: {
                before: beforeFunnel.medianSecondsToConvert,
                after: afterFunnel.medianSecondsToConvert,
            },
        } : undefined;
    return {
        pages: dimension('path'),
        sources: dimension('referrer'),
        devices: dimension('browser'),
        deviceShares: beforeDevice && afterDevice && !beforeDevice.hasMore && !afterDevice.hasMore
            ? (['desktop', 'mobile', 'tablet'] as const).map(id => ({
                id, before: share(beforeDevice.rows, id), after: share(afterDevice.rows, id),
            }))
            : [],
        ...funnel,
        visitors: before.trend.uniqueActors !== null && after.trend.uniqueActors !== null
            ? { before: before.trend.uniqueActors, after: after.trend.uniqueActors }
            : undefined,
    };
}

export async function compareProductRegression(input: {
    resolved: ResolvedDeploymentRegression;
    kind: ProductMeasure;
    invokedAtMs: number;
    serviceName?: string;
    funnelRequested?: boolean;
    readTrend: (window: Window & { bucketMs: number }) => Promise<Trend>;
    readEventBreakdown: (window: Window & { offset?: number; limit?: number }) => Promise<Breakdown>;
    signal: AbortSignal;
    readProductWindow: (window: Window & { bucketMs: number }) => Promise<ProductWindow>;
    readFunnel?: (window: Window) => Promise<Funnel>;
}) {
    const { resolved: { basis, windows, repositoryComparison }, invokedAtMs, serviceName, readFunnel } = input;
    const [before, after] = windows;
    const trendWindow = (window: Window) => ({ ...window, bucketMs: window.until - window.since });
    function readProduct(kind: Exclude<ProductMeasure, 'product'>, values: readonly (number | undefined)[]) {
        if (kind === 'funnelConversion' && !readFunnel && input.funnelRequested) {
            return { ...basis, ...inconclusiveRegression('funnel_not_found') };
        }
        return compareWindows(basis, windows.map((window, index) => {
            const value = values[index];
            const reason = kind === 'funnelConversion' && !readFunnel ? 'funnel_definition_required'
                : value === undefined || (kind === 'events' && value === 0) ? 'observation_window_empty' : undefined;
            const measurements = {
                measure: kind, unit: kind === 'events' ? '{event}' : '1', basis: 'product_events' as const,
                ...(value === undefined ? {} : { value }), producers: serviceName ? [{ serviceName }] : [], window,
                completeness: reason ? 'unknown' as const : 'complete' as const, reasons: reason ? [reason] : [],
            };
            const evidence = { status: reason ? 'unknown' : 'up', observedAt: invokedAtMs, measurements,
                evidence: { v: 1, items: [{ source: { kind: 'entry', label: 'Product analytics' },
                    author: { kind: 'process' }, text: reason ?? String(value) }] },
            } satisfies HealthCheckResultV1;
            return { measurements, evidence };
        }));
    }

    // The first reads refuse with their own cause; only a missing later page makes the evidence incomplete.
    async function readEvidence<T>(read: () => Promise<T>): Promise<T | null> {
        input.signal.throwIfAborted();
        try {
            const result = await read();
            input.signal.throwIfAborted();
            return result;
        } catch {
            input.signal.throwIfAborted();
            return null;
        }
    }

    async function compareEvents(firstBefore: Breakdown | null, firstAfter: Breakdown | null) {
        if (!firstBefore || !firstAfter) return null;
        const [completeBefore, completeAfter] = await Promise.all([
            readCompleteEventBreakdown(firstBefore, offset => readEvidence(() => input.readEventBreakdown({ ...before, offset, limit: webVitalPageSize }))),
            readCompleteEventBreakdown(firstAfter, offset => readEvidence(() => input.readEventBreakdown({ ...after, offset, limit: webVitalPageSize }))),
        ]);
        if (!completeBefore || !completeAfter) return null;

        const events = compareNamedEvents(completeBefore, completeAfter) ?? [];
        // The verdict uses all names. The display keeps the keys from the original bounded pages.
        const displayedKeys = new Set([...firstBefore.rows, ...firstAfter.rows].map(row => row.key));
        return { events, displayed: events.filter(row => displayedKeys.has(row.key)) };
    }

    const incomplete = () => ({ ...basis, ...inconclusiveRegression('incomplete_measurements') });
    const total = (trend: ProductWindow['trend']) => trend.totalEvents;
    const conversion = (funnel: Funnel | undefined) => funnelConversionRate(funnel?.steps) ?? undefined;
    if (input.kind === 'events') {
        const [beforeTrend, afterTrend, beforeEvents, afterEvents] = await Promise.all([
            input.readTrend(trendWindow(before)), input.readTrend(trendWindow(after)),
            input.readEventBreakdown(before), input.readEventBreakdown(after),
        ]);
        const events = await compareEvents(beforeEvents, afterEvents);
        if (!events) return incomplete();
        const totals = [total(beforeTrend), total(afterTrend)] as const;
        const judged = judgeEvents(readProduct('events', totals), totals, events);
        // So few events that even none at all would tell nothing. The product page still shows its numbers side by side.
        const tooFew = judged.status === 'comparable' && totals[1] < totals[0] && !eventsFell(totals[0], 0);
        return { ...(tooFew ? { liveDeploymentId: judged.liveDeploymentId, previousDeploymentId: judged.previousDeploymentId,
            before: judged.before, after: judged.after, ...inconclusiveRegression('no_traffic') } : judged),
            productDetails: { events: events.displayed, deviceShares: [] } };
    }
    const beforeFunnel = readFunnel?.(before);
    const afterFunnel = readFunnel?.(after);
    if (input.kind === 'funnelConversion') {
        const funnels = await Promise.all([beforeFunnel, afterFunnel]);
        return readProduct('funnelConversion', funnels.map(conversion));
    }
    const [beforeProduct, afterProduct, beforeSteps, afterSteps] = await Promise.all([
        input.readProductWindow(trendWindow(before)), input.readProductWindow(trendWindow(after)),
        beforeFunnel, afterFunnel,
    ]);
    const totals = [total(beforeProduct.trend), total(afterProduct.trend)] as const;
    const events = await compareEvents(beforeProduct.breakdowns.event, afterProduct.breakdowns.event);
    const funnelConversion = readProduct('funnelConversion', [conversion(beforeSteps), conversion(afterSteps)]);
    const details = projectProductDetails([beforeProduct, afterProduct], [beforeSteps, afterSteps]);
    return { ...(events ? judgeEvents(readProduct('events', totals), totals, events) : incomplete()), funnelConversion, productDetails: {
        ...details, events: events?.displayed,
        ...(repositoryComparison ? { repositoryComparison } : {}),
    } };
}
