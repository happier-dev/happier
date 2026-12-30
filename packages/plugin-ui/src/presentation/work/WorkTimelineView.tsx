import { Fragment, memo, useMemo, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Circle, Line, Path } from 'react-native-svg';

import { HappierDecorativeSvg } from '../content/DecorativeSvg.js';
import { HappierPressable } from '../interaction/Pressable.js';
import type {
  HappierWorkTimeline,
  HappierWorkTimelineActor,
  HappierWorkTimelineEvent,
  HappierWorkTimelineLine,
} from './workTimeline.js';
import { softenHappierWorkColor } from './workStatus.js';
import { resolveHappierWorkHost, useHappierWorkTheme, type HappierWorkHost, type HappierWorkTheme } from './workTheme.js';

/**
 * The one Work timeline renderer (agents-at-work lab, story 12): a job as lines through time. The lead is the
 * trunk. A helper's line leaves whoever started it and comes back where its result arrived; what one said to
 * another crosses between them. Depth, not colour, says who belongs to whom: the lead is darkest, its helpers
 * lighter, their helpers lightest.
 *
 * Only words sit beside the picture, in time order, so the accessible reading is the list of rows and every
 * line is decorative. The producer supplies the words and the marks; {@link buildHappierWorkTimeline} decided
 * the columns.
 */
export type HappierWorkTimelineItem<TOpen> = Readonly<{ key: string; atMs: number | null }> & (
  | Readonly<{ kind: 'lead_started' }>
  | Readonly<{ kind: 'started'; starterKey: string | null; lines: readonly HappierWorkTimelineLine[] }>
  | Readonly<{ kind: 'finished'; line: HappierWorkTimelineLine }>
  | Readonly<{ kind: 'event'; event: HappierWorkTimelineEvent<TOpen> }>
  /** Still going: the line's own end, now. `line` is `null` for the lead. */
  | Readonly<{ kind: 'now'; line: HappierWorkTimelineLine | null }>
);

export type HappierWorkTimelineWords = Readonly<{
  /** The sentence; an actor's name in it reads strong. */
  title: readonly (string | Readonly<{ name: string }>)[];
  detail?: string | null;
  /** A step of the person, or the beginning and the end: the whole sentence reads strong. */
  strong?: boolean;
  danger?: boolean;
  trailing?: ReactNode;
}>;

/** `pane`: beside the chat; `page`: a tab of its own; `phone`: a phone's width. */
export type HappierWorkTimelineSize = 'pane' | 'page' | 'phone';

const METRICS = Object.freeze({
  pane: { column: 25, band: 38, bar: 8, mark: 22, maxGap: 40, timeWidth: 34, textGap: 14 },
  page: { column: 52, band: 44, bar: 10, mark: 28, maxGap: 54, timeWidth: 40, textGap: 26 },
  phone: { column: 27, band: 40, bar: 8, mark: 24, maxGap: 40, timeWidth: 34, textGap: 14 },
});
const BEND_RADIUS = 13;
const MANY_COLUMNS = 8;
const MANY_COLUMNS_WIDTH = 21;
/** Under this width a column has no room for an Agent's mark; its line starts at a dot. */
const MARK_MIN_COLUMN = 17;
/** From here lines share fractions of a pixel, so many at once stay as wide as the picture may be. */
const DENSE_COLUMN = 9;
/** A row's words reach this far past their column, so a press fills around them. */
const TEXT_INSET = 8;
const TIME_GAP = 10;

