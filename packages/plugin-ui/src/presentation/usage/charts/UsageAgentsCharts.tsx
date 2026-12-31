import { useId, type ReactNode } from 'react';
import { View } from 'react-native';
import { Circle, Defs, Ellipse, G, Marker, Path, Pattern, Rect } from 'react-native-svg';
import { HAPPIER_WIDGET_FRAME_METRICS } from '../../layout/WidgetFrame.js';
import { HAPPIER_DATA_METRICS } from '../../data/dataMetrics.js';

import { HappierText } from '../../text/Text.js';
import { ChartDatum, ChartDrawing, ChartMark, ChartPathMark, ChartPlotHitTarget, findTopChartMark, type ChartPlotHit } from '../../data/ChartDatum.js';
import { formatHappierDataExactShare, formatHappierDataValue, formatHappierDataValueWithPrecision, resolveHappierSeriesRampColor, resolveHappierSeriesRampStep } from '../../data/dataModel.js';
import {
  UsageDecorativeSvg as Svg,
  UsageChartCaption, UsageChartColumn, UsageChartKey, UsageChartRowMarks, UsageChartValues, USAGE_CHART_ROW_MARK_SLOT_PX, resolveUsageChartInk, usageChartRound as r1, usageSmoothPath, createUsageSmoothProgress,
  useUsageChartSvgText, useUsageChartWidth, type UsageChartAgent, type UsageChartBaseProps, type UsageChartKeyItem, type UsageChartValuesLabels,
} from './chartKit.js';
import type { UsagePlanetSlot } from './usagePlanetSlot.js';
import { placeUsageOrbitLabels, usageOrbitAngles } from './usageOrbitLabelLayout.js';

type AgentsProps = UsageChartBaseProps & Readonly<{ agents: readonly UsageChartAgent[] }>;
function indexAgentsById(agents: readonly UsageChartAgent[]): ReadonlyMap<string, UsageChartAgent> {
  const map = new Map<string, UsageChartAgent>();
  for (let i = 0; i < agents.length; i += 1) {
    const agent = agents[i]!;
    if (!map.has(agent.id)) map.set(agent.id, agent);
  }
  return map;
}
const agentOfMap = (agentsById: ReadonlyMap<string, UsageChartAgent>, id: string | null) => (id === null ? undefined : agentsById.get(id));
/** An Agent's display name; a member the owner could not attribute is the host's neutral, localized Unknown. */
const shortNameFromMap = (agentsById: ReadonlyMap<string, UsageChartAgent>, id: string | null, unknown: string) => {
  if (id === null) return unknown;
  const agent = agentsById.get(id);
  return agent?.shortName ?? agent?.name ?? id;
};
const fullNameFromMap = (agentsById: ReadonlyMap<string, UsageChartAgent>, id: string | null, unknown: string) => {
  if (id === null) return unknown;
  return agentsById.get(id)?.name ?? id;
};
const agentKey = (id: string | null) => (id === null ? 'null' : `id:${id}`);
const exactPercent = (share: number) => formatHappierDataExactShare(share);

/* ═════ Score (new body): the selected week, a staff line per Agent, one tick per busy hour ═════ */

export type UsageScoreModel = Readonly<{
  /** First displayed local date, or Monday for a weekday profile, as an ISO date. */
  weekStart: string;
  /** The supplied date span, including in-period days with unavailable hours. Defaults to the legacy week view. */
  dayCount?: number;
  /** `minutes`: tick height = busy minutes in that hour (private). `presence`: busy in the hour only. */
  encoding: 'minutes' | 'presence';
  rows: readonly Readonly<{ agentId: string | null; hours: readonly (readonly (number | null)[])[] }>[];
  /** The hours in which at least one of these Agents was busy, from a host that has their spans; without it a folded row adds its members up. */
  combineHours?: (agentIds: readonly (string | null)[]) => readonly (readonly (number | null)[])[];
}>;
export type UsageScoreLabels = Readonly<{
  /** "Mon 7". */
  day: (dayIndex: number) => string;
  clock: (hour: number) => string;
  key: Readonly<{ light: string; medium: string; strong: string; presence: string; presenceNote: string }>;
  unknownAgent: string;
  /** Names the one row a large cast folds into; without it every Agent keeps its own row. */
  other?: string;
  values: UsageChartValuesLabels & Readonly<{
    agentColumn: string; dayColumn: string; hoursColumn: string;
    /** A day in the Values table, or one plotted hour for its tooltip. */
    formatHours: (minutesByHour: readonly (number | null)[], focusedHour?: number) => string;
  }>;
}>;
/** A Score names this many Agents; a larger cast folds the rest into one Other row (the values table keeps every Agent). */
const SCORE_LEADERS = 6;
type ScoreRow = Readonly<{ key: string; name: string; full: string; color: string; mark?: ReactNode; hours: readonly (readonly (number | null)[])[] }>;
const busyTotal = (hours: readonly (readonly (number | null)[])[]) => hours.reduce((sum, day) => sum + day.reduce<number>((acc, minutes) => acc + (minutes ?? 0), 0), 0);
// Every busy hour is one equal round dot on its Agent's line; its strength is the tier (lab u3 Score).
const SCORE_TIERS = [{ id: 'light', opacity: 0.36 }, { id: 'medium', opacity: 0.66 }, { id: 'strong', opacity: 1 }] as const;
const SCORE_PRESENCE_OPACITY = 0.9;
const SCORE_UNREAD_OPACITY = 0.6;
const scoreOpacity = (encoding: UsageScoreModel['encoding'], minutes: number) => encoding === 'presence' ? SCORE_PRESENCE_OPACITY
  : SCORE_TIERS[minutes > 40 ? 2 : minutes > 15 ? 1 : 0].opacity;
const scoreDotRadius = (step: number, most: number) => r1(Math.min(most, step * 0.4));

