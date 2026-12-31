import { useState } from 'react';
import { Circle, Line, Path, Rect } from 'react-native-svg';

import { ChartDrawing, ChartPlotHitTarget, findTopChartMark, resolveChartColumnKey, type ChartPlotHit } from '../../data/ChartDatum.js';
import {
  UsageChartColumn, UsageChartKey, UsageChartValues, UsageDecorativeSvg as Svg, resolveUsageChartInk, usageChartFitText,
  usageChartRound as r1, useUsageChartSvgText, useUsageChartWidth, type UsageChartBaseProps, type UsageChartValuesLabels,
} from './chartKit.js';

type UsageMergeEvent = Readonly<{ atMs: number; label: string; color: string }>;
/** One merged pull request from its first Session on: every time is the caller's, none is guessed here. */
export type UsageSessionToMergeModel = Readonly<{
  startMs: number; endMs: number;
  /** In the order they began. A Session with one reading is a point in time. */
  sessions: readonly Readonly<{ id: string; label: string; agent: string; color: string; startMs: number; endMs: number; value: string }>[];
  /** What the Sessions had cost by each moment; left out when part of it has no price. */
  cost?: Readonly<{ points: readonly Readonly<{ atMs: number; value: number }>[]; total: string }>;
  opened?: UsageMergeEvent;
  merged: UsageMergeEvent;
  ticks: readonly Readonly<{ atMs: number; label: string }>[];
}>;
export type UsageSessionToMergeLabels = Readonly<{
  costSoFar: string; sessionsByAgent: string;
  /** "14 sessions · 41 commits · 6 days to merge". */
  facts: string;
  sessionColumn: string; agentColumn: string; amountColumn: string; values: UsageChartValuesLabels;
}>;

/** The lab's drawing (`d2work` "Session → merge"): cost on top, three lanes of Sessions, the line of events, the days. */
const EDGE = 8, COST_RISE = 14, LANES = 3, LANE_STEP = 9, BAR_HEIGHT = 7, BAR_MIN_WIDTH = 3;
const LANES_BELOW_COST = 22, EVENTS_BELOW_LANES = 38, FLAG_DROP = 24, FLAG_RADIUS = 4, LABEL_OFFSET = 7, AXIS_BELOW_EVENTS = 66;
/** Width of one drawn character for its font size: the estimate `usageChartFitText` cuts a name by. */
const CHARACTER_WIDTH = 0.62;

