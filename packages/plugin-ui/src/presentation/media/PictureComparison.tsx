import { useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { Image, Platform, ScrollView, View, type DimensionValue, type GestureResponderEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ViewStyle } from 'react-native';
import { Path, Svg } from 'react-native-svg';

import { useOptionalHappierUiAccessibility, useOptionalHappierUiTheme } from '../../environment/context.js';
import { HAPPIER_MOTION_V1 } from '../interaction/motion.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { HappierText } from '../text/Text.js';
import { resolveHappierTypeScale } from '../text/typeScale.js';
import type { HappierPortableStyle } from '../portableTypes.js';
import {
  pictureComparisonLength, pictureComparisonPlaceOnPage, pictureComparisonWindow,
  type PictureComparisonExtent, type PictureComparisonPlace, type PictureComparisonWindow,
} from './pictureComparisonFrame.js';

export type HappierPictureComparisonView = 'side' | 'slider' | 'before' | 'after';

export type HappierPictureComparisonSide = Readonly<{
  /** What the picture is, and the name assistive technology reads: “Design”, “Built 3”, “Before”. */
  label: string;
  /** What else tells it apart: “version 4”, “in the Browser”. */
  detail?: string;
  /** The host's own line in place of label and detail. */
  caption?: ReactNode;
  /** The size of the page this side shows; `top` when a picture begins further down the page. */
  size: PictureComparisonExtent;
  /** A picture by address, or a drawing that fills its frame. Nothing yet: `placeholder` stands in the frame. */
  picture?: string | Readonly<{ draw: (coveredShare?: number) => ReactNode }>;
  placeholder?: ReactNode;
  /** Said where the page goes on and this picture doesn't: “Not seen”. */
  uncovered?: string;
  /** Drawn over the picture and moving with it. */
  overlay?: ReactNode;
}>;

export type HappierPictureComparisonMark = Readonly<{
  id: string;
  label: string;
  accessibilityLabel: string;
  /** In shares of the After picture, 0 to 1. */
  place: PictureComparisonPlace;
  quiet?: boolean;
}>;

export type HappierPictureComparisonColors = Readonly<{
  text: string; secondaryText: string;
  /** Behind a picture that is shorter than the other one. */
  inset: string;
  edge: string;
  mark: string; onMark: string;
  /** The divider and its handle. */
  handle: string; onHandle: string;
}>;

export type HappierPictureComparisonProps = Readonly<{
  before: HappierPictureComparisonSide;
  after: HappierPictureComparisonSide;
  view: HappierPictureComparisonView;
  colors: HappierPictureComparisonColors;
  /** The tallest a picture is drawn. A page longer than its `screen` is as wide as that screen and scrolls inside, both pictures together. */
  maxHeight?: number;
  marks?: readonly HappierPictureComparisonMark[];
  /** The mark both pictures move to. */
  selectedMarkId?: string;
  onMarkPress?: (id: string) => void;
  /** A place on the After picture both move to, when no mark is selected. */
  lookAt?: PictureComparisonPlace;
  /** The narrowest frame (width over height); a longer page scrolls inside it. */
  narrowestFrame?: number;
  /** The captions stay while the pictures scroll under them, on this colour. */
  captionBackdrop?: string;
  /** The name of the divider: “Compare the design and Built 3”. */
  sliderLabel: string;
  testID?: string;
}>;

const SIDE_MAX_WIDTH = 540;
const SIDE_MIN_WIDTH = 316;
const PHONE_WIDTH = 340;
/** Narrower than this, both captions fit on one line by name only. */
const CAPTIONS_WIDTH = 280;
const RADIUS = 12;
const KNOB = 30;
const MARK = 24;
/** From the corner of a place to the middle of its number, and from the frame's edge to it. */
const MARK_OUT = 8;
const MARK_EDGE = 16;
const STEP = 5;
/** The handle stays low, where it covers less of what is compared. */
const KNOB_AT = '80%';
const MARK_HIT_REACH = { top: 10, right: 10, bottom: 10, left: 10 } as const;

const percent = (share: number) => `${Number((share * 100).toFixed(4))}%` as DimensionValue;
const FILL = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } as const satisfies ViewStyle;

