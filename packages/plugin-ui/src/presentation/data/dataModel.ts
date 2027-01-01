import { formatUsageSharePercent } from '@happier-dev/protocol/usage/usageFormatting';
import { resolveHappierCollectionTableColumns } from '../collection/collectionTable.js';
import { HAPPIER_CLOCK_TIME_FORMAT } from '../state/asOfTime.js';
import { createNumberFormatter } from './numberFormatter.js';

const MIN_EXACT_SHARE_DIGITS = 4;
const MAX_EXACT_SHARE_DIGITS = 15;
const formatInteger = createNumberFormatter({ maximumFractionDigits: 0 });
const formatDecimal = createNumberFormatter({ maximumSignificantDigits: MAX_EXACT_SHARE_DIGITS });
const formatMilliseconds = createNumberFormatter({
  style: 'unit', unit: 'millisecond', unitDisplay: 'short', maximumFractionDigits: 0,
});
const formatSeconds = createNumberFormatter({
  style: 'unit', unit: 'second', unitDisplay: 'short', minimumSignificantDigits: 3, maximumSignificantDigits: 3,
});
const formatCompactPercent = createNumberFormatter({ maximumFractionDigits: 2 });
const formatWholeShare = createNumberFormatter({ style: 'percent', maximumFractionDigits: 0 });
const exactPercentFormatters = Array.from({ length: MAX_EXACT_SHARE_DIGITS - MIN_EXACT_SHARE_DIGITS },
  (_, index) => createNumberFormatter({ maximumSignificantDigits: index + MIN_EXACT_SHARE_DIGITS }));

/**
 * The pure rules of the shared data presentation (lab `dashboards` DP/DPp): how a value reads, how a
 * proportion is drawn, which table columns a width keeps and what a chart says to assistive
 * technology. Pure, so the components, core's declarative host and a test read one answer.
 */

/** A displayed scalar, exactly as the typed data field produced it. */
export type HappierDataValue = string | number | boolean;

/** Lower drops first when a table is narrow; the first column (the name) never drops. */
export type HappierDataColumnPriority = 'primary' | 'secondary';

export type HappierDataColumn = Readonly<{
  label: string;
  priority?: HappierDataColumnPriority;
  /** A numeric column drawn as a share of its largest value (a funnel step, top errors). */
  proportion?: boolean;
  /**
   * In rows, the one value the rows are compared by (a route's mean time), drawn at the row's end in the
   * glance weight rather than in the quiet second line. In a table, a column of figures read on their trailing edge even
   * where one is said with words ("at least $16.00").
   */
  trailing?: boolean;
  /**
   * In a table, the column that draws each row's `rowTrails` (who worked on it: "Agents used", lab d2work) in place of
   * a text cell, so the marks line up instead of trailing the name. Its cells are what assistive technology reads (the
   * names); it is sized by its header. Rows keep the marks after the title and leave its cells out of the quiet line.
   */
  marks?: boolean;
  /** In a table, the column whose cells end in the row's `rowTags` state word ("#2471 Merged", lab d2work). */
  tag?: boolean;
  /**
   * In a table, how loud the column's cells are: `true` draws counts in the quiet ink behind the figures the rows are
   * about, `false` draws words as such a figure ("$60", lab d2work). Absent: numbers in the text ink, words quiet.
   */
  quiet?: boolean;
}>;

/**
 * A number in the reader's locale with grouping ("1,284"); strings and booleans as they are. Integers
 * retain every digit. Fractional readings keep the existing fifteen-significant-digit suppression of
 * binary accumulation noise ("0.30000000000000004" reads as "0.3").
 */
export function formatHappierDataValue(value: HappierDataValue | null, locale?: string, missingMeasurementText = '—'): string {
  if (value === null) return missingMeasurementText;
  if (typeof value !== 'number') return String(value);
  try {
    return (Number.isInteger(value) ? formatInteger : formatDecimal)(value, locale);
  } catch {
    return String(value);
  }
}

