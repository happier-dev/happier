import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  StackedSeriesChart,
  type HappierSeries,
  type StackedSeriesChartProps,
} from '@happier-dev/plugin-ui/presentation';

import { resolveRateCeiling } from '@/components/machines/vitals/machineVitalsPresentation';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';

import {
  formatProductChange,
  formatProductPoints,
  formatProductValue,
  formatProductWindow,
} from './productAnalyticsFormat';
import {
  clusterProductDeployMarkers,
  isProductRateMetric,
  type ProductDeployImpact,
  type ProductDeployMarker,
  type ProductMarkerCluster,
  type ProductMetricId,
  type ProductTrendBucket,
} from './productAnalyticsModel';

type Plot = Parameters<
  NonNullable<StackedSeriesChartProps['renderPlotOverlay']>
>[0];
export type ProductChartForm = 'line' | 'bar';

/** The deploy rail above the plot: tags never cover data (BRIEF §12 "dedicated 28 px rail"). */
const RAIL_PX = 28;
const TAG_SLOT_PX = 96;
/** The air between two neighbouring deploy tags in the rail. */
const TAG_GAP_PX = 4;
const NO_TAG_WIDTHS: Readonly<Record<string, number>> = Object.freeze({});
/** Press reach around a hairline (BRIEF §4 "≤ 10 px"). */
const HAIRLINE_REACH_PX = 10;
const READOUT_WIDTH_PX = 188;
/** The room the compared release's chip may take in the rail; the chip hugs its own words inside it. */
const ANCHOR_SLOT_PX = 280;
/** A line of `micro` above an average's dashes. */
const AVERAGE_LABEL_PX = 16;
export const PRODUCT_PLOT_HEIGHT_PX = 236;
export const PRODUCT_PLOT_HEIGHT_PHONE_PX = 196;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
type TrendReading = Readonly<{ at: number; value: number | null; previous: number | null }>;

type ValueDomain = Readonly<{ min: number; max: number }>;

/**
 * The comparison zooms to the range the two windows actually cover, in round steps (lab `native-analytics-1202`: 4 to
 * 5.6 %, not 0 to 10 %), so a drop of a point is visible. A window that touched zero keeps zero.
 */
function impactDomain(impact: Extract<ProductDeployImpact, { kind: 'compared' }>): ValueDomain | undefined {
  const conversion = impact.metrics.find((entry) => entry.id === 'conversionRate');
  const values = [...impact.trend.map((point) => point.value), conversion?.before ?? null, conversion?.after ?? null]
    .filter((value): value is number => value !== null && Number.isFinite(value));
  if (values.length === 0) return undefined;
  const low = Math.min(...values);
  const high = Math.max(...values);
  if (high <= 0) return undefined;
  const step = resolveRateCeiling((high > low ? high - low : high) / 2);
  const min = Math.max(0, Math.floor(low / step) * step);
  const max = Math.ceil(high / step) * step;
  return { min, max: max > min ? max : min + step };
}

/** Where a time falls on the plot, between the bucket centres around it. */
function xAtTime(
  plot: Plot,
  ats: readonly number[],
  at: number,
): number | null {
  if (ats.length === 0) return null;
  if (at <= ats[0]!) return plot.centers[0] ?? null;
  for (let index = 1; index < ats.length; index += 1) {
    if (at <= ats[index]!) {
      const span = ats[index]! - ats[index - 1]!;
      const fraction = span > 0 ? (at - ats[index - 1]!) / span : 0;
      return (
        plot.centers[index - 1]! +
        fraction * (plot.centers[index]! - plot.centers[index - 1]!)
      );
    }
  }
  return plot.centers[plot.centers.length - 1] ?? null;
}

/** Day ticks for multi-day windows, clock ticks inside a day. */
function axisTicksFor(
  ats: readonly number[],
  locale: string,
  currentLabel: string | null,
  phone: boolean,
) {
  const span = ats[ats.length - 1]! - ats[0]!;
  const ticks: { label: string; bucket: number }[] = [];
  const step =
    span > 2 * DAY_MS
      ? DAY_MS *
        (phone && span > 10 * DAY_MS
          ? 4
          : phone
            ? 2
            : span > 10 * DAY_MS
              ? 4
              : 1)
      : span > 2 * HOUR_MS
        ? HOUR_MS * (phone ? 8 : 4)
        : 10 * 60_000 * (phone ? 2 : 1);
  const tickTime = (at: number) => formatWithCachedDateTimeFormatter(
    at,
    locale,
    step >= DAY_MS ? { weekday: 'short', day: 'numeric' } : { hour: 'numeric', minute: '2-digit' },
  );
  let next = Math.ceil(ats[0]! / step) * step;
  ats.forEach((at, bucket) => {
    if (at >= next && bucket < ats.length - 2) {
      ticks.push({ bucket, label: tickTime(at) });
      next = at + step;
    }
  });
  ticks.push({ bucket: ats.length - 1, label: currentLabel ?? tickTime(ats[ats.length - 1]!) });
  return ticks;
}