/** Two pictures of the same thing: beside each other, one over the other under a divider, or one at a time. */
export function HappierPictureComparison(props: HappierPictureComparisonProps) {
  const { before, after, view, colors } = props;
  const [split, setSplit] = useState(50);
  const reducedMotion = useOptionalHappierUiAccessibility()?.reducedMotion ?? prefersReducedMotion();
  const selected = props.marks?.find(({ id }) => id === props.selectedMarkId);
  const place = selected?.place ?? props.lookAt;
  const length = pictureComparisonLength([before.size, after.size]);
  const window = pictureComparisonWindow(length, place && pictureComparisonPlaceOnPage(place, after.size), props.narrowestFrame, before.size.width);
  const shape = Math.max(window.width / window.height, place ? 0 : props.narrowestFrame ?? before.size.width / (before.size.screen ?? Infinity));
  const fitted = props.maxHeight === undefined ? undefined : props.maxHeight * shape;
  const together = useScrollTogether();
  const travel = Platform.OS === 'web' && !reducedMotion ? TRAVEL : undefined;
  const frame = { shape, window, colors, travel } as const;
  const stay = props.captionBackdrop && Platform.OS === 'web'
    ? { position: 'sticky', top: -8, zIndex: 6, paddingTop: 8, marginTop: -8, backgroundColor: props.captionBackdrop } as unknown as ViewStyle : undefined;
  const marks = <Marks marks={props.marks} selectedId={props.selectedMarkId} after={after.size} window={window} colors={colors} travel={travel} onPress={props.onMarkPress}
    width={Math.min(fitted ?? PHONE_WIDTH, view === 'side' ? SIDE_MAX_WIDTH : Infinity)} />;

  if (view === 'slider') return (
    <View testID={props.testID} style={{ width: '100%', maxWidth: fitted, marginHorizontal: 'auto' }}>
      <View style={[{ flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingBottom: 8 }, stay]}>
        {[before, after].map((side, index) => <Caption key={index} colors={colors} side={(fitted ?? Infinity) < CAPTIONS_WIDTH ? { ...side, detail: undefined } : side} />)}
      </View>
      <Slider {...props} frame={frame} split={split} setSplit={setSplit} scroll={together.after}>{marks}</Slider>
    </View>
  );
  const figure = (side: HappierPictureComparisonSide, isAfter: boolean) => (
    <View key={isAfter ? 'after' : 'before'} role="figure" aria-label={side.label} testID={props.testID && `${props.testID}-${isAfter ? 'after' : 'before'}`}
      style={[{ minWidth: 0, width: '100%', maxWidth: Math.min(fitted ?? Infinity, view === 'side' ? SIDE_MAX_WIDTH : Infinity) },
        view === 'side' ? { flexGrow: 1, flexShrink: 1, flexBasis: fitted === undefined ? SIDE_MIN_WIDTH : Math.min(SIDE_MIN_WIDTH, fitted) } : { alignSelf: 'center' }]}>
      <View style={[{ paddingBottom: 8 }, stay]}><Caption side={side} colors={colors} centred /></View>
      <Frame {...frame}>{side.picture === undefined ? <View style={FILL}>{side.placeholder}</View>
        : <Page window={window} scroll={isAfter ? together.after : together.before}>
          <Picture side={side} {...frame} />
          {isAfter ? marks : null}
        </Page>}</Frame>
    </View>
  );
  if (view !== 'side') return <View testID={props.testID} style={{ width: '100%' }}>{view === 'before' ? figure(before, false) : figure(after, true)}</View>;
  return <View testID={props.testID} style={{ width: '100%', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 24 }}>
    {figure(before, false)}{figure(after, true)}
  </View>;
}

type FrameProps = Readonly<{ shape: number; window: PictureComparisonWindow; colors: HappierPictureComparisonColors; travel: ViewStyle | undefined }>;

const TRAVEL = {
  transitionProperty: 'left, top, width, height',
  transitionDuration: `${HAPPIER_MOTION_V1.slowMs}ms`,
  transitionTimingFunction: HAPPIER_MOTION_V1.standardEasingCss,
} as unknown as ViewStyle;

function prefersReducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** A drawn page (Design's editor) has its own type and no Happier theme around it. */
function MetaText({ style, strong, ...props }: Readonly<{ style: HappierPortableStyle; strong?: boolean; numberOfLines?: number; children: ReactNode }>) {
  const themed = useOptionalHappierUiTheme() !== null;
  return themed ? <HappierText {...props} variant="meta" emphasis={strong ? 'semiBold' : undefined} style={style} />
    : <HappierText {...props} style={{ ...PLAIN_META, ...(strong ? { fontWeight: '600' } : {}), ...style }} />;
}

const { fontSize, lineHeight } = resolveHappierTypeScale('meta', Platform.OS);
const PLAIN_META: HappierPortableStyle = { fontSize, lineHeight, ...(Platform.OS === 'web' ? { fontFamily: 'inherit' } : {}) };

function Caption({ side, colors, centred }: Readonly<{ side: HappierPictureComparisonSide; colors: HappierPictureComparisonColors; centred?: boolean }>) {
  if (side.caption !== undefined) return side.caption;
  return <MetaText numberOfLines={1} style={{ color: colors.secondaryText, ...(centred ? { textAlign: 'center' } : {}) }}>
    <MetaText strong style={{ color: colors.text }}>{side.label}</MetaText>
    {side.detail ? ` · ${side.detail}` : ''}
  </MetaText>;
}

function Frame({ shape, colors, children }: FrameProps & Readonly<{ children: ReactNode }>) {
  return <View style={{ width: '100%', aspectRatio: shape, borderRadius: RADIUS, overflow: 'hidden', backgroundColor: colors.inset,
    boxShadow: `0 0 0 1px ${colors.edge}, 0 12px 32px -18px rgba(0,0,0,.25)` }}>{children}</View>;
}

type Scroll = Readonly<{ ref: (scroller: ScrollView | null) => void; onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void }>;

/** The two pictures scroll as one, and the one that is shown next begins where the other was left. */
function useScrollTogether() {
  const [together] = useState(() => {
    const scrollers: Partial<Record<'before' | 'after', ScrollView>> = {};
    const answered: Partial<Record<'before' | 'after', number>> = {};
    let at = 0;
    const move = (side: 'before' | 'after') => { answered[side] = at; scrollers[side]?.scrollTo({ y: at, animated: false }); };
    const scroll = (side: 'before' | 'after', other: 'before' | 'after'): Scroll => ({
      ref: (scroller) => { if (scroller) { scrollers[side] = scroller; if (at) move(side); } else delete scrollers[side]; },
      onScroll: ({ nativeEvent }) => {
        const { y } = nativeEvent.contentOffset;
        const own = Math.abs((answered[side] ?? NaN) - y) < 1;
        delete answered[side];
        if (own) return;
        at = y;
        move(other);
      },
    });
    return { before: scroll('before', 'after'), after: scroll('after', 'before') };
  });
  return together;
}

/** What a frame shows; longer than the frame, it scrolls. */
function Page({ window, scroll, style, children }: Readonly<{ window: PictureComparisonWindow; scroll: Scroll; style?: ViewStyle; children: ReactNode }>) {
  return <ScrollView {...scroll} scrollEventThrottle={16} nestedScrollEnabled showsVerticalScrollIndicator={false} style={[FILL, style]}
    contentContainerStyle={{ width: '100%', aspectRatio: window.width / window.height }}>{children}</ScrollView>;
}

function Picture({ side, window, travel, colors, coveredShare }: FrameProps & Readonly<{ side: HappierPictureComparisonSide; coveredShare?: number }>) {
  const { width, height, top = 0 } = side.size;
  if (side.picture === undefined) return <View style={FILL}>{side.placeholder}</View>;
  const end = ((top + height) / width - window.y) / window.height;
  return <>
  {side.uncovered && end < 0.94 ? <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, top: percent(Math.max(0, end)), alignItems: 'center', justifyContent: 'center', padding: 8 }}>
    <MetaText style={{ color: colors.secondaryText, textAlign: 'center' }}>{side.uncovered}</MetaText>
  </View> : null}
  <View style={[{ position: 'absolute', left: percent(-window.x / window.width), top: percent((top / width - window.y) / window.height),
    width: percent(1 / window.width), height: percent(height / width / window.height) }, travel]}>
    {typeof side.picture === 'string'
      ? <Image source={{ uri: side.picture }} accessibilityLabel={side.label} resizeMode="stretch" style={{ width: '100%', height: '100%' }} />
      : side.picture.draw(coveredShare)}
    {side.overlay ? <View style={[FILL, { pointerEvents: 'box-none' }]}>{side.overlay}</View> : null}
  </View>
  </>;
}

