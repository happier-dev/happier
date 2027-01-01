import { useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { Image, Platform, ScrollView, View, type DimensionValue, type GestureResponderEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ViewStyle } from 'react-native';
import { Path, Svg } from 'react-native-svg';

import { useOptionalHappierUiAccessibility, useOptionalHappierUiTheme } from '../../environment/context.js';
import { HAPPIER_MOTION_V1 } from '../interaction/motion.js';
import { HAPPIER_FOCUS_RING_DELEGATED_STYLE, happierFocusRingStyle, isHappierFocusVisible } from '../interaction/focusVisible.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { HappierText } from '../text/Text.js';
import { resolveHappierTypeScale } from '../text/typeScale.js';
import type { HappierPortableStyle } from '../portableTypes.js';
import {
  pictureComparisonLength, pictureComparisonWindow,
  type PictureComparisonExtent, type PictureComparisonLook, type PictureComparisonWindow,
} from './pictureComparisonFrame.js';

/** `small`: both beside each other in a card that opens them, with their names below and nothing to press. */
export type HappierPictureComparisonView = 'side' | 'slider' | 'before' | 'after' | 'small';

export type HappierPictureComparisonSide = Readonly<{
  /** What the picture is, and the name assistive technology reads: “Design”, “Built 3”, “Before”. */
  label: string;
  /** What else tells it apart: “version 4”, “in the Browser”. */
  detail?: string;
  /** The host's own line in place of label and detail; null for none. */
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
  /** This picture shows more than the page, a photo of a phone for one: it has a length and closer looks of its own. */
  apart?: boolean;
  /** This picture's own closer look. */
  look?: PictureComparisonLook;
  /** A line around the frame, in this colour: this picture is being worked on. */
  ring?: string;
}>;

export type HappierPictureComparisonMark = Readonly<{
  id: string;
  label: string;
  accessibilityLabel: string;
  /** Where the number stands, in shares of the After picture, 0 to 1. */
  at: Readonly<{ x: number; y: number }>;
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
  /** The tallest a picture is drawn. A page longer than its `screen` is as wide as the frame and scrolls inside, both pictures together. */
  maxHeight?: number;
  marks?: readonly HappierPictureComparisonMark[];
  selectedMarkId?: string;
  onMarkPress?: (id: string) => void;
  /** The numbers step back and can't be pressed, while the picture itself is worked on. */
  marksQuiet?: boolean;
  /** The part both pictures show, in widths of the picture. Without one they show all of it. */
  look?: PictureComparisonLook;
  /** The narrowest frame (width over height), and the narrowest of a closer look. */
  narrowestFrame?: number;
  narrowestLook?: number;
  /** The captions stay while the pictures scroll under them, on this colour. */
  captionBackdrop?: string;
  /** The name of the divider: “Compare the design and Built 3”. */
  sliderLabel: string;
  testID?: string;
}>;

const SIDE_MAX_WIDTH = 540;
const SIDE_MIN_WIDTH = 316;
const SLIDER_MIN_WIDTH = 230;
/** Both captions on one line, also over a narrower picture. */
const CAPTIONS_WIDTH = 300;
const RADIUS = 12;
const SMALL_RADIUS = 10;
const KNOB = 30;
const MARK = 24;
const STEP = 5;
const MARK_HIT_REACH = { top: 10, right: 10, bottom: 10, left: 10 } as const;

/** A long caption ends in “…” at the picture's edge and never widens the column. */
const CAPTION_AS_WIDE_AS_FRAME = { width: 0, minWidth: '100%' } as const satisfies ViewStyle;

const percent = (share: number) => `${Number((share * 100).toFixed(4))}%` as DimensionValue;
const FILL = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } as const satisfies ViewStyle;

