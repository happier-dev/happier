import { useId, useState } from 'react';
import { View } from 'react-native';
import { Circle, Defs, G, Line, LinearGradient, Path, Pattern, Rect, Stop } from 'react-native-svg';

import type { HappierUiTheme } from '../../../environment/types.js';
import { ChartDrawing, ChartPlotHitTarget, resolveChartColumnKey, type ChartPlotHit } from '../../data/ChartDatum.js';
import { UsageDecorativeSvg as Svg, usageChartFitText, usageChartRound as r1, useUsageChartSvgText, useUsageChartWidth, type UsageChartPaint } from './chartKit.js';
import type { UsagePlanetSlot } from './usagePlanetSlot.js';

/** Hours on the day's own clock. */
export type UsageDayHours = Readonly<{ from: number; to: number }>;

/** One Session's day: when it worked, when it waited, and whether it is working at this moment. */
export type UsageDayHorizonRow = Readonly<{
  id: string; name: string; color: string;
  /** Its exact times in words, read on hover, focus and by a screen reader. */
  reading: string;
  live: boolean;
  spans: readonly UsageDayHours[];
  waits: readonly UsageDayHours[];
}>;

type HorizonBase = Readonly<{
  theme: HappierUiTheme; label: string;
  /** Absent, the drawing measures the width it is given. */
  width?: number;
  height: number;
  clock: (hour: number) => string;
  testID?: string;
}>;

/** Under the horizon: the clock. */
const AXIS_PX = 22;
/** Between the lowest bar and the horizon: the planet rises here. */
const FOOT_PX = 24;
const ROW_MIN_PX = 7, ROW_MAX_PX = 22, NAME_ROW_MIN_PX = 13, NAMED_MIN_WIDTH_PX = 560;
const PLANET_BOX_PX = 60, PLANET_RADIUS_PX = 17;
const LATER_LINE_PX = 20, LATER_ROW_MIN_PX = 12, LATER_CLOCK_MIN_HEIGHT_PX = 120;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** How many Sessions a drawing of this height holds; a caller names only those. */
export function usageDayHorizonCapacity(height: number): number {
  return Math.max(1, Math.floor((height - AXIS_PX - FOOT_PX - ROW_MIN_PX / 2) / ROW_MIN_PX) + 1);
}

/** How many runs ahead a drawing of this height holds; the first line stands for the rest once they do not all fit. */
export function usageLaterHorizonCapacity(height: number): number {
  return height < LATER_CLOCK_MIN_HEIGHT_PX ? Math.max(1, Math.floor((height - 18) / LATER_LINE_PX))
    : Math.max(1, Math.floor((height - AXIS_PX - FOOT_PX - 30) / LATER_ROW_MIN_PX) + 1);
}

function fitLater<T>(runs: readonly T[], height: number) {
  const room = usageLaterHorizonCapacity(height);
  const shown = runs.slice(0, runs.length > room ? Math.max(1, room - 1) : room);
  return { shown, rest: runs.length - shown.length };
}

/** The scenes' ground line: it fades at both ends. */
function Horizon(props: Readonly<{ id: string; from: number; to: number; y: number; ink: string }>) {
  return <>
    <Defs><LinearGradient id={props.id} gradientUnits="userSpaceOnUse" x1={props.from} x2={props.to} y1={0} y2={0}>
      {[[0, 0.08], [0.08, 0.5], [0.92, 0.5], [1, 0.08]].map(([offset, opacity]) =>
        <Stop key={offset} offset={offset} stopColor={props.ink} stopOpacity={opacity} />)}
    </LinearGradient></Defs>
    <Rect x={r1(props.from)} y={r1(props.y - 0.65)} width={r1(props.to - props.from)} height={1.3} rx={0.65} fill={`url(#${props.id})`} />
  </>;
}