/**
 * The trend card's chart (BRIEF §3, §6, §12): the selected metric over the window with an optional previous-period
 * overlay, deploy hairlines with their tags in a rail above the plot (clustered within 44 px), a magnetic scrub readout,
 * and, while deploy impact is open, the two equal windows from `telemetry.regressions.compare` with their averages.
 */
export function ProductTrendChart(
  props: Readonly<{
    metric: ProductMetricId;
    trend: readonly ProductTrendBucket[];
    /** The selected metric's own read is still running. */
    reading: boolean;
    bucketMs: number;
    markers: readonly ProductDeployMarker[];
    form: ProductChartForm;
    onFormChange: (form: ProductChartForm) => void;
    vsPrevious: boolean;
    onVsPreviousChange: (on: boolean) => void;
    impact: Extract<ProductDeployImpact, { kind: 'compared' }> | null;
    onPressRelease: (marker: ProductDeployMarker) => void;
    onCloseImpact: () => void;
    /** The trend stops at the collector's last event; the rest of the window is a hatched gap, never zero. */
    offlineSince: number | null;
    now: number;
    locale: string;
    phone: boolean;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const chartTheme = usePluginUiTheme(theme);
  const { metric, locale, impact, offlineSince, now } = props;
  const bucketMs = impact?.windowMs ?? props.bucketMs;
  const { trend, gapBucketIds } = React.useMemo(() => {
    const gapBucketIds: string[] = [];
    const unobserved = (at: number): TrendReading => {
      gapBucketIds.push(String(at));
      return { at, value: null, previous: null };
    };
    const cut = impact ? null : offlineSince;
    const trend = props.trend.map(bucket => cut !== null && bucket.at > cut
      ? unobserved(bucket.at)
      : {
          at: bucket.at,
          value: bucket.values[metric],
          previous: cut !== null && bucket.at + bucketMs > cut ? null : bucket.previous[metric],
        });
    if (cut !== null && now > cut && !gapBucketIds.length) trend.push(unobserved(now));
    return { trend, gapBucketIds: gapBucketIds.length ? gapBucketIds : undefined };
  }, [bucketMs, impact, metric, offlineSince, now, props.trend]);
  const label = t(
    `deploymentTelemetry.product.metrics.${impact ? 'conversionRate' : metric}`,
  );
  const bucketWord =
    bucketMs >= DAY_MS
      ? t('deploymentTelemetry.product.bucket.day')
      : bucketMs >= HOUR_MS
        ? t('deploymentTelemetry.product.bucket.hour')
        : t('deploymentTelemetry.product.bucket.minute');
  const ats = React.useMemo(
    () =>
      impact
        ? impact.trend.map((point) => point.at)
        : trend.map((bucket) => bucket.at),
    [impact, trend],
  );
  const lastAt = ats.at(-1);
  const currentBucketId = !impact && offlineSince === null && lastAt !== undefined
    && lastAt <= now && now < lastAt + bucketMs ? String(lastAt) : null;
  const partialBucketIds = React.useMemo(() => currentBucketId === null ? undefined : [currentBucketId], [currentBucketId]);
  const series = React.useMemo<readonly HappierSeries[]>(() => {
    if (impact) {
      return [
        {
          id: 'conversionRate',
          label,
          fillOpacity: 0.12,
          points: impact.trend.map((point) => ({
            id: String(point.at),
            x: point.at,
            y: point.value,
          })),
        },
      ];
    }
    const current: HappierSeries = {
      id: metric,
      label,
      fillOpacity: props.form === 'line' ? 0.12 : undefined,
      points: trend.map((bucket) => ({
        id: String(bucket.at),
        x: bucket.at,
        y: bucket.value,
      })),
    };
    if (!props.vsPrevious) return [current];
    return [
      current,
      {
        id: `${metric}:previous`,
        label: t('deploymentTelemetry.product.comparePrevious'),
        overlay: true,
        lineStyle: 'dashed',
        color: theme.colors.text.tertiary,
        points: trend.map((bucket) => ({
          id: String(bucket.at),
          x: bucket.at,
          y: bucket.previous,
        })),
      },
    ];
  }, [
    impact,
    label,
    metric,
    trend,
    props.form,
    props.vsPrevious,
    theme.colors.text.tertiary,
  ]);
  const rate = impact ? true : isProductRateMetric(metric);
  // A round ceiling above the peak: the scale reads in whole steps (0 · 5,000 · 10,000) and the line's peak keeps
  // headroom under the deploy rail (BRIEF §12 chart). An all-zero window keeps the owner's baseline only.
  const domain = React.useMemo(() => {
    if (impact) return impactDomain(impact);
    let peak = 0;
    for (const entry of series)
      for (const point of entry.points)
        if (point.y !== null && point.y > peak) peak = point.y;
    return peak > 0 ? { min: 0, max: resolveRateCeiling(peak) } : undefined;
  }, [impact, series]);
  const format = React.useCallback(
    (value: number) =>
      formatProductValue(impact ? 'conversionRate' : metric, value, locale),
    [impact, metric, locale],
  );
  const formatCoordinate = React.useCallback(
    (at: number) =>
      formatWithCachedDateTimeFormatter(
        at,
        locale,
        bucketMs >= DAY_MS
          ? { weekday: 'short', month: 'short', day: 'numeric' }
          : { weekday: 'short', hour: 'numeric', minute: '2-digit' },
      ),
    [bucketMs, locale],
  );
  const nowWord = t('deploymentTelemetry.product.impact.now');
  const axisTicks = React.useMemo(() => {
    const currentLabel = currentBucketId === null ? null : nowWord;
    if (ats.length < 2) return ats.map((at, bucket) => ({ bucket, label: currentLabel ?? formatCoordinate(at) }));
    if (!impact) return axisTicksFor(ats, locale, currentLabel, props.phone);
    const boundary = ats.findIndex((at) => at >= impact.after.at);
    const clock = (at: number) =>
      formatWithCachedDateTimeFormatter(at, locale, {
        hour: 'numeric',
        minute: '2-digit',
      });
    return [
      { bucket: 0, label: clock(ats[0]!) },
      ...(boundary > 0
        ? [
            {
              bucket: boundary,
              // The hairline and its chip already say this is the deploy; the tick adds only its time.
              label: clock(impact.after.at),
            },
          ]
        : []),
      {
        bucket: ats.length - 1,
        label: clock(ats[ats.length - 1]!),
      },
    ];
  }, [impact, ats, currentBucketId, formatCoordinate, locale, nowWord, props.phone]);
  const plotHeight = props.phone
    ? PRODUCT_PLOT_HEIGHT_PHONE_PX
    : PRODUCT_PLOT_HEIGHT_PX;
  const glyphInk = theme.colors.text.secondary;
  const formTabs = React.useMemo(
    () => [
      {
        id: 'line' as const,
        label: t('deploymentTelemetry.product.chartLine'),
        icon: <Icon name="chart-line" size={ICON_SIZE.sm} color={glyphInk} />,
      },
      {
        id: 'bar' as const,
        label: t('deploymentTelemetry.product.chartBar'),
        icon: <Icon name="chart-bar" size={ICON_SIZE.sm} color={glyphInk} />,
      },
    ],
    [glyphInk],
  );
  const renderOverlay = React.useCallback(
    (plot: Plot) =>
      impact ? (
        <ImpactOverlay
          plot={plot}
          ats={ats}
          impact={impact}
          domain={domain}
          now={props.now}
          locale={locale}
          onClose={props.onCloseImpact}
          testID={`${props.testID}.impact`}
        />
      ) : (
        <TrendOverlay
          plot={plot}
          ats={ats}
          trend={trend}
          markers={props.markers}
          metric={metric}
          locale={locale}
          rate={rate}
          formatCoordinate={formatCoordinate}
          vsPrevious={props.vsPrevious}
          onPressRelease={props.onPressRelease}
          testID={props.testID}
        />
      ),
    [
      impact,
      domain,
      props.now,
      ats,
      trend,
      props.markers,
      metric,
      locale,
      rate,
      formatCoordinate,
      props.vsPrevious,
      props.onPressRelease,
      props.onCloseImpact,
      props.testID,
    ],
  );
  return (
    <View style={styles.card} testID={props.testID}>
      <View style={styles.head}>
        <View style={styles.legend}>
          <View
            style={[styles.swatch, { backgroundColor: theme.colors.text.link }]}
          />
          <Text variant="meta" style={styles.quiet} numberOfLines={1}>
            {impact
              ? `${label} · ${t('deploymentTelemetry.product.impact.eachWindow', { window: formatProductWindow(impact.windowMs, locale) })}`
              : t('deploymentTelemetry.product.perBucket', {
                  metric: label,
                  bucket: bucketWord,
                })}
          </Text>
          {impact ? (
            <>
              {/* The key and its words wrap together. */}
              <View style={styles.legendKey}>
                <View style={[styles.swatch, styles.swatchDashed]} />
                <Text variant="meta" style={styles.quiet} numberOfLines={1}>
                  {t('deploymentTelemetry.product.impact.windowAverage')}
                </Text>
              </View>
            </>
          ) : props.markers.length > 0 ? (
            <>
              <View style={styles.hairlineKey} />
              <Text variant="meta" style={styles.quiet}>
                {t('deploymentTelemetry.product.deploy')}
              </Text>
            </>
          ) : null}
        </View>
        {/* Both controls hold their slot in compare mode so nothing reflows (BRIEF §12 chart header). A phone gives them
            a line of their own, which would stand empty above the comparison, so there they leave. */}
        {impact && props.phone ? null : <View
          style={[styles.controls, impact ? styles.hidden : null]}
          pointerEvents={impact ? 'none' : 'auto'}
          aria-hidden={impact ? true : undefined}
        >
          <Pressable
            testID={`${props.testID}.vs-previous`}
            role="switch"
            aria-checked={props.vsPrevious}
            accessibilityState={{ checked: props.vsPrevious }}
            onPress={() => props.onVsPreviousChange(!props.vsPrevious)}
            style={[styles.toggle, props.vsPrevious ? styles.toggleOn : null]}
          >
            <View style={[styles.swatch, styles.swatchDashed]} />
            <Text
              variant="meta"
              emphasis={props.vsPrevious ? 'semiBold' : undefined}
              style={props.vsPrevious ? styles.ink : styles.quiet}
            >
              {t('deploymentTelemetry.product.comparePrevious')}
            </Text>
          </Pressable>
          <SegmentedTabBar<ProductChartForm>
            role="radiogroup"
            accessibilityLabel={t('deploymentTelemetry.product.chartForm')}
            testIDPrefix={`${props.testID}.form`}
            segmentSizing="content"
            compact
            activeTabId={props.form}
            tabs={formTabs}
            onSelectTab={props.onFormChange}
          />
        </View>}
      </View>
      <View style={styles.plot}>
        {props.reading && !impact ? (
          <View style={{ minHeight: plotHeight }}>
            <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} testID={`${props.testID}.reading`} />
          </View>
        ) : <StackedSeriesChart
          key={impact ? 'impact' : `${metric}:${props.form}`}
          theme={chartTheme}
          label={label}
          series={series}
          variant={impact ? 'area' : props.form === 'bar' ? 'bar' : 'area'}
          size="full"
          viewportHeight={plotHeight}
          showLegend={false}
          showReadout={false}
          showGrid
          showScaleValues
          scaleGutter={44}
          minimumMaximum={rate ? 0.01 : 1}
          domain={domain}
          valueFormatter={format}
          formattedReadings
          coordinateFormatter={formatCoordinate}
          axisTicks={axisTicks}
          gapBucketIds={gapBucketIds}
          partialBucketIds={partialBucketIds}
          renderPlotOverlay={renderOverlay}
          testID={`${props.testID}.chart`}
        />}
      </View>
    </View>
  );
}

