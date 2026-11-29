import { useCallback, useEffect, useRef, useState, type MutableRefObject, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Platform, Pressable, View, type ViewStyle } from 'react-native';

import { useOptionalHappierUiAccessibility } from '../../environment/context.js';
import { useHappierTouchTargetSize } from '../../environment/interactiveTarget.js';
import { HappierBadge } from '../content/Foundation.js';
import { useHappierHitArea } from '../interaction/hitArea.js';
import { HAPPIER_MOTION_V1 } from '../interaction/motion.js';
import { HAPPIER_PRESS_FEEDBACK_V1 } from '../interaction/pressFeedback.js';
import type { HappierPortableStyle, HappierStyleProp } from '../portableTypes.js';
import type { HappierTypeEmphasis, HappierTypeRole } from '../text/typeScale.js';

/** What a composer status item is saying: work under way, finished, needing a look, or simply a fact. */
export type HappierComposerStatusTone = 'neutral' | 'active' | 'paused' | 'warning' | 'complete';
/** `prominent` (default): a capsule among the composer's chips. `quiet`: plain words, no chrome. */
export type HappierComposerStatusEmphasis = 'quiet' | 'prominent';
/** The status state whose tint, ink and marker colours an item draws. */
export type HappierComposerStatusState = 'info' | 'success' | 'warning' | 'neutral';

/**
 * The one tone → state map for the composer's status items. `paused` reads as a muted, inactive
 * state, the same as `neutral`.
 */
export function resolveHappierComposerStatusState(tone: HappierComposerStatusTone): HappierComposerStatusState {
  if (tone === 'active') return 'info';
  if (tone === 'complete') return 'success';
  if (tone === 'warning') return 'warning';
  return 'neutral';
}

/**
 * The words' type. Beside the composer's chips a prominent item takes the composer's own status-line
 * type (row meta, semibold); a quiet item is the same row meta at regular weight, so it sits on one
 * line height and size with the strip's other plain values ("91% left") instead of reading a point
 * smaller beside them. Its ink is the secondary role (the adapters' choice), like those values.
 */
export const HAPPIER_COMPOSER_STATUS_BADGE_TYPE: Readonly<Record<HappierComposerStatusEmphasis, Readonly<{
  role: HappierTypeRole;
  emphasis: HappierTypeEmphasis;
  letterSpacing: number;
}>>> = Object.freeze({
  prominent: Object.freeze({ role: 'meta', emphasis: 'semiBold', letterSpacing: 0 }),
  quiet: Object.freeze({ role: 'meta', emphasis: 'regular', letterSpacing: 0 }),
});

/**
 * The item's rhythm beside the composer's chips (lab `.l12-sb`): 24 high on the row-meta line, an 8/9
 * inset and 6 between mark and words. A quiet item has no inset and sits 4 from its mark. Under a
 * finger the shared hit area reaches the touch target; the drawn item never grows into a row of plain
 * 11pt status text.
 */
export const HAPPIER_COMPOSER_STATUS_BADGE_METRICS = Object.freeze({
  paddingTop: 4,
  paddingBottom: 4,
  paddingLeft: 8,
  paddingRight: 9,
  gap: 6,
  quietGap: 4,
  caretSize: 11,
  /** A leading mark's box, at the words' line. */
  iconSize: 14,
  /** The caret slot of an item with a dismiss action: the caret and the × share it, so nothing moves. */
  dismissSlotSize: 22,
  dismissIconSize: 12,
  /**
   * The narrowest the words of an item with a dismiss action get on a crowded row: their inset, mark and an
   * ellipsis, a finger wide. Below it the mark would spill into the × slot and the words' target would be a
   * sliver whose hit area reaches over the status line beside it.
   */
  wordsMinWidth: 44,
});

/**
 * One optional trailing dismiss action in the caret slot: the caret at rest, × on hover or keyboard
 * focus, × always under a finger. The words keep their own press (open/collapse); the × is its own
 * target, each reaching the touch floor without overlapping the other.
 */
export type HappierComposerStatusDismissAction = Readonly<{
  /**
   * Runs once the item has faded out (`HAPPIER_MOTION_V1.overlayExitMs`, web). It may return a promise; if the item
   * is still here a frame after that settles, the dismiss did not take and the item fades back.
   */
  onPress: () => void | Promise<unknown>;
  /** The ×'s accessible name and tooltip ("Dismiss", "Stop and dismiss"). */
  label: string;
  /** The realm's × glyph, at {@link HAPPIER_COMPOSER_STATUS_BADGE_METRICS}.dismissIconSize. */
  icon: ReactNode;
  testID?: string;
}>;

