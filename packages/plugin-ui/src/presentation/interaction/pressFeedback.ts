import { Platform, type ViewStyle } from 'react-native';

import type { HappierPortableStyle } from '../portableTypes.js';
import { HAPPIER_MOTION_V1 } from './motion.js';

/**
 * The one press-feedback vocabulary for Happier core and plugin surfaces.
 *
 * Happier core's `motionTokens.press` and its press/release durations read
 * these values rather than restating them, so a plugin row and a host row dip
 * by the same amount at the same speed.
 *
 * - `scale`: tactile press for discrete controls (never below 0.95).
 * - `opacity`: the standard pressed dip (icons, glyphs, compact controls).
 * - `opacitySubtle`: the gentler dip for large text-led rows, where a
 *   full-strength dip would flash the whole surface. Rows never scale.
 * - `opacitySurface`: near-static acknowledgement for whole elevated cards.
 * - `pressMs` / `releaseMs`: press is fast enough to feel immediate under the
 *   finger; release is slower so a cancelled press eases back.
 */
/**
 * Web-only: how long a paint (fill or outline) eases toward its new colour. The theme runtime sets the variable to
 * 0ms for the first paint after a palette switch, so every painted surface lands on the new palette with its ink.
 */
export function happierPaintFadeDurationCss(fallbackMs: number): string {
  return `var(--happier-hover-fade-duration, ${fallbackMs}ms)`;
}

export const HAPPIER_PAINT_FADE_DURATION_CSS = happierPaintFadeDurationCss(HAPPIER_MOTION_V1.hoverMs);

export const HAPPIER_PRESS_FEEDBACK_V1 = Object.freeze({
  scale: 0.97,
  opacity: 0.7,
  opacitySubtle: 0.85,
  opacitySurface: 0.985,
  pressMs: 120,
  releaseMs: 180,
  easingCss: HAPPIER_MOTION_V1.standardEasingCss,
});

type WebTransitionStyle = ViewStyle & {
  transitionProperty?: string;
  transitionDuration?: string;
  transitionTimingFunction?: string;
};

/**
 * Web-only interruptible transition for a pressable's own state paint.
 *
 * A CSS transition retargets from the current value, so a press that is
 * released mid-dip eases back rather than restarting. The pressed frame uses
 * the press duration and every other frame the release duration, which is the
 * asymmetry the tokens describe. Native keeps the platform's immediate state
 * paint; it returns nothing there. `properties` names the exact properties
 * that change — never `all`.
 */
export function happierPressTransitionStyle(
  pressed: boolean,
  properties: readonly ('opacity' | 'transform' | 'background-color')[],
  reducedMotion = false,
): HappierPortableStyle | undefined {
  if (Platform.OS !== 'web' || properties.length === 0) return undefined;
  const animated = reducedMotion ? properties.filter((property) => property !== 'transform') : properties;
  const transition: WebTransitionStyle = {
    transitionProperty: animated.join(', '),
    transitionDuration: `${pressed ? HAPPIER_PRESS_FEEDBACK_V1.pressMs : HAPPIER_PRESS_FEEDBACK_V1.releaseMs}ms`,
    transitionTimingFunction: HAPPIER_PRESS_FEEDBACK_V1.easingCss,
  };
  // Web-only CSS transition keys are outside the curated portable vocabulary on
  // purpose (authors cannot set them); React Native Web applies them, and this
  // owner returns them only on web.
  return transition as HappierPortableStyle;
}

type PressTransitionProperty = 'opacity' | 'transform' | 'background-color';

/**
 * Web-only: a control's press timing (`happierPressTransitionStyle`) and the shared hover paint timing in one
 * transition, property by property. CSS keeps one `transition` per element, so a control that eases its press must
 * list the hover fill beside it or its hover would snap both ways. The fill arrives at once while hovered (or
 * pressed under the pointer) and fades over `HAPPIER_MOTION_V1.hoverMs` when the pointer leaves; reduced motion
 * keeps it immediate both ways. A `background-color` the caller names as a press property keeps the press timing.
 */