/**
 * A duration (a request, a span, a p95) in the reader's locale, the same everywhere it is read: whole milliseconds
 * under a second ("412 ms"), then seconds to three figures ("1.42 sec", "1.40 sec", "12.0 sec"), so a column of times
 * keeps one precision. The unit word is the locale's own short form.
 */
export function formatHappierDuration(ms: number, locale?: string): string {
  // A time that took any time never reads as none: a fast query's 0.2 ms reads "<1 ms", not "0 ms".
  if (ms > 0 && Math.round(ms) === 0) return `<${formatMilliseconds(1, locale)}`;
  // Rounded first, so 999.6 ms reads "1.00 sec" rather than "1,000 ms".
  if (Math.abs(Math.round(ms)) < 1000) {
    return formatMilliseconds(Math.round(ms), locale);
  }
  return formatSeconds(ms / 1000, locale);
}

/**
 * The closer reading beside a figure its formatter rounds: whole numbers in full, fractions to four decimals (four
 * significant digits below one), so a price reads "3.5268" and a fraction of a cent never reads as zero.
 */
export function formatHappierDataExactValue(value: HappierDataValue | null, locale?: string): string {
  return formatHappierDataValue(typeof value !== 'number' || !Number.isFinite(value) || Number.isInteger(value) ? value
    : Math.abs(value) >= 1 ? Number(value.toFixed(4)) : Number(value.toPrecision(4)), locale);
}

/** The caller's own wording leads; any precision it hides follows it. */
export function formatHappierDataValueWithPrecision(exact: string, formatted: string): string {
  return formatted.includes(exact) ? formatted : `${formatted} (${exact})`;
}

export { formatHappierDataBytes, formatHappierDataBytesParts, type HappierDataBytesKind } from './formatBytes.js';

/**
 * Value popovers use four significant digits, with extra precision to distinguish a partial share from 100%.
 * A compact table can use up to two decimal places when it shows the exact counts beside the shares.
 */
export function formatHappierDataExactShare(
  share: number,
  locale?: string,
  precision?: 'compact',
): string {
  const percent = share * 100;
  if (precision === 'compact') {
    try {
      return `${formatCompactPercent(percent, locale)}%`;
    } catch {
      return `${Number(percent.toFixed(2))}%`;
    }
  }
  let digits = MIN_EXACT_SHARE_DIGITS;
  while (digits < MAX_EXACT_SHARE_DIGITS && percent < 100 && Number(percent.toPrecision(digits)) >= 100) digits += 1;
  try {
    return `${(exactPercentFormatters[digits - MIN_EXACT_SHARE_DIGITS] ?? formatDecimal)(percent, locale)}%`;
  } catch {
    return `${Number(percent.toPrecision(digits))}%`;
  }
}

/** A localized whole-number percentage that keeps partial shares distinct from none or all. */
export function formatHappierDataShare(share: number, locale?: string): string {
  if (share > 0 && share < 0.01) return `<${formatHappierDataShare(0.01, locale)}`;
  const usageShare = formatUsageSharePercent(share);
  try {
    return usageShare === '>99%' ? `>${formatWholeShare(0.99, locale)}` : formatWholeShare(share, locale);
  } catch {
    return usageShare;
  }
}

/**
 * Each value's share of the largest one, 0–1. Shares are relative to the largest value shown, so a
 * funnel's first step reads 100%; a non-positive largest value draws every bar empty rather than
 * inventing a scale.
 */
export function resolveHappierDataShares(values: readonly number[]): readonly number[] {
  const max = values.reduce((largest, value) => (Number.isFinite(value) && value > largest ? value : largest), 0);
  return values.map((value) => (max > 0 && Number.isFinite(value) && value > 0 ? Math.min(1, value / max) : 0));
}

const PRIORITY_RANK: Readonly<Record<HappierDataColumnPriority | 'default', number>> = Object.freeze({
  secondary: 0,
  default: 1,
  primary: 2,
});