export function UsageScore(props: AgentsProps & Readonly<{ model: UsageScoreModel; labels: UsageScoreLabels }>) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const ink = resolveUsageChartInk(props.theme, props.paint);
  const svgText = useUsageChartSvgText(props.theme);
  const phone = width !== null && width < 560;
  const dayCount = props.model.dayCount ?? 7;
  const agentsById = indexAgentsById(props.agents);
  const colour = (id: string | null) => agentOfMap(agentsById, id)?.color ?? ink.neutral;
  const own = props.model.rows.map((row): ScoreRow => ({ key: agentKey(row.agentId), name: shortNameFromMap(agentsById, row.agentId, props.labels.unknownAgent),
    full: fullNameFromMap(agentsById, row.agentId, props.labels.unknownAgent), color: colour(row.agentId),
    mark: agentOfMap(agentsById, row.agentId)?.mark, hours: row.hours }));
  // A large cast keeps its busiest Agents in owner order; the rest share one Other row whose hour is their combined time,
  // never the busiest member alone: the time any of them was busy where the host has it, else their agent time added up.
  const rows = (() => {
    if (!props.labels.other || own.length <= SCORE_LEADERS + 1) return own;
    const lead = new Set(own.map((row, index) => ({ index, total: busyTotal(row.hours) })).sort((a, b) => b.total - a.total || a.index - b.index)
      .slice(0, SCORE_LEADERS).map((entry) => entry.index));
    const rest = own.filter((_, index) => !lead.has(index));
    let days = 0;
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i]!.hours.length > days) days = rest[i]!.hours.length;
    }
    const hours = props.model.combineHours?.(props.model.rows.filter((_, index) => !lead.has(index)).map((row) => row.agentId))
      ?? Array.from({ length: days }, (_, day) => Array.from({ length: 24 }, (_, hour) => {
      let sum = 0;
      let hasValue = false;
      for (let i = 0; i < rest.length; i += 1) {
        const minutes = rest[i]!.hours[day]?.[hour];
        if (minutes !== null && minutes !== undefined) {
          sum += minutes;
          hasValue = true;
        }
      }
      return hasValue ? sum : null;
    }));
    return [...own.filter((_, index) => lead.has(index)), { key: 'other', name: props.labels.other, full: props.labels.other, color: ink.neutral, hours }];
  })();
  const formatHours = props.labels.values.formatHours;
  const datum = (row: ScoreRow, day: number, hour: number, minutes: number) => ({ keyboard: false,
    // A minutes value already names its hour ("10:00 18 min"), so its title stops at the day.
    label: `${props.label} · ${props.model.encoding === 'presence'
      ? `${row.full} · ${props.labels.day(day)} · ${props.labels.clock(hour)}`
      : `${row.full} · ${props.labels.day(day)}`}`,
    value: props.model.encoding === 'presence' ? props.labels.key.presence
      : formatHours(row.hours[day]!.map((value, index) => index === hour ? value : null), hour)
        || `${props.labels.clock(hour)} ${formatHappierDataValue(minutes)}`,
    color: row.color,
  });
  const scoreHit = (index: number, day: number, hour: number,
    bounds: { x: number; y: number; width: number; height: number }, phone: boolean) => {
    const row = rows[index];
    const minutes = hour >= 0 && hour < 24 ? row?.hours[day]?.[hour] : undefined;
    if (!row || minutes == null || !minutes && (!phone || props.model.encoding === 'presence')) return undefined;
    const key = `${index}.${day}.${hour}`;
    return { key, bounds, datum: datum(row, day, hour, minutes), testID: props.testID ? `${props.testID}.hour.${key}` : undefined };
  };
  const plotTestID = props.testID ? `${props.testID}.plot` : undefined;
  const keyDot = (opacity: number): UsageChartKeyItem['swatch'] => ({ kind: 'mark',
    node: <Svg width={8} height={8}><Circle cx={4} cy={4} r={3} fill={ink.text} fillOpacity={opacity} /></Svg>,
  });
  const keyItems: UsageChartKeyItem[] = props.model.encoding === 'presence'
    ? [{ id: 'p', label: props.labels.key.presence, swatch: keyDot(SCORE_PRESENCE_OPACITY) }]
    : SCORE_TIERS.map((tier) => ({ id: tier.id, label: props.labels.key[tier.id], swatch: keyDot(tier.opacity) }));
  let chart: ReactNode = <View style={{ height: rows.length * 26 + 26 }} />;
  if (width !== null && !phone) {
    // The lab's row: the Agent's mark, its name, then its staff line. A host without marks keeps the names at the edge.
    const markSlot = rows.some((row) => row.mark) ? USAGE_CHART_ROW_MARK_SLOT_PX : 0;
    const label = 92 + markSlot, plot = width - label, step = plot / (24 * dayCount), rowHeight = 26, height = rows.length * rowHeight + 26;
    chart = <ChartDrawing style={{ height }} accessibilityLabel={props.label}><Svg width={width} height={height}>
      {Array.from({ length: dayCount + 1 }, (_, day) => <Path key={`v${day}`} d={`M${r1(label + day * 24 * step)},2V${height - 18}`} stroke={ink.grid} strokeWidth={1} />)}
      {rows.map((row, index) => {
        const y = index * rowHeight + rowHeight / 2 + 2;
        return <G key={row.key}>
          <Path d={`M${label},${y}H${width}`} stroke={ink.grid} strokeWidth={1} />
          {svgText.draw({ x: markSlot, y: y + 4, text: row.name, tone: 'secondary', size: 'body' })}
          {row.hours.flatMap((hours, day) => hours.map((minutes, hour) => minutes
            ? <Circle key={`${day}-${hour}`} cx={r1(label + (day * 24 + hour + 0.5) * step)} cy={y} r={scoreDotRadius(step, 2.5)}
              fill={row.color} fillOpacity={scoreOpacity(props.model.encoding, minutes)} />
            : null))}
        </G>;
      })}
      {Array.from({ length: dayCount }, (_, day) => svgText.draw({ x: label + day * 24 * step + 3, y: height - 4, text: props.labels.day(day) }, `d${day}`))}
    </Svg><UsageChartRowMarks rows={rows.map((row, index) => ({ key: row.key, mark: row.mark, center: index * rowHeight + rowHeight / 2 + 2 }))} />
    <ChartPlotHitTarget width={width} height={height} testID={plotTestID} hitAt={(x, y) => {
      const slot = Math.floor((x - label) / step);
      const index = Math.floor((y - 2) / rowHeight);
      if (slot < 0 || slot >= dayCount * 24) return undefined;
      return scoreHit(index, Math.floor(slot / 24), slot % 24,
        { x: label + slot * step, y: index * rowHeight + 2, width: step, height: rowHeight }, false);
    }} /></ChartDrawing>;
  } else if (width !== null) {
    // A phone draws the lab's weekday × hour grid (u3ens-P): each day is a band of one dot row per Agent across 24
    // hours, named in a left gutter sized to the longest day name so no hour mark draws under it (native N5).
    // An explicit span keeps each in-period date. Legacy week callers omit unread days at either end.
    const read = Array.from({ length: dayCount }, (_, day) => props.model.dayCount !== undefined
      || rows.some((row) => (row.hours[day] ?? []).some((minutes) => minutes !== null)));
    const first = read.indexOf(true), last = read.lastIndexOf(true);
    const days = first < 0 ? [] : Array.from({ length: last - first + 1 }, (_, index) => first + index);
    const size = svgText.styles.body.fontSize ?? 13, longest = Math.max(0, ...days.map((day) => props.labels.day(day).length));
    const gutter = Math.min(width * 0.2, Math.max(32, Math.ceil(longest * size * 0.62) + 8)), step = (width - gutter) / 24, pitch = 7;
    const bandHeight = Math.max(size + 2, rows.length * pitch + 2);
    const bandStride = bandHeight + 8;
    const plotHeight = days.length ? days.length * bandStride - 8 : 0;
    const axisStart = plotHeight + (days.length ? 8 : 0);
    chart = <ChartDrawing accessibilityLabel={props.label}>
      <Svg width={width} height={axisStart + 14}>
      {days.map((day, dayIndex) => <G key={day} y={dayIndex * bandStride}>
          {svgText.draw({ x: 0, y: size - 2, text: props.labels.day(day), tone: 'secondary', size: 'body' })}
          {/* Every hour keeps its dot, so a day reads as a full row of 24 (lab u3ens-P): pale when idle, fainter when nothing recorded it. */}
          {rows.map((row, index) => (row.hours[day] ?? []).map((minutes, hour) => <Circle key={`${index}-${hour}`}
            cx={r1(gutter + (hour + 0.5) * step)} cy={3 + index * pitch} r={scoreDotRadius(step, 2.1)} fill={minutes ? row.color : ink.track}
            fillOpacity={minutes ? scoreOpacity(props.model.encoding, minutes) : minutes === 0 ? 1 : SCORE_UNREAD_OPACITY} />))}
      </G>)}
      {[0, 6, 12, 18].map((hour) => svgText.draw({ x: gutter + hour * step, y: axisStart + 11, text: props.labels.clock(hour) }, `h${hour}`))}
      </Svg>
      {days.length ? <ChartPlotHitTarget width={width} height={plotHeight} testID={plotTestID} hitAt={(x, y) => {
        const dayIndex = Math.floor(y / bandStride);
        const day = days[dayIndex];
        const yStart = dayIndex * bandStride;
        const index = Math.floor((y - yStart) / pitch);
        const hour = Math.floor((x - gutter) / step);
        if (day === undefined || y - yStart >= bandHeight) return undefined;
        return scoreHit(index, day, hour,
          { x: gutter + hour * step, y: yStart + index * pitch, width: step, height: pitch }, true);
      }} /> : null}
    </ChartDrawing>;
  }
  return <UsageChartColumn testID={props.testID} onLayout={onLayout}>
    {chart}
    <UsageChartValues lead={<UsageChartKey theme={props.theme} items={keyItems} note={props.model.encoding === 'presence' ? props.labels.key.presenceNote : undefined} />} theme={props.theme} label={props.label} labels={props.labels.values} testID={props.testID}
      hasRows={own.some((row) => row.hours.some((day) => day.some((minutes) => minutes !== null)))}
      table={() => ({ columns: [{ label: props.labels.values.agentColumn }, { label: props.labels.values.dayColumn }, { label: props.labels.values.hoursColumn, priority: 'secondary' }],
        rows: own.flatMap((row) => row.hours.map((hours, day) => [row.full, props.labels.day(day), formatHours(hours)] as const)).filter((row) => row[2] !== '') })} />
  </UsageChartColumn>;
}

/* ═════ Agent mix (Orbit, Crew): every Agent, its share and how it is measured ═════ */

export type UsageAgentShare = Readonly<{
  agentId: string | null;
  /** Null = no measured denominator or not shared: disclosed as unknown, never a source-method claim. */
  share: number | null;
  /** How this Agent's usage is measured, as the host names it ("Measured · Happier and its logs"). */
  coverage?: Readonly<{ long: string; short: string }>;
  /** Active days, only when the model may say them. */
  activeDays?: number | null;
}>;

export type UsageOrbitLabels = Readonly<{ percent: (share: number) => string; unknown: (names: string) => string; unknownAgent: string;
  /** Names the one planet a large cast folds into; without it every Agent keeps its own orbit. */
  other?: string;
  values: UsageChartValuesLabels & Readonly<{ agentColumn: string; shareColumn: string }> }>;

/** An Orbit names this many Agents; a larger cast folds the rest into one Other planet (the values table keeps every Agent). */
const ORBIT_LEADERS = 5;