/** Two pictures of the same thing: beside each other, one over the other under a divider, or one at a time. */
export function HappierPictureComparison(props: HappierPictureComparisonProps) {
  const { before, after, view, colors } = props;
  const [split, setSplit] = useState(50);
  const reducedMotion = useOptionalHappierUiAccessibility()?.reducedMotion ?? prefersReducedMotion();
  const length = pictureComparisonLength(after.apart ? [before.size] : [before.size, after.size]);
  const screen = before.size.screen === undefined ? length : before.size.screen / before.size.width;
  const natural = 1 / Math.min(length, screen);
  const beforeLook = before.look ?? props.look;
  const afterLook = after.look ?? props.look;
  const shape = Math.max(natural, props.narrowestFrame ?? 0, beforeLook || afterLook ? props.narrowestLook ?? 0 : 0);
  const scrolls = length > screen;
  const common = { shape, colors, travel: Platform.OS === 'web' && !reducedMotion ? TRAVEL : undefined } as const;
  const beforeFrame = { ...common, window: pictureComparisonWindow(length, shape, beforeLook, scrolls) };
  const afterFrame = { ...common, window: pictureComparisonWindow(after.apart ? pictureComparisonLength([after.size]) : length, shape, afterLook, scrolls || after.apart) };
  const fitted = props.maxHeight === undefined ? undefined : props.maxHeight * shape;
  const together = useScrollTogether();
  const stay = props.captionBackdrop && Platform.OS === 'web'
    ? { position: 'sticky', top: -8, zIndex: 6, paddingTop: 8, marginTop: -8, backgroundColor: props.captionBackdrop } as unknown as ViewStyle : undefined;
  const marks = <Marks {...afterFrame} marks={props.marks} selectedId={props.selectedMarkId} after={after.size} quiet={props.marksQuiet} onPress={props.onMarkPress} />;

  if (view === 'small') return (
    <View testID={props.testID} style={{ width: '100%', flexDirection: 'row', gap: 8, pointerEvents: 'none' }}>
      {([[before, beforeFrame], [after, afterFrame]] as const).map(([side, frame], index) => <View key={index} style={{ flex: 1, minWidth: 0 }}>
        <View style={{ width: '100%', aspectRatio: shape, borderRadius: SMALL_RADIUS, overflow: 'hidden', backgroundColor: colors.inset, boxShadow: `0 0 0 1px ${colors.edge}` }}>
          <Picture side={side} {...frame} travel={undefined} />
        </View>
        <View style={{ paddingTop: 7, paddingBottom: 1, paddingHorizontal: 4 }}>{side.caption !== undefined ? side.caption
          : <MetaText numberOfLines={1} medium style={{ color: colors.secondaryText }}>{side.label}</MetaText>}</View>
      </View>)}
    </View>
  );
  if (view === 'slider') return (
    <View testID={props.testID} style={{ width: '100%', maxWidth: props.maxHeight === undefined ? undefined : Math.max(SLIDER_MIN_WIDTH, props.maxHeight * natural), marginHorizontal: 'auto' }}>
      <View style={[{ width: '100%', minWidth: CAPTIONS_WIDTH, alignSelf: 'center', flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingBottom: 8 }, stay]}>
        {[before, after].map((side, index) => <Caption key={index} colors={colors} side={side} />)}
      </View>
      <Slider {...props} beforeFrame={beforeFrame} afterFrame={afterFrame} split={split} setSplit={setSplit} scroll={together.after}>{marks}</Slider>
    </View>
  );
  // A picture narrower than its caption keeps its width and the caption goes on beside it.
  const narrow = fitted !== undefined && fitted < SIDE_MIN_WIDTH;
  const ownWidth = view === 'side' && fitted !== undefined && fitted < SIDE_MAX_WIDTH ? fitted : undefined;
  const travels = ownWidth !== undefined && Platform.OS === 'web';
  const figure = (side: HappierPictureComparisonSide, isAfter: boolean) => {
    const frame = isAfter ? afterFrame : beforeFrame;
    return <View key={isAfter ? 'after' : 'before'} role="figure" aria-label={side.label} testID={props.testID && `${props.testID}-${isAfter ? 'after' : 'before'}`}
      style={view !== 'side' ? { width: '100%', maxWidth: fitted, alignSelf: 'center' }
        : narrow ? { flexGrow: 0, flexShrink: 0 }
          // While the frame grows or shrinks on its way to another look, its column goes with it, so the two stay in the middle.
          : { minWidth: 0, maxWidth: travels ? 'max-content' as DimensionValue : Math.min(fitted ?? Infinity, SIDE_MAX_WIDTH), flexGrow: 1, flexShrink: 1, flexBasis: SIDE_MIN_WIDTH }}>
      {side.caption === null ? null : <View style={[{ paddingBottom: 8 }, travels && !narrow ? CAPTION_AS_WIDE_AS_FRAME : undefined, stay]}><Caption side={side} colors={colors} centred /></View>}
      <Frame {...frame} ring={side.ring} width={ownWidth}>{side.picture === undefined ? <View style={FILL}>{side.placeholder}</View>
        : <Page window={frame.window} scroll={isAfter ? together.after : together.before}>
          <Picture side={side} {...frame} />
          {isAfter ? marks : null}
        </Page>}</Frame>
    </View>;
  };
  if (view !== 'side') return <View testID={props.testID} style={{ width: '100%' }}>{view === 'before' ? figure(before, false) : figure(after, true)}</View>;
  return <View testID={props.testID} style={{ width: '100%', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 24 }}>
    {figure(before, false)}{figure(after, true)}
  </View>;
}