/** The release live at a time: the newest receipt settled at or before it. */
function releaseAt(
  markers: readonly ProductDeployMarker[],
  at: number,
): ProductDeployMarker | null {
  let found: ProductDeployMarker | null = null;
  for (const marker of markers)
    if (marker.at <= at && (!found || marker.at >= found.at)) found = marker;
  return found;
}

function TrendOverlay(
  props: Readonly<{
    plot: Plot;
    ats: readonly number[];
    trend: readonly TrendReading[];
    markers: readonly ProductDeployMarker[];
    metric: ProductMetricId;
    locale: string;
    rate: boolean;
    vsPrevious: boolean;
    formatCoordinate: (at: number) => string;
    onPressRelease: (marker: ProductDeployMarker) => void;
    testID: string;
  }>,
) {
  const { plot, ats, onPressRelease } = props;
  const [openClusterId, setOpenClusterId] = React.useState<string | null>(null);
  const releaseAnchor = React.useRef<View>(null);
  const onPressCluster = (cluster: ProductMarkerCluster) => {
    if (cluster.markers.length === 1) {
      onPressRelease(cluster.newest);
      return;
    }
    setOpenClusterId((current) => current === cluster.id ? null : cluster.id);
  };
  const clusters = React.useMemo(
    () =>
      clusterProductDeployMarkers(
        props.markers.flatMap((marker) => {
          const x = xAtTime(plot, ats, marker.at);
          return x === null || marker.at < ats[0]! ? [] : [{ marker, x }];
        }),
      ),
    [props.markers, plot, ats],
  );
  // Tags wider than the cluster threshold would overlap a close neighbour (a phone, a long `×n`): each tag's drawn
  // width is measured once, then tags are set right to left so a tag rides inward from its hairline rather than
  // covering the next one (BRIEF §6 "tags near an edge align inward").
  const [tagWidths, setTagWidths] = React.useState<Readonly<Record<string, number>>>(NO_TAG_WIDTHS);
  const tagCenters = React.useMemo(() => {
    const centers = clusters.map((cluster) => cluster.x);
    let limit = Infinity;
    for (let index = clusters.length - 1; index >= 0; index -= 1) {
      const width = tagWidths[clusters[index]!.id];
      if (width === undefined) {
        limit = Infinity;
        continue;
      }
      const left = Math.min(
        Math.max(0, Math.min(plot.width - width, centers[index]! - width / 2)),
        limit - TAG_GAP_PX - width,
      );
      centers[index] = left + width / 2;
      limit = left;
    }
    return centers;
  }, [clusters, tagWidths, plot.width]);
  const selectedIndex =
    plot.selectedBucketId === null
      ? -1
      : plot.buckets.findIndex((bucket) => bucket.id === plot.selectedBucketId);
  const selected = selectedIndex >= 0 ? props.trend[selectedIndex] : undefined;
  return (
    <View pointerEvents="box-none" style={styles.fill}>
      {clusters.map((cluster, index) => (
        <React.Fragment key={cluster.id}>
          <View
            pointerEvents="none"
            style={[
              styles.hairline,
              cluster.live ? styles.hairlineLive : null,
              { left: cluster.x, height: plot.height },
            ]}
            testID={`${props.testID}.marker.${cluster.newest.id}`}
          />
          <Pressable
            ref={openClusterId === cluster.id ? releaseAnchor : undefined}
            testID={`${props.testID}.tag.${cluster.newest.id}`}
            accessibilityRole="button"
            accessibilityState={cluster.markers.length > 1 ? { expanded: openClusterId === cluster.id } : undefined}
            accessibilityLabel={
              cluster.live && cluster.markers.length === 1
                ? t('deploymentTelemetry.product.impact.compare', {
                    version: cluster.newest.version,
                  })
                : cluster.newest.version
            }
            onPress={() => onPressCluster(cluster)}
            style={[
              styles.tagSlot,
              {
                left:
                  tagWidths[cluster.id] === undefined
                    ? Math.max(
                        -HAIRLINE_REACH_PX,
                        Math.min(
                          plot.width - TAG_SLOT_PX + HAIRLINE_REACH_PX,
                          cluster.x - TAG_SLOT_PX / 2,
                        ),
                      )
                    : tagCenters[index]! - TAG_SLOT_PX / 2,
              },
            ]}
          >
            {({ hovered }: Readonly<{ pressed: boolean; hovered?: boolean }>) => (
              <View
                style={[styles.tag, hovered ? styles.tagHover : null]}
                onLayout={(event) => {
                  const width = Math.round(event.nativeEvent.layout.width);
                  setTagWidths((current) =>
                    current[cluster.id] === width
                      ? current
                      : { ...current, [cluster.id]: width },
                  );
                }}
              >
                {cluster.live ? <View style={styles.liveDot} /> : null}
                <Text variant="micro" style={styles.tagText} numberOfLines={1}>
                  {cluster.newest.version}
                  {cluster.markers.length > 1
                    ? ` ×${cluster.markers.length}`
                    : ''}
                </Text>
              </View>
            )}
          </Pressable>
          {openClusterId === cluster.id && cluster.markers.length > 1 ? (
            <DropdownMenu
              open
              onOpenChange={(open) => { if (!open) setOpenClusterId(null); }}
              items={[...cluster.markers].reverse().map((marker) => ({
                id: marker.id,
                testID: `${props.testID}.release.${marker.id}`,
                title: marker.live
                  ? t('deploymentTelemetry.product.impact.compare', { version: marker.version })
                  : marker.version,
              }))}
              onSelect={(id) => {
                const marker = cluster.markers.find((entry) => entry.id === id);
                if (marker) onPressRelease(marker);
              }}
              trigger={null}
              popoverAnchorRef={releaseAnchor}
              placement="bottom"
              variant="slim"
              matchTriggerWidth={false}
              showCategoryTitles={false}
              popoverPortalWebTarget="body"
            />
          ) : null}
          {/* The hairline itself is pressable within its reach, under the data's own press layer. */}
          <Pressable
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            tabIndex={-1}
            onPress={() => onPressCluster(cluster)}
            style={[
              styles.hairlineReach,
              { left: cluster.x - HAIRLINE_REACH_PX, height: plot.height },
            ]}
          />
        </React.Fragment>
      ))}
      {selected && selectedIndex >= 0 ? (
        <ScrubReadout
          x={plot.centers[selectedIndex]!}
          width={plot.width}
          height={plot.height}
          time={props.formatCoordinate(selected.at)}
          bucket={selected}
          metric={props.metric}
          locale={props.locale}
          rate={props.rate}
          vsPrevious={props.vsPrevious}
          release={releaseAt(props.markers, selected.at)}
          testID={`${props.testID}.readout`}
        />
      ) : null}
    </View>
  );
}

