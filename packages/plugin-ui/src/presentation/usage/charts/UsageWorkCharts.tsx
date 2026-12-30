import { useMemo } from 'react';
import { View } from 'react-native';
import { Circle, G, Path, Rect } from 'react-native-svg';

import { HappierText, useHappierTextPresentation } from '../../text/Text.js';
import { HappierSkeletonBlock } from '../../feedback/Skeleton.js';
import { useOptionalHappierUiPalette } from '../../../environment/context.js';
import { ChartDatum, ChartDrawing, ChartMark, ChartPlotHitTarget, findTopChartMark, type ChartMarkBounds } from '../../data/ChartDatum.js';
import { formatHappierDataValue, formatHappierDataValueWithPrecision } from '../../data/dataModel.js';
import {
  UsageDecorativeSvg as Svg,
  UsageChartCaption, UsageChartColumn, UsageChartRowMarks, UsageChartValues, USAGE_CHART_ROW_MARK_SLOT_PX, resolveUsageChartInk, usageChartFitText, usageChartMix, usageChartRound as r1, usageSmoothPath,
  useUsageChartSvgText, useUsageChartWidth, type UsageChartAgent, type UsageChartBaseProps, type UsageChartValuesLabels,
} from './chartKit.js';
import type { UsagePlanetSlot } from './usagePlanetSlot.js';

function indexAgentsById(agents: readonly UsageChartAgent[]): ReadonlyMap<string, UsageChartAgent> {
  const map = new Map<string, UsageChartAgent>();
  for (let i = 0; i < agents.length; i += 1) {
    const agent = agents[i]!;
    if (!map.has(agent.id)) map.set(agent.id, agent);
  }
  return map;
}

/* ═════ Your planet (new body): a data portrait, each visual property a labelled figure ═════ */

export type UsagePortraitModel = Readonly<{
  /** Each input is absent when it is not known or not shared; its property then rests at its neutral value. */
  activeDays?: Readonly<{ active: number; of: number }>;
  peakParallel?: number;
  streak?: Readonly<{ current: number; best: number | null }>;
}>;
export type UsagePortraitLabels = Readonly<{
  rows: Readonly<{ light: string; halo: string; trail: string }>;
  activeDays: (active: number, of: number) => string;
  peak: (count: number) => string;
  streak: (days: number) => string;
  notShared: string;
  lightNote: string; lightRest: string;
  haloNote: string; haloRest: string;
  trailNote: (best: number | null) => string; trailRest: string;
}>;
/** Halo is full at this many turns at once; the label says so ("of 8"). */
const PORTRAIT_HALO_FULL_AT = 8;

/**
 * The portrait's frame at a width: the figures sit beside the planet down to a half-width page cell (lab `ppalign`);
 * only a phone column stacks them, and a narrow body draws a smaller planet.
 */
function resolveUsagePlanetPortraitLayout(width: number | null): Readonly<{ stacked: boolean; size: number }> {
  return { stacked: width !== null && width < 400, size: width !== null && width < 520 ? 180 : 220 };
}

/**
 * `pending`: the portrait before its facts, for a first read: the same frame and rows at the width it is given, the
 * planet a skeleton disc at its drawn radius and each figure a skeleton bar in its line, so the facts land in place.
 */
