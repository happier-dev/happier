import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { Easing, View } from 'react-native';
import { G, Text as SvgText, TSpan } from 'react-native-svg';

import type { HappierUiTheme } from '../../../environment/types.js';
import { useWidgetPresentation } from '../../../components/WidgetPresentation.js';
import type { HappierLayoutChangeEvent } from '../../portableTypes.js';
import { HappierText } from '../../text/Text.js';
import { HappierDataTable } from '../../data/DataRows.js';
import { mixHappierColorOverPaper, type HappierDataColumn, type HappierDataValue } from '../../data/dataModel.js';
import { HAPPIER_DATA_METRICS, useHappierDataTextStyles } from '../../data/dataText.js';
import { HappierDataValuesToggle } from '../../data/ValuesToggle.js';
import { happierInkOn } from '../../data/colorInk.js';

/**
 * Shared drawing helpers of the Usage chart bodies. Bodies are pure: the host supplies every label, the Agent
 * identities (name, colour, mark), the chart accent and the paper the chart sits on. Nothing here queries,
 * decrypts or decides what may be shown; a body draws exactly the model it is given.
 */

export { HappierDecorativeSvg as UsageDecorativeSvg } from '../../content/DecorativeSvg.js';

/** One Agent as the host knows it: catalogue name, identity colour and mark. */
export type UsageChartAgent = Readonly<{ id: string; name: string; shortName?: string; color: string; mark?: ReactNode }>;

/** The host's chart paint: the one Usage accent and the paper the body sits on (a card or a profile block). */
export type UsageChartPaint = Readonly<{ accent: string; paper: string; dark: boolean }>;

export type UsageChartBaseProps = Readonly<{
  theme: HappierUiTheme;
  paint: UsageChartPaint;
  /** The body's accessible name; the frame's title names it on screen. */
  label: string;
  /** A fixed drawing width (cold server render, share cards); absent, the body measures the width it is given. */
  width?: number;
  testID?: string;
}>;

/**
 * A name drawn in an SVG column of `widthPx` (body text, semibold estimate): cut with "…" when it would run past the
 * column into the drawing. Values keep the whole name; SVG text has no ellipsis of its own.
 */
export function usageChartFitText(value: string, widthPx: number, fontSize = 13): string {
  const room = Math.floor(widthPx / (fontSize * 0.62));
  return value.length <= room ? value : `${value.slice(0, Math.max(1, room - 1)).trimEnd()}…`;
}

/** A step from `color` toward the paper (the dataviz meter rule): 1 = the colour, 0 = the paper. */
export function usageChartMix(color: string, paper: string, amount: number): string {
  return mixHappierColorOverPaper(color, paper, amount) ?? color;
}

export type UsageChartInk = Readonly<{
  text: string; muted: string; secondary: string;
  /** A quiet track behind data (an empty lane, a dot not lit). */
  track: string;
  /** Gridlines and guides. */
  grid: string;
  /** A baseline under bars. */
  base: string;
  /** Neutral marks: unknown, not attributed, undated. */
  neutral: string;
}>;

export function resolveUsageChartInk(theme: HappierUiTheme, paint: UsageChartPaint): UsageChartInk {
  const text = theme.colors.text;
  return {
    text, muted: theme.colors.mutedText, secondary: theme.colors.secondaryText,
    track: usageChartMix(text, paint.paper, 0.08), grid: usageChartMix(text, paint.paper, 0.1),
    base: usageChartMix(text, paint.paper, 0.24), neutral: usageChartMix(text, paint.paper, 0.38),
  };
}

/**
 * The width the body was given; charts draw once it is known and hold their height until then. Inside a widget frame
 * the frame's measured body room is known from the first paint, so the chart draws there instead of painting nothing
 * and growing by its whole height one layout later (Agents at 390: Score −261 then +270); its own layout refines it.
 */
export function useUsageChartWidth(fixed?: number): readonly [number | null, ((event: HappierLayoutChangeEvent) => void) | undefined] {
  const [measured, setWidth] = useState<number | null>(null);
  const frameWidth = useWidgetPresentation()?.geometry?.width;
  const width = fixed ?? measured ?? (frameWidth !== undefined && frameWidth > 0 ? Math.floor(frameWidth) : null);
  const onLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const next = Math.floor(event.nativeEvent.layout.width);
    if (next !== width) setWidth(next);
  }, [width]);
  return [width, fixed === undefined ? onLayout : undefined];
}

/**
 * The drawing's own size, or — for a host-given width that cannot be measured (the cold server page) — a viewBox at
 * that width which fills the column and scales down with a narrower one, keeping its proportions.
 */
