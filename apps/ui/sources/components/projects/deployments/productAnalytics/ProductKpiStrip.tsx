import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_DATA_METRICS,
  StackedSeriesChart,
  type HappierSeries,
} from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import {
  formatProductChange,
  formatProductFigure,
  formatProductPoints,
  formatProductValue,
  formatProductWindow,
} from './productAnalyticsFormat';
import {
  isProductRateMetric,
  productKpiChange,
  productRowDeltaTone,
  type ProductDeployImpact,
  type ProductKpi,
  type ProductMetricId,
} from './productAnalyticsModel';

/** Below this strip width the five tiles recompose to one full-width tile and 2 × 2 (BRIEF §12 phone). */
const PRODUCT_KPI_GRID_BELOW_PX = 560;
/** A comparison's tiles hold two figures each, so they need more room to share one row. */
const PRODUCT_IMPACT_GRID_BELOW_PX = 640;

/** From this strip width each tile has room for "+1.9% vs previous 7 d". */
const PRODUCT_KPI_FULL_COMPARISON_FROM_PX = 1000;
const SPARK_WIDTH_PX = 64;
const SPARK_HEIGHT_PX = 24;

/**
 * The KPI strip is the trend's metric tabs (BRIEF §2 "one hero"): pressing a tile switches the chart in place. In
 * deploy-impact mode the same slot holds the compare result's rate-first summary.
 */
export function ProductKpiStrip(
  props: Readonly<{
    kpis: readonly ProductKpi[];
    selected: ProductMetricId;
    onSelect: (id: ProductMetricId) => void;
    windowLabel: string;
    locale: string;
    actorsAvailable: boolean;
    impact: Extract<ProductDeployImpact, { kind: 'compared' }> | null;
    diffOpen: boolean;
    onToggleDiff: (() => void) | null;
    testID: string;
  }>,
) {
  const [width, setWidth] = React.useState<number | null>(null);
  const grid = width !== null && width < (props.impact ? PRODUCT_IMPACT_GRID_BELOW_PX : PRODUCT_KPI_GRID_BELOW_PX);
  // Narrow tiles say the change alone; the window it compares with is the page's own picker.
  const short = grid || (width !== null && width < PRODUCT_KPI_FULL_COMPARISON_FROM_PX);
  return (
    <View
      testID={props.testID}
      onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
      style={grid ? undefined : styles.stripRule}
      role={props.impact ? undefined : 'tablist'}
    >
      {props.impact ? (
        <ImpactSummary
          impact={props.impact}
          locale={props.locale}
          grid={grid}
          short={short}
          diffOpen={props.diffOpen}
          onToggleDiff={props.onToggleDiff}
          testID={`${props.testID}.impact`}
        />
      ) : (
        <ProductKpiRows grid={grid}>
          {props.kpis.map((kpi, index) => (
            <KpiTile
              key={kpi.id}
              kpi={kpi}
              selected={kpi.id === props.selected}
              onSelect={props.onSelect}
              windowLabel={props.windowLabel}
              locale={props.locale}
              grid={grid}
              short={short}
              index={index}
              count={props.kpis.length}
              wide={
                grid &&
                index === 0 &&
                props.kpis.length % 2 === 1
              }
              unavailable={kpi.id === 'visitors' && !props.actorsAvailable}
              testID={`${props.testID}.${kpi.id}`}
            />
          ))}
        </ProductKpiRows>
      )}
    </View>
  );
}

function ProductKpiRows({ grid, children }: Readonly<{ grid: boolean; children: React.ReactNode }>) {
  if (!grid) return <View style={styles.row}>{children}</View>;
  const tiles = React.Children.toArray(children);
  const rows: React.ReactNode[] = [];
  // An odd count puts its first tile, the number that leads, across the strip.
  for (let index = -(tiles.length % 2); index < tiles.length; index += 2) {
    rows.push(<View key={index} style={styles.row}>{tiles.slice(Math.max(0, index), index + 2)}</View>);
  }
  return rows;
}