/** Orbit (new body): the closer orbit did more (rank by share); the dot's area is its share; unknown shares sit apart. */
export function UsageOrbit(props: AgentsProps & Readonly<{ model: readonly UsageAgentShare[]; labels: UsageOrbitLabels; renderPlanet?: UsagePlanetSlot }>) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const ink = resolveUsageChartInk(props.theme, props.paint);
  const svgText = useUsageChartSvgText(props.theme);
  const ranked = props.model.filter((entry): entry is UsageAgentShare & { share: number } => entry.share !== null).sort((a, b) => b.share - a.share);
  // A large cast keeps the lab's handful of planets: the five leaders, then one Other on the outer orbit with the rest.
  const other = props.labels.other;
  const known: (Readonly<{ agentId: string | null; share: number; other?: true }>)[] = other && ranked.length > ORBIT_LEADERS + 1
    ? [...ranked.slice(0, ORBIT_LEADERS), { agentId: null, share: ranked.slice(ORBIT_LEADERS).reduce((sum, entry) => sum + entry.share, 0), other: true }] : ranked;
  const agentsById = indexAgentsById(props.agents);
  const nameOf = (entry: (typeof known)[number]) => entry.other ? other! : shortNameFromMap(agentsById, entry.agentId, props.labels.unknownAgent);
  const fullOf = (entry: (typeof known)[number]) => entry.other ? other! : fullNameFromMap(agentsById, entry.agentId, props.labels.unknownAgent);
  const colourOf = (entry: (typeof known)[number]) => entry.other ? ink.neutral : agentOfMap(agentsById, entry.agentId)?.color ?? ink.neutral;
  const keyOf = (entry: (typeof known)[number]) => entry.other ? 'other' : agentKey(entry.agentId);
  const unknown = props.model.filter((entry) => entry.share === null);
  // One or two planets need fewer orbits: the drawing keeps the lab's room without a tall empty card.
  const small = known.length <= 2;
  const height = width !== null && width < 420 ? (small ? 180 : 240) : small ? 220 : 300;
  return <UsageChartColumn testID={props.testID} onLayout={onLayout}>
    <ChartDrawing style={{ height }} accessibilityLabel={props.label}>
      {width !== null ? (() => {
        const cx = width / 2, cy = height / 2 - 8;
        const orbits = Math.max(2, known.length);
        const outer = Math.max(60, Math.min(width / 2 - 72, 260));
        const aspect = Math.min(0.75, Math.max(0.42, (height / 2 - 24) / outer));
        const rx0 = Math.min(width * 0.17, 74), step = (outer - rx0) / (orbits - 1);
        const angles = usageOrbitAngles(known.length, width < 420);
        const placed = known.map((entry, index) => {
          const rx = rx0 + index * step, ry = rx * aspect, t = angles[index]!;
          const x = cx + rx * Math.cos(t), y = cy + ry * Math.sin(t), radius = 3 + Math.sqrt(entry.share) * 13;
          // A label sits beside its planet on the outward side; one with no room there sits under its planet, starting at
          // its centre and running outward, so the orbit curving inward beneath the planet never runs through it
          // (VISUAL-344 D13). It stays
          // inside the body, is never clamped onto its own planet and never turned inward onto the centre.
          const text = `${nameOf(entry)} ${props.labels.percent(entry.share)}`;
          const size = svgText.styles.body.fontSize ?? 13, span = text.length * size * 0.7, right = Math.cos(t) >= 0;
          const beside = x + (right ? radius + 6 : -radius - 6);
          if (right ? beside + span > width : beside - span < 0)
            return right
              ? { entry, x, y, radius, text, span, anchor: 'start' as const, at: Math.min(Math.max(0, x), width - span), baseline: y + radius + size + 2 }
              : { entry, x, y, radius, text, span, anchor: 'end' as const, at: Math.max(Math.min(width, x), span), baseline: y + radius + size + 2 };
          return { entry, x, y, radius, text, span, anchor: right ? 'start' as const : 'end' as const, at: beside, baseline: y + 4 };
        });
        const labelY = placeUsageOrbitLabels(placed.map((label) => ({ x: label.at, y: label.baseline, span: label.span, anchor: label.anchor })),
          // The "unknown share" line owns the bottom row, so planet labels stay above it.
          { height: unknown.length ? height - ((svgText.styles.body.fontSize ?? 13) + 3) : height, line: (svgText.styles.body.fontSize ?? 13) + 3 });
        return <>
          <Svg width={width} height={height}>
            {known.map((_, index) => <Ellipse key={`o${index}`} cx={cx} cy={cy} rx={r1(rx0 + index * step)} ry={r1((rx0 + index * step) * aspect)} stroke={ink.grid} strokeWidth={1} fill="none" />)}
            {placed.map(({ entry, x, y, radius }) => <Circle key={keyOf(entry)} cx={r1(x)} cy={r1(y)} r={r1(radius)} fill={colourOf(entry)} />)}
            {placed.map(({ entry, at, anchor }, index) => svgText.draw({ x: at, y: labelY[index]!, anchor, tone: 'secondary', size: 'body', halo: props.paint.paper,
              text: nameOf(entry), figure: props.labels.percent(entry.share), figureTone: 'strong' }, `l${index}-${keyOf(entry)}`))}
            {unknown.length ? svgText.draw({ x: width, y: height - 4, anchor: 'end', text: props.labels.unknown(unknown.map((entry) => shortNameFromMap(agentsById, entry.agentId, props.labels.unknownAgent)).join(', ')) }) : null}
          </Svg>
          {placed.map(({ entry, x, y, radius }) => <ChartMark key={keyOf(entry)} testID={`${props.testID}.agent.${entry.other ? 'other' : entry.agentId}`}
            datum={{ keyboard: false, label: `${props.label} · ${fullOf(entry)}`, value: exactPercent(entry.share), color: colourOf(entry) }}
            bounds={{ x: x - radius, y: y - radius, width: radius * 2, height: radius * 2 }} />)}
          {props.renderPlanet ? <View pointerEvents="none" style={{ position: 'absolute', left: r1(cx - 36), top: r1(cy - 36), width: 72, height: 72 }}>
            {props.renderPlanet({ size: 72, radius: 20, halo: 0.5, tail: 0, rise: 1, rotate: -0.6, style: 'rich' })}
          </View> : null}
        </>;
      })() : null}
    </ChartDrawing>
    <UsageChartValues theme={props.theme} label={props.label} labels={props.labels.values} testID={props.testID}
      hasRows={props.model.length > 0}
      table={() => ({ columns: [{ label: props.labels.values.agentColumn }, { label: props.labels.values.shareColumn }],
        rows: props.model.map(entry => [fullNameFromMap(agentsById, entry.agentId, props.labels.unknownAgent), entry.share === null
          ? formatHappierDataValue(null, undefined, props.labels.values.unknownLabel) : exactPercent(entry.share)]) })} />
  </UsageChartColumn>;
}

export type UsageCrewLabels = Pick<UsageChartValuesLabels, 'unknownLabel'> & Readonly<{ percent: (share: number) => string; days: (activeDays: number) => string; unknownAgent: string }>;

/** Crew (Breakdowns · Style Crew): every Agent with its share, how it is measured and (when shared) its active days. */
export function UsageCrew(props: AgentsProps & Readonly<{ model: readonly UsageAgentShare[]; labels: UsageCrewLabels }>) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const ink = resolveUsageChartInk(props.theme, props.paint);
  const svgText = useUsageChartSvgText(props.theme);
  const text = svgText.styles;
  const compact = width !== null && width < 380;
  const agentsById = indexAgentsById(props.agents);
  return <View testID={props.testID} onLayout={onLayout} accessibilityLabel={props.label} style={{ minWidth: 0 }}>
    {props.model.map((entry, index) => {
      const agent = agentOfMap(agentsById, entry.agentId);
      const displayFullName = entry.agentId === null ? props.labels.unknownAgent : agent?.name ?? entry.agentId;
      const displayShortName = entry.agentId === null ? props.labels.unknownAgent : agent?.shortName ?? agent?.name ?? entry.agentId;
      return <View key={agentKey(entry.agentId)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9,
        borderTopWidth: index === 0 ? 0 : 1, borderColor: ink.grid }}>
        <View style={{ width: 18, alignItems: 'center' }}>{entry.agentId === null
          ? <View style={{ width: 8, height: 8, borderRadius: 4, borderWidth: 1.2, borderColor: ink.neutral }} />
          // A host without identity marks (the cold server page) keeps the Agent's colour in the slot.
          : agent?.mark ?? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: agent?.color ?? ink.neutral }} />}</View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <HappierText style={text.strong} numberOfLines={1}>{compact ? displayShortName : displayFullName}</HappierText>
          {/* The short word at rest keeps the row one line and its share level with its bar; the long reason is the share's press detail (82E N4). */}
          {entry.share !== null && entry.coverage ? <HappierText style={text.caption} numberOfLines={1} testID={props.testID ? `${props.testID}.coverage.${entry.agentId}` : undefined}>{entry.coverage.short}</HappierText> : null}
        </View>
        {!compact && entry.share !== null ? <View style={{ width: 100, height: 4, borderRadius: 2, backgroundColor: ink.track, overflow: 'hidden' }}>
          <View style={{ width: `${Math.round(Math.sqrt(entry.share) * 100)}%`, height: 4, borderRadius: 2, backgroundColor: agent?.color ?? ink.neutral }} />
        </View> : null}
        {/* A datum's trigger fills its parent's cross axis; in this row that is the row's height, which put the share on the
            name's line, above its bar and days, whenever a coverage word made the row two lines (82F N4). Its own column keeps
            it the share's height, centred with the bar. */}
        {entry.share !== null ? <View>
          <ChartDatum datum={{ label: `${props.label} · ${displayFullName}`, value: exactPercent(entry.share),
            subtitle: entry.coverage?.long, color: agent?.color ?? ink.neutral }} testID={`${props.testID}.agent.${entry.agentId}`}>
            <HappierText tabularNumbers style={{ ...text.strong, minWidth: 40, textAlign: 'right' }}>{props.labels.percent(entry.share)}</HappierText>
          </ChartDatum>
        </View> : null}
        {entry.activeDays != null ? <HappierText tabularNumbers style={{ ...text.body, color: props.theme.colors.mutedText, minWidth: compact ? 56 : 88, textAlign: 'right' }}>
          {props.labels.days(entry.activeDays)}</HappierText> : null}
      </View>;
    })}
  </View>;
}

