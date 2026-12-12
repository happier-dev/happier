import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { StackedSeriesChart, type HappierSeries } from '@happier-dev/plugin-ui/presentation';
import type { TelemetryKeyFlowConfigV1, TelemetryMetricsReadResultV1 } from '@happier-dev/database-protocol';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { getPreferredLanguage, t } from '@/text';
import { formatUsageCost } from '@/utils/format/usageNumbers';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import {
  formatServiceCheckKeyFlowValue,
  formatServiceCheckLatency,
  formatServiceCheckShare,
  serviceCheckKeyFlowCause,
  serviceCheckWindowEnds,
  type ServiceCheckCollectorTrend,
} from './serviceCheckPresentation';
import { serviceCheckCollectorLatency, useServiceCheckCollectorTrend } from './useServiceCheckCollectorTrend';
import { TELEMETRY_CHART_MIN_WIDTH_PX as CHART_MIN_WIDTH_PX, TelemetryChartHead as ChartHead,
  latestTelemetryPoint as latestOf } from './TelemetryChartHead';

const m = 'projects.deployments.monitoring' as const;

const MAX_CACHED_NUMBER_FORMATS = 32;
let cachedNumberFormatCtor: unknown = null;
const cachedNumberFormats = new Map<string, Intl.NumberFormat>();

const formatClock = (ms: number) =>
  formatWithCachedDateTimeFormatter(ms, getPreferredLanguage(), { hour: 'numeric', minute: '2-digit' });
const formatCount = (count: number): string => {
  const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.NumberFormat : undefined;
  if (typeof Ctor !== 'function') return String(count);
  if (cachedNumberFormatCtor !== Ctor) {
    cachedNumberFormats.clear();
    cachedNumberFormatCtor = Ctor;
  }
  const locale: string = getPreferredLanguage() || 'default';
  let formatter = cachedNumberFormats.get(locale);
  if (!formatter) {
    if (cachedNumberFormats.size >= MAX_CACHED_NUMBER_FORMATS) {
      const oldest = cachedNumberFormats.keys().next().value;
      if (oldest !== undefined) cachedNumberFormats.delete(oldest);
    }
    formatter = new Ctor(locale === 'default' ? undefined : locale);
    cachedNumberFormats.set(locale, formatter);
  }
  return formatter.format(count);
};

type Interval = TelemetryMetricsReadResultV1['trend'][number];

/** The latency statistic a chart names ("p95"), from the saved flow. */
function latencyWord(config: TelemetryKeyFlowConfigV1): string {
  return config.measure.kind === 'route' && config.measure.statistic === 'p50' ? 'p50' : 'p95';
}

/**
 * A Key flow check's own section on its check page (J5, D33): its p95 and error-rate trend over the last 24 hours and
 * its routes, all from one read of the collector that runs it. Its bars, uptime and recent results stay the persisted
 * check results above and below; nothing here is a second check history.
 */
