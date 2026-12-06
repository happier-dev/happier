import { useContext, type ReactNode } from 'react';
import { View } from 'react-native';
import { Heatmap, type HeatmapProps } from '../../data/Heatmap.js';
import { DotGrid, type DotGridProps } from '../../data/DotGrid.js';
import { StackedSeriesChart, type StackedSeriesChartProps } from '../../data/StackedSeriesChart.js';
import { ChartDatum, useChartInteractionAvailable } from '../../data/ChartDatum.js';
import { describeHappierSeriesBucket, formatHappierDataValue } from '../../data/dataModel.js';
import { UsageChartStaticMarkup, UsageChartValues, useUsageChartWidth, type UsageChartValuesLabels } from './chartKit.js';

/** The original form's matrix and two-column breakpoints, also used by its host reading state. */
export const USAGE_RHYTHM_MATRIX_MIN_WIDTH_PX = 360;
export const USAGE_RHYTHM_SIDE_BY_SIDE_MIN_WIDTH_PX = 880;

export type UsageRhythmChartProps = Readonly<{
  theme: HeatmapProps['theme'];
  label: string;
  values: UsageChartValuesLabels & Readonly<{ valueColumn: string }>;
  width?: number;
  testID: string;
  spacing: Readonly<{ body: number; blocks: number; block: number }>;
  headings: Readonly<{ calendar: ReactNode; weekdayHour: ReactNode; byHour: ReactNode }>;
  calendar?: Omit<HeatmapProps, 'theme' | 'testID'>;
  punch?: Omit<DotGridProps, 'theme' | 'testID'>;
  hours?: Omit<StackedSeriesChartProps, 'theme' | 'testID'>;
  footer?: ReactNode;
}>;

/** The original calendar and weekday/hour form, shared by private and masked public hosts. */
export function UsageRhythmChart(props: UsageRhythmChartProps) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const interactive = useChartInteractionAvailable();
  const staticMarkup = useContext(UsageChartStaticMarkup);
  const matrix = width === null || width >= USAGE_RHYTHM_MATRIX_MIN_WIDTH_PX;
  const sideBySide = width !== null && width >= USAGE_RHYTHM_SIDE_BY_SIDE_MIN_WIDTH_PX;
  const blockStyle = [{ gap: props.spacing.block, minWidth: 0 }, sideBySide ? { flex: 1 } : null];
  const grids = [props.calendar, matrix ? props.punch : undefined].filter((grid): grid is NonNullable<typeof grid> => grid !== undefined);
  const hours = !matrix || !props.punch ? props.hours : undefined;
  const unknown = formatHappierDataValue(null, undefined, props.values.unknownLabel);
  const rows = [
    ...grids.flatMap(grid => grid.cells.map(cell => [`${grid.label} · ${cell.label}`,
      cell.valueLabel ?? (cell.value === null ? unknown : formatHappierDataValue(cell.value))])),
    ...(hours?.series ?? []).flatMap(series => series.points.map(point => [`${hours!.label} · ${point.label ?? point.x} · ${series.label}`,
      point.y === null ? hours!.unknownLabel ?? unknown : hours!.valueFormatter?.(point.y) ?? formatHappierDataValue(point.y)])),
  ];
  const renderCell: NonNullable<HeatmapProps['renderCell']> = (cell, visual, _select, renderControl) => {
    const label = `${props.label} · ${cell.label}`;
    const value = cell.valueLabel ?? (cell.value === null ? unknown : formatHappierDataValue(cell.value));
    return <ChartDatum datum={{ label, value }} renderTrigger={interactive
      ? interaction => renderControl({ interaction, accessibilityLabel: `${label}: ${value}` }) : undefined}>{visual}</ChartDatum>;
  };
  const renderGridCell = interactive || staticMarkup ? renderCell : undefined;
  return <View style={{ gap: props.spacing.body, minWidth: 0 }} testID={`${props.testID}.rhythm`}
    {...(props.width === undefined ? { onLayout } : {})}>
    <View style={[{ gap: props.spacing.blocks }, sideBySide ? { flexDirection: 'row', alignItems: 'flex-start' } : null]}>
      {props.calendar ? <View style={blockStyle}>
        {props.headings.calendar}
        <Heatmap showReadout={false} renderCell={renderGridCell} {...props.calendar} testID={`${props.testID}.calendar`} theme={props.theme} />
      </View> : null}
      {props.punch || props.hours ? <View style={blockStyle}>
        {matrix ? props.headings.weekdayHour : props.headings.byHour}
        {matrix && props.punch ? <DotGrid showReadout={false} renderCell={renderGridCell} {...props.punch} testID={`${props.testID}.punchcard`} theme={props.theme} />
          : props.hours ? <StackedSeriesChart renderBucket={(bucket, visual, _select, renderControl) => {
            const value = describeHappierSeriesBucket(bucket, unknown, { formatValue: props.hours?.valueFormatter });
            return <ChartDatum datum={{ label: props.label, value }} renderTrigger={interactive
              ? interaction => renderControl({ interaction, accessibilityLabel: `${props.label} · ${value}` }) : undefined}>{visual}</ChartDatum>;
          }}
            {...props.hours} valuesLabel="" testID={`${props.testID}.hours`} theme={props.theme} /> : null}
      </View> : null}
    </View>
    <UsageChartValues theme={props.theme} label={props.label} labels={props.values} testID={props.testID}
      table={{ columns: [{ label: props.label }, { label: props.values.valueColumn }], rows }} />
    {props.footer}
  </View>;
}
