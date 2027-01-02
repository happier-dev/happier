import { memo, useCallback, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import { Circle, G, Path, Rect } from 'react-native-svg';

import { HappierDecorativeSvg as Svg } from '../../content/DecorativeSvg.js';
import { ChartDrawing, ChartPlotHitTarget, type ChartPlotHit } from '../../data/ChartDatum.js';
import { happierFocusRingStyle } from '../../interaction/focusVisible.js';
import { HappierPressable } from '../../interaction/Pressable.js';
import { resolveHappierPageTextStyle } from '../../layout/pageText.js';
import { useOptionalHappierUiTypography } from '../../../environment/context.js';
import type { HappierLayoutChangeEvent } from '../../portableTypes.js';
import { HappierText } from '../../text/Text.js';
import { useHappierWorkTheme, type HappierWorkTheme } from '../workTheme.js';
import {
  findPiecePictureBox, layoutPiecePictureBlock, layoutPiecePictureEach, layoutPiecePictureNarrow, layoutPiecePicture, layoutPiecePictureMini, layoutPiecePictureOpen, layoutPiecePictureRows, layoutPiecePictureTimes, movePiecePictureFocus, readNamedPiecePictureTimes,
  PIECE_PICTURE_ROW_LABEL_PX,
  type PiecePictureBox, type PiecePictureLayout, type PiecePictureMark, type PiecePictureTimes,
} from './piecePictureLayout.js';

export type PiecePictureGroup = Readonly<{
  key: string;
  /** Empty for a job without phases: its marks then stand alone. */
  title: string;
  /** The mark of the agent that leads it, over its name. */
  mark?: ReactNode;
  /** Its tally ("12 of 14", "Done", "Empty"). */
  summary: string;
  /** Where the group stands: done and later ones are quieter than the one the work is in. */
  progress: 'done' | 'now' | 'later';
  /** A day a person set for it. */
  day?: Readonly<{ title: string; detail: string }>;
  marks: readonly PiecePictureMark[];
}>;

/** What a mark says beside the pointer, with the keyboard, or under a finger that stays. */
export type PiecePictureWords = Readonly<{ title: string; state: string; detail?: string }>;

export type PiecePictureProps = Readonly<{
  /** What the picture says as a whole ("12 of 140 Tasks are done"). */
  accessibilityLabel: string;
  groups: readonly PiecePictureGroup[];
  describe: (key: string) => PiecePictureWords;
  /** Every piece that waits for this one, and every piece it still waits for, through any depth. */
  related?: (key: string) => Readonly<{ waiting: ReadonlySet<string>; before: ReadonlySet<string> }>;
  onOpen: (key: string) => void;
  onOpenGroup?: (key: string) => void;
  /** The group whose page this is. */
  openGroupKey?: string;
  /** While some are chosen, only these keep their full tone. */
  chosenKeys?: ReadonlySet<string>;
  /** How named groups of pieces stand where it is narrow: a row each, pressed as a whole, or beside each other with their marks. */
  narrowGroups?: 'rows' | 'blocks';
  /** The marks are no parts of one job (a folder's Sessions): larger, and in the order given. */
  each?: boolean;
  /** The groups are hours or days: the marks of each in the order they came, and its time under them. */
  times?: PiecePictureTimes;
  emptyLabel: string;
  theme?: HappierWorkTheme;
  testID?: string;
}>;

/** Under this width the names stand at the left and a whole row opens its group. */
const NARROW_PX = 560;
const CORNER = 0.24;
const EDGE = 1.5;
/** How full a mark is: empty while it waits, half while somebody works and nobody counted its steps, nearly full when it came back. */
const LEVEL: Partial<Record<PiecePictureMark['state'], number>> = { working: 0.45, needs_you: 0.42, ready_for_review: 0.74, done: 1 };

const n = (value: number) => Number(value.toFixed(2));

function roundedPath(x: number, y: number, width: number, height: number, top: number, bottom: number): string {
  return `M${n(x + top)} ${n(y)}h${n(width - 2 * top)}${top ? `a${n(top)} ${n(top)} 0 0 1 ${n(top)} ${n(top)}` : ''}`
    + `v${n(height - top - bottom)}a${n(bottom)} ${n(bottom)} 0 0 1 ${n(-bottom)} ${n(bottom)}`
    + `h${n(2 * bottom - width)}a${n(bottom)} ${n(bottom)} 0 0 1 ${n(-bottom)} ${n(-bottom)}`
    + `v${n(top + bottom - height)}${top ? `a${n(top)} ${n(top)} 0 0 1 ${n(top)} ${n(-top)}` : ''}z`;
}

const isRound = (box: PiecePictureBox) => box.mark.outside === true || box.mark.agent === true;

/** What stands in the middle of a round mark: this agent is at work. */
function dot(box: PiecePictureBox): string {
  const radius = box.size * 0.185;
  return `M${n(box.x + box.size / 2 - radius)} ${n(box.y + box.size / 2)}a${n(radius)} ${n(radius)} 0 1 0 ${n(radius * 2)} 0a${n(radius)} ${n(radius)} 0 1 0 ${n(-radius * 2)} 0z`;
}

function shape(box: PiecePictureBox, inset: number, level = 1): string {
  const size = box.size - inset * 2;
  const radius = Math.max(0.1, (isRound(box) ? 0.5 : CORNER) * box.size - inset);
  const height = size * level;
  // The part that is full has a straight top; only a full mark is round there too.
  return roundedPath(box.x + inset, box.y + inset + size - height, size, height, level === 1 ? radius : 0, Math.min(radius, height));
}

const slash = (box: PiecePictureBox) => {
  const inset = box.size * 0.12;
  return `M${n(box.x + inset)} ${n(box.y + box.size - inset)}L${n(box.x + box.size - inset)} ${n(box.y + inset)}`;
};

/** What a change leaves out is struck the other way, so it isn't read as stopped work. */
const strike = (box: PiecePictureBox) => {
  const inset = box.size * 0.12;
  return `M${n(box.x + inset)} ${n(box.y + inset)}L${n(box.x + box.size - inset)} ${n(box.y + box.size - inset)}`;
};

const plus = (box: PiecePictureBox) => {
  const arm = box.size * 0.22;
  const x = box.x + box.size / 2;
  const y = box.y + box.size / 2;
  return `M${n(x - arm)} ${n(y)}h${n(arm * 2)}M${n(x)} ${n(y - arm)}v${n(arm * 2)}`;
};

/** All marks of one state are one path, so 250 Tasks cost a handful of nodes. */
const PieceMarks = memo(function PieceMarks(props: Readonly<{ layout: PiecePictureLayout; theme: HappierWorkTheme }>) {
  const { colors } = props.theme;
  const agents = props.layout.boxes.filter(box => box.mark.agent === true);
  if (agents.length > 0) return <>
    <AgentMarks boxes={agents} theme={props.theme} />
    {agents.length === props.layout.boxes.length ? null
      : <PieceMarks layout={{ ...props.layout, boxes: props.layout.boxes.filter(box => box.mark.agent !== true) }} theme={props.theme} />}
  </>;
  const success = props.theme.base.colors.success;
  const byState = new Map<PiecePictureMark['state'], PiecePictureBox[]>();
  for (const box of props.layout.boxes) {
    const boxes = byState.get(box.mark.state);
    if (boxes === undefined) byState.set(box.mark.state, [box]);
    else boxes.push(box);
  }
  const all = (state: PiecePictureMark['state'], draw: (box: PiecePictureBox) => string) => (byState.get(state) ?? []).map(draw).join('');
  const edge = (state: PiecePictureMark['state'], color: string, opacity: number, dash?: string) => {
    const d = all(state, box => shape(box, EDGE / 2));
    return d === '' ? null : <Path key={`${state}-edge`} d={d} fill="none" stroke={color} strokeOpacity={opacity} strokeWidth={EDGE}
      {...(dash === undefined ? {} : { strokeDasharray: dash })} />;
  };
  const fill = (state: PiecePictureMark['state'], color: string, opacity: number, level = 1, id = 'level') => {
    const d = all(state, box => shape(box, 0, id === 'level' && state === 'working' ? box.mark.level ?? level : level));
    return d === '' ? null : <Path key={`${state}-${id}`} d={d} fill={color} fillOpacity={opacity} />;
  };
  const line = (state: PiecePictureMark['state'], opacity: number, draw = slash, color = colors.text) => {
    const d = all(state, draw);
    return d === '' ? null : <Path key={`${state}-line`} d={d} fill="none" stroke={color} strokeOpacity={opacity} strokeWidth={EDGE} />;
  };
  return <>
    {edge('waiting', colors.text, 0.16)}
    {edge('can_start', colors.text, 0.46)}
    {fill('working', colors.text, 0.08, 1, 'ground')}
    {fill('working', colors.text, 0.46, LEVEL.working)}
    {fill('ready_for_review', success, 0.13, 1, 'ground')}
    {fill('ready_for_review', success, 0.72, LEVEL.ready_for_review)}
    {edge('ready_for_review', success, 0.72)}
    {fill('needs_you', colors.attention.foreground, 0.12, 1, 'ground')}
    {fill('needs_you', colors.attention.foreground, 1, LEVEL.needs_you)}
    {edge('needs_you', colors.attention.foreground, 1)}
    {fill('done', colors.text, 0.86)}
    {fill('failed', colors.danger.foreground, 0.12, 1, 'ground')}
    {edge('failed', colors.danger.foreground, 1)}
    {line('failed', 1, slash, colors.danger.foreground)}
    {edge('stopped', colors.text, 0.46)}
    {line('stopped', 0.46)}
    {edge('canceled', colors.text, 0.16)}
    {line('canceled', 0.16)}
    {edge('unread', colors.secondaryText, 1, '3 2.5')}
    {fill('new', colors.text, 0.08)}
    {edge('new', colors.text, 0.86)}
    {line('new', 0.86, plus)}
    {edge('gone', colors.text, 0.16)}
    {line('gone', 0.46, strike)}
  </>;
});

/** Agents: a ring waits, with a dot it works; full in grey came back, full and dark is done. */
function AgentMarks(props: Readonly<{ boxes: readonly PiecePictureBox[]; theme: HappierWorkTheme }>) {
  const { colors } = props.theme;
  const all = (states: readonly PiecePictureMark['state'][], draw: (box: PiecePictureBox) => string) =>
    props.boxes.filter(box => states.includes(box.mark.state)).map(draw).join('');
  const full = (box: PiecePictureBox) => shape(box, 0);
  const ring = (box: PiecePictureBox) => shape(box, EDGE / 2);
  const fill = (d: string, color: string, opacity: number) => d === '' ? null : <Path d={d} fill={color} fillOpacity={opacity} />;
  const edge = (d: string, color: string, opacity: number) => d === '' ? null
    : <Path d={d} fill="none" stroke={color} strokeOpacity={opacity} strokeWidth={EDGE} />;
  return <>
    {edge(all(['waiting', 'can_start', 'unread', 'canceled', 'new', 'gone', 'stopped'], ring), colors.text, 0.14)}
    {edge(all(['working'], ring), colors.text, 0.44)}
    {fill(all(['working'], dot), colors.text, 1)}
    {fill(all(['ready_for_review'], full), colors.text, 0.5)}
    {fill(all(['done'], full), colors.text, 0.89)}
    {fill(all(['needs_you'], full), colors.attention.foreground, 1)}
    {edge(all(['stopped', 'canceled', 'gone'], slash), colors.text, 0.46)}
    {edge(all(['failed'], ring), colors.danger.foreground, 1)}
    {edge(all(['failed'], slash), colors.danger.foreground, 1)}
  </>;
}

/** What belongs to the mark under the pointer: what waits for it is tinted, what it waits for has a ring. */
function PieceRelations(props: Readonly<{
  layout: PiecePictureLayout; theme: HappierWorkTheme; activeKey: string; related: NonNullable<PiecePictureProps['related']>;
}>) {
  const { colors } = props.theme;
  const { waiting, before } = props.related(props.activeKey);
  const pick = (keys: ReadonlySet<string>, inset: number) => props.layout.boxes.filter(box => keys.has(box.key)).map(box => shape(box, inset)).join('');
  const tinted = pick(waiting, 0);
  const ringed = pick(before, 0);
  const attention = props.layout.boxes.find(box => box.key === props.activeKey)?.mark.state === 'needs_you';
  return <>
    {tinted === '' ? null : <Path d={tinted} fill={attention ? colors.attention.foreground : colors.text} fillOpacity={0.34} />}
    {ringed === '' ? null : <Path d={ringed} fill="none" stroke={colors.text} strokeOpacity={0.6} strokeWidth={EDGE + 0.5} />}
  </>;
}

function ActiveMark(props: Readonly<{ box: PiecePictureBox; theme: HappierWorkTheme }>) {
  const { box, theme } = props;
  const ring = 3;
  const stroke = box.mark.state === 'needs_you' ? theme.colors.attention.foreground : theme.colors.text;
  return isRound(box)
    ? <Circle cx={box.x + box.size / 2} cy={box.y + box.size / 2} r={box.size / 2 + ring} fill="none" stroke={stroke} strokeWidth={2} />
    : <Rect x={box.x - ring} y={box.y - ring} width={box.size + ring * 2} height={box.size + ring * 2} rx={box.size * CORNER + ring}
      fill="none" stroke={stroke} strokeWidth={2} />;
}

/** Named groups beside each other on a phone. */
const BLOCKS_PER_LINE = 3;
const BLOCK_GAP = 14;
/** A time under its marks may reach over a narrow hour's own room. */
const TIME_LINE_PX = 18;
const TIME_WIDTH_PX = 60;
/** What a group's note takes above its marks. */
const NOTE_PX = 46;
/** The ring of a mark at the rim is drawn whole: the drawing keeps this much room around it. */
const BLEED = 5;

/**
 * A job as one picture: one mark per piece, by phase, in the order the pieces can be done. The same marks stand in
 * Work, on the page of a large job and over the items of a Run. One drawing with one tab stop: a press opens the
 * piece, the pointer, the arrow keys or a finger that stays name it.
 */
export function PiecePicture(props: PiecePictureProps): ReactElement {
  const theme = useHappierWorkTheme(props.theme);
  const [width, setWidth] = useState<number | null>(null);
  const onLayout = useCallback((event: HappierLayoutChangeEvent) => setWidth(Math.floor(event.nativeEvent.layout.width)), []);
  const narrow = width !== null && width < NARROW_PX;
  const opened = props.openGroupKey === undefined ? undefined : props.groups.find(group => group.key === props.openGroupKey);
  const untitled = props.groups.length === 1 && props.groups[0]!.title === '';
  const single = narrow ? opened ?? (untitled ? props.groups[0] : undefined) : undefined;
  const agents = props.groups.every(group => group.marks.every(mark => mark.agent === true)) && props.groups.some(group => group.marks.length > 0);
  const rows = narrow && single === undefined;
  const each = props.each === true && untitled;
  const { times } = props;
  const layout = useMemo(() => width === null || width <= 0 ? null
    : times !== undefined ? layoutPiecePictureTimes(props.groups, width, times, narrow)
    : each ? layoutPiecePictureEach(props.groups[0]!, width, narrow)
    : single !== undefined ? opened === undefined ? layoutPiecePictureNarrow(single, width) : layoutPiecePictureOpen(single, width)
      : rows ? layoutPiecePictureRows(props.groups, width) : layoutPiecePicture(props.groups, width, opened?.key),
  [each, narrow, opened, props.groups, rows, single, times, width]);
  const blocks = (agents || props.narrowGroups === 'blocks') && rows && width !== null && width > 0;
  const blockWidth = width === null ? 0 : Math.floor((width - BLOCK_GAP * (BLOCKS_PER_LINE - 1)) / BLOCKS_PER_LINE);
  // One or two groups leave room beside them: their names use it, the marks keep their size.
  const perLine = Math.min(BLOCKS_PER_LINE, props.groups.length);
  const nameWidth = width === null || perLine === 0 ? 0 : Math.floor((width - BLOCK_GAP * (perLine - 1)) / perLine);
  if (times !== undefined) return <View style={{ alignSelf: 'stretch' }} onLayout={onLayout} testID={props.testID}>
    {layout === null ? null : <>
      <PiecePictureDrawing {...props} theme={theme} layout={layout} rows={false} named={false} />
      <View style={{ height: TIME_LINE_PX, marginTop: 6 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {readNamedPiecePictureTimes(layout.spans).map(span => <View key={span.key} style={{ position: 'absolute', left: span.x + span.width / 2 - TIME_WIDTH_PX / 2, width: TIME_WIDTH_PX, alignItems: 'center' }}>
          <GroupText role="rowDescription" color={theme.colors.secondaryText}>{props.groups.find(group => group.key === span.key)!.title}</GroupText>
        </View>)}
      </View>
    </>}
  </View>;
  return <View style={{ alignSelf: 'stretch' }} onLayout={onLayout} testID={props.testID}>
    {blocks && !agents ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: BLOCK_GAP, rowGap: 11 }}>{props.groups.map(group => <View key={group.key} style={{ width: nameWidth }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5, marginBottom: 4 }}>
        <HappierText variant="body" emphasis="semiBold" tone={group.progress === 'later' ? 'secondary' : 'neutral'} numberOfLines={1} accessibilityRole="header" style={{ flexShrink: 1 }}>{group.title}</HappierText>
        <HappierText variant="body" tone="secondary" tabularNumbers style={{ flexShrink: 0 }}>{group.summary}</HappierText>
      </View>
      <PiecePictureDrawing {...props} {...(props.testID === undefined ? {} : { testID: `${props.testID}:${group.key}` })} theme={theme}
        layout={layoutPiecePictureBlock(group, blockWidth)} rows={false} named={false} />
    </View>)}</View> : blocks ? <View style={{ gap: 20 }}>{props.groups.map(group => <View key={group.key}>
      <PiecePictureDrawing {...props} {...(props.testID === undefined ? {} : { testID: `${props.testID}:${group.key}` })} theme={theme}
        layout={layoutPiecePictureNarrow(group, width)} rows={false} named={false} />
      <View style={{ height: 1, marginTop: 12, marginBottom: 12, backgroundColor: theme.colors.text, opacity: 0.16 }} />
      <GroupWords theme={theme} group={group} strong />
    </View>)}</View> : layout === null ? null : <PiecePictureDrawing {...props} theme={theme} layout={layout} rows={rows} named={!rows && single === undefined && !untitled} />}
  </View>;
}

