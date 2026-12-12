import { Circle, G, Path, Rect } from 'react-native-svg';
import { ChartDrawing, ChartPlotHitTarget, chartBoundsContain, type ChartPlotHit } from '../../data/ChartDatum.js';
import { formatHappierDataExactShare, formatHappierDataExactValue, formatHappierDataValue, formatHappierDataValueWithPrecision } from '../../data/dataModel.js';
import { HappierText } from '../../text/Text.js';
import { HAPPIER_DATA_METRICS } from '../../data/dataMetrics.js';

import {
  UsageDecorativeSvg as Svg,
  UsageChartColumn, UsageChartValues, createUsageSmoothProgress, resolveUsageChartInk, usageChartMix, usageChartRound as r1, usageSmoothPath,
  useUsageChartSvgText, useUsageChartWidth, type UsageChartBaseProps, type UsageChartValuesLabels,
} from './chartKit.js';

/** A typical week's hours, Monday first: an amount privately, an ordinal level (0–4) publicly. Null = not known. */
export type UsageWeekHourModel = Readonly<{
  encoding: 'amount' | 'ordinal';
  /** Seven rows (Mon…Sun) of 24 hourly values. */
  grid: readonly (readonly (number | null)[])[];
  /** Cells that contribute to the drawing but cannot receive its peak label. */
  peakIneligibleCells?: readonly (readonly [weekday: number, hour: number])[];
}>;

export type UsageWeekTideLabels = Readonly<{
  weekdays: readonly [string, string, string, string, string, string, string];
  /** "06:00". */
  clock: (hour: number) => string;
  /** "Wed 12:00 · 30 started", or "busiest hour" on an ordinal model. */
  peak: (weekday: number, hour: number, value: number) => string;
  values: UsageChartValuesLabels & Readonly<{ weekdayColumn: string; formatValue: (value: number) => string; levelNames: readonly string[] }>;
}>;

/**
 * Week tide (Rhythm · Style Week tide): a ridgeline per weekday through its 24 hours, any metric; the peak hour is
 * named. Ordinal (public) models draw punch levels only, never an amount.
 */