/* ═════ Agent river (Flow · Style Agent river): weekly shares; width = the week's volume or ordinal intensity ═════ */

export type UsageRiverModel = Readonly<{
  /** `amount`: width = the week's metric total; `level`: width = the week's labelled intensity (public), never an amount. */
  width: 'amount' | 'level' | 'share';
  /** The host's coverage notice when these shares are only of the admitted facts. */
  coverage?: UsageAgentShare['coverage'];
  /** Null in composition-only mode: equal width, with no implied weekly amount. */
  weeks: readonly Readonly<{ start: string; end: string; partial: boolean; total: number | null;
    /** Null is an unreported composition; an empty array is a measured week with no shares. */
    shares: readonly Readonly<{ agentId: string | null; share: number }>[] | null }>[];
}>;
export type UsageRiverLabels = Readonly<{ week: (start: string) => string; inline: (name: string, share: number, week: string) => string; caption: string; partialCaption?: string; unknownAgent: string;
  /** A week the period clips, named by the days it covers ("13–15 Jul · part week"); its shares are of those days only. */
  partialWeek: (start: string, end: string) => string;
  values: UsageChartValuesLabels & Readonly<{ weekColumn: string; totalColumn?: string; formatTotal?: (total: number) => string; percent: (share: number) => string }> }>;

/** Round the combined share, then give any extra percentage point to the larger fractional part. */
function roundRiverInlinePair(leader: number, runnerUp: number): readonly [number, number] {
  const leadPercent = leader * 100;
  const nextPercent = runnerUp * 100;
  const leadWhole = Math.floor(leadPercent);
  const nextWhole = Math.floor(nextPercent);
  const total = Math.round(leadPercent + nextPercent);
  const extra = total - leadWhole - nextWhole;
  const leadRounded = leadWhole + Number(extra === 2 || (extra === 1 && leadPercent - leadWhole >= nextPercent - nextWhole));
  return [leadRounded / 100, (total - leadRounded) / 100];
}

