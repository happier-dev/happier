import { defineProtocolLiteral, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits } from '@happier-dev/plugin-sdk/storage';
import type { AnalyticsWindow } from './types.js';

export const webVitalEvent = '$web_vital';
const metrics = ['LCP', 'INP', 'CLS', 'TTFB', 'FCP'] as const;
export type WebVitalMetric = typeof metrics[number];
const [lcp, inp, ...otherMetrics] = metrics;
export const webVitalMetricSchema = defineProtocolUnion([
    defineProtocolLiteral(lcp), defineProtocolLiteral(inp), ...otherMetrics.map(metric => defineProtocolLiteral(metric)),
]);
export const webVitalMetricSql = metrics.map(metric => `'${metric}'`).join(', ');
export const webVitalPageSize = limits.maximumResultRows - 1;
const ratings = ['good', 'needs-improvement', 'poor'];
const devices = ['desktop', 'mobile', 'tablet'];

export function isWebVitalDevice(device: unknown): device is string {
    return typeof device === 'string' && devices.includes(device);
}

export function isWebVitalSample(properties: Record<string, string | number | boolean> | undefined): boolean {
    if (!properties) return false;
    const { metric, value, rating, device, deploymentId, navigationType } = properties;
    return webVitalMetricSchema.safeParse(metric).success && typeof value === 'number' && Number.isFinite(value) && value >= 0
        && (rating === undefined || typeof rating === 'string' && ratings.includes(rating))
        && (device === undefined || isWebVitalDevice(device))
        && (deploymentId === undefined || typeof deploymentId === 'string' && deploymentId.trim() !== '')
        && (navigationType === undefined || typeof navigationType === 'string' && navigationType.trim() !== '');
}

export type WebVitalsQuery = AnalyticsWindow & {
    bucketMs: number;
    metric?: WebVitalMetric;
    limit?: number;
    offset?: number;
};
export type WebVitalsRow = {
    at: number;
    metric: WebVitalMetric;
    path: string | null;
    deploymentId: string | null;
    p75: number;
    samples: number;
};

export function projectWebVitalsPage(rows: readonly WebVitalsRow[], limit: number) {
    return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}