function orderItems<TOpen>(timeline: HappierWorkTimeline<TOpen>, live: boolean): readonly HappierWorkTimelineItem<TOpen>[] {
  const starts = new Map<number, HappierWorkTimelineLine[]>();
  const ends = new Map<number, HappierWorkTimelineLine[]>();
  const put = (map: Map<number, HappierWorkTimelineLine[]>, row: number, line: HappierWorkTimelineLine) => {
    const at = map.get(row);
    if (at) at.push(line);
    else map.set(row, [line]);
  };
  for (const line of timeline.lines) {
    put(starts, line.startRow, line);
    if (line.endRow !== null) put(ends, line.endRow, line);
  }
  const items: HappierWorkTimelineItem<TOpen>[] = [];
  timeline.rows.forEach(({ atMs, events }, row) => {
    if (row === timeline.leadStartRow) items.push({ kind: 'lead_started', key: 'lead', atMs });
    const begun = starts.get(row) ?? [];
    // A line that began and ended at the same moment is drawn beginning first.
    const beganHere = new Set(begun.map(({ key }) => key));
    const finished = ends.get(row) ?? [];
    const finish = (line: HappierWorkTimelineLine) => items.push({ kind: 'finished', key: `end:${line.key}`, atMs, line });
    finished.filter(({ key }) => !beganHere.has(key)).forEach(finish);
    const byStarter = new Map<string | null, HappierWorkTimelineLine[]>();
    for (const line of begun) {
      const together = byStarter.get(line.startFromKey);
      if (together) together.push(line);
      else byStarter.set(line.startFromKey, [line]);
    }
    for (const [starterKey, lines] of byStarter) items.push({ kind: 'started', key: `start:${lines[0]!.key}`, atMs, starterKey, lines });
    for (const event of events) items.push({ kind: 'event', key: `event:${event.key}`, atMs, event });
    finished.filter(({ key }) => beganHere.has(key)).forEach(finish);
  });
  // Whoever is furthest from the trunk is named first, so no name line crosses a line that is still going.
  const going = timeline.lines.filter(({ endRow }) => endRow === null).sort((left, right) => right.column - left.column);
  for (const line of going) items.push({ kind: 'now', key: `now:${line.key}`, atMs: null, line });
  if (live) items.push({ kind: 'now', key: 'now', atMs: null, line: null });
  return items;
}

type Track = Readonly<{
  key: string;
  line: HappierWorkTimelineLine | null;
  x: number;
  color: string;
  from: number;
  to: number;
  dim: boolean;
}>;

export type HappierWorkTimelineViewProps<TOpen> = Readonly<{
  timeline: HappierWorkTimeline<TOpen>;
  size: HappierWorkTimelineSize;
  /** The lead is still at work, so its line runs to now. */
  live: boolean;
  /** The measured width the picture and its words share. */
  width: number;
  /** Gets the time told right above it, so a day needs saying only where it changes. */
  formatTime: (atMs: number, previousAtMs: number | null) => string;
  /** Said and shown where nobody knows the time. */
  unknownTimeLabel: string;
  describe: (item: HappierWorkTimelineItem<TOpen>) => HappierWorkTimelineWords;
  /** An actor's own mark at the start of its line; `agentId` differs where another Agent went on. */
  renderMark: (agentId: string | null, size: number, actor: HappierWorkTimelineActor) => ReactNode;
  /** Omitted for a row that opens nothing. */
  readPress?: (item: HappierWorkTimelineItem<TOpen>) => (() => void) | undefined;
  /** One actor to follow: its line, its starter's and its helpers' keep their ink. */
  highlightKey?: string | null;
  accessibilityLabel: string;
  testIDPrefix: string;
  theme?: HappierWorkTheme;
  host?: HappierWorkHost;
}>;

