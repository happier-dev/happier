import type { HappierUiTheme } from '../../environment/types.js';
import { createHappierPeriodReading, createHappierSeriesCategoryPoint, type HappierDataPoint } from './dataModel.js';
import { useHappierDataTextStyles } from './dataText.js';
import { StackedSeriesChart, type StackedSeriesChartProps } from './StackedSeriesChart.js';

export type HappierDataChartProps = Readonly<{
  label: string;
  style: 'bar' | 'line';
  points: readonly (HappierDataPoint & { label?: string; partial?: boolean })[];
  partialLabel?: string;
  /** The x axis is time: each `x` that is a UTC instant starts a period and reads as its date. */
  period?: boolean;
  theme: HappierUiTheme;
  viewportHeight?: number;
  /** The room for the whole chart, axis names and Details included (see the series owner). */
  fitHeight?: number;
  /** The points' first read is still in flight: the chart holds its own frame (see the series owner). */
  pending?: boolean;
  /** A host lens over the plot (exact values per bucket); the series owner keeps geometry and selection. */
  renderPlotOverlay?: StackedSeriesChartProps['renderPlotOverlay'];
  testID?: string;
}>;

/**
 * Public single-series adapter. Geometry, interaction and exact values belong to the series owner.
 * The caller marks incomplete points using the source's coverage.
 */
export function HappierDataChart(props: HappierDataChartProps) {
  const { locale } = useHappierDataTextStyles(props.theme);
  const readPeriod = props.period ? createHappierPeriodReading(props.points.map(point => point.x), locale) : undefined;
  const { partialLabel } = props;
  const occurrences = new Map<string, number>();
  const points = props.points.map(point => {
    const category = createHappierSeriesCategoryPoint(point.x, point.y);
    const occurrence = occurrences.get(category.id) ?? 0;
    occurrences.set(category.id, occurrence + 1);
    const label = readPeriod?.(point.x);
    return {
      ...point, ...(label === undefined ? {} : { label }),
      ...(point.partial && partialLabel !== undefined ? { annotation: partialLabel } : {}),
      id: occurrence === 0 ? category.id : `${category.id}:${occurrence}`,
    };
  });
  const partialIds = partialLabel === undefined ? [] : points.filter(point => point.partial).map(point => point.id);
  return <StackedSeriesChart theme={props.theme} label={props.label} variant={props.style} size="full" barEmphasis="none"
    viewportHeight={props.viewportHeight} fitHeight={props.fitHeight} pending={props.pending} renderPlotOverlay={props.renderPlotOverlay} testID={props.testID}
    {...(partialLabel !== undefined && partialIds.length > 0
      ? props.style === 'line'
        ? { marks: partialIds.map(bucketId => ({ seriesId: 'value', bucketId, label: partialLabel, hollow: true })) }
        : { partialBucketIds: partialIds, partialLabel }
      : {})}
    series={[{ id: 'value', label: props.label, points }]} />;
}