/**
 * A column asks for its longest cell, up to about a short phrase ("Started a session"); longer cells
 * truncate in place rather than pushing every other column off the card.
 */
const READABLE_COLUMN_CHARACTERS = 24;
/** Chinese, Japanese and Korean glyphs are one em wide, against the average advance (0.6 em) the character width is taken from. */
const WIDE_GLYPH = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\uff01-\uff60]/gu;
const WIDE_GLYPH_EXTRA = 0.7;
/** A tabular digit is 0.65 em wide in the body font. */
const DIGIT = /\d/gu;
const DIGIT_EXTRA = 0.085;
/**
 * The header is drawn at the label role's medium weight, which advances wider than the body cells the
 * character width is taken from; measured live at 14px/500 the label ran about 7% wider.
 */
const HEADER_WEIGHT_ALLOWANCE = 1.15;

type HappierDataTableInput = Readonly<{
  columns: readonly HappierDataColumn[];
  rows: readonly (readonly HappierDataValue[])[];
  /** The cell text's average advance, from the text role's font size. */
  characterWidth: number;
  locale?: string;
  /**
   * Each header label's drawn width once the host has measured it. A character count cannot know
   * wide glyphs ("Copper"), so a measured label widens its column; it never narrows below the estimate.
   */
  measuredLabelWidths?: readonly (number | undefined)[];
  /** Room a column draws beside its text (a proportion bar before the figure), added to its estimate. */
  extraWidths?: readonly (number | undefined)[];
}>;

/**
 * Each column's readable width: its longest cell (or its label), up to a short phrase. Every row
 * uses these widths, so a table's columns line up whatever each row holds.
 */
export function estimateHappierDataColumnWidths(input: HappierDataTableInput): readonly number[] {
  return input.columns.map((column, index) => {
    const label = column.label.length * HEADER_WEIGHT_ALLOWANCE;
    let longestCell = 0;
    if (!column.marks) for (const row of input.rows) {
      const cell = row[index];
      if (cell === undefined) continue;
      const reading = formatHappierDataValue(cell, input.locale);
      // The trailing percent sign advances wider than the tabular digit used by the width estimate.
      longestCell = Math.max(longestCell, reading.length + (reading.match(WIDE_GLYPH)?.length ?? 0) * WIDE_GLYPH_EXTRA
        + (reading.match(DIGIT)?.length ?? 0) * DIGIT_EXTRA + Number(reading.endsWith('%')));
    }
    const width = (characters: number) => Math.ceil(Math.min(characters, READABLE_COLUMN_CHARACTERS) * input.characterWidth);
    // What a column draws beside its cells' text (a proportion bar) widens the cells, never the header label.
    const estimated = Math.max(width(label), width(longestCell) + (input.extraWidths?.[index] ?? 0));
    const measured = input.measuredLabelWidths?.[index];
    return measured === undefined ? estimated : Math.max(estimated, Math.ceil(measured));
  });
}

/**
 * The columns a measured table width keeps, as indexes in declared order. Columns drop lowest
 * priority first (`secondary`, then unmarked, then `primary`); the first column is the row's name and
 * always stays. Before the first measurement every column is kept, so a wide card never flashes a
 * narrow table. Every row is still drawn — this decides columns, never how many rows show.
 */
type HappierDataTableColumnsInput = HappierDataTableInput & Readonly<{
  availableWidth: number | null;
  gap: number;
  /** A table reuses this owner-produced measurement while only its available width changes. */
  columnWidths?: readonly number[];
}>;

export function resolveHappierDataTableColumns(input: HappierDataTableColumnsInput): readonly number[] {
  const all = input.columns.map((_, index) => index);
  const widths = input.columnWidths ?? estimateHappierDataColumnWidths(input);
  if (input.availableWidth === null || input.columns.length <= 1) return all;
  const kept = resolveHappierCollectionTableColumns({
    availableWidth: input.availableWidth,
    gap: input.gap,
    columns: input.columns.map((column, index) => ({
      key: String(index),
      minWidth: widths[index]!,
      priority: PRIORITY_RANK[column.priority ?? 'default'],
      ...(index === 0 ? { flex: true } : {}),
    })),
  });
  return kept.map((column) => Number(column.key));
}