export function UsagePlanetPortrait(props: UsageChartBaseProps & Readonly<{ model: UsagePortraitModel; labels: UsagePortraitLabels; renderPlanet?: UsagePlanetSlot;
  pending?: boolean }>) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const ink = resolveUsageChartInk(props.theme, props.paint);
  const text = useUsageChartSvgText(props.theme).styles;
  const { metricScale } = useHappierTextPresentation({});
  const skeleton = useOptionalHappierUiPalette(props.theme)?.skeleton ?? props.theme.colors.control;
  const { model, labels } = props;
  const { stacked: phone, size } = resolveUsagePlanetPortraitLayout(width);
  const rise = model.activeDays ? 0.35 + 0.65 * (model.activeDays.active / Math.max(1, model.activeDays.of)) : 0.68;
  const halo = model.peakParallel !== undefined ? Math.min(1, model.peakParallel / PORTRAIT_HALO_FULL_AT) : 0;
  const tail = model.streak && model.streak.best ? (model.streak.current / model.streak.best) * 0.9 : 0;
  const rows = [
    { key: 'light', name: labels.rows.light, value: model.activeDays ? labels.activeDays(model.activeDays.active, model.activeDays.of) : labels.notShared, note: model.activeDays ? labels.lightNote : labels.lightRest },
    { key: 'halo', name: labels.rows.halo, value: model.peakParallel !== undefined ? labels.peak(model.peakParallel) : labels.notShared, note: model.peakParallel !== undefined ? labels.haloNote : labels.haloRest },
    { key: 'trail', name: labels.rows.trail, value: model.streak ? labels.streak(model.streak.current) : labels.notShared, note: model.streak ? labels.trailNote(model.streak.best) : labels.trailRest },
  ];
  return <View testID={props.testID} onLayout={onLayout} style={{ flexDirection: phone ? 'column' : 'row', alignItems: phone ? 'stretch' : 'center', gap: 20, minWidth: 0 }}>
    {props.pending ? <View style={{ width: size, height: size, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' }}>
      <HappierSkeletonBlock color={skeleton} width={size * 0.6} height={size * 0.6} radius={size * 0.3} />
    </View> : <ChartDrawing accessibilityLabel={props.label} style={{ width: size, height: size, alignSelf: 'center' }}>
      {/* Light is the lit part alone: a few active days are a crescent, as lab u3leg-PL draws low light, never a faded
          whole disc that reads muddy in dark (VISUAL-344 N5). */}
      {props.renderPlanet?.({ size, radius: size * 0.3, halo, tail, rise, rotate: -0.7, style: 'rich' })}
      <ChartMark testID={props.testID ? `${props.testID}-portrait` : undefined} bounds={{ x: 0, y: 0, width: size, height: size }}
        datum={{ label: props.label, value: rows.map(row => `${row.name}: ${row.value}`).join(' · '), color: props.paint.accent }} />
    </ChartDrawing>}
    <View style={{ flex: phone ? undefined : 1, minWidth: 0 }}>
      {rows.map((row, index) => <View key={row.key} style={{ flexDirection: 'row', gap: 16, paddingVertical: 10, borderTopWidth: index === 0 ? 0 : 1, borderColor: ink.grid }}>
        <HappierText style={{ ...text.body, color: props.theme.colors.mutedText, width: 48 * metricScale }}>{row.name}</HappierText>
        <View style={{ flex: 1, minWidth: 0 }}>
          {props.pending ? <View>
            <HappierText style={{ ...text.strong, opacity: 0 }}>{' '}</HappierText>
            <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'center' }}>
              <HappierSkeletonBlock color={skeleton} width="40%" height={Math.round((text.strong.lineHeight ?? props.theme.typography.body.lineHeight) * 0.6)} radius={4} />
            </View>
          </View> : <ChartDatum datum={{ label: row.name, value: row.value, subtitle: row.note, color: props.paint.accent }}
            testID={props.testID ? `${props.testID}-${row.key}` : undefined}>
            <HappierText tabularNumbers style={text.strong}>{row.value}</HappierText>
            <HappierText style={text.caption}>{row.note}</HappierText>
          </ChartDatum>}
        </View>
      </View>)}
    </View>
  </View>;
}

/* ═════ Personal records (Recap · Style Personal records): in-period observed bests ═════ */

export type UsageRecordsModel = readonly Readonly<{ id: string; title: string; detail: string; value: string }>[];

/** `caption` says which bests these are, under the list. */
export function UsagePersonalRecords(props: UsageChartBaseProps & Readonly<{ model: UsageRecordsModel; caption?: string }>) {
  const ink = resolveUsageChartInk(props.theme, props.paint);
  const text = useUsageChartSvgText(props.theme).styles;
  return <UsageChartColumn testID={props.testID}>
    <View accessibilityLabel={props.label}>
      {props.model.map((record, index) => <View key={record.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderTopWidth: index === 0 ? 0 : 1, borderColor: ink.grid }}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <HappierText style={text.body}>{record.title}</HappierText>
          <HappierText style={text.caption}>{record.detail}</HappierText>
        </View>
        <HappierText tabularNumbers style={text.strong}>{record.value}</HappierText>
      </View>)}
    </View>
    {props.caption ? <UsageChartCaption theme={props.theme}>{props.caption}</UsageChartCaption> : null}
  </UsageChartColumn>;
}

/* ═════ Steering by Agent (Human loop · Style tide): accepted steers by hour per Agent, phone answers as dots ═════ */

export type UsageSteeringTideModel = Readonly<{
  /** The owner's Night shift window, drawn as a quiet wash; null when not set. */
  night: Readonly<{ fromHour: number; toHour: number }> | null;
  rows: readonly Readonly<{
    agentId: string | null;
    /** Accepted steers in each hour of the day (24). */
    steersByHour: readonly (number | null)[];
    /** Permission answers given from a phone (iOS/Android) in each hour (24). */
    phoneAnswersByHour: readonly (number | null)[];
    steers: number | null; busyMs: number | null; perBusyHour: number | null; phoneAnswers: number | null;
  }>[];
}>;
export type UsageSteeringTideLabels = Readonly<{
  clock: (hour: number) => string; unknownAgent: string;
  perBusyHourHeader: string; fromPhoneHeader: string; perBusyHourUnit: string; answers: string;
  rate: (value: number | null) => string; detail: (steers: number | null, busyMs: number | null) => string; count: (value: number | null) => string;
  caption: string;
  /** The one line the Agents nobody steered or answered from a phone fold into ("Not steered: Claude, Codex"). */
  unsteered: (names: readonly string[]) => string;
  values: UsageChartValuesLabels & Readonly<{ agentColumn: string; steersColumn: string }>;
}>;