export function UsageWeekTide(props: UsageChartBaseProps & Readonly<{ model: UsageWeekHourModel; labels: UsageWeekTideLabels }>) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const unknown = formatHappierDataValue(null, undefined, props.labels.values.unknownLabel);
  const svgText = useUsageChartSvgText(props.theme);
  const grid = props.model.grid;
  const height = 186;
  const max = Math.max(0, ...grid.flat().filter((value): value is number => value !== null)) || 1;
  const ineligible = props.model.peakIneligibleCells
    ? new Set(props.model.peakIneligibleCells.map(([weekday, hour]) => weekday * 24 + hour)) : undefined;
  let peak = { value: -1, row: 0, hour: 0 };
  grid.forEach((row, rowIndex) => row.forEach((value, hour) => {
    if (value !== null && value > peak.value && !ineligible?.has(rowIndex * 24 + hour)) peak = { value, row: rowIndex, hour };
  }));
  const axis = 34;
  const plot = width === null ? 0 : width - axis - 4;
  const rowHeight = (height - 26) / 8.4;
  const drawing = grid.map((row, rowIndex) => {
    const base = 8 + rowHeight * 2.2 + rowIndex * rowHeight;
    const points = row.map((value, hour) => [axis + (hour / 23) * plot, base - Math.pow((value ?? 0) / max, 0.9) * rowHeight * 2.2] as const);
    const curve = usageSmoothPath(points);
    return { base, points, curve, area: `${curve}L${r1(axis + plot)},${r1(base)}L${axis},${r1(base)}Z` };
  });
  const peakText = peak.value > 0 ? props.labels.peak(peak.row, peak.hour, peak.value) : null;
  // The peak is named beside its dot at every width, on the side its label fits between the weekday names and the
  // drawing's right edge (72B N8, 89b N8). It keeps the lab's place just above the dot when no drawn line passes through
  // the label, else the nearest baseline, down to the dot's middle or up half a line, where none does: neither a ridge
  // (USAGE-ACCEPT 1121 #17; 78 N13, Monday's afternoon under "Wed 11:00") nor an empty weekday's resting line (89b N8,
  // Monday's line through "Thu 19:00"). A label with no clear place beside its dot reads as one line above the drawing,
  // over its hour.
  const px = axis + (peak.hour / 23) * plot;
  const fontPx = svgText.styles.body.fontSize ?? svgText.fontSize;
  const peakTextWidth = (peakText?.length ?? 0) * fontPx * HAPPIER_DATA_METRICS.averageCharacterEm;
  const peakY = 8 + rowHeight * 2.2 + peak.row * rowHeight - Math.pow(Math.max(0, peak.value) / max, 0.9) * rowHeight * 2.2;
  // The label's box is [baseline - fontPx, baseline + 2]. It stays inside the drawing, above the hour labels.
  const lowestBaseline = height - 3 - fontPx - 4;
  const half = Math.ceil(fontPx / 2);
  const baselines = [0, ...Array.from({ length: half + 5 }, (_, index) => index + 1).flatMap((step) => step <= half ? [step, -step] : [step])]
    .map((step) => peakY - 5 + step).filter((y) => y >= fontPx + 1 && y <= lowestBaseline);
  // Each lane's drawn curve rises or falls monotonically between two hours, so over the part of an hour the box spans
  // it covers exactly the heights at that part's two ends.
  const smoothProgress = createUsageSmoothProgress();
  const crossesLine = (from: number, to: number, baseline: number) => drawing.some(({ points }) => points.some((point, hour) => {
    const next = points[hour + 1];
    if (!next) return false;
    const left = Math.max(point[0], from), right = Math.min(next[0], to);
    if (left > right) return false;
    const at = (x: number) => point[1] + (next[1] - point[1]) * smoothProgress(next[0] === point[0] ? 0 : (x - point[0]) / (next[0] - point[0]));
    return Math.min(at(left), at(right)) <= baseline + 2 && Math.max(at(left), at(right)) >= baseline - fontPx;
  }));
  const sides = width === null || !peakText ? [] : [
    ...(px + 7 + peakTextWidth <= width ? ['start' as const] : []),
    ...(px - 7 - peakTextWidth >= axis ? ['end' as const] : []),
  ];
  const placement = sides.flatMap((side) => {
    const [from, to] = side === 'start' ? [px + 7, px + 7 + peakTextWidth] : [px - 7 - peakTextWidth, px - 7];
    const baseline = baselines.find((y) => !crossesLine(from, to, y));
    return baseline === undefined ? [] : [{ side, baseline }];
  })[0] ?? null;
  const peakAbove = width !== null && peakText !== null && placement === null;
  // Said above the drawing, the label still stands over its own hour (72B N8: a top-left line read as a caption, not as
  // the peak's name), kept inside the drawing's width.
  const aboveTextWidth = (peakText?.length ?? 0) * (svgText.styles.caption.fontSize ?? fontPx) * HAPPIER_DATA_METRICS.averageCharacterEm;
  const aboveLeft = width === null ? 0 : Math.round(Math.max(0, Math.min(width - aboveTextWidth, px - aboveTextWidth / 2)));
  const columns = Array.from({ length: 24 }, (_, hour) => props.labels.clock(hour));
  return <UsageChartColumn testID={props.testID} onLayout={onLayout}>
    {peakAbove && peakText ? <HappierText testID={props.testID ? `${props.testID}-peak` : undefined}
      style={{ ...svgText.styles.caption, color: props.theme.colors.text, marginLeft: aboveLeft }}>{peakText}</HappierText> : null}
    <ChartDrawing style={{ height }} accessibilityLabel={props.label}>
      {width !== null ? <Svg width={width} height={height}>
        {(() => {
          const shapes = drawing.map(({ base, curve, area }, rowIndex) => {
            return <G key={rowIndex}>
              <Path d={area} fill={props.paint.paper} />
              <Path d={area} fill={props.paint.accent} fillOpacity={0.05 + rowIndex * 0.012} />
              <Path d={curve} fill="none" stroke={props.paint.accent} strokeOpacity={0.85} strokeWidth={1.2} />
              {svgText.draw({ x: 0, y: base - 1, text: props.labels.weekdays[rowIndex] ?? '' })}
            </G>;
          });
          // A peak on the top ridge sits near the drawing's edge: its label's baseline stays a line below the top, so
          // the label is never clipped; it still sits beside the dot (R135 N4).
          return [...shapes,
            peak.value > 0 ? <Circle key="peak" cx={r1(px)} cy={r1(peakY)} r={3} fill={props.paint.accent} /> : null,
            peakText && placement ? svgText.draw({ x: placement.side === 'end' ? px - 7 : px + 7, y: placement.baseline, anchor: placement.side, tone: 'text', size: 'body', halo: props.paint.paper,
              text: peakText }, 'peak-label') : null,
            // Four even ticks, as the lab draws them: a fifth "24:00" sat at hour 23's place, end-anchored, half a step
            // from "18:00" (C93-11).
            ...[0, 6, 12, 18].map((hour) => svgText.draw({ x: axis + (hour / 23) * plot, y: height - 3,
              anchor: 'start', text: props.labels.clock(hour) }, `t${hour}`)),
          ];
        })()}
      </Svg> : null}
      {width !== null && plot > 0 ? <ChartPlotHitTarget width={width} height={height} testID={props.testID ? `${props.testID}.plot` : undefined}
        hitAt={(pointerX, pointerY): ChartPlotHit | undefined => {
          const progress = (pointerX - axis) / plot * 23;
          const hour = Math.round(progress);
          const segment = Math.floor(progress);
          // Ridges overlap. Inspect the mark in the same order the drawing paints them.
          for (let rowIndex = drawing.length - 1; rowIndex >= 0; rowIndex--) {
            const { base, points } = drawing[rowIndex]!;
            const point = points[hour];
            if (!point) continue;
            const [x, y] = point;
            const dot = { x: x - Math.min(5, plot / 46), y: y - 5, width: Math.min(10, plot / 23), height: 10 };
            const onDot = chartBoundsContain(dot, pointerX, pointerY);
            const left = Math.max(axis, x - plot / 46);
            const right = Math.min(axis + plot, x + plot / 46);
            if (!onDot) {
              if (pointerX < left || pointerX >= right || pointerY > r1(base)) continue;
              const from = points[segment]!;
              const to = points[segment + 1];
              // A partial ridge closes from its last sample to the far baseline.
              const curveProgress = to ? smoothProgress(progress - segment) : (pointerX - from[0]) / (axis + plot - from[0] || 1);
              const edge = r1(from[1]) + (r1(to?.[1] ?? base) - r1(from[1])) * curveProgress;
              if (pointerY < edge) continue;
            }
            return { key: `${rowIndex}-${hour}`, bounds: onDot ? dot : { x: left, y: 0, width: right - left, height },
              get datum(): ChartPlotHit['datum'] {
                const value = grid[rowIndex]![hour] ?? null;
                return { keyboard: false, placement: onDot ? 'top' : 'bottom', label: `${props.label} · ${props.labels.weekdays[rowIndex] ?? ''} · ${props.labels.clock(hour)}`,
                  value: value === null ? unknown : props.model.encoding === 'ordinal'
                    ? props.labels.values.levelNames[value] ?? unknown : props.labels.values.formatValue(value), color: props.paint.accent };
              } };
          }
          return undefined;
        }} /> : null}
    </ChartDrawing>
    <UsageChartValues theme={props.theme} label={props.label} labels={props.labels.values} testID={props.testID}
      hasRows={grid.length > 0}
      table={() => ({ columns: [{ label: props.labels.values.weekdayColumn }, ...columns.map((label) => ({ label, priority: 'secondary' as const }))],
        rows: grid.map((row, index) => [props.labels.weekdays[index] ?? '', ...row.map((value) => value === null ? unknown
          : props.model.encoding === 'ordinal' ? props.labels.values.levelNames[value] ?? '' : formatHappierDataValueWithPrecision(formatHappierDataExactValue(value), props.labels.values.formatValue(value)))] as const) })} />
  </UsageChartColumn>;
}

