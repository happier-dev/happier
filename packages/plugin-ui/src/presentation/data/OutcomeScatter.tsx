import { useCallback, useMemo, useState } from 'react';
import { View } from 'react-native';
import { Circle, Line, Svg } from 'react-native-svg';

import { HAPPIER_DEFAULT_MINIMUM_INTERACTIVE_TARGET_SIZE, useHappierNativeMinimumInteractiveTargetSize } from '../../environment/interactiveTarget.js';
import type { HappierUiTheme } from '../../environment/types.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { HappierText } from '../text/Text.js';
import { useOptionalHappierUiLocalization } from '../../environment/context.js';
import { HappierDataRows } from './DataRows.js';
import { formatHappierDataValue, resolveHappierDataDomainFraction } from './dataModel.js';
import { HAPPIER_DATA_METRICS, useHappierDataTextStyles } from './dataText.js';
import { ChartDatum, ChartPlotHitTarget, chartBoundsContain, resolveChartColumnKey, type ChartMarkBounds, type ChartPlotHit } from './ChartDatum.js';
import { HappierDataValuesToggle } from './ValuesToggle.js';

function finiteDomain(values: readonly (number | null)[]): readonly [number, number] | null {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (value === null || !Number.isFinite(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return min === Infinity ? null : [min, max];
}

export type OutcomeScatterPoint = Readonly<{
  id: string;
  label: string;
  x: number | null;
  y: number | null;
  color?: string;
  annotation?: string;
  /** The caller chose to name this point on the plot (an outlier); every point stays in the rows. */
  labelled?: boolean;
}>;

/** A supplied reference value on the x axis (a median the caller computed); never derived here. */
export type OutcomeScatterGuide = Readonly<{ id: string; value: number; label: string }>;

/** A supplied rate through the origin: the y each unit of x stands for (a median the caller computed); never derived here. */
export type OutcomeScatterRate = Readonly<{ yPerX: number; label: string }>;

export type OutcomeScatterProps = Readonly<{
  theme: HappierUiTheme;
  label: string;
  points: readonly OutcomeScatterPoint[];
  xLabel: string;
  yLabel: string;
  xGuides?: readonly OutcomeScatterGuide[];
  /** One dashed line at a constant rate, named in the legend (lab d2work "your median $ per line"). */
  rate?: OutcomeScatterRate;
  /** Supplied y readings drawn as gridlines, each named beside the plot. */
  yTicks?: readonly Readonly<{ value: number; label: string }>[];
  /** Supplied x readings in place of the domain's two ends, each named under its place on the axis. */
  xTicks?: readonly Readonly<{ value: number; label: string }>[];
  /** What each supplied point colour stands for; the caller owns the grouping and its words. */
  legend?: readonly Readonly<{ id: string; label: string; color: string }>[];
  /** The x domain's own exact wording (money); it replaces the generic number on the axis, rows and guides. */
  formatX?: (value: number) => string;
  /**
   * The y value's own wording with its unit ("0 merged"), for the value rows, a point's datum and the readout; the
   * value then reads aloud by itself, without the y heading. Absent: the generic number beside the y heading.
   */
  formatY?: (value: number) => string;
  xDomain?: readonly [number, number];
  yDomain?: readonly [number, number];
  basis?: string;
  unknownLabel?: string;
  /** The header of the points' annotation column in the exact values. */
  annotationLabel?: string;
  /** The Details control's words, closed and open; the exact values wait behind it while the plot is drawn. */
  valuesLabel?: string;
  valuesCollapseLabel?: string;
  size?: 'inline' | 'tile' | 'full';
  geometry?: Readonly<{ width: number; height: number }>;
  testID?: string;
}>;

type ScatterVertex = Readonly<{ point: OutcomeScatterPoint; x: number; y: number }>;
type ScatterTarget = Readonly<{ vertex: ScatterVertex; centerX: number; centerY: number; hitBounds: ChartMarkBounds }>;
type ScatterHit = Readonly<{ hit: ChartPlotHit; hitBounds: ChartMarkBounds; selectable: boolean }>;

function findIsolatedScatterTargets(
  targets: readonly ScatterTarget[], target: number,
): ReadonlySet<ScatterTarget> {
  const cells = new Map<string, ScatterTarget[]>();
  const cellKey = (column: number, row: number) => `${column}:${row}`;
  const columnOf = (entry: ScatterTarget) => Math.floor(entry.hitBounds.x / target);
  const rowOf = (entry: ScatterTarget) => Math.floor(entry.hitBounds.y / target);
  for (const entry of targets) {
    const key = cellKey(columnOf(entry), rowOf(entry));
    const cell = cells.get(key);
    if (cell) cell.push(entry);
    else cells.set(key, [entry]);
  }
  const isolated = new Set<ScatterTarget>();
  // Marks in one cell overlap. Only singleton cells need checks against their eight neighbors.
  for (const cell of cells.values()) {
    if (cell.length !== 1) continue;
    const entry = cell[0]!;
    const column = columnOf(entry);
    const row = rowOf(entry);
    let overlaps = false;
    for (let dx = -1; dx <= 1 && !overlaps; dx++) {
      for (let dy = -1; dy <= 1 && !overlaps; dy++) {
        if (dx === 0 && dy === 0) continue;
        const neighbors = cells.get(cellKey(column + dx, row + dy));
        overlaps = neighbors?.some(other => Math.abs(other.hitBounds.x - entry.hitBounds.x) < target
          && Math.abs(other.hitBounds.y - entry.hitBounds.y) < target) ?? false;
      }
    }
    if (!overlaps) isolated.add(entry);
  }
  return isolated;
}

export function OutcomeScatter(props: OutcomeScatterProps) {
  const text = useHappierDataTextStyles(props.theme);
  const nativeTarget = useHappierNativeMinimumInteractiveTargetSize();
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [valuesExpanded, setValuesExpanded] = useState(false);
  const localization = useOptionalHappierUiLocalization();
  const valuesLabel = props.valuesLabel ?? localization?.translate('happier.plugin-ui.state.details', 'Details') ?? 'Details';
  const collapseLabel = props.valuesCollapseLabel ?? (props.valuesLabel === undefined
    ? localization?.translate('happier.plugin-ui.state.collapseDetails', 'Collapse') ?? 'Collapse' : valuesLabel);
  const unknown = props.unknownLabel ?? 'Unknown';
  const format = useCallback((value: number | null) => value !== null && Number.isFinite(value) ? formatHappierDataValue(value, text.locale) : unknown,
    [text.locale, unknown]);
  const formatX = useCallback((value: number | null) => value !== null && Number.isFinite(value) && props.formatX ? props.formatX(value) : format(value),
    [format, props.formatX]);
  // A y wording that carries its unit stands alone, aloud and in the readout; otherwise the y heading names the number.
  const formatY = useCallback((value: number | null) => value !== null && Number.isFinite(value) && props.formatY ? props.formatY(value) : format(value),
    [format, props.formatY]);
  const readY = useCallback((value: number | null) => value !== null && Number.isFinite(value) && props.formatY ? props.formatY(value) : `${props.yLabel}: ${format(value)}`,
    [format, props.formatY, props.yLabel]);
  const exactX = useCallback((value: number | null) => {
    const visible = formatX(value);
    const exact = format(value);
    return visible.includes(exact) ? visible : `${visible} (${exact})`;
  }, [format, formatX]);
  // A bare amount speaks the caption's basis once, in the x name its readings are built from (review J-B51).
  const spokenX = props.basis ? `${props.xLabel}, ${props.basis}` : props.xLabel;
  const datumOf = useCallback((point: OutcomeScatterPoint) => ({ label: point.label,
    value: `${spokenX}: ${exactX(point.x)} · ${readY(point.y)}`, subtitle: point.annotation, color: point.color }),
  [exactX, readY, spokenX]);
  const describe = useCallback((point: OutcomeScatterPoint) => [point.label, `${props.xLabel}: ${formatX(point.x)}`, readY(point.y),
    point.annotation, props.basis].filter(Boolean).join(', '), [formatX, props.basis, props.xLabel, readY]);
  // The separation a point's hit area needs; it decides which marks are isolated enough to select.
  const target = nativeTarget ?? HAPPIER_DEFAULT_MINIMUM_INTERACTIVE_TARGET_SIZE;
  // A selectable point draws a small ring around its mark; its hit area reaches the target invisibly, so the
  // plot keeps only the ring's margin rather than a finger's (DESIGN.md → touch targets are hit areas).
  const ring = HAPPIER_DATA_METRICS.lineStrokePx * 8;
  const captionLine = text.drawn.caption.lineHeight;
  const radius = HAPPIER_DATA_METRICS.lineStrokePx * 2;
  const hasGeometry = props.geometry !== undefined;
  const geometryHeight = props.geometry?.height;
  const width = props.geometry?.width ?? measuredWidth;
  // Marks are children of the bordered view after its horizontal ring margins, never of the outer measured view.
  // Keep SVG percentages until onLayout supplies this inner width: the prior View marks were visible in that frame.
  // The y readings stand in their own column before the plot, sized before layout so the plot never moves for them.
  const yTickWidth = props.yTicks?.length ? Math.ceil(props.yTicks.reduce((longest, tick) => Math.max(longest, tick.label.length), 0)
    * text.drawn.caption.fontSize * HAPPIER_DATA_METRICS.averageCharacterEm) + HAPPIER_DATA_METRICS.axisGapPx : 0;
  const plotWidth = width === null ? null : width - ring - yTickWidth;
  const layout = useMemo(() => {
    const complete = props.points.filter((point) => point.x !== null && point.y !== null && Number.isFinite(point.x) && Number.isFinite(point.y));
    const xDomain = props.xDomain ?? finiteDomain(complete.map((point) => point.x));
    const yDomain = props.yDomain ?? finiteDomain(complete.map((point) => point.y));
    const plotHeight = !hasGeometry ? HAPPIER_DATA_METRICS.plotHeightPx * 2
      : geometryHeight! - captionLine * 3 - ring - HAPPIER_DATA_METRICS.axisGapPx;
    const showPlot = (props.size ?? 'full') === 'full' && xDomain !== null && yDomain !== null
      && resolveHappierDataDomainFraction(xDomain[0], ...xDomain) !== null && resolveHappierDataDomainFraction(yDomain[0], ...yDomain) !== null
      && Number.isFinite(plotHeight) && plotHeight > target && (width === null || Number.isFinite(width) && width >= target * 2);
    const vertices = complete.flatMap((point) => {
      if (xDomain === null || yDomain === null) return [];
      const x = resolveHappierDataDomainFraction(point.x, ...xDomain);
      const y = resolveHappierDataDomainFraction(point.y, ...yDomain);
      return x === null || y === null ? [] : [{ point, x, y: 1 - y }];
    });
    const targets: readonly ScatterTarget[] = plotWidth === null ? [] : vertices.map(vertex => {
      const centerX = vertex.x * plotWidth;
      const centerY = vertex.y * plotHeight;
      // Shift the full target into the plot at an axis, while leaving its ink at the data point.
      const hitBounds = { x: Math.min(Math.max(0, centerX - target / 2), plotWidth - target),
        y: Math.min(Math.max(0, centerY - target / 2), plotHeight - target), width: target, height: target };
      return { vertex, centerX, centerY, hitBounds };
    });
    const isolated = showPlot ? findIsolatedScatterTargets(targets, target) : null;
    const vertexById = new Map(vertices.map((vertex) => [vertex.point.id, vertex]));
    const pointById = new Map(props.points.map((point) => [point.id, point]));
    const hits: readonly ScatterHit[] = targets.map(entry => {
      const { vertex, centerX, centerY, hitBounds } = entry;
      const bounds = { x: centerX - radius, y: centerY - radius, width: radius * 2, height: radius * 2 };
      const selectable = isolated?.has(entry) ?? false;
      return {
        hit: { key: vertex.point.id, bounds, datum: { ...datumOf(vertex.point), accessibilityLabel: describe(vertex.point),
          placement: selectable ? 'bottom' : 'top' },
          testID: props.testID ? `${props.testID}-datum-${vertex.point.id}` : undefined },
        hitBounds,
        selectable,
      };
    });
    const selectableHits = hits.filter((entry) => entry.selectable).map((entry) => entry.hit);
    // Native previously exposed no non-isolated point control; Values owns those exact readings. A web host retains
    // its mouse-only dense inspection through the one plot target.
    const interactionHits = nativeTarget === undefined ? hits : hits.filter((entry) => entry.selectable);
    return { interactionHits, labelledVertices: vertices.filter((vertex) => vertex.point.labelled), plotHeight, pointById,
      selectableHits, selectableIndexByKey: new Map(selectableHits.map((hit, index) => [hit.key, index])),
      selectableKeys: new Set(selectableHits.map((hit) => hit.key)), showPlot, vertexById, vertices, xDomain, yDomain };
  }, [captionLine, datumOf, describe, geometryHeight, hasGeometry, plotWidth, props.points, props.size, props.testID, props.xDomain, props.yDomain,
    nativeTarget, radius, ring, target, width]);
  const labels = useMemo(() => layout.labelledVertices.flatMap((vertex) => {
    const before = vertex.x > 0.5;
    const centerY = vertex.y * layout.plotHeight;
    const offsets = [-captionLine / 2, -captionLine - radius * 2, radius * 2];
    // Use the entire name column as the collision region, including long names that fill the line.
    const beside = layout.vertices.filter((other) => other !== vertex && (before ? other.x < vertex.x : other.x > vertex.x));
    const offset = offsets.find((candidate) => {
      const top = centerY + candidate;
      return top >= 0 && top + captionLine <= layout.plotHeight && !beside.some((other) => {
        const y = other.y * layout.plotHeight;
        return y + radius > top && y - radius < top + captionLine;
      });
    });
    // Exact values and the point itself retain the name even when dense ink leaves no clear label line.
    return offset === undefined ? [] : [{ vertex, before, offset }];
  }), [captionLine, layout.labelledVertices, layout.plotHeight, layout.vertices, radius]);
  const guides = useMemo(() => (props.xGuides ?? []).filter((guide) => Number.isFinite(guide.value)), [props.xGuides]);
  // Where the rate's line enters and leaves the plot, in fractions of it.
  const rateLine = useMemo(() => {
    const rate = props.rate;
    if (!rate || !Number.isFinite(rate.yPerX) || rate.yPerX <= 0 || !layout.xDomain || !layout.yDomain) return null;
    const [x0, x1] = layout.xDomain;
    const [y0, y1] = layout.yDomain;
    const from = Math.max(x0, y0 / rate.yPerX);
    const to = Math.min(x1, y1 / rate.yPerX);
    if (!(to > from) || !(x1 > x0) || !(y1 > y0)) return null;
    const at = (x: number) => ({ x: (x - x0) / (x1 - x0), y: 1 - (x * rate.yPerX - y0) / (y1 - y0) });
    return { from: at(from), to: at(to) };
  }, [layout.xDomain, layout.yDomain, props.rate]);
  const hitAt = useCallback((x: number, y: number): ChartPlotHit | undefined => {
    for (let index = layout.interactionHits.length - 1; index >= 0; index--) {
      const entry = layout.interactionHits[index]!;
      if (chartBoundsContain(entry.hit.bounds, x, y)) return entry.hit;
    }
    for (let index = layout.interactionHits.length - 1; index >= 0; index--) {
      const entry = layout.interactionHits[index]!;
      if (entry.selectable && chartBoundsContain(entry.hitBounds, x, y)) return entry.hit;
    }
    return undefined;
  }, [layout.interactionHits]);
  const selectedIndex = selectedId === null ? -1 : layout.selectableIndexByKey.get(selectedId) ?? -1;
  const keyboardHit = layout.selectableHits[selectedIndex >= 0 ? selectedIndex : 0];
  const hasSelectableHits = layout.selectableHits.length > 0;
  const selectHit = useCallback((key: string) => {
    if (layout.selectableKeys.has(key)) setSelectedId(key);
  }, [layout.selectableKeys]);
  const moveKeyboardHit = useCallback((key: string) => {
    if (!keyboardHit) return false;
    const index = selectedIndex >= 0 ? selectedIndex : 0;
    const navigationKey = key === 'increment' ? 'ArrowRight' : key === 'decrement' ? 'ArrowLeft' : key;
    const nextIndex = resolveChartColumnKey(navigationKey, index, layout.selectableHits.length);
    if (nextIndex === null || nextIndex === index) return false;
    setSelectedId(layout.selectableHits[nextIndex]!.key);
    return true;
  }, [keyboardHit, layout.selectableHits, selectedIndex]);
  const selected = selectedId === null ? undefined : layout.pointById.get(selectedId);
  const selectedVertex = selectedId === null ? undefined : layout.vertexById.get(selectedId);
  const xDomain = layout.xDomain;
  const yDomain = layout.yDomain;
  const dots = useMemo(() => <View pointerEvents="none" style={{ position: 'absolute', left: -radius, right: -radius, top: -radius }}>
    <Svg width={plotWidth === null ? '100%' : plotWidth + 2 * radius} height={layout.plotHeight + 2 * radius}>
      {rateLine && plotWidth !== null ? <Line testID={props.testID ? `${props.testID}-rate` : undefined}
        x1={radius + rateLine.from.x * plotWidth} y1={radius + rateLine.from.y * layout.plotHeight}
        x2={radius + rateLine.to.x * plotWidth} y2={radius + rateLine.to.y * layout.plotHeight}
        stroke={props.theme.colors.mutedText} strokeWidth={1} strokeDasharray="2 4" /> : null}
      {layout.vertices.map((vertex) => <Circle key={vertex.point.id} testID={props.testID ? `${props.testID}-point-${vertex.point.id}` : undefined}
        cx={plotWidth === null ? `${vertex.x * 100}%` : radius + vertex.x * plotWidth}
        // The extra viewport margin keeps axis dots whole. Before layout, percentages include both margins.
        transform={plotWidth === null ? `translate(${radius * (1 - 2 * vertex.x)} 0)` : undefined}
        cy={radius + vertex.y * layout.plotHeight} r={radius} fill={vertex.point.color ?? props.theme.colors.info} />)}
    </Svg>
  </View>, [layout.plotHeight, layout.vertices, plotWidth, props.testID, props.theme.colors.info, props.theme.colors.mutedText, radius, rateLine]);

  return <View testID={props.testID} onLayout={(event: HappierLayoutChangeEvent) => setMeasuredWidth(event.nativeEvent.layout.width)}
    style={{ gap: HAPPIER_DATA_METRICS.blockGapPx }}>
    {props.basis ? <HappierText style={text.caption}>{props.basis}</HappierText> : null}
    {layout.showPlot && xDomain && yDomain ? <View testID={props.testID ? `${props.testID}-plot` : undefined}>
      <HappierText style={text.caption}>{props.yLabel}</HappierText>
      <View style={{ height: layout.plotHeight, marginHorizontal: ring / 2, marginVertical: ring / 2, ...(yTickWidth ? { marginLeft: ring / 2 + yTickWidth } : {}),
        borderBottomWidth: 1, ...(yTickWidth ? {} : { borderLeftWidth: 1 }), borderColor: props.theme.colors.divider }}>
        {(props.yTicks ?? []).map((tick) => {
          const at = resolveHappierDataDomainFraction(tick.value, ...yDomain);
          return at === null ? null : <View key={tick.value} aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none"
            testID={props.testID ? `${props.testID}-tick-${tick.value}` : undefined}
            style={{ position: 'absolute', left: -yTickWidth, right: 0, top: `${(1 - at) * 100}%`, height: 0 }}>
            {at === 0 ? null : <View style={{ position: 'absolute', left: yTickWidth, right: 0, borderTopWidth: 1, borderColor: props.theme.colors.divider }} />}
            <HappierText numberOfLines={1} tabularNumbers style={{ ...text.caption, position: 'absolute', left: 0, top: -captionLine / 2 }}>{tick.label}</HappierText>
          </View>;
        })}
        {guides.map((guide) => {
          const at = resolveHappierDataDomainFraction(guide.value, ...xDomain);
          return at === null ? null : <View key={guide.id} aria-hidden importantForAccessibility="no-hide-descendants"
            testID={props.testID ? `${props.testID}-guide-${guide.id}` : undefined}
            style={{ position: 'absolute', left: `${at * 100}%`, top: 0, bottom: 0, borderLeftWidth: 1, borderStyle: 'dashed',
              borderColor: props.theme.colors.mutedText }} />;
        })}
        {dots}
        {labels.map(({ vertex, before, offset }) => {
          return <View key={`label-${vertex.point.id}`} aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none"
            style={{ position: 'absolute', top: `${vertex.y * 100}%`, transform: [{ translateY: offset }],
              ...(before ? { left: 0, right: `${(1 - vertex.x) * 100}%`, paddingRight: radius * 2 }
                : { left: `${vertex.x * 100}%`, right: 0, paddingLeft: radius * 2 }) }}>
            <HappierText testID={props.testID ? `${props.testID}-label-${vertex.point.id}` : undefined} numberOfLines={1}
              style={{ ...text.caption, color: props.theme.colors.secondaryText, textAlign: before ? 'right' : 'left' }}>{vertex.point.label}</HappierText>
          </View>;
        })}
        {selectedVertex && plotWidth !== null ? <View testID={props.testID ? `${props.testID}-selected-${selectedVertex.point.id}` : undefined}
          pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants"
          style={{ position: 'absolute', left: selectedVertex.x * plotWidth - ring / 2, top: selectedVertex.y * layout.plotHeight - ring / 2,
            width: ring, height: ring, borderRadius: ring / 2, borderWidth: 1, borderColor: props.theme.colors.text }} /> : null}
        {plotWidth !== null && layout.interactionHits.length > 0 ? <ChartPlotHitTarget width={plotWidth} height={layout.plotHeight}
          testID={props.testID ? `${props.testID}-plot-target` : undefined} hitAt={hitAt} onSelect={hasSelectableHits ? selectHit : undefined}
          keyboard={keyboardHit ? { hit: { ...keyboardHit, testID: props.testID ? `${props.testID}-select` : undefined }, move: moveKeyboardHit,
            selected: selectedId === keyboardHit.key, nativeAdjustable: nativeTarget !== undefined } : undefined} /> : null}
      </View>
      {props.xTicks?.length ? <View aria-hidden importantForAccessibility="no-hide-descendants"
        style={{ height: captionLine, marginLeft: ring / 2 + yTickWidth, marginRight: ring / 2 }}>
        {props.xTicks.map((tick) => {
          const at = resolveHappierDataDomainFraction(tick.value, ...xDomain);
          // A box of one column width around the reading's place; the two ends stay inside the plot.
          return at === null ? null : <View key={tick.value} style={{ position: 'absolute', top: 0,
            ...(at === 0 ? { left: 0 } : at === 1 ? { right: 0 } : { left: `${(at - 0.125) * 100}%`, width: '25%' }) }}>
            <HappierText testID={props.testID ? `${props.testID}-x-tick-${tick.value}` : undefined} numberOfLines={1} tabularNumbers
              style={{ ...text.caption, textAlign: at === 0 ? 'left' : at === 1 ? 'right' : 'center' }}>{tick.label}</HappierText>
          </View>;
        })}
      </View> : <View aria-hidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row', justifyContent: 'space-between', paddingLeft: yTickWidth }}>
        <HappierText style={{ ...text.caption, flexShrink: 1 }} numberOfLines={1} tabularNumbers>{formatX(xDomain[0])}</HappierText>
        <HappierText style={{ ...text.caption, flexShrink: 1, textAlign: 'right' }} numberOfLines={1} tabularNumbers>{formatX(xDomain[1])}</HappierText>
      </View>}
      <HappierText style={{ ...text.caption, paddingLeft: yTickWidth }}>{props.xLabel}</HappierText>
    </View> : null}
    {layout.showPlot && (props.legend?.length || rateLine) ? <View testID={props.testID ? `${props.testID}-legend` : undefined}
      style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: HAPPIER_DATA_METRICS.blockGapPx, rowGap: HAPPIER_DATA_METRICS.axisGapPx }}>
      {(props.legend ?? []).map((entry) => <View key={entry.id} style={{ flexDirection: 'row', alignItems: 'center', gap: HAPPIER_DATA_METRICS.axisGapPx }}>
        <View style={{ width: radius * 2, height: radius * 2, borderRadius: radius, backgroundColor: entry.color }} />
        <HappierText style={text.caption}>{entry.label}</HappierText>
      </View>)}
      {rateLine && props.rate ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: HAPPIER_DATA_METRICS.axisGapPx }}>
        <View style={{ width: HAPPIER_DATA_METRICS.barMaxWidthPx / 2, borderTopWidth: 1, borderStyle: 'dashed', borderColor: props.theme.colors.mutedText }} />
        <HappierText style={text.caption}>{props.rate.label}</HappierText>
      </View> : null}
    </View> : null}
    {guides.length > 0 ? <View testID={props.testID ? `${props.testID}-guides` : undefined}>
      {guides.map((guide) => <HappierText key={guide.id} style={text.caption} tabularNumbers>{`${guide.label}: ${formatX(guide.value)}`}</HappierText>)}
    </View> : null}
    {selected ? <HappierText testID={props.testID ? `${props.testID}-readout` : undefined} style={text.captionStrong}
      accessibilityLiveRegion="polite" tabularNumbers>{describe(selected)}</HappierText> : null}
    {/* The plot is the body: its value rows wait behind Details, as in StackedSeriesChart and IntervalTimeline, instead
        of listing every point again at rest; without a plot they are the body. Rows never drop a column (review J-B52), and
        every column is named, the annotation too (acceptance r227 #71: an unheaded column read as a stray number). */}
    {layout.showPlot ? <HappierDataValuesToggle theme={props.theme} testID={props.testID ? `${props.testID}-values-toggle` : undefined}
      label={valuesExpanded ? collapseLabel : valuesLabel} expanded={valuesExpanded}
      accessibilityLabel={`${props.label} · ${valuesExpanded ? collapseLabel : valuesLabel}`}
      onPress={() => setValuesExpanded((value) => !value)} style={{ alignSelf: 'flex-end' }} /> : null}
    {layout.showPlot && !valuesExpanded ? null : <HappierDataRows theme={props.theme} label={props.label} testID={props.testID ? `${props.testID}-values` : undefined}
      density={props.size === 'inline' || props.size === 'tile' ? 'compact' : 'comfortable'}
      rowIds={props.points.map((point) => point.id)}
      columns={[{ label: props.label }, { label: spokenX }, { label: props.formatY ? '' : props.yLabel },
        { label: props.points.some((point) => point.annotation) ? props.annotationLabel ?? valuesLabel : '' }]}
      renderRow={(_row, visual, index) => {
        const point = props.points[index]!;
        return formatX(point.x).includes(format(point.x)) ? visual
          : <ChartDatum datum={datumOf(point)} testID={props.testID ? `${props.testID}-row-datum-${point.id}` : undefined}>{visual}</ChartDatum>;
      }}
      rows={props.points.map((point) => [point.label, formatX(point.x), formatY(point.y), ...(point.annotation ? [point.annotation] : [])])} />}
  </View>;
}
