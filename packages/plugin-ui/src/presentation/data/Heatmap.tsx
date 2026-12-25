import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { View, type NativeScrollEvent, type ScrollView } from 'react-native';

import type { HappierUiTheme } from '../../environment/types.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { HappierScrollArea } from '../layout/Layout.js';
import type { HappierFocusable, HappierLayoutChangeEvent } from '../portableTypes.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_DATA_METRICS, useHappierDataTextStyles } from './dataText.js';
import { formatHappierDataValue } from './dataModel.js';
import { HAPPIER_DOT_CELL_MAX_PX, HAPPIER_GRID_ROW_LABEL_GAP_PX, resolveHappierDataGridGeometry } from './gridGeometry.js';
import { ChartPlotHitTarget, chartMarkPosition, resolveChartColumnKey, type ChartControlOptions, type ChartDatumControl, type ChartPlotHit, type HappierChartDatum } from './ChartDatum.js';

export type HappierGridAxis = Readonly<{ id: string; label: string }>;
export type HappierGridCell = Readonly<{
  id: string; row: string; column: string; label: string; value: number | null;
  valueLabel?: string; color?: string; emphasized?: boolean;
}>;
export type HappierGridFrame = Readonly<{
  contentWidth: number; columnStride: number; axisHeight: number;
  renderContent: (visibleLeft: number) => ReactNode;
}>;
export type HeatmapProps = Readonly<{
  theme: HappierUiTheme; label: string; cells: readonly HappierGridCell[];
  rows: readonly HappierGridAxis[]; columns: readonly HappierGridAxis[];
  size?: 'inline' | 'tile' | 'full';
  /**
   * `strip` is one row of day cells under a date axis; `bars` is one row of status bars with no axis (a check's
   * recent results, an uptime history). Inline bars keep their own width so rows of them line up in a column;
   * tile and full bars share the width they are given.
   */
  layout?: 'grid' | 'strip' | 'bars';
  /** Reading order follows the caller's semantic axes, independently of size. */
  order?: 'rows' | 'columns';
  unknownLabel?: string; annotation?: string; showReadout?: boolean;
  /** Decorative tessellations defer exact accessibility to their owner's legend. */
  decorative?: boolean;
  onSelect?: (cellId: string) => void;
  /** Tooltip hosts can render the grid's own focusable control as their trigger. */
  renderCell?: (cell: HappierGridCell, visual: ReactNode, select: () => void, renderControl: ChartDatumControl) => ReactNode;
  /** One plot-level interaction projects a dense cell into the host tooltip. `renderCell` retains custom control ownership. */
  datumOfCell?: (cell: HappierGridCell) => HappierChartDatum;
  renderFrame?: (frame: HappierGridFrame) => ReactNode;
  testID?: string;
}>;

const AXIS_LABEL_BOX_PX = 80;
const AXIS_LABEL_MIN_GAP_PX = 4;
const MONTH_LABEL_FONT_SIZE_PX = 10;

/** Only geometry: callers own dates, accounting, labels and missing-data decisions. */
export function resolveFirstFullyVisibleColumn(visibleLeft: number, stride: number): number {
  return stride <= 0 || visibleLeft <= 0 ? 0 : Math.ceil(visibleLeft / stride);
}

/**
 * Which labelled columns of an axis keep their label. A label is one line centred on its column and may
 * overflow the slot, but never lands on its neighbour: when columns are closer than the labels are wide,
 * the axis thins to every n-th labelled column, so what stays is evenly spaced although "11 PM" is wider than
 * "1 AM". An unknown stride (before layout) keeps every label.
 */
export function resolveVisibleAxisLabels(input: Readonly<{ labels: readonly string[]; stride: number; characterWidth: number }>): ReadonlySet<number> {
  const labelled = input.labels.flatMap((label, index) => label ? [{ index, width: label.length * input.characterWidth }] : []);
  for (let every = 1; ; every += 1) {
    const kept = every === 1 ? labelled : labelled.filter((_, position) => position % every === 0);
    const clear = input.stride <= 0 || kept.every((entry, position) => {
      const previous = kept[position - 1];
      return !previous || (entry.index - previous.index) * input.stride >= (previous.width + entry.width) / 2 + AXIS_LABEL_MIN_GAP_PX;
    });
    if (clear) return new Set(kept.map((entry) => entry.index));
  }
}