/** One point of a one-series chart. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/u;

/**
 * How a time axis reads its period starts: days and weeks start at UTC midnight and read as that date ("Dec 23");
 * anything finer reads in the viewer's own clock too ("Dec 23, 2:00 PM"). The year shows only when the axis crosses one.
 * `timeZone` stands in for the viewer's clock where there is no viewer, as in a mail.
 * A start that is not an instant keeps the source's own text.
 */
export function createHappierPeriodReading(starts: readonly (string | number)[], locale?: string, timeZone?: string): (start: string | number) => string | undefined {
  const times = starts.flatMap(start => typeof start === 'string' && ISO_INSTANT.test(start) ? [new Date(start)] : []);
  const dates = times.every(time => time.getTime() % 86_400_000 === 0);
  const years = new Set(times.map(time => dates ? time.getUTCFullYear() : time.getFullYear()));
  const formatter = new Intl.DateTimeFormat(locale, {
    day: 'numeric', month: 'short', ...(years.size > 1 ? { year: 'numeric' as const } : {}),
    ...(dates ? { timeZone: 'UTC' } : { ...HAPPIER_CLOCK_TIME_FORMAT, ...(timeZone ? { timeZone } : {}) }),
  });
  return start => typeof start === 'string' && ISO_INSTANT.test(start) ? formatter.format(new Date(start)) : undefined;
}

export type HappierDataPoint = Readonly<{ x: string | number; y: number }>;

/**
 * What a chart says in words: its name, then every point ("Signups per day: Thu 142, Fri 168, …").
 * This is the chart's table view for assistive technology, so no point is left out.
 */
export function describeHappierDataChart(label: string, points: readonly HappierDataPoint[], locale?: string): string {
  if (points.length === 0) return label;
  const values = points.map((point) => `${formatHappierDataValue(point.x, locale)} ${formatHappierDataValue(point.y, locale)}`);
  return `${label}: ${values.join(', ')}`;
}


/**
 * The light wash under a single history line (`HappierSeries.fillOpacity`): a whisper on light, a little more on
 * dark. One value for every history area, Happier's own vitals and checks and plugin metrics alike.
 */
export function resolveHappierSeriesAreaWash(colorScheme: 'light' | 'dark'): number {
  return colorScheme === 'dark' ? 0.16 : 0.08;
}

/** `id` is a semantic bucket identity shared across series, not a series-local point index. */
export type HappierSeriesPoint = Readonly<{ id: string; x: string | number; y: number | null; label?: string; annotation?: string; color?: string; opacity?: number }>;

/** Declarative chart rows at the same coordinate share one bucket across series. */
export function createHappierSeriesCategoryPoint(coordinate: string | number | boolean, y: number): HappierSeriesPoint {
  const x = typeof coordinate === 'boolean' ? String(coordinate) : coordinate;
  return { id: JSON.stringify(x), x, y };
}

export type HappierSeriesAxis = 'left' | 'right';
/**
 * `fillOpacity` washes an area ribbon in its colour at that opacity and draws the ribbon's upper edge as a
 * line, so a single history reads as a line over its own light fill rather than a solid block.
 */
export type HappierSeries = Readonly<{ id: string; label: string; color?: string; detail?: string; lineStyle?: 'solid' | 'dashed' | 'dotted'; fillPattern?: 'hatch'; fillOpacity?: number;
  /** A wash fades down to the baseline instead of a flat tint, so two washed histories on one plot stay legible. */
  fillFade?: boolean;
  /** Series on each axis share a scale and stack only with others on that axis. */
  axis?: HappierSeriesAxis;
  /** An observed comparison line in line/area charts, excluded from stacked totals/fills. */
  overlay?: boolean;
  /** Members combined into this mark. Values reads the member amounts instead of the combined mark. */
  foldedMembers?: readonly Readonly<{ id: string; label: string; valueByBucket: ReadonlyMap<string, number | null> }>[];
  points: readonly HappierSeriesPoint[] }>;
