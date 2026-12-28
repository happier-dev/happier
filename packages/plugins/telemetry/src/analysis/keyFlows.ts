import type { HealthCheckResultV1 } from '@happier-dev/plugin-sdk';
import { httpMetricRouteDimensions, type NormalizedMetricPoint } from '../otlp/types.js';
import type { CaptureHttpSpanSummary, CaptureKeyFlowSpan } from '../store/capture.js';
import type { KeyFlowConfig, KeyFlowReadInput } from '../healthSchemas.js';
import { analyzeMetricWindow, type MetricWindowAnalysis } from './metrics.js';

export type KeyFlowMeasurements = NonNullable<HealthCheckResultV1['measurements']>;
export type KeyFlowSelection = Readonly<{ serviceName?: string; serviceVersion?: string;
    measure: Exclude<KeyFlowReadInput['measure'], { kind: 'spend' }> }>;
export type KeyFlowWindowInput = KeyFlowSelection & Readonly<{ window: Readonly<{ since: number; until: number }>;
    points: readonly NormalizedMetricPoint[];
    // The capture query scopes spans to the selected version.
    spans: readonly CaptureKeyFlowSpan[]; spanSummary?: CaptureHttpSpanSummary | null }>;
const kind = { pluginId: 'happier.telemetry', localId: 'key-flow' } as const;
export const keyFlowRouteKey = (method: unknown, route: unknown): string => JSON.stringify([method, route]);

function empty(input: Pick<KeyFlowWindowInput, 'measure' | 'window'>, reasons: string[]): KeyFlowMeasurements {
    return { measure: input.measure.kind === 'runtime' ? input.measure.metricName : input.measure.statistic,
        unit: input.measure.kind === 'runtime' ? '' : input.measure.statistic === 'errorRate' ? '1'
            : input.measure.statistic === 'requests' ? '{request}' : 'ms',
        basis: 'metric_points', producers: [], window: input.window, completeness: 'unknown', reasons };
}

/** A metric population wins over samples for that producer; other emitted services remain included. */
export function selectKeyFlowHttpHistogram(input: KeyFlowSelection & Pick<KeyFlowWindowInput, 'points'>) {
    const routes = input.measure.kind === 'route' ? new Set(input.measure.routes.map(item => keyFlowRouteKey(item.method, item.route))) : undefined;
    return input.points.filter(point => point.metricType === 'histogram' && point.name === 'http.server.request.duration'
        && (input.serviceName === undefined || point.serviceName === input.serviceName)
        && (input.serviceVersion === undefined || point.serviceVersion === input.serviceVersion)
        && (!routes || routes.has(keyFlowMetricRoute(point))));
}

export function keyFlowMetricRoute(point: NormalizedMetricPoint): string {
    const { method, legacyMethod, route } = httpMetricRouteDimensions;
    return keyFlowRouteKey(point.dimensions[method] ?? point.dimensions[legacyMethod], point.dimensions[route]);
}

export function keyFlowRoutesWithoutHistogram(
    routes: Extract<KeyFlowSelection['measure'], { kind: 'route' }>['routes'],
    histogram: readonly NormalizedMetricPoint[],
) {
    const measured = new Set(histogram.map(keyFlowMetricRoute));
    return routes.filter(route => !measured.has(keyFlowRouteKey(route.method, route.route)));
}

function selectKeyFlowHttpEvidence(input: KeyFlowWindowInput) {
    const histogram = selectKeyFlowHttpHistogram(input);
    const unmeasured = input.measure.kind === 'route' ? keyFlowRoutesWithoutHistogram(input.measure.routes, histogram) : undefined;
    const routes = unmeasured && new Set(unmeasured.map(item => keyFlowRouteKey(item.method, item.route)));
    const measuredServices = input.serviceName === undefined && input.measure.kind === 'http' && input.measure.statistic === 'requests'
        ? new Set(histogram.map(point => point.serviceName)) : undefined;
    const spans = input.spans.filter(span => span.kind === 'span' && span.spanKind === 2
        && (input.serviceName === undefined || span.serviceName === input.serviceName)
        && !measuredServices?.has(span.serviceName ?? undefined)
        && span.at >= input.window.since && span.at < input.window.until
        && (!routes || routes.has(keyFlowRouteKey(span.endpointMethod, span.endpointRoute))) && typeof span.durationMs === 'number');
    return { histogram, spans, routes };
}