export type HappierComposerStatusBadgeProps = Readonly<{
  /** The words as plain text: the accessible name when no other is given. */
  label: string;
  /** The words drawn by the realm's own text element, in {@link HAPPIER_COMPOSER_STATUS_BADGE_TYPE}. */
  text: ReactNode;
  /** A decorative mark before the words, in the state's marker ink. */
  leading?: ReactNode;
  /** The realm's caret glyph; drawn only when the item opens a popover and is prominent. */
  caret?: ReactNode;
  opensPopover?: boolean;
  emphasis?: HappierComposerStatusEmphasis;
  /** The state tint behind a prominent item (the host's `state.*.background`). */
  tintColor: string;
  /** The words' ink: the primary role on a prominent item's tint, the secondary role for a quiet item's plain words. */
  inkColor: string;
  onPress?: () => void;
  /** The node an anchored popover measures. */
  anchorRef?: RefObject<unknown>;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: Readonly<{ expanded: boolean }>;
  /** A prominent pressable item only: see {@link HappierComposerStatusDismissAction}. */
  dismiss?: HappierComposerStatusDismissAction;
  testID?: string;
}>;

// No percentage cap: the item sits in the strip's content-sized cluster, where a percentage of that
// cluster is cyclic and wraps even a short reason inside a sliver of its own width. The strip's
// overflow collapse owns narrow rows; the item shrinks so its words ellipsize instead of spilling.
const WRAPPER_STYLE: HappierPortableStyle = { flexShrink: 1, minWidth: 0 };
const WRAPPER_PRESSED_STYLE: HappierPortableStyle = { flexShrink: 1, minWidth: 0, opacity: HAPPIER_PRESS_FEEDBACK_V1.opacity };
const BADGE_SHRINK_STYLE: HappierPortableStyle = { flexShrink: 1, minWidth: 0 };
const QUIET_STYLE: HappierPortableStyle = { flexShrink: 1, minWidth: 0, gap: HAPPIER_COMPOSER_STATUS_BADGE_METRICS.quietGap };
/**
 * The narrowest an item with a dismiss action gets: its words' floor plus the × slot, so the slot never spills
 * past the capsule. A host row that wraps the item to set its shrink priority keeps this floor on the wrapper.
 */
export const HAPPIER_COMPOSER_STATUS_DISMISSIBLE_MIN_WIDTH =
  HAPPIER_COMPOSER_STATUS_BADGE_METRICS.wordsMinWidth + HAPPIER_COMPOSER_STATUS_BADGE_METRICS.dismissSlotSize;
const DISMISSIBLE_SHRINK_STYLE: HappierPortableStyle = {
  flexShrink: 1,
  minWidth: HAPPIER_COMPOSER_STATUS_DISMISSIBLE_MIN_WIDTH,
};

/**
 * The composer's status item: the one implementation of the instrument strip's status capsule, its
 * press target and the anchor its popover measures. Core and plugin authors each pass their realm's
 * text, glyphs and inks; the chrome, rhythm, caret rule and semantics are decided here once.
 */
export function HappierComposerStatusBadge(props: HappierComposerStatusBadgeProps): ReactElement {
  if (props.dismiss && props.onPress && props.emphasis !== 'quiet') {
    return <DismissibleComposerStatusBadge {...props} dismiss={props.dismiss} onPress={props.onPress} />;
  }
  const quiet = props.emphasis === 'quiet';
  const metrics = HAPPIER_COMPOSER_STATUS_BADGE_METRICS;
  // Content-sized: the shared owner measures the item and reaches its hit area to the finger target
  // (an invisible frame on the web, which ignores a raw platform `hitSlop`).
  const hitArea = useHappierHitArea({ restingStyle: () => WRAPPER_STYLE });
  const badge = (
    <HappierBadge
      color={props.inkColor}
      backgroundColor={quiet ? 'transparent' : props.tintColor}
      shape="capsule"
      {...(quiet
        ? { horizontalPadding: 0, verticalPadding: 0 }
        : { gap: metrics.gap })}
      style={(quiet
        ? QUIET_STYLE
        : [BADGE_SHRINK_STYLE, {
          paddingTop: metrics.paddingTop,
          paddingBottom: metrics.paddingBottom,
          paddingLeft: metrics.paddingLeft,
          paddingRight: metrics.paddingRight,
        }]) as HappierStyleProp}
      leading={props.leading}
      trailing={props.opensPopover && !quiet ? props.caret : undefined}
    >
      <>{props.text}</>
    </HappierBadge>
  );

  if (!props.onPress) {
    return (
      <View
        ref={props.anchorRef as RefObject<View>}
        testID={props.testID}
        accessibilityLabel={props.accessibilityLabel}
        accessibilityHint={props.accessibilityHint}
        accessibilityState={props.accessibilityState}
        style={WRAPPER_STYLE}
      >
        {badge}
      </View>
    );
  }

  return (
    <Pressable
      ref={props.anchorRef as RefObject<View>}
      testID={props.testID}
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={props.accessibilityState}
      // React Native Web announces disclosure through the ARIA prop, not `accessibilityState`.
      aria-expanded={props.accessibilityState?.expanded}
      hitSlop={hitArea.hitSlop}
      onLayout={hitArea.onLayout}
      onPress={props.onPress}
      style={({ pressed }) => (pressed ? WRAPPER_PRESSED_STYLE : WRAPPER_STYLE)}
    >
      {hitArea.frame}
      {badge}
    </Pressable>
  );
}

