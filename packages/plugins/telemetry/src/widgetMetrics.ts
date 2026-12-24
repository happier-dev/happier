/** The Metric widget's choices, shared by its setup declaration and mounted read. */
export const DEFAULT_TELEMETRY_WIDGET_METRIC = {
  value: 'p95', label: { key: 'plugins.telemetry.text.p95RequestTime', fallback: 'p95 request time' }, source: 'capture',
} as const;

export const TELEMETRY_WIDGET_METRICS = [
  DEFAULT_TELEMETRY_WIDGET_METRIC,
  { value: 'p50', label: { key: 'plugins.telemetry.text.medianRequestTime', fallback: 'Median request time' }, source: 'capture' },
  { value: 'errorRate', label: { key: 'plugins.telemetry.text.errorRate', fallback: 'Error rate' }, source: 'capture' },
  { value: 'requests', label: { key: 'plugins.telemetry.text.requests', fallback: 'Requests' }, source: 'capture' },
  { value: 'heap', label: { key: 'plugins.telemetry.text.heapUsed', fallback: 'Heap used' }, source: 'capture' },
  { value: 'visitors', label: { key: 'plugins.telemetry.text.uniqueVisitors', fallback: 'Unique visitors' }, source: 'trend', field: 'uniqueActors' },
  { value: 'pageviews', label: { key: 'plugins.telemetry.text.pageviews', fallback: 'Pageviews' }, source: 'trend', field: 'events', event: '$pageview' },
  { value: 'events', label: { key: 'plugins.telemetry.text.events', fallback: 'Events' }, source: 'trend', field: 'events' },
  { value: 'funnelConversion', label: { key: 'plugins.telemetry.text.funnelConversion', fallback: 'Funnel conversion' }, source: 'funnel' },
] as const;

export type TelemetryWidgetMetricDefinition = (typeof TELEMETRY_WIDGET_METRICS)[number];
export type TelemetryCaptureMetric = Extract<TelemetryWidgetMetricDefinition, { source: 'capture' }>['value'];