export function UsageAgentRiver(props: AgentsProps & Readonly<{ model: UsageRiverModel; labels: UsageRiverLabels }>) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const unknown = formatHappierDataValue(null, undefined, props.labels.values.unknownLabel);
  const svgText = useUsageChartSvgText(props.theme);
  const { weeks, coverage } = props.model;
  const { totalColumn, formatTotal } = props.labels.values;
  const showTotals = props.model.width === 'amount' && totalColumn !== undefined && formatTotal !== undefined;
  const agentsById = indexAgentsById(props.agents);
  const shortNameFast = (id: string | null) => id === null ? props.labels.unknownAgent : agentsById.get(id)?.shortName ?? agentsById.get(id)?.name ?? id;
  const fullNameFast = (id: string | null) => id === null ? props.labels.unknownAgent : agentsById.get(id)?.name ?? id;
  const qualify = (value: string) => coverage ? `${value} · ${coverage.short}` : value;
  const weight = (week: UsageRiverModel['weeks'][number]) => props.model.width === 'share' ? 1 : week.total ?? 0;
  const height = width !== null && width < 480 ? 150 : 190;
  // Index per-week shares and accumulate member weights in one O(W * M) pass before sorting.
  const weekShareMaps: (Map<string | null, number> | null)[] = new Array(weeks.length);
  const weekWeights: number[] = new Array(weeks.length);
  const positiveMembers = new Set<string | null>();
  const weightedTotals = new Map<string | null, number>();
  for (let w = 0; w < weeks.length; w += 1) {
    const week = weeks[w]!;
    const weekWeight = weight(week);
    weekWeights[w] = weekWeight;
    const rawShares = week.shares;
    if (rawShares === null) {
      weekShareMaps[w] = null;
      continue;
    }
    const shareMap = new Map<string | null, number>();
    for (let s = 0; s < rawShares.length; s += 1) {
      const entry = rawShares[s]!;
      if (!shareMap.has(entry.agentId)) {
        shareMap.set(entry.agentId, entry.share);
        if (entry.share > 0) {
          positiveMembers.add(entry.agentId);
          weightedTotals.set(entry.agentId, (weightedTotals.get(entry.agentId) ?? 0) + entry.share * weekWeight);
        }
      }
    }
    weekShareMaps[w] = shareMap;
  }
  const shareAt = (weekIndex: number, id: string | null): number | null => {
    const shareMap = weekShareMaps[weekIndex];
    if (shareMap === null || shareMap === undefined) return null;
    const found = shareMap.get(id);
    return found !== undefined ? found : (coverage ? null : 0);
  };
  // Every member with a share, the unattributed one included (it is part of the composition, never dropped).
  const members: (string | null)[] = [...props.agents.map((agent) => agent.id), ...(positiveMembers.has(null) ? [null] : [])];
  const order = members.filter((id) => positiveMembers.has(id))
    .sort((a, b) => (weightedTotals.get(a) ?? 0) - (weightedTotals.get(b) ?? 0));
  const weekLabels = weeks.map(week => week.partial ? props.labels.partialWeek(week.start, week.end) : props.labels.week(week.start));
  const colour = (id: string | null) => (id === null ? undefined : agentsById.get(id))?.color ?? props.theme.colors.mutedText;
  const drawing = width !== null && weeks.length >= 2 ? (() => {
        const max = Math.max(...weekWeights) || 1;
        const inset = 4;
        const mid = (height - 20) / 2, half = mid - 6, x = (index: number) => inset + (index / (weeks.length - 1)) * (width - 2 * inset);
        let floor = weekWeights.map((w) => -(w / max) * half);
        const bands = order.map((id) => {
          const low = floor.slice();
          const shares = weekShareMaps.map((_, weekIndex) => shareAt(weekIndex, id));
          const high = weekWeights.map((w, index) => low[index]! + ((shares[index] ?? 0) * w / max) * half * 2);
          floor = high;
          const segments: string[] = [];
          const segmentBounds: Array<{ first: number; last: number; left: number; right: number } | undefined> = [];
          let start = 0;
          for (let end = 0; end <= weeks.length; end++) {
            if (end < weeks.length && shares[end] !== null) continue;
            if (end > start) {
              const isolated = end === start + 1;
              const padding = isolated ? inset : 0;
              const bounds = { first: start, last: end - 1, left: r1(x(start) - padding), right: r1(x(end - 1) + padding) };
              for (let at = start; at < end; at++) segmentBounds[at] = bounds;
              if (isolated) {
                // A single witnessed week has a mark of its own instead of sloping to zero across a gap.
                const top = r1(mid - high[start]!), bottom = r1(mid - low[start]!);
                segments.push(`M${bounds.left},${top}H${bounds.right}V${bottom}H${bounds.left}Z`);
              } else {
                // A band that enters or leaves beside an unrecorded week tapers to its floor over half a step, as the
                // flow chart's layers do, instead of standing as a vertical wall (82B N-A).
                const step = (x(1) - x(0)) / 2;
                const enters = start > 0, leaves = end < weeks.length;
                const top = [
                  ...(enters ? [[x(start) - step, mid - low[start]!] as const] : []),
                  ...high.slice(start, end).map((value, offset) => [x(start + offset), mid - value] as const),
                  ...(leaves ? [[x(end - 1) + step, mid - low[end - 1]!] as const] : []),
                ];
                const bottom = [
                  ...(enters ? [[x(start) - step, mid - low[start]!] as const] : []),
                  ...low.slice(start, end).map((value, offset) => [x(start + offset), mid - value] as const),
                  ...(leaves ? [[x(end - 1) + step, mid - low[end - 1]!] as const] : []),
                ].reverse();
                const right = top[top.length - 1]![0];
                segments.push(`${usageSmoothPath(top)}L${r1(right)},${r1(bottom[0]![1])}${usageSmoothPath(bottom).replace(/^M[^C]*/u, '')}Z`);
              }
            }
            start = end + 1;
          }
          const d = segments.join('');
          return { id, low, high, d, shares, segmentBounds };
        });
        const placement = (() => {
            const [leader, runnerUp] = bands.slice(-2).reverse();
            if (!leader) return null;
            const minRoom = 16;
            const smoothProgress = createUsageSmoothProgress();
            const weekAt = (atX: number) => ((atX - inset) / (width - 2 * inset)) * (weeks.length - 1);
            const thickness = (band: typeof leader, at: number) => band.high[at]! - band.low[at]!;
            const label = (band: typeof leader, share: number, index: number) => ({
              band,
              // A band is named by agent and share (lab u3ens-A); the cohort qualifier and its reasons stay in the tooltip and
              // Values, one press away, never on the drawing or chained under it (design clarity 1203 #22, #23).
              text: props.labels.inline(shortNameFast(band.id), share, weekLabels[index]!),
            });
            const place = (index: number, labels: readonly ReturnType<typeof label>[]) => {
              // Measure each centred label against the visible part of its own band and the card inset.
              const labelX = x(index);
              const cardInset = HAPPIER_WIDGET_FRAME_METRICS.cardInsetPx;
              const fits = labels.every(({ band, text }) => {
                const bounds = band.segmentBounds[index];
                const halfText = text.length * (svgText.styles.body.fontSize ?? 13) * 0.33;
                const left = labelX - halfText;
                const right = labelX + halfText;
                if (!bounds || left < Math.max(cardInset, bounds.left) || right > Math.min(width - cardInset, bounds.right)) return false;

                // Both edges of a smooth segment are monotone. The text edges and the
                // intervening week points suffice to check the whole centred text extent.
                const centre = (band.high[index]! + band.low[index]!) / 2;
                const fitsAt = (position: number) => {
                  const before = Math.floor(position), after = Math.ceil(position);
                  const progress = smoothProgress(position - before);
                  const low = band.low[before]! + (band.low[after]! - band.low[before]!) * progress;
                  const high = band.high[before]! + (band.high[after]! - band.high[before]!) * progress;
                  return low <= centre - minRoom / 2 && high >= centre + minRoom / 2;
                };
                const first = Math.max(bounds.first, weekAt(left));
                const last = Math.min(bounds.last, weekAt(right));
                if (!fitsAt(first) || !fitsAt(last)) return false;
                for (let at = Math.floor(first) + 1; at < last; at++) {
                  if (!fitsAt(at)) return false;
                }
                return true;
              });
              return fits ? { index, labelX, labels } : null;
            };
            let placement: ReturnType<typeof place> = null;
            if (runnerUp) {
              // Rank interior weeks by room in the thinner band. The later week wins a tie.
              let bestRoom = minRoom;
              for (let at = 1; at < weeks.length - 1; at++) {
                const room = Math.min(thickness(leader, at), thickness(runnerUp, at));
                const leadShare = leader.shares[at], nextShare = runnerUp.shares[at];
                if (room < bestRoom || leadShare == null || nextShare == null) continue;
                const [leadDisplay, nextDisplay] = roundRiverInlinePair(leadShare, nextShare);
                const candidate = place(at, [label(leader, leadDisplay, at), label(runnerUp, nextDisplay, at)]);
                if (!candidate) continue;
                bestRoom = room;
                placement = candidate;
              }
            }
            if (!placement) {
              let bestRoom = 0;
              for (let at = 0; at < weeks.length; at++) {
                const room = thickness(leader, at);
                const share = leader.shares[at];
                if (room < minRoom || share == null) continue;
                const score = room * (weeks.length > 2 && (at === 0 || at === weeks.length - 1) ? 0.6 : 1);
                if (score < bestRoom) continue;
                const candidate = place(at, [label(leader, share, at)]);
                if (!candidate) continue;
                bestRoom = score;
                placement = candidate;
              }
            }
            return placement;
          })();
        // Any band left without an inline label is named in the key (N3: every band is named).
        // Keep the final date and give the inline share's week the next priority. Walk the other
        // dates in axis order so each also clears the last ordinary label we chose to show.
        const last = weeks.length - 1;
        const pinned = placement?.index ?? null;
        const extent = (text: string) => text.length * svgText.fontSize * HAPPIER_DATA_METRICS.averageCharacterEm;
        const anchorOf = (index: number) => index === last ? 'end' : index === 0 ? 'start' : 'middle';
        const span = (index: number) => {
          const width = extent(weekLabels[index]!);
          const anchor = anchorOf(index);
          const left = anchor === 'end' ? x(index) - width : anchor === 'start' ? x(index) : x(index) - width / 2;
          return { left, right: left + width };
        };
        const overlaps = (one: number, other: number) => one !== other
          && span(one).right + HAPPIER_DATA_METRICS.columnGapPx > span(other).left
          && span(other).right + HAPPIER_DATA_METRICS.columnGapPx > span(one).left;
        const priorityTicks = pinned === null || overlaps(last, pinned) ? [last] : [pinned, last];
        let previousTick: number | null = null;
        const ticks = weeks.flatMap((week, index) => {
          if (!priorityTicks.includes(index)) {
            if (index % 3 !== 0 || priorityTicks.some(other => overlaps(index, other))) return [];
            if (previousTick !== null && overlaps(index, previousTick)) return [];
            previousTick = index;
          }
          return [{ index, partial: week.partial, text: weekLabels[index]! }];
        });
        const smoothProgress = createUsageSmoothProgress();
        const riverHit = (pointerX: number, pointerY: number): ChartPlotHit | undefined => {
          const position = ((pointerX - inset) / (width - 2 * inset)) * (weeks.length - 1);
          const index = Math.round(position);
          if (index < 0 || index >= weeks.length) return undefined;
          const left = index === 0 ? 0 : (x(index - 1) + x(index)) / 2;
          const right = index === weeks.length - 1 ? width : (x(index) + x(index + 1)) / 2;
          for (let bandIndex = bands.length - 1; bandIndex >= 0; bandIndex--) {
            const band = bands[bandIndex]!;
            const share = band.shares[index];
            const segment = band.segmentBounds[index];
            if (share === null || share === undefined || !segment) continue;
            let low: number, high: number;
            if (segment.first === segment.last) {
              if (pointerX < segment.left || pointerX >= segment.right) continue;
              low = band.low[index]!;
              high = band.high[index]!;
            } else if (position < segment.first) {
              if (segment.first === 0 || position < segment.first - 0.5) continue;
              low = band.low[segment.first]!;
              high = low + (band.high[segment.first]! - low) * smoothProgress((position - segment.first + 0.5) / 0.5);
            } else if (position > segment.last) {
              if (segment.last === weeks.length - 1 || position > segment.last + 0.5) continue;
              low = band.low[segment.last]!;
              high = low + (band.high[segment.last]! - low) * (1 - smoothProgress((position - segment.last) / 0.5));
            } else {
              const before = Math.floor(position), after = Math.ceil(position);
              if (before < segment.first || after > segment.last) continue;
              const progress = smoothProgress(position - before);
              low = band.low[before]! + (band.low[after]! - band.low[before]!) * progress;
              high = band.high[before]! + (band.high[after]! - band.high[before]!) * progress;
            }
            if (pointerY < mid - high || pointerY > mid - low) continue;
            return { key: `${band.id}-${index}`, testID: props.testID ? `${props.testID}.week.${index}.${band.id}` : undefined,
              datum: { keyboard: false, label: `${props.label} · ${fullNameFast(band.id)} · ${weekLabels[index]}`,
                value: qualify(exactPercent(share)), subtitle: showTotals && weeks[index]!.total !== null ? `${totalColumn}: ${formatTotal(weeks[index]!.total!)}` : undefined,
                color: colour(band.id) }, bounds: { x: left, y: 0, width: right - left, height } };
          }
          return undefined;
        };
        return { markedPartial: ticks.some(tick => tick.partial),
          unnamed: placement === null || placement.labels.length < bands.length, node: <><Svg width={width} height={height}>
          {bands.map((band) => <Path key={band.id ?? "unknown"} d={band.d} fill={colour(band.id)} fillOpacity={0.9} />)}
          {(() => {
            if (!placement) return null;
            const { index, labelX, labels } = placement;
            return labels.map(({ band, text }) => {
              const y = mid - (band.low[index]! + band.high[index]!) / 2;
              return <G key={`l${band.id ?? "unknown"}`}>{svgText.draw({ x: labelX, y: y + 4, anchor: 'middle', tone: 'onMark', mark: colour(band.id), size: 'body', text })}</G>;
            });
          })()}
          {ticks.map(({ index, text }) =>
            svgText.draw({ x: x(index), y: height - 3, anchor: anchorOf(index), text }, `w${index}`))}
        </Svg><ChartPlotHitTarget width={width} height={height} testID={props.testID ? `${props.testID}.plot` : undefined} hitAt={riverHit} /></> };
      })() : null;
  const caption = [props.labels.caption, drawing?.markedPartial ? props.labels.partialCaption : null, coverage?.long].filter(Boolean).join(' ');
  return <UsageChartColumn testID={props.testID} onLayout={onLayout}>
    <ChartDrawing style={{ height }} accessibilityLabel={props.label}>
      {drawing?.node}
    </ChartDrawing>
    {/* When no band has room for its name, the shared key names every colour under the plot. */}
    <UsageChartValues lead={drawing?.unnamed ? <UsageChartKey theme={props.theme} testID={`${props.testID}.key`} items={order.slice().reverse().map((id) => ({
      id: id ?? 'unknown', label: shortNameFast(id),
      swatch: { kind: 'dot' as const, color: colour(id) } }))} /> : null} reading={caption || undefined} theme={props.theme} label={props.label} labels={props.labels.values} testID={props.testID}
      hasRows={weeks.length > 0}
      table={() => ({ columns: [{ label: props.labels.values.weekColumn }, ...(showTotals ? [{ label: totalColumn }] : []),
        ...order.slice().reverse().map((id) => ({ label: shortNameFast(id), priority: 'secondary' as const }))],
        rows: weeks.map((week, index) => [weekLabels[index]!, ...(showTotals ? [week.total === null ? unknown
          : formatHappierDataValueWithPrecision(formatHappierDataValue(week.total), formatTotal(week.total))] : []),
        ...order.slice().reverse().map((id) => {
          const share = shareAt(index, id);
          return share === null ? unknown : qualify(formatHappierDataValueWithPrecision(exactPercent(share), props.labels.values.percent(share)));
        })] as const) })} />
  </UsageChartColumn>;
}