/** Session → merge for one pull request (lab `d2work` A): when its Sessions ran, by Agent, what they had cost, when it opened and merged. */
export function UsageSessionToMerge(props: UsageChartBaseProps & Readonly<{ model: UsageSessionToMergeModel; labels: UsageSessionToMergeLabels }>) {
  const { model, labels, testID, theme } = props;
  const [width, onLayout] = useUsageChartWidth(props.width);
  const svgText = useUsageChartSvgText(theme);
  const ink = resolveUsageChartInk(theme, props.paint);
  const [current, setCurrent] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const { fontSize } = svgText;
  const textWidth = (text: string) => text.length * fontSize * CHARACTER_WIDTH;
  const costTop = fontSize + 4;
  const lanesTop = model.cost ? costTop + LANES_BELOW_COST : 0;
  const events = lanesTop + EVENTS_BELOW_LANES;
  const height = Math.ceil(events + AXIS_BELOW_EVENTS + 4);
  const drawn = width ?? 0;
  const right = drawn - EDGE;
  const x = (atMs: number) => EDGE + (right - EDGE) * (atMs - model.startMs) / Math.max(1, model.endMs - model.startMs);

  // A Session takes the first lane that is free at its start; with all three taken they share them in turn.
  const laneEnds = Array.from({ length: LANES }, () => -Infinity);
  const bars = width === null ? [] : model.sessions.map((session, index) => {
    const barWidth = Math.max(BAR_MIN_WIDTH, x(session.endMs) - x(session.startMs));
    const from = Math.min(x(session.startMs), right - barWidth);
    const free = laneEnds.findIndex(end => end + 1 <= from);
    const lane = free === -1 ? index % LANES : free;
    laneEnds[lane] = Math.max(laneEnds[lane]!, from + barWidth);
    return { session, x: from, y: lanesTop + (LANES - 1 - lane) * LANE_STEP, width: barWidth };
  });
  const hits: readonly ChartPlotHit[] = bars.map(bar => ({ key: bar.session.id, testID: testID ? `${testID}-session-${bar.session.id}` : undefined,
    // A short Session keeps a few pixels to point at.
    bounds: { x: bar.x - Math.max(0, 8 - bar.width) / 2, y: bar.y - 1, width: Math.max(8, bar.width), height: LANE_STEP },
    datum: { label: bar.session.label, value: bar.session.value, subtitle: bar.session.agent, color: bar.session.color } }));
  const focused = hits[Math.min(current, hits.length - 1)];

  // An event's word stands after its flag, or before it where the edge or the next word is. With room on neither side
  // "opened" drops a line.
  const mergedX = x(model.merged.atMs);
  const mergedRoom = LABEL_OFFSET + textWidth(model.merged.label);
  const mergedBefore = mergedX + mergedRoom > drawn;
  const placed = (event: UsageMergeEvent, id: string, before: boolean, line = 0) => ({ ...event, id, x: x(event.atMs), line,
    textX: x(event.atMs) + (before ? -LABEL_OFFSET : LABEL_OFFSET), anchor: before ? 'end' as const : 'start' as const });
  const flags = [placed(model.merged, 'merged', mergedBefore)];
  if (model.opened) {
    const at = x(model.opened.atMs), room = LABEL_OFFSET + textWidth(model.opened.label);
    const after = at + room <= (mergedBefore ? mergedX - mergedRoom : mergedX) - LABEL_OFFSET;
    const before = !after && at - room >= 0;
    flags.unshift(after || before ? placed(model.opened, 'opened', before)
      : { ...placed(model.opened, 'opened', false, 1), textX: Math.max(0, Math.min(at, drawn - room)) });
  }

  // Days whose names have no room beside the one before are left out.
  let edge = -Infinity;
  const ticks = width === null ? [] : model.ticks.flatMap((tick, index) => {
    const at = x(tick.atMs), room = textWidth(tick.label);
    const anchor = index === 0 ? 'start' as const : at + room / 2 > drawn ? 'end' as const : 'middle' as const;
    const from = anchor === 'start' ? at : anchor === 'end' ? drawn - room : at - room / 2;
    if (from < edge) return [];
    edge = from + room + EDGE;
    return [{ ...tick, anchor, x: anchor === 'end' ? drawn : at }];
  });
  const most = model.cost?.points.at(-1)?.value ?? 0;
  const cost = !model.cost || most <= 0 ? null : { total: model.cost.total,
    path: [{ atMs: model.startMs, value: 0 }, ...model.cost.points]
      .map((point, index) => `${index === 0 ? 'M' : 'L'}${r1(x(point.atMs))},${r1(costTop + COST_RISE * (1 - point.value / most))}`).join('') };

  return <UsageChartColumn testID={testID} onLayout={onLayout}>
    <ChartDrawing accessibilityLabel={`${props.label}: ${labels.facts}`} style={{ height, width: width ?? undefined }}>
      {width === null ? null : <Svg width={width} height={height}>
        {cost ? <Path testID={testID ? `${testID}-cost` : undefined} d={cost.path} fill="none" stroke={ink.muted} strokeWidth={1.2} strokeDasharray="2 2" /> : null}
        {cost ? svgText.draw({ x: EDGE, y: fontSize, text: labels.costSoFar }, 'cost-so-far') : null}
        {cost ? svgText.draw({ x: width, y: fontSize, anchor: 'end', tone: 'strong', text: cost.total }, 'cost-total') : null}
        {bars.map(bar => <Rect key={bar.session.id} testID={testID ? `${testID}-bar-${bar.session.id}` : undefined} x={r1(bar.x)} y={bar.y} width={r1(bar.width)}
          height={BAR_HEIGHT} rx={2} fill={bar.session.color} stroke={selected === bar.session.id ? ink.text : 'none'} />)}
        <Line x1={0} x2={width} y1={events} y2={events} stroke={ink.base} strokeWidth={1} />
        {flags.map(flag => <Line key={`${flag.id}-pole`} x1={r1(flag.x)} x2={r1(flag.x)} y1={events} y2={events + FLAG_DROP - 2} stroke={flag.color} strokeWidth={1.4} />)}
        {flags.map(flag => <Circle key={flag.id} testID={testID ? `${testID}-${flag.id}` : undefined} cx={r1(flag.x)} cy={events + FLAG_DROP} r={FLAG_RADIUS} fill={flag.color} />)}
        {flags.map(flag => svgText.draw({ x: r1(flag.textX), y: events + FLAG_DROP + FLAG_RADIUS + flag.line * (fontSize + 4), anchor: flag.anchor, tone: 'secondary',
          text: usageChartFitText(flag.label, width, fontSize) }, `${flag.id}-label`))}
        {ticks.map(tick => svgText.draw({ x: r1(tick.x), y: events + AXIS_BELOW_EVENTS, anchor: tick.anchor, text: tick.label }, `tick-${tick.atMs}`))}
      </Svg>}
      {width !== null && focused ? <ChartPlotHitTarget width={width} height={height} testID={testID ? `${testID}-plot` : undefined}
        hitAt={(pointerX, pointerY) => findTopChartMark(hits, pointerX, pointerY)}
        onSelect={key => { setSelected(key); setCurrent(Math.max(0, hits.findIndex(hit => hit.key === key))); }}
        keyboard={{ hit: { ...focused, testID: testID ? `${testID}-select` : undefined }, selected: selected === focused.key, nativeAdjustable: true,
          move: key => {
            const next = resolveChartColumnKey(key === 'increment' ? 'ArrowRight' : key === 'decrement' ? 'ArrowLeft' : key, Math.min(current, hits.length - 1), hits.length);
            if (next === null) return false;
            setCurrent(next);
            setSelected(hits[next]!.key);
            return true;
          } }} /> : null}
    </ChartDrawing>
    <UsageChartValues theme={theme} label={props.label} labels={labels.values} testID={testID} hasRows={model.sessions.length > 0}
      lead={<UsageChartKey theme={theme} testID={testID ? `${testID}-key` : undefined} note={labels.facts}
        items={model.sessions.slice(0, 1).map(session => ({ id: 'sessions', label: labels.sessionsByAgent, swatch: { kind: 'dot', color: session.color } }))} />}
      table={() => ({ columns: [{ label: labels.sessionColumn }, { label: labels.agentColumn }, { label: labels.amountColumn, trailing: true }],
        rows: model.sessions.map(session => [session.label, session.agent, session.value]) })} />
  </UsageChartColumn>;
}