function HappierWorkTimelineViewInner<TOpen>(props: HappierWorkTimelineViewProps<TOpen>) {
  const { timeline, live, highlightKey = null } = props;
  const theme = useHappierWorkTheme(props.theme);
  const { Text } = resolveHappierWorkHost(props.host);
  const metrics = METRICS[props.size];
  const page = props.size === 'page';
  const items = useMemo(() => orderItems<TOpen>(timeline, live), [live, timeline]);
  // The picture leaves the words the larger part of the width, and never less than half however many lines run at once.
  const fit = props.width * (timeline.columnCount >= MANY_COLUMNS ? 0.5 : 0.4) / timeline.columnCount;
  const column = Math.min(
    timeline.columnCount >= MANY_COLUMNS && props.size !== 'page' ? MANY_COLUMNS_WIDTH : metrics.column,
    fit >= DENSE_COLUMN ? Math.floor(fit) : fit,
  );
  const mark = column < MARK_MIN_COLUMN ? 0 : Math.min(metrics.mark, column - 2);
  const dot = Math.min(8, Math.max(4, column));
  const bar = Math.min(metrics.bar, Math.max(column * 0.6, column - 4));
  const gutter = Math.ceil(timeline.columnCount * column) + 4;

  const { tracks, trackByKey, actorByKey } = useMemo(() => {
    const lineByMember = new Map<string, HappierWorkTimelineLine>();
    const actors = new Map<string, HappierWorkTimelineActor>([[timeline.lead.key, timeline.lead]]);
    for (const line of timeline.lines) for (const member of line.members) {
      lineByMember.set(member.key, line);
      actors.set(member.key, member);
    }
    const ink = (alpha: number) => softenHappierWorkColor(theme.colors.text, alpha, theme.colors.surface) ?? theme.colors.secondaryText;
    const starts = new Map<string, number>();
    const ends = new Map<string, number>();
    items.forEach((item, index) => {
      if (item.kind === 'started') item.lines.forEach(line => starts.set(line.key, index));
      else if (item.kind === 'finished') ends.set(item.line.key, index);
      else if (item.kind === 'now') ends.set(item.line?.key ?? timeline.lead.key, index);
    });
    const lit = highlightKey === null ? null : lineByMember.get(highlightKey) ?? null;
    const near = (line: HappierWorkTimelineLine) => lit === null || line === lit
      || lit.members.some(({ key }) => key === line.startFromKey) || line.members.some(({ key }) => key === lit.startFromKey);
    const all: Track[] = [{
      key: timeline.lead.key, line: null, x: column / 2, color: ink(0.88), dim: false,
      from: Math.max(0, items.findIndex(({ kind }) => kind === 'lead_started')),
      to: ends.get(timeline.lead.key) ?? items.length - 1,
    }];
    for (const line of timeline.lines) {
      // Nobody knows who started it: it reads as one of the lead's own helpers.
      const strength = (line.depth ?? 1) <= 1 ? 0.6 : 0.36;
      const dim = !near(line);
      all.push({
        key: line.key, line, x: line.column * column + column / 2, dim,
        color: ink(dim ? strength * 0.22 : strength),
        from: starts.get(line.key) ?? 0, to: ends.get(line.key) ?? items.length - 1,
      });
    }
    const byLine = new Map(all.map(track => [track.line?.key ?? timeline.lead.key, track]));
    const byKey = new Map<string, Track>([[timeline.lead.key, all[0]!]]);
    for (const [key, line] of lineByMember) byKey.set(key, byLine.get(line.key)!);
    return { tracks: all, trackByKey: byKey, actorByKey: actors };
  }, [column, highlightKey, items, theme, timeline]);

  // Between an interruption and going on again a line keeps its place as dots.
  const stillFrom = useMemo(() => {
    const stretches = new Map<string, [number, number][]>();
    items.forEach((item, index) => {
      if (item.kind !== 'event' || (item.event.kind !== 'interruption' && item.event.kind !== 'resumed')) return;
      const track = trackByKey.get(item.event.branchKey);
      if (!track || (track.line?.members.length ?? 1) > 1) return;
      const list = stretches.get(track.key) ?? [];
      const open = list.at(-1);
      if (item.event.kind === 'interruption') list.push([index, Infinity]);
      else if (open && open[1] === Infinity) open[1] = index;
      stretches.set(track.key, list);
    });
    return (key: string, index: number) => stretches.get(key)?.some(([a, b]) => index >= a && index < b) ?? false;
  }, [items, trackByKey]);

  const known = items.flatMap(({ atMs }) => atMs === null ? [] : [atMs]);
  const span = known.length > 1 ? known.at(-1)! - known[0]! : 0;
  // Times share one column as wide as the longest of them: "7:27 PM" needs more room than "19:27".
  const times = items.map(({ atMs }, index) => atMs === null ? '—' : props.formatTime(atMs, items[index - 1]?.atMs ?? null));
  const timeWidth = Math.max(metrics.timeWidth, Math.max(...times.map(({ length }) => length)) * (props.size === 'page' ? 7.4 : 6.8));
  const gapAfter = (index: number) => {
    const here = items[index]!;
    const next = items[index + 1];
    if (!next || here.kind === 'now') return 0;
    if (next.kind === 'now') return 18;
    if (here.atMs === null || next.atMs === null || span === 0) return here.kind === 'started' ? 8 : 0;
    return Math.max(here.kind === 'started' ? 8 : 0, Math.round(metrics.maxGap * Math.min(1, (next.atMs - here.atMs) * 8 / span)));
  };

  return (
    <View accessibilityRole="list" accessibilityLabel={props.accessibilityLabel} testID={props.testIDPrefix}>
      {items.map((item, index) => {
        const words = props.describe(item);
        const press = props.readPress?.(item);
        const band = metrics.band;
        const time = item.kind === 'now' ? null : times[index]!;
        const spoken = [
          item.kind === 'now' ? null : item.atMs === null ? props.unknownTimeLabel : time,
          words.title.map(part => typeof part === 'string' ? part : part.name).join(''),
          words.detail,
        ].filter(Boolean).join(', ');
        const nowActor = item.kind === 'now' ? item.line?.members[0] ?? timeline.lead : null;
        const dim = highlightKey !== null && !touches(item, trackByKey);
        const content = (
          <>
            {item.kind === 'now' ? (
              <View style={styles.nowMark}>{props.renderMark(nowActor!.agentId, 15, nowActor!)}</View>
            ) : (
              <Text role={page ? 'pageTimelineTime' : 'timelineTime'} style={{ width: timeWidth + TIME_GAP, color: theme.colors.secondaryText }}>{time}</Text>
            )}
            <View style={item.kind === 'now' && page ? styles.nowWords : styles.words}>
              <Text role={page ? 'pageTimelineWords' : 'timelineWords'} strong={words.strong} style={{ color: words.danger ? theme.colors.danger.textForeground ?? theme.colors.danger.foreground : dim ? theme.colors.mutedText : words.strong || item.kind === 'now' ? theme.colors.text : theme.colors.secondaryText }}>
                {words.title.map((part, at) => typeof part === 'string' ? part : (
                  <Text key={at} role={page ? 'pageTimelineName' : 'timelineName'} strong={words.strong} style={{ color: dim ? theme.colors.secondaryText : theme.colors.text }}>{part.name}</Text>
                ))}
              </Text>
              {words.detail ? <Text role="timelineDetail" style={{ color: theme.colors.secondaryText }}>{words.detail}</Text> : null}
            </View>
            {words.trailing ? <View style={styles.trailing}>{words.trailing}</View> : null}
          </>
        );
        const textStyle = [styles.text, { marginBottom: gapAfter(index), minHeight: band, paddingVertical: (band - 20) / 2, marginStart: (item.kind === 'now' ? 0 : metrics.textGap) - (item.kind === 'now' ? 0 : TEXT_INSET), borderRadius: theme.radii.control }];
        const testID = `${props.testIDPrefix}-row:${item.key}`;
        return (
          <View key={item.key} role="listitem" style={styles.row}>
            <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants" aria-hidden
              style={[styles.gutter, { width: gutter }]}>
              {tracks.map(track => (
                <TrackSegments key={track.key} track={track} index={index} y={band / 2} bar={bar} mark={mark} dots={theme.colors.mutedText}
                  returns={item.kind === 'finished' && item.line === track.line && track.line.returnToKey !== null && trackByKey.has(track.line.returnToKey)}
                  turnsToName={item.kind === 'now' && (item.line?.key ?? timeline.lead.key) === track.key}
                  stillAbove={stillFrom(track.key, index - 1)} stillBelow={stillFrom(track.key, index)} />
              ))}
              <Band item={item} width={gutter} height={band} bar={bar} mark={mark} theme={theme}
                trackByKey={trackByKey} leadKey={timeline.lead.key} />
              {marksAt(item, timeline, trackByKey, actorByKey).map(({ track, actor, agentId, count }) => mark === 0 ? (
                <View key={actor.key} style={[styles.dot, { left: track.x - dot / 2, top: band / 2 - dot / 2, width: dot, height: dot, backgroundColor: track.color, borderColor: theme.colors.surface }]} />
              ) : (
                <View key={actor.key} style={[styles.mark, {
                  left: track.x - mark / 2, top: band / 2 - mark / 2, width: mark, height: mark, borderRadius: mark / 2,
                  backgroundColor: theme.colors.surface, borderColor: theme.colors.border, opacity: track.dim ? 0.4 : 1,
                }]}>
                  {props.renderMark(agentId, Math.round(mark * 0.62), actor)}
                  {count > 1 ? (
                    <View style={[styles.count, { backgroundColor: theme.colors.text, borderColor: theme.colors.surface }]}>
                      <Text role="rowTime" strong style={[styles.countText, { color: theme.colors.surface }]}>{String(count)}</Text>
                    </View>
                  ) : null}
                </View>
              ))}
            </View>
            {press ? (
              <HappierPressable testID={testID} accessibilityRole="button" accessibilityLabel={spoken} onPress={press}
                style={state => [textStyle, state.hovered || state.pressed ? { backgroundColor: theme.colors.hover } : null]}>
                {content}
              </HappierPressable>
            ) : <View testID={testID} accessible accessibilityLabel={spoken} style={textStyle}>{content}</View>}
          </View>
        );
      })}
    </View>
  );
}