export function UsageSteeringTide(props: UsageChartBaseProps & Readonly<{ agents: readonly UsageChartAgent[]; model: UsageSteeringTideModel; labels: UsageSteeringTideLabels }>) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const ink = resolveUsageChartInk(props.theme, props.paint);
  const svgText = useUsageChartSvgText(props.theme);
  const text = svgText.styles;
  const { metricScale } = useHappierTextPresentation({});
  const phone = width !== null && width < 720 * metricScale;
  // Only the Agents someone steered or answered from a phone get a lane; the busy rest fold into one line, and the values
  // keep every Agent (USAGE-ACCEPT 1121 #5: sixteen flat lanes for one steered Agent).
  const steered = (row: UsageSteeringTideModel['rows'][number]) => (row.steers ?? 0) > 0 || (row.phoneAnswers ?? 0) > 0;
  const steeredRows: UsageSteeringTideModel['rows'][number][] = [];
  const unsteeredRows: UsageSteeringTideModel['rows'][number][] = [];
  for (let i = 0; i < props.model.rows.length; i += 1) {
    const row = props.model.rows[i]!;
    if (steered(row)) steeredRows.push(row);
    else unsteeredRows.push(row);
  }
  const rows = steeredRows.length > 0 ? steeredRows : props.model.rows;
  const folded = steeredRows.length > 0 ? unsteeredRows : [];
  const rowHeight = phone ? 46 : 52;
  const height = rows.length * rowHeight + 22;
  const hasRate = rows.some(row => row.perBusyHour !== null);
  const hasPhoneAnswers = rows.some(row => row.phoneAnswers !== null);
  const hasPhoneValues = hasPhoneAnswers || props.model.rows.some(row => row.phoneAnswersByHour.some(value => value !== null));
  const figuresWidth = phone || (!hasRate && !hasPhoneAnswers) ? 0 : 300 * metricScale;
  const agentsById = indexAgentsById(props.agents);
  const name = (id: string | null) => {
    const agent = id === null ? undefined : agentsById.get(id);
    return agent?.shortName ?? agent?.name ?? (id ?? props.labels.unknownAgent);
  };
  const agentMark = (id: string | null) => (id === null ? undefined : agentsById.get(id)?.mark);
  const laneName = (row: UsageSteeringTideModel['rows'][number]) => {
    const agent = name(row.agentId);
    return row.perBusyHour === null && row.steers !== null ? `${agent} · ${props.labels.detail(row.steers, null)}` : agent;
  };
  const colour = (id: string | null) => (id === null ? undefined : agentsById.get(id))?.color ?? ink.neutral;
  let max = 1;
  for (let i = 0; i < rows.length; i += 1) {
    const hours = rows[i]!.steersByHour;
    for (let h = 0; h < hours.length; h += 1) {
      const value = hours[h];
      if (value !== null && value !== undefined && value > max) max = value;
    }
  }
  const chartWidth = width === null ? 0 : figuresWidth > 0 ? width - figuresWidth - 24 : width;
  const markSlot = !phone && rows.some((row) => agentMark(row.agentId)) ? USAGE_CHART_ROW_MARK_SLOT_PX : 0;
  const axis = phone ? 0 : 98 + markSlot;
  const plot = chartWidth - axis;
  const night = props.model.night;
  const nightSpans = !night ? [] : night.fromHour > night.toHour ? [[0, night.toHour], [night.fromHour, 24]] : [[night.fromHour, night.toHour]];
  const wash = usageChartMix(props.theme.colors.text, props.paint.paper, 0.04);
  const maxRate = Math.max(1, ...rows.map((row) => row.perBusyHour ?? 0));
  return <UsageChartColumn testID={props.testID} onLayout={onLayout}>
    <View style={{ flexDirection: 'row', gap: 24 }}>
      <ChartDrawing style={{ height, width: chartWidth || undefined }} accessibilityLabel={props.label}>
        {width !== null ? <Svg width={chartWidth} height={height}>
          {nightSpans.map(([from, to], index) => <Rect key={`n${index}`} x={r1(axis + (from! / 24) * plot)} y={0} width={r1(((to! - from!) / 24) * plot)} height={height - 18} rx={6} fill={wash} />)}
          {rows.map((row, index) => {
            const base = (index + 1) * rowHeight - 6, amplitude = rowHeight * 0.72;
            const points = row.steersByHour.map((value, hour) => [axis + ((hour + 0.5) / 24) * plot, base - Math.pow((value ?? 0) / max, 0.6) * amplitude] as const);
            // Missing input observations have no curve, rather than a measured zero line.
            const curve = row.steersByHour.some(value => value !== null) ? usageSmoothPath(points) : null;
            return <G key={row.agentId ?? 'unknown'}>
              {curve ? <Path d={`${curve}L${r1(axis + (23.5 / 24) * plot)},${base}L${r1(axis + (0.5 / 24) * plot)},${base}Z`} fill={colour(row.agentId)} fillOpacity={0.14} /> : null}
              {curve ? <Path d={curve} fill="none" stroke={colour(row.agentId)} strokeWidth={1.4} /> : null}
              <Path d={`M${axis},${base}H${axis + plot}`} stroke={ink.base} strokeWidth={1} />
              {row.phoneAnswersByHour.flatMap((answers, hour) => Array.from({ length: answers === null ? 0 : Math.min(4, Math.round(answers / 2)) }, (_, j) =>
                <Circle key={`${hour}-${j}`} cx={r1(points[hour]![0])} cy={r1(points[hour]![1] - 5 - j * 4.4)} r={1.6} fill={ink.text} fillOpacity={0.7} />))}
              {phone ? svgText.draw({ x: 4, y: base - amplitude + 6, text: laneName(row), tone: 'strong', size: 'body', halo: props.paint.paper })
                : svgText.draw({ x: markSlot, y: base - 6, text: laneName(row), tone: 'strong', size: 'body' })}
            </G>;
          })}
          {[0, 6, 12, 18].map((hour) => svgText.draw({ x: axis + (hour / 24) * plot, y: height - 3, text: props.labels.clock(hour) }, `t${hour}`))}
        </Svg> : null}
        {markSlot > 0 ? <UsageChartRowMarks rows={rows.map((row, index) => ({ key: row.agentId ?? 'unknown', mark: agentMark(row.agentId), center: (index + 1) * rowHeight - 16 }))} /> : null}
        {width !== null ? <ChartPlotHitTarget width={chartWidth} height={height} testID={props.testID ? `${props.testID}.plot` : undefined}
          hitAt={(x, y) => {
            const index = Math.floor(y / rowHeight);
            const hour = Math.floor((x - axis) / plot * 24);
            const row = rows[index];
            const steers = row?.steersByHour[hour] ?? null;
            const answers = row?.phoneAnswersByHour[hour] ?? null;
            if (!row || (steers === null && answers === null)) return undefined;
            const phoneCount = answers === null ? '' : `${props.labels.fromPhoneHeader}: ${props.labels.count(answers)}`;
            return { key: `${index}-${hour}`, testID: props.testID ? `${props.testID}-hour-${index}-${hour}` : undefined,
              bounds: { x: axis + hour / 24 * plot, y: index * rowHeight, width: plot / 24, height: rowHeight },
              datum: { keyboard: false, label: `${props.label} · ${name(row.agentId)} · ${props.labels.clock(hour)}`,
                value: steers === null ? phoneCount : props.labels.count(steers),
                ...(steers !== null && answers !== null ? { subtitle: phoneCount } : {}), color: colour(row.agentId) } };
          }} /> : null}
      </ChartDrawing>
      {figuresWidth > 0 && width !== null ? <View style={{ width: figuresWidth }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
          {hasRate ? <HappierText style={text.caption}>{props.labels.perBusyHourHeader}</HappierText> : null}
          {hasPhoneAnswers ? <HappierText style={text.caption}>{props.labels.fromPhoneHeader}</HappierText> : null}
        </View>
        {rows.map((row) => <View key={row.agentId ?? 'unknown'} style={{ height: rowHeight, flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: 1, borderColor: ink.grid }}>
          {row.perBusyHour !== null ? <HappierText tabularNumbers style={{ ...text.strong, width: 32 * metricScale }}>{props.labels.rate(row.perBusyHour)}</HappierText> : null}
          {row.perBusyHour !== null ? <View style={{ flex: 1, gap: 4 }}>
            <View style={{ height: 4, borderRadius: 2, backgroundColor: ink.track, overflow: 'hidden' }}>
              <View style={{ width: `${Math.round(Math.min(1, row.perBusyHour / maxRate) * 100)}%`, height: 4, borderRadius: 2, backgroundColor: colour(row.agentId) }} />
            </View>
            {row.steers !== null ? <HappierText style={text.caption} numberOfLines={1}>{props.labels.detail(row.steers, row.busyMs)}</HappierText> : null}
          </View> : null}
          {row.phoneAnswers !== null ? <View style={{ alignItems: 'flex-end', minWidth: 52 }}>
            <HappierText tabularNumbers style={text.strong}>{props.labels.count(row.phoneAnswers)}</HappierText>
            <HappierText style={text.caption}>{props.labels.answers}</HappierText>
          </View> : null}
        </View>)}
      </View> : null}
    </View>
    {phone && hasRate ? <View>{rows.flatMap(row => row.perBusyHour === null ? [] : [
      <View key={row.agentId ?? 'unknown'} style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, paddingVertical: 6, borderTopWidth: 1, borderColor: ink.grid }}>
        <HappierText style={{ ...text.body, flex: 1 }}>{name(row.agentId)}</HappierText>
        <HappierText tabularNumbers style={text.strong}>{props.labels.rate(row.perBusyHour)}</HappierText>
        <HappierText style={text.caption}>{props.labels.perBusyHourUnit}</HappierText>
      </View>,
    ])}</View> : null}
    {folded.length ? <HappierText style={text.caption} testID={props.testID ? `${props.testID}-unsteered` : undefined}>
      {props.labels.unsteered(folded.map((row) => name(row.agentId)))}</HappierText> : null}
    <UsageChartValues reading={props.labels.caption} theme={props.theme} label={props.label} labels={props.labels.values} testID={props.testID}
      hasRows={props.model.rows.some((row) => row.steersByHour.length > 0)}
      table={() => ({ columns: [{ label: props.labels.values.agentColumn }, { label: props.labels.values.steersColumn },
        ...(hasPhoneValues ? [{ label: props.labels.fromPhoneHeader }] : [])],
        rows: props.model.rows.flatMap(row => row.steersByHour.map((steers, hour) => {
          const answers = row.phoneAnswersByHour[hour] ?? null;
          return [`${name(row.agentId)} · ${props.labels.clock(hour)}`, steers === null ? '' : props.labels.count(steers),
            ...(hasPhoneValues ? [answers === null ? '' : props.labels.count(answers)] : [])];
        })) })} />
  </UsageChartColumn>;
}