type FrameProps = Readonly<{ shape: number; window: PictureComparisonWindow; colors: HappierPictureComparisonColors; travel: ViewStyle | undefined }>;

const TRAVEL = {
  transitionProperty: 'left, top, width',
  transitionDuration: `${HAPPIER_MOTION_V1.slowMs}ms`,
  transitionTimingFunction: HAPPIER_MOTION_V1.standardEasingCss,
} as unknown as ViewStyle;

function prefersReducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** A drawn page (Design's editor) has its own type and no Happier theme around it. */
function MetaText({ style, strong, medium, ...props }: Readonly<{ style: HappierPortableStyle; strong?: boolean; medium?: boolean; numberOfLines?: number; children: ReactNode }>) {
  const themed = useOptionalHappierUiTheme() !== null;
  return themed ? <HappierText {...props} variant="meta" emphasis={strong ? 'semiBold' : medium ? 'medium' : undefined} style={style} />
    : <HappierText {...props} style={{ ...PLAIN_META, ...(strong ? { fontWeight: '600' } : medium ? { fontWeight: '500' } : {}), ...style }} />;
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

function Frame({ shape, colors, travel, ring, width, children }: FrameProps & Readonly<{ ring?: string; width?: number; children: ReactNode }>) {
  return <View style={[{ width: width ?? '100%', maxWidth: '100%', aspectRatio: shape, borderRadius: RADIUS, overflow: 'hidden', backgroundColor: colors.inset,
    boxShadow: `0 0 0 ${ring ? `2px ${ring}` : `1px ${colors.edge}`}, 0 12px 32px -18px rgba(0,0,0,.25)` }, width === undefined ? undefined : travel]}>{children}</View>;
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
  {/* Under a divider, in the part that still shows. */}
  {side.uncovered && end < 0.94 ? <View style={{ position: 'absolute', left: percent(coveredShare ?? 0), right: 0, bottom: 0, top: percent(Math.max(0, end)), alignItems: 'center', justifyContent: 'center', padding: 8 }}>
    <MetaText style={{ color: colors.secondaryText, textAlign: 'center' }}>{side.uncovered}</MetaText>
  </View> : null}
  <View style={[{ position: 'absolute', left: percent(-window.x / window.width), top: percent((top / width - window.y) / window.height),
    // The picture's own proportions, also halfway from one look to another.
    width: percent(1 / window.width), aspectRatio: width / height }, travel]}>
    {typeof side.picture === 'string'
      ? <Image source={{ uri: side.picture }} accessibilityLabel={side.label} resizeMode="stretch" style={FILL} />
      : side.picture.draw(coveredShare)}
    {side.overlay ? <View style={[FILL, { pointerEvents: 'box-none' }]}>{side.overlay}</View> : null}
  </View>
  </>;
}

function Marks({ marks, selectedId, after, window, colors, travel, quiet, onPress }: FrameProps & Readonly<{
  marks: readonly HappierPictureComparisonMark[] | undefined; selectedId: string | undefined; after: PictureComparisonExtent;
  quiet: boolean | undefined; onPress: ((id: string) => void) | undefined;
}>) {
  return marks?.map((mark) => {
    const x = (mark.at.x - window.x) / window.width;
    const y = (((after.top ?? 0) + mark.at.y * after.height) / after.width - window.y) / window.height;
    // Another part is being looked at: this number is outside the frame.
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    const on = mark.id === selectedId;
    return <View key={mark.id} style={[{ position: 'absolute', zIndex: 5, width: 0, height: 0, left: percent(x), top: percent(y), pointerEvents: quiet ? 'none' : 'auto' }, travel]}>
      <HappierPressable accessibilityLabel={mark.accessibilityLabel} selected={on} hitReach={MARK_HIT_REACH}
        onPress={() => onPress?.(mark.id)}
        style={{ position: 'absolute', left: -MARK / 2, top: -MARK / 2, width: MARK, height: MARK, borderRadius: MARK / 2, alignItems: 'center', justifyContent: 'center',
          backgroundColor: colors.mark, opacity: quiet ? 0.4 : mark.quiet ? 0.55 : 1,
          boxShadow: on ? `0 0 0 2px #fff, 0 0 0 5px ${translucent(colors.mark, 45)}` : '0 0 0 2px #fff, 0 2px 6px rgba(0,0,0,.3)' }}>
        <MetaText strong style={{ color: colors.onMark }}>{mark.label}</MetaText>
      </HappierPressable>
    </View>;
  }) ?? null;
}

/** Native has no colour mixing in a shadow: the plain colour stands there. */
const translucent = (color: string, strength: number) => Platform.OS === 'web' ? `color-mix(in srgb, ${color} ${strength}%, transparent)` : color;

function Slider({ before, after, colors, sliderLabel, testID, captionBackdrop, beforeFrame, afterFrame, split, setSplit, scroll, children }: HappierPictureComparisonProps & Readonly<{
  beforeFrame: FrameProps; afterFrame: FrameProps; split: number; setSplit: Dispatch<SetStateAction<number>>; scroll: Scroll; children: ReactNode;
}>) {
  const box = useRef<View>(null);
  const [focused, setFocused] = useState(false);
  const ring = happierFocusRingStyle({ visible: focused, color: colors.mark });
  const to = (value: number) => setSplit(Math.max(0, Math.min(100, value)));
  const by = (step: number) => setSplit((value) => Math.max(0, Math.min(100, value + step)));
  const follow = (event: GestureResponderEvent) => {
    const at = (box.current as unknown as Pick<Element, 'getBoundingClientRect'> | null)?.getBoundingClientRect();
    if (at?.width) to((event.nativeEvent.pageX - (Platform.OS === 'web' ? globalThis.scrollX : 0) - at.left) / at.width * 100);
  };
  const keys = {
    tabIndex: 0,
    onFocus: (event: Readonly<{ target: unknown }>) => setFocused(isHappierFocusVisible(event.target)),
    onBlur: () => setFocused(false),
    onKeyDown: (event: Readonly<{ key?: string; nativeEvent?: Readonly<{ key?: string }>; preventDefault(): void }>) => {
      const key = event.key ?? event.nativeEvent?.key;
      if (key === 'ArrowLeft' || key === 'ArrowDown') by(-STEP);
      else if (key === 'ArrowRight' || key === 'ArrowUp') by(STEP);
      else if (key === 'Home') to(0);
      else if (key === 'End') to(100);
      else return;
      setFocused(true);
      event.preventDefault();
    },
  } as object;
  const covered = split / 100;
  // A picture of its own (`apart`) is longer or shorter than the design: each keeps its proportions, and the longer one says how far it scrolls.
  const longer = beforeFrame.window.height / beforeFrame.window.width < afterFrame.window.height / afterFrame.window.width ? afterFrame.window : beforeFrame.window;
  return <View ref={box} testID={testID && `${testID}-slider`} style={[{ position: 'relative' }, WEB_SLIDER]}
    onStartShouldSetResponder={() => true} onMoveShouldSetResponder={() => true}
    // A finger may only be about to scroll the page: the divider follows its movement and its tap, not its first touch.
    onResponderMove={follow} onResponderRelease={follow}>
    <Frame {...afterFrame}><Page window={longer} scroll={scroll} style={WEB_SLIDER_TOUCH}>
      <View style={ownLength(beforeFrame.window)}><Picture side={before} {...beforeFrame} /></View>
      <View testID={testID && `${testID}-after`} style={Platform.OS === 'web' ? [FILL, { clipPath: `inset(0 0 0 ${split}%)`, backgroundColor: colors.inset } as ViewStyle]
        : [FILL, { left: percent(covered), overflow: 'hidden', backgroundColor: colors.inset }]}>
        <View style={Platform.OS === 'web' ? FILL : { position: 'absolute', top: 0, bottom: 0, right: 0, width: percent(1 / Math.max(1 - covered, 0.001)) }}>
          <View testID={testID && `${testID}-after-page`} style={ownLength(afterFrame.window)}><Picture side={after} {...afterFrame} coveredShare={covered} /></View>
        </View>
      </View>
      <View style={[ownLength(afterFrame.window), { pointerEvents: 'box-none' }]}>{children}</View>
    </Page></Frame>
    <View style={[{ position: 'absolute', zIndex: 4, top: -8, bottom: -8, left: percent(covered), width: 2, marginLeft: -1, backgroundColor: colors.handle, boxShadow: '0 0 0 .5px rgba(0,0,0,.3)' }]}>
      <View style={{ height: '50%', marginBottom: -KNOB / 2 }} />
      <View role="slider" aria-label={sliderLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split)}
        accessible accessibilityActions={ADJUST} onAccessibilityAction={({ nativeEvent }) => by(nativeEvent.actionName === 'increment' ? STEP : -STEP)} {...keys}
        style={[{ width: KNOB, height: KNOB, marginLeft: 1 - KNOB / 2, borderRadius: KNOB / 2, alignItems: 'center', justifyContent: 'center',
          backgroundColor: colors.handle, boxShadow: HANDLE_EDGE }, ring ?? HAPPIER_FOCUS_RING_DELEGATED_STYLE, stickyKnob(captionBackdrop ? 44 : 12)]}>
        <View style={[HANDLE_RING, ring]}>
          <Svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke={colors.onHandle} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
            <Path d="m9 8-4 4 4 4M15 8l4 4-4 4" />
          </Svg>
        </View>
      </View>
    </View>
  </View>;
}

const ownLength = ({ width, height }: PictureComparisonWindow): ViewStyle => ({ position: 'absolute', top: 0, left: 0, right: 0, aspectRatio: width / height });
const HANDLE_EDGE = '0 0 0 1px rgba(0,0,0,.14), 0 1px 4px rgba(0,0,0,.3)';
const HANDLE_RING: ViewStyle = { width: 14, height: 14, borderRadius: 7, boxShadow: HANDLE_EDGE };

const ADJUST = [{ name: 'increment' }, { name: 'decrement' }];
/** Up and down still scroll the page under a finger; the handle stays in view on a long one. */
const WEB_SLIDER_TOUCH = Platform.OS === 'web' ? { touchAction: 'pan-y' } as unknown as ViewStyle : undefined;
const WEB_SLIDER = Platform.OS === 'web' ? { ...WEB_SLIDER_TOUCH, cursor: 'ew-resize', userSelect: 'none' } as unknown as ViewStyle : undefined;
const stickyKnob = (top: number) => Platform.OS === 'web' ? { position: 'sticky', top, bottom: 12 } as unknown as ViewStyle : undefined;