export const HappierWorkTimelineView = memo(HappierWorkTimelineViewInner) as typeof HappierWorkTimelineViewInner;

function touches<TOpen>(item: HappierWorkTimelineItem<TOpen>, trackByKey: ReadonlyMap<string, Track>): boolean {
  const lit = (key: string | null) => key !== null && trackByKey.get(key)?.dim === false;
  switch (item.kind) {
    case 'lead_started': return true;
    case 'started': return item.lines.some(line => lit(line.members[0]!.key));
    case 'finished': return lit(item.line.members[0]!.key);
    case 'now': return item.line === null || lit(item.line.members[0]!.key);
    case 'event': return item.event.kind === 'exchange' ? lit(item.event.senderKey) && lit(item.event.recipientKey) : lit(item.event.branchKey);
  }
}

function marksAt<TOpen>(item: HappierWorkTimelineItem<TOpen>, timeline: HappierWorkTimeline<TOpen>,
  trackByKey: ReadonlyMap<string, Track>, actorByKey: ReadonlyMap<string, HappierWorkTimelineActor>) {
  const at = (key: string, agentId?: string, count = 1) => {
    const track = trackByKey.get(key);
    const actor = actorByKey.get(key);
    return track && actor ? [{ track, actor, agentId: agentId ?? actor.agentId, count }] : [];
  };
  if (item.kind === 'lead_started') return at(timeline.lead.key);
  if (item.kind === 'started') return item.lines.flatMap(line => at(line.members[0]!.key, undefined, line.members.length));
  if (item.kind === 'event' && item.event.kind === 'agent_changed') return at(item.event.branchKey, item.event.agentId);
  return [];
}

