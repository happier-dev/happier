/**
 * The pieces the Telemetry widgets share: the read states every widget answers the same way, and
 * the inline line drawn by the shared chart owner (the same `StackedSeriesChart` the Machine vitals
 * and metric widgets draw), so an app's line reads exactly like a Machine's.
 */

import * as React from 'react';
import {
  EmptyState,
  ErrorState,
  FreshnessLine,
  LoadingState,
  StackedSeriesChart,
  Stack,
  usePluginTheme,
  usePluginTranslation,
  useSeriesAreaWash,
  type HappierSeries,
} from '@happier-dev/plugin-ui';

import type { TelemetryWidgetReadState } from './useTelemetryWidgetRead.js';

/** The inline chart exposes its reading when the widget has no separate number. */
export function TelemetryWidgetLine(
  props: Readonly<{
    series: HappierSeries | null;
    variant: 'line' | 'area';
    width?: number;
    height: number;
    color?: string;
    testID?: string;
    reading?: Readonly<{ label: string; formatValue: (value: number) => string }>;
  }>,
): React.ReactElement {
  const theme = usePluginTheme();
  // A history area takes the host's data accent over its shared wash (the Machine metric's look); a glance
  // sparkline stays quiet ink, since numbers speak only when a check fails.
  const wash = useSeriesAreaWash();
  const color = props.color ?? (props.variant === 'area' ? theme.colors.dataAccent ?? theme.colors.accent : theme.colors.secondaryText);
  const series = React.useMemo(
    () => (props.series ? [{ ...props.series, color, ...(props.variant === 'area' ? { fillOpacity: wash } : {}) }] : null),
    [color, props.series, props.variant, wash],
  );
  // The sparkline keeps its room when the read has no drawable series.
  return (
    <Stack
      testID={props.testID}
      gap="none"
      style={{
        height: props.height,
        ...(props.width === undefined
          ? { alignSelf: 'stretch' }
          : { width: props.width }),
      }}
    >
      {series !== null ? (
        <StackedSeriesChart
          theme={theme}
          label={props.reading?.label ?? ''}
          series={series}
          valueFormatter={props.reading?.formatValue}
          formattedReadings={props.reading?.formatValue}
          variant={props.variant}
          size="inline"
          {...(props.width === undefined ? {} : { width: props.width })}
          viewportHeight={props.height}
          strokeWidth={1.25}
          showAxis={false}
          showLegend={false}
          showGrid={false}
          showReadout={false}
          decorative={props.reading === undefined}
        />
      ) : null}
    </Stack>
  );
}

/**
 * Every state but `ready`, said once. No traffic yet is the shipped "nothing listening" scene; a read
 * that failed with nothing retained is the shared error block with Retry.
 */
export function TelemetryWidgetState(
  props: Readonly<{
    state: Exclude<TelemetryWidgetReadState<unknown>, { kind: 'ready' }>;
    retry: () => void;
    testID: string;
    /** Heap use comes from the app's runtime, not from its requests. */
    heap?: boolean;
  }>,
): React.ReactElement {
  const text = usePluginTranslation();
  switch (props.state.kind) {
    case 'unbound':
      return (
        <EmptyState
          testID={`${props.testID}.unbound`}
          title={text(
            'plugins.telemetry.widgets.chooseEnvironment',
            'Choose an Environment',
          )}
          description={text(
            'plugins.telemetry.widgets.chooseEnvironmentDescription',
            'Pick an Environment that sends telemetry.',
          )}
        />
      );
    case 'loading':
      return <LoadingState testID={`${props.testID}.loading`} />;
    case 'quiet':
      return (
        <EmptyState
          testID={`${props.testID}.quiet`}
          scene="nothingListening"
          title={props.heap
            ? text('plugins.telemetry.widgets.noHeap', 'No heap use yet')
            : text('plugins.telemetry.widgets.waiting', 'Waiting for traffic')}
          description={props.heap
            ? text('plugins.telemetry.widgets.noHeapDescription', 'The app sent no heap use in this period.')
            : text('plugins.telemetry.widgets.waitingDescription', 'Numbers appear once the app serves requests.')}
        />
      );
    case 'unavailable':
      return (
        <ErrorState
          testID={`${props.testID}.unavailable`}
          title={text(
            'plugins.telemetry.widgets.unavailable',
            'Telemetry is unavailable',
          )}
          description={props.state.failure.message}
          details={props.state.failure.code}
          onRetry={props.retry}
        />
      );
  }
}

/** A later read failed: what is on screen stays, and this one line says since when. */
export function TelemetryWidgetStale(
  props: Readonly<{
    state: Extract<TelemetryWidgetReadState<unknown>, { kind: 'ready' }>;
    retry: () => void;
    testID: string;
  }>,
): React.ReactElement | null {
  const text = usePluginTranslation();
  if (props.state.failure === null) return null;
  return (
    <FreshnessLine
      testID={`${props.testID}.stale`}
      asOf={props.state.readAtMs}
      tone="warning"
      reason={props.state.failure.message}
      action={{
        label: text('plugins.telemetry.widgets.retry', 'Retry'),
        onPress: props.retry,
      }}
    />
  );
}