export type HappierSeriesBucket = Readonly<{
  id: string; x: string | number; label: string; annotation?: string;
  values: readonly Readonly<{ seriesId: string; label: string; value: number | null; lower: number; upper: number; color?: string; opacity?: number }>[];
}>;

type HappierSeriesGeometryOptions = Readonly<{
  width: number; height: number; variant: 'bar' | 'line' | 'area'; normalized?: boolean; fitLine?: boolean; minimumMaximum?: number;
  /** A fixed value scale (a zoomed line with a labelled floor, a mirrored rate scale); it must hold every value. */
  domain?: Readonly<{ min: number; max: number }>;
}>;

function resolveHappierSeriesScale(
  series: readonly HappierSeries[],
  points: readonly HappierSeriesPoint[],
  options: HappierSeriesGeometryOptions,
) {
  const lookup = series.map((entry) => new Map(entry.points.map((point) => [point.id, point])));
  let largest = 0;
  let overflowingStack = false;
  for (const point of points) {
    let positive = 0;
    let negative = 0;
    for (const [index, entry] of lookup.entries()) {
      const value = entry.get(point.id)?.y;
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      largest = Math.max(largest, Math.abs(value));
      if (!series[index]!.overlay) { if (value < 0) negative += value; else positive += value; }
    }
    if (!Number.isFinite(positive) || !Number.isFinite(negative)) overflowingStack = true;
  }
  // The picture may use rescaled coordinates; exact alternatives always use untouched raw values.
  const coordinateUnit = options.variant !== 'line' && !options.normalized && overflowingStack ? largest : 1;
  const fitLine = options.variant === 'line' && options.fitLine;
  let min = fitLine ? Infinity : 0;
  let max = fitLine ? -Infinity : options.normalized ? 1 : 0;
  const valuesByBucket = points.map((point) => {
    const raw = lookup.map((entry) => { const y = entry.get(point.id)?.y; return typeof y === 'number' && Number.isFinite(y) ? y : null; });
    const normalizationUnit = options.normalized ? raw.reduce<number>((maxValue, value, index) =>
      series[index]!.overlay ? maxValue : Math.max(maxValue, value ?? 0), 0) : 1;
    const total = normalizationUnit > 0 ? raw.reduce<number>((sum, value, index) =>
      sum + (!series[index]!.overlay && value !== null && value > 0 ? value / normalizationUnit : 0), 0) : 0;
    let positive = 0;
    let negative = 0;
    const values = series.map((entry, index) => {
      const value = raw[index] ?? null;
      const scaled = value === null ? 0 : options.normalized ? (total > 0 ? (value / normalizationUnit) / total : 0) : value / coordinateUnit;
      const lower = options.variant === 'line' || entry.overlay ? 0 : scaled < 0 ? negative : positive;
      const upper = lower + scaled;
      if (!entry.overlay) { if (scaled < 0) negative = upper; else positive = upper; }
      const domainValue = fitLine ? value : upper;
      if (domainValue !== null) {
        min = Math.min(min, domainValue);
        max = Math.max(max, domainValue);
      }
      const ink = lookup[index]!.get(point.id);
      return { seriesId: entry.id, label: entry.label, value, lower, upper,
        ...(ink?.color ? { color: ink.color } : {}), ...(ink?.opacity === undefined ? {} : { opacity: ink.opacity }) };
    });
    return values;
  });
  if (min === Infinity) {
    min = 0;
    max = options.normalized ? 1 : 0;
  }
  if (!options.normalized && options.minimumMaximum !== undefined && Number.isFinite(options.minimumMaximum)) {
    max = Math.max(max, options.minimumMaximum / coordinateUnit);
  }
  if (!options.normalized && options.domain && Number.isFinite(options.domain.min) && Number.isFinite(options.domain.max)
    && options.domain.min < options.domain.max) {
    min = options.domain.min / coordinateUnit; max = options.domain.max / coordinateUnit;
  }
  // An empty/zero bar rests at the baseline; flat lines still retain their centered fallback.
  if (options.variant === 'bar' && min === 0 && max === 0) max = 1 / coordinateUnit;
  // A fixed domain may leave out the fill's zero baseline: what lies outside it rests on the nearer edge of the plot.
  const yAt = (value: number) => options.height
    * (1 - (resolveHappierDataDomainFraction(Math.min(max, Math.max(min, value)), min, max) ?? 0.5));
  return { valuesByBucket, min, max, yAt };
}

