import { Fragment, memo, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { Circle, Line, Path } from 'react-native-svg';

import { useOptionalHappierUiAccessibility } from '../../environment/context.js';
import { HappierDecorativeSvg } from '../content/DecorativeSvg.js';
import { HAPPIER_MOTION_V1 } from '../interaction/motion.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { useHappierTextPresentation } from '../text/Text.js';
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
  /** What `trailing` says, in words: a row that opens something is read out as one sentence. */
  trailingWord?: string | null;
  /** A row that opens in place: whether it is open, and what then stands under it. */
  expanded?: boolean;
  below?: ReactNode;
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
/** How many lines run beside each other before they share fractions of a pixel. */
export const readHappierWorkTimelineRoom = (width: number): number => Math.floor(width * 0.5 / DENSE_COLUMN);
/** Beside the lines, where a message goes to or comes from somebody who isn't drawn. */
const OFFSTAGE_WIDTH = 31;
const OFFSTAGE_X = 19;
const OFFSTAGE_MARK = 20;
/** A row's words reach this far past their column, so a press fills around them. */
const TEXT_INSET = 8;
const TIME_GAP = 10;
/** Room for the longest single word of a row, so a narrow pane breaks between words and never inside them. */
const WORDS_MIN = 104;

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
  /** Only some are drawn: who somebody else is, so a line to them ends at their mark. */
  readOffstage?: (key: string) => HappierWorkTimelineActor | null;
  /** What comes in later appears once; another choice of what is drawn doesn't play what is there already. */
  choiceKey?: string;
  /** Where no Happier UI environment says it. */
  reducedMotion?: boolean;
  accessibilityLabel: string;
  testIDPrefix: string;
  theme?: HappierWorkTheme;
  host?: HappierWorkHost;
}>;