/** One line through one row, in two halves, so a row's own height carries it on to the next. */
const TrackSegments = memo(function TrackSegments(props: Readonly<{
  track: Track; index: number; y: number; bar: number; mark: number;
  returns: boolean; turnsToName: boolean; stillAbove: boolean; stillBelow: boolean; dots: string;
}>) {
  const { track, index, y } = props;
  const above = index > track.from && index <= track.to;
  const below = index >= track.from && index < track.to;
  if (!above && !below) return null;
  const stop = props.returns || props.turnsToName ? BEND_RADIUS : 0;
  const group = (track.line?.members.length ?? 1) > 1;
  // Work of many reads as many: strands beside each other instead of one bar.
  const strands = group ? 4 : 1;
  const strand = group ? 2 : props.bar;
  const step = group ? Math.min(4, Math.max(2.5, props.bar / 2)) : 0;
  const start = index === track.from ? props.mark / 2 + 2 : 0;
  if (props.stillAbove || props.stillBelow) {
    const still = (top: number, bottom: number | undefined, height: number | undefined) => (
      <View style={[styles.segment, { left: track.x - 2, width: 4, top, bottom, height }]}>
        <HappierDecorativeSvg width={4} height="100%">
          <Line x1={2} y1={2} x2={2} y2="100%" stroke={props.dots} strokeWidth={3} strokeLinecap="round" strokeDasharray="0 8" opacity={track.dim ? 0.22 : 1} />
        </HappierDecorativeSvg>
      </View>
    );
    const solid = { left: track.x - props.bar / 2, width: props.bar, backgroundColor: track.color };
    const rounded = props.bar / 2;
    return <>
      {!above ? null : props.stillAbove ? still(0, undefined, Math.max(0, y - stop))
        : <View style={[styles.segment, solid, { top: 0, height: Math.max(0, y - stop), borderBottomLeftRadius: rounded, borderBottomRightRadius: rounded }]} />}
      {!below ? null : props.stillBelow ? still(y + 4, -1, undefined)
        : <View style={[styles.segment, solid, { top: y, bottom: -1, borderTopLeftRadius: rounded, borderTopRightRadius: rounded }]} />}
    </>;
  }
  return (
    <>
      {Array.from({ length: strands }, (_, at) => {
        const left = track.x - strand / 2 + (at - (strands - 1) / 2) * step;
        return (
          <View key={at} style={styles.strands}>
            {above ? <View style={[styles.segment, { left, width: strand, top: 0, height: Math.max(0, y - stop), backgroundColor: track.color }]} /> : null}
            {below ? <View style={[styles.segment, { left, width: strand, top: y + start, bottom: -1, backgroundColor: track.color, borderTopLeftRadius: start ? strand / 2 : 0, borderTopRightRadius: start ? strand / 2 : 0 }]} /> : null}
          </View>
        );
      })}
    </>
  );
});