function PiecePictureDrawing(props: PiecePictureProps & Readonly<{
  theme: HappierWorkTheme; layout: PiecePictureLayout; rows: boolean; named: boolean;
}>) {
  const { layout, theme, rows, related, describe, onOpen, onOpenGroup } = props;
  const [currentKey, setCurrentKey] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const current = layout.boxes.find(box => box.key === currentKey) ?? layout.boxes[0];
  const active = activeKey === null ? undefined : layout.boxes.find(box => box.key === activeKey);
  // Beside an opened group the others step back, and stay to be pressed.
  const { chosenKeys } = props;
  const openBoxes = useMemo(() => {
    if (chosenKeys !== undefined) return { others: { ...layout, boxes: layout.boxes.filter(box => !chosenKeys.has(box.key)) },
      own: { ...layout, boxes: layout.boxes.filter(box => chosenKeys.has(box.key)) } };
    const span = layout.spans.length < 2 ? undefined : layout.spans.find(candidate => candidate.key === props.openGroupKey);
    if (span === undefined || rows) return null;
    const own = (box: PiecePictureBox) => box.x >= span.x && box.x < span.x + span.width;
    return { own: { ...layout, boxes: layout.boxes.filter(own) }, others: { ...layout, boxes: layout.boxes.filter(box => !own(box)) } };
  }, [chosenKeys, layout, props.openGroupKey, rows]);
  const hit = (box: PiecePictureBox): ChartPlotHit => {
    const words = describe(box.key);
    return { key: box.key, bounds: { x: box.x, y: box.y, width: box.size, height: box.size },
      datum: { label: words.title, value: words.state, ...(words.detail === undefined ? {} : { subtitle: words.detail }),
        accessibilityLabel: [words.title, words.state, words.detail].filter(Boolean).join('. ') } };
  };
  const drawing = <ChartDrawing accessibilityLabel={props.accessibilityLabel} style={{ width: layout.width, height: layout.height }}>
    <Svg width={layout.width + BLEED * 2} height={layout.height + BLEED * 2} pointerEvents="none"
      viewBox={`${-BLEED} ${-BLEED} ${layout.width + BLEED * 2} ${layout.height + BLEED * 2}`}
      style={{ position: 'absolute', left: -BLEED, top: -BLEED, opacity: active !== undefined && related !== undefined ? 0.35 : 1 }}>
      {openBoxes === null ? <PieceMarks layout={layout} theme={theme} /> : <>
        <G opacity={chosenKeys === undefined ? 0.5 : 0.28}><PieceMarks layout={openBoxes.others} theme={theme} /></G>
        <PieceMarks layout={openBoxes.own} theme={theme} />
      </>}
    </Svg>
    {active === undefined ? null : <Svg width={layout.width + BLEED * 2} height={layout.height + BLEED * 2} pointerEvents="none"
      viewBox={`${-BLEED} ${-BLEED} ${layout.width + BLEED * 2} ${layout.height + BLEED * 2}`} style={{ position: 'absolute', left: -BLEED, top: -BLEED }}>
      {related === undefined ? null : <PieceRelations layout={layout} theme={theme} activeKey={active.key} related={related} />}
      <PieceMarks layout={{ ...layout, boxes: [active] }} theme={theme} />
      <ActiveMark box={active} theme={theme} />
    </Svg>}
    {/* A narrow row is pressed as a whole and opens its group, where the marks are big enough for a finger. */}
    {rows || current === undefined ? null : <ChartPlotHitTarget width={layout.width} height={layout.height}
      {...(props.testID === undefined ? {} : { testID: `${props.testID}:plot` })}
      hitAt={(x, y) => { const box = findPiecePictureBox(layout.boxes, x, y); return box === undefined ? undefined : hit(box); }}
      onOpen={onOpen} onInspect={setActiveKey}
      keyboard={{ hit: { ...hit(current), ...(props.testID === undefined ? {} : { testID: `${props.testID}:mark` }) }, nativeAdjustable: true, move: key => {
        const at = layout.boxes.indexOf(current);
        const next = key === 'increment' ? layout.boxes[at + 1] : key === 'decrement' ? layout.boxes[at - 1]
          : movePiecePictureFocus(layout.boxes, current, key);
        if (!next) return false;
        setCurrentKey(next.key);
        return true;
      } }} />}
  </ChartDrawing>;
  const groupByKey = new Map(props.groups.map(group => [group.key, group]));
  // Beside an opened group the others are too small to carry a day; it stands on their own page.
  const dayOf = (key: string) => props.openGroupKey === undefined || props.openGroupKey === key ? groupByKey.get(key)!.day : undefined;
  const noteTop = (span: PiecePictureLayout['spans'][number]) =>
    Math.min(layout.height, ...layout.boxes.filter(box => box.x < span.x + 110 && box.x >= span.x).map(box => box.y)) - NOTE_PX;
  // A day over high columns gets its room above the drawing instead of standing on them.
  const headroom = props.named ? Math.max(0, ...layout.spans.map(span => dayOf(span.key) === undefined ? 0 : -noteTop(span))) : 0;
  return <>
    {headroom === 0 ? null : <View style={{ height: headroom }} />}
    {drawing}
    {rows ? layout.spans.map(span => {
      const group = groupByKey.get(span.key)!;
      return <GroupTarget key={span.key} theme={theme} group={group} current={false} onOpen={onOpenGroup}
        style={{ position: 'absolute', left: 0, right: 0, top: span.y, height: span.height, justifyContent: 'center' }}>
        <View style={{ width: PIECE_PICTURE_ROW_LABEL_PX - 8 }}><GroupWords theme={theme} group={group} /></View>
        {group.marks.length > 0 ? null : <View style={{ position: 'absolute', left: PIECE_PICTURE_ROW_LABEL_PX }}>
          <GroupText role="rowDescription" color={theme.colors.secondaryText}>{props.emptyLabel}</GroupText></View>}
        {group.day === undefined ? null : <DayMark theme={theme} day={group.day} style={{ position: 'absolute', right: 0 }} />}
      </GroupTarget>;
    }) : null}
    {props.named ? <View style={{ height: layout.spans.length === 0 ? 0 : props.groups.some(group => group.mark !== undefined) ? 78 : 58, marginTop: 8 }}>
      {layout.spans.map((span, index) => {
        const group = groupByKey.get(span.key)!;
        const current = props.openGroupKey === group.key;
        const strong = current || (props.openGroupKey === undefined && group.progress === 'now');
        return <View key={span.key} style={{ position: 'absolute', left: span.x, width: span.width }}>
          <View style={{ height: EDGE, backgroundColor: theme.colors.text, opacity: strong ? 0.86 : group.progress === 'done' ? 0.5 : 0.16 }} />
          <GroupTarget theme={theme} group={group} current={current} onOpen={onOpenGroup}
            style={{ marginTop: 6, marginLeft: -8, paddingLeft: 8, marginRight: index === layout.spans.length - 1 ? 0 : -14, paddingRight: 2, paddingVertical: 5, borderRadius: theme.radii.control }}>
            <GroupWords theme={theme} group={group} strong={strong} />
          </GroupTarget>
        </View>;
      })}
    </View> : null}
    {props.named ? layout.spans.map(span => {
      const group = groupByKey.get(span.key)!;
      const day = dayOf(group.key);
      // Among the others the word under an empty group says it; the note would run into its neighbour.
      if (day === undefined && (group.marks.length > 0 || props.openGroupKey !== group.key)) return null;
      return <View key={`${span.key}:note`} pointerEvents="none" style={{ position: 'absolute', left: span.x, bottom: undefined, top: Math.max(0, headroom + noteTop(span)) }}>
        {day === undefined ? <GroupText role="rowDescription" color={theme.colors.secondaryText}>{props.emptyLabel}</GroupText>
          : <DayMark theme={theme} day={day} />}
      </View>;
    }) : null}
  </>;
}

