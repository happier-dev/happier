import { createContext, useContext, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { ClipPath, Defs, Path, Svg } from 'react-native-svg';
import { resolvePointerClientPoint } from '../layout/resize/resolvePointerClientPoint.js';
import { HappierPressable, isKeyboardGeneratedClick } from '../interaction/Pressable.js';
import { HAPPIER_FOCUS_RING_DELEGATED_STYLE } from '../interaction/focusVisible.js';
import type { HappierGestureResponderEvent, HappierStyleProp } from '../portableTypes.js';

/** Caller-owned wording and exact values; the chart owns only the mark's geometry. */
export type HappierChartDatum = Readonly<{
  label: string;
  value: string;
  subtitle?: string;
  /** Accessible name for a trigger that also reads the figure's caption and comparison. */
  accessibilityLabel?: string;
  color?: string;
  placement?: 'top' | 'bottom';
  /** Repeated marks of one datum keep one keyboard/screen-reader target. */
  keyboard?: boolean;
}>;

export type HappierChartDatumInteraction = Readonly<{
  onHoverChange: (hovered: boolean) => void;
  onFocusChange: (focused: boolean) => void;
  onPress: () => void;
  describedBy?: string;
}>;
export type HappierChartDatumTrigger = (interaction: HappierChartDatumInteraction) => ReactNode;
export type ChartControlOptions = Readonly<{
  interaction?: HappierChartDatumInteraction;
  accessibilityLabel?: string;
  testID?: string;
}>;
export type ChartDatumControl = (options?: ChartControlOptions) => ReactNode;

/** Horizontal chart traversal follows the plotted order and stops at its edges. */
export function resolveChartColumnKey(key: string, index: number, length: number): number | null {
  switch (key) {
    case 'ArrowLeft': return Math.max(0, index - 1);
    case 'ArrowRight': return Math.min(length - 1, index + 1);
    case 'Home': return 0;
    case 'End': return length - 1;
    default: return null;
  }
}
export type HappierChartDatumRenderer = (datum: HappierChartDatum, visual: ReactNode, testID?: string, renderTrigger?: HappierChartDatumTrigger) => ReactNode;

const ChartDatumRenderer = createContext<HappierChartDatumRenderer | null>(null);
const IDLE_INTERACTION: HappierChartDatumInteraction = { onHoverChange: () => {}, onFocusChange: () => {}, onPress: () => {} };

/** Consumers with an existing accessibility owner keep their static semantics until interactions are bound. */
export function useChartInteractionAvailable() {
  return useContext(ChartDatumRenderer) !== null;
}

/** Static images retain their name; interactive drawings expose each datum rather than hiding it in an image group. */
export function ChartDrawing(props: Readonly<{ children: ReactNode; accessibilityLabel: string; style?: HappierStyleProp; testID?: string }>) {
  const render = useContext(ChartDatumRenderer);
  return <View testID={props.testID} style={props.style} accessible={!render} accessibilityRole={render ? undefined : 'image'} accessibilityLabel={props.accessibilityLabel}>
    {props.children}
  </View>;
}

/** Binds the host's existing popover owner once for all chart and inline data targets below it. */
export function ChartInteractionProvider(props: Readonly<{ renderDatum: HappierChartDatumRenderer; children: ReactNode }>) {
  return <ChartDatumRenderer.Provider value={props.renderDatum}>{props.children}</ChartDatumRenderer.Provider>;
}

/** An inline datum keeps its visual composition; the host supplies interaction and the popover. */
export function ChartDatum(props: Readonly<{ datum: HappierChartDatum; children: ReactNode; testID?: string; renderTrigger?: HappierChartDatumTrigger }>) {
  const render = useContext(ChartDatumRenderer);
  const renderTrigger = props.renderTrigger;
  return <>{render ? render(props.datum, <ChartDatumRenderer.Provider value={null}>{props.children}</ChartDatumRenderer.Provider>, props.testID,
    renderTrigger ? interaction => <ChartDatumRenderer.Provider value={null}>{renderTrigger(interaction)}</ChartDatumRenderer.Provider> : undefined)
    : props.renderTrigger ? props.renderTrigger(IDLE_INTERACTION) : props.children}</>;
}

export type ChartMarkBounds = Readonly<{ x: number; y: number; width: number; height: number }>;
type ChartCoordinateSpace = Readonly<{ width: number; height: number }>;

export function chartMarkPosition(bounds: ChartMarkBounds, space?: ChartCoordinateSpace) {
  return space ? {
    left: `${bounds.x / space.width * 100}%` as const,
    top: `${bounds.y / space.height * 100}%` as const,
    width: `${bounds.width / space.width * 100}%` as const,
    height: `${bounds.height / space.height * 100}%` as const,
  } : { left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height };
}

/** A transparent target in the drawing's coordinates, beside (never inside) its SVG. */
export function ChartMark(props: Readonly<{
  datum: HappierChartDatum;
  bounds: ChartMarkBounds;
  /** SVG viewBox coordinates when the drawing scales to its container. */
  coordinateSpace?: ChartCoordinateSpace;
  testID?: string;
}>) {
  const render = useContext(ChartDatumRenderer);
  if (!render) return null;
  return <View style={{ position: 'absolute', ...chartMarkPosition(props.bounds, props.coordinateSpace) }}>
    <ChartDatum datum={props.datum} testID={props.testID}><View style={{ width: '100%', aspectRatio: props.bounds.width / props.bounds.height }} /></ChartDatum>
  </View>;
}

export function chartBoundsContain(bounds: ChartMarkBounds, x: number, y: number) {
  return x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height;
}

export function findTopChartMark<T extends Readonly<{ bounds: ChartMarkBounds }>>(
  marks: readonly T[], x: number, y: number,
) {
  for (let index = marks.length - 1; index >= 0; index--) {
    const mark = marks[index]!;
    if (chartBoundsContain(mark.bounds, x, y)) return mark;
  }
  return undefined;
}

export type ChartPlotHit = Readonly<{
  key: string;
  bounds: ChartMarkBounds;
  datum: HappierChartDatum;
  testID?: string;
}>;

/**
 * The drawn width ÷ height of a mark. A scaled drawing need not scale its axes alike (a flexible grid counts x in
 * pixels and y in rows), so its plot-unit bounds say nothing about the drawn shape until the drawn plot size is known.
 */
function drawnMarkAspect(bounds: ChartMarkBounds, space?: ChartCoordinateSpace, drawn?: ChartCoordinateSpace | null) {
  return space && drawn && drawn.width > 0 && drawn.height > 0
    ? (bounds.width / space.width * drawn.width) / (bounds.height / space.height * drawn.height)
    : bounds.width / bounds.height;
}

function ChartPlotTooltipAnchor(props: Readonly<{
  interaction: HappierChartDatumInteraction;
  intent: Readonly<{ press: boolean }> | 'focus';
  bounds: ChartMarkBounds;
  /** Width ÷ height of the mark as drawn: the host's popover anchors to this box and refuses one under 1 px. */
  aspect: number;
  describeControl?: (id: string | undefined) => void;
}>) {
  const { intent, describeControl } = props;
  const interaction = useRef(props.interaction);
  interaction.current = props.interaction;
  useEffect(() => {
    if (intent === 'focus') interaction.current.onFocusChange(true);
    else if (intent.press) interaction.current.onPress();
    else interaction.current.onHoverChange(true);
  }, [intent]);
  useEffect(() => {
    describeControl?.(props.interaction.describedBy);
    return () => describeControl?.(undefined);
  }, [describeControl, props.interaction.describedBy]);
  return <View pointerEvents="none" style={{ width: '100%', aspectRatio: props.aspect }} />;
}

function ChartPlotInspection(props: Readonly<{ hitKey: string | null; onInspect: (key: string | null) => void }>) {
  const { hitKey, onInspect } = props;
  useEffect(() => { onInspect(hitKey); }, [hitKey, onInspect]);
  return null;
}

/** A dense drawing uses one pointer target. Only the inspected mark mounts the host tooltip. */
export function ChartPlotHitTarget(props: Readonly<{
  width: number;
  height: number;
  /** The plotted coordinate space scales with its container. */
  scaled?: boolean;
  hitAt: (x: number, y: number) => ChartPlotHit | undefined;
  testID?: string;
  onSelect?: (key: string) => void;
  /** A press opens the mark instead of keeping its reading open; a finger that stays reads it. */
  onOpen?: (key: string) => void;
  /** The mark being read, by pointer, focus or a finger that stays; `null` when none is. */
  onInspect?: (key: string | null) => void;
  /** Reuses the plot's pressable while the caller moves the focused mark through its own geometry. */
  keyboard?: Readonly<{ hit: ChartPlotHit; move: (key: string) => boolean; selected?: boolean; nativeAdjustable?: boolean }>;
}>) {
  const enabled = useChartInteractionAvailable();
  const { keyboard, onSelect, onOpen, onInspect } = props;
  const plot = useRef<View>(null);
  const [selection, setSelection] = useState<Readonly<{
    point?: Readonly<{ x: number; y: number }>; key: string; press: boolean;
  }> | null>(null);
  const [focused, setFocused] = useState(false);
  const [describedBy, setDescribedBy] = useState<string>();
  const size = useRef<ChartCoordinateSpace | null>(null);
  const space = props.scaled ? { width: props.width, height: props.height } : undefined;
  if (!enabled && !keyboard && !onSelect && !onOpen) return null;
  const pointerHit = selection?.point ? props.hitAt(selection.point.x, selection.point.y) : undefined;
  const activeHit = pointerHit?.key === selection?.key ? pointerHit : undefined;
  const keyboardPress = selection && !selection.point && keyboard?.hit.key === selection.key ? keyboard.hit : undefined;
  const focusedHit = focused ? keyboard?.hit : undefined;
  const shown = activeHit ?? keyboardPress ?? focusedHit;
  const intent = activeHit || keyboardPress ? selection : focusedHit ? 'focus' : null;
  const select = (hit: ChartPlotHit | undefined, point: Readonly<{ x: number; y: number }> | undefined, press = false) => {
    if (press && hit) onSelect?.(hit.key);
    if (!enabled || (!press && selection?.key === hit?.key && !selection?.press)) return;
    setSelection(previous => !hit ? null : !press && previous?.key === hit.key && !previous.press
      ? previous : { point, key: hit.key, press });
  };
  const toPlotPoint = (x: number, y: number, actual?: ChartCoordinateSpace | null) =>
    space && actual && actual.width > 0 && actual.height > 0
      ? { x: x / actual.width * space.width, y: y / actual.height * space.height }
      : { x, y };
  // The drawn plot size on web, read where a reading opens (a pointer or focus), so its anchor takes the drawn shape.
  const readDrawnPlot = () => {
    const placement = (plot.current as (View & { getBoundingClientRect?: () => DOMRect }) | null)?.getBoundingClientRect?.();
    if (space && placement && placement.width > 0 && placement.height > 0) size.current = { width: placement.width, height: placement.height };
    return placement;
  };
  const webPoint = (event: unknown) => {
    const placement = readDrawnPlot();
    const point = resolvePointerClientPoint(event);
    return placement && point.x !== null && point.y !== null ? toPlotPoint(point.x - placement.left, point.y - placement.top, placement) : undefined;
  };
  const move: NonNullable<ComponentProps<typeof View>['onPointerMove']> = event => {
    if (!enabled || event.nativeEvent.pointerType === 'touch') return;
    const point = webPoint(event);
    if (point) select(props.hitAt(point.x, point.y), point);
  };
  const pressedPoint = (event?: HappierGestureResponderEvent) => {
    const native = event?.nativeEvent as Readonly<{ locationX?: unknown; locationY?: unknown }> | undefined;
    return webPoint(event) ?? (typeof native?.locationX === 'number' && typeof native.locationY === 'number'
      ? toPlotPoint(native.locationX, native.locationY, size.current)
      : undefined);
  };
  const activate = (hit: ChartPlotHit | undefined, point?: Readonly<{ x: number; y: number }>) => {
    if (onOpen) { if (hit) onOpen(hit.key); } else select(hit, point, true);
  };
  const press = (event?: HappierGestureResponderEvent) => {
    if (keyboard && isKeyboardGeneratedClick(event)) { activate(keyboard.hit); return; }
    const point = pressedPoint(event);
    activate(point ? props.hitAt(point.x, point.y) : keyboard?.hit, point);
  };
  const longPress = onOpen === undefined ? undefined : (event?: HappierGestureResponderEvent) => {
    const point = pressedPoint(event);
    if (point) select(props.hitAt(point.x, point.y), point, true);
  };
  const targetStyle = { width: '100%', height: '100%' } as const;
  const keyboardDatum = keyboard?.hit.datum;
  return <View ref={plot} testID={props.testID} style={{ position: 'absolute', left: 0, top: 0,
    width: space ? '100%' : props.width, height: space ? '100%' : props.height }}
    onLayout={space && Platform.OS !== 'web' ? event => { size.current = event.nativeEvent.layout; } : undefined}
    onPointerEnter={move} onPointerMove={move}
    onPointerLeave={event => { if (event.nativeEvent.pointerType !== 'touch') setSelection(null); }}>
    {keyboard && keyboardDatum ? <HappierPressable testID={keyboard.hit.testID}
      accessibilityRole="button" accessibilityLabel={keyboardDatum.accessibilityLabel ?? `${keyboardDatum.label}: ${keyboardDatum.value}`}
      describedById={shown?.key === keyboard.hit.key ? describedBy : undefined} selected={keyboard.selected}
      accessibilityActions={keyboard.nativeAdjustable ? [{ name: 'increment' }, { name: 'decrement' }] : undefined}
      onAccessibilityAction={keyboard.nativeAdjustable ? ({ nativeEvent }) => {
        const { actionName } = nativeEvent;
        if ((actionName === 'increment' || actionName === 'decrement') && keyboard.move(actionName)) setSelection(null);
      } : undefined}
      preserveFocusOnPress style={[targetStyle, HAPPIER_FOCUS_RING_DELEGATED_STYLE]} onPress={press}
      {...(longPress === undefined ? {} : { onLongPress: longPress })}
      onFocusChange={next => {
        if (next) readDrawnPlot();
        setFocused(next);
        setSelection(null);
        if (next) onSelect?.(keyboard.hit.key);
      }}
      onKeyDown={key => {
        if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
          activate(keyboard.hit);
        } else if (keyboard.move(key)) setSelection(null);
        else return false;
        return true;
      }} />
      : <Pressable accessible={false} focusable={false} tabIndex={-1} aria-hidden style={targetStyle} onPress={press} />}
    {onInspect ? <ChartPlotInspection hitKey={shown?.key ?? null} onInspect={onInspect} /> : null}
    {enabled && shown && intent ? <View key={shown.key} pointerEvents="none"
      style={{ position: 'absolute', ...chartMarkPosition(shown.bounds, space) }}>
      <ChartDatum datum={shown.datum} testID={keyboard?.hit.testID === shown.testID ? undefined : shown.testID}
        renderTrigger={interaction => <ChartPlotTooltipAnchor interaction={interaction} intent={intent} bounds={shown.bounds}
          aspect={drawnMarkAspect(shown.bounds, space, size.current)}
          describeControl={keyboard ? setDescribedBy : undefined} />}>
        {null}
      </ChartDatum>
    </View> : null}
  </View>;
}

