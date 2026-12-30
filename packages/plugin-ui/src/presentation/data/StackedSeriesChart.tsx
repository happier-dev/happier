import { Fragment, createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Animated, Easing, Platform, StyleSheet, View, type ViewStyle } from 'react-native';
import { Circle, ClipPath, Defs, G, Line, LinearGradient, Path, Pattern, Rect, Stop } from 'react-native-svg';

import { HappierDecorativeSvg as Svg } from '../content/DecorativeSvg.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { useOptionalHappierUiAccessibility, useOptionalHappierUiLocalization, useOptionalHappierUiPalette } from '../../environment/context.js';
import { useHappierNativeMinimumInteractiveTargetSize } from '../../environment/interactiveTarget.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { HAPPIER_FOCUS_RING_DELEGATED_STYLE as POINT_RING_CONTROL, isHappierFocusVisible } from '../interaction/focusVisible.js';
import type { HappierHitReach } from '../../environment/interactiveTarget.js';
import { HAPPIER_MOTION_V1 } from '../interaction/motion.js';
import type { HappierFocusable, HappierLayoutChangeEvent, HappierPortableStyle } from '../portableTypes.js';
import { readHappierVisibleLayoutWidth } from '../layout/pageMetrics.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_DATA_METRICS, useHappierDataTextStyles } from './dataText.js';
import { HappierDataTable } from './DataRows.js';
import { HappierScrollArea } from '../layout/Layout.js';
import { ChartDatum, resolveChartColumnKey, useChartInteractionAvailable, type ChartControlOptions, type ChartDatumControl } from './ChartDatum.js';
import { SeriesHistoryDatum } from './SeriesHistoryDatum.js';
import { buildHappierSeriesPath, describeHappierSeriesBucket, describeHappierSeriesCoordinate, formatHappierDataValue, resolveHappierSeriesGeometry, resolveHappierSeriesRampColor, resolveHappierSeriesRampStep, type HappierSeries, type HappierSeriesBucket } from './dataModel.js';
import { HappierDataValuesMenuContext, HappierDataValuesToggle } from './ValuesToggle.js';
import { HappierSkeletonBlock } from '../feedback/Skeleton.js';

/** A line-chart fill between caller-produced bounds; it adds no values or forecast semantics. */
export type StackedSeriesBand = Readonly<{
  id: string;
  lowerSeriesId: string;
  upperSeriesId: string;
  color?: string;
  opacity?: number;
}>;

export type StackedSeriesChartProps = Readonly<{
  theme: HappierUiTheme;
  label: string;
  series: readonly HappierSeries[];
  variant: 'bar' | 'line' | 'area';
  size: 'inline' | 'tile' | 'full';
  /** The plot's own height; the axis, legend and Details lines stand under it. */
  viewportHeight?: number;
  /**
   * The room for the whole chart (a card's body): the plot takes what those lines leave. Open, the exact values take
   * the plot's and the legend's place in the same room and scroll inside it.
   */
  fitHeight?: number;
  width?: number;
  /**
   * The series' first read is still in flight: the chart keeps its own frame (the plot at its height, the axis line
   * and the Details toggle's room) with the quiet loading fill in the plot, so the read lands without moving anything.
   */
  pending?: boolean;
  /** Share geometry only; exact values always retain the caller's original numbers. */
  normalized?: boolean;
  /** Fit a micro-line to its observed range, as the incumbent sparkline does. */
  fitLine?: boolean;
  strokeWidth?: number;
  plotInset?: number;
  scaleGutter?: number;
  /** `leading`: the `scaleTicks` read from a gutter before the plot. The room after it is then `plotEndRoom`, and the grid runs on through it. */
  scaleSide?: 'trailing' | 'leading';
  plotEndRoom?: number;
  scaleTicks?: readonly Readonly<{ value: number; label: string }>[];
  minimumMaximum?: number;
  /** A fixed value scale for line and area forms; it must hold every value drawn (a labelled zoom, a mirrored rate scale). */
  domain?: Readonly<{ min: number; max: number }>;
  /** Line appearance only. Missing, non-finite or inverted bounds break the fill; isolated points have no area. */
  bands?: readonly StackedSeriesBand[];
  /** Incumbent host ink consumes the already-built path, not another scale or renderer. */
  renderLinePath?: (path: string, ink: Readonly<{ width: number; height: number; color: string; strokeWidth: number; reducedMotion: boolean }>) => ReactNode;
  renderInk?: (visual: ReactNode, reducedMotion: boolean) => ReactNode;
  showAxis?: boolean;
  showLegend?: boolean;
  showGrid?: boolean;
  showScaleValues?: boolean;
  showReadout?: boolean;
  summary?: string;
  valuesLabel?: string;
  valuesCollapseLabel?: string;
  /** Name of the x-coordinate in exact values, such as Day or Time. */
  valuesCoordinateLabel?: string;
  /** Controlled exact-values disclosure; omit to retain the chart's initially collapsed state. */
  valuesExpanded?: boolean;
  /** Requests the next disclosure state; controlled callers supply the updated valuesExpanded prop. */
  onValuesExpandedChange?: (expanded: boolean) => void;
  reducedMotion?: boolean;
  /** One linear step on a received sample; the host supplies cadence and visibility, never a chart timer. */
  liveMotion?: Readonly<{ sampleKey: string | number; stepPx: number; durationMs: number; active?: boolean }>;
  /** The host's existing entrance-once and spring grammar; absent means static. */
  barMotion?: Readonly<{
    /** Existing host slot morphs may opt in; semantic bucket identity is the default. */
    identity?: 'bucket' | 'slot';
    entrance?: Readonly<{ durationMs: number; delaysMs?: readonly number[] }>;
    change?: Readonly<{ stiffness: number; damping: number; mass: number }>;
  }>;
  barWidth?: number;
  /** A column never grows past this, however few buckets share the plot; it stays centred in its slot. Defaults to the data metric outside inline charts. */
  barMaxWidth?: number;
  barSlotWidth?: number;
  barLeadingInset?: number;
  barGap?: number;
  barMinHeight?: number;
  barTrackColor?: string;
  /** Which bar a single series singles out at full ink; `none` draws the series in one ink (no "now" to point at). */
  barEmphasis?: 'last' | 'maximum' | 'none';
  /** Show the same bar geometry as a skyline, with one calendar bucket at full ink. */
  barDotColumns?: Readonly<{ currentBucketId: string | null }>;
  showPointLabels?: boolean;
  showPeakValue?: boolean;
  /** When supplied, only these bucket IDs can receive the peak label. An empty list hides the label. */
  peakEligibleBucketIds?: readonly string[];
  /** Every tick sits at a bucket: a `{ label, bucket }` tick at that bucket ("6 AM" under the 6 AM bar; on a line or area, at
   * the bucket's own x). Plain strings are spread over the buckets in order, the first on the first bucket and the last on the
   * last, so a label is never set between buckets. Absent, the first and last bucket name the plot's two ends. */
  axisTicks?: readonly (string | Readonly<{ label: string; bucket: number }>)[];
  /**
   * Labelled points on a line (lab p2burn B1: "64% now", "~97% at reset"): a dot on that series at that bucket with its
   * label beside it, inside the plot. The chart says the reading where it is drawn instead of in a caption under it.
   * A mark whose series or bucket is absent draws nothing. Line form only.
   */
  marks?: readonly Readonly<{ seriesId: string; bucketId: string; label: string; hollow?: boolean;
    /** A run-out (lab p2burn B2): the dot and label take the failed ink and a drop line marks the time on the axis. */
    tone?: 'danger' }>[];
  /** One labelled reference level (a typical day): a quiet dotted rule, never a series of its own. */
  reference?: Readonly<{ value: number; label: string }>;
  /** Quiet background for caller-selected semantic bar slots (for example, weekends). */
  bucketShading?: readonly Readonly<{ bucketId: string; color?: string; opacity?: number }>[];
  /** Caller-produced comparison outlines on the observed bar scale, not observations or forecasts.
   * Missing buckets and non-finite, inverted or out-of-scale bounds have no outline. */
  barRanges?: readonly Readonly<{ bucketId: string; lower: number; upper: number; label: string }>[];
  /** Tones only the ink above this level, in the same observed scale as the series. */
  threshold?: Readonly<{ value: number; label: string; tone: 'warning' | 'error' }>;
  /** The caller supplies negative values below zero; labels retain their absolute magnitudes. */
  mirrored?: boolean;
  showAnnotations?: boolean;
  /** A series' own identity mark for the legend, keyed by series id; it follows the colour swatch. */
  leads?: Readonly<Record<string, ReactNode>>;
  /** Callers supply localized unavailable wording. */
  unknownLabel?: string;
  /** Names the hatch in the bar chart legend. */
  gapLabel?: string;
  /** Unobserved bucket IDs. Bars and stacked areas hatch all-null buckets by default. */
  gapBucketIds?: readonly string[];
  /** Bar bucket IDs whose figure is incomplete (an at-least reading): their segments carry the paper hatch (lab d2top "Partial"). */
  partialBucketIds?: readonly string[];
  /** Names the partial hatch in the bar chart legend. */
  partialLabel?: string;
  valueFormatter?: (value: number) => string;
  /**
   * True uses `valueFormatter` in accessible names. A function formats names, tooltips and Exact values
   * at a precision independent of the plot scale.
   */
  formattedReadings?: boolean | ((value: number) => string);
  /** The caller's reading of a numeric x (a time bucket as its date) for exact values and Details. */
  coordinateFormatter?: (x: number) => string;
  onSelect?: (bucketId: string) => void;
  /**
   * A picture, not a reading: the caller states the values (a row's sparkline beside its figure). The chart draws its ink
   * only, with no per-bucket hit layer, selection, readout or accessible name, and is hidden from assistive technology.
   */
  decorative?: boolean;
  /** Host overlay adapter; the chart retains selection and exact values. */
  renderBucket?: (bucket: HappierSeriesBucket, visual: ReactNode, select: () => void, renderControl: ChartDatumControl) => ReactNode;
  /** Incumbent horizontal frame adapter, without another scrolling owner. */
  renderFrame?: (visual: ReactNode) => ReactNode;
  /**
   * Host lens over the plot's exact rectangle. It receives the chart's own bucket positions, so a
   * host crosshair never repeats the scale; exact values and keyboard selection stay with the chart.
   */
  renderPlotOverlay?: (plot: StackedSeriesPlot) => ReactNode;
  /** Choosing a legend entry (a drill into that series). Absent means the legend is a plain key. */
  onSeriesPress?: (seriesId: string) => void;
  /** Callers supply the localized name of that choice; `null` leaves that entry a plain key. */
  seriesPressLabel?: (series: HappierSeries, selected: boolean) => string | null;
  selectedSeriesIds?: readonly string[];
  testID?: string;
}>;

/** The plot rectangle and where each bucket sits on it (a column's middle, or a line's point). */
export type StackedSeriesPlot = Readonly<{
  width: number;
  height: number;
  buckets: readonly HappierSeriesBucket[];
  /** One x per bucket, in the plot's own coordinates. */
  centers: readonly number[];
  /** Each series' drawn colour, by series index, so a lens keys rows with the ink on the plot. */
  seriesColors: readonly string[];
  /** The chart's own value reading (caller units and precision). */
  format: (value: number) => string;
  /** The chart's selected bucket (keyboard focus or a press), where a lens reads without a pointer. */
  selectedBucketId: string | null;
  /** The values the plot shows and where each stands on it, so an overlay never repeats the scale. */
  scale: Readonly<{ min: number; max: number; yAt: (value: number) => number }>;
  rightScale?: Readonly<{ min: number; max: number; yAt: (value: number) => number }>;
}>;

/** A light hatch (lab kitstates "Partial"): it marks a span without outweighing the fill it sits on (80B M1). */
function HatchPattern(props: Readonly<{ id: string; color: string }>) {
  return <Pattern id={props.id} width={6} height={6} patternUnits="userSpaceOnUse">
    <Path d="M-1 1 L1 -1 M0 6 L6 0 M5 7 L7 5" stroke={props.color} strokeWidth={1} strokeOpacity={0.4} />
  </Pattern>;
}

function HatchSwatch(props: Readonly<{ ink: string; style?: HappierPortableStyle }>) {
  const id = `hatch-${useId().replace(/:/gu, '')}`;
  return <Svg width="100%" height="100%" style={props.style}><Defs><HatchPattern id={id} color={props.ink} /></Defs>
    <Rect width="100%" height="100%" fill={`url(#${id})`} /></Svg>;
}

/** A column narrower than a compact peak figure ("12.4M") cannot centre it without cutting it at the plot's edge. */
const PEAK_LABEL_SLOT_PX = 44;

const barOutline = { borderWidth: HAPPIER_DATA_METRICS.barSeamPx, borderStyle: 'dashed' as const };
const insetBar = { width: '70%', left: '15%' } satisfies ViewStyle;

type SeriesBarProps = Readonly<{ top: number; height: number; color: string; opacity: number; outline: boolean; inset: boolean; fillPattern?: 'hatch'; patternInk: string;
  motion: StackedSeriesChartProps['barMotion']; reducedMotion: boolean; testID?: string }>;