/** How strong a small mark is drawn: too small for an outline, it says its state by ink alone. */
const MINI_INK: Record<PiecePictureMark['state'], number> = {
  done: 0.86, working: 0.46, ready_for_review: 0.72, needs_you: 1, can_start: 0.34, waiting: 0.16, stopped: 0.34, failed: 1, canceled: 0.1, unread: 0.1, new: 0.6, gone: 0.1,
};

/** One piece by itself, in front of its name: the picture's own mark. */
export const PieceMark = memo(function PieceMark(props: Readonly<{ state: PiecePictureMark['state']; size: number; /** An agent, not a piece. */ round?: boolean;
  /** How far work on it is, of one. */ level?: number;
  /** The name of a group with nothing in it: the same mark, without its colour. */ quiet?: boolean; theme?: HappierWorkTheme }>): ReactElement {
  const { quiet = false, round = false, size, state } = props;
  const theme = useHappierWorkTheme(props.theme);
  const layout = useMemo((): PiecePictureLayout => ({
    width: size, height: size, spans: [], boxes: [{ key: 'piece', x: 0, y: 0, size, mark: { key: 'piece', state, step: 0, ...(props.level === undefined ? {} : { level: props.level }), ...(round ? { agent: true } : {}) } }],
  }), [props.level, round, size, state]);
  const quietLevel = quiet ? LEVEL[state] : undefined;
  const box = layout.boxes[0]!;
  return <Svg width={size} height={size} pointerEvents="none">{quietLevel === undefined ? <PieceMarks layout={layout} theme={theme} /> : <>
    <Path d={shape(box, 0)} fill={theme.colors.text} fillOpacity={0.08} />
    <Path d={shape(box, 0, quietLevel)} fill={theme.colors.text} fillOpacity={0.2} />
  </>}</Svg>;
});

