import type { HealthCheckResultV1 } from '@happier-dev/plugin-sdk';
import { areDeploymentSourceLabelsEqualV1 } from '@happier-dev/plugin-sdk/protocol';
import { compareDatabaseEvidenceWindowsV1 } from '@happier-dev/databases/stats-comparisons';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { AnalyticsStore, AnalyticsWindow } from './analytics/types.js';

type Receipt = Extract<PluginActionResultById['deployments.receipts.list'], { ok: true }>['items'][number];
type SettledReceipt = Pick<Receipt, 'id'> & { settledAtMs: number };
type ReceiptPage = { items: readonly Receipt[]; nextCursor?: string | null };
type ReadPage = (cursor: string | undefined) => Promise<ReceiptPage>;
type ReadSourceLabel = (deploymentId: string) => Promise<Parameters<typeof areDeploymentSourceLabelsEqualV1>[0]>;
type Window = Pick<AnalyticsWindow, 'since' | 'until'>;
type ProductMeasure = 'events' | 'funnelConversion' | 'product';

export const inconclusiveRegression = (reason: string) => ({ status: 'inconclusive' as const, reasons: [reason] });

/** History is read at firing. Receipt ids are display evidence, never metric cohort identities. */
async function* successfulDeployments(readPage: ReadPage): AsyncGenerator<SettledReceipt, void> {
    let cursor: string | undefined;
    do {
        const { items, nextCursor } = await readPage(cursor);
        for (const item of items) {
            if (item.operation !== 'teardown' && item.settledAtMs !== undefined) yield { id: item.id, settledAtMs: item.settledAtMs };
        }
        cursor = nextCursor ?? undefined;
    } while (cursor);
}

type ResolvedDeploymentRegression = { basis: { liveDeploymentId: string; previousDeploymentId: string }; windows: readonly [Window, Window] };

export async function resolveDeploymentRegression(input: {
    readPage: ReadPage;
    readSourceLabel: ReadSourceLabel;
    invokedAtMs: number;
    windowMs: number;
}): Promise<ResolvedDeploymentRegression | (ReturnType<typeof inconclusiveRegression> & Partial<ResolvedDeploymentRegression['basis']>)> {
    const { readPage, readSourceLabel, invokedAtMs, windowMs } = input;
    const history = successfulDeployments(readPage);
    const first = await history.next();
    if (first.done) return inconclusiveRegression('previous_deployment_required');
    const live = first.value;
    let source: Awaited<ReturnType<ReadSourceLabel>>;
    let boundary = live.settledAtMs;
    let previous: SettledReceipt | undefined;
    // A repeat Receipt keeps the previous start of this release. Stop at the first different release.
    for await (const receipt of history) {
        if (receipt.settledAtMs >= live.settledAtMs) continue;
        let label: typeof source;
        if (source) {
            label = await readSourceLabel(receipt.id);
        } else {
            const [liveSource, olderSource] = await Promise.allSettled([
                readSourceLabel(live.id),
                readSourceLabel(receipt.id),
            ]);
            if (liveSource.status === 'rejected') throw liveSource.reason;
            source = liveSource.value;
            if (!source) return inconclusiveRegression('deployment_source_unavailable');
            if (olderSource.status === 'rejected') throw olderSource.reason;
            label = olderSource.value;
        }
        const sameRelease = areDeploymentSourceLabelsEqualV1(source, label);
        if (sameRelease === null) return inconclusiveRegression('deployment_source_unavailable');
        if (!sameRelease) {
            previous = receipt;
            break;
        }
        boundary = receipt.settledAtMs;
    }
    if (!previous) return inconclusiveRegression('previous_deployment_required');
    const duration = Math.min(windowMs, invokedAtMs - boundary);
    const basis = { liveDeploymentId: live.id, previousDeploymentId: previous.id };
    if (duration <= 0) return { ...basis, ...inconclusiveRegression('observation_window_empty') };
    if (boundary - duration < previous.settledAtMs) return { ...basis, ...inconclusiveRegression('previous_window_incomplete') };
    const windows = [
        { since: boundary - duration, until: boundary },
        { since: invokedAtMs - duration, until: invokedAtMs },
    ] as const;
    return { basis, windows };
}

export function compareWindows(
    basis: { liveDeploymentId: string; previousDeploymentId: string },
    [before, after]: readonly { measurements: NonNullable<HealthCheckResultV1['measurements']>; evidence: HealthCheckResultV1 }[],
    retainedExposure?: Parameters<typeof compareDatabaseEvidenceWindowsV1>[2],
) {
    const comparison = compareDatabaseEvidenceWindowsV1(before!.measurements, after!.measurements, retainedExposure);
    const evidence = { ...basis, before: before!.evidence, after: after!.evidence };
    return comparison.status === 'comparable'
        ? { ...evidence, status: comparison.status, change: comparison.change, changePercent: comparison.changePercent }
        : { ...evidence, ...comparison };
}

export async function compareProductRegression(input: {
    resolved: ResolvedDeploymentRegression;
    kind: ProductMeasure;
    invokedAtMs: number;
    serviceName?: string;
    funnelRequested?: boolean;
    readTrend: (window: Window & { bucketMs: number }) => ReturnType<AnalyticsStore['queryTrend']>;
    readFunnel?: (window: Window) => ReturnType<AnalyticsStore['queryFunnel']>;
}) {
    const { resolved: { basis, windows }, invokedAtMs, serviceName, readFunnel, readTrend } = input;
    async function readProduct(kind: Exclude<ProductMeasure, 'product'>) {
        if (kind === 'funnelConversion' && input.funnelRequested && !readFunnel) {
            return { ...basis, ...inconclusiveRegression('funnel_not_found') };
        }
        async function read(window: Window) {
            let value: number | undefined;
            let reason: string | undefined;
            if (kind === 'events') {
                value = (await readTrend({ ...window, bucketMs: window.until - window.since })).totalEvents;
                if (value === 0) reason = 'observation_window_empty';
            } else if (readFunnel) {
                const { steps } = await readFunnel(window);
                if (steps[0]?.actors) value = steps.at(-1)?.conversionFromStart;
                else reason = 'observation_window_empty';
            } else {
                reason = 'funnel_definition_required';
            }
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
        }
        return compareWindows(basis, await Promise.all(windows.map(read)));
    }
    if (input.kind !== 'product') return readProduct(input.kind);
    const [events, funnelConversion] = await Promise.all([readProduct('events'), readProduct('funnelConversion')]);
    return { ...events, funnelConversion };
}
