/**
 * **Metric** (D36 Add widget → Telemetry): one app metric over a window — its number, then its line
 * filling the card, drawn by the same chart owner as the Machine metric widget.
 */

import * as React from 'react';
import type { RenderSurface } from '@happier-dev/plugin-sdk/ui';
import {
  ErrorState,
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
  type TelemetryWidgetComparison,
} from './useTelemetryWidgetRead.js';
import {
  TelemetryWidgetLine,
  TelemetryWidgetStale,
  TelemetryWidgetState,
} from './telemetryWidgetParts.js';
import { telemetryComparisonReasons } from '../comparisonReasons.js';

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
  compare: Promise<TelemetryWidgetComparison> | null;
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
        return { value: funnel.steps.at(-1)?.conversionFromStart ?? null, series: null, compare: null };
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
          compare: null,
        };
      }
      const read = await reader.metrics(telemetryWidgetMeasure(metric.value, route));
      const service = read.selectedServiceName;
      if (!service) throw new TelemetryWidgetQuiet();
      const compared = telemetryWidgetComparedMeasure(metric.value, route);
      // Keep the comparison on the same aborted read, with an independent settlement.
      const compare = compared === null ? null : reader.compare(service, compared);
      return {
        value: readMetricValue(metric.value, read),
        series: readTelemetryWidgetSeries(read, metric.value, intervalMetricValue(metric.value)),
        compare,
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
  const compare = state.kind === 'ready' ? state.data.compare : null;
  const [settled, setSettled] = React.useState<{
    read: Promise<TelemetryWidgetComparison>;
    comparison: TelemetryWidgetComparison;
  }>();
  React.useEffect(() => {
    if (compare === null) return;
    let current = true;
    void compare.then(comparison => {
      if (current) setSettled({ read: compare, comparison });
    });
    return () => { current = false; };
  }, [compare]);
  const comparisonState = settled?.read === compare ? settled.comparison : null;
  const comparisonResult = comparisonState?.kind === 'ready' ? comparisonState.result : null;
  const before = comparisonResult?.status === 'comparable' ? comparisonResult.before?.measurements?.value ?? null : null;
  const comparison = before === null ? null
    : text('plugins.telemetry.widgets.metric.beforeDeploy', 'was {value} before the last deploy')
      .replace('{value}', formatTelemetryMetric(metric.value, before, locale));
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
          {comparisonResult?.status === 'inconclusive' ? (
            <Stack gap="none" testID={`${TEST_ID}.comparison.inconclusive`}>
              <Text tone="secondary" value={text('plugins.telemetry.comparison.inconclusive', 'Deployment comparison inconclusive')} />
              {telemetryComparisonReasons(comparisonResult.reasons, (key, fallback) => text(`plugins.telemetry.comparison.${key}`, fallback))
                .map(reason => <Text key={reason} tone="secondary" value={reason} />)}
            </Stack>
          ) : null}
          {comparisonState?.kind === 'unavailable' && !state.failure ? (
            <ErrorState testID={`${TEST_ID}.comparison.unavailable`} layout="line" kind="unavailable"
              title={text('plugins.telemetry.comparison.unavailable', 'Deployment comparison unavailable')}
              description={comparisonState.failure.message} details={comparisonState.failure.code} onRetry={retry} />
          ) : null}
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