/** The same marks beside a group's name, in a row or on a closed box of Flow. Its row says the numbers. */
export const PiecePictureMini = memo(function PiecePictureMini(props: Readonly<{
  marks: readonly PiecePictureMark[];
  /** The height it stands in, the same for every row of a list. Omitted: as high as its own columns. */
  within?: number;
  theme?: HappierWorkTheme;
}>): ReactElement {
  const theme = useHappierWorkTheme(props.theme);
  const layout = useMemo(() => layoutPiecePictureMini(props.marks, props.within), [props.marks, props.within]);
  const states = [...new Set(layout.boxes.map(box => box.mark.state))];
  return <Svg width={layout.width} height={layout.height} pointerEvents="none">
    {states.map(state => <Path key={state} fillOpacity={MINI_INK[state]}
      fill={state === 'needs_you' ? theme.colors.attention.foreground : state === 'failed' ? theme.colors.danger.foreground : state === 'ready_for_review' ? theme.base.colors.success : theme.colors.text}
      d={layout.boxes.filter(box => box.mark.state === state).map(box => shape(box, 0)).join('')} />)}
  </Svg>;
});

function GroupText(props: Readonly<{ role: 'sectionTitle' | 'rowDescription'; color: string; children: string }>) {
  const typography = useOptionalHappierUiTypography();
  return <HappierText numberOfLines={1} baseStyle={[resolveHappierPageTextStyle(props.role, typography), { color: props.color }]}>{props.children}</HappierText>;
}

