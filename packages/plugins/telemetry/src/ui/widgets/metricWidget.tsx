/**
 * **Metric** (D36 Add widget → Telemetry): one app metric over a window — its number, then its line
 * filling the card, drawn by the same chart owner as the Machine metric widget.
 */

import * as React from 'react';
import type { RenderSurface } from '@happier-dev/plugin-sdk/ui';
import {
  HappierDataMetric,
  PaneHeaderContent,
  Stack,
  Text,
  defineUiSurface,
  usePluginTheme,
  usePluginTranslation,
  useSurfaceContext,
  type HappierSeries,
} from '@happier-dev/plugin-ui';

import {
  HOUR_MS,
  TELEMETRY_WIDGET_RANGE_MS,
  formatTelemetryMetric,
  formatTelemetryRoute,
  intervalMetricValue,
  readComparedBeforeValue,
  readMetricValue,
  readTelemetryWidgetInputs,
  readTelemetryWidgetSeries,
  telemetryWidgetComparedMeasure,
  telemetryWidgetMeasure,
  type TelemetryWidgetRangeV1,
} from './telemetryWidgetModel.js';
import {
  TelemetryWidgetQuiet,
  useTelemetryWidgetRead,
} from './useTelemetryWidgetRead.js';
import {
  TelemetryWidgetLine,
  TelemetryWidgetStale,
  TelemetryWidgetState,
} from './telemetryWidgetParts.js';

const TEST_ID = 'telemetry.metric';
/** The line's floor: a glance line at a card's smallest room. */
const LINE_HEIGHT = 44;

type Translate = ReturnType<typeof usePluginTranslation>;

function rangeLabel(range: TelemetryWidgetRangeV1, text: Translate): string {
  return range === '7d'
    ? text('plugins.telemetry.widgets.last7d', 'last 7 days')
    : text('plugins.telemetry.widgets.last24h', 'last 24 h');
}

type MetricRead = Readonly<{
  value: number | null;
  series: HappierSeries | null;
  before: number | null;
}>;

export function TelemetryMetricWidget(
  props: Readonly<{ launchInput: unknown }>,
): React.ReactElement {
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  const locale = useSurfaceContext().locale;
  const launchKey = JSON.stringify(props.launchInput ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const inputs = React.useMemo(
    () => readTelemetryWidgetInputs(props.launchInput),
    [launchKey],
  );
  const { metric, range, route, eventName, surface, show } = inputs;
  const { state, caption, retry } = useTelemetryWidgetRead<MetricRead>({
    environment: inputs.environment,
    windowMs: TELEMETRY_WIDGET_RANGE_MS[range],
    surface,
    readKey: JSON.stringify([metric.value, route, eventName]),
    read: async (reader) => {
      if (metric.source === 'funnel') {
        const funnel = await reader.funnel();
        return { value: funnel.steps.at(-1)?.conversionFromStart ?? null, series: null, before: null };
      }
      if (metric.source === 'trend') {
        const event = 'event' in metric ? metric.event : eventName;
        // Both widget ranges use hourly buckets, like the Product tab.
        const trend = await reader.eventsTrend({
          bucketMs: HOUR_MS,
          ...(event === null ? {} : { event }),
        });
        return {
          value: metric.field === 'uniqueActors' ? trend.uniqueActors : trend.totalEvents,
          series: trend.buckets.length < 2 ? null : {
            id: metric.value,
            label: metric.label,
            points: trend.buckets.map((bucket) => ({
              id: String(bucket.at), x: bucket.at, y: bucket[metric.field],
            })),
          },
          before: null,
        };
      }
      // Capture metrics are scoped to the collector's first matching service.
      const service = (await reader.endpoints(1, route ? { route } : undefined))[0]?.serviceName;
      if (!service) throw new TelemetryWidgetQuiet();
      const compared = telemetryWidgetComparedMeasure(metric.value, route);
      // The comparison is a fact under the number: when it cannot be read, the number still stands alone.
      const [read, before] = await Promise.all([
        reader.metrics(service, telemetryWidgetMeasure(metric.value, route)),
        compared === null
          ? Promise.resolve(null)
          : reader.compare(service, compared).then(readComparedBeforeValue, () => null),
      ]);
      return {
        value: readMetricValue(metric.value, read),
        series: readTelemetryWidgetSeries(read, metric.value, intervalMetricValue(metric.value)),
        before,
      };
    },
  });
  const label = text(`plugins.telemetry.widgets.metric.${metric.value}`, metric.label);
  const sourceLine = [route === null ? null : formatTelemetryRoute(route), eventName, surface, caption]
    .filter((part) => part !== null)
    .join(' · ');
  // The room left under the figure, measured once laid out; never shorter than the glance line.
  const [lineHeight, setLineHeight] = React.useState(LINE_HEIGHT);
  const onLineRoomLayout = React.useCallback((event: { nativeEvent: { layout: { height: number } } }) => {
    const room = Math.max(LINE_HEIGHT, Math.floor(event.nativeEvent.layout.height));
    setLineHeight((previous) => (previous === room ? previous : room));
  }, []);
  const comparison = state.kind === 'ready' && state.data.before !== null
    ? text('plugins.telemetry.widgets.metric.beforeDeploy', 'was {value} before the last deploy')
      .replace('{value}', formatTelemetryMetric(metric.value, state.data.before, locale))
    : null;
  return (
    <Stack testID={TEST_ID} gap="small" grow>
      {/* The frame is titled by the metric it shows ("p95 request time"), not "Metric". */}
      <PaneHeaderContent
        title={label}
        {...(sourceLine === '' ? {} : { caption: sourceLine })}
        line={[rangeLabel(range, text)]}
      />
      {state.kind !== 'ready' ? (
        <TelemetryWidgetState state={state} retry={retry} testID={TEST_ID} />
      ) : (
        <>
          <TelemetryWidgetStale state={state} retry={retry} testID={TEST_ID} />
          {show === 'chart' ? null : (
            <HappierDataMetric
              theme={theme}
              size="stat"
              label={label}
              testID={`${TEST_ID}.value`}
              value={formatTelemetryMetric(metric.value, state.data.value, locale)}
              {...(comparison === null ? {} : { caption: comparison })}
            />
          )}
          {/* The line takes the room under the figure, as the Machine metric's chart fills its card (lab p7Surfaces home). */}
          {metric.source === 'funnel' && show === 'chart' ? (
            <Text tone="secondary" value={text(
              'plugins.telemetry.widgets.metric.funnelNoTrend',
              'Funnel conversion is available as a number.',
            )} />
          ) : show === 'number' || metric.source === 'funnel' ? null : (
            <Stack grow justify="flex-end" gap="none" onLayout={onLineRoomLayout}>
              <TelemetryWidgetLine
                series={state.data.series}
                variant="area"
                height={lineHeight}
                testID={`${TEST_ID}.line`}
              />
            </Stack>
          )}
        </>
      )}
    </Stack>
  );
}

export const renderSurface: RenderSurface = defineUiSurface((context) => (
  <TelemetryMetricWidget launchInput={context.launchInput} />
));
