/**
 * The Telemetry widgets (D36): installed contributions the person adds from Add widget → Telemetry.
 * Installed is not added: every one is `available`, never shown on Home before the person picks it.
 * Each binds one Environment through the host's `deployments.environments.telemetry` option source;
 * the body reads the collector only while the host presents it.
 */

import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import type { UiRenderer, UiView } from '@happier-dev/plugin-sdk/ui';
import { DEFAULT_TELEMETRY_WIDGET_METRIC, TELEMETRY_WIDGET_METRICS } from './widgetMetrics.js';

/** The host option source that lists the Home's Environments with telemetry on (protocol `inputs`). */
export const TELEMETRY_WIDGET_ENVIRONMENT_OPTIONS_SOURCE_ID =
  'deployments.environments.telemetry';
/** The host option source that lists the routes the chosen Environment served (protocol `inputs`). */
export const TELEMETRY_WIDGET_ROUTE_OPTIONS_SOURCE_ID =
  'deployments.environments.telemetry.routes';

export const TELEMETRY_WIDGET_ARTIFACTS = Object.freeze({
  appVitals: 'telemetry-app-vitals-widget-native',
  metric: 'telemetry-metric-widget-native',
  slowestRoutes: 'telemetry-slowest-routes-widget-native',
});

type WidgetInputs = Extract<UiView, { container: 'widget'; inputs: object }>['inputs'];

const environmentSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['serverId', 'environmentId'],
  properties: {
    serverId: { type: 'string', minLength: 1 },
    environmentId: { type: 'string', minLength: 1 },
  },
} satisfies PluginJsonSchema;

const environmentField: WidgetInputs['fields'][number] = {
  path: 'environment',
  title: { key: 'plugins.telemetry.text.environment', fallback: 'Environment' },
  widget: 'select',
  required: true,
  optionsSourceId: TELEMETRY_WIDGET_ENVIRONMENT_OPTIONS_SOURCE_ID,
};

const environmentInputs: WidgetInputs = { fields: [environmentField] };
const environmentInputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['environment'],
  properties: { environment: environmentSchema },
} satisfies PluginJsonSchema;

const METRIC_OPTIONS = TELEMETRY_WIDGET_METRICS.map(({ value, label }) => ({ value, label }));
const RANGE_OPTIONS = [
  { value: '24h', label: { key: 'plugins.telemetry.text.last24Hours', fallback: 'Last 24 hours' } },
  { value: '7d', label: { key: 'plugins.telemetry.text.last7Days', fallback: 'Last 7 days' } },
];
const SHOW_OPTIONS = [
  { value: 'numberAndChart', label: { key: 'plugins.telemetry.text.numberAndChart', fallback: 'Number and chart' } },
  { value: 'number', label: { key: 'plugins.telemetry.text.numberFigure', fallback: 'Number' } },
  { value: 'chart', label: { key: 'plugins.telemetry.text.chart', fallback: 'Chart' } },
];

const metricInputs: WidgetInputs = {
  fields: [
    environmentField,
    {
      path: 'metric',
      title: { key: 'plugins.telemetry.text.metric', fallback: 'Metric' },
      widget: 'select',
      required: true,
      options: METRIC_OPTIONS,
      defaultValue: DEFAULT_TELEMETRY_WIDGET_METRIC.value,
    },
    {
      // Request time and error rate read for one route when one is chosen; otherwise for the whole service.
      path: 'route',
      title: { key: 'plugins.telemetry.text.route', fallback: 'Route' },
      description: { key: 'plugins.telemetry.text.forRequestTimeAndErrorRateLeave', fallback: 'For request time and error rate. Leave empty for the whole service.' },
      widget: 'select',
      required: false,
      optionsSourceId: TELEMETRY_WIDGET_ROUTE_OPTIONS_SOURCE_ID,
    },
    {
      path: 'eventName',
      title: { key: 'plugins.telemetry.text.eventName', fallback: 'Event name' },
      description: { key: 'plugins.telemetry.text.leaveEmptyToIncludeAllEvents', fallback: 'Leave empty to include all events.' },
      widget: 'text',
      required: false,
      visibleWhen: {
        op: 'or',
        any: TELEMETRY_WIDGET_METRICS
          .filter((metric) => metric.source === 'trend' && !('event' in metric))
          .map(({ value }) => ({ op: 'eq', path: 'metric', value })),
      },
    },
    {
      path: 'surface',
      title: { key: 'plugins.telemetry.text.surface', fallback: 'Surface' },
      description: { key: 'plugins.telemetry.text.matchAServiceNameSuchAsApp', fallback: 'Match a service name, such as app-ios. Leave empty to include all surfaces.' },
      widget: 'text',
      required: false,
      visibleWhen: {
        op: 'or',
        any: TELEMETRY_WIDGET_METRICS
          .filter((metric) => metric.source !== 'capture')
          .map(({ value }) => ({ op: 'eq', path: 'metric', value })),
      },
    },
    {
      path: 'range',
      title: { key: 'plugins.telemetry.text.range', fallback: 'Range' },
      widget: 'select',
      required: true,
      options: RANGE_OPTIONS,
      defaultValue: '24h',
    },
    {
      path: 'show',
      title: { key: 'plugins.telemetry.text.show', fallback: 'Show' },
      widget: 'select',
      required: true,
      options: SHOW_OPTIONS,
      defaultValue: 'numberAndChart',
    },
  ],
};
const metricInputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['environment', 'metric', 'range'],
  properties: {
    environment: environmentSchema,
    metric: {
      type: 'string',
      enum: METRIC_OPTIONS.map((option) => option.value),
    },
    route: {
      type: 'object',
      additionalProperties: false,
      required: ['method', 'route'],
      properties: {
        method: { type: 'string', minLength: 1 },
        route: { type: 'string', minLength: 1 },
      },
    },
    eventName: { type: 'string' },
    surface: { type: 'string' },
    range: {
      type: 'string',
      enum: RANGE_OPTIONS.map((option) => option.value),
    },
    show: {
      type: 'string',
      enum: SHOW_OPTIONS.map((option) => option.value),
    },
  },
} satisfies PluginJsonSchema;

