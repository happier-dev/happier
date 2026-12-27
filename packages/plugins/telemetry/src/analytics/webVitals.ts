import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';
import type { ProtocolSchemaInput } from '@happier-dev/plugin-sdk/protocol';
import type { AnalyticsFilterV1, AnalyticsWindow } from './types.js';

const { metrics, metric: webVitalMetricSchema, devices, maximumPageSize, hostedInput, result } = TELEMETRY_ANALYTICS_SCHEMAS_V1.webVitals;
export const webVitalMetricSql = metrics.map(metric => `'${metric}'`).join(', ');
export const webVitalPageSize = maximumPageSize;
export const webVitalEvent = '$web_vital';
const ratings = ['good', 'needs-improvement', 'poor'];

export function isWebVitalDevice(device: unknown): device is (typeof devices)[number] {
    return devices.some(value => value === device);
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

export type WebVitalsQuery = AnalyticsWindow & Omit<ProtocolSchemaInput<typeof hostedInput>, 'serverId' | 'environmentId'>;
export type WebVitalsRow = ReturnType<typeof result.parse>['rows'][number];

export function selectWebVitalSamples({ path, device, filters, ...window }: WebVitalsQuery): AnalyticsWindow & { event: string } {
    const sampleFilters: AnalyticsFilterV1[] = [...(filters ?? [])];
    if (path !== undefined) sampleFilters.push({ kind: 'path', operator: 'is', value: path });
    if (device !== undefined) sampleFilters.push({ kind: 'device', operator: 'is', value: device });
    return { ...window, event: webVitalEvent, filters: sampleFilters };
}

export function projectWebVitalsPage(rows: readonly WebVitalsRow[], limit: number) {
    return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}