/** What has not happened yet is still dots. */
function DotField(props: Readonly<{ id: string; from: number; to: number; base: number; ink: string; opacity: number }>) {
  if (props.to - props.from < 4) return null;
  return <>
    <Defs><Pattern id={props.id} width={8} height={8} patternUnits="userSpaceOnUse" x={r1(props.from)} y={r1(props.base - 4)}>
      <Circle cx={4} cy={4} r={0.8} fill={props.ink} fillOpacity={props.opacity} />
    </Pattern></Defs>
    <Rect x={r1(props.from)} y={4} width={r1(props.to - props.from)} height={r1(Math.max(0, props.base - 8))} fill={`url(#${props.id})`} />
  </>;
}

function hourTicks(domain: UsageDayHours, width: number): number[] {
  const span = domain.to - domain.from;
  const room = Math.max(1, Math.floor(width / 90));
  const step = [1, 2, 3, 4, 6, 12].find(hours => span / hours <= room) ?? 24;
  const ticks: number[] = [];
  for (let hour = Math.ceil(domain.from / step) * step; hour <= domain.to; hour += step) ticks.push(hour);
  return ticks;
}

/**
 * The day so far on one horizon (Home Today): each Session is a bar per working span, the earliest at the foot; its waits
 * for the person are dashed inside its row; the Brand planet stands where the day is now. A drawing too short for every
 * Session keeps the latest and counts the rest. Names stand beside the bars once there is room for them; every Session is
 * read by pointer or arrow keys.
 */