export function happierInteractionTransitionStyle(
  state: Readonly<{ pressed: boolean; hovered: boolean }>,
  pressProperties: readonly PressTransitionProperty[],
  reducedMotion = false,
): HappierPortableStyle | undefined {
  if (Platform.OS !== 'web') return undefined;
  // Style callbacks run on every hover, press and render: each distinct state maps to one shared, frozen style.
  let mask = 0;
  for (const property of pressProperties) mask |= PRESS_PROPERTY_BIT[property];
  const key = mask | (state.pressed ? 8 : 0) | (state.hovered ? 16 : 0) | (reducedMotion ? 32 : 0);
  if (!INTERACTION_TRANSITIONS.has(key)) INTERACTION_TRANSITIONS.set(key, buildInteractionTransition(mask, state, reducedMotion));
  return INTERACTION_TRANSITIONS.get(key);
}

const PRESS_PROPERTY_BIT: Readonly<Record<PressTransitionProperty, number>> = { opacity: 1, transform: 2, 'background-color': 4 };
const PRESS_PROPERTY_ORDER: readonly PressTransitionProperty[] = ['transform', 'opacity', 'background-color'];
const INTERACTION_TRANSITIONS = new Map<number, HappierPortableStyle | undefined>();

function buildInteractionTransition(
  mask: number,
  state: Readonly<{ pressed: boolean; hovered: boolean }>,
  reducedMotion: boolean,
): HappierPortableStyle | undefined {
  const pressMs = state.pressed ? HAPPIER_PRESS_FEEDBACK_V1.pressMs : HAPPIER_PRESS_FEEDBACK_V1.releaseMs;
  const press = PRESS_PROPERTY_ORDER.filter((property) => (mask & PRESS_PROPERTY_BIT[property]) !== 0
    && !(reducedMotion && property === 'transform'));
  const hoverFade = !reducedMotion && !press.includes('background-color');
  if (press.length === 0 && !hoverFade) return undefined;
  const properties = hoverFade ? [...press, 'background-color'] : press;
  const durations: string[] = press.map(() => `${pressMs}ms`);
  if (hoverFade) {
    durations.push(state.hovered || state.pressed ? '0ms' : HAPPIER_PAINT_FADE_DURATION_CSS);
  }
  const transition: WebTransitionStyle = {
    transitionProperty: properties.join(', '),
    transitionDuration: durations.join(', '),
    transitionTimingFunction: HAPPIER_PRESS_FEEDBACK_V1.easingCss,
  };
  return Object.freeze(transition) as HappierPortableStyle;
}

/**
 * Web-only: the hover fill's timing for a row or control that eases nothing else (Linear: highlight in at once,
 * out over .15s). Every stateful `HappierPressable` already applies it; a row drawn on React Native's own
 * Pressable (core `Item`, menu option rows) applies it beside its fill.
 */
export function happierHoverPaintTransitionStyle(hovered: boolean, reducedMotion = false): HappierPortableStyle | undefined {
  return happierInteractionTransitionStyle({ pressed: false, hovered }, [], reducedMotion);
}

/**
 * The tactile press for a discrete control (a button): it scales, it does not
 * dim. Reduced motion keeps the acknowledgement as the standard opacity dip.
 * `transform` is outside the portable author vocabulary on purpose; this owner
 * is the one place shared controls ask for it.
 */
export function happierDiscretePressStyle(
  pressed: boolean,
  reducedMotion: boolean,
): HappierPortableStyle | undefined {
  if (!pressed) return undefined;
  if (reducedMotion) return { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacity };
  const scaled: ViewStyle = { transform: [{ scale: HAPPIER_PRESS_FEEDBACK_V1.scale }] };
  return scaled as HappierPortableStyle;
}