/* ═════ Shipped (Outcomes · Style Shipped): merged pull requests on a shelf ═════ */

export type UsageShippedModel =
  /** Private: one spine per linked merge, coloured by its leading Agent. The exact period total can be unknown. */
  | Readonly<{ mode: 'weeks'; weeks: readonly Readonly<{ start: string; spines: readonly (string | 'mixed')[] }>[]; undated: number; total: number | null }>
  /** Public or no merge dates: the count only, one anonymous shelf. */
  | Readonly<{ mode: 'count'; total: number }>;
export type UsageShippedLabels = Readonly<{ week: (start: string) => string; noDate: string; countLine: (total: number) => string; mixed: string; noMergeDate: string;
  colourBy: 'agent' | 'accent'; accentRamp?: string; values: UsageChartValuesLabels & Readonly<{ weekColumn: string; countColumn: string }> }>;

export function UsageShipped(props: AgentsProps & Readonly<{ model: UsageShippedModel; labels: UsageShippedLabels }>) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const ink = resolveUsageChartInk(props.theme, props.paint);
  const svgText = useUsageChartSvgText(props.theme);
  const height = 120;
  const bottom = height - 18;
  const model = props.model;
  const spineInk = props.paint.accent;
  const mix = `usage-shipped-mix-${useId().replace(/[^a-zA-Z0-9_-]/gu, '')}`;
  const byAgent = model.mode === 'weeks' && props.labels.colourBy === 'agent';
  const agentsById = byAgent ? indexAgentsById(props.agents) : null;
  const counts = new Map<string, number>();
  if (byAgent) for (const week of model.weeks) for (const spine of week.spines) counts.set(spine, (counts.get(spine) ?? 0) + 1);
  const weeklyCounts = model.mode === 'weeks' && !byAgent ? model.weeks.map(week => week.spines.length).filter(count => count > 0) : [];
  const low = weeklyCounts.length ? Math.min(...weeklyCounts) : 0;
  const high = weeklyCounts.length ? Math.max(...weeklyCounts) : 0;
  const accent = (count: number) => resolveHappierSeriesRampColor(spineInk, props.paint.paper,
    resolveHappierSeriesRampStep(high - count, high - low + 1));
  const rampKey: UsageChartKeyItem[] = (low === high ? low ? [low] : [] : [low, high]).map(count => ({
    id: `merges-${count}`, label: props.labels.countLine(count), swatch: { kind: 'dot', color: accent(count) },
  }));
  const hits: ChartPlotHit[] = [];
  const keyItems: UsageChartKeyItem[] = model.mode === 'weeks' ? [
    ...rampKey,
    ...(byAgent ? props.agents.filter((agent) => counts.get(agent.id)).map((agent) => ({ id: agent.id, label: agent.shortName ?? agent.name, value: String(counts.get(agent.id)), swatch: { kind: 'dot' as const, color: agent.color } })) : []),
    ...(byAgent ? [{ id: 'mixed', label: props.labels.mixed, value: String(counts.get('mixed') ?? 0), swatch: { kind: 'split' as const, colors: [props.agents[0]?.color ?? ink.neutral, props.agents[1]?.color ?? ink.neutral] as const } }] : []),
    { id: 'undated', label: props.labels.noMergeDate, value: String(model.undated), swatch: { kind: 'hatch', color: ink.neutral } },
  ] : [];
  // Nothing merged is a statement, not a drawing: no axis over an empty shelf.
  if (model.total === 0) return <UsageChartColumn testID={props.testID} onLayout={onLayout}>
    <HappierText style={svgText.styles.body}>{props.labels.countLine(0)}</HappierText>
  </UsageChartColumn>;
  return <UsageChartColumn testID={props.testID} onLayout={onLayout}>
    <ChartDrawing style={{ height }} accessibilityLabel={props.label}>
      {width !== null ? <Svg width={width} height={height}>
        <Defs>
          <Pattern id={mix} width={5} height={5} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <Rect width={5} height={5} fill={props.agents[0]?.color ?? ink.neutral} /><Rect width={2.5} height={5} fill={props.agents[1]?.color ?? ink.neutral} />
          </Pattern>
        </Defs>
        {model.mode === 'count' ? (() => {
          const n = model.total, spine = Math.max(3, Math.min(9, (width - 4) / Math.max(1, n) - 2.5));
          const perRow = Math.max(1, Math.floor((width - 4) / (spine + 2.5))), rows = Math.max(1, Math.ceil(n / perRow)), per = Math.ceil(n / rows);
          const rowRoom = bottom - 4;
          const rowGap = Math.min(6, rowRoom / rows / 2);
          const rowHeight = Math.min(46, (rowRoom - (rows - 1) * rowGap) / rows);
          hits.push({ key: 'count', testID: props.testID ? `${props.testID}.count` : undefined,
            datum: { keyboard: false, placement: 'top', label: props.label, value: props.labels.countLine(model.total), color: spineInk },
            bounds: { x: 0, y: 0, width, height: bottom } });
          return [...Array.from({ length: n }, (_, index) => {
            const row = Math.floor(index / per), column = index % per, h = rowHeight * (0.72 + ((index * 7) % 5) * 0.06);
            return <Rect key={index} x={r1(column * (spine + 2.5))} y={r1(bottom - row * (rowHeight + rowGap) - h)} width={r1(spine)} height={r1(h)} rx={1} fill={spineInk} />;
          }), <Path key="base" d={`M0,${bottom + 0.5}H${width}`} stroke={ink.base} strokeWidth={1} />,
          svgText.draw({ x: 0, y: height - 3, text: props.labels.countLine(n) }, 'count')];
        })() : (() => {
          const n = Math.max(1, model.weeks.length), tail = Math.min(54, width / 3), slot = (width - tail) / n;
          const gap = Math.min(6, slot / 4), column = slot - gap, unit = Math.min(20, (bottom - 10) / 7);
          const out: ReactNode[] = [];
          model.weeks.forEach((week, index) => {
            const x = index * slot;
            const pitch = Math.min(6.5, column / Math.max(1, week.spines.length));
            const w = Math.min(5, pitch * 0.8);
            const weekInk = accent(week.spines.length);
            week.spines.forEach((spine, j) => {
              const h = unit * (0.8 + ((index * 7 + j * 3) % 5) * 0.06) * 3.2;
              const color = byAgent ? agentsById?.get(spine)?.color ?? ink.neutral : weekInk;
              out.push(<Rect key={`${index}-${j}`} x={x + j * pitch} y={r1(bottom - h)} width={w} height={r1(h)} rx={1}
                fill={byAgent && spine === 'mixed' ? `url(#${mix})` : color} />);
              hits.push({ key: `spine-${index}-${j}`, testID: props.testID ? `${props.testID}.spine.${index}.${j}` : undefined,
                datum: { keyboard: false, placement: 'top', label: `${props.label} · ${byAgent ? `${props.labels.week(week.start)} · ${spine === 'mixed' ? props.labels.mixed : agentsById?.get(spine)?.name ?? spine}` : props.labels.week(week.start)}`,
                  value: props.labels.countLine(1), color }, bounds: { x: x + j * pitch, y: bottom - h, width: w, height: h } });
            });
            if (index % 3 === 0) out.push(svgText.draw({ x, y: height - 3, text: props.labels.week(week.start) }, `w${index}`));
          });
          out.push(<Path key="base" d={`M0,${bottom + 0.5}H${width - tail + 4}`} stroke={ink.base} strokeWidth={1} />);
          const ux = width - tail + 14;
          for (let j = 0; j < model.undated; j++) out.push(<Rect key={`u${j}`} x={ux + (j % 6) * 7} y={r1(bottom - unit * 2.6)} width={4.5} height={r1(unit * 2.6)} rx={1} fill="none" stroke={ink.neutral} strokeDasharray="2 1.5" />);
          if (model.undated > 0) hits.push({ key: 'undated', testID: props.testID ? `${props.testID}.undated` : undefined,
            datum: { keyboard: false, placement: 'top', label: `${props.label} · ${props.labels.noMergeDate}`, value: props.labels.countLine(model.undated), color: ink.neutral },
            bounds: { x: ux, y: bottom - unit * 2.6, width: Math.min(6, model.undated) * 7, height: unit * 2.6 } });
          out.push(svgText.draw({ x: ux - 2, y: height - 3, text: props.labels.noDate }, 'nodate'));
          return out;
        })()}
      </Svg> : null}
      {width !== null ? <ChartPlotHitTarget width={width} height={height} testID={props.testID ? `${props.testID}.plot` : undefined}
        hitAt={(x, y) => findTopChartMark(hits, x, y)} /> : null}
    </ChartDrawing>
    <UsageChartValues lead={keyItems.length ? <UsageChartKey theme={props.theme} items={keyItems} note={rampKey.length ? props.labels.accentRamp : undefined} /> : null} theme={props.theme} label={props.label} labels={props.labels.values} testID={props.testID}
      hasRows={model.mode === 'count' || model.weeks.some((week) => week.spines.length > 0) || model.undated > 0}
      table={() => ({ columns: [{ label: props.labels.values.weekColumn }, { label: props.labels.values.countColumn }],
        rows: model.mode === 'count' ? [[props.label, props.labels.countLine(model.total)]] : [
          ...model.weeks.flatMap(week => week.spines.map(spine => [byAgent
            ? `${props.labels.week(week.start)} · ${spine === 'mixed' ? props.labels.mixed : agentsById?.get(spine)?.name ?? spine}`
            : props.labels.week(week.start), props.labels.countLine(1)])),
          ...(model.undated > 0 ? [[props.labels.noMergeDate, props.labels.countLine(model.undated)]] : []),
        ] })} />
  </UsageChartColumn>;
}