export function UsageDayHorizon(props: HorizonBase & Readonly<{
  /** Earliest start first. */
  rows: readonly UsageDayHorizonRow[];
  domain: UsageDayHours;
  /** Null on a day that is over: no planet and no "now". */
  now: number | null;
  /** The paper its waits are cut out to. */
  paint: UsageChartPaint;
  waitColor: string;
  moreLabel: (count: number) => string;
  renderPlanet: UsagePlanetSlot;
}>) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const id = useId().replace(/[^a-zA-Z0-9_-]/gu, '');
  const svgText = useUsageChartSvgText(props.theme);
  const [focused, setFocused] = useState<string | null>(null);
  const { height, domain, now } = props;
  if (width === null) return <View testID={props.testID} onLayout={onLayout} style={{ height }} />;
  const rows = props.rows.slice(-usageDayHorizonCapacity(height));
  const more = props.rows.length - rows.length;
  const base = height - AXIS_PX;
  const pitch = clamp((base - FOOT_PX) / Math.max(rows.length, 4), ROW_MIN_PX, ROW_MAX_PX);
  const bar = pitch > 15 ? 7 : pitch > 10 ? 6 : 4;
  const span = Math.max(domain.to - domain.from, 0.01);
  const x = (hour: number) => ((hour - domain.from) / span) * width;
  const nowX = now === null ? null : x(now);
  const ink = props.theme.colors.text;
  const { paper } = props.paint;
  const named = width >= NAMED_MIN_WIDTH_PX && pitch > NAME_ROW_MIN_PX;
  const characterPx = svgText.fontSize * 0.52;
  const drawn = rows.map((row, index) => {
    const y = base - FOOT_PX - index * pitch;
    const all = [...row.spans, ...row.waits];
    const start = x(Math.min(...all.map(part => part.from)));
    return { row, y, start, end: Math.max(start + bar, x(Math.max(...all.map(part => part.to)))) };
  });
  const hitOf = (at: (typeof drawn)[number]): ChartPlotHit => ({ key: at.row.id,
    bounds: { x: at.start, y: at.y - bar / 2, width: at.end - at.start, height: bar },
    datum: { label: at.row.name, value: at.row.reading, color: at.row.color } });
  // Read as the eye does: the latest Session, on top, first.
  const reading = [...drawn].reverse();
  const focus = Math.max(0, reading.findIndex(at => at.row.id === focused));
  const nowLabel = now === null ? '' : props.clock(now);
  const nowRoom = (nowLabel.length + 6) * characterPx;
  return <ChartDrawing testID={props.testID} style={{ height, overflow: 'hidden' }} accessibilityLabel={props.label}>
    <View onLayout={onLayout} style={{ height: 0 }} />
    <Svg width={width} height={height}>
      {nowX === null ? null : <DotField id={`day-field-${id}`} from={nowX + 14} to={width} base={base} ink={ink} opacity={0.2} />}
      {drawn.map(({ row, y, start, end }) => {
        const need = row.name.length * characterPx + 24;
        const after = row.live && nowX !== null ? width - nowX - 20 : (nowX ?? width) - end;
        const before = after < need;
        const label = !named || (before && start <= need - 12 && row.live) ? null
          : before && start > need - 12 ? { x: start - 8, anchor: 'end' as const, room: start - 8 }
            : { x: row.live && nowX !== null ? nowX + 20 : end + 8, anchor: 'start' as const, room: Math.max(after, characterPx * 6) };
        return <G key={row.id}>
          {row.spans.map((part, index) => <Rect key={index} x={r1(x(part.from))} y={r1(y - bar / 2)}
            width={r1(Math.max(bar, x(part.to) - x(part.from)))} height={bar} rx={bar / 2} fill={row.color} />)}
          {row.waits.map((part, index) => {
            const from = x(part.from), to = Math.max(from + 5, x(part.to));
            return <G key={`w${index}`}>
              <Rect x={r1(from)} y={r1(y - bar / 2)} width={r1(to - from)} height={bar} fill={paper} />
              <Path d={`M${r1(from + 1)},${r1(y)}H${r1(to - 1)}`} stroke={props.waitColor} strokeWidth={1.6} strokeDasharray="1.5 3" strokeLinecap="round" />
            </G>;
          })}
          {label === null ? null : svgText.draw({ x: label.x, y: y + svgText.fontSize * 0.34, anchor: label.anchor,
            text: usageChartFitText(row.name, label.room, svgText.fontSize), tone: row.live ? 'text' : 'secondary' })}
        </G>;
      })}
      <Horizon id={`day-horizon-${id}`} from={0} to={width} y={base} ink={ink} />
      {nowX === null ? null : <Line x1={r1(nowX)} x2={r1(nowX)} y1={4} y2={r1(base - 14)} stroke={ink} strokeOpacity={0.16} strokeDasharray="1 3.2" strokeLinecap="round" />}
      {hourTicks(domain, width).filter(hour => (nowX === null || Math.abs(x(hour) - nowX) > nowRoom) && x(hour) > 14 && x(hour) < width - 14)
        .map(hour => svgText.draw({ x: x(hour), y: height - 5, anchor: 'middle', text: props.clock(hour) }, `t${hour}`))}
      {nowX === null ? null : svgText.draw({ x: Math.min(nowX, width - (nowLabel.length * characterPx) / 2), y: height - 5, anchor: 'middle', text: nowLabel, tone: 'strong' }, 'now')}
      {more > 0 ? svgText.draw({ x: 0, y: svgText.fontSize, text: props.moreLabel(more) }, 'more') : null}
    </Svg>
    {nowX === null ? null : <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left: nowX - PLANET_BOX_PX / 2, top: base - PLANET_BOX_PX / 2, width: PLANET_BOX_PX, height: PLANET_BOX_PX / 2, overflow: 'hidden' }}>
      {props.renderPlanet({ size: PLANET_BOX_PX, radius: PLANET_RADIUS_PX, halo: 0.8, tail: 0, rise: 1, rotate: 0, style: 'rich', light: 1 })}
    </View>}
    <ChartPlotHitTarget width={width} height={height} testID={props.testID ? `${props.testID}.plot` : undefined}
      hitAt={(px, py) => {
        const at = drawn.find(row => Math.abs(row.y - py) <= pitch / 2 && px >= row.start - 2 && px <= row.end + 2);
        return at && hitOf(at);
      }}
      {...(reading.length > 0 ? { keyboard: { hit: hitOf(reading[focus]!), nativeAdjustable: true, move: (key: string) => {
        const next = resolveChartColumnKey(key === 'ArrowDown' || key === 'increment' ? 'ArrowRight'
          : key === 'ArrowUp' || key === 'decrement' ? 'ArrowLeft' : key, focus, reading.length);
        if (next === null) return false;
        setFocused(reading[next]!.row.id);
        return true;
      } } } : {})} />
  </ChartDrawing>;
}