export function usageChartSvgSize(width: number, height: number, scaled: boolean) {
  return scaled
    ? { width: '100%', viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'xMidYMid meet', style: { maxWidth: width, height: 'auto' as const } }
    : { width, height };
}

export const usageChartRound = (value: number) => Math.round(value * 10) / 10;

const usageSmoothControl = 0.5;

/** Maps horizontal progress through a smooth path segment to its vertical progress. */
export function createUsageSmoothProgress(): (position: number) => number {
  return Easing.bezier(usageSmoothControl, 0, usageSmoothControl, 1);
}

/** A smooth horizontal-tangent curve through points (the lab's ridgeline/river curve). */
export function usageSmoothPath(points: readonly (readonly [number, number])[]): string {
  const r = usageChartRound;
  return points.map((point, index) => {
    if (index === 0) return `M${r(point[0])},${r(point[1])}`;
    const previous = points[index - 1]!;
    const mid = previous[0] + (point[0] - previous[0]) * usageSmoothControl;
    return `C${r(mid)},${r(previous[1])} ${r(mid)},${r(point[1])} ${r(point[0])},${r(point[1])}`;
  }).join('');
}

export type UsageChartSvgLabel = Readonly<{
  x: number; y: number; text: string; anchor?: 'start' | 'middle' | 'end';
  tone?: 'muted' | 'secondary' | 'text' | 'strong' | 'onMark'; size?: 'caption' | 'body';
  /** With `onMark`: the colour of the mark under the label, so its ink reads on that mark in either theme (78 N7). */
  mark?: string;
  /** Paper behind a label that sits over drawn marks. */
  halo?: string;
  /** The label's figure, straight after its words in the quieter ink. */
  figure?: string;
  /** A figure that leads its words ("Claude **62%**", lab u3ens-A): the strong face in the text's ink. */
  figureTone?: 'strong';
}>;

/** Axis and in-chart labels in the data caption role, so charts use the host's real face and size. */
export function useUsageChartSvgText(theme: HappierUiTheme) {
  const text = useHappierDataTextStyles(theme);
  const draw = (label: UsageChartSvgLabel, key?: string | number) => {
    const role = label.size === 'body' ? text.body : text.caption;
    const strong = label.tone === 'strong' || label.tone === 'onMark';
    const face = strong ? (label.size === 'body' ? text.strong : text.captionStrong) : role;
    const common = { x: label.x, y: label.y, textAnchor: label.anchor ?? 'start', fontSize: role.fontSize,
      fontFamily: face.fontFamily as string | undefined, fontWeight: (face.fontWeight as string | undefined) ?? (strong ? '600' : '400') } as const;
    const strongFigure = label.figureTone === 'strong' ? (label.size === 'body' ? text.strong : text.captionStrong) : null;
    const figure = label.figure === undefined ? null : strongFigure ? ` ${label.figure}` : `  ${label.figure}`;
    const figureFace = strongFigure ? { fill: theme.colors.text, fontFamily: strongFigure.fontFamily as string | undefined,
      fontWeight: (strongFigure.fontWeight as string | undefined) ?? '600' } as const : { fill: theme.colors.secondaryText };
    // A label over drawn data sits on a paper halo (a stroked copy behind it), never on the marks.
    return <G key={key}>
      {label.halo ? <SvgText {...common} fill={label.halo} stroke={label.halo} strokeWidth={3} strokeLinejoin="round">{label.text}{figure}</SvgText> : null}
      <SvgText {...common} fill={label.tone === 'muted' || label.tone === undefined ? theme.colors.mutedText : label.tone === 'secondary' ? theme.colors.secondaryText : label.tone === 'onMark' ? (label.mark ? happierInkOn(label.mark, [theme.colors.onAccent, theme.colors.text]) : theme.colors.onAccent) : theme.colors.text}>
        {label.text}{figure === null ? null : <TSpan {...figureFace}>{figure}</TSpan>}
      </SvgText>
    </G>;
  };
  return { styles: text, draw, fontSize: text.caption.fontSize ?? theme.typography.body.fontSize };
}

/** Room for an Agent's identity mark before its name in a drawn row: the mark and its gap (lab u3ens-A, u3how-A). */
const ROW_MARK_PX = 16;
export const USAGE_CHART_ROW_MARK_SLOT_PX = ROW_MARK_PX + 4;