/* ═════ Run length (new body): closed-turn wall time per Agent, its distribution, median and p90 ═════ */

export type UsageRunLengthModel = Readonly<{
  rows: readonly Readonly<{ agentId: string | null; samples: number; medianMs: number; p90Ms: number; durationsMs: readonly number[] }>[];
  openCount: number | null;
  croppedCount: number | null;
}>;
export type UsageRunLengthLabels = Readonly<{
  duration: (ms: number) => string; unknownAgent: string;
  /** "p90 38 min · 18,420". */
  detail: (p90Ms: number, samples: number) => string;
  ticks: Readonly<{ minute: string; tenMinutes: string; hour: string; fourHours: string }>;
  caption: string;
  coverage?: Readonly<{ closed: (count: number) => string; open: (count: number) => string; cropped: (count: number) => string; emptyTitle?: string }>;
  values: UsageChartValuesLabels & Readonly<{ agentColumn: string; medianColumn: string; p90Column: string; samplesColumn: string; formatCount: (count: number) => string }>;
}>;
/**
 * The axis runs from the shortest median to the longest plotted duration, on a log scale, so every median and p90 sits
 * where it is (82F F2: a fixed 20 s floor pinned 14 of 15 real medians to the axis start). Its ends snap outward to the
 * nearest of these rules when one is in reach; a sub-second start or a run past four hours opens the axis at the value itself.
 */
