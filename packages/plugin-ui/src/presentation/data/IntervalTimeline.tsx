import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { useHappierNativeMinimumInteractiveTargetSize } from '../../environment/interactiveTarget.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { HappierDataHatch } from '../content/Hatch.js';
import { HappierPressable } from '../interaction/Pressable.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { HappierText } from '../text/Text.js';
import { HappierDataRows } from './DataRows.js';
import { useOptionalHappierUiLocalization } from '../../environment/context.js';
import { formatHappierDataValue, resolveHappierDataDomainFraction } from './dataModel.js';
import { HAPPIER_DATA_METRICS, useHappierDataTextStyles } from './dataText.js';
import { ChartDatum, type HappierChartDatum } from './ChartDatum.js';
import { HappierDataValuesToggle } from './ValuesToggle.js';
import { HappierContentInset } from '../layout/ContentInset.js';
import { useHappierPageSection } from '../layout/PageSection.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';

export type IntervalTimelineInterval = Readonly<{
  id: string;
  label: string;
  /** A point has one witnessed coordinate; it never implies a duration or unknown end. */
  kind?: 'interval' | 'point';
  /** Coordinates in the consumer's stated domain; no time, activity or duration is inferred. */
  start: number | null;
  /** Missing end draws only a known start marker, never an assumed continuing span. */
  end: number | null;
  startLabel?: string;
  endLabel?: string;
  color?: string;
  /** A source-provided texture; any meaning belongs in the consumer's label or annotation. */
  pattern?: 'solid' | 'hatched';
  annotation?: string;
  /**
   * `layout="rows"`: the row's one figure, drawn after its bar in a right-aligned column (a span's "58 ms").
   * Assistive technology reads it with the annotation.
   */
  value?: string;
  /** `layout="rows"`: a short failure tag beside the label ("threw"), in the failure tone; once per timeline. */
  flag?: string;
  /** `layout="rows"`: nesting under the interval above (a span inside its request); indents the label only. */
  depth?: number;
  /** `layout="rows"`: the row's kind mark before its label (a query's database glyph), drawn as given. */
  glyph?: ReactNode;
  /** `layout="rows"`: a quiet word before the label, in its face (a request's method before its route). */
  labelLead?: string;
  /** `layout="rows"`: the label names code (a SQL statement, a function), set in the code face. */
  identifier?: boolean;
  /** Exact domain wording for interaction only; axis, rows and selection readout retain their formatter. */
  datum?: HappierChartDatum;
  /** `layout="lanes"`: the lane this interval is drawn in (a machine, an agent). */
  lane?: string;
  /**
   * `layout="lanes"`: how the lane's label is drawn when its identity is longer than its name: the name, and a quiet
   * second line beneath it (an account's address) cut at its end. `lane` stays the lane's identity and spoken name.
   */
  laneTitle?: string;
  laneDetail?: string;
  /** `layout="lanes"`: the mark before the lane's name, drawn as given (a service's logo). */
  laneGlyph?: ReactNode;
  /** `layout="lanes"`: a quiet figure at the end of the lane's label (how many plans share it). */
  laneMeta?: string;
  /** `layout="lanes"`: what the lane holds past the domain, said at its end ("Fri 9:00 →"). The lane stays drawn for it. */
  laneAfter?: string;
  /** `layout="lanes"`: intervals sharing a track id (one run's busy spans and waits) stay on one line. */
  track?: string;
  /**
   * `layout="lanes"`: a short word drawn beside a point's mark ("Weekly"). The mark keeps room for it, so a neighbouring
   * mark takes the next track instead of covering it; near the plot's end it is drawn before the mark.
   */
  markLabel?: string;
}>;

export type IntervalTimelineProps = Readonly<{
  theme: HappierUiTheme;
  label: string;
  intervals: readonly IntervalTimelineInterval[];
  domain: Readonly<{ start: number; end: number }>;
  startLabel?: string;
  endLabel?: string;
  basis?: string;
  unknownLabel?: string;
  size?: 'inline' | 'tile' | 'full';
  /**
   * `rows` (default): one labelled line per interval. `lanes`: intervals grouped by `lane` and packed into
   * the fewest non-overlapping tracks under one shared axis, so a busy day stays scannable; each run is
   * still selectable and listed exactly behind Details.
   */
  layout?: 'rows' | 'lanes';
  /** Names the lane column in the exact rows (`layout="lanes"`). */
  laneLabel?: string;
  /**
   * `layout="lanes"`: `beside` names each lane next to its own marks (after its last, or before its first where the
   * plot's end is near) instead of in a column, so a lane of one run reads as one named bar across the full width.
   */
  laneLabelPlacement?: 'column' | 'beside';
  /** Extra axis positions between the domain's ends, in domain units (whole hours of a day). */
  ticks?: readonly number[];
  /**
   * The axis's own wording for its ends and ticks when it differs from the exact wording (day names along a week);
   * null leaves that position unlabelled. Rows and readouts keep `formatValue`.
   */
  formatTick?: (value: number) => string | null;
  /** `layout="lanes"`: the present moment, drawn as a line across every lane with its label above them ("now"). */
  now?: Readonly<{ at: number; label: string }>;
  geometry?: Readonly<{ width: number; height: number }>;
  /**
   * The domain's own exact wording (a clock time for minutes of a day). It replaces the generic
   * number on the axis, rows and readout; without it the finite coordinate is stated as a number.
   */
  formatValue?: (value: number) => string;
  /** Names the toggle that reveals the exact rows while the plot shows; defaults to the host's Details. */
  valuesLabel?: string;
  valuesCollapseLabel?: string;
  /** Domain-owned marker ink, placed by the shared timeline geometry (a point's start in rows, the point itself in lanes). */
  renderMarker?: (interval: IntervalTimelineInterval) => ReactNode;
  testID?: string;
}>;

const validDomainFor = (domain: Readonly<{ start: number; end: number }>) =>
  Number.isFinite(domain.start) && Number.isFinite(domain.end) && domain.start < domain.end;