function GroupWords(props: Readonly<{ theme: HappierWorkTheme; group: PiecePictureGroup; strong?: boolean }>) {
  const { colors } = props.theme;
  return <>
    {props.group.mark === undefined ? null : <View style={{ height: 20, justifyContent: 'center' }}>{props.group.mark}</View>}
    <GroupText role="sectionTitle" color={!(props.strong ?? props.group.progress === 'now') ? colors.secondaryText : colors.text}>{props.group.title}</GroupText>
    <GroupText role="rowDescription" color={colors.secondaryText}>{props.group.summary}</GroupText>
  </>;
}

function DayMark(props: Readonly<{ theme: HappierWorkTheme; day: NonNullable<PiecePictureGroup['day']>; style?: object }>) {
  const { colors } = props.theme;
  return <View style={[{ borderLeftWidth: EDGE, borderLeftColor: colors.text, paddingLeft: 9, minHeight: 36 }, props.style]}>
    <GroupText role="sectionTitle" color={colors.text}>{props.day.title}</GroupText>
    <GroupText role="rowDescription" color={colors.secondaryText}>{props.day.detail}</GroupText>
  </View>;
}

function GroupTarget(props: Readonly<{
  theme: HappierWorkTheme; group: PiecePictureGroup; current: boolean; onOpen: PiecePictureProps['onOpenGroup']; style: object; children: ReactNode;
}>) {
  const { group, onOpen, theme } = props;
  if (onOpen === undefined) return <View style={props.style}>{props.children}</View>;
  return <HappierPressable accessibilityRole="button" accessibilityLabel={`${group.title}, ${group.summary}`} {...(props.current ? { current: true as const } : {})}
    onPress={() => onOpen(group.key)}
    style={state => [props.style, state.hovered || state.pressed ? { backgroundColor: theme.colors.hover } : null,
      happierFocusRingStyle({ visible: state.focused, color: theme.colors.focus, shapeless: true })]}>
    {props.children}
  </HappierPressable>;
}