function runLengthScale(medians: readonly number[], values: readonly number[], rules: readonly (readonly [number, string])[]) {
  const first = rules[0]![0];
  // The axis opens at the shortest median (sub-second included), not the single shortest turn: a few instant turns
  // would otherwise stretch it across decades nobody's typical turn reaches; they rest at its start (82F review).
  const startAt = medians.filter(value => value > 0);
  const positive = values.filter(value => value > 0);
  const smallest = startAt.length ? Math.min(...startAt) : positive.length ? Math.min(...positive) : first;
  const largest = positive.length ? Math.max(...positive) : first;
  let lo = [...rules].reverse().find(([ms]) => ms <= smallest)?.[0] ?? smallest;
  let hi = rules.find(([ms]) => ms >= largest)?.[0] ?? largest;
  // One measured duration (or several equal ones) still needs a span: the next rule out, or a decade.
  if (hi <= lo) hi = rules.find(([ms]) => ms > lo)?.[0] ?? lo * 10;
  if (lo >= hi) lo = hi / 10;
  return { lo, hi, ticks: rules.filter(([ms]) => ms >= lo && ms <= hi) };
}
const RUN_SECOND_MS = 1_000;
/** Dots sit in columns of this width; a busier column stacks its dots outward from the row's centre line. */
const RUN_COLUMN_PX = 4.2;
/** A row shows its distribution as this many equal-share dots (the lab's 1 in 40); fewer turns show one dot each. */
const RUN_DOTS_PER_ROW = 40;

type UsageRunLengthProps = UsageChartBaseProps & Readonly<{
  agents: readonly UsageChartAgent[];
  model: UsageRunLengthModel;
  labels: UsageRunLengthLabels;
  style?: 'runLength' | 'galaxy';
  renderPlanet?: UsagePlanetSlot;
}>;