/** One bucket alignment, with independent value scales when a series opts into the right axis. */
export function resolveHappierSeriesGeometry(series: readonly HappierSeries[], options: HappierSeriesGeometryOptions) {
  const pointsById = new Map<string, HappierSeriesPoint>();
  for (const entry of series) for (const point of entry.points) if (!pointsById.has(point.id)) pointsById.set(point.id, point);
  const points = [...pointsById.values()];
  const rightSeries = series.filter(entry => entry.axis === 'right');
  const left = resolveHappierSeriesScale(rightSeries.length ? series.filter(entry => entry.axis !== 'right') : series, points, options);
  // A fixed domain and minimum maximum label the primary axis.
  const right = rightSeries.length ? resolveHappierSeriesScale(rightSeries, points, {
    width: options.width, height: options.height, variant: options.variant, normalized: options.normalized, fitLine: options.fitLine,
  }) : undefined;
  let leftIndex = 0;
  let rightIndex = 0;
  const axisIndexes = right ? series.map(entry => entry.axis === 'right'
    ? { scale: right, index: rightIndex++ }
    : { scale: left, index: leftIndex++ }) : undefined;
  const buckets: HappierSeriesBucket[] = points.map((point, index) => ({
    id: point.id, x: point.x, label: point.label ?? String(point.x),
    ...(point.annotation ? { annotation: point.annotation } : {}),
    values: axisIndexes ? axisIndexes.map(entry => entry.scale.valuesByBucket[index]![entry.index]!) : left.valuesByBucket[index]!,
  }));
  const { min, max } = left;
  const yAt = (value: number, axis: HappierSeriesAxis = 'left') => (axis === 'right' && right ? right : left).yAt(value);
  const numericX: number[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  if (options.variant !== 'bar') {
    for (const { x } of buckets) {
      if (typeof x !== 'number' || !Number.isFinite(x)) break;
      numericX.push(x);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
    }
  }
  const allNumeric = numericX.length > 0 && numericX.length === buckets.length;
  const xAt = (index: number) => buckets.length === 1 ? options.width / 2
    : allNumeric && minX !== maxX ? options.width * (resolveHappierDataDomainFraction(numericX[index]!, minX, maxX) ?? 0.5)
    : index * options.width / Math.max(1, buckets.length - 1);
  const plotOrder = buckets.map((_, index) => ({ index, x: xAt(index) }));
  if (allNumeric) plotOrder.sort((a, b) => numericX[a.index]! - numericX[b.index]!);
  const hitRanges = new Map(plotOrder.map((point, index) => {
    const left = index === 0 ? 0 : (plotOrder[index - 1]!.x + point.x) / 2;
    const right = index === plotOrder.length - 1 ? options.width : (point.x + plotOrder[index + 1]!.x) / 2;
    return [point.index, { left, width: Math.max(0, right - left) }];
  }));
  const hitRangeAt = (index: number) => hitRanges.get(index) ?? { left: 0, width: 0 };
  const indexAt = (x: number) => {
    if (!plotOrder.length || !Number.isFinite(x)) return null;
    let left = 0;
    let right = plotOrder.length - 1;
    while (left < right) {
      const middle = Math.floor((left + right) / 2);
      const boundary = (plotOrder[middle]!.x + plotOrder[middle + 1]!.x) / 2;
      if (x <= boundary) right = middle;
      else left = middle + 1;
    }
    return plotOrder[left]!.index;
  };
  return { buckets, plotOrder, min, max, rightScale: right && { min: right.min, max: right.max }, yAt, xAt, hitRangeAt, indexAt };
}

/**
 * How exact values read a numeric coordinate. `formatCoordinate` is the caller's own reading of its x
 * (a time bucket in its calendar and unit, read as a date): a chart's coordinates are the caller's
 * encoding, so only the caller can say them in words. `formatValue` is the caller's own reading of a value
 * (its unit and display precision); without one a value reads with every meaningful digit.
 */
export type HappierSeriesReadingOptions = Readonly<{ formatCoordinate?: (x: number) => string; formatValue?: (value: number) => string; locale?: string }>;

/**
 * Unless the caller gives its own `formatValue`, never round the accessible numerical fact, even when the caller abbreviates visible ink: a label that
 * shortens its coordinate ("Tue", "Noon") is followed by the exact one, in the caller's reading when it
 * gives one, so a timestamp reads as a date and never as an epoch number.
 */
export function describeHappierSeriesCoordinate(bucket: HappierSeriesBucket, options: HappierSeriesReadingOptions = {}): string {
  if (typeof bucket.x !== 'number' || !Number.isFinite(bucket.x)) return bucket.label;
  if (bucket.label === String(bucket.x)) return options.formatCoordinate ? options.formatCoordinate(bucket.x) : bucket.label;
  const exact = options.formatCoordinate ? options.formatCoordinate(bucket.x) : formatHappierDataValue(bucket.x, options.locale);
  return exact === bucket.label ? bucket.label : `${bucket.label} · ${exact}`;
}

export function describeHappierSeriesBucket(bucket: HappierSeriesBucket, unknownLabel: string, options: HappierSeriesReadingOptions = {}): string {
  return `${describeHappierSeriesCoordinate(bucket, options)}${bucket.annotation ? ` · ${bucket.annotation}` : ''}: ${bucket.values.map((entry) => `${entry.label} ${entry.value === null ? unknownLabel : options.formatValue ? options.formatValue(entry.value) : formatHappierDataValue(entry.value, options.locale)}`).join(', ')}`;
}

/**
 * The series' path through its samples. `smoothing` > 0 draws a monotone cubic (Steffen): it passes through
 * every sample, never overshoots the range between two neighbours (so a peak or a dip is never invented),
 * and keeps one tangent where segments join. `smoothing` scales the tangents; 0 draws straight segments.
 * Samples run in x order either way, so a ribbon's lower edge can be drawn backwards.
 * `tangents: 'level'` draws every sample with a level tangent: edges of one stack then share one easing between two
 * samples, so a band's upper edge never dips under the edge beneath it (two monotone edges with their own tangents
 * cross where a band thins out; acceptance 78 N10).
 */
export function buildHappierSeriesPath(points: readonly Readonly<{ x: number; y: number }>[], smoothing = 0,
  tangentMode: 'monotone' | 'level' = 'monotone'): string {
  const round = (value: number) => Math.round(value * 100) / 100;
  if (!points.length) return '';
  const segments = [`M${round(points[0]!.x)} ${round(points[0]!.y)}`];
  if (smoothing <= 0 || points.length < 3) {
    for (let index = 1; index < points.length; index += 1) segments.push(`L${round(points[index]!.x)} ${round(points[index]!.y)}`);
    return segments.join(' ');
  }
  const slopes = points.slice(1).map((to, index) => {
    const from = points[index]!; const run = to.x - from.x;
    return run === 0 ? 0 : (to.y - from.y) / run;
  });
  const tangents = points.map((point, index) => {
    if (tangentMode === 'level') return 0;
    if (index === 0) return slopes[0]!;
    if (index === points.length - 1) return slopes[index - 1]!;
    const before = slopes[index - 1]!; const after = slopes[index]!;
    if (before * after <= 0) return 0;
    const left = point.x - points[index - 1]!.x; const right = points[index + 1]!.x - point.x;
    const blended = (before * right + after * left) / (left + right);
    return Math.sign(before) * Math.min(2 * Math.abs(before), 2 * Math.abs(after), Math.abs(blended));
  });
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]!; const to = points[index]!; const third = (to.x - from.x) / 3;
    segments.push(`C${round(from.x + third)} ${round(from.y + tangents[index - 1]! * third * smoothing)} ${round(to.x - third)} ${round(to.y - tangents[index]! * third * smoothing)} ${round(to.x)} ${round(to.y)}`);
  }
  return segments.join(' ');
}