/**
 * Which labels of a contribution grid's month axis fit their own month. A label starts at its month's first
 * column and reads across that month's run of columns, up to the next month or the grid's end; a run too
 * short to hold it (the part-month at either end of a period) goes unlabelled, as on GitHub's calendar.
 */
export function resolveFittingRunLabels(input: Readonly<{ labels: readonly string[]; stride: number; characterWidth: number }>): ReadonlySet<number> {
  const fitting = new Set<number>();
  let runEnd = input.labels.length;
  for (let index = input.labels.length - 1; index >= 0; index -= 1) {
    const label = input.labels[index];
    if (!label) continue;
    if ((runEnd - index) * input.stride >= label.length * input.characterWidth + AXIS_LABEL_MIN_GAP_PX) fitting.add(index);
    runEnd = index;
  }
  return fitting;
}

export function resolveGridEndAnchor(contentWidth: number, viewportWidth: number, stride: number) {
  const overflow = viewportWidth > 0 ? Math.max(0, contentWidth - viewportWidth) : 0;
  const offset = resolveFirstFullyVisibleColumn(overflow, stride) * stride;
  return { offset, trailingPadding: offset - overflow };
}

function GridScrollFrame({ frame, label, monthAxis, revealColumn }: Readonly<{
  frame: HappierGridFrame; label: string; monthAxis: boolean; revealColumn: number | null;
}>) {
  const scroller = useRef<ScrollView>(null);
  const visibleLeft = useRef(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [visibleColumn, setVisibleColumn] = useState<number | null>(null);
  const { columnStride, contentWidth } = frame;
  // A dated calendar opens on its newest complete column. Its labels follow the actual scroll position.
  const end = resolveGridEndAnchor(contentWidth, viewportWidth, columnStride);
  useLayoutEffect(() => {
    if (!monthAxis || viewportWidth <= 0) return;
    visibleLeft.current = end.offset;
    scroller.current?.scrollTo({ x: end.offset, animated: false });
    setVisibleColumn(null);
  }, [contentWidth, end.offset, monthAxis, viewportWidth]);
  useLayoutEffect(() => {
    if (!monthAxis || revealColumn === null || viewportWidth <= 0) return;
    const left = revealColumn * columnStride;
    const right = left + columnStride;
    const next = left < visibleLeft.current ? left : right > visibleLeft.current + viewportWidth ? right - viewportWidth : null;
    if (next === null) return;
    visibleLeft.current = next;
    scroller.current?.scrollTo({ x: next, animated: false });
    setVisibleColumn(resolveFirstFullyVisibleColumn(next, columnStride));
  }, [columnStride, monthAxis, revealColumn, viewportWidth]);
  return <HappierScrollArea horizontal accessibilityLabel={label} scrollerRef={scroller} style={{ maxWidth: '100%', minWidth: 0 }}
    clipContentOverflow
    onLayout={monthAxis ? event => setViewportWidth(event.nativeEvent.layout.width) : undefined}
    scrollEventThrottle={monthAxis ? 16 : undefined}
    onScroll={monthAxis ? event => {
      const { contentOffset } = event.nativeEvent as NativeScrollEvent;
      visibleLeft.current = contentOffset.x;
      setVisibleColumn(resolveFirstFullyVisibleColumn(contentOffset.x, columnStride));
    } : undefined}
    contentContainerStyle={{ paddingRight: end.trailingPadding }}>
    <View style={{ width: contentWidth }}>{frame.renderContent(visibleColumn === null ? end.offset : visibleColumn * columnStride)}</View>
  </HappierScrollArea>;
}

export function Heatmap(props: HeatmapProps) {
  return <HappierDataGrid {...props} variant="heatmap" />;
}

type GridPlotLayout = Readonly<{
  width: number;
  height: number;
  scaled: boolean;
  firstKey: string | null;
  byKey: ReadonlyMap<string, ChartPlotHit>;
  hitAt: (x: number, y: number) => ChartPlotHit | undefined;
}>;

function GridPlotLayer(props: Readonly<{
  layout: GridPlotLayout;
  selectedId: string | null;
  onSelect: (key: string) => void;
  move: (key: string) => boolean;
  ringColor: string;
  ringRadius: number;
  testID?: string;
}>) {
  const current = props.layout.byKey.get(props.selectedId ?? props.layout.firstKey ?? '');
  const selected = props.selectedId === null ? undefined : props.layout.byKey.get(props.selectedId);
  if (!current) return null;
  return <>
    {selected ? <View pointerEvents="none" style={{ position: 'absolute', ...chartMarkPosition(selected.bounds, props.layout.scaled ? props.layout : undefined),
      borderWidth: 2, borderColor: props.ringColor, borderRadius: props.ringRadius }} /> : null}
    <ChartPlotHitTarget width={props.layout.width} height={props.layout.height} scaled={props.layout.scaled}
      hitAt={props.layout.hitAt} testID={props.testID ? `${props.testID}.plot` : undefined} onSelect={props.onSelect}
      keyboard={{ hit: current, move: props.move, selected: props.selectedId !== null, nativeAdjustable: true }} />
  </>;
}

/** One cell geometry and interaction owner for contribution, sample and dot grids. */
export function HappierDataGrid(props: HeatmapProps & { variant: 'heatmap' | 'dots'; dotAppearance?: 'dots' | 'cells' }) {
  const text = useHappierDataTextStyles(props.theme);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [revealColumn, setRevealColumn] = useState<number | null>(null);
  const [axisWidth, setAxisWidth] = useState<number | null>(null);
  const controls = useRef(new Map<string, HappierFocusable>());
  const unknown = props.unknownLabel ?? formatHappierDataValue(null, text.locale);
  const rawValue = useCallback((cell: HappierGridCell) => cell.value === null || !Number.isFinite(cell.value) ? unknown : formatHappierDataValue(cell.value, text.locale), [text.locale, unknown]);
  const visibleValue = useCallback((cell: HappierGridCell) => cell.value === null || !Number.isFinite(cell.value) ? unknown : cell.valueLabel ?? rawValue(cell), [rawValue, unknown]);
  const exact = useCallback((cell: HappierGridCell) => {
    const raw = rawValue(cell);
    const visible = visibleValue(cell);
    return `${cell.label}: ${raw}${visible !== raw ? ` (${visible})` : ''}`;
  }, [rawValue, visibleValue]);
  const select = useCallback((cell: HappierGridCell) => { setSelectedId(cell.id); props.onSelect?.(cell.id); }, [props.onSelect]);
  const textScale = text.drawn.scale;
  // Sizes come from the one grid geometry, which also sizes the room a host holds before the grid arrives.
  const geometry = useMemo(() => resolveHappierDataGridGeometry({ variant: props.variant, layout: props.layout, size: props.size, order: props.order,
    rows: props.rows.length, columns: props.columns.length, wideRowLabels: props.rows.some((row) => row.label.length > 1),
    columnLabels: props.columns.some((column) => column.label), textScale }), [textScale, props.columns, props.layout, props.order, props.rows, props.size, props.variant]);
  const { bar, strip, dots, rowMajor, cellSize, gap, rowGap, stride, contentWidth, rowLabelWidth } = geometry;
  const bars = bar !== null;
  const circles = dots && props.dotAppearance === 'dots';
  const ownsDensePlot = !props.decorative && !props.renderCell;
  // Every pointer keeps the drawn grid: a cell's touch target is its hit area, reaching half the gap to
  // its neighbours, never a larger slot or stride (DESIGN.md → touch targets are hit areas). The exact
  // values stay reachable through focus, the arrow keys and the readout.
  const slotSize = cellSize;
  const cellHitReach = useMemo(() => ({ top: rowGap / 2, bottom: rowGap / 2, left: gap / 2, right: gap / 2 }), [gap, rowGap]);
  const ownsOverflow = !geometry.flexible && !bars && !props.decorative;
  const positions = useMemo(() => new Map(props.cells.map((cell) => [`${cell.row}\u0000${cell.column}`, cell])), [props.cells]);
  const cellById = useMemo(() => new Map(props.cells.map((cell) => [cell.id, cell])), [props.cells]);
  const selected = selectedId === null ? undefined : cellById.get(selectedId);
  const orderedCells = useMemo(() => {
    const ordered: HappierGridCell[] = [];
    for (const outer of rowMajor ? props.rows : props.columns) {
      for (const inner of rowMajor ? props.columns : props.rows) {
        const cell = positions.get(rowMajor ? `${outer.id}\u0000${inner.id}` : `${inner.id}\u0000${outer.id}`);
        if (cell) ordered.push(cell);
      }
    }
    return ordered;
  }, [positions, props.columns, props.rows, rowMajor]);
  const orderedIndexById = useMemo(() => new Map(orderedCells.map((cell, index) => [cell.id, index])), [orderedCells]);
  const firstCellId = orderedCells[0]?.id ?? null;
  const legacySelectedId = props.renderCell ? selectedId : null;
  const tabStop = legacySelectedId === null || !selected ? firstCellId : legacySelectedId;
  const maximum = useMemo(() => Math.max(1, ...props.cells.map((cell) => cell.value !== null && Number.isFinite(cell.value) ? cell.value : 0)), [props.cells]);
  const plotLayout = useMemo((): GridPlotLayout | null => {
    if (!ownsDensePlot) return null;
    const rowIndexes = new Map(props.rows.map((row, index) => [row.id, index]));
    const columnIndexes = new Map(props.columns.map((column, index) => [column.id, index]));
    const cellHeight = bar?.height ?? (strip ? geometry.stripCellHeight : cellSize);
    const verticalGap = rowMajor ? geometry.contentGap : gap;
    // A strip or dot grid shares an axis whose measured width already excludes its gutters. Use it to
    // keep the selected ring on the visual cell rather than the flex slot (which includes its gap).
    const measuredFlexibleWidth = geometry.axisRow || dots ? axisWidth : null;
    const flexibleCellWidth = measuredFlexibleWidth === null ? 1
      : Math.max(0, (measuredFlexibleWidth - Math.max(0, props.columns.length - 1) * gap) / Math.max(1, props.columns.length));
    const flexibleStride = flexibleCellWidth + (measuredFlexibleWidth === null ? 0 : gap);
    // A wide column keeps its whole width as the target; the ring and the tooltip stand at the drawn dot cell.
    const drawnCellWidth = dots ? Math.min(HAPPIER_DOT_CELL_MAX_PX, flexibleCellWidth) : flexibleCellWidth;
    const width = geometry.flexible ? measuredFlexibleWidth ?? Math.max(1, props.columns.length) : contentWidth;
    const height = geometry.flexible ? Math.max(1, props.rows.length) : Math.max(1, props.rows.length * cellHeight + Math.max(0, props.rows.length - 1) * verticalGap);
    const byKey = new Map<string, ChartPlotHit>();
    const byCoordinate = new Map<string, ChartPlotHit>();
    for (const cell of props.cells) {
      const row = rowIndexes.get(cell.row);
      const column = columnIndexes.get(cell.column);
      if (row === undefined || column === undefined) continue;
      const bounds = geometry.flexible ? { x: column * flexibleStride + (flexibleCellWidth - drawnCellWidth) / 2, y: row, width: drawnCellWidth, height: 1 }
        : { x: column * stride, y: row * (cellHeight + verticalGap), width: cellSize, height: cellHeight };
      const datumOfCell = props.datumOfCell;
      const hit: ChartPlotHit = {
        key: cell.id,
        bounds,
        get datum() {
          return datumOfCell?.(cell) ?? { label: cell.label, value: visibleValue(cell), color: cell.color, accessibilityLabel: exact(cell) };
        },
        testID: props.testID ? `${props.testID}-cell-${cell.id}` : undefined,
      };
      byKey.set(cell.id, hit);
      byCoordinate.set(`${row}\u0000${column}`, hit);
    }
    const hitAt = (x: number, y: number) => {
      const column = geometry.flexible ? Math.floor((x + (measuredFlexibleWidth === null ? 0 : gap / 2)) / flexibleStride) : Math.floor(x / stride);
      const row = geometry.flexible ? Math.floor(y) : Math.floor(y / (cellHeight + verticalGap));
      return byCoordinate.get(`${row}\u0000${column}`);
    };
    return { width, height, scaled: geometry.flexible, firstKey: firstCellId, byKey, hitAt };
  }, [axisWidth, bar?.height, cellSize, contentWidth, dots, exact, firstCellId, gap, geometry.axisRow, geometry.contentGap, geometry.flexible, geometry.stripCellHeight, ownsDensePlot, props.cells, props.columns, props.datumOfCell, props.rows, props.testID, rowMajor, stride, strip, visibleValue]);
  const cellForNavigation = useCallback((cell: HappierGridCell, key: string) => {
    const rowIndex = props.rows.findIndex((entry) => entry.id === cell.row);
    const columnIndex = props.columns.findIndex((entry) => entry.id === cell.column);
    const nextRow = key === 'ArrowDown' ? rowIndex + 1 : key === 'ArrowUp' ? rowIndex - 1 : rowIndex;
    const horizontal = resolveChartColumnKey(key, columnIndex, props.columns.length);
    if (nextRow === rowIndex && horizontal === null) return { consumed: false as const };
    const nextColumn = horizontal ?? columnIndex;
    return { consumed: true as const, target: positions.get(`${props.rows[nextRow]?.id}\u0000${props.columns[nextColumn]?.id}`) };
  }, [positions, props.columns, props.rows]);
  const moveSelection = useCallback((key: string) => {
    if (!plotLayout) return false;
    const current = plotLayout.byKey.get(selectedId ?? plotLayout.firstKey ?? '');
    const cell = current ? cellById.get(current.key) : undefined;
    if (!cell) return false;
    if (key === 'increment' || key === 'decrement') {
      const index = orderedIndexById.get(cell.id);
      if (index === undefined) return false;
      const target = orderedCells[index + (key === 'increment' ? 1 : -1)];
      if (!target) return false;
      setRevealColumn(props.columns.findIndex((entry) => entry.id === target.column));
      select(target);
      return true;
    }
    const navigation = cellForNavigation(cell, key);
    if (!navigation.consumed) return false;
    const { target } = navigation;
    if (target && target.id !== cell.id) {
      setRevealColumn(props.columns.findIndex((entry) => entry.id === target.column));
      select(target);
    }
    return true;
  }, [cellById, cellForNavigation, orderedCells, orderedIndexById, plotLayout, props.columns, select, selectedId]);
  const renderCell = useCallback((row: HappierGridAxis, column: HappierGridAxis) => {
    const cell = positions.get(`${row.id}\u0000${column.id}`);
    const slot = bar?.width ? { width: bar.width } : geometry.flexible ? { flex: 1, minWidth: 0 } : { width: cellSize, height: cellSize };
    if (!cell) return <View key={`${row.id}:${column.id}`} style={slot} />;
    const missing = cell.value === null || !Number.isFinite(cell.value);
    const share = missing ? 0 : Math.max(0, cell.value ?? 0) / maximum;
    // screens-kit.js punch('dot'): r=.9 at zero, otherwise 1.3+4.4*share in a 12.4-wide slot.
    const diameterPercent = (missing || share === 0 ? 1.8 : 2.6 + 8.8 * share) / 12.4 * 100;
    const mark = <View style={{ width: circles ? `${diameterPercent}%` : '100%', ...(bar ? { height: bar.height } : strip ? { height: geometry.stripCellHeight } : dots ? { aspectRatio: 1, ...(circles ? null : { maxWidth: HAPPIER_DOT_CELL_MAX_PX, alignSelf: 'center' as const }) } : { height: cellSize }),
      borderRadius: circles ? 999 : bar ? bar.radius : strip || props.size === 'tile' ? 4 : dots ? 2 : 2.5,
      backgroundColor: cell.color ?? (missing || cell.value === 0 ? props.theme.colors.surface : props.theme.colors.info),
      opacity: circles || cell.color || missing || cell.value === 0 ? 1 : 0.16 + 0.84 * share,
      borderWidth: cell.emphasized || missing ? 1 : 0, borderColor: cell.emphasized ? props.theme.colors.info : props.theme.colors.divider }} />;
    const visual = circles ? <View style={{ width: '100%', maxWidth: HAPPIER_DOT_CELL_MAX_PX, alignSelf: 'center', aspectRatio: 1, alignItems: 'center', justifyContent: 'center' }}>{mark}</View> : mark;
    if (props.decorative || !props.renderCell) return <View key={cell.id} style={slot}>{visual}</View>;
    const renderControl: ChartDatumControl = ({ interaction, accessibilityLabel, testID }: ChartControlOptions = {}) => <HappierPressable
      key={cell.id}
      testID={testID ?? (props.testID ? `${props.testID}-cell-${cell.id}` : undefined)}
      accessibilityLabel={accessibilityLabel ?? exact(cell)} describedById={interaction?.describedBy}
      selected={legacySelectedId === cell.id} tabIndex={tabStop === cell.id ? 0 : -1} style={props.renderCell ? { width: '100%' } : slot} hitReach={cellHitReach}
      controlRef={(control) => { if (control) controls.current.set(cell.id, control); else controls.current.delete(cell.id); }}
      onPress={() => { select(cell); interaction?.onPress(); }} onHoverChange={interaction?.onHoverChange}
      onFocusChange={(focused) => { if (focused) select(cell); interaction?.onFocusChange(focused); }}
      onKeyDown={(key) => {
        const navigation = cellForNavigation(cell, key);
        if (navigation.target && navigation.target !== cell) controls.current.get(navigation.target.id)?.focus();
        return navigation.consumed;
      }}>{visual}</HappierPressable>;
    return <View key={cell.id} style={slot}>{props.renderCell(cell, visual, () => select(cell), renderControl)}</View>;
  }, [bar?.height, bar?.radius, bar?.width, cellForNavigation, cellHitReach, cellSize, circles, dots, exact, geometry.flexible, geometry.stripCellHeight, legacySelectedId, maximum, props, select, strip, tabStop]);
  // Axis labels sit centred on their column on one line; a narrow axis thins them rather than wrapping.
  const axisStride = axisWidth !== null && props.columns.length > 0 ? (axisWidth + gap) / props.columns.length : 0;
  const axisLabelBoxPx = AXIS_LABEL_BOX_PX * textScale;
  const axisCharacterWidth = 11 * textScale * HAPPIER_DATA_METRICS.averageCharacterEm;
  const visibleAxisLabels = resolveVisibleAxisLabels({ labels: props.columns.map((column) => column.label), stride: axisStride,
    characterWidth: axisCharacterWidth });
  const monthLabels = resolveFittingRunLabels({ labels: props.columns.map((column) => column.label), stride,
    characterWidth: MONTH_LABEL_FONT_SIZE_PX * textScale * HAPPIER_DATA_METRICS.averageCharacterEm });
  const axisLabelPlace = (index: number) => {
    const center = (index + 0.5) * axisStride - gap / 2;
    const halfLabel = (props.columns[index]?.label.length ?? 0) * axisCharacterWidth / 2;
    if (axisWidth !== null && axisStride > 0 && center + axisLabelBoxPx / 2 > axisWidth)
      return { left: axisWidth - index * axisStride - axisLabelBoxPx, alignItems: 'flex-end' as const, paddingRight: Math.max(0, axisWidth - center - halfLabel) };
    if (axisStride > 0 && center - axisLabelBoxPx / 2 < 0)
      return { left: -index * axisStride, alignItems: 'flex-start' as const, paddingLeft: Math.max(0, center - halfLabel) };
    return { left: '50%' as const, marginLeft: -axisLabelBoxPx / 2, alignItems: 'center' as const };
  };
  const marks = useMemo(() => <>
    {rowMajor ? props.rows.map((row) => <View key={row.id} style={{ flexDirection: 'row', gap: dots ? HAPPIER_GRID_ROW_LABEL_GAP_PX : 0, alignItems: 'center' }}>
      {dots ? <HappierText style={{ ...text.caption, width: rowLabelWidth, fontSize: 11, lineHeight: 14 }} numberOfLines={1}>{row.label}</HappierText> : null}
      <View testID={bars && props.testID ? `${props.testID}-bars` : undefined}
        style={{ flex: bar?.width ? undefined : dots || strip ? 1 : undefined, flexDirection: 'row', gap }}>{props.columns.map((column) => renderCell(row, column))}</View>
    </View>) : <View style={{ flexDirection: 'row', gap }}>{props.columns.map((column) => <View key={column.id} style={{ gap }}>{props.rows.map((row) => renderCell(row, column))}</View>)}</View>}
  </>, [bar?.width, bars, dots, gap, props.columns, props.rows, props.testID, renderCell, rowLabelWidth, rowMajor, strip, text.caption]);
  const grid = <>
    <View style={{ position: 'relative', gap: geometry.contentGap }}>
      {marks}
      {ownsDensePlot && plotLayout ? <View pointerEvents="box-none"
        // Without an axis row only this layer knows the width that the dot columns share.
        onLayout={dots && !geometry.axisRow ? (event: HappierLayoutChangeEvent) => setAxisWidth(event.nativeEvent.layout.width) : undefined}
        style={{ position: 'absolute', left: dots ? rowLabelWidth + HAPPIER_GRID_ROW_LABEL_GAP_PX : 0, right: 0, top: 0, bottom: 0 }}>
        <GridPlotLayer layout={plotLayout} selectedId={selectedId} onSelect={key => {
          const cell = cellById.get(key);
          if (cell) select(cell);
        }} move={moveSelection} ringColor={props.theme.colors.info}
          ringRadius={circles ? 999 : bar?.radius ?? (strip || props.size === 'tile' ? 4 : dots ? 2 : 2.5)} testID={props.testID} />
      </View> : null}
    </View>
    {geometry.axisRow ? <View style={{ flexDirection: 'row', gap: dots ? HAPPIER_GRID_ROW_LABEL_GAP_PX : 0 }}>
      {dots ? <View style={{ width: rowLabelWidth }} /> : null}
      <View style={{ flex: 1, flexDirection: 'row', gap }}
        onLayout={(event: HappierLayoutChangeEvent) => setAxisWidth(event.nativeEvent.layout.width)}>
        {props.columns.map((column, index) => <View key={column.id} testID={props.testID ? `${props.testID}-axis-${column.id}` : undefined}
          style={{ flex: 1, minWidth: 0, height: geometry.labelRowHeight }}>
          {column.label && visibleAxisLabels.has(index) ? <View pointerEvents="none"
            // A label is centred on its column; near either end of the axis its box stops at the grid's edge. Centred
            // there, the box hung past the card and scrolled a phone page sideways (reload 309, Punch at 390 px). Inside
            // the stopped box a label that fits still stands under its column, and only a wider one reads inward.
            style={{ position: 'absolute', width: axisLabelBoxPx, ...axisLabelPlace(index) }}>
            <HappierText numberOfLines={1} style={{ ...text.caption, fontSize: 11, lineHeight: 14, textAlign: 'center' }}>{column.label}</HappierText>
          </View> : null}
        </View>)}
      </View>
    </View> : null}
  </>;
  const content = (visibleLeft: number) => {
    const firstColumn = resolveFirstFullyVisibleColumn(visibleLeft, stride);
    return <View style={{ gap: geometry.contentGap }}>
      {geometry.monthRow ? <View style={{ height: geometry.labelRowHeight, flexDirection: 'row', gap }}>
        {props.columns.map((column, index) => <View key={column.id} style={{ width: slotSize, position: 'relative' }}>
          {index >= firstColumn && monthLabels.has(index) ? <HappierText style={{ ...text.caption, position: 'absolute', fontSize: MONTH_LABEL_FONT_SIZE_PX, lineHeight: 12 }}>{column.label}</HappierText> : null}
        </View>)}
      </View> : null}
      {grid}
    </View>;
  };
  const frame = { contentWidth, columnStride: stride, axisHeight: geometry.frameAxisHeight, renderContent: content };
  return <View testID={props.testID} accessibilityLabel={props.decorative ? undefined : props.label} aria-hidden={props.decorative} importantForAccessibility={props.decorative ? 'no-hide-descendants' : 'auto'}>
    {props.annotation ? <HappierText style={text.caption}>{props.annotation}</HappierText> : null}
    {props.renderFrame ? props.renderFrame(frame)
      : ownsOverflow ? <GridScrollFrame frame={frame} label={props.label} monthAxis={geometry.monthRow} revealColumn={revealColumn} /> : content(0)}
    {!props.decorative && selected && (props.showReadout ?? true) ? <View testID={props.testID ? `${props.testID}-readout` : undefined} accessibilityLiveRegion="polite"><HappierText style={text.caption} tabularNumbers>{`${selected.label}: ${visibleValue(selected)}`}</HappierText></View> : null}
  </View>;
}