function HappierWorkTimelineViewInner<TOpen>(props: HappierWorkTimelineViewProps<TOpen>) {
  const { timeline, live, highlightKey = null } = props;
  const theme = useHappierWorkTheme(props.theme);
  const host = resolveHappierWorkHost(props.host);
  const { Text } = host;
  const { metricScale } = useHappierTextPresentation({ ...(host.textScale === undefined ? {} : { textScale: host.textScale }) });
  const metrics = METRICS[props.size];
  const page = props.size === 'page';
  const items = useMemo(() => orderItems<TOpen>(timeline, live), [live, timeline]);
  // Times share one column as wide as the longest of them: "7:27 PM" needs more room than "19:27".
  const times = items.map(({ atMs }, index) => atMs === null ? '—' : props.formatTime(atMs, items[index - 1]?.atMs ?? null));
  const timeWidth = Math.max(metrics.timeWidth, Math.max(...times.map(({ length }) => length)) * (props.size === 'page' ? 7.4 : 6.8));
  // The picture leaves the words the larger part of the width, and never less than half however many lines run at once.
  const share = props.width * (timeline.columnCount >= MANY_COLUMNS ? 0.5 : 0.4);
  const besideWords = props.width - metrics.textGap - timeWidth - TIME_GAP - WORDS_MIN;
  const fit = Math.max(props.width * 0.15, Math.min(share, besideWords)) / timeline.columnCount;
  const column = Math.min(
    timeline.columnCount >= MANY_COLUMNS && props.size !== 'page' ? MANY_COLUMNS_WIDTH : metrics.column,
    fit >= DENSE_COLUMN ? Math.floor(fit) : fit,
  );
  const mark = column < MARK_MIN_COLUMN ? 0 : Math.min(metrics.mark, column - 2);
  const dot = Math.min(8, Math.max(4, column));
  const bar = Math.min(metrics.bar, Math.max(column * 0.6, column - 4));
  const lines = timeline.columnCount * column;
  const offstageX = props.readOffstage ? lines + OFFSTAGE_X : undefined;
  const gutter = Math.ceil(lines) + (props.readOffstage ? OFFSTAGE_WIDTH : 4);
  const isNew = useNewItems(items, props.choiceKey ?? '');
  const environmentReducesMotion = useOptionalHappierUiAccessibility()?.reducedMotion === true;
  const moves = !(props.reducedMotion ?? environmentReducesMotion);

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
        const offstage = props.readOffstage ? offstageActors(item, trackByKey, props.readOffstage)[0] : undefined;
        const returnToKey = item.kind === 'finished' ? item.line.returnToKey : null;
        const time = item.kind === 'now' ? null : times[index]!;
        const spoken = [
          item.kind === 'now' ? null : item.atMs === null ? props.unknownTimeLabel : time,
          words.title.map(part => typeof part === 'string' ? part : part.name).join(''),
          words.detail,
          words.trailingWord,
        ].filter(Boolean).join(', ');
        const nowActor = item.kind === 'now' ? item.line?.members[0] ?? timeline.lead : null;
        const dim = highlightKey !== null && !touches(item, trackByKey);
        const now = item.kind === 'now';
        const title = (
          <Text {...(now && words.trailing ? { numberOfLines: 1 } : {})} role={page ? 'pageTimelineWords' : 'timelineWords'} strong={words.strong} style={{ color: words.danger ? theme.colors.danger.textForeground ?? theme.colors.danger.foreground : dim ? theme.colors.mutedText : words.strong || item.kind === 'now' ? theme.colors.text : theme.colors.secondaryText }}>
            {words.title.map((part, at) => typeof part === 'string' ? part : (
              <Text key={at} role={page ? 'pageTimelineName' : 'timelineName'} strong={words.strong} style={{ color: dim ? theme.colors.secondaryText : theme.colors.text }}>{part.name}</Text>
            ))}
          </Text>
        );
        const detail = words.detail ? <Text role="timelineDetail" style={{ color: theme.colors.secondaryText }}>{words.detail}</Text> : null;
        // How it stands keeps its words on the name's line, and the name is cut short for it. What it does
        // now stands beside the name on a page and runs under both in a pane.
        const described = now ? (
          <View style={styles.words}>
            <View style={styles.nowLine}>
              <View style={[styles.nowName, { flexBasis: NOW_NAME_MIN * metricScale }]}>{title}{page ? detail : null}</View>
              {words.trailing ? <View style={styles.nowTrailing}>{words.trailing}</View> : null}
            </View>
            {page ? null : detail}
            {words.below}
          </View>
        ) : (
          <>
            <View style={styles.words}>
              {title}
              {detail}
              {words.below}
            </View>
            {words.trailing ? <View style={styles.trailing}>{words.trailing}</View> : null}
          </>
        );
        const content = (
          <>
            {item.kind === 'now' ? (
              <View style={styles.nowMark}>{props.renderMark(nowActor!.agentId, 15, nowActor!)}</View>
            ) : (
              <Text role={page ? 'pageTimelineTime' : 'timelineTime'} style={{ width: timeWidth + TIME_GAP, color: theme.colors.secondaryText }}>{time}</Text>
            )}
            {described}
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
                  returns={item.kind === 'finished' && item.line === track.line && returnToKey !== null
                    && (trackByKey.has(returnToKey) || offstage?.key === returnToKey)}
                  turnsToName={item.kind === 'now' && (item.line?.key ?? timeline.lead.key) === track.key}
                  stillAbove={stillFrom(track.key, index - 1)} stillBelow={stillFrom(track.key, index)} />
              ))}
              <Appear moves={moves && isNew(item.key)}>
              <Band item={item} width={gutter} height={band} bar={bar} mark={mark} theme={theme}
                trackByKey={trackByKey} leadKey={timeline.lead.key} offstageX={offstage ? offstageX : undefined} />
              {offstageX !== undefined && offstage && offstage.key !== returnToKey ? (
                <View style={[styles.mark, {
                  left: offstageX - OFFSTAGE_MARK / 2, top: (band - OFFSTAGE_MARK) / 2, width: OFFSTAGE_MARK, height: OFFSTAGE_MARK, borderRadius: OFFSTAGE_MARK / 2,
                  backgroundColor: theme.colors.surface, borderColor: theme.colors.border,
                }]}>{props.renderMark(offstage.agentId, 12, offstage)}</View>
              ) : null}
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
              </Appear>
            </View>
            {press ? (
              <HappierPressable testID={testID} accessibilityRole="button" accessibilityLabel={spoken} onPress={press}
                expanded={words.expanded}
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

/** Which rows came in after the picture was first drawn, or drawn for this choice. */
function useNewItems<TOpen>(items: readonly HappierWorkTimelineItem<TOpen>[], choiceKey: string): (key: string) => boolean {
  const first = useRef<Readonly<{ choiceKey: string; keys: ReadonlySet<string> }> | null>(null);
  if (first.current?.choiceKey !== choiceKey) first.current = { choiceKey, keys: new Set(items.map(({ key }) => key)) };
  const { keys } = first.current!;
  return key => !keys.has(key);
}

/** What happened just now fades in once over the lines, which only grow. */
function Appear(props: Readonly<{ moves: boolean; children: ReactNode }>) {
  const moves = useRef(props.moves).current;
  const progress = useRef(new Animated.Value(moves ? 0 : 1)).current;
  useEffect(() => {
    if (!moves) return undefined;
    const animation = Animated.timing(progress, { toValue: 1, duration: HAPPIER_MOTION_V1.slowMs, easing: Easing.bezier(...HAPPIER_MOTION_V1.standardBezier), useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [moves, progress]);
  return moves ? <Animated.View style={[styles.strands, { opacity: progress }]}>{props.children}</Animated.View> : props.children;
}

/** Whoever a row has to do with and who isn't drawn. */
function offstageActors<TOpen>(item: HappierWorkTimelineItem<TOpen>, trackByKey: ReadonlyMap<string, Track>,
  read: (key: string) => HappierWorkTimelineActor | null): readonly HappierWorkTimelineActor[] {
  const keys = item.kind === 'started' ? [item.starterKey] : item.kind === 'finished' ? [item.line.returnToKey]
    : item.kind === 'event' && item.event.kind === 'exchange' ? [item.event.senderKey, item.event.recipientKey] : [];
  return keys.flatMap((key) => {
    const actor = key === null || trackByKey.has(key) ? null : read(key);
    return actor ? [actor] : [];
  });
}

function touches<TOpen>(item: HappierWorkTimelineItem<TOpen>, trackByKey: ReadonlyMap<string, Track>): boolean {
  const lit = (key: string | null) => key !== null && trackByKey.get(key)?.dim === false;
  switch (item.kind) {
    case 'lead_started': return true;
    case 'started': return item.lines.some(line => lit(line.members[0]!.key));
    case 'finished': return lit(item.line.members[0]!.key);
    case 'now': return item.line === null || lit(item.line.members[0]!.key);
    case 'event': return item.event.kind === 'others' || (item.event.kind === 'exchange' ? lit(item.event.senderKey) && lit(item.event.recipientKey) : lit(item.event.branchKey));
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
  theme: HappierWorkTheme; trackByKey: ReadonlyMap<string, Track>; leadKey: string; offstageX?: number;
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
  const at = (key: string | null) => {
    const track = key === null ? undefined : trackByKey.get(key);
    return track ? { x: track.x, half: bar / 2 } : key === null || props.offstageX === undefined ? undefined : { x: props.offstageX, half: OFFSTAGE_MARK / 2 };
  };
  const ring = (x: number) => <Circle cx={x} cy={y} r={7} fill={paper} stroke={theme.colors.text} strokeWidth={2} />;
  // Ended with nothing to show for it.
  const open = (x: number) => <Circle cx={x} cy={y} r={5.75} fill={paper} stroke={theme.colors.text} strokeWidth={1.5} strokeDasharray="2.5 2.5" />;
  switch (item.kind) {
    case 'lead_started': return null;
    case 'started': {
      const from = at(item.starterKey);
      if (!from) return null;
      // One crossing reaches the furthest helper on each side; the ones between hang on it.
      const xs = item.lines.map(({ members }) => trackByKey.get(members[0]!.key)!.x);
      const furthest = [Math.min(...xs), Math.max(...xs)].filter((x, side) => side === 0 ? x < from.x : x > from.x);
      return draw(furthest.map((to) => {
        const direction = Math.sign(to - from.x);
        const bend = Math.min(BEND_RADIUS, Math.max(4, Math.abs(to - from.x) - from.half - props.mark / 2 - 1));
        const x = from.x + direction * (from.half - 1);
        return <Fragment key={to}>{stroke(`M${x} ${y - bend}Q${x} ${y} ${x + direction * bend} ${y}H${to}`)}</Fragment>;
      }));
    }
    case 'finished': {
      const track = trackByKey.get(item.line.members[0]!.key)!;
      const to = at(item.line.returnToKey);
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
      if (event.kind === 'agent_changed' || event.kind === 'notice') return null;
      if (event.kind === 'others') return null;
      if (event.kind !== 'exchange') {
        const track = at(event.branchKey);
        if (!track) return null;
        // Going on again needs no mark of its own: the dots end and the line begins.
        if (event.kind === 'resumed') return null;
        return draw(event.kind === 'interruption' && event.cause === 'failed' ? open(track.x) : ring(track.x));
      }
      const from = at(event.senderKey);
      const to = at(event.recipientKey);
      if (!from || !to || from.x === to.x) return null;
      const direction = Math.sign(to.x - from.x);
      // An open point asks, a full one answers, a dot tells. The small hole says whose it is.
      const tip = to.x - direction * (to.half + 2);
      return draw(<>
        {stroke(`M${from.x + direction * (from.half + 1)} ${y}H${tip - direction * 8}`, mix(0.46), 1.5)}
        {event.messageKind === 'ask' ? <Path d={diamond(tip - direction * 5.5, y)} fill={paper} stroke={mix(0.8)} strokeWidth={1.5} />
          : event.messageKind === 'answer' ? <Path d={diamond(tip - direction * 5.5, y)} fill={mix(0.8)} stroke={paper} strokeWidth={1.5} />
          : <Circle cx={tip - direction * 4.5} cy={y} r={5.5} fill={mix(0.8)} stroke={paper} strokeWidth={2} />}
        {trackByKey.has(event.senderKey) ? <Circle cx={from.x} cy={y} r={Math.min(2.5, bar / 3)} fill={paper} /> : null}
      </>);
    }
  }
}

/** Where not even this much of the name is left beside how it stands, that goes under it. */
const NOW_NAME_MIN = 40;
/** What a message that asks or answers ends in. */
const diamond = (x: number, y: number) => `M${x - 5.5} ${y}l5.5 -5.5 5.5 5.5 -5.5 5.5z`;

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
  nowLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: 8 },
  words: { flex: 1, minWidth: 0 },
  nowName: { flexGrow: 1, flexShrink: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', columnGap: 9 },
  nowMark: { width: 15, height: 20, marginEnd: 8, justifyContent: 'center' },
  nowTrailing: { minHeight: 20, maxWidth: '100%', justifyContent: 'center' },
  trailing: { marginStart: 8, minHeight: 20, alignSelf: 'flex-start', justifyContent: 'center' },
});

/** The marks this picture is made of, each alone, for the words that say what they mean. */
export type HappierWorkTimelineLegendMark = 'started' | 'returned' | 'ended' | 'asked' | 'answered' | 'told' | 'person' | 'still';

export function HappierWorkTimelineLegendGlyph(props: Readonly<{ mark: HappierWorkTimelineLegendMark; theme?: HappierWorkTheme }>) {
  const theme = useHappierWorkTheme(props.theme);
  const paper = theme.colors.surface;
  const mix = (alpha: number) => softenHappierWorkColor(theme.colors.text, alpha, paper) ?? theme.colors.secondaryText;
  const line = mix(0.6);
  const stem = (d: string) => <Path d={d} stroke={line} strokeWidth={6} strokeLinecap="round" fill="none" />;
  const branch = (d: string) => <Path d={d} stroke={line} strokeWidth={2.5} strokeLinecap="round" fill="none" />;
  const draw = () => {
    switch (props.mark) {
      case 'started': return <>{stem('M8 3V19')}{branch('M8 4Q8 11 15 11H31')}<Circle cx={36} cy={11} r={5} fill={paper} stroke={line} strokeWidth={1.5} /></>;
      case 'returned': return <>{stem('M8 3V19')}{branch('M36 1V4Q36 11 29 11H14')}<Circle cx={8} cy={11} r={5.5} fill={theme.colors.text} stroke={paper} strokeWidth={1.5} /></>;
      case 'ended': return <>{stem('M22 1V4')}<Circle cx={22} cy={14} r={5} fill="none" stroke={theme.colors.text} strokeWidth={1.5} strokeDasharray="2.5 2.5" /></>;
      case 'asked': return <><Path d="M4 11H29" stroke={mix(0.46)} strokeWidth={1.5} /><Path d={diamond(34.5, 11)} fill={paper} stroke={mix(0.8)} strokeWidth={1.5} /></>;
      case 'answered': return <><Path d="M4 11H29" stroke={mix(0.46)} strokeWidth={1.5} /><Path d={diamond(34.5, 11)} fill={mix(0.8)} /></>;
      case 'told': return <><Path d="M4 11H31" stroke={mix(0.46)} strokeWidth={1.5} /><Circle cx={35} cy={11} r={4.5} fill={mix(0.8)} /></>;
      case 'person': return <Circle cx={22} cy={11} r={6} fill={paper} stroke={theme.colors.text} strokeWidth={2} />;
      case 'still': return <Line x1={22} y1={3} x2={22} y2={20} stroke={theme.colors.mutedText} strokeWidth={3} strokeLinecap="round" strokeDasharray="0 8" />;
    }
  };
  return <HappierDecorativeSvg width={44} height={22}>{draw()}</HappierDecorativeSvg>;
}
