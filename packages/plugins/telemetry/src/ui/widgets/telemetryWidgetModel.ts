/**
 * The Telemetry widgets' pure rules: what a bound widget reads, and how a collector answer becomes
 * the numbers and lines it draws. The collector owns values, units and coverage; this module only
 * names them. Missing evidence stays null (drawn "—"), zero stays zero.
 */

import type { TelemetryMetricsReadInputV1, TelemetryMetricsReadResultV1 } from '@happier-dev/database-protocol';
import { formatCaptureShare, formatHappierDuration, type HappierSeries } from '@happier-dev/plugin-ui';
import {
  DEFAULT_TELEMETRY_WIDGET_METRIC,
  TELEMETRY_WIDGET_METRICS,
  type TelemetryCaptureMetric,
  type TelemetryWidgetMetricDefinition,
} from '../../widgetMetrics.js';

export const TELEMETRY_PLUGIN_ID = 'happier.telemetry';

/** The Environment a widget is bound to, as the `deployments.environments.telemetry` option source writes it. */
export type TelemetryWidgetEnvironmentV1 = Readonly<{
  serverId: string;
  environmentId: string;
}>;

export type TelemetryWidgetMetricV1 = TelemetryCaptureMetric;
export type TelemetryWidgetRangeV1 = '24h' | '7d';
/** What the Metric card draws: its number with the line under it (the default), or only one of them. */
export type TelemetryWidgetShowV1 = 'numberAndChart' | 'number' | 'chart';
/** One served route, as the `deployments.environments.telemetry.routes` option source writes it. */
export type TelemetryWidgetRouteV1 = Readonly<{ method: string; route: string }>;

export const HOUR_MS = 3_600_000;
export const TELEMETRY_WIDGET_RANGE_MS: Readonly<
  Record<TelemetryWidgetRangeV1, number>
> = Object.freeze({
  '24h': 24 * HOUR_MS,
  '7d': 7 * 24 * HOUR_MS,
});

function readText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The widget's bindings, as the host hands them to the mounted body. Anything unreadable is unbound. */
export function readTelemetryWidgetInputs(launchInput: unknown): Readonly<{
  environment: TelemetryWidgetEnvironmentV1 | null;
  metric: TelemetryWidgetMetricDefinition;
  range: TelemetryWidgetRangeV1;
  /** The route the metric is read for; null reads the whole service. Only request time and errors have one. */
  route: TelemetryWidgetRouteV1 | null;
  eventName: string | null;
  surface: string | null;
  show: TelemetryWidgetShowV1;
}> {
  const input = readRecord(launchInput);
  const environment = readRecord(input?.environment);
  const serverId = readText(environment?.serverId);
  const environmentId = readText(environment?.environmentId);
  const metric = TELEMETRY_WIDGET_METRICS.find(({ value }) => value === input?.metric)
    ?? DEFAULT_TELEMETRY_WIDGET_METRIC;
  const selected = readRecord(input?.route);
  const method = readText(selected?.method);
  const route = readText(selected?.route);
  return {
    environment: serverId && environmentId ? { serverId, environmentId } : null,
    metric,
    range: input?.range === '7d' ? '7d' : '24h',
    route: method && route && telemetryMetricHasRoute(metric.value) ? { method, route } : null,
    eventName: metric.source === 'trend' && !('event' in metric) ? readText(input?.eventName) : null,
    surface: metric.source === 'capture' ? null : readText(input?.surface),
    show: input?.show === 'number' || input?.show === 'chart' ? input.show : 'numberAndChart',
  };
}

/** Request time and error rate are measured per route; request rate and heap are the whole service's. */
function telemetryMetricHasRoute(
  metric: TelemetryWidgetMetricDefinition['value'],
): metric is 'p95' | 'p50' | 'errorRate' {
  return metric === 'p95' || metric === 'p50' || metric === 'errorRate';
}

/** "POST /checkout". */
export function formatTelemetryRoute(route: TelemetryWidgetRouteV1): string {
  return `${route.method} ${route.route}`;
}

/** The one collector measure each metric reads. Heap is the runtime metric the SDKs report; a route narrows request time and errors. */
export function telemetryWidgetMeasure(
  metric: TelemetryWidgetMetricV1,
  route: TelemetryWidgetRouteV1 | null = null,
): TelemetryMetricsReadInputV1['measure'] {
  if (metric === 'heap') return { kind: 'runtime', metricName: 'v8js.memory.heap.used', statistic: 'latest' };
  if (route && telemetryMetricHasRoute(metric)) {
    return { kind: 'route', routes: [{ method: route.method, route: route.route }], statistic: metric };
  }
  return { kind: 'http', statistic: metric };
}