type DismissibleProps = HappierComposerStatusBadgeProps & Readonly<{
  dismiss: HappierComposerStatusDismissAction;
  onPress: () => void;
}>;

/**
 * The status item with a dismiss action: one painted capsule holding two press targets, the words
 * (toggle) and the caret slot (×). The capsule's padding moves into the two targets so every drawn
 * pixel belongs to one of them; their hit areas meet at the slot's edge and never overlap.
 */
function DismissibleComposerStatusBadge(props: DismissibleProps): ReactElement {
  const metrics = HAPPIER_COMPOSER_STATUS_BADGE_METRICS;
  const touch = useHappierTouchTargetSize() !== undefined;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const revealed = touch || hovered || focused;
  const reducedMotion = useOptionalHappierUiAccessibility()?.reducedMotion === true;
  const fade = Platform.OS !== 'web' ? null : reducedMotion ? WEB_INSTANT_STYLE : WEB_FADE_STYLE;
  const words = useHappierHitArea({ restingStyle: () => WORDS_STYLE, hitReach: { right: 0 } });
  // The slot is narrower than a finger: it reaches past the capsule's end, never back into the words.
  const slot = useHappierHitArea({ restingStyle: () => SLOT_STYLE, hitReach: { left: 0, right: HAPPIER_COMPOSER_STATUS_BADGE_METRICS.dismissSlotSize } });
  const hover = { onHoverIn: () => setHovered(true), onHoverOut: () => setHovered(false) };
  const focus = { onFocus: () => setFocused(true), onBlur: () => setFocused(false) };
  const { anchorRef } = props;
  const wrapper = useRef<unknown>(null);
  const setWrapper = useCallback((node: unknown) => {
    wrapper.current = node;
    if (anchorRef) (anchorRef as MutableRefObject<unknown>).current = node;
  }, [anchorRef]);
  const onDismiss = useDismissFadeOut(wrapper, props.dismiss.onPress);
  return (
    <View ref={setWrapper as unknown as RefObject<View>} testID={props.testID} style={DISMISSIBLE_SHRINK_STYLE}>
      <HappierBadge
        color={props.inkColor}
        backgroundColor={props.tintColor}
        shape="capsule"
        horizontalPadding={0}
        verticalPadding={0}
        gap={0}
        style={DISMISSIBLE_SHRINK_STYLE as HappierStyleProp}
        trailing={(
          <Pressable
            testID={props.dismiss.testID ?? (props.testID ? `${props.testID}:dismiss` : undefined)}
            accessibilityRole="button"
            accessibilityLabel={props.dismiss.label}
            // The web tooltip names what × does (it is an icon with no words).
            {...(Platform.OS === 'web' ? { title: props.dismiss.label } as Record<string, unknown> : {})}
            hitSlop={slot.hitSlop}
            onLayout={slot.onLayout}
            onPress={onDismiss}
            {...hover}
            {...focus}
            style={({ pressed }) => (pressed ? SLOT_PRESSED_STYLE : SLOT_STYLE)}
          >
            {slot.frame}
            <View style={[GLYPH_STYLE, fade, revealed ? HIDDEN_STYLE : SHOWN_STYLE]} aria-hidden>
              {props.caret}
            </View>
            <View style={[GLYPH_STYLE, fade, revealed ? SHOWN_STYLE : HIDDEN_STYLE]} aria-hidden>
              {props.dismiss.icon}
            </View>
          </Pressable>
        )}
      >
        <Pressable
          testID={props.testID ? `${props.testID}:toggle` : undefined}
          accessibilityRole="button"
          accessibilityLabel={props.accessibilityLabel ?? props.label}
          accessibilityHint={props.accessibilityHint}
          accessibilityState={props.accessibilityState}
          aria-expanded={props.accessibilityState?.expanded}
          hitSlop={words.hitSlop}
          onLayout={words.onLayout}
          onPress={props.onPress}
          {...hover}
          {...focus}
          style={({ pressed }) => (pressed ? WORDS_PRESSED_STYLE : WORDS_STYLE)}
        >
          {words.frame}
          {props.leading}
          {props.text}
        </Pressable>
      </HappierBadge>
    </View>
  );
}