/** An observed scalar's location in a finite domain; values outside it stay in exact alternatives. */
export function resolveHappierDataDomainFraction(value: number | null, min: number, max: number): number | null {
  if (value === null || !Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)
    || min > max || value < min || value > max) return null;
  if (min === max) return 0.5;
  const span = max - min;
  // Halving avoids overflow across both finite number extrema. Ordinary domains retain direct
  // subtraction so subnormal differences are not rounded away by halving.
  return Number.isFinite(span) ? (value - min) / span : (value / 2 - min / 2) / (max / 2 - min / 2);
}

/**
 * Ordered tonal ramp for telling series apart: index 0 is the full accent, later steps fade in
 * strictly decreasing, still-legible amounts. Eight steps, so eight categories never wrap.
 */
export const HAPPIER_SERIES_RAMP_ALPHAS = [1, 0.82, 0.68, 0.56, 0.46, 0.37, 0.29, 0.22] as const;

/** The ramp's legible span: steps up to here stay readable as a thin line on either paper. */
const HAPPIER_SERIES_RAMP_LEGIBLE_SPAN = 4;

/**
 * The ramp step for series `index` of `count` uncoloured series. A few series spread across the
 * legible span, so two lines never sit one barely-different step apart; more series take every
 * step in order, never wrapping.
 */