/** The rows' identity marks, over the drawing: a mark is the host's own element, never part of the chart's SVG. */
export function UsageChartRowMarks(props: Readonly<{ rows: readonly Readonly<{ key: string; mark: ReactNode; center: number }>[] }>) {
  return <>{props.rows.map((row) => row.mark ? <View key={row.key} pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants"
    style={{ position: 'absolute', left: 0, top: row.center - ROW_MARK_PX / 2, width: ROW_MARK_PX, height: ROW_MARK_PX, alignItems: 'center', justifyContent: 'center' }}>
    {row.mark}</View> : null)}</>;
}

export type UsageChartSwatch =
  /** `scale` sizes the dot against the key's full dot, for marks that say a tier by size. */
  | Readonly<{ kind: 'dot'; color: string; scale?: number }>
  | Readonly<{ kind: 'ring' | 'speck' | 'hatch'; color: string }>
  | Readonly<{ kind: 'split'; colors: readonly [string, string] }>
  | Readonly<{ kind: 'line'; color: string; dashed?: boolean; dotted?: boolean }>
  | Readonly<{ kind: 'mark'; node: ReactNode }>;

export type UsageChartKeyItem = Readonly<{
  id: string; label: string;
  /** A count or figure said beside the label (tabular). */
  value?: string;
  swatch: UsageChartSwatch;
}>;

/** The legend says the rule: one row of swatch + label + count, wrapping on a phone. */
export function UsageChartKey(props: Readonly<{ theme: HappierUiTheme; items: readonly UsageChartKeyItem[]; note?: string; testID?: string }>) {
  const text = useHappierDataTextStyles(props.theme);
  return <View testID={props.testID} style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 6, alignItems: 'center' }}>
    {props.items.map((item) => <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
      <UsageChartSwatchMark swatch={item.swatch} />
      <HappierText style={{ ...text.body, flexShrink: 1 }}>{item.label}</HappierText>
      {item.value !== undefined ? <HappierText tabularNumbers style={{ ...text.strong, flexShrink: 0 }}>{item.value}</HappierText> : null}
    </View>)}
    {props.note ? <HappierText style={text.caption}>{props.note}</HappierText> : null}
  </View>;
}

function UsageChartSwatchMark(props: Readonly<{ swatch: UsageChartSwatch }>) {
  const s = props.swatch;
  if (s.kind === 'mark') return <View>{s.node}</View>;
  if (s.kind === 'line') return <View style={{ width: 22, height: 0, borderTopWidth: 1.6, borderColor: s.color,
    borderStyle: s.dotted ? 'dotted' : s.dashed ? 'dashed' : 'solid' }} />;
  if (s.kind === 'split') return <View style={{ width: 8, height: 8, borderRadius: 4, overflow: 'hidden', flexDirection: 'row' }}>
    <View style={{ flex: 1, backgroundColor: s.colors[0] }} /><View style={{ flex: 1, backgroundColor: s.colors[1] }} />
  </View>;
  if (s.kind === 'ring') return <View style={{ width: 8, height: 8, borderRadius: 4, borderWidth: 1.2, borderColor: s.color }} />;
  if (s.kind === 'speck') return <View style={{ width: 3, height: 3, borderRadius: 1.5, backgroundColor: s.color, marginHorizontal: 2.5 }} />;
  if (s.kind === 'hatch') return <View style={{ width: 10, height: 8, borderRadius: 2, borderWidth: 1, borderColor: s.color, borderStyle: 'dashed' }} />;
  // A smaller dot keeps the full dot's slot, so every label in the key starts at the same offset.
  const size = 8 * (s.kind === 'dot' ? s.scale ?? 1 : 1);
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: s.color, marginHorizontal: (8 - size) / 2 }} />;
}

/**
 * A sentence a chart must keep in view: what is missing or empty, where a mark would mislead without it. How to read the
 * chart is never this line: it is the values' `reading`, one press away (82E: definitions out of the resting card).
 */
export function UsageChartCaption(props: Readonly<{ theme: HappierUiTheme; children: string; testID?: string }>) {
  const text = useHappierDataTextStyles(props.theme);
  return <HappierText testID={props.testID} style={text.caption}>{props.children}</HappierText>;
}

/** The room one key entry (a name and its figure) needs beside the toggle. */
const KEY_ROOM_PX = 120;

/** Localized wording of the exact-values disclosure, supplied by the host. */
export type UsageChartValuesLabels = Readonly<{ show: string; hide: string; unknownLabel?: string }>;
export type UsageChartValuesTable = Readonly<{
  columns: readonly HappierDataColumn[]; rows: readonly (readonly HappierDataValue[])[];
  rowLeads?: readonly (ReactNode | undefined)[];
}>;