const KpiTile = React.memo(function KpiTile(
  props: Readonly<{
    kpi: ProductKpi;
    selected: boolean;
    onSelect: (id: ProductMetricId) => void;
    windowLabel: string;
    locale: string;
    grid: boolean;
    short: boolean;
    index: number;
    count: number;
    wide: boolean;
    unavailable: boolean;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const chartTheme = usePluginUiTheme(theme);
  const { kpi, locale } = props;
  const figure = formatProductFigure(
    kpi.id,
    props.unavailable ? null : kpi.value,
    locale,
  );
  const change = props.unavailable ? null : productKpiChange(kpi);
  const rate = isProductRateMetric(kpi.id);
  const changeWords =
    change === null
      ? null
      : Math.abs(change) < 0.0005
        ? t('deploymentTelemetry.product.noChange')
        : rate
          ? formatProductPoints(change, locale)
          : formatProductChange(change, locale, 1);
  // Bounce is a rate whose fall is good; the arrow says direction, the ink stays quiet either way (BRIEF §12).
  const arrow =
    change === null || changeWords === t('deploymentTelemetry.product.noChange')
      ? ''
      : change > 0
        ? '↑ '
        : '↓ ';
  const series = React.useMemo<readonly HappierSeries[]>(
    () => [
      {
        id: kpi.id,
        label: t(`deploymentTelemetry.product.metrics.${kpi.id}`),
        color: props.selected ? undefined : theme.colors.text.tertiary,
        points: kpi.spark.map((y, index) => ({
          id: String(index),
          x: index,
          y,
        })),
      },
    ],
    [kpi.id, kpi.spark, props.selected, theme.colors.text.tertiary],
  );
  const label = t(`deploymentTelemetry.product.metrics.${kpi.id}`);
  const comparison = props.unavailable
    ? t('deploymentTelemetry.product.funnel.noActors')
    : kpi.reading ? t('common.loading')
    : changeWords === null
      ? null
      : props.short
        ? `${arrow}${changeWords}`
        : `${arrow}${changeWords} ${t('deploymentTelemetry.product.vsPrevious', { window: props.windowLabel })}`;
  return (
    <Pressable
      testID={props.testID}
      role="tab"
      aria-selected={props.selected}
      accessibilityState={{ selected: props.selected }}
      accessibilityLabel={`${label}: ${formatProductValue(kpi.id, props.unavailable ? null : kpi.value, locale)}${comparison ? `, ${comparison}` : ''}`}
      onPress={() => props.onSelect(kpi.id)}
      style={({ hovered }: Readonly<{ pressed: boolean; hovered?: boolean }>) => [
        styles.tile,
        props.grid ? styles.tileGrid : null,
        tileEdges(props.grid, props.index, props.count),
        hovered && !props.selected ? styles.tileHover : null,
      ]}
    >
      <Text
        testID={`${props.testID}.label`}
        variant="meta"
        emphasis="medium"
        style={props.selected ? styles.labelSelected : styles.label}
        numberOfLines={1}
      >
        {label}
      </Text>
      <View style={styles.figureLine}>
        <Text testID={`${props.testID}.value`} style={[styles.metric, props.grid ? styles.metricCompact : null, styles.figure]} numberOfLines={1}>
          {figure.value}
          {figure.unit ? (
            <Text variant="label" style={styles.unit}>
              {figure.unit}
            </Text>
          ) : null}
        </Text>
        {kpi.spark.length > 1 ? (
          <View style={[styles.spark, props.wide ? styles.sparkWide : null]}>
            <StackedSeriesChart
              theme={chartTheme}
              label={label}
              series={series}
              variant="line"
              size="inline"
              decorative
              fitLine
              viewportHeight={SPARK_HEIGHT_PX}
              strokeWidth={1.5}
            />
          </View>
        ) : null}
      </View>
      <Text variant="meta" style={styles.comparison} numberOfLines={1}>
        {comparison ?? ' '}
      </Text>
      <View
        style={[styles.indicator, props.selected ? styles.indicatorOn : null]}
      />
    </Pressable>
  );
});

function ImpactSummary(
  props: Readonly<{
    impact: Extract<ProductDeployImpact, { kind: 'compared' }>;
    locale: string;
    grid: boolean;
    short: boolean;
    diffOpen: boolean;
    onToggleDiff: (() => void) | null;
    testID: string;
  }>,
) {
  const { impact, locale } = props;
  const eachSide = t('deploymentTelemetry.product.impact.eachSide', {
    window: formatProductWindow(impact.windowMs, locale),
  });
  const tone = (meaningfulDrop: boolean) =>
    meaningfulDrop ? styles.warning : styles.comparison;
  const count = impact.metrics.length + 2;
  return (
    <ProductKpiRows grid={props.grid}>
      {impact.metrics.map((metric, index) => {
        const rate = isProductRateMetric(metric.id);
        const change = rate
          ? metric.after - metric.before
          : metric.before === 0
            ? null
            : (metric.after - metric.before) / metric.before;
        // Only a real drop that hurts speaks amber; a bounce rise is the same harm (BRIEF §3 "after 3.9% in amber").
        const hurts =
          change !== null &&
          (metric.id === 'bounceRate'
            ? change > 0.005
            : change < (rate ? -0.005 : -0.1));
        const words =
          change === null
            ? ''
            : rate
              ? formatProductPoints(change, locale)
              : formatProductChange(change, locale);
        return (
          <View
            key={metric.id}
            style={[
              styles.tile,
              props.grid ? styles.tileGrid : props.short ? styles.tileFigures : null,
              tileEdges(props.grid, index, count),
            ]}
            testID={`${props.testID}.${metric.id}`}
          >
            <Text variant="meta" emphasis="medium" style={styles.label} numberOfLines={1}>
              {metric.id === 'events' ? t('deploymentTelemetry.product.cards.events') : t(`deploymentTelemetry.product.metrics.${metric.id}`)}
            </Text>
            {/* "before → after" is one fact on one line, in the stat numerals; the earlier figure gives way first. */}
            <Text testID={`${props.testID}.${metric.id}.figures`} style={styles.stat} numberOfLines={1}>
              {/* The earlier figure is context, set at label size, so the release's own figure keeps the width. */}
              <Text variant="label" style={styles.before}>
                {`${formatProductValue(metric.id, metric.before, locale)} → `}
              </Text>
              {formatProductValue(metric.id, metric.after, locale)}
            </Text>
            <Text variant="meta" style={tone(hurts)} numberOfLines={1}>
              {/* The line above the cards already names the window; a narrow tile says only its change. */}
              {rate || props.short ? words : `${words} · ${eachSide}`}
            </Text>
          </View>
        );
      })}
      <View
        style={[
          styles.tile,
          props.grid ? styles.tileGrid : styles.tileShifts,
          tileEdges(props.grid, count - 2, count),
        ]}
        testID={`${props.testID}.shifts`}
      >
        <Text variant="meta" emphasis="medium" style={styles.label}>
          {t('deploymentTelemetry.product.impact.biggestShifts')}
        </Text>
        {impact.shifts.slice(0, 3).map((shift) => (
          <View key={shift.key} style={styles.shift}>
            <Text variant="meta" style={styles.shiftKey} numberOfLines={1}>
              {shift.key}
            </Text>
            <Text
              variant="meta"
              style={
                productRowDeltaTone(shift.change) === 'quiet'
                  ? styles.comparison
                  : styles.warning
              }
            >
              {formatProductChange(shift.change, locale)}
            </Text>
          </View>
        ))}
      </View>
      <View
        style={[
          styles.tile,
          props.grid ? styles.tileGrid : null,
          tileEdges(props.grid, count - 1, count),
        ]}
        testID={`${props.testID}.release`}
      >
        <Text
          variant="meta"
          emphasis="medium"
          style={styles.label}
          numberOfLines={1}
        >{`${impact.before.version} → ${impact.after.version}`}</Text>
        {impact.commits ? (
          <Text variant="meta" style={styles.comparison}>
            {t('deploymentTelemetry.product.impact.commits', impact.commits)}
          </Text>
        ) : null}
        {props.onToggleDiff ? (
          <View style={styles.diffButton}>
            <RoundButton
              size="small"
              display="secondary"
              testID={`${props.testID}.diff`}
              title={
                props.diffOpen
                  ? t('deploymentTelemetry.product.impact.hideDiff')
                  : t('deploymentTelemetry.product.impact.viewDiff')
              }
              onPress={props.onToggleDiff}
            />
          </View>
        ) : null}
      </View>
    </ProductKpiRows>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: 'row', alignItems: 'stretch' },
  // The strip is the chart's tab row: one divider under it carries the selected tile's rule (lab r2).
  stripRule: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.divider,
  },
  // Tiles pad like the lab's card inset (`native-analytics-1202`); the strip already sits inside the card's own padding.
  tile: {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    gap: theme.space.s2,
    paddingTop: theme.space.s16,
    paddingHorizontal: theme.space.s16,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: theme.colors.border.divider,
  },
  tileGrid: {
    paddingTop: theme.space.s12,
    paddingHorizontal: theme.space.s14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.divider,
  },
  // The first and last tile of a row sit on the card's inset, so they add none of their own on that side.
  tileLeading: { paddingLeft: 0 },
  tileClosing: { borderRightWidth: 0, paddingRight: 0 },
  // In a narrow strip a comparison takes the width its two figures need; the shifts and the release line share the rest.
  tileFigures: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' },
  // Three mono event keys with their changes need more room than a release line.
  tileShifts: { flexGrow: 1.5 },
  tileHover: { backgroundColor: theme.colors.surface.hover },
  label: { color: theme.colors.text.secondary },
  labelSelected: { color: theme.colors.text.primary },
  // Metric numerals are the data owner's (`HAPPIER_DATA_METRICS.metricValue`), tabular so a pushed value never jitters.
  metric: {
    ...Typography.default('bold'), color: theme.colors.text.primary, fontSize: HAPPIER_DATA_METRICS.metricValue.fontSize,
    lineHeight: HAPPIER_DATA_METRICS.metricValue.lineHeight, letterSpacing: HAPPIER_DATA_METRICS.metricValue.letterSpacing,
  },
  // A phone's two-column grid takes the owner's compact step, so a figure and its sparkline share half the width.
  metricCompact: {
    fontSize: HAPPIER_DATA_METRICS.compactMetricValue.fontSize,
    lineHeight: HAPPIER_DATA_METRICS.compactMetricValue.lineHeight,
    letterSpacing: HAPPIER_DATA_METRICS.compactMetricValue.letterSpacing,
  },
  figureLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
  },
  // The figure keeps its width; the whisper sparkline gives way first when tiles are narrow.
  figure: { fontVariant: ['tabular-nums'], flexShrink: 0 },
  stat: {
    ...Typography.default('semiBold'), color: theme.colors.text.primary, fontSize: HAPPIER_DATA_METRICS.statValue.fontSize,
    lineHeight: HAPPIER_DATA_METRICS.statValue.lineHeight, letterSpacing: HAPPIER_DATA_METRICS.statValue.letterSpacing,
    fontVariant: ['tabular-nums'],
  },
  before: { color: theme.colors.text.secondary },
  unit: { color: theme.colors.text.secondary },
  spark: { width: SPARK_WIDTH_PX, height: SPARK_HEIGHT_PX, flexShrink: 1, minWidth: 0 },
  sparkWide: { width: SPARK_WIDTH_PX * 2 },
  comparison: {
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  warning: {
    color: theme.colors.state.warning.textForeground,
    fontVariant: ['tabular-nums'],
  },
  // The selected tile's 2 px ink rule sits on the card's divider line; it travels with the selection.
  indicator: {
    height: 2,
    marginTop: theme.space.s8,
    borderRadius: 1,
    backgroundColor: 'transparent',
  },
  indicatorOn: { backgroundColor: theme.colors.text.primary },
  shift: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: theme.space.s8,
  },
  shiftKey: {
    ...Typography.mono(),
    color: theme.colors.text.primary,
    flexShrink: 1,
  },
  diffButton: { alignItems: 'flex-start', paddingTop: theme.space.s4 },
}));

/** A tile's place in its row: dividers sit between tiles only, and the row's outer tiles take the card's inset instead of their own. */
function tileEdges(grid: boolean, index: number, count: number) {
  const place = grid ? index + count % 2 : index;
  const leading = index === 0 || (grid && place % 2 === 0);
  const closing = index === count - 1 || (grid && place % 2 === 1);
  return [leading ? styles.tileLeading : null, closing ? styles.tileClosing : null];
}