/**
 * The measure the deploy comparison reads, or null when the metric has none: the comparison reads key-flow
 * measures, which are a route's request time or errors, or a runtime metric (heap).
 */
export function telemetryWidgetComparedMeasure(
  metric: TelemetryWidgetMetricV1,
  route: TelemetryWidgetRouteV1 | null,
): Exclude<TelemetryMetricsReadInputV1['measure'], { kind: 'http' }> | null {
  const measure = telemetryWidgetMeasure(metric, route);
  return measure.kind === 'http' ? null : measure;
}

type Measurements = TelemetryMetricsReadResultV1['result']['measurements'];
type MeasurementRead = Pick<TelemetryMetricsReadResultV1, 'result'>;
type Interval = TelemetryMetricsReadResultV1['trend'][number];

function measurementsOf(
  read: MeasurementRead,
): NonNullable<Measurements> | null {
  return read.result.measurements ?? null;
}

function secondsOf(
  window: Readonly<{ since: number; until: number }>,
): number | null {
  const seconds = (window.until - window.since) / 1000;
  return seconds > 0 ? seconds : null;
}

/** Requests per second over the read window, from the collector's request count. */
export function readRequestRate(
  read: MeasurementRead,
): number | null {
  const measured = measurementsOf(read);
  const seconds = measured
    ? secondsOf(measured.observedWindow ?? measured.window)
    : null;
  return measured?.requestCount === undefined || seconds === null
    ? null
    : measured.requestCount / seconds;
}

export function readP95Ms(read: MeasurementRead): number | null {
  return measurementsOf(read)?.p95Ms ?? null;
}

export function readErrorRate(
  read: MeasurementRead,
): number | null {
  return measurementsOf(read)?.errorRate ?? null;
}

/** The selected metric's one number for the window. */
export function readMetricValue(
  metric: TelemetryWidgetMetricV1,
  read: MeasurementRead,
): number | null {
  if (metric === 'requests') return readRequestRate(read);
  if (metric === 'errorRate') return readErrorRate(read);
  if (metric === 'p95') return readP95Ms(read);
  const measured = measurementsOf(read);
  if (metric === 'p50') return measured?.p50Ms ?? null;
  return measured?.value ?? null;
}

/**
 * A line over the window's intervals. Only metric points arrive as intervals; sampled spans are
 * single requests, so they draw no line rather than a line of ones.
 */
export function readTelemetryWidgetSeries(
  read: TelemetryMetricsReadResultV1,
  id: string,
  pick: (interval: Interval) => number | null | undefined,
) {
  if (measurementsOf(read)?.basis !== 'metric_points' || read.trend.length < 2)
    return null;
  const points = read.trend.map((interval) => ({
    id: JSON.stringify([interval.since, interval.until]),
    x: interval.until,
    y: pick(interval) ?? null,
  }));
  return points.some(point => point.y !== null) ? ({ id, label: id, points } satisfies HappierSeries) : null;
}

export const intervalRequestRate = (interval: Interval): number | null => {
  const seconds = secondsOf(interval);
  return interval.count === undefined || seconds === null
    ? null
    : interval.count / seconds;
};
export const intervalP95 = (interval: Interval): number | undefined =>
  interval.p95 ?? interval.value;
export const intervalErrorRate = (interval: Interval): number | undefined =>
  interval.errorRate ?? undefined;

/** The value a metric's line draws per interval: the read's own statistic. */
export function intervalMetricValue(
  metric: TelemetryWidgetMetricV1,
): (interval: Interval) => number | null | undefined {
  if (metric === 'requests') return intervalRequestRate;
  if (metric === 'errorRate') return intervalErrorRate;
  if (metric === 'p50') return (interval) => interval.p50 ?? interval.value;
  if (metric === 'p95') return intervalP95;
  return (interval) => interval.value;
}

/** A gap can withhold the window figure even when the collector measured some intervals. */
export function readTelemetryWidgetFigure(
  metric: TelemetryWidgetMetricV1,
  read: TelemetryMetricsReadResultV1,
  seriesId: string = metric,
) {
  const value = readMetricValue(metric, read);
  const pick = intervalMetricValue(metric);
  const series = readTelemetryWidgetSeries(read, seriesId, pick);
  const measurements = measurementsOf(read);
  if (value === null && (metric === 'p95' || metric === 'errorRate')
    && measurements?.basis === 'metric_points' && measurements.reasons.includes('gap')) {
    let latestUntil = -Infinity;
    let latestValue = null;
    for (const interval of read.trend) {
      const measured = pick(interval);
      if (measured != null && interval.until >= latestUntil) {
        latestUntil = interval.until;
        latestValue = measured;
      }
    }
    if (latestValue !== null) return { value: latestValue, series, latestMeasuredInterval: true };
  }
  return { value, series, latestMeasuredInterval: false };
}