function ScrubReadout(
  props: Readonly<{
    x: number;
    width: number;
    height: number;
    time: string;
    bucket: TrendReading;
    metric: ProductMetricId;
    locale: string;
    rate: boolean;
    vsPrevious: boolean;
    release: ProductDeployMarker | null;
    testID: string;
  }>,
) {
  const { value, previous } = props.bucket;
  const change =
    value === null || previous === null
      ? null
      : props.rate
        ? value - previous
        : previous === 0
          ? null
          : (value - previous) / previous;
  // The readout flips to the beam's other side near an edge and stays inside the plot.
  const left =
    props.x + 12 + READOUT_WIDTH_PX > props.width
      ? Math.max(0, props.x - 12 - READOUT_WIDTH_PX)
      : props.x + 12;
  return (
    <>
      <View
        pointerEvents="none"
        style={[styles.beam, { left: props.x, height: props.height }]}
      />
      <View
        pointerEvents="none"
        style={[styles.readout, { left }]}
        testID={props.testID}
      >
        <Text variant="micro" style={styles.quiet}>
          {props.time}
        </Text>
        <Text variant="label" emphasis="semiBold" style={styles.tabular}>
          {formatProductValue(props.metric, value, props.locale)}
        </Text>
        {change !== null ? (
          <Text variant="micro" style={styles.quiet}>
            {`${props.rate ? formatProductPoints(change, props.locale) : formatProductChange(change, props.locale)} ${t('deploymentTelemetry.product.comparePrevious')}`}
          </Text>
        ) : null}
        {props.release ? (
          <Text variant="micro" style={styles.mono} numberOfLines={1}>
            {t('deploymentTelemetry.product.releaseLive', {
              version: props.release.commit
                ? `${props.release.version} · ${props.release.commit.slice(0, 6)}`
                : props.release.version,
            })}
          </Text>
        ) : null}
      </View>
    </>
  );
}