/** One interaction for a complete curve, using its existing SVG geometry rather than a rectangular hit area. */
export function ChartPathMark(props: Readonly<{
  datum: HappierChartDatum;
  d: string;
  transform?: string;
  clipPathD?: string;
  bounds: ChartMarkBounds;
  strokeWidth: number;
  hitMode?: 'stroke' | 'fill';
  /** Native keyboard/screen-reader focus stays at a representative point on the curve. */
  focusBounds?: ChartMarkBounds;
  coordinateSpace?: ChartCoordinateSpace;
  testID?: string;
}>) {
  const render = useContext(ChartDatumRenderer);
  const clipId = `chart-datum-${useId().replace(/[^a-zA-Z0-9_-]/gu, '')}`;
  if (!render) return null;
  const { bounds } = props;
  const focus = props.focusBounds ?? bounds;
  return <View pointerEvents="box-none" style={{ position: 'absolute', ...chartMarkPosition(bounds, props.coordinateSpace) }}>
    <ChartDatum datum={props.datum} testID={props.testID} renderTrigger={interaction => <View pointerEvents="box-none" style={{ width: '100%', aspectRatio: bounds.width / bounds.height }}>
      <Svg role="group" aria-hidden={props.datum.keyboard === false ? true : undefined} accessibilityLabel={`${props.datum.label}: ${props.datum.value}`} width="100%" height="100%" viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`} pointerEvents="box-none"
        style={Platform.OS === 'web' ? { pointerEvents: 'none', overflow: 'hidden' } : { overflow: 'hidden' }}>
        {props.clipPathD ? <Defs><ClipPath id={clipId}><Path d={props.clipPathD} /></ClipPath></Defs> : null}
        {/* RNW's createElement turns role=button into HTML button even for RN-SVG Path; a DOM path retains SVG geometry. */}
        {Platform.OS === 'web' ? <path d={props.d} transform={props.transform} clipPath={props.clipPathD ? `url(#${clipId})` : undefined} fill={props.hitMode === 'fill' ? 'transparent' : 'none'} stroke={props.hitMode === 'fill' ? 'none' : 'transparent'} strokeWidth={props.strokeWidth} style={{ pointerEvents: props.hitMode ?? 'stroke' }}
          data-testid={props.testID} role="button" tabIndex={props.datum.keyboard === false ? -1 : 0} aria-label={`${props.datum.label}: ${props.datum.value}`} aria-hidden={props.datum.keyboard === false ? true : undefined} aria-describedby={interaction.describedBy}
          onMouseEnter={() => interaction.onHoverChange(true)} onMouseLeave={() => interaction.onHoverChange(false)}
          onFocus={() => interaction.onFocusChange(true)} onBlur={() => interaction.onFocusChange(false)} onClick={interaction.onPress}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); interaction.onPress(); } }} />
          : <Path d={props.d} transform={props.transform} clipPath={props.clipPathD ? `url(#${clipId})` : undefined} fill={props.hitMode === 'fill' ? 'transparent' : 'none'} stroke={props.hitMode === 'fill' ? 'none' : 'transparent'} strokeWidth={props.strokeWidth} accessible={false} onPress={interaction.onPress} testID={props.testID ? `${props.testID}.path` : undefined} />}
      </Svg>
      {Platform.OS !== 'web' && props.datum.keyboard !== false ? <Pressable pointerEvents="none" testID={props.testID} accessibilityRole="button" accessibilityLabel={`${props.datum.label}: ${props.datum.value}`}
        accessible focusable aria-describedby={interaction.describedBy} onFocus={() => interaction.onFocusChange(true)} onBlur={() => interaction.onFocusChange(false)} onPress={interaction.onPress}
        onHoverIn={() => interaction.onHoverChange(true)} onHoverOut={() => interaction.onHoverChange(false)}
        style={{ position: 'absolute', left: focus.x - bounds.x, top: focus.y - bounds.y, width: focus.width, height: focus.height }} /> : null}
    </View>}>{null}</ChartDatum>
  </View>;
}
