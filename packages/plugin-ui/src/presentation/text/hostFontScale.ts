import { createContext, useSyncExternalStore } from 'react';
import { Dimensions, Platform } from 'react-native';

import { useHappierTextPresentation } from './Text.js';

function subscribeToWindow(onChange: () => void): () => void {
  const subscription = Dimensions.addEventListener?.('change', onChange);
  return () => subscription?.remove?.();
}

function readHostFontScale(): number {
  const fontScale = Dimensions.get?.('window')?.fontScale;
  return typeof fontScale === 'number' && Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
}

const readUnscaled = () => 1;
const subscribeNever = () => () => {};

/**
 * @internal The system text size a native text host applies on top of a text drawn at `textScale` (Dynamic Type,
 * Android's font scale): 1 in a browser, which scales text through its own settings, and 1 where the text's scale
 * ownership turns host scaling off. Re-renders only when the value changes.
 */
export function useHappierHostFontScale(textScale: number | undefined): number {
  const { allowHostFontScaling } = useHappierTextPresentation({ textScale });
  return useNativeHostFontScale(allowHostFontScaling);
}

function useNativeHostFontScale(enabled: boolean): number {
  const native = enabled && (Platform.OS === 'ios' || Platform.OS === 'android');
  return useSyncExternalStore(native ? subscribeToWindow : subscribeNever, native ? readHostFontScale : readUnscaled, readUnscaled);
}

/** Grow neighboring geometry with the label using the label's resolved scale ownership. */
export function useHappierRowTextGrowth(textScale?: number): number {
  const { metricScale, allowHostFontScaling } = useHappierTextPresentation({ textScale });
  const hostFontScale = useNativeHostFontScale(allowHostFontScaling);
  // A projected plugin scale already includes the system size and can exceed the in-app setting's bound.
  return allowHostFontScaling ? resolveHappierRowTextGrowth(metricScale, hostFontScale) : Math.max(1, metricScale);
}

/**
 * @internal How many times its resting height a row of text grows: the in-app size (up to its 2.5 bound) times the
 * system size the host applies on top of it ({@link useHappierHostFontScale}). Rows that draw their own lines and rows
 * with a fixed height read the same factor, so neither clips words the other fits.
 */
export function resolveHappierRowTextGrowth(textScale: number | undefined, hostFontScale: number | undefined): number {
  const inApp = typeof textScale === 'number' && Number.isFinite(textScale) ? Math.min(Math.max(1, textScale), 2.5) : 1;
  const host = typeof hostFontScale === 'number' && Number.isFinite(hostFontScale) ? Math.max(1, hostFontScale) : 1;
  return inApp * host;
}

/**
 * @internal The size an icon beside a label draws at: its resting size grown with the label's text (UI SYSTEM ORCH
 * 2026-12-22 14:04), so a row's glyph or a button's mark keeps pace with its words at large text sizes. A standalone
 * control's icon keeps its resting size. Unchanged at 1x. Core's label slots and plugin collection rows share it.
 */
export function resolveHappierIconBesideLabelPx(restingPx: number, textGrowth: number): number {
  return textGrowth > 1 ? Math.round(restingPx * textGrowth) : restingPx;
}

/**
 * @internal The text growth of the label an icon stands beside (a row's title), provided by the slot that holds the icon
 * and read by the plugin `Icon`. 1 outside a label slot: a standalone control's icon keeps its size.
 */
export const HappierIconLabelGrowthContext = createContext(1);
