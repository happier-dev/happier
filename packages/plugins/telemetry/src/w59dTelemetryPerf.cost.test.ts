import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedMetricPoint } from './otlp/types.js';
import { analyzeMetricWindow } from './analysis/metrics.js';
import { formatTelemetryMetric } from './ui/widgets/telemetryWidgetModel.js';

afterEach(() => vi.restoreAllMocks());

function cumulativeHistogramSeries(count: number): NormalizedMetricPoint[] {
    const bounds = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];
    const points: NormalizedMetricPoint[] = [];
    for (let i = 0; i <= count; i += 1) {
        const bucketCounts = bounds.map((_, b) => String(i * (b + 1)));
        bucketCounts.push('0');
        const total = bucketCounts.reduce((acc, v) => acc + BigInt(v), 0n).toString();
        points.push({
            metricType: 'histogram',
            name: 'http.server.request.duration',
            unit: 's',
            temporality: 'cumulative',
            count: total,
            sum: i * 12.5,
            bucketCounts,
            explicitBounds: [...bounds],
            startTimeUnixNano: '0',
            timeUnixNano: String((1_000 + i * 1_000) * 1e6),
            serviceName: 'billing-api',
            serviceVersion: '1.2.3',
            serviceInstanceId: 'inst-1',
            dimensions: {},
        });
    }
    return points;
}

describe('W59-D Telemetry performance cost contracts', () => {
    it('analyzeMetricWindow serializes only one series key per point during histogram window reduction and preserves exact quantiles', () => {
        const points = cumulativeHistogramSeries(150);
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        const result = analyzeMetricWindow(points, {
            since: 1_000,
            until: 151_000,
            statistic: 'p95',
        });

        expect(result.status).toBe('complete');
        expect(result.producers).toEqual([
            { serviceName: 'billing-api', serviceVersion: '1.2.3', serviceInstanceId: 'inst-1' },
        ]);
        expect(result.count).toBeGreaterThan(0);
        expect(result.p95).toBeGreaterThan(0);
        // The shared typed series key serializes each point once; producers, deltas and summaries add none.
        expect(stringifySpy).toHaveBeenCalledTimes(points.length);

        // Incompatible explicitBounds still detected accurately
        const mismatched = points.map((p, idx) =>
            idx === 10 && p.metricType === 'histogram' ? { ...p, explicitBounds: [0.1, 0.5] } : p,
        );
        const bad = analyzeMetricWindow(mismatched, { since: 1_000, until: 151_000, statistic: 'p95' });
        expect(bad.status).toBe('inconclusive');
        expect(bad.reasons).toContain('incompatible_histograms');
    });

    it('formatTelemetryMetric caches Intl.NumberFormat per locale/precision and respects constructor identity', () => {
        const OrigNf = Intl.NumberFormat;
        let constructions = 0;
        const NfSpy = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
            constructions += 1;
            return new OrigNf(...args);
        }) as unknown as typeof Intl.NumberFormat;
        vi.stubGlobal('Intl', { ...Intl, NumberFormat: NfSpy });

        for (let i = 0; i < 100; i += 1) {
            expect(formatTelemetryMetric('requests', 4.2 + i * 0.01, 'en-US')).toMatch(/\/s$/);
            expect(formatTelemetryMetric('heap', 512_000_000 + i * 1_000, 'en-US')).toMatch(/MB$/);
        }
        // On HEAD: 200 Intl.NumberFormat constructions; after: 2 (fractionDigits=0 and fractionDigits=1).
        expect(constructions).toBeLessThanOrEqual(2);

        // Constructor swap invalidates cache cleanly
        let constructions2 = 0;
        const NfSpy2 = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
            constructions2 += 1;
            return new OrigNf(...args);
        }) as unknown as typeof Intl.NumberFormat;
        vi.stubGlobal('Intl', { ...Intl, NumberFormat: NfSpy2 });
        formatTelemetryMetric('requests', 5.5, 'en-US');
        expect(constructions2).toBe(1);
    });
});