const TELEMETRY_WIDGET_UTF8_DECODER = new TextDecoder();
const MAX_TELEMETRY_NUMBER_FORMATTERS = 64;
let lastTelemetryNumberFormatCtor: typeof Intl.NumberFormat | undefined;
const telemetryNumberFormatters = new Map<string, Intl.NumberFormat>();

/**
 * The share of requests that worked, to a tenth of a percent and rounded down, so a day with any failure never
 * reads as 100%.
 */
export function formatWorkedShare(errorRate: number, locale: string | undefined): string {
  const worked = Math.floor(Math.round((1 - errorRate) * 1e6) / 1e3) / 10;
  return `${formatTelemetryNumber(locale, 1, errorRate > 0 ? Math.min(worked, 99.9) : worked)}%`;
}

function formatTelemetryNumber(
  locale: string | undefined,
  fractionDigits: number,
  input: number,
): string {
  const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.NumberFormat : undefined;
  if (typeof Ctor !== 'function') {
    return fractionDigits === 0 ? String(Math.round(input)) : input.toFixed(fractionDigits);
  }
  if (lastTelemetryNumberFormatCtor !== Ctor) {
    telemetryNumberFormatters.clear();
    lastTelemetryNumberFormatCtor = Ctor;
  }
  const key = `${locale ?? ''}\0${fractionDigits}`;
  let formatter = telemetryNumberFormatters.get(key);
  if (formatter === undefined) {
    if (telemetryNumberFormatters.size >= MAX_TELEMETRY_NUMBER_FORMATTERS) {
      const oldest = telemetryNumberFormatters.keys().next().value;
      if (oldest !== undefined) telemetryNumberFormatters.delete(oldest);
    }
    formatter = new Ctor(locale, {
      maximumFractionDigits: fractionDigits,
      minimumFractionDigits: 0,
    });
    telemetryNumberFormatters.set(key, formatter);
  }
  return formatter.format(input);
}

/** Format the selected metric in its own unit; null is "—". */
export function formatTelemetryMetric(
  metric: TelemetryWidgetMetricDefinition['value'],
  value: number | null,
  locale: string | undefined,
): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const number = (fractionDigits: number, input: number) =>
    formatTelemetryNumber(locale, fractionDigits, input);
  if (metric === 'errorRate' || metric === 'funnelConversion') return formatCaptureShare(value, locale);
  if (metric === 'requests') return `${number(value < 10 ? 1 : 0, value)}/s`;
  if (metric === 'heap') {
    const megabytes = value / 1_000_000;
    return megabytes >= 1000
      ? `${number(1, megabytes / 1000)} GB`
      : `${number(0, megabytes)} MB`;
  }
  if (metric === 'p95' || metric === 'p50') return formatHappierDuration(value, locale);
  return number(0, value);
}

export function projectTelemetryEnvironment(
  bytes: Uint8Array,
  environmentId: string,
): Readonly<{ caption: string | null; metricsEnabled?: boolean }> | null {
  let payload: unknown;
  try {
    payload = JSON.parse(TELEMETRY_WIDGET_UTF8_DECODER.decode(bytes));
  } catch {
    return null;
  }
  const page = readRecord(payload);
  const items = Array.isArray(page?.items) ? page.items : [];
  let item: Record<string, unknown> | undefined;
  for (const rawItem of items) {
    const row = readRecord(rawItem);
    if (readRecord(row?.environment)?.id === environmentId) {
      item = row ?? undefined;
      break;
    }
  }
  if (!item) return null;
  const parts = [readText(item.projectSourceName), readText(item.title)].filter(
    (part): part is string => part !== null,
  );
  return {
    caption: parts.length > 0 ? parts.join(' · ') : null,
    ...(typeof item.metricsEnabled === 'boolean' ? { metricsEnabled: item.metricsEnabled } : {}),
  };
}

/** "billing-api · Production" from the Environment list's own names. */
export function describeTelemetryEnvironment(bytes: Uint8Array, environmentId: string): string | null {
  return projectTelemetryEnvironment(bytes, environmentId)?.caption ?? null;
}

/** A route's mean time per request over the window, which the slowest-routes list ranks by. */
export function readEndpointMeanMs(
  endpoint: Readonly<{ requestCount: number; totalDurationMs: number }>,
): number | null {
  return endpoint.requestCount > 0
    ? endpoint.totalDurationMs / endpoint.requestCount
    : null;
}