function ImpactOverlay(
  props: Readonly<{
    plot: Plot;
    ats: readonly number[];
    impact: Extract<ProductDeployImpact, { kind: 'compared' }>;
    /** The chart's own value scale, so an average stands where the line would. */
    domain: ValueDomain | undefined;
    now: number;
    locale: string;
    onClose: () => void;
    testID: string;
  }>,
) {
  const { plot, impact, locale } = props;
  const boundaryX = xAtTime(plot, props.ats, impact.after.at) ?? plot.width / 2;
  const beforeEndX = impact.windows ? xAtTime(plot, props.ats, impact.windows.before.until) ?? boundaryX : boundaryX;
  const afterStartX = impact.windows ? xAtTime(plot, props.ats, impact.windows.after.since) ?? boundaryX : boundaryX;
  const conversion = impact.metrics.find(
    (entry) => entry.id === 'conversionRate',
  );
  const { min, max } = props.domain ?? { min: 0, max: 1 };
  const yOf = (value: number) =>
    plot.height - ((value - min) / Math.max(1e-9, max - min)) * plot.height;
  // An average near the plot's top reads beneath its line, clear of the chip in the rail.
  const labelTop = (value: number) => {
    const y = yOf(value);
    return y < AVERAGE_LABEL_PX ? y + 2 : y - AVERAGE_LABEL_PX;
  };
  const regressed =
    conversion !== undefined && conversion.after < conversion.before;
  const clock = (at: number) =>
    formatWithCachedDateTimeFormatter(at, locale, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  const beforeStart = impact.windows?.before.since ?? props.ats[0] ?? impact.after.at;
  const beforeEnd = impact.windows?.before.until ?? impact.after.at;
  const afterStart = impact.windows?.after.since ?? impact.after.at;
  const afterEnd = impact.windows?.after.until ?? props.ats[props.ats.length - 1] ?? impact.after.at;
  return (
    <View pointerEvents="box-none" style={styles.fill}>
      <View
        pointerEvents="none"
        style={[
          styles.window,
          { left: 0, width: beforeEndX, height: plot.height },
        ]}
      />
      <View
        pointerEvents="none"
        style={[
          styles.window,
          regressed ? styles.windowRegressed : null,
          {
            left: afterStartX,
            width: plot.width - afterStartX,
            height: plot.height,
          },
        ]}
      />
      <View
        pointerEvents="none"
        style={[
          styles.hairline,
          styles.hairlineSelected,
          { left: boundaryX, height: plot.height },
        ]}
      />
      {conversion ? (
        <>
          <View
            pointerEvents="none"
            testID={`${props.testID}.average.before`}
            style={[
              styles.average,
              { left: 0, width: beforeEndX, top: yOf(conversion.before) },
            ]}
          />
          <Text
            variant="micro"
            style={[
              styles.averageLabel,
              {
                right: plot.width - beforeEndX + 4,
                top: labelTop(conversion.before),
              },
            ]}
          >
            {t('deploymentTelemetry.product.impact.beforeAverage', {
              value: formatProductValue(
                'conversionRate',
                conversion.before,
                locale,
              ),
            })}
          </Text>
          <View
            pointerEvents="none"
            testID={`${props.testID}.average.after`}
            style={[
              styles.average,
              regressed ? styles.averageRegressed : null,
              {
                left: afterStartX,
                width: plot.width - afterStartX,
                top: yOf(conversion.after),
              },
            ]}
          />
          <Text
            variant="micro"
            style={[
              styles.averageLabel,
              regressed ? styles.warning : null,
              { right: 4, top: labelTop(conversion.after) },
            ]}
          >
            {t('deploymentTelemetry.product.impact.afterAverage', {
              value: formatProductValue(
                'conversionRate',
                conversion.after,
                locale,
              ),
            })}
          </Text>
        </>
      ) : null}
      {/* Each label stays inside its own window; a narrow window (a phone) wraps it rather than run into the other. */}
      <Text
        variant="micro"
        style={[styles.windowLabel, { left: 8, maxWidth: Math.max(0, beforeEndX - 16) }]}
        numberOfLines={2}
        testID={`${props.testID}.window.before`}
      >
        {`${t('deploymentTelemetry.product.impact.before')} · ${impact.before.version} · ${clock(beforeStart)}–${clock(beforeEnd)}`}
      </Text>
      <Text
        variant="micro"
        style={[styles.windowLabel, { right: 8, maxWidth: Math.max(0, plot.width - afterStartX - 16), textAlign: 'right' }]}
        numberOfLines={2}
        testID={`${props.testID}.window.after`}
      >
        {`${t('deploymentTelemetry.product.impact.after')} · ${impact.after.version} · ${clock(afterStart)}–${clock(afterEnd)}`}
      </Text>
      {/* The anchor chip rides the hairline; × (or Esc, or pressing it again) reverses the comparison. */}
      <View
        pointerEvents="box-none"
        style={[
          styles.anchorSlot,
          {
            left: Math.max(0, Math.min(plot.width - ANCHOR_SLOT_PX, boundaryX - ANCHOR_SLOT_PX / 2)),
            width: Math.min(plot.width, ANCHOR_SLOT_PX),
          },
        ]}
      >
      <View style={styles.anchor} testID={`${props.testID}.anchor`}>
        <View style={styles.liveDot} />
        <Text variant="micro" style={styles.mono} numberOfLines={1}>
          {impact.after.commit
            ? `${impact.after.version} · ${impact.after.commit.slice(0, 6)}`
            : impact.after.version}
        </Text>
        <Text variant="micro" style={styles.anchorAge} numberOfLines={1}>
          {formatRelativeTimeShort(impact.after.at, props.now)}
        </Text>
        <IconButton
          testID={`${props.testID}.close`}
          iconName="x"
          variant="plain"
          size={ICON_SIZE.sm}
          accessibilityLabel={t(
            'deploymentTelemetry.product.impact.backToTrend',
          )}
          onPress={props.onClose}
        />
      </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: { gap: theme.space.s8 },
  fill: { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    flexWrap: 'wrap',
  },
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s8,
    rowGap: theme.space.s2,
    flexShrink: 1,
  },
  legendKey: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  swatch: { width: 12, height: 2, borderRadius: 1 },
  swatchDashed: {
    borderTopWidth: 1,
    borderStyle: 'dashed',
    borderColor: theme.colors.text.tertiary,
    height: 0,
  },
  hairlineKey: {
    width: 1,
    height: 10,
    backgroundColor: theme.colors.text.tertiary,
  },
  quiet: { color: theme.colors.text.secondary },
  ink: { color: theme.colors.text.primary },
  warning: { color: theme.colors.state.warning.textForeground },
  tabular: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
  mono: { ...Typography.mono(), color: theme.colors.text.secondary },
  controls: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  hidden: { opacity: 0 },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    paddingHorizontal: theme.space.s8,
    minHeight: 28,
    borderRadius: theme.borderRadius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
  },
  toggleOn: { backgroundColor: theme.colors.surface.selected },
  // The rail is reserved above the plot so tags never meet the data or the top scale label.
  plot: { paddingTop: RAIL_PX },
  hairline: {
    position: 'absolute',
    top: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: theme.colors.text.tertiary,
    opacity: 0.5,
  },
  hairlineLive: { opacity: 0.8 },
  hairlineSelected: {
    backgroundColor: theme.colors.text.primary,
    opacity: 1,
    width: 1,
  },
  hairlineReach: { position: 'absolute', top: 0, width: HAIRLINE_REACH_PX * 2 },
  tagSlot: {
    position: 'absolute',
    top: -RAIL_PX,
    width: TAG_SLOT_PX,
    height: RAIL_PX - 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    paddingHorizontal: theme.space.s6,
    minHeight: 20,
    borderRadius: theme.borderRadius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.base,
  },
  tagHover: { borderColor: theme.colors.border.strong },
  tagText: {
    ...Typography.mono(),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.state.success.foreground,
  },
  beam: {
    position: 'absolute',
    top: 0,
    width: 1,
    backgroundColor: theme.colors.text.secondary,
    opacity: 0.35,
  },
  readout: {
    position: 'absolute',
    top: theme.space.s8,
    width: READOUT_WIDTH_PX,
    gap: theme.space.s2,
    padding: theme.space.s8,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface.elevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.surface,
  },
  window: {
    position: 'absolute',
    top: 0,
    backgroundColor: theme.colors.text.primary,
    opacity: 0.03,
  },
  windowRegressed: {
    backgroundColor: theme.colors.state.warning.foreground,
    opacity: 0.1,
  },
  average: {
    position: 'absolute',
    height: 0,
    borderTopWidth: 1,
    borderStyle: 'dashed',
    borderColor: theme.colors.text.secondary,
  },
  averageRegressed: { borderColor: theme.colors.state.warning.foreground },
  // The label clears the line it sits on, so a busy series never runs through its figure.
  averageLabel: {
    position: 'absolute',
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s4,
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface.base,
  },
  windowLabel: {
    position: 'absolute',
    bottom: theme.space.s6,
    color: theme.colors.text.secondary,
  },
  anchorSlot: {
    position: 'absolute',
    top: -RAIL_PX,
    height: RAIL_PX - 2,
    alignItems: 'center',
  },
  anchorAge: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'], flexShrink: 0 },
  anchor: {
    maxWidth: '100%',
    height: RAIL_PX - 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    paddingLeft: theme.space.s10,
    paddingRight: theme.space.s4,
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface.elevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.surface,
  },
}));
