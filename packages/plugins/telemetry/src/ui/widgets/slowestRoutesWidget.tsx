/**
 * **Slowest routes** (D36 Add widget → Telemetry): an Environment's routes over the last 24 hours,
 * slowest first, with their error rates. Ordering says which is slowest; the numbers stay ink.
 */

import * as React from 'react';
import { getWidgetSizeFootprintV1, type RenderSurface } from '@happier-dev/plugin-sdk/ui';
import {
  DataRows,
  HAPPIER_DATA_METRICS,
  HAPPIER_FRESHNESS_LINE_METRICS,
  HappierListOverflowFooter,
  PaneHeaderContent,
  Stack,
  WidgetSummary,
  defineUiSurface,
  fitWidgetBodyRows,
  resolveHappierLayoutGap,
  resolveHappierWidgetSummaryHeightPx,
  useCollectionPreviewGeometry,
  usePluginTheme,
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

import { TELEMETRY_SLOWEST_ROUTES_SIZES } from '../../widgets.js';

const TEST_ID = 'telemetry.slowest-routes';
const UNFRAMED_ROWS = 5;
// The card folds nothing in place: a larger size shows the routes its footer counts.
const foldNothing = () => undefined;
// The grid footprints bound one ranked result that covers every size declared for this card.
const RANKED_ROWS = Math.max(UNFRAMED_ROWS, ...TELEMETRY_SLOWEST_ROUTES_SIZES.sizes.map(size =>
  widgetFootprintBodyRows(getWidgetSizeFootprintV1('home', size)!),
));

export function TelemetrySlowestRoutesWidget(
  props: Readonly<{ launchInput: unknown }>,
): React.ReactElement {
  const text = usePluginTranslation();
  const { locale, textScale } = useSurfaceContext();
  const presentation = useWidgetPresentation();
  const linePx = useCollectionPreviewGeometry(false).metaLine;
  const theme = usePluginTheme();
  const gapPx = resolveHappierLayoutGap('small', theme.spacing) ?? 0;
  const launchKey = JSON.stringify(props.launchInput ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const inputs = React.useMemo(
    () => readTelemetryWidgetInputs(props.launchInput),
    [launchKey],
  );
  const { state, caption, retry } = useTelemetryWidgetRead({
    environment: inputs.environment,
    windowMs: TELEMETRY_WIDGET_RANGE_MS['24h'],
    readKey: 'routes',
    read: async (reader) => {
      const endpoints = await reader.endpoints(RANKED_ROWS, { orderBy: 'meanDurationDesc' });
      if (endpoints.length === 0) throw new TelemetryWidgetQuiet();
      return endpoints;
    },
  });
  // The card leads with the slowest route (Home widgets r5): its mean time, where, and the share of its requests
  // that fail when any do.
  const slowest = state.kind === 'ready' ? state.data[0] : undefined;
  const failingShare = slowest?.errorRate ?? 0;
  const stale = state.kind === 'ready' && state.failure !== null;
  const allowance = presentation?.bodyAllowance;
  const footprint = presentation?.footprint;
  // A card shows the whole rows its room holds under what leads them, never one cut at the foot: a route is its line
  // and, when it was measured, its errors' line. Without a declared room the size's footprint says how many.
  const shownRows = state.kind !== 'ready' ? 0
    : allowance === undefined ? footprint ? Math.max(1, widgetFootprintBodyRows(footprint)) : UNFRAMED_ROWS
      : fitWidgetBodyRows({
        count: state.data.length,
        allowance,
        leadingHeight: resolveHappierWidgetSummaryHeightPx({
          unit: true, sentence: failingShare > 0, hairline: false, widthPx: presentation?.geometry?.width, textScale,
        }) + gapPx
          + (stale ? Math.max(HAPPIER_FRESHNESS_LINE_METRICS.minHeightPx, linePx) + gapPx : 0),
        rowHeight: (index) => (index === 0 ? 0 : HAPPIER_DATA_METRICS.rowGapPx)
          + (state.data[index]?.errorRate == null ? linePx : 2 * linePx),
        overflowHeight: gapPx + linePx,
      }).count;
  // The summary always names the slowest route, so a card with room for no row leaves out only the others.
  const hiddenRoutes = state.kind === 'ready' ? Math.max(0, state.data.length - Math.max(1, shownRows)) : 0;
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
          {slowest === undefined ? null : (
            <WidgetSummary testID={`${TEST_ID}.summary`} hairline={false}
              figure={formatTelemetryMetric('p95', readEndpointMeanMs(slowest), locale)}
              unit={text('plugins.telemetry.widgets.slowestOn', 'on {route}, on average',
                { route: `${slowest.method} ${slowest.route}` })}
              {...(failingShare > 0 ? {
                sentence: text('plugins.telemetry.widgets.slowestFailing', '{share} of its requests fail.',
                  { share: formatTelemetryMetric('errorRate', failingShare, locale) }),
              } : {})} />
          )}
          {rows.length === 0 ? null : (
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
          )}
          <HappierListOverflowFooter
            testID={`${TEST_ID}.more`}
            theme={theme}
            label={text('plugins.telemetry.widgets.slowestRoutes', 'Slowest routes')}
            total={shownRows + hiddenRoutes}
            hidden={0}
            expanded={false}
            onToggle={foldNothing}
            unlisted={hiddenRoutes === 0 ? null
              : text('plugins.telemetry.widgets.moreRoutes', '+{count} more', { count: hiddenRoutes })}
          />
        </>
      )}
    </Stack>
  );
}

export const renderSurface: RenderSurface = defineUiSurface((context) => (
  <TelemetrySlowestRoutesWidget launchInput={context.launchInput} />
));