/** Supplies the rendering mode for Usage charts on a static public page. */
export const UsageChartStaticMarkup = createContext(false);

/**
 * Every drawn chart keeps its exact figures one press away: keyboard and screen readers read the table, never
 * the shapes. The table holds every row the model has; nothing is sampled to fit.
 */
type UsageChartValuesProps = Readonly<{
  theme: HappierUiTheme; label: string; labels: UsageChartValuesLabels; testID?: string;
  /**
   * The chart's last line (its key, or its caption when it has no key): the toggle ends that line instead of taking one
   * of its own (design clarity 1203 #29). Without one, the toggle keeps its own line at the trailing edge.
   */
  lead?: ReactNode;
  /**
   * How to read the chart ("Colour is the agent that led the day"): said at the head of the exact values it opens with,
   * never as a caption at rest. Without values to open it stays a caption, so it is never lost.
   */
  reading?: string;
}> & (Readonly<{ table: UsageChartValuesTable; hasRows?: never }>
  /** A table factory defers exact-value formatting until the disclosure opens; its producer already knows whether rows exist. */
  | Readonly<{ table: () => UsageChartValuesTable; hasRows: boolean }>);

export function UsageChartValues(props: UsageChartValuesProps) {
  const [open, setOpen] = useState(false);
  const staticMarkup = useContext(UsageChartStaticMarkup);
  const text = useHappierDataTextStyles(props.theme);
  // Static output and opened disclosures need the exact rows; a closed native disclosure needs only its toggle.
  const hasRows = typeof props.table === 'function' ? props.hasRows : props.table.rows.length > 0;
  const table = useMemo(() => typeof props.table === 'function'
    ? hasRows && (staticMarkup || open) ? props.table() : null
    : props.table, [hasRows, open, props.table, staticMarkup]);
  if (!hasRows) return <>{props.lead}{props.reading ? <UsageChartCaption theme={props.theme}>{props.reading}</UsageChartCaption> : null}</>;
  const toggleId = props.testID ? `${props.testID}-values-toggle` : undefined;
  const values = table === null ? null : <>
    {props.reading ? <HappierText testID={props.testID ? `${props.testID}-reading` : undefined} style={text.caption}>{props.reading}</HappierText> : null}
    <HappierDataTable testID={props.testID ? `${props.testID}-values` : undefined} theme={props.theme}
      label={props.label} columns={table.columns} rows={table.rows} rowLeads={table.rowLeads} columnsOverflow="scroll" />
  </>;
  if (staticMarkup) return <View style={{ gap: HAPPIER_DATA_METRICS.blockGapPx }}>
    {props.lead}
    <details>
      <summary data-testid={toggleId} aria-label={`${props.label} · ${props.labels.show}`}
        style={{ color: props.theme.colors.secondaryText, cursor: 'pointer', fontSize: text.caption.fontSize,
          listStylePosition: 'inside', textAlign: 'right' }}>{props.labels.show}</summary>
      <View style={{ gap: HAPPIER_DATA_METRICS.blockGapPx }}>{values}</View>
    </details>
  </View>;

  const toggle = <HappierDataValuesToggle theme={props.theme} testID={toggleId}
    label={open ? props.labels.hide : props.labels.show} expanded={open}
    accessibilityLabel={`${props.label} · ${open ? props.labels.hide : props.labels.show}`} onPress={() => setOpen((value) => !value)}
    style={props.lead ? { flexShrink: 0, marginLeft: 'auto' } : { alignSelf: 'flex-end' }} />;
  return <View style={{ gap: HAPPIER_DATA_METRICS.blockGapPx }}>
    {/* Once the line has no room for the key's words beside it, the toggle takes the next line. */}
    {props.lead ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: HAPPIER_DATA_METRICS.blockGapPx }}>
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: KEY_ROOM_PX * text.drawn.scale, minWidth: 0 }}>{props.lead}</View>
      {toggle}
    </View> : toggle}
    {open ? values : null}
  </View>;
}

/** The body's column: chart, key, caption and values share one rhythm. */
export function UsageChartColumn(props: Readonly<{ children: ReactNode; testID?: string; onLayout?: (event: HappierLayoutChangeEvent) => void; minHeight?: number }>) {
  return <View testID={props.testID} onLayout={props.onLayout} style={{ gap: HAPPIER_DATA_METRICS.blockGapPx, minWidth: 0, minHeight: props.minHeight }}>
    {props.children}
  </View>;
}