/** Authored emitted identities only: no URL inference, learned routes or correlation engine. */
export function analyzeKeyFlow(input: KeyFlowWindowInput): KeyFlowMeasurements {
    return analyzeKeyFlowEvidence(input).measurements;
}

export function analyzeKeyFlowEvidence(input: KeyFlowWindowInput): {
    measurements: KeyFlowMeasurements;
    metric?: { summary: MetricWindowAnalysis; failed?: MetricWindowAnalysis; hasStatuses?: boolean; scale?: number };
} {
    if (input.measure.kind === 'runtime') {
        const metricName = input.measure.metricName;
        const dimensions = input.measure.dimensions ?? [];
        const selected = input.points.filter(point => point.name === metricName
            && (input.serviceName === undefined || point.serviceName === input.serviceName)
            && (input.serviceVersion === undefined || point.serviceVersion === input.serviceVersion)
            && dimensions.every(item => point.dimensions[item.name] === item.value));
        const result = analyzeMetricWindow(selected, { ...input.window, statistic: input.measure.statistic });
        return { metric: { summary: result }, measurements: { measure: metricName, ...(result.value === undefined ? {} : { value: result.value }), unit: result.unit,
            basis: 'metric_points', producers: [...result.producers], window: input.window,
            ...(result.observedWindow ? { observedWindow: result.observedWindow } : {}),
            completeness: result.status === 'inconclusive' ? 'unknown' : result.status, reasons: [...result.reasons] } };
    }
    const measure = input.measure;
    const { histogram, spans, routes } = selectKeyFlowHttpEvidence(input);
    if (histogram.length && routes?.size) {
        // Samples cannot complete the histogram population of the remaining routes.
        const hasSamples = Boolean(input.spanSummary) || spans.length > 0;
        return { measurements: { ...empty(input, [hasSamples ? 'sampled_traffic' : 'no_traffic']),
            basis: hasSamples ? 'mixed_telemetry' : 'metric_points' } };
    }
    if (histogram.length) {
        const latency = analyzeMetricWindow(histogram, { ...input.window,
            statistic: measure.statistic === 'p50' ? 'p50' : 'p95' });
        const countBased = measure.statistic === 'errorRate' || measure.statistic === 'requests';
        const summary = countBased ? analyzeMetricWindow(histogram, { ...input.window, statistic: 'count' }) : latency;
        const errors = histogram.filter(point => Number(point.dimensions['http.response.status_code'] ?? point.dimensions['http.status_code']) >= 500);
        const failed = errors.length ? analyzeMetricWindow(errors, { ...input.window, statistic: 'count' }) : undefined;
        const scale = latency.unit === 's' ? 1000 : latency.unit === 'ms' ? 1 : undefined;
        const hasStatuses = histogram.every(point => typeof (point.dimensions['http.response.status_code'] ?? point.dimensions['http.status_code']) !== 'undefined');
        const errorRate = hasStatuses && summary.count && (!failed || failed.status !== 'inconclusive')
            ? (failed?.count ?? 0) / summary.count : undefined;
        const p50Ms = scale === undefined || latency.p50 === undefined ? undefined : latency.p50 * scale;
        const p95Ms = scale === undefined || latency.p95 === undefined ? undefined : latency.p95 * scale;
        const value = measure.statistic === 'requests' ? summary.count
            : measure.statistic === 'errorRate' ? errorRate : measure.statistic === 'p50' ? p50Ms : p95Ms;
        const reasons = [...new Set([...summary.reasons, ...(measure.statistic === 'errorRate' ? failed?.reasons ?? [] : [])])];
        if (value === undefined && summary.status !== 'inconclusive' && !reasons.length) {
            reasons.push(measure.statistic === 'errorRate' ? hasStatuses ? 'no_traffic' : 'http_status_missing' : 'unsupported_duration_unit');
        }
        const measurement: KeyFlowMeasurements = { measure: measure.statistic, ...(value === undefined ? {} : { value }),
            unit: measure.statistic === 'requests' ? '{request}' : measure.statistic === 'errorRate' ? '1' : 'ms',
            basis: 'metric_points', producers: [...summary.producers], window: input.window,
            ...(summary.observedWindow ? { observedWindow: summary.observedWindow } : {}),
            completeness: summary.status !== 'inconclusive' && value !== undefined
                ? summary.status === 'partial' || measure.statistic === 'errorRate' && failed?.status === 'partial' ? 'partial' : 'complete' : 'unknown',
            reasons,
            ...(p50Ms === undefined ? {} : { p50Ms }), ...(p95Ms === undefined ? {} : { p95Ms }),
            ...(errorRate === undefined ? {} : { errorRate }), ...(summary.count === undefined ? {} : { requestCount: summary.count }) };
        if (input.serviceName === undefined && measure.kind === 'http' && measure.statistic === 'requests' && (input.spanSummary || spans.length)) {
            const sampled = analyzeKeyFlow({ ...input, points: [], spans });
            const total = value === undefined || sampled.value === undefined ? undefined : value + sampled.value;
            return { measurements: { ...measurement, ...(total === undefined ? {} : { value: total, requestCount: total }),
                basis: 'mixed_telemetry', producers: [...measurement.producers, ...sampled.producers],
                completeness: measurement.completeness === 'unknown' ? 'unknown' : 'partial',
                reasons: [...new Set([...measurement.reasons, ...sampled.reasons])] } };
        }
        return { measurements: measurement, metric: { summary, failed, hasStatuses, scale } };
    }
    // Trace samples are observed traffic, never a claim about the full request population.
    const sample = input.spanSummary === undefined ? summarizeSampledSpans(spans) : input.spanSummary;
    if (!sample) return { measurements: empty(input, ['no_traffic']) };
    if (routes) {
        const observedRoutes = sample.routeCount ?? new Set(spans.map(span =>
            keyFlowRouteKey(span.endpointMethod, span.endpointRoute))).size;
        if (observedRoutes < routes.size) {
            return { measurements: { ...empty(input, ['no_traffic']), basis: 'sampled_spans' } };
        }
    }
    const { requestCount, p50Ms, p95Ms, errorRate, serviceNames } = sample;
    return { measurements: { measure: measure.statistic, value: measure.statistic === 'requests' ? requestCount
        : measure.statistic === 'errorRate' ? errorRate : measure.statistic === 'p50' ? p50Ms : p95Ms,
        unit: measure.statistic === 'requests' ? '{request}' : measure.statistic === 'errorRate' ? '1' : 'ms',
        p50Ms, p95Ms, errorRate, requestCount,
        basis: 'sampled_spans', producers: serviceNames.map(serviceName => serviceName === null ? {} : { serviceName }), window: input.window,
        completeness: 'partial', reasons: ['sampled_traffic'] } };
}