type BarChange = NonNullable<NonNullable<StackedSeriesChartProps['barMotion']>['change']>;

/** A segment that already has a height follows its value changes with the host spring; it never starts from zero. */
function SeriesBar(props: SeriesBarProps) {
  const change = props.reducedMotion ? undefined : props.motion?.change;
  const previous = useRef({ height: props.height, animated: change !== undefined });
  const animateOnMount = change !== undefined && previous.current.animated === false && previous.current.height !== props.height;
  const initialHeight = previous.current.height;
  previous.current = { height: props.height, animated: change !== undefined };
  return change ? <AnimatedSeriesBar {...props} change={change} initialHeight={initialHeight} animateOnMount={animateOnMount} />
    : <StaticSeriesBar {...props} />;
}

function seriesBarPaint(props: SeriesBarProps): { base: ViewStyle; ink?: ReactNode } {
  const full: ViewStyle = { position: 'absolute', width: '100%', opacity: props.opacity };
  if (props.outline) {
    return { base: { ...full, ...barOutline, borderColor: props.color, backgroundColor: 'transparent' } };
  }
  const fill = { backgroundColor: props.color };
  const hatch = props.fillPattern === 'hatch'
    ? <HatchSwatch ink={props.patternInk} style={props.inset ? { position: 'absolute', top: 0, left: 0 } : undefined} />
    : null;
  if (props.inset && hatch) {
    // The fill leaves room for the previous outline. The paper hatch still spans the whole column.
    return { base: full, ink: <><View style={{ ...insetBar, ...fill, position: 'absolute', top: 0, bottom: 0 }} />{hatch}</> };
  }
  return { base: { ...full, ...fill, ...(props.inset ? insetBar : null) }, ink: hatch };
}

function StaticSeriesBar(props: SeriesBarProps) {
  const { base, ink } = seriesBarPaint(props);
  return <View testID={props.testID} style={{ ...base, top: props.top, height: props.height }}>{ink}</View>;
}