/** What crosses between the lines in one row: a start, a return, a message, or a point on one line. */
function Band<TOpen>(props: Readonly<{
  item: HappierWorkTimelineItem<TOpen>; width: number; height: number; bar: number; mark: number;
  theme: HappierWorkTheme; trackByKey: ReadonlyMap<string, Track>; leadKey: string;
}>) {
  const { item, trackByKey, theme, bar } = props;
  const y = props.height / 2;
  const paper = theme.colors.surface;
  const mix = (alpha: number) => softenHappierWorkColor(theme.colors.text, alpha, paper) ?? theme.colors.secondaryText;
  const line = mix(0.6);
  const draw = (children: ReactNode) => (
    <HappierDecorativeSvg width={props.width} height={props.height} style={styles.band}>{children}</HappierDecorativeSvg>
  );
  // A crossing keeps a halo of paper, so it reads as passing in front of the lines it doesn't touch.
  const stroke = (d: string, color = line, width = 2.5) => (
    <>
      <Path d={d} stroke={paper} strokeWidth={7} fill="none" />
      <Path d={d} stroke={color} strokeWidth={width} fill="none" strokeLinecap="round" />
    </>
  );
  const ring = (x: number) => <Circle cx={x} cy={y} r={7} fill={paper} stroke={theme.colors.text} strokeWidth={2} />;
  // Ended with nothing to show for it.
  const open = (x: number) => <Circle cx={x} cy={y} r={5.75} fill={paper} stroke={theme.colors.text} strokeWidth={1.5} strokeDasharray="2.5 2.5" />;
  switch (item.kind) {
    case 'lead_started': return null;
    case 'started': {
      const from = item.starterKey === null ? undefined : trackByKey.get(item.starterKey);
      if (!from) return null;
      // One crossing reaches the furthest helper on each side; the ones between hang on it.
      const xs = item.lines.map(({ members }) => trackByKey.get(members[0]!.key)!.x);
      const furthest = [Math.min(...xs), Math.max(...xs)].filter((x, side) => side === 0 ? x < from.x : x > from.x);
      return draw(furthest.map((to) => {
        const direction = Math.sign(to - from.x);
        const bend = Math.min(BEND_RADIUS, Math.max(4, Math.abs(to - from.x) - bar / 2 - props.mark / 2 - 1));
        const x = from.x + direction * (bar / 2 - 1);
        return <Fragment key={to}>{stroke(`M${x} ${y - bend}Q${x} ${y} ${x + direction * bend} ${y}H${to}`)}</Fragment>;
      }));
    }
    case 'finished': {
      const track = trackByKey.get(item.line.members[0]!.key)!;
      const to = item.line.returnToKey === null ? undefined : trackByKey.get(item.line.returnToKey);
      if (!to) return draw(open(track.x));
      const direction = Math.sign(to.x - track.x);
      return draw(<>
        {stroke(`M${track.x} ${y - BEND_RADIUS - 1}Q${track.x} ${y} ${track.x + direction * BEND_RADIUS} ${y}H${to.x - direction * 6}`)}
        <Circle cx={to.x} cy={y} r={8.5} fill={theme.colors.text} stroke={paper} strokeWidth={2} />
        <Path d={`M${to.x - 3} ${y + 0.2}l2.1 2.2 4 -4.5`} stroke={paper} strokeWidth={1.4} fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </>);
    }
    case 'now': {
      const track = trackByKey.get(item.line?.members[0]!.key ?? props.leadKey)!;
      return draw(stroke(`M${track.x} ${y - BEND_RADIUS}Q${track.x} ${y} ${track.x + BEND_RADIUS} ${y}H${props.width}`, theme.colors.border, 1.5));
    }
    case 'event': {
      const { event } = item;
      if (event.kind === 'agent_changed') return null;
      if (event.kind !== 'exchange') {
        const track = trackByKey.get(event.branchKey);
        if (!track) return null;
        // Going on again needs no mark of its own: the dots end and the line begins.
        if (event.kind === 'resumed') return null;
        return draw(event.kind === 'interruption' && event.cause === 'failed' ? open(track.x) : ring(track.x));
      }
      const from = trackByKey.get(event.senderKey);
      const to = trackByKey.get(event.recipientKey);
      if (!from || !to || from === to) return null;
      const direction = Math.sign(to.x - from.x);
      // A dot is "told": what kind of message it was isn't known. The small hole says whose it is.
      const tip = to.x - direction * (bar / 2 + 2);
      return draw(<>
        {stroke(`M${from.x + direction * (bar / 2 + 1)} ${y}H${tip - direction * 8}`, mix(0.46), 1.5)}
        <Circle cx={tip - direction * 4.5} cy={y} r={5.5} fill={mix(0.8)} stroke={paper} strokeWidth={2} />
        <Circle cx={from.x} cy={y} r={Math.min(2.5, bar / 3)} fill={paper} />
      </>);
    }
  }
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row' },
  gutter: { alignSelf: 'stretch', flexShrink: 0 },
  strands: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  segment: { position: 'absolute' },
  band: { position: 'absolute', top: 0, left: 0 },
  mark: { position: 'absolute', alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  dot: { position: 'absolute', borderRadius: 4, borderWidth: 1 },
  count: { position: 'absolute', right: -7, bottom: -6, minWidth: 16, height: 16, paddingHorizontal: 3, borderRadius: 8, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  countText: { fontSize: 9, lineHeight: 12 },
  text: { flex: 1, minWidth: 0, flexDirection: 'row', paddingHorizontal: TEXT_INSET },
  words: { flex: 1, minWidth: 0 },
  // On a page what it does now stands on its name's line.
  nowWords: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', columnGap: 9 },
  nowMark: { width: 15, height: 20, marginEnd: 8, justifyContent: 'center' },
  trailing: { marginStart: 8, minHeight: 20, justifyContent: 'center' },
});