export const TELEMETRY_SLOWEST_ROUTES_SIZES = {
  sizes: ['medium', 'wide', 'tall'],
  defaultSize: 'medium',
} satisfies Extract<UiView, { container: 'widget' }>['sizeDeclaration'];

export const TELEMETRY_WIDGET_VIEWS: readonly UiView[] = [
  {
    id: 'app-vitals',
    container: 'widget',
    target: { kind: 'app' },
    renderer: 'app-vitals-widget',
    icon: 'pulse',
    title: {
      key: 'plugins.telemetry.widgets.appVitals',
      fallback: 'App vitals',
    },
    description: {
      key: 'plugins.telemetry.widgets.appVitals.description',
      fallback: 'Requests, p95 and errors, each with its line',
    },
    home: { default: 'available' },
    sizeDeclaration: { sizes: ['medium', 'wide'], defaultSize: 'medium' },
    inputs: environmentInputs,
    inputSchema: environmentInputSchema,
  },
  {
    id: 'metric',
    container: 'widget',
    target: { kind: 'app' },
    renderer: 'metric-widget',
    icon: 'chart',
    title: { key: 'plugins.telemetry.widgets.metric', fallback: 'App metric' },
    description: {
      key: 'plugins.telemetry.widgets.metric.description',
      fallback: 'App performance and product analytics',
    },
    home: { default: 'available' },
    sizeDeclaration: {
      sizes: ['small', 'medium', 'wide'],
      defaultSize: 'medium',
    },
    inputs: metricInputs,
    inputSchema: metricInputSchema,
  },
  {
    id: 'slowest-routes',
    container: 'widget',
    target: { kind: 'app' },
    renderer: 'slowest-routes-widget',
    icon: 'list',
    title: {
      key: 'plugins.telemetry.widgets.slowestRoutes',
      fallback: 'Slowest routes',
    },
    description: {
      key: 'plugins.telemetry.widgets.slowestRoutes.description',
      fallback: 'The slowest routes and their error rates',
    },
    home: { default: 'available' },
    sizeDeclaration: TELEMETRY_SLOWEST_ROUTES_SIZES,
    inputs: environmentInputs,
    inputSchema: environmentInputSchema,
  },
];

/** The widgets read collector Actions (and the Environment list for their names) through the mounted host. */
export const TELEMETRY_WIDGET_RENDERERS: readonly UiRenderer[] = [
  {
    id: 'app-vitals-widget',
    kind: 'reactNative',
    artifact: TELEMETRY_WIDGET_ARTIFACTS.appVitals,
    requiredHostMethods: ['executeAction'],
  },
  {
    id: 'metric-widget',
    kind: 'reactNative',
    artifact: TELEMETRY_WIDGET_ARTIFACTS.metric,
    requiredHostMethods: ['executeAction'],
  },
  {
    id: 'slowest-routes-widget',
    kind: 'reactNative',
    artifact: TELEMETRY_WIDGET_ARTIFACTS.slowestRoutes,
    requiredHostMethods: ['executeAction'],
  },
];