export function ServiceCheckKeyFlowSection(props: Readonly<{
  scope: Readonly<{ serverId: string; accountId: string }>;
  trend: ServiceCheckCollectorTrend;
  collectorLabel: string | null;
  nowMs: number;
  /** The saved check result owns its current window. The collector read below supplies 24-hour history. */
  noTrafficInCheckWindow: boolean;
  /** The limit line's tone: error only while the check is down; a breached limit is failing (warning), as at rest. */
  limitTone: 'error' | 'warning';
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const read = useServiceCheckCollectorTrend(props.scope, props.trend);
  const history = read.kind === 'ready' ? read.read : null;
  const failure = read.kind === 'ready' || read.kind === 'unavailable' ? read.failure : undefined;
  const reason = failure ? resolveActionExecutionErrorMessage(failure.error, t('common.requestFailed'),
    { safeToRetry: true, closedCodesOnly: true }) : null;
  const recovery = failure ? { label: t('common.retry'), testID: 'services.check.keyFlow.retry', onPress: failure.retry } : undefined;
  const [width, setWidth] = React.useState<number | null>(null);
  const config = props.trend.config;
  const threshold = config.threshold;
  const routeFlow = config.measure.kind === 'route';
  const spend = config.measure.kind === 'spend';
  const errorsMeasured = config.measure.kind === 'route' && config.measure.statistic === 'errorRate';
  const source = props.collectorLabel
    ? t(`${m}.keyFlowSource`, { machine: props.collectorLabel })
    : t(`${m}.keyFlowSourceAnywhere`);
  const color = theme.colors.text.secondary;
  const { periodMs } = props.trend;
  const { nowMs } = props;
  const charts = React.useMemo(() => {
    if (!history) return null;
    const trend = history.trend;
    const first = trend[0];
    const last = trend.at(-1);
    const axisEnd = Math.max(last?.until ?? nowMs, nowMs);
    const gap = (at: number) => ({ id: `gap-${at}`, x: at, y: null, label: formatClock(at) });
    const points = (value: (interval: Interval) => number | null): HappierSeries['points'] => {
      const points: HappierSeries['points'][number][] = [];
      for (const [index, interval] of trend.entries()) {
        const previous = trend[index - 1];
        if (previous && interval.since - previous.until > periodMs) points.push(gap(interval.since));
        points.push({ id: JSON.stringify([interval.since, interval.until]), x: interval.until, y: value(interval),
          label: formatClock(interval.until) });
      }
      if (last && last.until < axisEnd) points.push(gap(axisEnd));
      return points;
    };
    const latency: HappierSeries = { id: 'latency', label: config.measure.kind === 'runtime' ? config.measure.metricName
      : spend ? t(`${m}.keyFlowSpend`) : t(`${m}.keyFlowLatency`, { statistic: latencyWord(config) }), color,
      points: points(interval => serviceCheckCollectorLatency(config, interval)) };
    const errors: HappierSeries = { id: 'errors', label: t(`${m}.keyFlowErrors`), color,
      points: points(interval => interval.errorRate ?? null) };
    const axisTicks = first ? serviceCheckWindowEnds(first.until, axisEnd, nowMs) : undefined;
    return { latency, errors, axisTicks };
  }, [color, config, history, nowMs, periodMs, spend]);
  const formatValue = routeFlow ? formatServiceCheckLatency : spend ? (value: number) => formatUsageCost(value, 'USD') : String;
  const limitLabel = t(`${m}.keyFlowLimit`);
  // Both trend heads carry one detail line, so the two plots start level beside each other.
  const span = t(`${m}.keyFlowRoutesWindow`);
  const routes = history?.routes ?? [];
  const emptyRequestWindow = routeFlow && props.noTrafficInCheckWindow;
  const twoUp = width !== null && width >= CHART_MIN_WIDTH_PX * 2;
  return (
    <>
      <ItemGroup title={spend ? t(`${m}.keyFlowSpend`) : t(`${m}.keyFlowTrend`, { statistic: latencyWord(config) })} surface="none" testID="services.check.keyFlow.trend"
        action={<Text variant="meta" style={styles.caption}>{source}</Text>}>
        {read.kind === 'loading' || read.kind === 'idle' ? (
          <SurfaceStateCard kind="loading" size="line" title={t(`${m}.keyFlowReading`)} testID="services.check.keyFlow.loading" />
        ) : read.kind === 'unavailable' && reason ? (
          <SurfaceStateCard kind="unavailable" size="line" title={reason} action={recovery} testID="services.check.keyFlow.unavailable" />
        ) : null}
        {history && reason ? (
          <SurfaceFreshnessLine reason={reason} asOf={history.trend.at(-1)?.until} action={recovery}
            testID="services.check.keyFlow.stale" />
        ) : null}
        {charts ? (
          <View style={[styles.charts, twoUp ? styles.chartsRow : null]} onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}>
            <View style={styles.chart} testID="services.check.keyFlow.latency">
              <ChartHead title={charts.latency.label} latest={emptyRequestWindow ? null : latestOf(charts.latency, formatValue)}
                detail={errorsMeasured || spend ? span : `${limitLabel} ${formatServiceCheckKeyFlowValue(config, threshold.value)} · ${span}`} />
              <StackedSeriesChart theme={pluginTheme} label={charts.latency.label} series={[charts.latency]} variant="line" size="full"
                showLegend={false} showReadout={false} {...(routeFlow || spend ? { valueFormatter: formatValue } : {})} {...(charts.axisTicks ? { axisTicks: charts.axisTicks } : {})}
                {...(!errorsMeasured && !spend ? { threshold: { value: threshold.value, label: limitLabel, tone: props.limitTone } } : {})} />
            </View>
            {routeFlow ? (
              <View style={styles.chart} testID="services.check.keyFlow.errors">
                <ChartHead title={charts.errors.label} latest={emptyRequestWindow ? null : latestOf(charts.errors, formatServiceCheckShare)}
                  detail={errorsMeasured ? `${limitLabel} ${formatServiceCheckKeyFlowValue(config, threshold.value)} · ${span}` : span} />
                <StackedSeriesChart theme={pluginTheme} label={charts.errors.label} series={[charts.errors]} variant="line" size="full"
                  showLegend={false} showReadout={false} valueFormatter={formatServiceCheckShare} {...(charts.axisTicks ? { axisTicks: charts.axisTicks } : {})}
                  {...(errorsMeasured ? { threshold: { value: threshold.value, label: limitLabel, tone: props.limitTone } } : {})} />
              </View>
            ) : null}
          </View>
        ) : null}
      </ItemGroup>
      {routes.length > 0 ? (
        <ItemGroup title={t(`${m}.keyFlowRoutes`)} testID="services.check.keyFlow.routes"
          action={<Text variant="meta" style={styles.caption}>{t(`${m}.keyFlowRoutesWindow`)}</Text>}>
          {routes.map((route) => {
            const measured = route.result.measurements;
            const requests = measured?.requestCount;
            const subtitle = requests !== undefined && requests > 0 ? [
              t(`${m}.keyFlowRequests`, { count: requests, formatted: formatCount(requests) }),
              measured?.errorRate === undefined ? null : t(`${m}.keyFlowErrorShare`, { percent: formatServiceCheckShare(measured.errorRate) }),
            ].filter(Boolean).join(' · ')
              : route.result.status === 'unknown' ? serviceCheckKeyFlowCause(config, route.result).text ?? undefined
              : requests === 0 ? t(`${m}.keyFlowNoRequests`) : undefined;
            return (
              <Item
                key={`${route.method} ${route.route}`}
                testID={`services.check.keyFlow.route.${route.method} ${route.route}`}
                title={<Text style={styles.route} numberOfLines={1}>{`${route.method} ${route.route}`}</Text>}
                subtitle={subtitle}
                detail={measured?.p95Ms === undefined ? '—' : formatServiceCheckLatency(measured.p95Ms)}
                mode="info"
              />
            );
          })}
        </ItemGroup>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  caption: { color: theme.colors.text.secondary },
  charts: { gap: theme.space.s16 },
  chartsRow: { flexDirection: 'row' },
  chart: { flex: 1, minWidth: 0, gap: theme.space.s8 },
  route: { ...Typography.mono(), color: theme.colors.text.primary },
}));