/**
 * What is scheduled for the rest of today, beside the day: later runs stand higher, the soonest at the foot. A short
 * drawing is a list; a taller one folds the remaining hours onto its own horizon. No run claims a length.
 */
export function UsageLaterHorizon(props: HorizonBase & Readonly<{
  /** Soonest first. */
  runs: readonly Readonly<{ id: string; name: string; at: number }>[];
  now: number;
  laterLabel: (count: number) => string;
}>) {
  const [width, onLayout] = useUsageChartWidth(props.width);
  const id = useId().replace(/[^a-zA-Z0-9_-]/gu, '');
  const svgText = useUsageChartSvgText(props.theme);
  const { height } = props;
  if (width === null) return <View testID={props.testID} onLayout={onLayout} style={{ height }} />;
  const ink = props.theme.colors.text;
  const { shown, rest } = fitLater(props.runs, height);
  const characterPx = svgText.fontSize * 0.52;
  const mark = (x: number, y: number, key: string) => <Rect key={key} x={r1(x)} y={r1(y - 3.5)} width={12} height={7} rx={3.5} fill="none"
    stroke={ink} strokeOpacity={0.55} strokeWidth={1.2} strokeDasharray="2 2" />;
  const spoken = [props.label, ...props.runs.map(run => `${props.clock(run.at)} ${run.name}`)].join(', ');
  const list = height < LATER_CLOCK_MIN_HEIGHT_PX;
  const base = height - AXIS_PX;
  const x = (hour: number) => 18 + ((hour - props.now) / Math.max(24 - props.now, 0.01)) * (width - 30);
  const pitch = clamp((base - 30 - FOOT_PX) / Math.max(shown.length, 4), LATER_ROW_MIN_PX, ROW_MAX_PX);
  return <View testID={props.testID} accessible accessibilityLabel={spoken} style={{ height, overflow: 'hidden' }}>
    <Svg width={width} height={height}>
      {list ? null : <DotField id={`later-field-${id}`} from={10} to={width} base={base} ink={ink} opacity={0.1} />}
      <Line x1={2} x2={2} y1={4} y2={list ? height - 4 : base} stroke={ink} strokeOpacity={0.2} strokeDasharray="1 3.2" strokeLinecap="round" />
      {svgText.draw({ x: 12, y: 14, text: props.label, tone: 'strong' }, 'label')}
      {list ? shown.map((run, index) => {
        const y = 36 + (shown.length + (rest > 0 ? 1 : 0) - 1 - index) * LATER_LINE_PX;
        return <G key={run.id}>{mark(12, y - 4, run.id)}
          {svgText.draw({ x: 32, y, tone: 'secondary', text: usageChartFitText(`${props.clock(run.at)} ${run.name}`, width - 32, svgText.fontSize) })}</G>;
      }) : shown.map((run, index) => {
        const y = base - FOOT_PX - index * pitch, at = x(run.at), name = `${props.clock(run.at)} ${run.name}`;
        const after = width - at - 20 >= at - 8 || width - at - 20 >= name.length * characterPx + 8;
        return <G key={run.id}>{mark(at, y, run.id)}
          {svgText.draw({ x: after ? at + 20 : at - 8, y: y + svgText.fontSize * 0.34, anchor: after ? 'start' : 'end', tone: 'secondary',
            text: usageChartFitText(name, after ? width - at - 20 : at - 8, svgText.fontSize) })}</G>;
      })}
      {rest > 0 ? svgText.draw(list ? { x: 32, y: 36, text: props.laterLabel(rest) } : { x: 12, y: 30, text: props.laterLabel(rest) }, 'rest') : null}
      {list ? null : <Horizon id={`later-horizon-${id}`} from={0} to={width} y={base} ink={ink} />}
      {list ? null : hourTicks({ from: props.now, to: 23.5 }, width).filter(hour => x(hour) > 18 && x(hour) < width - 18)
        .map(hour => svgText.draw({ x: x(hour), y: height - 5, anchor: 'middle', text: props.clock(hour) }, `t${hour}`))}
    </Svg>
  </View>;
}
