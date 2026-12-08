/**
 * **Slowest routes** (D36 Add widget → Telemetry): an Environment's routes over the last 24 hours,
 * slowest first, with their error rates. Ordering says which is slowest; the numbers stay ink.
 */

import * as React from 'react';
import type { RenderSurface } from '@happier-dev/plugin-sdk/ui';
import {
  DataRows,
  PaneHeaderContent,
  Stack,
  defineUiSurface,
  usePluginTranslation,
  useSurfaceContext,
  useWidgetPresentation,
  widgetFootprintBodyRows,
} from '@happier-dev/plugin-ui';

import {
  TELEMETRY_WIDGET_RANGE_MS,
  formatTelemetryMetric,
  readEndpointMeanMs,
  readTelemetryWidgetInputs,
} from './telemetryWidgetModel.js';
import {
  TelemetryWidgetQuiet,
  useTelemetryWidgetRead,
} from './useTelemetryWidgetRead.js';
import {
  TelemetryWidgetStale,
  TelemetryWidgetState,
} from './telemetryWidgetParts.js';

const TEST_ID = 'telemetry.slowest-routes';

export function TelemetrySlowestRoutesWidget(
  props: Readonly<{ launchInput: unknown }>,
): React.ReactElement {
  const text = usePluginTranslation();
  const locale = useSurfaceContext().locale;
  const footprint = useWidgetPresentation()?.footprint;
  const launchKey = JSON.stringify(props.launchInput ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const inputs = React.useMemo(
    () => readTelemetryWidgetInputs(props.launchInput),
    [launchKey],
  );
  // A glance shows the whole rows its card has room for, never one cut at the foot.
  const shownRows = footprint ? Math.max(1, widgetFootprintBodyRows(footprint)) : 5;
  const { state, caption, retry } = useTelemetryWidgetRead({
    environment: inputs.environment,
    windowMs: TELEMETRY_WIDGET_RANGE_MS['24h'],
    readKey: `routes:${shownRows}`,
    read: async (reader) => {
      const endpoints = await reader.endpoints(shownRows, { orderBy: 'meanDurationDesc' });
      if (endpoints.length === 0) throw new TelemetryWidgetQuiet();
      return endpoints;
    },
  });
  const rows = React.useMemo(
    () =>
      state.kind !== 'ready'
        ? []
        : state.data
            .slice(0, shownRows)
            .map((route) => [
              `${route.method} ${route.route}`,
              formatTelemetryMetric('p95', readEndpointMeanMs(route), locale),
              route.errorRate === null
                ? ''
                : text('plugins.telemetry.widgets.errorsShare', '{share} errors', {
                    share: formatTelemetryMetric('errorRate', route.errorRate, locale),
                  }),
            ]),
    [locale, shownRows, state, text],
  );
  return (
    <Stack testID={TEST_ID} gap="small" grow>
      <PaneHeaderContent
        {...(caption === null ? {} : { caption })}
        line={[text('plugins.telemetry.widgets.last24h', 'last 24 h')]}
      />
      {state.kind !== 'ready' ? (
        <TelemetryWidgetState state={state} retry={retry} testID={TEST_ID} />
      ) : (
        <>
          <TelemetryWidgetStale state={state} retry={retry} testID={TEST_ID} />
          <DataRows
            testID={`${TEST_ID}.rows`}
            label={text(
              'plugins.telemetry.widgets.slowestRoutes',
              'Slowest routes',
            )}
            columns={[
              {
                label: text('plugins.telemetry.widgets.route', 'Route'),
                priority: 'primary',
              },
              {
                label: text('plugins.telemetry.widgets.meanTime', 'Mean time'),
                trailing: true,
              },
              {
                label: text('plugins.telemetry.widgets.errors', 'Errors'),
                priority: 'secondary',
              },
            ]}
            rows={rows}
          />
        </>
      )}
    </Stack>
  );
}

export const renderSurface: RenderSurface = defineUiSurface((context) => (
  <TelemetrySlowestRoutesWidget launchInput={context.launchInput} />
));