function summarizeSampledSpans(spans: readonly CaptureKeyFlowSpan[]): CaptureHttpSpanSummary | null {
    if (!spans.length) return null;
    const durations = spans.map(span => span.durationMs!).sort((left, right) => left - right);
    const percentile = (quantile: number) => durations[Math.ceil(durations.length * quantile) - 1]!;
    return { requestCount: spans.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95),
        errorRate: spans.filter(span => span.outcome === 'error' || (span.httpStatusCode ?? 0) >= 500).length / spans.length,
        serviceNames: [...new Set(spans.map(span => span.serviceName ?? null))] };
}

/** Existing saved health lifecycle consumes this finite summary without telemetry-specific notices or state. */
export function evaluateKeyFlow(measurements: KeyFlowMeasurements, threshold: KeyFlowConfig['threshold'] | undefined,
    observedAt: number, observerMachineId: string, vantage: 'sameMachine' | 'outside' = 'sameMachine'): HealthCheckResultV1 {
    const unknown = measurements.completeness === 'unknown' || measurements.value === undefined;
    const failed = !unknown && threshold !== undefined && (threshold.operator === 'above'
        ? measurements.value! > threshold.value : measurements.value! < threshold.value);
    // A breached limit is a failing flow (warning), never an unreachable target: 'down' stays for checks that cannot answer (D33).
    const status = unknown ? 'unknown' : failed ? 'degraded' : 'up';
    const reason = unknown ? measurements.reasons[0] ?? 'measurement_unavailable' : failed ? 'threshold_exceeded' : 'within_threshold';
    return { status, observedAt, measurements,
        ...((measurements.measure === 'p50' || measurements.measure === 'p95') && measurements.value !== undefined
            ? { latencyMs: measurements.value } : {}),
        cause: { kind, observerMachineId, vantage, reason },
        evidence: { v: 1, items: [{ source: { kind: 'alert', label: 'Key flow' }, author: { kind: 'process' },
            text: `Key flow check: ${status} (${reason}).` }] } };
}