/** Outside the preferred end of a place, else outside its other end, else at the preferred one and whole inside the frame. */
function beside(preferred: number, other: number, out: number, edge: number, direction: 1 | -1) {
  const whole = (at: number) => at >= edge && at <= 1 - edge;
  const first = preferred + direction * out;
  const second = other - direction * out;
  return whole(first) ? first : whole(second) ? second : Math.min(Math.max(first, edge), 1 - edge);
}

function Marks({ marks, selectedId, after, window, colors, travel, onPress, width }: Readonly<{
  marks: readonly HappierPictureComparisonMark[] | undefined; selectedId: string | undefined; after: PictureComparisonExtent;
  window: PictureComparisonWindow; colors: HappierPictureComparisonColors; travel: ViewStyle | undefined; onPress: ((id: string) => void) | undefined;
  /** About how wide the frame is drawn. */
  width: number;
}>) {
  const across = (pixels: number) => pixels / width;
  const down = (pixels: number) => pixels / width * window.width / window.height;
  return marks?.map((mark) => {
    const place = pictureComparisonPlaceOnPage(mark.place, after);
    const [left, right] = [place.x, place.x + place.width].map((x) => (x - window.x) / window.width) as [number, number];
    const [top, bottom] = [place.y, place.y + place.height].map((y) => (y - window.y) / window.height) as [number, number];
    // Another place is being looked at: this one is outside the frame.
    if (right < 0 || left > 1 || bottom < 0 || top > 1) return null;
    // The number touches a corner of its place and leaves the place itself free: above it and to the right, where there is room.
    const x = beside(right, left, across(MARK_OUT), across(MARK_EDGE), 1);
    const y = beside(top, bottom, down(MARK_OUT), down(MARK_EDGE), -1);
    const on = mark.id === selectedId;
    return <View key={mark.id} style={[{ position: 'absolute', zIndex: 5, width: 0, height: 0,
      left: percent(x), top: percent(y) }, travel]}>
      <HappierPressable accessibilityLabel={mark.accessibilityLabel} selected={on} hitReach={MARK_HIT_REACH}
        onPress={() => onPress?.(mark.id)}
        style={{ position: 'absolute', left: -MARK / 2, top: -MARK / 2, width: MARK, height: MARK, borderRadius: MARK / 2, alignItems: 'center', justifyContent: 'center',
          backgroundColor: colors.mark, opacity: mark.quiet ? 0.6 : 1,
          boxShadow: on ? `0 0 0 2px #fff, 0 0 0 4px ${colors.mark}` : '0 0 0 2px #fff, 0 2px 6px rgba(0,0,0,.3)' }}>
        <MetaText strong style={{ color: colors.onMark }}>{mark.label}</MetaText>
      </HappierPressable>
    </View>;
  }) ?? null;
}