type PackedLane = Readonly<{ label: string; title?: string; detail?: string; glyph?: ReactNode; meta?: string; after?: string; tracks: readonly (readonly IntervalTimelineInterval[])[] }>;

type IntervalMarks = Readonly<{
  /** The original start's and end's positions, only where they fall inside the domain. */
  start: number | null;
  end: number | null;
  /** The witnessed part of a valid span, clipped to the domain; null where nothing of it is inside. */
  span: Readonly<{ from: number; to: number }> | null;
}>;

/**
 * The one projection of an interval onto the domain, as fractions, shared by both layouts: a witnessed
 * span (finite start ≤ end) keeps its in-domain part, a missing or reversed end keeps only an in-domain
 * start, and nothing is placed for a coordinate outside the domain (the exact rows still state it).
 */
function projectIntervalMarks(interval: IntervalTimelineInterval, domain: Readonly<{ start: number; end: number }>): IntervalMarks {
  const fraction = (value: number | null) => resolveHappierDataDomainFraction(value, domain.start, domain.end);
  const witnessed = interval.kind !== 'point' && interval.start !== null && interval.end !== null && Number.isFinite(interval.start)
    && Number.isFinite(interval.end) && interval.start <= interval.end;
  const from = witnessed ? fraction(Math.max(domain.start, interval.start!)) : null;
  const to = witnessed ? fraction(Math.min(domain.end, interval.end!)) : null;
  return { start: fraction(interval.start), end: interval.kind === 'point' ? null : fraction(interval.end),
    span: from !== null && to !== null && to > from ? { from, to } : null };
}

/** A lanes mark: the clipped witnessed span, else a stub at an in-domain start (a point, an unknown end). */
const laneMarkOf = (marks: IntervalMarks) => marks.span ?? (marks.start === null ? null : { from: marks.start, to: marks.start });

/**
 * Groups intervals by lane (first-seen order) and packs each lane's runs (intervals sharing a `track`)
 * greedily into the fewest tracks whose drawn marks do not touch. `gap` (a domain fraction) is the room
 * two runs keep so that neighbouring short runs still read as two marks. A run
 * with no mark inside the domain is left out of the picture (it stays in the exact rows).
 */
function packIntervalLanes(intervals: readonly IntervalTimelineInterval[], markOf: (interval: IntervalTimelineInterval) => { from: number; to: number } | null,
  gap: number): PackedLane[] {
  const lanes = new Map<string, Map<string, IntervalTimelineInterval[]>>();
  for (const interval of intervals) {
    const laneKey = interval.lane ?? '';
    let lane = lanes.get(laneKey);
    if (!lane) {
      lane = new Map<string, IntervalTimelineInterval[]>();
      lanes.set(laneKey, lane);
    }
    const key = interval.track ?? interval.id;
    let bucket = lane.get(key);
    if (!bucket) {
      bucket = [];
      lane.set(key, bucket);
    }
    bucket.push(interval);
  }
  const packed: PackedLane[] = [];
  for (const [label, runs] of lanes.entries()) {
    const spans: { start: number; end: number; members: IntervalTimelineInterval[] }[] = [];
    for (const all of runs.values()) {
      const members: IntervalTimelineInterval[] = [];
      let start = 0;
      let end = 0;
      for (const member of all) {
        const mark = markOf(member);
        if (mark === null) continue;
        if (members.length === 0) {
          start = mark.from;
          end = mark.to;
        } else {
          if (mark.from < start || Number.isNaN(mark.from)) start = mark.from;
          if (mark.to > end || Number.isNaN(mark.to)) end = mark.to;
        }
        members.push(member);
      }
      if (members.length > 0) spans.push({ start, end, members });
    }
    spans.sort((a, b) => a.start - b.start);
    const spanCount = spans.length;
    const first = runs.values().next().value?.[0];
    if (spanCount === 0 && !first?.laneAfter) continue;
    // Leftmost-fit iterative min-segment-tree over track end coordinates: exact same
    // track assignment as linear tracks.find(c => c.end + gap <= span.start) in O(S log T).
    let treeCap = 1;
    while (treeCap < spanCount) treeCap <<= 1;
    const minEndTree = new Float64Array(treeCap * 2);
    minEndTree.fill(Infinity);
    const trackMembers: IntervalTimelineInterval[][] = [];
    for (let s = 0; s < spanCount; s += 1) {
      const span = spans[s]!;
      let trackIndex: number;
      if (trackMembers.length > 0 && minEndTree[1]! + gap <= span.start) {
        let node = 1;
        while (node < treeCap) {
          const left = node << 1;
          node = minEndTree[left]! + gap <= span.start ? left : left | 1;
        }
        trackIndex = node - treeCap;
        const target = trackMembers[trackIndex]!;
        for (let m = 0; m < span.members.length; m += 1) target.push(span.members[m]!);
      } else {
        trackIndex = trackMembers.length;
        trackMembers.push(span.members);
      }
      let node = treeCap + trackIndex;
      minEndTree[node] = span.end;
      for (let parent = node >> 1; parent >= 1; parent >>= 1) {
        const leftVal = minEndTree[parent << 1]!;
        const rightVal = minEndTree[(parent << 1) | 1]!;
        minEndTree[parent] = leftVal <= rightVal ? leftVal : rightVal;
      }
    }
    if (spanCount === 0) trackMembers.push([]);
    // Texture last, so a wait reads on top of the run it interrupts.
    packed.push({
      label,
      ...(first?.laneTitle ? { title: first.laneTitle } : {}),
      ...(first?.laneDetail ? { detail: first.laneDetail } : {}),
      ...(first?.laneGlyph ? { glyph: first.laneGlyph } : {}),
      ...(first?.laneMeta ? { meta: first.laneMeta } : {}),
      ...(first?.laneAfter ? { after: first.laneAfter } : {}),
      tracks: trackMembers.map((members) => {
        const solid: IntervalTimelineInterval[] = [];
        const hatched: IntervalTimelineInterval[] = [];
        for (let m = 0; m < members.length; m += 1) {
          const member = members[m]!;
          if (member.pattern === 'hatched') hatched.push(member);
          else solid.push(member);
        }
        return hatched.length === 0 ? solid : solid.length === 0 ? hatched : [...solid, ...hatched];
      }),
    });
  }
  return packed;
}