function UsageRunGalaxyDrawing({ width, height, rows, color, label, testID, renderPlanet }: Readonly<{
  width: number; height: number; rows: UsageRunLengthModel['rows'];
  color: (agentId: string | null) => string; label: string; testID?: string; renderPlanet?: UsagePlanetSlot;
}>) {
  // Order by the admitted durations, never by the underlying turn chronology.
  const observations = rows.flatMap(row => row.durationsMs.map(ms => ({ ms, agentId: row.agentId })))
    .sort((a, b) => a.ms - b.ms || (a.agentId ?? '').localeCompare(b.agentId ?? ''));
  const paths = new Map<string | null, string[]>();
  const cx = width / 2;
  const cy = height / 2;
  const reach = Math.min(cx, cy / 0.58) - 7;
  const maximum = Math.log1p(observations.at(-1)?.ms ?? 0) || 1;
  observations.forEach(({ ms, agentId }, index) => {
    const progress = index / observations.length;
    const angle = progress * 3.2 * Math.PI + (index % 2) * Math.PI;
    const orbit = 17 + progress * Math.max(0, reach - 17);
    const x = r1(cx + orbit * Math.cos(angle));
    const y = r1(cy + 0.58 * orbit * Math.sin(angle));
    const radius = r1(0.8 + (Math.log1p(ms) / maximum) * 3.2);
    const marks = paths.get(agentId) ?? [];
    marks.push(`M${r1(x - radius)},${y}a${radius},${radius} 0 1 0 ${2 * radius},0a${radius},${radius} 0 1 0 ${-2 * radius},0Z`);
    paths.set(agentId, marks);
  });
  return <View testID={testID} style={{ width, height }}>
    <Svg width={width} height={height} accessibilityLabel={label}>
      {[...paths].map(([id, marks]) => <Path key={id ?? 'unknown'} d={marks.join('')} fill={color(id)} fillOpacity={0.82} />)}
    </Svg>
    {renderPlanet ? <View pointerEvents="none" style={{ position: 'absolute', left: cx - 18, top: cy - 18 }}>
      {renderPlanet({ size: 36, radius: 11, halo: 0.8, tail: 0, rise: 1, rotate: 0, style: 'rich' })}
    </View> : null}
  </View>;
}