function Slider({ before, after, colors, sliderLabel, testID, frame, split, setSplit, scroll, children }: HappierPictureComparisonProps & Readonly<{
  frame: FrameProps; split: number; setSplit: Dispatch<SetStateAction<number>>; scroll: Scroll; children: ReactNode;
}>) {
  const box = useRef<View>(null);
  const to = (value: number) => setSplit(Math.max(0, Math.min(100, value)));
  const by = (step: number) => setSplit((value) => Math.max(0, Math.min(100, value + step)));
  const follow = (event: GestureResponderEvent) => {
    const at = (box.current as unknown as Pick<Element, 'getBoundingClientRect'> | null)?.getBoundingClientRect();
    if (at?.width) to((event.nativeEvent.pageX - (Platform.OS === 'web' ? globalThis.scrollX : 0) - at.left) / at.width * 100);
  };
  const keys = {
    tabIndex: 0,
    onKeyDown: (event: Readonly<{ key?: string; nativeEvent?: Readonly<{ key?: string }>; preventDefault(): void }>) => {
      const key = event.key ?? event.nativeEvent?.key;
      if (key === 'ArrowLeft' || key === 'ArrowDown') by(-STEP);
      else if (key === 'ArrowRight' || key === 'ArrowUp') by(STEP);
      else if (key === 'Home') to(0);
      else if (key === 'End') to(100);
      else return;
      event.preventDefault();
    },
  } as object;
  const covered = split / 100;
  // The divider stands out on dark and light pictures alike.
  const rim = (strength: number) => Platform.OS === 'web' ? `color-mix(in srgb, ${colors.onHandle} ${strength}%, transparent)` : `rgba(0,0,0,${strength / 100})`;
  return <View ref={box} testID={testID && `${testID}-slider`} style={[{ position: 'relative' }, WEB_SLIDER]}
    onStartShouldSetResponder={() => true} onMoveShouldSetResponder={() => true}
    // A finger may only be about to scroll the page: the divider follows its movement and its tap, not its first touch.
    onResponderMove={follow} onResponderRelease={follow}>
    <Frame {...frame}><Page window={frame.window} scroll={scroll} style={WEB_SLIDER_TOUCH}>
      <Picture side={before} {...frame} />
      <View testID={testID && `${testID}-after`} style={Platform.OS === 'web' ? [FILL, { clipPath: `inset(0 0 0 ${split}%)`, backgroundColor: colors.inset } as ViewStyle]
        : [FILL, { left: percent(covered), overflow: 'hidden', backgroundColor: colors.inset }]}>
        <View style={Platform.OS === 'web' ? FILL : { position: 'absolute', top: 0, bottom: 0, right: 0, width: percent(1 / Math.max(1 - covered, 0.001)) }}>
          <Picture side={after} {...frame} coveredShare={covered} />
        </View>
      </View>
      {children}
    </Page></Frame>
    <View style={[{ position: 'absolute', zIndex: 4, top: -8, bottom: -8, left: percent(covered), width: 2, marginLeft: -1, backgroundColor: colors.handle, boxShadow: `0 0 0 .5px ${rim(30)}` }]}>
      <View style={{ height: KNOB_AT, marginBottom: -KNOB / 2 }} />
      <View role="slider" aria-label={sliderLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split)}
        accessible accessibilityActions={ADJUST} onAccessibilityAction={({ nativeEvent }) => by(nativeEvent.actionName === 'increment' ? STEP : -STEP)} {...keys}
        style={[{ width: KNOB, height: KNOB, marginLeft: 1 - KNOB / 2, borderRadius: KNOB / 2, alignItems: 'center', justifyContent: 'center',
          backgroundColor: colors.handle, boxShadow: `0 0 0 1px ${rim(14)}, 0 1px 4px rgba(0,0,0,.3)` }, STICKY_KNOB]}>
        <Svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke={colors.onHandle} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
          <Path d="m9 8-4 4 4 4M15 8l4 4-4 4" />
        </Svg>
      </View>
    </View>
  </View>;
}

const ADJUST = [{ name: 'increment' }, { name: 'decrement' }];
/** Up and down still scroll the page under a finger; the handle stays in view on a long one. */
const WEB_SLIDER_TOUCH = Platform.OS === 'web' ? { touchAction: 'pan-y' } as unknown as ViewStyle : undefined;
const WEB_SLIDER = Platform.OS === 'web' ? { ...WEB_SLIDER_TOUCH, cursor: 'ew-resize', userSelect: 'none' } as unknown as ViewStyle : undefined;
const STICKY_KNOB = Platform.OS === 'web' ? { position: 'sticky', top: 12, bottom: 12 } as unknown as ViewStyle : undefined;