function AnimatedSeriesBar(props: SeriesBarProps & Readonly<{ change: BarChange; initialHeight: number; animateOnMount: boolean }>) {
  const [animatedHeight] = useState(() => new Animated.Value(props.initialHeight));
  const mounted = useRef(false);
  const webBar = useRef<ComponentRef<typeof View>>(null);
  const paintedHeight = useRef(props.initialHeight);
  const bottomEdge = props.top + props.height;
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return;
    // Like StepDots, the browser paints the same JS driver values on the host without rendering React per frame.
    const node = webBar.current as unknown as HTMLElement | null;
    if (!node) return;
    const paint = (height: number) => {
      paintedHeight.current = height;
      node.style.height = `${height}px`;
      node.style.top = `${bottomEdge - height}px`;
    };
    paint(paintedHeight.current);
    const listener = animatedHeight.addListener(({ value }) => paint(value));
    return () => animatedHeight.removeListener(listener);
  }, [animatedHeight, bottomEdge]);
  useEffect(() => {
    const first = !mounted.current;
    mounted.current = true;
    // The value already holds the initial height. Publishing it again wakes the web driver.
    if (first && !props.animateOnMount) return;
    const animation = Animated.spring(animatedHeight, { toValue: props.height, ...props.change, useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [animatedHeight, props.animateOnMount, props.change, props.height]);
  const { base, ink } = seriesBarPaint(props);
  if (Platform.OS === 'web') {
    return <View ref={webBar} testID={props.testID} style={{ ...base, top: bottomEdge - paintedHeight.current, height: paintedHeight.current }}>{ink}</View>;
  }
  return <Animated.View testID={props.testID} style={{ ...base, top: Animated.subtract(bottomEdge, animatedHeight), height: animatedHeight }}>{ink}</Animated.View>;
}

type WebRiseStyle = ViewStyle & {
  animationKeyframes?: ReadonlyArray<Record<string, { transform: ReadonlyArray<{ translateY: string }> }>>;
  animationDuration?: string;
  animationDelay?: string;
  animationFillMode?: string;
  animationTimingFunction?: string;
};

// react-native-web compiles keyframes only from a created style sheet, never from an inline style object.
const riseStyles = StyleSheet.create({
  fromAxis: { animationKeyframes: [{ '0%': { transform: [{ translateY: '100%' }] }, '100%': { transform: [{ translateY: '0%' }] } }] } as WebRiseStyle,
});

/**
 * A column grows as one unit: the whole stack rises from the axis inside the column's clip, so no segment
 * is ever drawn at a height of its own while its neighbours wait. On the web the browser runs the keyframes
 * (they start with the element and survive a busy JS thread); on a native host the native driver does.
 * Only a column that mounts decides to rise; a stack that already has its height never replays it.
 */
function StackRise(props: Readonly<{ rise: Readonly<{ durationMs: number; delayMs: number }> | null; height: number; testID?: string; children: ReactNode }>) {
  const rise = useRef(props.rise).current;
  if (!rise) {
    const fill = { position: 'absolute' as const, left: 0, right: 0, top: 0, bottom: 0 };
    return <View testID={props.testID} style={fill}>{props.children}</View>;
  }
  if (Platform.OS === 'web') {
    const fill = { position: 'absolute' as const, left: 0, right: 0, top: 0, bottom: 0 };
    const timing: WebRiseStyle = { ...fill, animationDuration: `${rise.durationMs}ms`, animationDelay: `${rise.delayMs}ms`,
      animationFillMode: 'backwards', animationTimingFunction: HAPPIER_MOTION_V1.standardEasingCss };
    return <View testID={props.testID} style={[riseStyles.fromAxis, timing]}>{props.children}</View>;
  }
  return <NativeStackRise {...props} rise={rise} />;
}

function NativeStackRise(props: Readonly<{ rise: Readonly<{ durationMs: number; delayMs: number }>; height: number; testID?: string; children: ReactNode }>) {
  const [lift] = useState(() => new Animated.Value(props.height));
  useEffect(() => {
    const animation = Animated.timing(lift, { toValue: 0, duration: props.rise.durationMs, delay: props.rise.delayMs,
      easing: Easing.bezier(...HAPPIER_MOTION_V1.standardBezier), useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [lift, props.rise]);
  const fill = { position: 'absolute' as const, left: 0, right: 0, top: 0, bottom: 0 };
  return <Animated.View testID={props.testID} style={[fill, { transform: [{ translateY: lift }] }]}>{props.children}</Animated.View>;
}

type LiveInkProps = Readonly<{ motion: NonNullable<StackedSeriesChartProps['liveMotion']>; reducedMotion: boolean; width: number; height: number; testID?: string; children: ReactNode; endpoints: ReactNode }>;

function LiveInk(props: LiveInkProps) {
  if (props.reducedMotion || props.motion.active === false) return <StaticLiveInk {...props} />;
  return <AnimatedLiveInk {...props} />;
}

function StaticLiveInk(props: Readonly<{ width: number; height: number; testID?: string; children: ReactNode; endpoints: ReactNode }>) {
  return <View style={{ width: props.width, height: props.height, overflow: 'hidden' }}>
    <View testID={props.testID} style={{ transform: [{ translateX: 0 }] }}>{props.children}</View>
    {props.endpoints}
  </View>;
}

function AnimatedLiveInk(props: Readonly<{ motion: NonNullable<StackedSeriesChartProps['liveMotion']>; width: number; height: number; testID?: string; children: ReactNode; endpoints: ReactNode }>) {
  const [liveOffset] = useState(() => new Animated.Value(0));
  const liveInk = useRef<View | null>(null);
  const priorLive = useRef({ sampleKey: props.motion.sampleKey, active: props.motion.active !== false });
  useLayoutEffect(() => {
    const previous = priorLive.current;
    const active = props.motion.active !== false;
    priorLive.current = { sampleKey: props.motion.sampleKey, active };
    if (Platform.OS !== 'web') {
      liveOffset.stopAnimation();
      liveOffset.setValue(0);
    }
    if (!active || !previous.active || previous.sampleKey === undefined || previous.sampleKey === props.motion.sampleKey) return;
    if (Platform.OS === 'web') {
      const element = liveInk.current as (View & { animate?: Element['animate'] }) | null;
      const animation = element?.animate?.([{ transform: `translateX(${props.motion.stepPx}px)` }, { transform: 'translateX(0px)' }],
        { duration: props.motion.durationMs, easing: 'linear' });
      return () => animation?.cancel();
    }
    liveOffset.setValue(props.motion.stepPx);
    const animation = Animated.timing(liveOffset, { toValue: 0, duration: props.motion.durationMs, easing: Easing.linear, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [liveOffset, props.motion.active, props.motion.durationMs, props.motion.sampleKey, props.motion.stepPx]);
  return <View style={{ width: props.width, height: props.height, overflow: 'hidden' }}>
    <Animated.View ref={liveInk} testID={props.testID} style={{ transform: [{ translateX: Platform.OS === 'web' ? 0 : liveOffset }] }}>
      {props.children}
    </Animated.View>
    {props.endpoints}
  </View>;
}

type AxisTick = Readonly<{ label: string; bucket: number }>;

/** Round mantissas for a scale step: the step is the largest of these × a power of ten that is at most half the top. */
const ROUND_SCALE_MANTISSAS = [8, 7.5, 6, 5, 4, 3, 2.5, 2, 1.5, 1] as const;
function roundScaleStep(max: number): number {
  const half = max / 2;
  const power = 10 ** Math.floor(Math.log10(half));
  // A step that is exactly half the top (a top of 100) stays whole despite floating-point division.
  const mantissa = ROUND_SCALE_MANTISSAS.find(candidate => candidate * power <= half * (1 + 1e-9)) ?? 1;
  return mantissa * power;
}

/** The one tick rule: every axis label belongs to a bucket, and the plot places it there. */
function resolveAxisTicks(ticks: StackedSeriesChartProps['axisTicks'], buckets: readonly HappierSeriesBucket[],
  plotOrder: readonly Readonly<{ index: number }>[], pointLabels: boolean): readonly AxisTick[] {
  const last = buckets.length - 1;
  if (last < 0) return [];
  if (ticks) {
    return ticks.flatMap((tick, index): AxisTick[] => {
      if (typeof tick === 'string') return [{ label: tick, bucket: plotOrder[ticks.length === 1 ? 0 : Math.round(index * last / (ticks.length - 1))]!.index }];
      return Number.isInteger(tick.bucket) && tick.bucket >= 0 && tick.bucket <= last ? [tick] : [];
    });
  }
  const points = pointLabels || last === 0 ? plotOrder : [plotOrder[0]!, plotOrder[last]!];
  return points.map(({ index }) => ({ label: buckets[index]!.label, bucket: index }));
}

/** A caption label's drawn width: a proportional Latin glyph takes about 0.55 em, a CJK one its whole em. */
function axisLabelWidth(label: string, fontSize: number): number {
  return [...label].reduce((width, glyph) => width + (glyph >= '\u2e80' ? 1 : 0.55), 0) * fontSize;
}

/** Labels that would touch lose the inner one: the axis keeps its last tick, then its first, then what fits between. */
function dropTouchingTicks(ticks: readonly AxisTick[], spanOf: (tick: AxisTick) => readonly [start: number, end: number]): readonly AxisTick[] {
  const kept: Readonly<{ tick: AxisTick; span: readonly [number, number] }>[] = [];
  for (const tick of [...ticks.slice(-1), ...ticks.slice(0, -1)]) {
    const span = spanOf(tick);
    if (kept.every(other => span[1] < other.span[0] || span[0] > other.span[1])) kept.push({ tick, span });
  }
  return ticks.filter(tick => kept.some(entry => entry.tick === tick));
}

/** Reach past a tick's own column or point on each side so a centred label never wraps or clips. */
const AXIS_TICK_REACH_PX = 40;

/** Finite series renderer. All variants share bucket identity, scale, interaction and exact facts. */
/** A fragment of fewer consecutive samples than this (cut off by gaps) is drawn as a line only: an area under 2 or 3 points is a hard-edged sliver. A chart that is itself that short keeps its area. */
const MIN_AREA_RUN_SAMPLES = 4;

/** A host can supply the last exact reading, whether or not its mark is drawn. */
/** The gap under each annotation line above the plot ("9P · Busiest"); a first read holding that line holds it too. */
export const HAPPIER_SERIES_ANNOTATION_GAP_PX = 6;

export const HappierSeriesTrailingReadingContext = createContext<readonly HappierSeries[] | null>(null);

export function StackedSeriesChart(props: StackedSeriesChartProps) {
  const trailingSeries = useContext(HappierSeriesTrailingReadingContext);
  const interactive = useChartInteractionAvailable();
  const defaultDatum = interactive && !props.renderBucket && !props.renderPlotOverlay;
  const patternId = `chart-hatch-${useId().replace(/:/gu, '')}`;
  const thresholdId = `chart-threshold-${useId().replace(/:/gu, '')}`;
  const fadeId = `chart-fade-${useId().replace(/:/gu, '')}`;
  const text = useHappierDataTextStyles(props.theme);
  const palette = useOptionalHappierUiPalette(props.theme);
  const [measuredWidth, setWidth] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [uncontrolledValuesExpanded, setUncontrolledValuesExpanded] = useState(false);
  const valuesExpanded = props.valuesExpanded ?? uncontrolledValuesExpanded;
  const accessibility = useOptionalHappierUiAccessibility();
  const localization = useOptionalHappierUiLocalization();
  const nativeTarget = useHappierNativeMinimumInteractiveTargetSize();
  const reducedMotion = accessibility?.reducedMotion === true || (props.reducedMotion ?? accessibility?.reducedMotion ?? true);
  const controls = useRef(new Map<string, HappierFocusable>());
  const historyControlRef = useRef<HappierFocusable | null>(null);
  const plotHasFocus = useRef(false);
  const ringsPoint = props.variant === 'line';
  const [ringedId, setRingedId] = useState<string | null>(null);
  // Marks created after the first commit are joining a chart the viewer is already reading.
  const drawn = useRef(false);
  useEffect(() => { drawn.current = true; }, []);
  const width = props.width ?? measuredWidth;
  const inline = props.size === 'inline';
  // Full charts always offer their exact table, including declarative and N=1 adapters.
  // Reuse the host-reserved Details label; callers can supply their own localized wording.
  const valuesLabel = props.valuesLabel ?? (props.size === 'full'
    ? localization?.translate('happier.plugin-ui.state.details', 'Details') ?? 'Details' : undefined);
  // Expanded, the toggle says what it now does; a caller that names the open label names the closed one too.
  const collapseLabel = props.valuesCollapseLabel ?? (props.valuesLabel === undefined
    ? localization?.translate('happier.plugin-ui.state.collapseDetails', 'Collapse') ?? 'Collapse' : props.valuesLabel);
  const showAxis = props.showAxis ?? !inline;
  const showLegend = props.showLegend ?? (!inline && props.series.length > 1);
  // The values toggle is quiet meta: at the legend's trailing end when there is one, else on its own line
  // at the same trailing edge. On the leading edge it sat under the first axis label and read as one more.
  const valuesFillRoom = valuesExpanded && props.fitHeight !== undefined;
  const toggleInLegend = showLegend && !props.summary && !valuesFillRoom;
  const valuesToggle = valuesLabel ? <HappierDataValuesToggle theme={props.theme}
    testID={props.testID ? `${props.testID}-values-toggle` : undefined}
    label={valuesExpanded ? collapseLabel : valuesLabel} expanded={valuesExpanded} onPress={() => {
      const expanded = !valuesExpanded;
      if (props.valuesExpanded === undefined) setUncontrolledValuesExpanded(expanded);
      props.onValuesExpandedChange?.(expanded);
    }}
    style={toggleInLegend ? { marginLeft: 'auto' } : { alignSelf: 'flex-end', marginTop: HAPPIER_DATA_METRICS.blockGapPx }} /> : null;
  // The gutter is the room beside the plot for its scale's words, so it grows with them.
  const scaleGutter = (props.scaleGutter ?? 0) * text.drawn.scale;
  const tickReach = AXIS_TICK_REACH_PX * text.drawn.scale;
  const scaleLabelLine = text.drawn.caption.lineHeight;
  // Stacked areas part on a thin paper seam (lab kitcharts "1.6px paper gap"), never a darker outline.
  const stroke = props.strokeWidth ?? (props.variant === 'area' ? (props.series.length > 1 ? HAPPIER_DATA_METRICS.areaSeamPx : 0) : HAPPIER_DATA_METRICS.lineStrokePx);
  const inset = props.variant === 'bar' ? 0 : props.plotInset ?? stroke / 2;
  // A labelled line keeps one label line above its maximum (lab p2burn: the limit sits under the top, its marks above it),
  // so a mark on the maximum labels above its dot like every other mark instead of under the line, where the projection
  // and the lower pace ran through it (D308-2). The chart's own height is unchanged.
  const markHeadroom = props.variant === 'line' && props.marks?.length
    ? (text.drawn.captionStrong.lineHeight) + 6 : 0;
  const plotTop = inset + markHeadroom;
  // The maximum tick can sit on the plot edge. Reserve the label's upper half within the chart's height.
  const scaleInset = !props.showPeakValue && (props.showScaleValues || props.scaleTicks?.length)
    ? Math.max(0, scaleLabelLine / 2 - plotTop) : 0;
  const valuesLent = useContext(HappierDataValuesMenuContext) !== null;
  const axisTop = props.showPeakValue && props.showPointLabels ? 16 : HAPPIER_DATA_METRICS.axisGapPx;
  const toggleLinePx = valuesToggle && !toggleInLegend && !valuesLent ? HAPPIER_DATA_METRICS.blockGapPx + scaleLabelLine : 0;
  const linesUnderPlot = (showAxis ? axisTop + scaleLabelLine : 0) + (showLegend ? HAPPIER_DATA_METRICS.blockGapPx + scaleLabelLine : 0)
    + toggleLinePx;
  const plotHeight = props.fitHeight === undefined ? props.viewportHeight : props.fitHeight - linesUnderPlot;
  const height = Math.max(1, (plotHeight ?? (inline ? 16 : props.size === 'tile' ? 64 : 150)) - scaleInset);
  const topInset = props.showPeakValue ? 32 * text.drawn.scale : scaleInset;
  // A second unit's scale takes the trailing gutter; the primary scale then reads from a leading gutter of the same
  // width, so its numbers stand beside the plot rather than under the series they measure.
  const hasRightAxis = props.series.some(entry => entry.axis === 'right');
  const rightOnly = hasRightAxis && props.series.every(entry => entry.axis === 'right');
  const scaleLeads = props.scaleSide === 'leading';
  const leadingGutter = scaleLeads || (props.showScaleValues && !props.pending && hasRightAxis && !rightOnly) ? scaleGutter : 0;
  const trailingGutter = scaleLeads ? props.plotEndRoom ?? 0 : scaleGutter;
  const plotWidth = Math.max(0, width - trailingGutter - leadingGutter);
  const geometry = useMemo(() => resolveHappierSeriesGeometry(props.series, {
    width: plotWidth, height: Math.max(1, height - inset * 2 - markHeadroom), variant: props.variant,
    normalized: props.normalized, fitLine: props.fitLine, minimumMaximum: props.minimumMaximum, domain: props.domain,
  }), [props.series, plotWidth, height, inset, markHeadroom, props.variant, props.normalized, props.fitLine, props.minimumMaximum, props.domain]);
  const trailingReading = useMemo(() => trailingSeries
    ? resolveHappierSeriesGeometry(trailingSeries, { width: 0, height: 0, variant: props.variant }).buckets[0]
    : undefined, [trailingSeries, props.variant]);
  // Sparse series keep their authored sample alignment for ink. Reading order follows the shared hit geometry.
  const plotBuckets = useMemo(() => geometry.plotOrder.map(({ index }) => geometry.buckets[index]!), [geometry]);
  const readingBuckets = useMemo(() => {
    if (!trailingReading) return plotBuckets;
    const preceding = plotBuckets.at(-1)?.id === trailingReading.id ? plotBuckets.slice(0, -1) : plotBuckets;
    return [...preceding, trailingReading];
  }, [plotBuckets, trailingReading]);
  // A subpixel hit target cannot identify an exact sample by pointer. Keep the complete path and
  // geometry, but use one physical plot control with exact traversal. Native inline charts retain
  // their complete accessible image instead. This also avoids mounting all targets before layout.
  const nativeInline = !props.renderBucket && inline && nativeTarget !== undefined;
  const denseLine = props.variant !== 'bar' && !props.renderBucket
    && !props.showPointLabels && !props.showPeakValue && geometry.buckets.some((_, index) => geometry.hitRangeAt(index).width < 1);
  const previousDenseLine = useRef(denseLine);
  useEffect(() => {
    const changed = previousDenseLine.current !== denseLine;
    previousDenseLine.current = denseLine;
    if (!changed || !plotHasFocus.current) return;
    const target = denseLine ? historyControlRef.current : controls.current.get(selectedId ?? plotBuckets[0]?.id ?? '');
    target?.focus();
  }, [denseLine, selectedId, plotBuckets]);
  const unknown = props.unknownLabel ?? formatHappierDataValue(null, text.locale);
  const gapBucketIds = props.gapBucketIds && new Set(props.gapBucketIds);
  const showsGap = (bucket: HappierSeriesBucket) =>
    gapBucketIds?.has(bucket.id) ?? bucket.values.every(entry => entry.value === null);
  // Bars and stacked areas mark a not-recorded bucket on the baseline with the hatch, and the key names it (78 N10).
  let nonOverlaySeriesCount = 0;
  const seriesIndexById = new Map<string, number>();
  for (let i = 0; i < props.series.length; i += 1) {
    const entry = props.series[i]!;
    if (!entry.overlay) nonOverlaySeriesCount += 1;
    if (!seriesIndexById.has(entry.id)) seriesIndexById.set(entry.id, i);
  }
  const hasMultipleNonOverlaySeries = nonOverlaySeriesCount > 1;
  const hasBarOverlay = props.variant === 'bar' && nonOverlaySeriesCount < props.series.length;
  const bucketIndexById = new Map<string, number>();
  for (let i = 0; i < geometry.buckets.length; i += 1) {
    const bucket = geometry.buckets[i]!;
    if (!bucketIndexById.has(bucket.id)) bucketIndexById.set(bucket.id, i);
  }
  const marksGaps = props.variant === 'bar' || (props.variant === 'area' && (hasMultipleNonOverlaySeries || !!gapBucketIds));
  const gapKey = props.gapLabel && marksGaps && geometry.buckets.some(showsGap) ? props.gapLabel : null;
  const partialBuckets = props.variant === 'bar' && props.partialBucketIds?.length ? new Set(props.partialBucketIds) : undefined;
  const partialKey = props.partialLabel && partialBuckets
    && geometry.buckets.some(bucket => partialBuckets.has(bucket.id) && bucket.values.some(entry => entry.value !== null)) ? props.partialLabel : null;
  const magnitude = (value: number) => props.mirrored ? Math.abs(value) : value;
  const format = (value: number) => props.valueFormatter ? props.valueFormatter(magnitude(value)) : formatHappierDataValue(magnitude(value), text.locale);
  const exactFormat = typeof props.formattedReadings === 'function' ? props.formattedReadings : undefined;
  const reading = { formatCoordinate: props.coordinateFormatter, locale: text.locale,
    formatValue: exactFormat ?? (props.formattedReadings ? props.valueFormatter : undefined) };
  const describe = (bucket: HappierSeriesBucket) => describeHappierSeriesBucket(props.mirrored
    ? { ...bucket, values: bucket.values.map((entry) => ({ ...entry, value: entry.value === null ? null : magnitude(entry.value) })) } : bucket, unknown, reading);
  const selected = selectedId !== null ? geometry.buckets[bucketIndexById.get(selectedId) ?? -1] ?? null : null;
  const select = (id: string) => { setSelectedId(id); props.onSelect?.(id); };
  // A series without its own colour takes the accent's ordered ramp, spread so several read apart.
  // Unnamed series take the host's data accent (Usage's signature accent) and its ramp, the one palette data
  // marks share across Happier and plugins; the action accent is ink and read as disabled or redacted.
  const seriesAccent = props.theme.colors.dataAccent ?? props.theme.colors.accent;
  const color = (index: number) => props.series[index]?.color
    ?? resolveHappierSeriesRampColor(seriesAccent, props.theme.colors.surface, resolveHappierSeriesRampStep(index, props.series.length));
  // A live or dense history names its range and its newest reading in the caller's
  // units ("As of 7:35 AM: Mean 12%", past any trailing gap) and, below, its threshold. The plot control, the bucket
  // controls and the exact-values table keep every exact point; interactive plots expose a labelled group.
  const summarised = (props.liveMotion !== undefined || (denseLine && !nativeInline)) && geometry.buckets.length > 0;
  let latest: HappierSeriesBucket | null = null;
  if (summarised) {
    let index = plotBuckets.length - 1;
    while (index > 0 && plotBuckets[index]!.values.every(entry => entry.value === null)) index -= 1;
    latest = plotBuckets[index]!;
  }
  const asOf = (time: string) => (localization?.translate('happier.plugin-ui.state.asOf', 'As of {time}') ?? 'As of {time}').replace('{time}', time);
  const imageName = (bucket: HappierSeriesBucket) => {
    const first = plotBuckets[0]!;
    const last = plotBuckets[plotBuckets.length - 1]!;
    // The range reads as the plot's own two ends when the caller labels them ("24 h ago – now"): a clock reading can drop
    // the date of an end that is today and then names a day-long range as a few hours. Otherwise the buckets' own readings.
    const ends = props.axisTicks ? resolveAxisTicks(props.axisTicks, geometry.buckets, geometry.plotOrder, false) : [];
    const named = ends.length > 1 && geometry.buckets[ends[0]!.bucket] === first && geometry.buckets[ends.at(-1)!.bucket] === last
      ? `${ends[0]!.label} – ${ends[ends.length - 1]!.label}` : null;
    const range = first === last ? '' : `, ${named ?? `${describeHappierSeriesCoordinate(first, reading)} – ${describeHappierSeriesCoordinate(last, reading)}`}`;
    const values = bucket.values.map(entry => `${entry.label} ${entry.value === null ? unknown : format(entry.value)}`).join(', ');
    return `${range}; ${asOf(describeHappierSeriesCoordinate(bucket, reading))}${bucket.annotation ? ` · ${bucket.annotation}` : ''}: ${values}`;
  };
  const extraReading = trailingReading && trailingReading.id !== latest?.id ? describe(trailingReading) : '';
  const exact = props.decorative ? '' : latest ? extraReading : readingBuckets.map(describe).join('; ');
  const reference = props.reference && Number.isFinite(props.reference.value) ? props.reference : null;
  const showScaleValues = props.showScaleValues && !props.pending;
  const referenceLabelY = showScaleValues && reference && scaleGutter > 0 && geometry.buckets.length
    ? geometry.yAt(reference.value) : null;
  const scaleLabelClearance = (text.drawn.caption.lineHeight) * 1.5;
  // Only labels clear of the reference compete for a place on the scale.
  // A scale from zero reads round values at their own heights ("$15 · $30"), never the exact peak and its half
  // ("$15.31 · $30.62", 82F N8); the peak's own figure is the bar's to say.
  const roundStep = !props.mirrored && geometry.min === 0 && geometry.max > 0 ? roundScaleStep(geometry.max) : null;
  const scaleTickY = (value: number, axis?: 'right') => plotTop + geometry.yAt(value, axis);
  const automaticTicks = props.mirrored ? [geometry.max, 0, geometry.min]
    : roundStep !== null ? [0, roundStep, Math.min(geometry.max, 2 * roundStep)]
      : [geometry.min, geometry.min / 2 + geometry.max / 2, geometry.max];
  const rightScale = showScaleValues ? geometry.rightScale : undefined;
  const rightTicks = rightScale ? [rightScale.min, rightScale.min / 2 + rightScale.max / 2, rightScale.max] : [];
  const gridTicks = props.scaleTicks?.map(tick => scaleTickY(tick.value)) ?? (showScaleValues
    ? rightOnly ? rightTicks.map(value => scaleTickY(value, 'right')) : automaticTicks.map(value => scaleTickY(value))
    : [0, 0.5, 1].map(fraction => fraction * (height - 1)));
  const scaleLabels = showScaleValues && !rightOnly ? automaticTicks.map(value => {
    const y = scaleTickY(value);
    return referenceLabelY !== null && Math.abs(y - (plotTop + referenceLabelY)) < scaleLabelClearance ? null : { y, label: format(value) };
  }) : [];
  const [firstScaleLabel, , lastScaleLabel] = scaleLabels;
  const scaleLabelTop = (y: number) => topInset + y - scaleLabelLine / 2;
  // A second unit reads on the trailing edge, in its own scale; the primary scale then reads from the leading edge so
  // each number stands beside the side it measures.
  const rightScaleLabels = rightTicks.map(value => ({ y: scaleTickY(value, 'right'), label: format(value) }))
    .filter((tick, index, all) => index === 0 || tick.label !== all[0]!.label);
  const pairedScaleEnds = props.mirrored && geometry.min < 0 && geometry.max > 0;
  const shading = new Map((props.bucketShading ?? []).map(entry => [entry.bucketId, entry]));
  const barRanges = props.variant === 'bar' ? (props.barRanges ?? []).filter(range => {
    if (!(Number.isFinite(range.lower) && Number.isFinite(range.upper) && range.lower < range.upper && range.lower >= geometry.min && range.upper <= geometry.max)) return false;
    const bucketIndex = bucketIndexById.get(range.bucketId);
    if (bucketIndex === undefined) return false;
    return geometry.buckets[bucketIndex]!.values.every(entry => entry.value !== null);
  }) : [];
  const ranges = new Map(barRanges.map(range => [range.bucketId, range]));
  const threshold = props.threshold && Number.isFinite(props.threshold.value) ? props.threshold : null;
  const thresholdY = threshold ? Math.max(0, Math.min(height, plotTop + geometry.yAt(threshold.value))) : 0;
  const thresholdColor = threshold?.tone === 'error' ? props.theme.colors.danger : props.theme.colors.warning;
  // A stacked bucket's peak is its whole column, not its first series.
  const nonPrimaryBars = new Set(props.series.filter(entry => entry.overlay || entry.axis === 'right').map(entry => entry.id));
  const bucketTotal = (bucket: HappierSeriesBucket): number | null => bucket.values.some((entry) => !nonPrimaryBars.has(entry.seriesId) && entry.value !== null)
    ? bucket.values.reduce((sum, entry) => sum + (nonPrimaryBars.has(entry.seriesId) ? 0 : entry.value ?? 0), 0) : null;
  const findPeak = () => {
    let peak: { index: number; total: number } | undefined;
    for (const [index, bucket] of geometry.buckets.entries()) {
      const total = bucketTotal(bucket);
      if (total !== null && (!peak || total > peak.total)) peak = { index, total };
    }
    return peak;
  };
  const labelEligibility = props.showPeakValue && props.peakEligibleBucketIds !== undefined ? new Set(props.peakEligibleBucketIds) : undefined;
  const overallPeak = props.barEmphasis === 'maximum' || props.showPeakValue ? findPeak() : undefined;
  const labelPeak = overallPeak && (!labelEligibility || labelEligibility.has(geometry.buckets[overallPeak.index]!.id))
    ? overallPeak : undefined;
  // The peak's figure, when one stands on its bar; the scale's top never says the same figure beside it (R7).
  const peakText = props.showPeakValue && labelPeak && labelPeak.total > 0 ? format(labelPeak.total) : null;
  const barWidth = Math.max(0, plotWidth - (props.barLeadingInset ?? 0) * 2);
  const barCount = geometry.buckets.length;
  const barGaps = Math.max(0, barCount - 1);
  const preferredBarGap = props.barGap ?? HAPPIER_DATA_METRICS.barGapPx;
  // Shrink the gaps before shrinking a bucket below one layout pixel.
  const barGap = props.barSlotWidth === undefined && barGaps > 0
    ? Math.min(preferredBarGap, Math.max(0, barWidth - barCount) / barGaps)
    : preferredBarGap;
  const barSlotWidth = props.barSlotWidth ?? Math.max(0, barWidth - barGap * barGaps) / Math.max(1, barCount);
  const nativeDense = !props.renderBucket && !inline && nativeTarget !== undefined && geometry.buckets.length > 0
    && (height < nativeTarget || geometry.buckets.some((_, index) => (props.variant === 'bar' ? barSlotWidth : geometry.hitRangeAt(index).width) < nativeTarget));
  const selectByKey = (index: number, key: string) => {
    const next = resolveChartColumnKey(key, index, plotBuckets.length);
    if (next === null) return null;
    const id = plotBuckets[next]!.id;
    select(id);
    return id;
  };
  // A bucket's hit area never reaches a neighbouring bucket: bar columns split their gap, stacked
  // exact-value rows stay on their own row.
  const exactCoordinate = (bucket: HappierSeriesBucket) => {
    const coordinate = describeHappierSeriesCoordinate(bucket, reading);
    return bucket.annotation ? `${coordinate} · ${bucket.annotation}` : coordinate;
  };
  const datumOf = (bucket: HappierSeriesBucket) => ({
    label: exactCoordinate(bucket),
    value: bucket.values.map(entry => {
      if (entry.value === null) return `${entry.label}: ${unknown}`;
      if (exactFormat) return `${entry.label}: ${exactFormat(magnitude(entry.value))}`;
      const exact = formatHappierDataValue(magnitude(entry.value), text.locale);
      const visible = format(entry.value);
      return `${entry.label}: ${visible.includes(exact) ? visible : `${visible} (${exact})`}`;
    }).join(' · '),
    subtitle: props.summary || undefined,
    color: bucket.values[0]?.color ?? color(0),
  });
  const bucketControl = (bucket: HappierSeriesBucket, index: number, visual: ReactNode, style: HappierPortableStyle | undefined,
    hitReach: HappierHitReach, key: string | number = bucket.id, withDatum = false, decoration?: ReactNode) => {
    const datum = defaultDatum && withDatum;
    const exactReading = nativeDense ? datumOf(bucket) : null;
    // The tooltip wrapper sizes to its trigger, so the control needs the column's resolved height.
    const control: ChartDatumControl = ({ interaction, accessibilityLabel, testID }: ChartControlOptions = {}) => <HappierPressable
    hitReach={hitReach}
    testID={testID ?? (props.testID ? `${props.testID}-bucket-${bucket.id}` : undefined)}
    controlRef={(control) => { if (control) controls.current.set(bucket.id, control); else controls.current.delete(bucket.id); }}
    accessibilityLabel={accessibilityLabel ?? (exactReading ? `${exactReading.label}: ${exactReading.value}` : describe(bucket))}
    describedById={interaction?.describedBy} selected={selectedId === bucket.id}
    tabIndex={withDatum && props.renderBucket ? (activeIndex === index ? 0 : -1) : undefined}
    onPress={() => { select(bucket.id); interaction?.onPress(); }}
    onHoverChange={interaction?.onHoverChange}
    onFocusChange={(focused) => { plotHasFocus.current = focused; if (focused) setSelectedId(bucket.id);
      if (ringsPoint) setRingedId((current) => focused ? isHappierFocusVisible() ? bucket.id : null : current === bucket.id ? null : current);
      interaction?.onFocusChange(focused); }}
    onKeyDown={(key) => {
      const id = selectByKey(index, key);
      if (id === null) return false;
      controls.current.get(id)?.focus(); return true;
    }} style={[withDatum && (datum || props.renderBucket) ? { height } : style, ringsPoint && plotWidth > 0 && bucket.values.some(value => value.value !== null) ? POINT_RING_CONTROL : null]}>
      {props.renderBucket ? null : decoration}{visual}
    </HappierPressable>;
    if (withDatum && props.renderBucket) return <View key={key} style={style}>{decoration}{props.renderBucket(bucket, visual, () => select(bucket.id), control)}</View>;
    return datum ? <View key={key} style={style}><ChartDatum datum={datumOf(bucket)}
      testID={props.testID ? `${props.testID}-bucket-${bucket.id}-datum` : undefined} renderTrigger={interaction => control({ interaction })}>{visual}</ChartDatum></View>
      : <Fragment key={key}>{control()}</Fragment>;
  };
  const activeIndex = Math.max(0, plotBuckets.findIndex(bucket => bucket.id === selectedId));
  const activeBucket = plotBuckets[activeIndex];
  const historyCanInteract = denseLine && !nativeInline && (nativeTarget === undefined || height >= nativeTarget);
  const historyControl = historyCanInteract && activeBucket ? <SeriesHistoryDatum enabled={defaultDatum}
    buckets={geometry.buckets} selectedIndex={geometry.plotOrder[activeIndex]!.index} indexAt={geometry.indexAt} datumOf={datumOf} width={plotWidth} height={height}
    testID={props.testID ? `${props.testID}-history-datum` : undefined}
    renderControl={(interaction, onKeyboardUse) => <HappierPressable
    testID={props.testID ? `${props.testID}-history-control` : undefined}
    controlRef={control => { historyControlRef.current = control; }}
    accessibilityLabel={describe(activeBucket)}
    {...(nativeTarget === undefined ? {} : { accessibilityPositionInSet: activeIndex + 1, accessibilitySetSize: geometry.buckets.length })}
    accessibilityActions={nativeTarget === undefined ? undefined : [{ name: 'increment' }, { name: 'decrement' }]}
    onAccessibilityAction={nativeTarget === undefined ? undefined : ({ nativeEvent }) => {
      onKeyboardUse?.();
      if (nativeEvent.actionName === 'increment' || nativeEvent.actionName === 'decrement')
        selectByKey(activeIndex, nativeEvent.actionName === 'increment' ? 'ArrowRight' : 'ArrowLeft');
    }}
    onHoverChange={interaction?.onHoverChange}
    onFocusChange={focused => {
      plotHasFocus.current = focused;
      if (focused && selectedId === null) setSelectedId(activeBucket.id);
      if (ringsPoint) setRingedId(focused && isHappierFocusVisible() ? activeBucket.id : null);
      interaction?.onFocusChange(focused);
    }}
    onPress={event => {
      const native = event?.nativeEvent;
      // RN supplies locationX; RNW's click boundary supplies a MouseEvent. Keyboard clicks (detail=0)
      // activate the already selected sample instead of jumping to the plot's origin.
      const x = native && typeof native === 'object'
        ? 'locationX' in native && typeof native.locationX === 'number' ? native.locationX
          : 'offsetX' in native && typeof native.offsetX === 'number' && 'detail' in native && typeof native.detail === 'number' && native.detail > 0
            ? native.offsetX : null
        : null;
      if (x !== null && Number.isFinite(x)) {
        const nearest = geometry.indexAt(x);
        if (nearest !== null) select(geometry.buckets[nearest]!.id);
      } else select(activeBucket.id);
      interaction?.onPress();
    }}
    onKeyDown={key => { onKeyboardUse?.(); return selectByKey(activeIndex, key) !== null; }}
    style={[{ width: plotWidth, height },
      ringsPoint && plotWidth > 0 && activeBucket.values.some(value => value.value !== null) ? POINT_RING_CONTROL : null]}><View /></HappierPressable>} /> : null;

  const bandPaths = props.variant !== 'line' || plotWidth <= 0 ? [] : (props.bands ?? []).flatMap((band) => {
    const lowerIndex = seriesIndexById.get(band.lowerSeriesId) ?? -1;
    const upperIndex = seriesIndexById.get(band.upperSeriesId) ?? -1;
    if (lowerIndex < 0 || upperIndex < 0) return [];
    const axis = props.series[lowerIndex]?.axis ?? 'left';
    if (axis !== (props.series[upperIndex]?.axis ?? 'left')) return [];
    const runs: number[][] = [];
    let run: number[] = [];
    geometry.buckets.forEach((bucket, index) => {
      const lower = bucket.values[lowerIndex]!.value;
      const upper = bucket.values[upperIndex]!.value;
      if (lower === null || upper === null || lower > upper) {
        if (run.length > 1) runs.push(run);
        run = [];
      } else run.push(index);
    });
    if (run.length > 1) runs.push(run);
    return runs.map((indexes, index) => {
      const upper = indexes.map((bucketIndex) => ({ x: geometry.xAt(bucketIndex), y: plotTop + geometry.yAt(geometry.buckets[bucketIndex]!.values[upperIndex]!.upper, axis) }));
      const lower = [...indexes].reverse().map((bucketIndex) => ({ x: geometry.xAt(bucketIndex), y: plotTop + geometry.yAt(geometry.buckets[bucketIndex]!.values[lowerIndex]!.upper, axis) }));
      const path = `${buildHappierSeriesPath(upper, 0)} ${buildHappierSeriesPath(lower, 0).replace(/^M/u, 'L')} Z`;
      return <Path key={`${band.id}:${index}`} testID={props.testID ? `${props.testID}-band-${band.id}-${index}` : undefined}
        d={path} fill={band.color ?? color(upperIndex)} fillOpacity={band.opacity ?? HAPPIER_DATA_METRICS.barRestOpacity} stroke="none" />;
    });
  });

  const thresholdPaths: ReactNode[] = [];
  const paths = props.variant === 'bar' || plotWidth <= 0 ? null : props.series.flatMap((entry, seriesIndex) => {
    // Missing points break the ribbon/stroke rather than silently becoming zero or bridging a gap. A stacked area
    // breaks at the buckets the bars mark not recorded (`showsGap`); one unread series inside a recorded bucket
    // already stacks as nothing, so its own ribbon thins to nothing there instead of splitting into specks.
    const stackedArea = props.variant === 'area' && !entry.overlay && hasMultipleNonOverlaySeries;
    const runs: number[][] = [];
    let run: number[] = [];
    geometry.buckets.forEach((bucket, index) => {
      const missing = stackedArea ? showsGap(bucket) || bucket.values.every(value => value.value === null) : bucket.values[seriesIndex]!.value === null;
      if (missing || (props.normalized && !bucket.values.some((value) => value.value !== null && value.value > 0))) { if (run.length) runs.push(run); run = []; }
      else run.push(index);
    });
    if (run.length) runs.push(run);
    // A gap is a plain break: nothing is drawn across it and nothing marks it, so the line and its wash simply stop
    // where the samples stop and resume where they resume.
    const variant = entry.overlay ? 'line' : props.variant;
    const lineStroke = entry.overlay ? HAPPIER_DATA_METRICS.lineStrokePx : stroke;
    // A point that carries its own colour inks its stretch of the line (a pressure episode in a memory
    // history); stretches share their joining point, so the line stays continuous across the change.
    const inkAt = (bucketIndex: number) => geometry.buckets[bucketIndex]!.values[seriesIndex]!.color ?? color(seriesIndex);
    const pieces: { indexes: number[]; ink: string; runLength: number }[] = [];
    for (const indexes of runs) {
      if (stackedArea && !indexes.some(index => geometry.buckets[index]!.values[seriesIndex]!.value !== null)) continue;
      let current: (typeof pieces)[number] | undefined;
      for (const [position, bucketIndex] of indexes.entries()) {
        const ink = inkAt(bucketIndex);
        if (current?.ink === ink) {
          current.indexes.push(bucketIndex);
        } else {
          current = { indexes: current ? [indexes[position - 1]!, bucketIndex] : [bucketIndex], ink, runLength: indexes.length };
          pieces.push(current);
        }
      }
    }
    const showThreshold = threshold && entry.axis !== 'right';
    const washed = variant === 'area' && entry.fillOpacity !== undefined;
    return pieces.map(({ indexes, ink, runLength }, index) => {
      // A run of a few samples is not a solid area to read: filled, it is a hard-edged sliver. It is the line alone, at the
      // chart's line stroke, with no fill beneath it. A wash is faint enough to sit under any run. A run stacked on other
      // series keeps its ribbon: alone, its upper edge would float over the stack as a stray stroke. So does the stack's
      // base under a layer drawn on it: as a stroke, the layer above would float over an empty band (USAGE-VISUAL-82 #1).
      const stacked = indexes.some((bucketIndex) => {
        const values = geometry.buckets[bucketIndex]!.values;
        return values[seriesIndex]!.lower !== 0
          || (stackedArea && values.some((value, other) => other !== seriesIndex && value.upper > value.lower));
      });
      // One lone sample is a dot: as an area it would be a thin column dropping to the baseline, and as a line a dash a
      // few pixels wide. So is a run bunched inside one dot (a burst of samples seconds apart on a day's axis): drawn as a
      // path it is a sub-pixel speck. A lone sample stacked on other series keeps its sliver in the stack: as a dot it
      // floats above the curve as a speck (USAGE-ACCEPT 1121 #11). A line drawn by the caller's renderer keeps that
      // renderer's mark.
      const lineDot = variant === 'line' && !props.renderLinePath;
      const r = Math.max(stroke, HAPPIER_DATA_METRICS.lineStrokePx);
      // A whole run (never one ink's stretch of a longer line) whose ends sit inside one dot's width.
      const bunched = runLength === indexes.length
        && Math.abs(geometry.xAt(indexes[indexes.length - 1]!) - geometry.xAt(indexes[0]!)) < r * 2;
      if (bunched && (variant === 'area' || lineDot) && !stacked && entry.fillPattern !== 'hatch') {
        let left = Infinity;
        let right = -Infinity;
        let top = Infinity;
        let bottom = -Infinity;
        for (const bucketIndex of indexes) {
          const x = geometry.xAt(bucketIndex);
          const y = plotTop + geometry.yAt(geometry.buckets[bucketIndex]!.values[seriesIndex]!.upper, entry.axis);
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
        if (indexes.length === 1 || (right - left < r * 2 && bottom - top < r * 2)) {
          // A sample at the plot's maximum or at either end of the x-domain stands whole inside the plot, its centre
          // moved in by at most its radius, rather than clipped to a sliver by the plot's edge.
          const cy = Math.min(Math.max(r, (top + bottom) / 2), Math.max(r, height - r));
          const cx = Math.min(Math.max(r, (left + right) / 2), Math.max(r, plotWidth - r));
          // Above a line chart's limit, the dot takes the limit's ink, as the stretch of a line above it does.
          const dotInk = lineDot && showThreshold && cy < thresholdY ? thresholdColor : ink;
          return <Circle key={`${entry.id}:${index}`} testID={props.testID ? `${props.testID}-lone-${seriesIndex}-${index}` : undefined}
            cx={cx} cy={cy} r={r} fill={dotInk} />;
        }
      }
      if (indexes.length > 1 && variant === 'area' && !washed && !stacked && entry.fillPattern !== 'hatch' && runLength < MIN_AREA_RUN_SAMPLES && runLength < geometry.buckets.length) {
        const points = indexes.map((bucketIndex) => ({ x: geometry.xAt(bucketIndex), y: plotTop + geometry.yAt(geometry.buckets[bucketIndex]!.values[seriesIndex]!.upper, props.series[seriesIndex]?.axis) }));
        const linePath = buildHappierSeriesPath(points, 0);
        const lineKey = `${entry.id}:${index}`;
        if (showThreshold && points.some((point) => point.y < thresholdY)) thresholdPaths.push(<Path key={lineKey}
          testID={props.testID ? `${props.testID}-threshold-path-${seriesIndex}-${index}` : undefined}
          d={linePath} clipPath={`url(#${thresholdId})`} fill="none" stroke={thresholdColor} strokeWidth={HAPPIER_DATA_METRICS.lineStrokePx}
          strokeLinecap="round" strokeLinejoin="round" />);
        return <Path key={lineKey} testID={props.testID ? `${props.testID}-short-run-${seriesIndex}-${index}` : undefined}
          d={linePath} fill="none" stroke={ink} strokeWidth={HAPPIER_DATA_METRICS.lineStrokePx} strokeLinecap="round" strokeLinejoin="round" />;
      }
      const upper = indexes.map((bucketIndex) => ({ x: geometry.xAt(bucketIndex), y: plotTop + geometry.yAt(geometry.buckets[bucketIndex]!.values[seriesIndex]!.upper, props.series[seriesIndex]?.axis) }));
      if (indexes.length === 1) {
        const center = upper[0]!;
        // A whole stack alone between unrecorded buckets is one bucket's reading: it stands as a column a bar wide,
        // whole inside the plot, as the daily bars draw that day. A sliver reads as a stray stroke, and at the plot's
        // end the seam covers it, while its value still sets the scale (USAGE-DESIGN-R4-1208).
        const half = geometry.buckets.length === 1 ? plotWidth / 2
          : stackedArea && runLength === 1
            ? Math.max(stroke, Math.min(HAPPIER_DATA_METRICS.barMaxWidthPx, plotWidth / (geometry.buckets.length - 1) - HAPPIER_DATA_METRICS.barGapPx) / 2)
            : stroke;
        const middle = stackedArea && runLength === 1 ? Math.min(Math.max(half, center.x), Math.max(half, plotWidth - half)) : center.x;
        upper.splice(0, 1, { x: Math.max(0, middle - half), y: center.y }, { x: Math.min(plotWidth, middle + half), y: center.y });
      }
      // A stack's edges ease between samples on level tangents, so a thinning band never dips under the one beneath (78 N10).
      const tangents = stackedArea ? 'level' as const : 'monotone' as const;
      let path = buildHappierSeriesPath(upper, variant === 'area' ? 1 : 0, tangents);
      const edge = washed ? path : null;
      if (variant === 'area') {
        const lower = [...indexes].reverse().map((bucketIndex) => ({ x: geometry.xAt(bucketIndex), y: plotTop + geometry.yAt(geometry.buckets[bucketIndex]!.values[seriesIndex]!.lower, props.series[seriesIndex]?.axis) }));
        if (indexes.length === 1) { lower[0] = { x: upper[1]!.x, y: lower[0]!.y }; lower.push({ x: upper[0]!.x, y: lower[0]!.y }); }
        path += ` ${buildHappierSeriesPath(lower, 1, tangents).replace(/^M/u, 'L')} Z`;
      }
      const key = `${entry.id}:${index}`;
      if (showThreshold && upper.some((point) => point.y < thresholdY)) thresholdPaths.push(<Path key={key}
        testID={props.testID ? `${props.testID}-threshold-path-${seriesIndex}-${index}` : undefined}
        d={path} clipPath={`url(#${thresholdId})`} fill={variant === 'area' ? thresholdColor : 'none'}
        stroke={variant === 'line' ? thresholdColor : props.theme.colors.surface} strokeWidth={lineStroke}
        strokeDasharray={entry.lineStyle === 'dotted' ? [1.5, 3.5] : entry.lineStyle === 'dashed' ? [4, 4] : undefined}
        strokeLinecap="round" strokeLinejoin="round" />);
      if (variant === 'line' && props.renderLinePath) return <View key={key} style={{ position: 'absolute', left: 0, top: 0 }}>{props.renderLinePath(path, { width: plotWidth, height, color: ink, strokeWidth: stroke, reducedMotion })}</View>;
      const dash = entry.lineStyle === 'dotted' ? [1.5, 3.5] : entry.lineStyle === 'dashed' ? [4, 4] : undefined;
      if (edge) return <Fragment key={key}>
        {entry.fillFade ? <Defs><LinearGradient id={`${fadeId}-${seriesIndex}-${index}`} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={ink} stopOpacity={entry.fillOpacity} />
          <Stop offset="1" stopColor={ink} stopOpacity={0} />
        </LinearGradient></Defs> : null}
        <Path testID={props.testID && entry.fillFade ? `${props.testID}-fade-${seriesIndex}-${index}` : undefined} d={path}
          fill={entry.fillFade ? `url(#${fadeId}-${seriesIndex}-${index})` : ink} fillOpacity={entry.fillFade ? 1 : entry.fillOpacity} stroke="none" />
        <Path d={edge} fill="none" stroke={ink} strokeWidth={props.strokeWidth ?? HAPPIER_DATA_METRICS.lineStrokePx} strokeDasharray={dash} strokeLinecap="round" strokeLinejoin="round" /></Fragment>;
      return <Fragment key={key}><Path d={path} fill={variant === 'area' ? ink : 'none'} stroke={variant === 'line' ? ink : props.theme.colors.surface} strokeWidth={lineStroke} strokeDasharray={dash} strokeLinecap="round" strokeLinejoin="round" />
        {variant === 'area' && entry.fillPattern === 'hatch' ? <Path d={path} fill={`url(#${patternId})`} /> : null}</Fragment>;
    });
  });

  const showGrid = props.showGrid ?? !inline;
  const hasAreaHatch = props.variant === 'area' && props.series.some(entry => entry.fillPattern === 'hatch');
  const pathInk = props.variant === 'line' && props.renderLinePath
    ? <>{bandPaths.length ? <Svg width={plotWidth} height={height}>{bandPaths}</Svg> : null}{paths}</>
    : <Svg width={plotWidth} height={height}>{hasAreaHatch ? <Defs><HatchPattern id={patternId} color={props.theme.colors.surface} /></Defs> : null}{bandPaths}{paths}</Svg>;
  // Stacked areas use the baseline hatch. A single area's explicit coverage gaps span the plot.
  const gapPatternId = `${patternId}-gap`;
  const areaGapHeight = hasMultipleNonOverlaySeries ? Math.min(height, HAPPIER_DATA_METRICS.blockGapPx) : height;
  const areaGapMarks = props.variant === 'area' && marksGaps && plotWidth > 0 ? geometry.buckets.flatMap((bucket, index) => {
    if (!showsGap(bucket)) return [];
    const slot = geometry.hitRangeAt(index);
    return <G key={bucket.id} x={slot.left}><Rect testID={props.testID ? `${props.testID}-gap-${bucket.id}` : undefined}
      width={slot.width} height={areaGapHeight} fill={`url(#${gapPatternId})`} /></G>;
  }) : [];
  const areaGapInk = areaGapMarks.length > 0 ? <Svg width={plotWidth} height={areaGapHeight} pointerEvents="none"
    style={{ position: 'absolute', left: 0, top: plotTop + (hasMultipleNonOverlaySeries ? Math.max(0, geometry.yAt(0) - areaGapHeight) : 0) }}>
    <Defs><HatchPattern id={gapPatternId} color={props.theme.colors.secondaryText} /></Defs>{areaGapMarks}
  </Svg> : null;
  const thresholdInk = thresholdPaths.length ? <Svg width={plotWidth} height={height} style={{ position: 'absolute', left: 0, top: 0 }}>
    <Defs><ClipPath id={thresholdId}><Rect testID={props.testID ? `${props.testID}-threshold-clip` : undefined}
      x={0} y={0} width={plotWidth} height={thresholdY} /></ClipPath></Defs>{thresholdPaths}
  </Svg> : null;
  const liveEndpoints = props.liveMotion && props.liveMotion.active !== false && geometry.buckets.length ? <Svg width={plotWidth} height={height}
    style={{ position: 'absolute', left: 0, top: 0 }}>
    {geometry.buckets[geometry.buckets.length - 1]!.values.map((entry, index) => entry.value === null ? null : <Circle key={entry.seriesId}
      testID={props.testID ? `${props.testID}-endpoint-${index}` : undefined}
      cx={geometry.xAt(geometry.buckets.length - 1)} cy={plotTop + geometry.yAt(entry.upper, props.series[index]?.axis)} r={HAPPIER_DATA_METRICS.lineStrokePx}
      fill={threshold && props.series[index]?.axis !== 'right' && plotTop + geometry.yAt(entry.upper, props.series[index]?.axis) < thresholdY ? thresholdColor : entry.color ?? color(index)}
      stroke={props.theme.colors.surface} strokeWidth={HAPPIER_DATA_METRICS.barSeamPx} />)}
  </Svg> : null;
  // Each mark sits on its own drawn point; its label stands beside the dot and stays inside the plot: leading-aligned at
  // the start, trailing-aligned at the end, centred between, and below the dot when the dot is at the plot's top.
  const markLabelPx = 160 * text.drawn.scale;
  const placedMarks = props.variant === 'line' && plotWidth > 0 ? (props.marks ?? []).flatMap((mark) => {
    const bucketIndex = bucketIndexById.get(mark.bucketId) ?? -1;
    const seriesIndex = seriesIndexById.get(mark.seriesId) ?? -1;
    const value = bucketIndex < 0 || seriesIndex < 0 ? null : geometry.buckets[bucketIndex]!.values[seriesIndex]!;
    if (!value || value.value === null) return [];
    const x = geometry.xAt(bucketIndex);
    const y = plotTop + geometry.yAt(value.upper, props.series[seriesIndex]?.axis);
    // A mark on the last drawn point of a line that rose into it ("30% now"): other ink continues up and to the right
    // from that dot (a projection), so its label stands above-left of it instead of straddling the dot (C93-12).
    let before: number | null = null;
    for (let i = bucketIndex - 1; i >= 0; i -= 1) {
      const candidate = geometry.buckets[i]?.values[seriesIndex]?.value ?? null;
      if (candidate !== null) {
        before = candidate;
        break;
      }
    }
    let hasDrawnAfter = false;
    if (before !== null) {
      for (let i = bucketIndex + 1; i < geometry.buckets.length; i += 1) {
        if ((geometry.buckets[i]?.values[seriesIndex]?.value ?? null) !== null) {
          hasDrawnAfter = true;
          break;
        }
      }
    }
    const risingEnd = before !== null && before <= value.value && !hasDrawnAfter;
    // A line that falls into its last point comes from above-left: the free room is under the dot.
    const fallingEnd = before !== null && before > value.value && !hasDrawnAfter;
    return [{ mark, x, y, risingEnd, fallingEnd, color: value.color ?? color(seriesIndex) }];
  }) : [];
  // A line's datum is a point: keyboard focus rings that point, never the thin hit column around it (C93-8).
  const ringedPoints = ringsPoint && ringedId !== null && plotWidth > 0 ? (() => {
    const index = denseLine ? geometry.plotOrder[activeIndex]?.index : (bucketIndexById.get(ringedId) ?? -1);
    if (index === undefined || index < 0) return [];
    return geometry.buckets[index]!.values.flatMap((value, seriesIndex) => value.value === null ? []
      : [{ key: value.seriesId, x: geometry.xAt(index), y: plotTop + geometry.yAt(value.upper, props.series[seriesIndex]?.axis) }]);
  })() : [];
  const focusInk = ringedPoints.length ? <Svg width={plotWidth} height={height} style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible' }}
    testID={props.testID ? `${props.testID}-focus-ring` : undefined}>
    {ringedPoints.map((point) => <Circle key={point.key} cx={point.x} cy={point.y} r={6} fill="none"
      stroke={props.theme.colors.focus} strokeWidth={2} />)}
  </Svg> : null;
  const markCharPx = (text.drawn.captionStrong.fontSize) * HAPPIER_DATA_METRICS.averageCharacterEm;
  const markLinePx = text.drawn.captionStrong.lineHeight;
  const markLabelInk: { start: number; end: number; top: number; bottom: number }[] = [];
  const markInk = placedMarks.length ? <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants"
    style={{ position: 'absolute', left: 0, top: 0, width: plotWidth, height }}>
    <Svg width={plotWidth} height={height} style={{ position: 'absolute', left: 0, top: 0 }}>
      {placedMarks.map(({ mark, x, y, color: ink }) => <Circle key={`${mark.seriesId}:${mark.bucketId}`}
        testID={props.testID ? `${props.testID}-mark-dot-${mark.seriesId}-${mark.bucketId}` : undefined}
        // A dot on the plot's top edge (a run-out on the limit) keeps its whole circle inside the drawing (D308-2).
        cx={Math.min(plotWidth - 4, Math.max(4, x))} cy={Math.max(4, y)} r={3.5}
        fill={mark.tone === 'danger' ? props.theme.colors.danger : mark.hollow ? props.theme.colors.surface : ink}
        stroke={mark.hollow && mark.tone !== 'danger' ? ink : props.theme.colors.surface}
        strokeWidth={mark.hollow && mark.tone !== 'danger' ? 1.6 : HAPPIER_DATA_METRICS.barSeamPx} />)}
      {placedMarks.filter(({ mark }) => mark.tone === 'danger').map(({ mark, x, y }) => <Line key={`drop:${mark.seriesId}:${mark.bucketId}`}
        testID={props.testID ? `${props.testID}-mark-drop-${mark.seriesId}-${mark.bucketId}` : undefined}
        x1={Math.min(plotWidth - 4, Math.max(4, x))} x2={Math.min(plotWidth - 4, Math.max(4, x))} y1={Math.max(4, y)} y2={height}
        stroke={props.theme.colors.danger} strokeWidth={1} />)}
    </Svg>
    {placedMarks.map(({ mark, x, y, risingEnd, fallingEnd }) => {
      const inkPx = Math.min(markLabelPx, mark.label.length * markCharPx);
      const below = y - 6 - markLinePx < 0 || (fallingEnd && y + 6 + markLinePx <= height);
      // A fall down to the axis leaves no line of room there: the label stands beside the dot, on the plot's floor.
      const besidePx = fallingEnd && !below && x - 10 >= inkPx ? 10 : 0;
      // A rising end's label ends at its dot whenever its own ink fits to the left, a phone's narrow plot included:
      // judged by the 160 px box it fell back to centred and the projection ran through "now" (C93-12).
      const preferred = x > plotWidth * 2 / 3 || (risingEnd && x >= inkPx) || besidePx > 0 ? 'right' : x < plotWidth / 3 ? 'left' : 'center';
      const top = besidePx ? height - markLinePx : below ? y + 6 : y - 6 - markLinePx;
      const onSameLine = markLabelInk.filter((other) => top < other.bottom && top + markLinePx > other.top);
      const inkOf = (side: 'left' | 'right' | 'center', anchor: number) => {
        const start = side === 'right' ? anchor - inkPx : side === 'left' ? anchor
          : Math.min(plotWidth - inkPx, Math.max(0, anchor - inkPx / 2));
        return { start, end: start + inkPx, top, bottom: top + markLinePx };
      };
      const clear = (side: 'left' | 'right' | 'center', anchor: number) => {
        const ink = inkOf(side, anchor);
        return ink.start >= 0 && ink.end <= plotWidth
          && !onSameLine.some((other) => ink.start < other.end && ink.end > other.start);
      };
      let align = clear(preferred, x - besidePx) ? preferred : (['left', 'right', 'center'] as const).find((side) => clear(side, x));
      let anchor = align === preferred ? x - besidePx : x;
      if (!align) {
        // Neighboring points at an edge can leave every dot-anchored label position occupied. Keep the labels on
        // their original lines and leave a gap past the occupied ink. The glyph-width estimate is approximate.
        const gap = HAPPIER_DATA_METRICS.blockGapPx;
        const after = onSameLine.reduce((edge, other) => Math.max(edge, other.end + gap), x);
        const before = onSameLine.reduce((edge, other) => Math.min(edge, other.start - gap), x);
        if (clear('left', after)) {
          align = 'left';
          anchor = after;
        } else if (clear('right', before)) {
          align = 'right';
          anchor = before;
        } else {
          align = preferred;
        }
      }
      markLabelInk.push(inkOf(align, anchor));
      const left = align === 'right' ? anchor - markLabelPx : align === 'left' ? anchor
        : Math.min(plotWidth - markLabelPx, Math.max(0, anchor - markLabelPx / 2));
      return <HappierText key={`${mark.seriesId}:${mark.bucketId}`} numberOfLines={1}
        testID={props.testID ? `${props.testID}-mark-${mark.seriesId}-${mark.bucketId}` : undefined}
        style={{ ...text.captionStrong, ...(mark.tone === 'danger' ? { color: props.theme.colors.danger } : null),
          position: 'absolute', left, width: markLabelPx, textAlign: align,
          ...(besidePx ? { bottom: 0 } : below ? { top: y + 6 } : { bottom: height - y + 6 }) }} tabularNumbers>{mark.label}</HappierText>;
    })}
  </View> : null;
  const ink = props.liveMotion ? <LiveInk motion={props.liveMotion} reducedMotion={reducedMotion || props.variant === 'bar'}
    width={plotWidth} height={height} testID={props.testID ? `${props.testID}-sliding-ink` : undefined} endpoints={liveEndpoints}>
    {pathInk}{thresholdInk}{areaGapInk}
  </LiveInk> : <>{pathInk}{thresholdInk}{areaGapInk}</>;
  // A framed plot takes its frame's width. It still stops short of the scale gutter, as its axis and grid do.
  const plot = <View style={{ ...(props.renderFrame ? { marginRight: trailingGutter } : { width: plotWidth }), height, marginTop: topInset, position: 'relative', borderBottomWidth: inline || showGrid ? 0 : 1, borderBottomColor: props.theme.colors.divider }}>
    {props.variant === 'bar' ? null : <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', width: '100%', height }}>
      {props.renderInk ? props.renderInk(ink, reducedMotion) : ink}
      {markInk}
      {focusInk}
    </View>}
    <View style={{ height, flexDirection: 'row', gap: props.variant === 'bar' ? barGap : 0, paddingHorizontal: props.variant === 'bar' ? props.barLeadingInset : undefined }}>
      {props.decorative ? null : denseLine ? historyControl : geometry.plotOrder.map(({ index }, position) => {
        const bucket = geometry.buckets[index]!;
        // One stub keeps a bucket visible: the lowest part that has a figure, or the zero itself when none has.
        const firstFigure = bucket.values.findIndex(entry => entry.value !== null && entry.value !== 0);
        const stubIndex = firstFigure >= 0 ? firstFigure : bucket.values.map(entry => entry.value !== null).lastIndexOf(true);
        const shade = shading.get(bucket.id);
        const range = ranges.get(bucket.id);
        const visual = props.variant !== 'bar' ? <View style={{ flex: 1 }} /> : <View style={{ height, width: '100%', position: 'relative' }}>
          {shade ? <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants"
            testID={props.testID ? `${props.testID}-shading-${bucket.id}` : undefined}
            style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0,
              backgroundColor: shade.color ?? props.theme.colors.secondaryText, opacity: shade.opacity ?? HAPPIER_DATA_METRICS.bucketShadeOpacity }} /> : null}
          <View style={{ height, width: props.barWidth ?? '100%', maxWidth: props.barMaxWidth ?? (inline ? undefined : HAPPIER_DATA_METRICS.barMaxWidthPx), alignSelf: 'center', position: 'relative', overflow: 'hidden', backgroundColor: props.barTrackColor, borderTopLeftRadius: HAPPIER_DATA_METRICS.barRadiusPx, borderTopRightRadius: HAPPIER_DATA_METRICS.barRadiusPx }}>
          <StackRise height={height} testID={props.testID ? `${props.testID}-stack-${index}` : undefined} rise={reducedMotion || !props.barMotion ? null
            : props.barMotion.entrance && !drawn.current ? { durationMs: props.barMotion.entrance.durationMs, delayMs: props.barMotion.entrance.delaysMs?.[index] ?? 0 }
              : props.barMotion.change && drawn.current ? { durationMs: HAPPIER_MOTION_V1.baseMs, delayMs: 0 } : null}>
          {bucket.values.map((entry, seriesIndex) => {
            if (entry.value === null) return null;
            const minimumExtent = entry.value === 0 && seriesIndex !== stubIndex ? 0
              : props.barMinHeight ?? (seriesIndex === stubIndex ? HAPPIER_DATA_METRICS.barStubPx : 0);
            const extent = Math.max(minimumExtent, Math.abs(geometry.yAt(entry.lower, props.series[seriesIndex]?.axis) - geometry.yAt(entry.upper, props.series[seriesIndex]?.axis)));
            // Stacked segments part on a paper seam, as stacked areas do; the base segment sits on the axis.
            const seam = props.series.length > 1 && seriesIndex > 0 && entry.lower !== 0 && extent > HAPPIER_DATA_METRICS.barSeamPx * 2 ? HAPPIER_DATA_METRICS.barSeamPx : 0;
            const barHeight = extent - seam;
            const top = entry.value >= 0 ? Math.max(0, geometry.yAt(entry.lower, props.series[seriesIndex]?.axis) - extent)
              : geometry.yAt(entry.lower, props.series[seriesIndex]?.axis) + seam;
            const barId = props.testID ? `${props.testID}-bar-${index}-${seriesIndex}` : undefined;
            const ink = entry.color ?? color(seriesIndex);
            const series = props.series[seriesIndex]!;
            const outline = series.overlay === true;
            const inset = hasBarOverlay && !outline;
            const pattern = outline ? undefined : partialBuckets?.has(bucket.id) ? 'hatch' : series.fillPattern;
            if (props.barDotColumns && !outline && pattern === undefined && barHeight > 0) {
              const current = props.barDotColumns.currentBucketId === bucket.id;
              const dots = Math.max(1, Math.floor(barHeight / 6));
              const radius = Math.min(current ? 2.5 : 2, barHeight / 2);
              return <View key={entry.seriesId} testID={barId ? `${barId}${current ? '-current' : ''}-dots` : undefined}
                style={{ position: 'absolute', top, height: barHeight, width: '100%', opacity: current || selectedId === bucket.id ? 1 : 0.6,
                  ...(inset ? { ...insetBar, overflow: 'hidden' } : null) }}>
                <Svg width="100%" height={barHeight}>
                  {Array.from({ length: dots }, (_, dot) => <Circle key={dot} cx="50%" cy={barHeight - radius - dot * 6}
                    r={radius} fill={!current ? props.theme.colors.secondaryText : props.series.length === 1 ? seriesAccent : ink} />)}
                </Svg>
              </View>;
            }
            const emphasized = index === (props.barEmphasis === 'maximum' ? overallPeak?.index ?? 0 : geometry.buckets.length - 1);
            return <SeriesBar key={entry.seriesId} testID={barId}
              top={top} height={barHeight}
              color={ink} opacity={entry.opacity ?? (selectedId === bucket.id || props.series.length > 1 || emphasized || props.barEmphasis === 'none' ? 1 : props.barEmphasis === 'maximum' ? Math.max(0.55, 0.9 * barHeight / height) : 0.65)}
              outline={outline} inset={inset} fillPattern={pattern} patternInk={props.theme.colors.surface}
              motion={props.barMotion} reducedMotion={reducedMotion} />;
          })}</StackRise>
          {showsGap(bucket) ? <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants"
            testID={props.testID ? `${props.testID}-gap-${bucket.id}` : undefined}
            style={{ position: 'absolute', left: 0, right: 0, top: Math.max(0, geometry.yAt(0) - HAPPIER_DATA_METRICS.blockGapPx),
              // The hatch draws in the secondary-text ink, so a day with no figure reads in light and dark alike (R138).
              height: Math.min(height, HAPPIER_DATA_METRICS.blockGapPx) }}>
            <HatchSwatch ink={props.theme.colors.secondaryText} />
          </View> : null}
          {range ? <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants"
            testID={props.testID ? `${props.testID}-range-${bucket.id}` : undefined}
            style={{ position: 'absolute', left: 0, right: 0, top: geometry.yAt(range.upper), height: geometry.yAt(range.lower) - geometry.yAt(range.upper),
              ...barOutline, borderColor: props.theme.colors.secondaryText, opacity: 0.6 }} /> : null}
          </View>
        </View>;
        const columnKey = props.variant === 'bar' && props.barMotion?.identity === 'slot' ? index : bucket.id;
        const columnStyle = props.variant === 'bar'
          ? { ...(props.barSlotWidth ? { width: props.barSlotWidth } : { flex: 1 }), height }
          : { position: 'absolute' as const, ...geometry.hitRangeAt(index), height };
        const peakTotal = props.showPeakValue && labelPeak?.index === index ? labelPeak.total : null;
        // A peak of nothing names nothing ("$0.00" over an empty plot).
        // It rests on its own bar (a scale rounded above the peak would otherwise leave it floating at the
        // plot's top), and the edge buckets align it inward so a narrow column never cuts it at the card edge.
        const peakLabel = peakTotal !== null && peakTotal > 0
          ? <HappierText testID={props.testID ? `${props.testID}-peak` : undefined} style={{ ...text.captionStrong, position: 'absolute',
            bottom: height - geometry.yAt(peakTotal) + HAPPIER_DATA_METRICS.axisGapPx,
            alignSelf: barSlotWidth >= PEAK_LABEL_SLOT_PX * text.drawn.scale ? 'center' : index === 0 ? 'flex-start' : index === geometry.buckets.length - 1 ? 'flex-end' : 'center' }}
            tabularNumbers>{format(peakTotal)}</HappierText> : null;
        if (nativeInline || nativeDense) return <View key={columnKey} style={columnStyle} aria-hidden importantForAccessibility="no-hide-descendants">{peakLabel}{visual}</View>;
        return bucketControl(bucket, position, visual, columnStyle, { left: barGap / 2, right: barGap / 2 }, columnKey, true, peakLabel);
      })}
    </View>
    {props.renderPlotOverlay && plotWidth > 0 && geometry.buckets.length ? <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, top: 0, width: plotWidth, height }}>
      {props.renderPlotOverlay({ width: plotWidth, height, buckets: plotBuckets, centers: geometry.plotOrder.map(({ index, x }) => props.variant === 'bar'
        ? (props.barLeadingInset ?? 0) + index * (barSlotWidth + barGap) + barSlotWidth / 2 : x),
        seriesColors: props.series.map((_, index) => color(index)), format, selectedBucketId: selectedId,
        scale: { min: geometry.min, max: geometry.max, yAt: value => plotTop + geometry.yAt(value) },
        ...(geometry.rightScale ? { rightScale: { ...geometry.rightScale, yAt: value => plotTop + geometry.yAt(value, 'right') } } : {}) })}
    </View> : null}
  </View>;
  const axisTicks = useMemo(() => {
    const ticks = resolveAxisTicks(props.axisTicks, geometry.buckets, geometry.plotOrder, props.showPointLabels === true);
    if (props.showPointLabels || plotWidth <= 0) return ticks;
    // Where each label is drawn below: centred on its bucket, reading inward at either end of the plot.
    return dropTouchingTicks(ticks, ({ label, bucket }) => {
      const labelWidth = axisLabelWidth(label, text.drawn.caption.fontSize);
      const slotStart = bucket * (barSlotWidth + barGap);
      const x = props.variant === 'bar' ? slotStart + barSlotWidth / 2 : geometry.xAt(bucket);
      const wideSlot = props.variant === 'bar' && barSlotWidth >= tickReach * 2;
      const atStart = !wideSlot && (props.variant === 'bar' ? bucket === 0 : x <= tickReach / 2);
      const atEnd = !wideSlot && (props.variant === 'bar' ? bucket === geometry.buckets.length - 1 : x >= plotWidth - tickReach / 2);
      if (atStart) return [0, labelWidth];
      const plotEnd = props.variant === 'bar' ? slotStart + barSlotWidth : plotWidth;
      if (atEnd) return [plotEnd - labelWidth, plotEnd];
      return [x - labelWidth / 2, x + labelWidth / 2];
    });
  }, [geometry, barGap, barSlotWidth, plotWidth, props.axisTicks, props.showPointLabels, props.variant, text.drawn.caption.fontSize, tickReach]);
  const axisTickByBucket = useMemo(
    () => new Map(axisTicks.map((tick) => [tick.bucket, tick])),
    [axisTicks],
  );
  const axisId = (bucket: number) => props.testID ? `${props.testID}-axis-${bucket}` : undefined;
  // A bar's tick lives in its bar's slot; a line or area has no slots, so its tick sits at the bucket's own x.
  const axis = props.variant === 'bar'
    ? <View testID={props.testID ? `${props.testID}-axis` : undefined}
      style={{ flexDirection: 'row', gap: barGap, paddingLeft: props.barLeadingInset, paddingRight: (props.barLeadingInset ?? 0) + trailingGutter, marginTop: axisTop }}>
      {geometry.buckets.map((bucket, index) => {
        const tick = axisTickByBucket.get(index);
        const slot = props.barSlotWidth ? { width: props.barSlotWidth } : { flex: 1, minWidth: 0 };
        if (props.showPointLabels) return <View key={bucket.id} testID={axisId(index)} style={slot}>
          {tick ? <HappierText style={{ ...text.caption, textAlign: 'center' }}>{tick.label}</HappierText> : null}
        </View>;
        return <View key={bucket.id} testID={axisId(index)} style={{ ...slot, height: scaleLabelLine }}>
          {tick ? <HappierText style={{ ...text.caption, position: 'absolute',
            // A slot wide enough for a centred label keeps it under its bar (a two-bar chart). In a narrow slot an edge
            // bar's tick reads inward from the plot's edge, which would otherwise cut half of it off.
            ...(barSlotWidth >= tickReach * 2 ? { left: 0, right: 0, textAlign: 'center' }
              : index === 0 ? { left: 0, right: -tickReach, textAlign: 'left' } : index === geometry.buckets.length - 1 ? { left: -tickReach, right: 0, textAlign: 'right' }
              : { left: -tickReach / 2, right: -tickReach / 2, textAlign: 'center' }) }}>{tick.label}</HappierText> : null}
        </View>;
      })}
    </View>
    : <View testID={props.testID ? `${props.testID}-axis` : undefined}
      style={{ position: 'relative', width: plotWidth, height: scaleLabelLine, marginTop: axisTop }}>
      {plotWidth > 0 ? axisTicks.map((tick) => {
        const x = geometry.xAt(tick.bucket);
        // A tick at either end of the plot reads inward from its edge, as a bar's edge tick does.
        const place: HappierPortableStyle = x <= tickReach / 2 ? { left: 0, textAlign: 'left' }
          : x >= plotWidth - tickReach / 2 ? { right: 0, textAlign: 'right' }
            : { left: x - tickReach, width: tickReach * 2, textAlign: 'center' };
        return <HappierText key={tick.bucket} testID={axisId(tick.bucket)} style={{ ...text.caption, position: 'absolute', ...place }}>{tick.label}</HappierText>;
      }) : null}
    </View>;
  const chartBody = props.pending ? <View>
    <HappierSkeletonBlock color={palette?.skeleton ?? props.theme.colors.control} width="100%" height={height}
      radius={props.theme.radii.small} style={{ marginTop: topInset }} testID={props.testID ? `${props.testID}-pending` : undefined} />
    {showAxis ? <View style={{ height: scaleLabelLine, marginTop: axisTop }} /> : null}
  </View> : <View>
    {plot}
    {showAxis && geometry.buckets.length ? axis : null}
  </View>;
  const showNativeValues = nativeDense && (valuesExpanded || (!valuesLabel && !historyCanInteract));
  const showExactValues = showNativeValues || valuesExpanded;
  const expandedValues = useMemo(() => {
    if (!showExactValues || !props.series.some(entry => entry.foldedMembers?.length)) return null;
    const exactMembers = props.series.flatMap((entry, index) =>
      (entry.foldedMembers?.length ? entry.foldedMembers : [null]).map(member => ({
        index, label: member?.label ?? entry.label, member,
      })));
    const buckets = readingBuckets.map(bucket => ({ ...bucket, values: exactMembers.map(({ index, member }) => {
      const drawn = bucket.values[index]!;
      if (!member) return drawn;
      const value = member.valueByBucket.get(bucket.id);
      return { ...drawn, seriesId: member.id, label: member.label,
        value: typeof value === 'number' && Number.isFinite(value) ? value : null };
    }) }));
    return { columns: exactMembers, buckets };
  }, [showExactValues, props.series, readingBuckets]);
  const exactColumns = expandedValues?.columns ?? props.series;
  const exactBuckets = expandedValues?.buckets ?? readingBuckets;
  const exactValues = showNativeValues ? <View testID={props.testID ? `${props.testID}-values` : undefined}>
      {exactBuckets.map((bucket, index) => bucketControl(bucket, index, <HappierText style={text.caption} tabularNumbers>{describe(bucket)}</HappierText>,
        { justifyContent: 'center', paddingVertical: HAPPIER_DATA_METRICS.cellPaddingVerticalPx }, { top: 0, bottom: 0 }))}
    </View> : valuesExpanded ? <View style={valuesFillRoom ? undefined : { marginTop: HAPPIER_DATA_METRICS.blockGapPx }}><HappierDataTable theme={props.theme} label={props.label}
      // The caption names the table. A short coordinate heading leaves room for the series figures on narrow cards.
      columns={[{ label: props.valuesCoordinateLabel ?? localization?.translate('happier.plugin-ui.chart.pointName', 'Name') ?? 'Name' },
        ...exactColumns.map((entry) => ({ label: entry.label }))]}
      // Format numeric cells at the table owner so alignment and numeric styling still use the raw measurement.
      valueFormatter={exactFormat}
      rows={exactBuckets.map((bucket) => [exactCoordinate(bucket),
        ...bucket.values.map((entry) => entry.value === null ? unknown : magnitude(entry.value))])}
      rowDatums={exactBuckets.map(datumOf)}
      testID={props.testID ? `${props.testID}-values` : undefined} /></View> : null;
  return <View testID={props.testID} accessible={nativeInline && !props.decorative ? true : undefined}
    aria-hidden={props.decorative} importantForAccessibility={props.decorative ? 'no-hide-descendants' : undefined}
    role={!props.decorative && !nativeInline ? 'group' : undefined}
    accessibilityRole={!props.decorative && nativeInline ? 'image' : undefined}
    {...(props.pending ? { 'aria-busy': true } : {})}
    accessibilityLabel={props.decorative ? undefined : props.pending ? props.label : `${props.label}${latest ? imageName(latest) : ''}${exact ? `: ${exact}` : ''}${threshold ? `; ${threshold.label} ${format(threshold.value)}` : ''}${reference ? `; ${reference.label} ${format(reference.value)}` : ''}${barRanges.map(range => `; ${range.label} ${format(range.lower)}–${format(range.upper)}`).join('')}`}
    onLayout={(event: HappierLayoutChangeEvent) => {
      const visibleWidth = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
      if (visibleWidth !== null) setWidth(visibleWidth);
    // A chart still being read has no bars to size it: its plot fills its column until they land.
    }} style={props.width ? { width: props.width } : props.pending ? { alignSelf: 'stretch' } : undefined}>
    {valuesFillRoom ? <HappierScrollArea testID={props.testID ? `${props.testID}-values-scroll` : undefined}
      accessibilityLabel={props.label} style={{ height: Math.max(1, props.fitHeight! - toggleLinePx) }}>{exactValues}</HappierScrollArea> : <>
    {props.showAnnotations ? geometry.buckets.filter((bucket) => bucket.annotation).map((bucket) => <HappierText key={bucket.id} style={{ ...text.caption, marginBottom: HAPPIER_SERIES_ANNOTATION_GAP_PX }}>{bucket.label}{` · ${bucket.annotation}`}</HappierText>) : null}
    <View style={{ position: 'relative' }}>
      {showGrid && !props.pending ? <View pointerEvents="none" style={{ position: 'absolute', left: leadingGutter, right: scaleLeads ? 0 : scaleGutter, top: topInset, height }}>
        {gridTicks.map((top, index) => <View key={index} style={{ position: 'absolute', left: 0, right: 0, top, borderTopWidth: 1, borderTopColor: props.theme.colors.divider, opacity: 0.55 }} />)}
      </View> : null}
      {leadingGutter > 0
        ? <View style={{ paddingLeft: leadingGutter }}>{props.renderFrame ? props.renderFrame(chartBody) : chartBody}</View>
        : props.renderFrame ? props.renderFrame(chartBody) : chartBody}
      {reference && geometry.buckets.length ? <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants"
        style={{ position: 'absolute', left: 0, right: 0, top: topInset + plotTop + geometry.yAt(reference.value), flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flex: 1, marginRight: scaleGutter, borderTopWidth: 1, borderStyle: 'dashed', borderTopColor: props.theme.colors.secondaryText, opacity: 0.6 }} />
        {scaleGutter > 0 ? <HappierText style={{ ...text.caption, position: 'absolute', right: 0, top: -scaleLabelLine / 2 }}>{reference.label}</HappierText> : null}
      </View> : null}
      {threshold && threshold.value >= geometry.min && threshold.value <= geometry.max && geometry.buckets.length ? <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants"
        style={{ position: 'absolute', left: 0, right: scaleGutter, top: topInset + thresholdY, borderTopWidth: 1, borderStyle: 'dashed', borderTopColor: thresholdColor }}>
        <HappierText style={{ ...text.caption, color: thresholdColor, position: 'absolute', left: 0, bottom: HAPPIER_DATA_METRICS.axisGapPx }}>{threshold.label}</HappierText>
      </View> : null}
      {scaleLabels.map((tick, index) => {
        if (!tick) return null;
        // Endpoints convey the range first. Mirrored endpoints can say the same magnitude on opposite sides of zero.
        if (index === 1 && (tick.label === firstScaleLabel?.label || tick.label === lastScaleLabel?.label)) return null;
        if (index === 2 && !pairedScaleEnds && tick.label === firstScaleLabel?.label) return null;
        if (index === (props.mirrored ? 0 : 2) && tick.label === peakText) return null;
        return <HappierText key={index} testID={props.testID ? `${props.testID}-scale-${index}` : undefined}
          style={{ ...text.caption, position: 'absolute', ...(rightScale ? { left: 0 } : { right: 4 }), top: scaleLabelTop(tick.y) }} tabularNumbers>{tick.label}</HappierText>;
      })}
      {rightScaleLabels.map((tick, index) => <HappierText key={`right-${index}`} testID={props.testID ? `${props.testID}-right-scale-${index}` : undefined}
        style={{ ...text.caption, position: 'absolute', right: 4, top: scaleLabelTop(tick.y) }} tabularNumbers>{tick.label}</HappierText>)}
      {props.scaleTicks?.map((tick) => <HappierText key={tick.value} style={{ ...text.caption, position: 'absolute', ...(scaleLeads ? { left: 0, width: leadingGutter - 6, textAlign: 'right' } : { right: 0 }), top: scaleLabelTop(scaleTickY(tick.value)) }} tabularNumbers>{tick.label}</HappierText>)}
    </View>
    {selected && (props.showReadout ?? !inline) ? <View testID={props.testID ? `${props.testID}-readout` : undefined} accessibilityLiveRegion="polite">
      <HappierText style={text.captionStrong}>{selected.label}{selected.annotation ? ` · ${selected.annotation}` : ''}</HappierText>
      {selected.values.map((entry) => <HappierText key={entry.seriesId} style={text.caption} tabularNumbers>{`${entry.label} · ${entry.value === null ? unknown : format(entry.value)}`}</HappierText>)}
    </View> : null}
    {showLegend ? (() => {
      const seenLegendLooks = new Set<string>();
      const selectedSeriesSet = props.selectedSeriesIds?.length ? new Set(props.selectedSeriesIds) : null;
      return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: HAPPIER_DATA_METRICS.blockGapPx, rowGap: HAPPIER_DATA_METRICS.axisGapPx, marginTop: HAPPIER_DATA_METRICS.blockGapPx }}>
      {props.series.map((entry, index) => {
        // A legend keys looks: series drawn the same way under one name (many comparable lines) share one key.
        const entryColor = color(index);
        const look = `${entry.label}\u0000${entryColor}\u0000${entry.lineStyle ?? ''}\u0000${entry.fillPattern ?? ''}`;
        if (seenLegendLooks.has(look)) return null;
        seenLegendLooks.add(look);
        const chosen = selectedSeriesSet?.has(entry.id) === true;
        const key = <>
          <View style={{ width: HAPPIER_DATA_METRICS.legendSwatchPx, height: HAPPIER_DATA_METRICS.legendSwatchPx, borderRadius: HAPPIER_DATA_METRICS.legendSwatchRadiusPx, overflow: 'hidden', backgroundColor: color(index) }}>
            {entry.fillPattern === 'hatch' ? <HatchSwatch ink={props.theme.colors.surface} /> : null}
          </View>
          {props.leads?.[entry.id] ?? null}
          <HappierText style={chosen ? text.captionStrong : text.caption}>{entry.label}{entry.detail
            ? <>{'\u00a0'}<HappierText tabularNumbers style={text.captionStrong}>{entry.detail}</HappierText></> : null}</HappierText>
        </>;
        const row = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: HAPPIER_DATA_METRICS.axisGapPx };
        const pressLabel = props.seriesPressLabel ? props.seriesPressLabel(entry, chosen) : entry.label;
        const press = pressLabel === null ? undefined : props.onSeriesPress;
        return press ? <HappierPressable key={entry.id} testID={props.testID ? `${props.testID}-series-${entry.id}` : undefined}
          accessibilityLabel={pressLabel ?? entry.label} selected={chosen}
          onPress={() => press(entry.id)} style={row}>{key}</HappierPressable> : <View key={entry.id} style={row}>{key}</View>;
      })}
      {gapKey ? <View testID={props.testID ? `${props.testID}-gap-key` : undefined}
        style={{ flexDirection: 'row', alignItems: 'center', gap: HAPPIER_DATA_METRICS.axisGapPx }}>
        <View style={{ width: 8, height: 8, borderRadius: 2, overflow: 'hidden' }}>
          <HatchSwatch ink={props.theme.colors.secondaryText} />
        </View>
        <HappierText style={text.caption}>{gapKey}</HappierText>
      </View> : null}
      {partialKey ? <View testID={props.testID ? `${props.testID}-partial-key` : undefined}
        style={{ flexDirection: 'row', alignItems: 'center', gap: HAPPIER_DATA_METRICS.axisGapPx }}>
        <View style={{ width: HAPPIER_DATA_METRICS.legendSwatchPx, height: HAPPIER_DATA_METRICS.legendSwatchPx, borderRadius: HAPPIER_DATA_METRICS.legendSwatchRadiusPx,
          overflow: 'hidden', backgroundColor: props.theme.colors.secondaryText }}>
          <HatchSwatch ink={props.theme.colors.surface} />
        </View>
        <HappierText style={text.caption}>{partialKey}</HappierText>
      </View> : null}
      {toggleInLegend ? valuesToggle : null}
    </View>;
    })() : null}
    {props.summary ? <HappierText style={text.caption} tabularNumbers>{props.summary}</HappierText> : null}
    </>}
    {valuesLabel && !toggleInLegend ? props.pending
      // The toggle's room is held, undrawn and inert, until there are values to open.
      ? <View aria-hidden pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ opacity: 0 }}>{valuesToggle}</View>
      : valuesToggle : null}
    {valuesFillRoom ? null : exactValues}
  </View>;
}