export function UsageRunLength(props: UsageRunLengthProps) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const ink = resolveUsageChartInk(props.theme, props.paint);
  const svgText = useUsageChartSvgText(props.theme);
  const rows = props.model.rows;
  // A narrow card says each Agent's line above its distribution, which then takes the whole width (lab u3how-P).
  const narrow = width !== null && width < 460;
  const rowHeight = narrow ? 46 : 34;
  const plotCenter = narrow ? 32 : rowHeight / 2 + 2;
  const galaxy = props.style === 'galaxy';
  const quantiles = useMemo(() => galaxy ? [] : rows.map(row => {
    // Every closed turn contributes to the quantiles. Equal shares keep heavy rows readable.
    const sorted = [...row.durationsMs].sort((a, b) => a - b);
    const count = Math.min(sorted.length, RUN_DOTS_PER_ROW);
    return Array.from({ length: count }, (_, at) => sorted[Math.floor((at + 0.5) / count * sorted.length)]!);
  }), [rows, galaxy]);
  const height = galaxy ? 184 : rows.length * rowHeight + 24;
  const agentsById = indexAgentsById(props.agents);
  const name = (id: string | null) => {
    const agent = id === null ? undefined : agentsById.get(id);
    return agent?.shortName ?? agent?.name ?? (id ?? props.labels.unknownAgent);
  };
  // Names are drawn semibold in the body role; the column fits the longest one (up to a quarter of the card) so a long
  // Agent name never runs into the distribution.
  const textWidth = (value: string, size: number | undefined, factor = 0.56) => value.length * (size ?? 13) * factor;
  const nameWidth = Math.ceil(Math.max(0, ...rows.map((row) => textWidth(name(row.agentId), svgText.styles.body.fontSize, 0.62))) + 12);
  const agentMark = (id: string | null) => (id === null ? undefined : agentsById.get(id)?.mark);
  const markSlot = !galaxy && rows.some((row) => agentMark(row.agentId)) ? USAGE_CHART_ROW_MARK_SLOT_PX : 0;
  const label = narrow ? 0 : markSlot + (width === null ? 92 : Math.max(92, Math.min(Math.round(width / 4), nameWidth)));
  // Each row states its median with p90 and the closed-turn count beneath it (lab u3 Run length).
  const right = narrow ? 0 : Math.min(190, Math.max(48, Math.ceil(Math.max(0, ...rows.flatMap((row) => [
    textWidth(props.labels.duration(row.medianMs), svgText.styles.body.fontSize),
    textWidth(props.labels.detail(row.p90Ms, row.samples), svgText.fontSize)])) + 10)));
  const colour = (id: string | null) => (id === null ? undefined : agentsById.get(id))?.color ?? ink.neutral;
  const exactDuration = (ms: number) => formatHappierDataValueWithPrecision(`${formatHappierDataValue(ms, svgText.styles.locale)} ms`, props.labels.duration(ms));
  const coverage = props.labels.coverage;
  const excluded = coverage ? [
    props.model.openCount !== null && props.model.openCount > 0 ? coverage.open(props.model.openCount) : null,
    props.model.croppedCount !== null && props.model.croppedCount > 0 ? coverage.cropped(props.model.croppedCount) : null,
  ].filter(Boolean) : [];
  if (rows.length === 0) return excluded.length ? <UsageChartColumn testID={props.testID}>
    {coverage?.emptyTitle ? <HappierText style={svgText.styles.strong}>{coverage.emptyTitle}</HappierText> : null}
    <UsageChartCaption theme={props.theme}>{excluded.join(' · ')}</UsageChartCaption>
  </UsageChartColumn> : null;
  const reading = [
    coverage?.closed(rows.reduce((count, row) => count + row.samples, 0)),
    ...excluded,
    props.labels.caption,
  ].filter(Boolean).join(' · ');
  return <UsageChartColumn testID={props.testID} onLayout={onLayout}>
    <ChartDrawing style={{ height }} accessibilityLabel={props.label}>
      {width === null ? null : galaxy ? <UsageRunGalaxyDrawing width={width} height={height} rows={rows}
        color={colour} label={props.label} testID={props.testID ? `${props.testID}-spiral` : undefined} renderPlanet={props.renderPlanet} />
        : (() => {
        const plot = width - label - right;
        const rules = [[RUN_SECOND_MS, props.labels.duration(RUN_SECOND_MS)], [10 * RUN_SECOND_MS, props.labels.duration(10 * RUN_SECOND_MS)],
          [60_000, props.labels.ticks.minute], [600_000, props.labels.ticks.tenMinutes], [3_600_000, props.labels.ticks.hour],
          [4 * 3_600_000, props.labels.ticks.fourHours]] as const;
        const scale = runLengthScale(rows.map(row => row.medianMs), [...quantiles.flat(), ...rows.flatMap(row => [row.medianMs, row.p90Ms])], rules);
        const lo = Math.log(scale.lo), hi = Math.log(scale.hi);
        // A measured 0 ms sits at the axis start with the shortest turns; log space has no place for it.
        const x = (ms: number) => label + ((Math.log(Math.max(scale.lo, Math.min(scale.hi, ms))) - lo) / (hi - lo)) * plot;
        const ticks = scale.ticks;
        // The rule at the axis end aligns its words to the end, so they never run past the plot.
        const atEnd = (ms: number) => ms === scale.hi;
        // A tick label that would print into a kept one keeps its rule and leaves its words: on a phone "1 h" and "4 h" sit
        // 27 px apart and read "1 h4 h" (USAGE-ACCEPT 1121 #17). Both outer ticks keep theirs where they fit, so a narrow axis
        // still reads from its shortest run to its longest (r227 #77); the middle ones fill in where they fit.
        const tickSpan = (ms: number, text: string) => {
          const reach = textWidth(text, svgText.fontSize);
          return atEnd(ms) ? [x(ms) - reach, x(ms)] : ms === scale.lo ? [x(ms), x(ms) + reach] : [x(ms) - reach / 2, x(ms) + reach / 2];
        };
        const spans = ticks.map(([ms, text]) => tickSpan(ms, text));
        const last = ticks.length - 1;
        // The end tick always keeps its label; the first keeps its own where it fits beside the end, and otherwise leaves
        // its words to its rule as before (J-B61).
        const labelled = ticks.map((_, at) => at === last || (at === 0 && spans[0]![1]! + 4 <= spans[last]![0]!));
        for (let at = 1, kept = labelled[0] ? 0 : -1; at < last; at++) {
          if (kept < 0) { if (spans[at]![1]! + 4 <= spans[last]![0]!) { labelled[at] = true; kept = at; } continue; }
          if (spans[kept]![1]! + 4 <= spans[at]![0]! && spans[at]![1]! + 4 <= spans[last]![0]!) { labelled[at] = true; kept = at; }
        }
        // A name wider than its column is cut to it, so it never runs into the distribution; the values keep it whole.
        const fitName = (value: string, room = label - markSlot - 8) => usageChartFitText(value, room, svgText.styles.body.fontSize);
        const targets: { key: string; bounds: ChartMarkBounds; ms: number; agentId: string | null; title?: string; detail?: string }[] = [];
        return <><Svg width={width} height={height}>
          {ticks.map(([ms, text], at) => <G key={ms}>
            <Path d={`M${r1(x(ms))},4V${height - 20}`} stroke={ink.grid} strokeWidth={1} />
            {labelled[at] ? svgText.draw({ x: x(ms), y: height - 4, anchor: atEnd(ms) ? 'end' : ms === scale.lo ? 'start' : 'middle', text }) : null}
          </G>)}
          {rows.map((row, index) => {
            const cy = index * rowHeight + plotCenter;
            const reading = `${props.labels.duration(row.medianMs)} · ${props.labels.detail(row.p90Ms, row.samples)}`;
            const stacks = new Map<number, number>();
            const dots = quantiles[index]!.map((ms, dotIndex) => {
              const cx = r1(x(ms)), column = Math.round(cx / RUN_COLUMN_PX), depth = stacks.get(column) ?? 0;
              stacks.set(column, depth + 1);
              const offset = (depth % 2 ? 1 : -1) * Math.ceil(depth / 2) * Math.min(4.4, (Math.min(rowHeight / 2, rowHeight - plotCenter) - 3) / Math.max(1, Math.ceil(depth / 2)));
              targets.push({ key: `duration-${index}-${dotIndex}`, ms, agentId: row.agentId,
                bounds: { x: cx - RUN_COLUMN_PX / 2, y: r1(cy + offset) - 2.2, width: RUN_COLUMN_PX, height: 4.4 } });
              return <Circle key={dotIndex} cx={cx} cy={r1(cy + offset)} r={1.9} fill={colour(row.agentId)} fillOpacity={0.78} />;
            });
            for (const [kind, ms, title, h] of [['median', row.medianMs, props.labels.values.medianColumn, 20], ['p90', row.p90Ms, props.labels.values.p90Column, 14]] as const) {
              targets.push({ key: `${kind}-${index}`, ms, title, agentId: row.agentId,
                ...(kind === 'median' ? { detail: props.labels.detail(row.p90Ms, row.samples) } : {}),
                bounds: { x: r1(x(ms)) - 2, y: cy - h / 2, width: 4, height: h } });
            }
            return <G key={row.agentId ?? 'unknown'}>
              {dots}
              <Path d={`M${r1(x(row.medianMs))},${cy - 10}V${cy + 10}`} stroke={ink.text} strokeWidth={2} />
              <Path d={`M${r1(x(row.p90Ms))},${cy - 7}V${cy + 7}`} stroke={ink.text} strokeOpacity={0.45} strokeWidth={1.2} />
              {narrow ? <>
                {svgText.draw({ x: markSlot, y: cy - 18, tone: 'strong', size: 'body', text: fitName(name(row.agentId), width - markSlot - textWidth(reading, svgText.fontSize) - 8) }, 'n')}
                {svgText.draw({ x: width, y: cy - 18, anchor: 'end', text: reading }, 'm')}
              </> : <>
                {svgText.draw({ x: markSlot, y: cy + 4, tone: 'strong', size: 'body', text: fitName(name(row.agentId)) }, 'n')}
                {svgText.draw({ x: width, y: cy - 1, anchor: 'end', tone: 'strong', size: 'body', text: props.labels.duration(row.medianMs) }, 'm')}
                {svgText.draw({ x: width, y: cy + 12, anchor: 'end', text: props.labels.detail(row.p90Ms, row.samples) }, 'd')}
              </>}
            </G>;
          })}
        </Svg><UsageChartRowMarks rows={rows.map((row, index) => ({ key: row.agentId ?? 'unknown', mark: agentMark(row.agentId), center: index * rowHeight + (narrow ? plotCenter - 22 : plotCenter) }))} />
        <ChartPlotHitTarget width={width} height={height} testID={props.testID ? `${props.testID}.plot` : undefined}
          hitAt={(x, y) => {
            const picked = findTopChartMark(targets, x, y);
            if (!picked) return undefined;
            const { key, bounds, ms, agentId, title, detail } = picked;
            return { key, bounds, testID: props.testID ? `${props.testID}-${key}` : undefined,
              datum: { keyboard: false, label: title ? `${props.label} · ${name(agentId)} · ${title}` : `${props.label} · ${name(agentId)}`,
                value: props.labels.duration(ms), subtitle: detail, color: colour(agentId) } };
          }} /></>;
      })()}
    </ChartDrawing>
    <UsageChartValues reading={reading} theme={props.theme} label={props.label} labels={props.labels.values} testID={props.testID}
      hasRows={rows.length > 0}
      table={() => ({ columns: [{ label: props.labels.values.agentColumn }, { label: props.labels.values.medianColumn }, { label: props.labels.values.p90Column }, { label: props.labels.values.samplesColumn }, { label: `${props.label} (ms)` }],
        rows: rows.map((row) => [(row.agentId === null ? undefined : agentsById.get(row.agentId))?.name ?? name(row.agentId), exactDuration(row.medianMs), exactDuration(row.p90Ms),
          props.labels.values.formatCount(row.samples), row.durationsMs.join(', ')] as const) })} />
  </UsageChartColumn>;
}