/** A track's selectable runs, in order: its witnessed spans and points, never the waits drawn over them. */
function trackStops(track: readonly IntervalTimelineInterval[]): readonly IntervalTimelineInterval[] {
  return track.filter((interval) => interval.pattern !== 'hatched' && interval.start !== null && Number.isFinite(interval.start))
    .sort((a, b) => a.start! - b.start!);
}

/**
 * Press-and-drag along a lane track (native): the run under the finger, else the one whose drawn edge is
 * nearest to it. `fraction` is the finger's position across the plot (0 = domain start).
 */
export function selectIntervalTrackRun(track: readonly IntervalTimelineInterval[], domain: Readonly<{ start: number; end: number }>,
  fraction: number): string | null {
  let bestId: string | null = null;
  let bestDistance = Infinity;
  let bestStart = Infinity;
  for (let index = 0; index < track.length; index += 1) {
    const interval = track[index]!;
    if (interval.pattern === 'hatched' || interval.start === null || !Number.isFinite(interval.start)) continue;
    const mark = laneMarkOf(projectIntervalMarks(interval, domain));
    if (mark === null) continue;
    const distance = fraction < mark.from ? mark.from - fraction : fraction > mark.to ? fraction - mark.to : 0;
    if (bestId === null || distance < bestDistance || (distance === bestDistance && interval.start < bestStart)) {
      bestId = interval.id;
      bestDistance = distance;
      bestStart = interval.start;
    }
  }
  return bestId;
}

/** The adjustable track's increment/decrement: the next or previous run, held at either end. */
export function stepIntervalTrackRun(track: readonly IntervalTimelineInterval[], currentId: string | null, direction: 1 | -1): string | null {
  const stops = trackStops(track);
  if (stops.length === 0) return null;
  const index = stops.findIndex((interval) => interval.id === currentId);
  if (index < 0) return stops[direction > 0 ? 0 : stops.length - 1]!.id;
  return stops[Math.max(0, Math.min(stops.length - 1, index + direction))]!.id;
}