export function resolveHappierSeriesRampStep(index: number, count: number): number {
  if (count <= 1) return 0;
  const span = Math.min(HAPPIER_SERIES_RAMP_ALPHAS.length - 1, Math.max(HAPPIER_SERIES_RAMP_LEGIBLE_SPAN, count - 1));
  return Math.round(index * span / (count - 1));
}

const HAPPIER_HEX6 = /^#([0-9a-fA-F]{6})$/;

/** `color` at `amount` over `paper`, as one solid colour; `null` when either is not `#RRGGBB`. */
export function mixHappierColorOverPaper(color: string, paper: string, amount: number): string | null {
  const top = HAPPIER_HEX6.exec(color.trim());
  const under = HAPPIER_HEX6.exec(paper.trim());
  if (!top || !under) return null;
  const a = parseInt(top[1]!, 16);
  const b = parseInt(under[1]!, 16);
  const channel = (shift: number) => Math.round(((a >> shift) & 0xff) * amount + ((b >> shift) & 0xff) * (1 - amount));
  return `#${[16, 8, 0].map((shift) => channel(shift).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Step `index` of the accent's ramp. On a known paper the step is solid (pre-mixed with the paper), so
 * stacked steps keep their order on glass; otherwise it is the accent at that alpha.
 */
export function resolveHappierSeriesRampColor(accent: string, paper: string | null | undefined, index: number): string {
  const alpha = HAPPIER_SERIES_RAMP_ALPHAS[Math.max(0, Math.min(index, HAPPIER_SERIES_RAMP_ALPHAS.length - 1))]!;
  if (alpha >= 1) return accent;
  const mixed = paper ? mixHappierColorOverPaper(accent, paper, alpha) : null;
  if (mixed) return mixed;
  const hex = HAPPIER_HEX6.exec(accent.trim());
  if (!hex) return accent;
  const value = parseInt(hex[1]!, 16);
  return `rgba(${(value >> 16) & 0xff}, ${(value >> 8) & 0xff}, ${value & 0xff}, ${alpha})`;
}