type FadingElement = Readonly<{ animate: (keyframes: Keyframe[], options: KeyframeAnimationOptions) => Animation }>;

function isFadingElement(node: unknown): node is FadingElement {
  return typeof node === 'object' && node !== null && typeof (node as { animate?: unknown }).animate === 'function';
}

/**
 * × leaves quietly (lab btw-1129 Motion §4): the item fades on the overlay exit, then the dismiss runs. A dismiss
 * that did not take (the item is still mounted a frame after it settles) fades it back. Native dismisses at once.
 */
function useDismissFadeOut(node: RefObject<unknown>, onPress: () => void | Promise<unknown>): () => void {
  const latest = useRef(onPress);
  latest.current = onPress;
  const mounted = useRef(true);
  const fade = useRef<Animation | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      fade.current?.cancel();
    };
  }, []);
  return useCallback(() => {
    if (fade.current) return;
    const element = Platform.OS === 'web' ? node.current : null;
    if (!isFadingElement(element)) {
      void latest.current();
      return;
    }
    const restore = () => {
      if (typeof requestAnimationFrame !== 'function') return;
      requestAnimationFrame(() => {
        if (!mounted.current) return;
        fade.current?.cancel();
        fade.current = null;
      });
    };
    const animation = element.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: HAPPIER_MOTION_V1.overlayExitMs,
      easing: HAPPIER_MOTION_V1.standardEasingCss,
      fill: 'forwards',
    });
    fade.current = animation;
    const dismiss = () => {
      if (!mounted.current) return;
      Promise.resolve(latest.current()).then(restore, restore);
    };
    animation.finished.then(dismiss, dismiss);
  }, [node]);
}

const WORDS_STYLE: HappierPortableStyle = {
  flexDirection: 'row',
  alignItems: 'center',
  flexShrink: 1,
  minWidth: HAPPIER_COMPOSER_STATUS_BADGE_METRICS.wordsMinWidth,
  gap: HAPPIER_COMPOSER_STATUS_BADGE_METRICS.gap,
  paddingTop: HAPPIER_COMPOSER_STATUS_BADGE_METRICS.paddingTop,
  paddingBottom: HAPPIER_COMPOSER_STATUS_BADGE_METRICS.paddingBottom,
  paddingLeft: HAPPIER_COMPOSER_STATUS_BADGE_METRICS.paddingLeft,
};
const WORDS_PRESSED_STYLE: HappierPortableStyle = { ...WORDS_STYLE, opacity: HAPPIER_PRESS_FEEDBACK_V1.opacity };
const SLOT_STYLE: HappierPortableStyle = {
  width: HAPPIER_COMPOSER_STATUS_BADGE_METRICS.dismissSlotSize,
  alignSelf: 'stretch',
  alignItems: 'center',
  justifyContent: 'center',
};
const SLOT_PRESSED_STYLE: HappierPortableStyle = { ...SLOT_STYLE, opacity: HAPPIER_PRESS_FEEDBACK_V1.opacity };
// Caret and × stack in one box and cross-fade: only opacity changes, so the item never moves.
const GLYPH_STYLE: ViewStyle = { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' };
const SHOWN_STYLE: ViewStyle = { opacity: 1 };
const HIDDEN_STYLE: ViewStyle = { opacity: 0 };
// react-native-web forwards these as CSS; the native ViewStyle type does not declare them.
const WEB_FADE_STYLE = {
  transitionProperty: 'opacity',
  transitionDuration: `${HAPPIER_MOTION_V1.fastMs}ms`,
  transitionTimingFunction: HAPPIER_MOTION_V1.standardEasingCss,
} as unknown as ViewStyle;
const WEB_INSTANT_STYLE = { transitionProperty: 'opacity', transitionDuration: '0ms' } as unknown as ViewStyle;