export function IntervalTimeline(props: IntervalTimelineProps) {
  const text = useHappierDataTextStyles(props.theme);
  const nativeTarget = useHappierNativeMinimumInteractiveTargetSize();
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [valuesExpanded, setValuesExpanded] = useState(false);
  const localization = useOptionalHappierUiLocalization();
  // Laid among a section's rows (a request's waterfall), the timeline stands on their text edge: off a sheet's edge, and
  // off the margin a flat section's rows reach into.
  const pageSection = useHappierPageSection();
  const unknown = props.unknownLabel ?? 'Unknown';
  const startLabel = props.startLabel ?? 'Start';
  const endLabel = props.endLabel ?? 'End';
  const format = (value: number | null, label?: string) => {
    const exact = value !== null && Number.isFinite(value)
      ? props.formatValue?.(value) ?? formatHappierDataValue(value, text.locale) : unknown;
    return label && label !== exact ? `${label} (${exact})` : exact;
  };
  const lanesLayout = props.layout === 'lanes';
  // Room for text is measured at the size the text is drawn at.
  const { scale: metricScale } = text.drawn;
  const bodyFontSize = text.drawn.body.fontSize;
  const captionFontSize = text.drawn.caption.fontSize;
  const captionLine = text.drawn.caption.lineHeight;
  const rowValueWidth = HAPPIER_DATA_METRICS.intervalRowValueWidthPx * metricScale;
  const maxRowLabelWidth = HAPPIER_DATA_METRICS.intervalRowLabelWidthPx * metricScale;
  const laneLabelWidth = HAPPIER_DATA_METRICS.laneLabelWidthPx * metricScale;
  const sideLabelMinWidth = HAPPIER_DATA_METRICS.laneSideLabelMinWidthPx * metricScale;
  const captionWidth = captionFontSize * HAPPIER_DATA_METRICS.averageCharacterEm;

  const intervalSummary = useMemo(() => {
    const byId = new Map<string, IntervalTimelineInterval>();
    let hasNonPoint = false;
    let hasRowValues = false;
    let hasPointMarkLabel = false;
    const bodyCharWidth = bodyFontSize * HAPPIER_DATA_METRICS.averageCharacterEm;
    let forceFullLabelWidth = false;
    let maxLabelWidth = 0;

    for (let i = 0; i < props.intervals.length; i += 1) {
      const interval = props.intervals[i]!;
      byId.set(interval.id, interval);
      if (interval.kind !== 'point') hasNonPoint = true;
      else if (interval.markLabel) hasPointMarkLabel = true;
      if (interval.value !== undefined) hasRowValues = true;
      if (!forceFullLabelWidth) {
        if (interval.glyph || interval.flag || interval.identifier) {
          forceFullLabelWidth = true;
        } else {
          const labelLength = (interval.labelLead ? interval.labelLead.length + 1 : 0) + interval.label.length;
          const estimated = (interval.depth ?? 0) * HAPPIER_DATA_METRICS.blockGapPx + labelLength * bodyCharWidth;
          if (estimated > maxLabelWidth) maxLabelWidth = estimated;
        }
      }
    }

    const rowLabelWidth = forceFullLabelWidth
      ? maxRowLabelWidth
      : Math.min(maxRowLabelWidth, Math.ceil(maxLabelWidth) + HAPPIER_DATA_METRICS.columnGapPx);

    return { byId, hasNonPoint, hasRowValues, hasPointMarkLabel, rowLabelWidth };
  }, [props.intervals, bodyFontSize, maxRowLabelWidth]);

  const hasIntervals = intervalSummary.hasNonPoint;
  const rowValuesShown = intervalSummary.hasRowValues;
  const rowLabelWidth = intervalSummary.rowLabelWidth;
  const fullLabel = (interval: IntervalTimelineInterval) => interval.labelLead ? `${interval.labelLead} ${interval.label}` : interval.label;
  // An end that reads as its start (a span shorter than the labels resolve) says nothing new: the row keeps the start.
  const rowEnd = (interval: IntervalTimelineInterval) => {
    if (interval.kind === 'point') return '';
    const end = format(interval.end, interval.endLabel);
    return end === format(interval.start, interval.startLabel) ? '' : end;
  };
  // Where a span ran is one range ("0 s – 1 min"): bare start and end cells joined into the row's line read as one
  // figure said twice beside its annotation (review 77B V10).
  const rowRange = (interval: IntervalTimelineInterval) => {
    const start = format(interval.start, interval.startLabel);
    const end = rowEnd(interval);
    return end === '' ? start : `${start} – ${end}`;
  };
  const rowValues = (interval: IntervalTimelineInterval) => [...(lanesLayout ? [interval.lane ?? ''] : []), fullLabel(interval), rowRange(interval),
    interval.annotation ?? ''];
  const describe = (interval: IntervalTimelineInterval) => [fullLabel(interval), interval.flag, lanesLayout ? interval.lane : null, `${startLabel}: ${format(interval.start, interval.startLabel)}`,
    interval.kind === 'point' ? null : `${endLabel}: ${format(interval.end, interval.endLabel)}`, interval.value, interval.annotation, props.basis].filter(Boolean).join(', ');
  const selected = selectedId === null ? undefined : intervalSummary.byId.get(selectedId);
  const width = props.geometry?.width ?? measuredWidth;
  const axisLabel = (value: number) => props.formatTick ? props.formatTick(value) : format(value);
  const axisStart = axisLabel(props.domain.start) ?? '';
  const axisEnd = axisLabel(props.domain.end) ?? '';
  const axisFits = width === null || Number.isFinite(width) && width >= (axisStart.length + axisEnd.length) * captionWidth + HAPPIER_DATA_METRICS.columnGapPx;
  const validDomain = validDomainFor(props.domain);
  // Consumer ticks between the ends, dropped where their label would crowd an end or the previous tick.
  const axisTicks = useMemo(() => {
    if (!validDomain || !props.ticks) return [];
    const span = props.domain.end - props.domain.start;
    const room = (label: string) => label.length * captionWidth + HAPPIER_DATA_METRICS.columnGapPx * 2;
    const axisWidth = width === null ? null : width < sideLabelMinWidth ? width
      : lanesLayout ? props.laneLabelPlacement === 'beside' ? width : width - laneLabelWidth - HAPPIER_DATA_METRICS.blockGapPx
      : width - rowLabelWidth - HAPPIER_DATA_METRICS.blockGapPx
        - (rowValuesShown ? rowValueWidth + HAPPIER_DATA_METRICS.blockGapPx : 0);
    const kept: { value: number; fraction: number; label: string; width: number }[] = [];
    let previousEdge = axisWidth === null ? 0 : room(axisStart);
    for (const value of [...props.ticks].sort((a, b) => a - b)) {
      if (!Number.isFinite(value) || value <= props.domain.start || value >= props.domain.end) continue;
      const fraction = (value - props.domain.start) / span;
      const label = props.formatTick ? props.formatTick(value) : format(value);
      if (label === null) continue;
      const labelWidth = room(label);
      if (axisWidth !== null) {
        const center = fraction * axisWidth;
        if (center - labelWidth / 2 < previousEdge || center + labelWidth / 2 > axisWidth - room(axisEnd)) continue;
        previousEdge = center + labelWidth / 2;
      }
      kept.push({ value, fraction, label, width: labelWidth });
    }
    return kept;
  }, [validDomain, props.ticks, props.domain.start, props.domain.end, captionWidth, width, lanesLayout, rowLabelWidth, laneLabelWidth, rowValuesShown, rowValueWidth, sideLabelMinWidth, axisStart, axisEnd, props.formatTick, props.formatValue, text.locale, unknown, props.laneLabelPlacement]);
  // A row is its label line and its proportion bar; rows stack flush, each its own hit area.
  const rowHeight = text.drawn.body.lineHeight + HAPPIER_DATA_METRICS.cellPaddingVerticalPx * 2;
  const sideLabels = width === null || width >= sideLabelMinWidth;
  const besideLabels = lanesLayout && props.laneLabelPlacement === 'beside';
  // Lanes named in a column of their own, left of the plot.
  const labelColumn = sideLabels && !besideLabels;
  const plotWidth = width === null ? null : Math.max(1, width - (labelColumn ? laneLabelWidth + HAPPIER_DATA_METRICS.blockGapPx : 0));
  const marksOf = (interval: IntervalTimelineInterval) => projectIntervalMarks(interval, props.domain);
  // A track is the dense bar on every pointer. On native the whole track is a single target selecting the
  // run under the finger (press and drag), so packed runs never share overlapping targets; its hit area
  // reaches half the gap to the next track, never a taller track (DESIGN.md → touch targets are hit areas).
  // A track holding words beside its marks is a caption line tall, so neighbouring tracks' words never touch.
  // So is a lane of the consumer's own point marks, which stand on the lane's rule.
  const labelled = lanesLayout && (intervalSummary.hasPointMarkLabel || besideLabels || props.renderMarker !== undefined && !hasIntervals);
  const trackHeight = labelled ? Math.max(HAPPIER_DATA_METRICS.laneBarHeightPx, captionLine) : HAPPIER_DATA_METRICS.laneBarHeightPx;
  const trackGap = HAPPIER_DATA_METRICS.laneTrackGapPx;
  // A labelled point holds its mark and its word: after the mark, or before it where the word would pass the plot's end.
  const markLabelPlacement = (interval: IntervalTimelineInterval, mark: { from: number; to: number }) => {
    if (interval.kind !== 'point' || !interval.markLabel) return null;
    const room = (trackHeight / 2 + HAPPIER_DATA_METRICS.axisGapPx + interval.markLabel.length * captionWidth) / (plotWidth ?? 800);
    return mark.from + room <= 1 ? { side: 'after' as const, from: mark.from, to: mark.from + room }
      : { side: 'before' as const, from: mark.from - room, to: mark.from };
  };
  const lanes = useMemo(() => {
    if (!lanesLayout || !validDomain) return [];
    const domain = props.domain;
    const effectivePlotWidth = plotWidth ?? 800;
    const extentOf = (interval: IntervalTimelineInterval) => {
      const mark = laneMarkOf(projectIntervalMarks(interval, domain));
      if (mark === null) return null;
      if (interval.kind !== 'point' || !interval.markLabel) return mark;
      const room = (trackHeight / 2 + HAPPIER_DATA_METRICS.axisGapPx + interval.markLabel.length * captionWidth) / effectivePlotWidth;
      return mark.from + room <= 1 ? { from: mark.from, to: mark.from + room }
        : { from: mark.from - room, to: mark.from };
    };
    return packIntervalLanes(props.intervals, extentOf, HAPPIER_DATA_METRICS.barStubPx / effectivePlotWidth);
  }, [lanesLayout, validDomain, props.intervals, props.domain, plotWidth, trackHeight, captionWidth]);
  // A lane named beside its marks: after its last where its name fits there or there is more room, else before its first.
  const besidePlacement = (lane: PackedLane) => {
    let from = 1;
    let to = 0;
    for (const track of lane.tracks) for (const interval of track) {
      const mark = laneMarkOf(marksOf(interval));
      if (!mark) continue;
      // A point's own word is part of what it draws, so the lane's name stands clear of it.
      const drawn = markLabelPlacement(interval, mark) ?? mark;
      from = Math.min(from, drawn.from); to = Math.max(to, drawn.to);
    }
    if (from > to) return null;
    const plot = plotWidth ?? 800;
    const inset = HAPPIER_DATA_METRICS.axisGapPx * 2;
    const room = (lane.title ?? lane.label).length * captionWidth + inset;
    const after = (1 - to) * plot;
    const before = from * plot;
    return after >= room || after >= before ? { side: 'after' as const, at: to, maxWidth: Math.max(0, after - inset), inset }
      : { side: 'before' as const, at: from, maxWidth: Math.max(0, before - inset), inset };
  };
  const percentOf = (fraction: number) => `${Number((fraction * 100).toFixed(4))}%` as const;
  const nowFraction = lanesLayout && props.now ? resolveHappierDataDomainFraction(props.now.at, props.domain.start, props.domain.end) : null;
  const trackStep = trackHeight + trackGap;
  const requiredHeight = (lanesLayout
    ? lanes.reduce((sum, lane) => sum + lane.tracks.length * trackStep + (sideLabels || besideLabels ? 0 : captionLine) + HAPPIER_DATA_METRICS.blockGapPx, 0)
      + (nowFraction !== null ? captionLine : 0)
    : props.intervals.length * rowHeight) + captionLine + HAPPIER_DATA_METRICS.axisGapPx;
  const heightFits = props.geometry === undefined || Number.isFinite(props.geometry.height) && props.geometry.height >= requiredHeight;
  const showPlot = (props.size ?? 'full') === 'full' && validDomain && axisFits && heightFits && props.intervals.length > 0;
  const valuesLabel = props.valuesLabel ?? localization?.translate('happier.plugin-ui.state.details', 'Details') ?? 'Details';
  const collapseLabel = props.valuesCollapseLabel ?? (props.valuesLabel === undefined
    ? localization?.translate('happier.plugin-ui.state.collapseDetails', 'Collapse') ?? 'Collapse' : valuesLabel);

  const narrowRowStyle = { paddingVertical: HAPPIER_DATA_METRICS.cellPaddingVerticalPx,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: props.theme.colors.divider };
  // A timeline that marks now reads as a calendar: its days stand above the lanes, now beneath them (lab p2sheet-D).
  const axisAbove = lanesLayout && nowFraction !== null;
  const axis = <View aria-hidden importantForAccessibility="no-hide-descendants" testID={props.testID ? `${props.testID}-axis` : undefined}
    style={{ flexDirection: 'row', justifyContent: 'space-between',
      // Under narrow two-line rows the axis keeps a gap of its own, so it never reads as one more row.
      ...(!sideLabels && !lanesLayout ? { marginTop: HAPPIER_DATA_METRICS.axisGapPx } : {}),
      // The axis spans the bars only: past the lane or row labels, and short of a rows timeline's values.
      marginLeft: !sideLabels ? 0 : lanesLayout ? besideLabels ? 0 : laneLabelWidth + HAPPIER_DATA_METRICS.blockGapPx
        : rowLabelWidth + HAPPIER_DATA_METRICS.blockGapPx,
      marginRight: sideLabels && !lanesLayout && rowValuesShown ? rowValueWidth + HAPPIER_DATA_METRICS.blockGapPx : 0 }}>
    <HappierText style={text.caption} tabularNumbers>{axisStart}</HappierText>
    {/* Centred on its position: a label box of its own width, pulled back by half (a zero-width box clips the text). */}
    {axisTicks.map((tick) => <View key={tick.value} style={{ position: 'absolute', left: `${tick.fraction * 100}%`, width: tick.width,
      marginLeft: -tick.width / 2, alignItems: 'center' }}>
      <HappierText style={{ ...text.caption, textAlign: 'center' }} numberOfLines={1} tabularNumbers>{tick.label}</HappierText>
    </View>)}
    <HappierText style={text.caption} tabularNumbers>{axisEnd}</HappierText>
  </View>;
  const timeline = <View testID={props.testID} onLayout={(event: HappierLayoutChangeEvent) => setMeasuredWidth(event.nativeEvent.layout.width)}
    style={{ gap: HAPPIER_DATA_METRICS.blockGapPx }}>
    {props.basis ? <HappierText style={text.caption}>{props.basis}</HappierText> : null}
    {showPlot ? <View testID={props.testID ? `${props.testID}-plot` : undefined} style={lanesLayout ? { gap: HAPPIER_DATA_METRICS.blockGapPx } : undefined}>
      {axisAbove ? axis : null}
      {/* Now: its word on a line of its own above the lanes, its line down through every lane. */}
      {nowFraction !== null ? <View aria-hidden importantForAccessibility="no-hide-descendants"
        testID={props.testID ? `${props.testID}-now` : undefined}
        style={{ position: 'absolute', pointerEvents: 'none', top: axisAbove ? captionLine + HAPPIER_DATA_METRICS.blockGapPx : 0, bottom: axisAbove ? 0 : captionLine + HAPPIER_DATA_METRICS.blockGapPx,
          left: labelColumn ? laneLabelWidth + HAPPIER_DATA_METRICS.blockGapPx : 0, right: 0 }}>
        <View style={{ position: 'absolute', left: `${nowFraction * 100}%`, top: captionLine, bottom: 0,
          width: StyleSheet.hairlineWidth, backgroundColor: props.theme.colors.mutedText }} />
        <HappierText numberOfLines={1} style={{ ...text.caption, position: 'absolute', top: 0, left: `${nowFraction * 100}%`,
          marginLeft: -HAPPIER_DATA_METRICS.axisGapPx }}>{props.now!.label}</HappierText>
      </View> : null}
      {nowFraction !== null ? <View style={{ height: Math.max(0, captionLine - HAPPIER_DATA_METRICS.blockGapPx) }} /> : null}
      {lanesLayout ? lanes.map((lane, laneIndex) => { const beside = besideLabels ? besidePlacement(lane) : null; return <View key={`${laneIndex}:${lane.label}`}
        testID={props.testID ? `${props.testID}-lane-${laneIndex}` : undefined}
        style={labelColumn ? { flexDirection: 'row', alignItems: 'flex-start', gap: HAPPIER_DATA_METRICS.blockGapPx } : besideLabels ? undefined : { gap: HAPPIER_DATA_METRICS.axisGapPx }}>
        {besideLabels ? null : <View aria-hidden importantForAccessibility="no-hide-descendants" style={sideLabels ? { width: laneLabelWidth,
          marginTop: (trackHeight - captionLine) / 2 } : undefined}>
          {lane.glyph || lane.meta ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: HAPPIER_DATA_METRICS.axisGapPx * 2 }}>
            {lane.glyph}
            <HappierText style={{ ...text.caption, color: props.theme.colors.text, flex: 1, minWidth: 0 }} numberOfLines={1}>{lane.title ?? lane.label}</HappierText>
            {lane.meta ? <HappierText style={{ ...text.caption, flexShrink: 0 }} tabularNumbers>{lane.meta}</HappierText> : null}
          </View> : <HappierText style={text.caption} numberOfLines={1}>{lane.title ?? lane.label}</HappierText>}
          {lane.detail ? <HappierText style={{ ...text.caption, color: props.theme.colors.mutedText }} numberOfLines={1}>{lane.detail}</HappierText> : null}
        </View>}
        <View style={{ flex: labelColumn ? 1 : undefined, minWidth: 0, gap: trackGap }}>
          {lane.tracks.map((track, trackIndex) => {
            // Touch: the whole track is one platform-height target. Press and drag selects the run nearest
            // the finger (the chart's scrub), and assistive technology steps through its runs.
            const touchTrack = nativeTarget !== undefined;
            const trackAccessible = track.some(interval => interval.datum?.keyboard !== false);
            const trackSelected = touchTrack ? track.find((interval) => interval.id === selectedId) : undefined;
            const pick = (locationX: number) => {
              if (plotWidth === null || plotWidth <= 0) return;
              const next = selectIntervalTrackRun(track, props.domain, locationX / plotWidth);
              if (next !== null) setSelectedId(next);
            };
            return <View key={trackIndex}
            testID={props.testID ? `${props.testID}-lane-${laneIndex}-track-${trackIndex}` : undefined}
            style={{ height: trackHeight }}
            {...(touchTrack ? {
              hitSlop: { top: trackGap / 2, bottom: trackGap / 2 },
              accessible: trackAccessible, accessibilityRole: 'adjustable' as const,
              'aria-hidden': trackAccessible ? undefined : true,
              importantForAccessibility: trackAccessible ? undefined : 'no-hide-descendants' as const,
              accessibilityLabel: `${lane.label}${lane.tracks.length > 1 ? ` ${trackIndex + 1}` : ''}`,
              accessibilityValue: { text: trackSelected ? describe(trackSelected) : `${trackStops(track).length}` },
              accessibilityActions: [{ name: 'increment' }, { name: 'decrement' }],
              onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) => {
                const next = stepIntervalTrackRun(track, trackSelected?.id ?? null, event.nativeEvent.actionName === 'decrement' ? -1 : 1);
                if (next !== null) setSelectedId(next);
              },
              onStartShouldSetResponder: () => true,
              onResponderGrant: (event: { nativeEvent: { locationX: number } }) => pick(event.nativeEvent.locationX),
              onResponderMove: (event: { nativeEvent: { locationX: number } }) => pick(event.nativeEvent.locationX),
              // A vertical scroll may take the gesture back; the selection made so far stays.
              onResponderTerminationRequest: () => true,
            } : {})}>
            {/* A lane of moments is a quiet rule they stand on (lab p2sheet-D), so a mark far along still belongs to its name. */}
            {labelled ? <View aria-hidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', pointerEvents: 'none', left: 0, right: 0,
              top: trackHeight / 2, height: StyleSheet.hairlineWidth, backgroundColor: props.theme.colors.divider }} /> : null}
            {lane.after && trackIndex === 0 ? <HappierText testID={props.testID ? `${props.testID}-lane-after-${laneIndex}` : undefined} aria-hidden
              importantForAccessibility="no-hide-descendants" numberOfLines={1} tabularNumbers
              style={{ ...text.caption, color: props.theme.colors.mutedText, position: 'absolute', right: 0, top: (trackHeight - captionLine) / 2 }}>{lane.after}</HappierText> : null}
            {beside && trackIndex === 0 ? <HappierText testID={props.testID ? `${props.testID}-lane-label-${laneIndex}` : undefined} aria-hidden
              importantForAccessibility="no-hide-descendants" numberOfLines={1}
              style={{ ...text.caption, position: 'absolute', top: (trackHeight - captionLine) / 2, maxWidth: beside.maxWidth,
                ...(beside.side === 'after' ? { left: percentOf(beside.at), marginLeft: beside.inset }
                  : { right: percentOf(1 - beside.at), marginRight: beside.inset }) }}>{lane.title ?? lane.label}</HappierText> : null}
            {track.map((interval) => {
              const mark = laneMarkOf(marksOf(interval));
              if (mark === null) return null;
              const span = mark.to - mark.from;
              const color = interval.color ?? props.theme.colors.info;
              // A run too short to draw as a span keeps a visible stub; a run with no end draws only its start.
              const place = { position: 'absolute' as const, left: `${mark.from * 100}%` as const, width: span > 0 ? `${span * 100}%` as const : undefined,
                minWidth: span > 0 ? HAPPIER_DATA_METRICS.barStubPx : HAPPIER_DATA_METRICS.lineStrokePx };
              const barHeight = HAPPIER_DATA_METRICS.laneBarHeightPx;
              // A point with domain marker ink (a reset, an ending) draws that marker centred on its moment, as the rows layout does.
              const marker = interval.kind === 'point' && props.renderMarker ? props.renderMarker(interval) : null;
              const placed = markLabelPlacement(interval, mark);
              const dimmed = selectedId !== null && selectedId !== interval.id;
              return <Fragment key={interval.id}>
                {marker !== null ? <View testID={props.testID ? `${props.testID}-interval-${interval.id}` : undefined} aria-hidden
                  importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', left: `${mark.from * 100}%`, top: 0,
                    width: trackHeight, height: trackHeight, marginLeft: -trackHeight / 2, alignItems: 'center', justifyContent: 'center',
                    opacity: dimmed ? 0.55 : 1 }}>{marker}</View>
                : <View testID={props.testID ? `${props.testID}-interval-${interval.id}` : undefined} aria-hidden importantForAccessibility="no-hide-descendants"
                  style={{ ...place, top: (trackHeight - barHeight) / 2, height: barHeight,
                    borderRadius: span > 0 ? HAPPIER_DATA_METRICS.barRadiusPx : 0, overflow: 'hidden', justifyContent: 'center',
                    backgroundColor: color, opacity: selectedId !== null && selectedId !== interval.id ? 0.55 : 1 }}>
                  {interval.pattern === 'hatched' ? <HappierDataHatch theme={props.theme} /> : null}
                </View>}
                {placed ? <HappierText testID={props.testID ? `${props.testID}-mark-label-${interval.id}` : undefined} aria-hidden
                  importantForAccessibility="no-hide-descendants" numberOfLines={1}
                  style={{ ...text.caption, color: props.theme.colors.mutedText, position: 'absolute', top: (trackHeight - captionLine) / 2,
                    opacity: dimmed ? 0.55 : 1,
                    ...(placed.side === 'after'
                      ? { left: `${mark.from * 100}%`, marginLeft: trackHeight / 2 + HAPPIER_DATA_METRICS.axisGapPx }
                      : { right: `${(1 - mark.from) * 100}%`, marginRight: trackHeight / 2 + HAPPIER_DATA_METRICS.axisGapPx }) }}>
                  {interval.markLabel}
                </HappierText> : null}
                {/* Pointer: the target covers the whole track over the ink, one per run. */}
                {touchTrack ? null : <View style={{ ...place, top: 0, height: trackHeight }}>
                  <ChartDatum testID={props.testID ? `${props.testID}-datum-${interval.id}` : undefined}
                    datum={interval.datum ?? { label: fullLabel(interval), value: describe(interval), color }}
                    renderTrigger={interaction => <HappierPressable testID={props.testID ? `${props.testID}-select-${interval.id}` : undefined}
                  accessibilityRole="button" accessibilityLabel={describe(interval)} selected={selectedId === interval.id}
                  accessible={interval.datum?.keyboard !== false} tabIndex={interval.datum?.keyboard === false ? -1 : 0}
                  describedById={interaction.describedBy}
                  hitTarget={trackStep}
                  hitReach={{ top: trackGap / 2, bottom: trackGap / 2, left: 0, right: 0 }}
                  onPress={() => { setSelectedId(interval.id); interaction.onPress(); }} onHoverChange={interaction.onHoverChange}
                  onFocusChange={(focused) => { if (focused) setSelectedId(interval.id); interaction.onFocusChange(focused); }}
                  style={{ height: trackHeight }} />}><View /></ChartDatum></View>}
              </Fragment>;
            })}
          </View>;
          })}
        </View>
      </View>; }) : props.intervals.map((interval) => {
        const { start, end, span } = marksOf(interval);
        const color = interval.color ?? props.theme.colors.info;
        // Wide: label | bar | value on one line (a waterfall). Narrow: the label line (value at its end) above the bar.
        const labelLine = <View style={{ flexDirection: 'row', alignItems: 'center', gap: HAPPIER_DATA_METRICS.axisGapPx * 1.5, minWidth: 0,
          ...(interval.depth ? { paddingLeft: interval.depth * HAPPIER_DATA_METRICS.blockGapPx } : {}),
          ...(sideLabels ? { width: rowLabelWidth } : { alignSelf: 'stretch' }) }}>
            {interval.glyph ? <View aria-hidden importantForAccessibility="no-hide-descendants" style={{ flexShrink: 0 }}>{interval.glyph}</View> : null}
            <HappierText style={{ ...(sideLabels ? text.body : text.caption), flexShrink: 1,
              ...(interval.identifier && props.theme.typography?.code?.fontFamily ? { fontFamily: props.theme.typography.code.fontFamily } : {}) }}
              numberOfLines={1}>{interval.labelLead ? <HappierText style={{ color: props.theme.colors.mutedText }}>{`${interval.labelLead} `}</HappierText> : null}{interval.label}</HappierText>
            {interval.flag ? <HappierText testID={props.testID ? `${props.testID}-flag-${interval.id}` : undefined}
              style={{ ...text.captionStrong, color: props.theme.statusText?.danger ?? props.theme.colors.danger, flexShrink: 0 }}>{interval.flag}</HappierText> : null}
            {!sideLabels && interval.value ? <HappierText style={{ ...text.caption, marginLeft: 'auto', flexShrink: 0 }} tabularNumbers>{interval.value}</HappierText> : null}
          </View>;
        const valueCell = sideLabels && rowValuesShown ? <HappierText style={{ ...text.caption, width: rowValueWidth, textAlign: 'right' }}
          numberOfLines={1} tabularNumbers>{interval.value ?? ''}</HappierText> : null;
        // Narrow, a row is two lines (its label and time, then its bar): each row stands between hairlines with its
        // own breath, so a bar reads as its label's and never as the next row's or the axis (lab dbCapture-tracep).
        const visual = <View aria-hidden importantForAccessibility="no-hide-descendants"
          style={sideLabels ? { flexDirection: 'row', alignItems: 'center', gap: HAPPIER_DATA_METRICS.blockGapPx } : narrowRowStyle}>
            {labelLine}
            <View style={{ height: HAPPIER_DATA_METRICS.proportionHeightPx, ...(sideLabels ? { flex: 1, minWidth: 0 } : { marginTop: HAPPIER_DATA_METRICS.axisGapPx }) }}>
              <View style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 1, backgroundColor: props.theme.colors.divider }} />
              {span !== null ? <View
                testID={props.testID ? `${props.testID}-interval-${interval.id}` : undefined}
                style={{ position: 'absolute', left: `${span.from * 100}%`, width: `${(span.to - span.from) * 100}%`,
                  height: HAPPIER_DATA_METRICS.proportionHeightPx, borderRadius: HAPPIER_DATA_METRICS.barRadiusPx, overflow: 'hidden', backgroundColor: color }}>
                {interval.pattern === 'hatched' ? <HappierDataHatch theme={props.theme} /> : null}
              </View> : null}
              {start !== null ? <View testID={props.testID ? `${props.testID}-start-${interval.id}` : undefined}
                style={{ position: 'absolute', left: `${start * 100}%`, ...(props.renderMarker ? {} : {
                  width: HAPPIER_DATA_METRICS.lineStrokePx, height: HAPPIER_DATA_METRICS.proportionHeightPx, backgroundColor: color }) }}>
                {props.renderMarker?.(interval)}
              </View> : null}
              {end !== null ? <View testID={props.testID ? `${props.testID}-end-${interval.id}` : undefined}
                // The end mark closes the bar from inside, so an interval that runs to the domain's end never spills past the plot.
                style={{ position: 'absolute', left: `${end * 100}%`, marginLeft: -HAPPIER_DATA_METRICS.lineStrokePx * end, width: HAPPIER_DATA_METRICS.lineStrokePx,
                  height: HAPPIER_DATA_METRICS.proportionHeightPx, backgroundColor: color }} /> : null}
            </View>
            {valueCell}
          </View>;
        return <ChartDatum key={interval.id} testID={props.testID ? `${props.testID}-datum-${interval.id}` : undefined}
          datum={interval.datum ?? { label: fullLabel(interval), value: describe(interval), color }}
          renderTrigger={interaction => <HappierPressable testID={props.testID ? `${props.testID}-select-${interval.id}` : undefined}
          accessibilityRole="button" accessibilityLabel={describe(interval)} selected={selectedId === interval.id}
          accessible={interval.datum?.keyboard !== false} tabIndex={interval.datum?.keyboard === false ? -1 : 0}
          describedById={interaction.describedBy}
          onPress={() => { setSelectedId(interval.id); interaction.onPress(); }} onHoverChange={interaction.onHoverChange}
          onFocusChange={(focused) => { if (focused) setSelectedId(interval.id); interaction.onFocusChange(focused); }}
          hitReach={{ top: 0, bottom: 0 }}
          style={{ minHeight: rowHeight, justifyContent: 'center' }}>
          {visual}
        </HappierPressable>}>{visual}</ChartDatum>;
      })}
      {axisAbove ? null : axis}
    </View> : null}
    {selected ? <HappierText testID={props.testID ? `${props.testID}-readout` : undefined} style={text.captionStrong}
      accessibilityLiveRegion="polite" tabularNumbers>{describe(selected)}</HappierText> : null}
    {/* The plot already lists every interval as a selectable row; its exact table waits behind Details
        (as in StackedSeriesChart) instead of repeating the same runs as text. Without a plot the rows are the body. */}
    {showPlot ? <HappierDataValuesToggle theme={props.theme} testID={props.testID ? `${props.testID}-values-toggle` : undefined}
      label={valuesExpanded ? collapseLabel : valuesLabel} expanded={valuesExpanded}
      onPress={() => setValuesExpanded((value) => !value)} style={{ alignSelf: 'flex-end' }} /> : null}
    {showPlot && !valuesExpanded ? null : <HappierDataRows theme={props.theme} label={props.label} testID={props.testID ? `${props.testID}-values` : undefined}
      density={props.size === 'inline' || props.size === 'tile' ? 'compact' : 'comfortable'}
      rowIds={props.intervals.map((interval) => interval.id)}
      renderRow={(_row, visual, index) => {
        const interval = props.intervals[index]!;
        return interval.datum ? <ChartDatum datum={interval.datum}
          testID={props.testID ? `${props.testID}-values-datum-${interval.id}` : undefined}>{visual}</ChartDatum> : visual;
      }}
      columns={[...(lanesLayout ? [{ label: props.laneLabel ?? '' }] : []), { label: props.label },
        { label: hasIntervals ? `${startLabel} – ${endLabel}` : startLabel }, { label: '' }]}
      rows={props.intervals.map(rowValues)} />}
  </View>;
  return pageSection?.framed || pageSection?.flushRows
    ? <HappierContentInset style={pageSection.framed ? { paddingVertical: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx } : undefined}>{timeline}</HappierContentInset>
    : timeline;
}