/* ═════ Constellation (new body): how Agents worked together, from witnessed directed typed relations ═════ */

export type UsageConstellationModel = Readonly<{
  /** Each Agent's share sizes its planet; null = unknown share (drawn small, never estimated). */
  nodes: readonly Readonly<{ agentId: string | null; share: number | null }>[];
  /** Null = no collaboration summary: nodes only, said plainly; never co-running time as a stand-in. */
  edges: readonly Readonly<{ from: string; to: string; kind: 'session' | 'run' | 'native'; count: number }>[] | null;
  unknownStarts: number | null;
}>;
export type UsageConstellationLabels = Pick<UsageChartValuesLabels, 'unknownLabel'> & Readonly<{ kinds: Readonly<{ session: string; run: string; native: string }>; arrowNote: string;
  unknownStarts: (count: number) => string; nodesOnly: string; unknownAgent: string;
  values: UsageChartValuesLabels & Readonly<{ agentColumn: string; shareColumn: string; kindColumn: string; countColumn: string }> }>;
const EDGE_DASH = { session: undefined, run: '5 3', native: '1.5 3' } as const;
const CONSTELLATION_SLOTS = 7;

export function UsageConstellation(props: AgentsProps & Readonly<{ model: UsageConstellationModel; labels: UsageConstellationLabels; renderPlanet?: UsagePlanetSlot }>) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const unknown = formatHappierDataValue(null, undefined, props.labels.unknownLabel);
  const ink = resolveUsageChartInk(props.theme, props.paint);
  const svgText = useUsageChartSvgText(props.theme);
  // Marker ids are document-global; each drawing owns its own so another edition on the page can't supply its arrows.
  const markerId = `usage-const-${useId().replace(/[^a-zA-Z0-9_-]/gu, '')}`;
  const phone = width !== null && width < 600;
  // Every linked member is placed; the composed slots fill with the largest unlinked ones (the values table keeps every
  // member). More linked members than slots go round one ring, planets scaled to fit.
  const linked = new Set((props.model.edges ?? []).flatMap((edge) => [edge.from, edge.to]));
  const nodes = props.model.nodes.length <= CONSTELLATION_SLOTS ? props.model.nodes : (() => {
    const room = Math.max(0, CONSTELLATION_SLOTS - props.model.nodes.filter((node) => node.agentId !== null && linked.has(node.agentId)).length);
    const kept = new Set(props.model.nodes.filter((node) => node.agentId === null || !linked.has(node.agentId))
      .sort((a, b) => (b.share ?? 0) - (a.share ?? 0)).slice(0, room));
    return props.model.nodes.filter((node) => (node.agentId !== null && linked.has(node.agentId)) || kept.has(node));
  })();
  const crowded = nodes.length > CONSTELLATION_SLOTS;
  const scale = crowded ? Math.sqrt(CONSTELLATION_SLOTS / nodes.length) : 1;
  const height = crowded ? (phone ? 380 : 360) : phone ? 340 : 330;
  const slots = phone ? [[0.32, 0.3], [0.74, 0.4], [0.3, 0.78], [0.72, 0.82], [0.12, 0.56], [0.86, 0.14], [0.55, 0.6]]
    : [[0.34, 0.4], [0.68, 0.38], [0.5, 0.8], [0.14, 0.74], [0.88, 0.78], [0.12, 0.2], [0.9, 0.16]];
  const agentsById = indexAgentsById(props.agents);
  const colour = (id: string | null) => agentOfMap(agentsById, id)?.color ?? ink.neutral;
  const keyItems: UsageChartKeyItem[] = props.model.edges ? (['session', 'run', 'native'] as const).map((kind) => ({ id: kind, label: props.labels.kinds[kind],
    swatch: { kind: 'line' as const, color: ink.text, dashed: kind === 'run', dotted: kind === 'native' } })) : [];
  return <UsageChartColumn testID={props.testID} onLayout={onLayout}>
    <ChartDrawing style={{ height }} accessibilityLabel={props.label}>
      {width !== null ? (() => {
        const ring = (index: number) => {
          const angle = -Math.PI / 2 + (index / nodes.length) * 2 * Math.PI;
          return [width / 2 + Math.cos(angle) * width * 0.38, height * 0.46 + Math.sin(angle) * height * 0.36] as const;
        };
        const position = new Map(nodes.map((node, index) => [node.agentId, crowded ? ring(index) : [slots[index]![0]! * width, slots[index]![1]! * height] as const]));
        const radiusScale = phone ? 22 : 30;
        const defaultRadius = (9 + Math.sqrt(0.02) * radiusScale) * scale;
        const radiusByAgentId = new Map<string | null, number>();
        for (let i = 0; i < nodes.length; i += 1) {
          const node = nodes[i]!;
          if (!radiusByAgentId.has(node.agentId)) {
            radiusByAgentId.set(node.agentId, (9 + Math.sqrt(node.share ?? 0.02) * radiusScale) * scale);
          }
        }
        const radius = (id: string | null) => radiusByAgentId.get(id) ?? defaultRadius;
        const edges = (props.model.edges ?? []).filter((edge) => position.has(edge.from) && position.has(edge.to));
        const directedEdgeCounts = new Map<string, number>();
        for (let i = 0; i < edges.length; i += 1) {
          const edge = edges[i]!;
          const pairKey = `${edge.from}\u0000${edge.to}`;
          directedEdgeCounts.set(pairKey, (directedEdgeCounts.get(pairKey) ?? 0) + 1);
        }
        const edgeMarks: ReactNode[] = [];
        // A crowded ring on a phone has no room under each planet: names sit beside their planet facing the
        // centre, kept inside the drawing, and the Orbit's label owner moves any that would touch down a line.
        const fontSize = svgText.styles.body.fontSize ?? 13;
        const countHeight = fontSize * 1.5;
        const occupiedCountCells = new Set<number>();
        const cellColumns = Math.ceil(width / fontSize);
        const reserveCount = (x: number, y: number, span: number) => {
          const left = x - span / 2 - 2, right = x + span / 2 + 2;
          const top = y - fontSize, bottom = top + countHeight;
          if (left < 0 || right >= width || top < 0 || bottom >= height) return false;
          const cells: number[] = [];
          for (let row = Math.floor(top / fontSize); row <= Math.floor(bottom / fontSize); row++) {
            for (let column = Math.floor(left / fontSize); column <= Math.floor(right / fontSize); column++) {
              const cell = row * cellColumns + column;
              if (occupiedCountCells.has(cell)) return false;
              cells.push(cell);
            }
          }
          for (const cell of cells) occupiedCountCells.add(cell);
          return true;
        };
        // Keep counts on their own path. In dense crossings the arrow remains inspectable and Values lists every count.
        const placeCount = (span: number, at: (t: number) => { x: number; y: number }) => {
          for (const fraction of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
            const point = at(fraction);
            if (reserveCount(point.x, point.y, span)) return point;
          }
          return null;
        };
        const nameOf = (id: string | null) => shortNameFromMap(agentsById, id, props.labels.unknownAgent);
        const besideLabels = phone && crowded ? (() => {
          const boxes = nodes.map((node) => {
            const [x, y] = position.get(node.agentId)!, r = radius(node.agentId), text = nameOf(node.agentId);
            const span = text.length * fontSize * 0.7, anchor = x >= width / 2 ? 'end' as const : 'start' as const;
            const beside = anchor === 'end' ? x - r - 6 : x + r + 6;
            return { x: anchor === 'start' ? Math.min(beside, width - span) : Math.max(beside, span), y: y + 4, span, anchor };
          });
          const ys = placeUsageOrbitLabels(boxes, { height, line: fontSize + 3 });
          return new Map(nodes.map((node, index) => [node.agentId, { ...boxes[index]!, y: ys[index]! }]));
        })() : null;
        const labelOf = (id: string | null) => {
          const [x, y] = position.get(id)!;
          return besideLabels?.get(id) ?? { x, y: y + radius(id) + 15, span: nameOf(id).length * fontSize * 0.7, anchor: 'middle' as const };
        };
        // An arrow leaves and arrives beside a name, never over it.
        const coversName = (id: string, point: { x: number; y: number }) => {
          const { x, y, span, anchor } = labelOf(id);
          const left = anchor === 'middle' ? x - span / 2 : anchor === 'end' ? x - span : x;
          return point.x > left - 3 && point.x < left + span + 3 && point.y > y - fontSize - 2 && point.y < y + 6;
        };
        return <>
          <Svg width={width} height={height}>
            <Defs>{nodes.map((node) => <Marker key={agentKey(node.agentId)} id={`${markerId}-arrow-${node.agentId}`} viewBox="0 0 8 8" refX={7} refY={4} markerWidth={9} markerHeight={9}
              markerUnits="userSpaceOnUse" orient="auto-start-reverse"><Path d="M0,0L8,4L0,8Z" fill={colour(node.agentId)} /></Marker>)}</Defs>
            {edges.map((edge, index) => {
              const stroke = 1 + Math.sqrt(edge.count) * 0.28;
              const [x1, y1] = position.get(edge.from)!, [x2, y2] = position.get(edge.to)!;
              const datum = { keyboard: false, label: `${props.label} · ${fullNameFromMap(agentsById, edge.from, props.labels.unknownAgent)} → ${fullNameFromMap(agentsById, edge.to, props.labels.unknownAgent)} · ${props.labels.kinds[edge.kind]}`,
                value: formatHappierDataValue(edge.count), color: colour(edge.from) };
              const countText = String(edge.count);
              const countWidth = countText.length * fontSize * 0.7;
              if (edge.from === edge.to) {
                const r = radius(edge.from);
                const startY = y1 - r * 0.62, controlY = y1 - r * 2.8;
                const d = `M${r1(x1 - r * 0.75)},${r1(startY)}C${r1(x1 - r * 2.4)},${r1(controlY)} ${r1(x1 + r * 2.4)},${r1(controlY)} ${r1(x1 + r * 0.75)},${r1(startY)}`;
                const middle = { x: x1, y: y1 - r * 2.35 };
                const label = placeCount(countWidth, (t) => {
                  const u = 1 - t;
                  return { x: x1 + r * (0.75 * (t ** 3 - u ** 3) + 7.2 * u * t * (t - u)),
                    y: middle.y + (0.75 - 3 * u * t) * (startY - controlY) };
                });
                const focus = label ?? middle;
                edgeMarks.push(<ChartPathMark key={index} testID={`${props.testID}.edge.${index}`} datum={datum} d={d} strokeWidth={r1(stroke)}
                  bounds={{ x: 0, y: 0, width, height }}
                  focusBounds={{ x: focus.x - countWidth / 2, y: focus.y - fontSize, width: countWidth, height: countHeight }} />);
                return <G key={index}>
                  <Path d={d}
                    fill="none" stroke={colour(edge.from)} strokeOpacity={0.9} strokeWidth={r1(stroke)} strokeDasharray={EDGE_DASH[edge.kind]} markerEnd={`url(#${markerId}-arrow-${edge.from})`} />
                  {label && svgText.draw({ ...label, anchor: 'middle', tone: 'strong', halo: props.paint.paper, text: countText })}
                </G>;
              }
              const dx = x2 - x1, dy = y2 - y1, length = Math.hypot(dx, dy) || 1, ux = dx / length, uy = dy / length;
              const twin = (directedEdgeCounts.get(`${edge.from}\u0000${edge.to}`) ?? 0) > 1;
              const back = directedEdgeCounts.has(`${edge.to}\u0000${edge.from}`);
              const bend = twin ? (edge.kind === 'session' ? -40 : 0) : back ? -40 : 14;
              const ax = x1 + ux * (radius(edge.from) + 4), ay = y1 + uy * (radius(edge.from) + 4), bx = x2 - ux * (radius(edge.to) + 7), by = y2 - uy * (radius(edge.to) + 7);
              const cx = (ax + bx) / 2 - uy * bend, cy = (ay + by) / 2 + ux * bend;
              const curve = (t: number) => {
                const u = 1 - t;
                return { x: u * u * ax + 2 * u * t * cx + t * t * bx, y: u * u * ay + 2 * u * t * cy + t * t * by };
              };
              // The drawn part of the curve runs from its last point over the first name to its first point over the second.
              let start = 0, end = 1;
              for (let step = 0; step < 25; step += 1) {
                const t = step / 50;
                if (coversName(edge.from, curve(t))) start = t + 0.02;
                if (coversName(edge.to, curve(1 - t))) end = 1 - t - 0.02;
              }
              const { x: sx, y: sy } = curve(start), { x: tx, y: ty } = curve(end);
              const mix = (from: number, middle: number, to: number) => (1 - start) * (1 - end) * from
                + (start * (1 - end) + end * (1 - start)) * middle + start * end * to;
              const mx = mix(ax, cx, bx), my = mix(ay, cy, by);
              const at = (t: number) => {
                const u = 1 - t;
                return { x: u * u * sx + 2 * u * t * mx + t * t * tx - uy * bend * 0.12,
                  y: u * u * sy + 2 * u * t * my + t * t * ty + ux * bend * 0.12 + 4 };
              };
              const label = placeCount(countWidth, at);
              const focus = label ?? at(0.5);
              const d = `M${r1(sx)},${r1(sy)}Q${r1(mx)},${r1(my)} ${r1(tx)},${r1(ty)}`;
              edgeMarks.push(<ChartPathMark key={index} testID={`${props.testID}.edge.${index}`} datum={datum} d={d} strokeWidth={r1(stroke)}
                bounds={{ x: 0, y: 0, width, height }}
                focusBounds={{ x: focus.x - countWidth / 2, y: focus.y - fontSize, width: countWidth, height: countHeight }} />);
              return <G key={index}>
                <Path d={d} fill="none" stroke={colour(edge.from)} strokeOpacity={0.9} strokeWidth={r1(stroke)}
                  strokeDasharray={EDGE_DASH[edge.kind]} markerEnd={`url(#${markerId}-arrow-${edge.from})`} />
                {label && svgText.draw({ ...label, anchor: 'middle', tone: 'strong', halo: props.paint.paper, text: countText })}
              </G>;
            })}
            {nodes.map((node) => { const [x, y] = position.get(node.agentId)!; return <G key={`n${node.agentId}`}>
              {!props.renderPlanet ? <Circle cx={r1(x)} cy={r1(y)} r={r1(radius(node.agentId) * 0.8)} fill={colour(node.agentId)} /> : null}
              {svgText.draw({ ...labelOf(node.agentId), tone: 'strong', size: 'body', ...(besideLabels ? { halo: props.paint.paper } : {}), text: nameOf(node.agentId) })}
            </G>; })}
          </Svg>
          {edgeMarks}
          {nodes.map((node) => {
            const [x, y] = position.get(node.agentId)!, r = radius(node.agentId);
            return <ChartMark key={`datum-${node.agentId}`} testID={`${props.testID}.node.${node.agentId}`}
              datum={{ keyboard: false, label: `${props.label} · ${fullNameFromMap(agentsById, node.agentId, props.labels.unknownAgent)}`, value: node.share === null ? unknown : exactPercent(node.share), color: colour(node.agentId) }}
              bounds={{ x: x - r, y: y - r, width: r * 2, height: r * 2 }} />;
          })}
          {props.renderPlanet ? nodes.map((node) => {
            const [x, y] = position.get(node.agentId)!, r = radius(node.agentId), size = Math.ceil(r * 2.9);
            return <View key={`p${node.agentId}`} pointerEvents="none" style={{ position: 'absolute', left: r1(x - size / 2), top: r1(y - size / 2), width: size, height: size }}>
              {props.renderPlanet!({ size, radius: r, halo: 0.45, tail: 0, rise: 0.9, rotate: -0.5, style: 'rich', ink: colour(node.agentId) })}
            </View>;
          }) : null}
        </>;
      })() : null}
    </ChartDrawing>
    {/* The arrow's meaning and the unnamed starters are read with the values (82E); "no collaboration yet" stays in view. */}
    {props.model.edges?.length ? null : <UsageChartCaption theme={props.theme}>{props.labels.nodesOnly}</UsageChartCaption>}
    <UsageChartValues lead={props.model.edges?.length ? <UsageChartKey theme={props.theme} items={keyItems} /> : null}
      reading={props.model.edges?.length ? [props.labels.arrowNote, props.model.unknownStarts !== null && props.model.unknownStarts > 0
        ? props.labels.unknownStarts(props.model.unknownStarts) : null].filter(Boolean).join(' · ') : undefined} theme={props.theme} label={props.label} labels={props.labels.values} testID={props.testID}
      hasRows={props.model.nodes.length > 0 || (props.model.edges?.length ?? 0) > 0}
      table={() => ({ columns: [{ label: props.labels.values.agentColumn }, { label: props.labels.values.shareColumn },
        { label: props.labels.values.kindColumn }, { label: props.labels.values.countColumn }], rows: [
          ...props.model.nodes.map(node => [fullNameFromMap(agentsById, node.agentId, props.labels.unknownAgent), node.share === null ? unknown : exactPercent(node.share), '', '']),
          ...(props.model.edges ?? []).map(edge => [`${fullNameFromMap(agentsById, edge.from, props.labels.unknownAgent)} → ${fullNameFromMap(agentsById, edge.to, props.labels.unknownAgent)}`,
            '', props.labels.kinds[edge.kind], formatHappierDataValue(edge.count)]),
        ] })} />
  </UsageChartColumn>;
}