export type UsageDaylightModel = Readonly<{
  encoding: 'amount' | 'ordinal';
  /** 24 hourly values of the typical day; null = not known. */
  hours: readonly (number | null)[];
  /** Hours that contribute to the drawing but cannot be named as the peak. */
  peakIneligibleHours?: readonly number[];
  /** The owner's Night shift window, only when its share may be shown; `share` is that window's share of the measure. */
  night: Readonly<{ fromHour: number; toHour: number; share: number | null }> | null;
}>;

export type UsageDaylightLabels = Readonly<{
  clock: (hour: number) => string;
  /** "Night · 23:00–07:00 · 30%". */
  night: (fromHour: number, toHour: number, share: number | null) => string;
  /** `peakHour` is null when no hour is known: the caption never names a busiest hour it was not given. */
  caption: (peakHour: number | null, nightShare: number | null) => string;
  values: UsageChartValuesLabels & Readonly<{ hourColumn: string; valueColumn: string; formatValue: (value: number) => string; levelNames: readonly string[] }>;
}>;

/**
 * Daylight (Rhythm · Style Daylight): the typical day as 24 columns of dots in the one Usage accent, taller is busier;
 * the owner's Night shift window is a quiet wash. Ordinal (public) models draw levels only.
 */
export function UsageDaylight(props: UsageChartBaseProps & Readonly<{ model: UsageDaylightModel; labels: UsageDaylightLabels }>) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const unknown = formatHappierDataValue(null, undefined, props.labels.values.unknownLabel);
  const ink = resolveUsageChartInk(props.theme, props.paint);
  const svgText = useUsageChartSvgText(props.theme);
  const hours = props.model.hours.map((value) => value ?? 0);
  const max = Math.max(0, ...hours) || 1;
  let peakHour: number | null = null;
  let peakValue = 0;
  props.model.hours.forEach((value, hour) => {
    if (value === null || value <= peakValue || props.model.peakIneligibleHours?.includes(hour)) return;
    peakValue = value;
    peakHour = hour;
  });
  const night = props.model.night;
  const inNight = (hour: number) => night !== null && (night.fromHour > night.toHour ? hour >= night.fromHour || hour < night.toHour : hour >= night.fromHour && hour < night.toHour);
  const small = width !== null && width < 420;
  const height = small ? 120 : 150;
  const steps = small ? 5 : 7;
  const nightInk = usageChartMix(props.paint.accent, props.paint.paper, 0.56);
  const nightLabel = width !== null && night ? (() => {
    const text = props.labels.night(night.fromHour, night.toHour, night.share);
    const half = text.length * (svgText.styles.body.fontSize ?? 13) * 0.7 / 2;
    const column = width / 24;
    const at = night.fromHour > night.toHour ? night.toHour / 2 * column : (night.fromHour + night.toHour) / 2 * column;
    return { text, half, x: Math.min(width - half, Math.max(half, at)) };
  })() : null;
  return <UsageChartColumn testID={props.testID} onLayout={onLayout}>
    <ChartDrawing style={{ height }} accessibilityLabel={props.label}>
      {width !== null ? <Svg width={width} height={height}>
        {(() => {
          const column = width / 24;
          const top = 22;
          const band = height - 18;
          const spacing = (band - top - 4) / steps;
          const radius = Math.min(4, column * 0.2, spacing * 0.36);
          const out = [];
          if (night) {
            const wash = usageChartMix(props.theme.colors.text, props.paint.paper, 0.04);
            const spans = night.fromHour > night.toHour ? [[0, night.toHour], [night.fromHour, 24]] : [[night.fromHour, night.toHour]];
            spans.forEach(([from, to], index) => out.push(<Rect key={`n${index}`} x={r1(from! * column)} y={top - 6} width={r1((to! - from!) * column)} height={r1(band - top + 8)} rx={6} fill={wash} />));
            // The window's label sits over its wash, kept wholly inside the plot (it is wider than an early-morning wash).
            out.push(svgText.draw({ x: nightLabel!.x, y: top - 10, anchor: 'middle', tone: 'secondary', size: 'body', text: nightLabel!.text }, 'night'));
          }
          hours.forEach((value, hour) => {
            const lit = Math.round((value / max) * steps);
            for (let step = 0; step < steps; step++) out.push(<Circle key={`d${hour}-${step}`} cx={r1(hour * column + column / 2)} cy={r1(band - 6 - step * spacing)} r={r1(radius)}
              fill={step < lit ? (inNight(hour) ? nightInk : props.paint.accent) : ink.track} />);
          });
          [0, 6, 12, 18].forEach((hour) => out.push(svgText.draw({ x: hour * column + 2, y: height - 3, text: props.labels.clock(hour) }, `t${hour}`)));
          out.push(svgText.draw({ x: width - 2, y: height - 3, anchor: 'end', text: props.labels.clock(24) }, 't24'));
          return out;
        })()}
      </Svg> : null}
      {width !== null && width > 0 ? <ChartPlotHitTarget width={width} height={height} testID={props.testID ? `${props.testID}.plot` : undefined}
        hitAt={(x, y): ChartPlotHit | undefined => {
          const column = width / 24;
          const hour = Math.floor(x / column);
          const bounds = { x: hour * column, y: 22, width: column, height: height - 40 };
          if (hour >= 0 && hour < props.model.hours.length && chartBoundsContain(bounds, x, y)) {
            return { key: String(hour), bounds, get datum(): ChartPlotHit['datum'] {
              const value = props.model.hours[hour] ?? null;
              return { keyboard: false, placement: 'top', label: `${props.label} · ${props.labels.clock(hour)}`,
                value: value === null ? unknown : props.model.encoding === 'ordinal'
                  ? props.labels.values.levelNames[value] ?? unknown : props.labels.values.formatValue(value),
                color: inNight(hour) ? nightInk : props.paint.accent };
            } };
          }
          if (!night || !nightLabel) return undefined;
          const nightBounds = { x: Math.max(0, nightLabel.x - nightLabel.half), y: 0, width: Math.min(width, nightLabel.half * 2), height: 22 };
          return chartBoundsContain(nightBounds, x, y) ? { key: 'night', bounds: nightBounds, get datum(): ChartPlotHit['datum'] {
            return { keyboard: false, placement: 'top', label: `${props.label} · ${nightLabel.text}`,
              value: night.share === null ? unknown : formatHappierDataExactShare(night.share), color: nightInk };
          } } : undefined;
        }} /> : null}
    </ChartDrawing>
    <UsageChartValues reading={props.labels.caption(peakHour, night?.share ?? null)} theme={props.theme} label={props.label} labels={props.labels.values} testID={props.testID}
      hasRows={props.model.hours.length > 0 || night !== null}
      table={() => {
        const rows = props.model.hours.map((value, hour) => [props.labels.clock(hour), value === null ? unknown
          : props.model.encoding === 'ordinal' ? props.labels.values.levelNames[value] ?? '' : formatHappierDataValueWithPrecision(formatHappierDataExactValue(value), props.labels.values.formatValue(value)), ...(night ? [''] : [])]);
        if (night) rows.push([props.labels.night(night.fromHour, night.toHour, night.share), '', night.share === null ? unknown : formatHappierDataExactShare(night.share)]);
        return { columns: [{ label: props.labels.values.hourColumn }, { label: props.labels.values.valueColumn }, ...(night ? [{ label: '%' }] : [])], rows };
      }} />
  </UsageChartColumn>;
}
