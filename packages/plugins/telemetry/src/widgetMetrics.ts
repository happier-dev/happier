/** The Metric widget's choices, shared by its setup declaration and mounted read. */
export const DEFAULT_TELEMETRY_WIDGET_METRIC = {
  value: 'p95', label: 'p95 request time', source: 'capture',
} as const;

export const TELEMETRY_WIDGET_METRICS = [
  DEFAULT_TELEMETRY_WIDGET_METRIC,
  { value: 'p50', label: 'Median request time', source: 'capture' },
  { value: 'errorRate', label: 'Error rate', source: 'capture' },
  { value: 'requests', label: 'Requests', source: 'capture' },
  { value: 'heap', label: 'Heap used', source: 'capture' },
  { value: 'visitors', label: 'Unique visitors', source: 'trend', field: 'uniqueActors' },
  { value: 'pageviews', label: 'Pageviews', source: 'trend', field: 'events', event: '$pageview' },
  { value: 'events', label: 'Events', source: 'trend', field: 'events' },
  { value: 'funnelConversion', label: 'Funnel conversion', source: 'funnel' },
] as const;

export type TelemetryWidgetMetricDefinition = (typeof TELEMETRY_WIDGET_METRICS)[number];
export type TelemetryCaptureMetric = Extract<TelemetryWidgetMetricDefinition, { source: 'capture' }>['value'];
