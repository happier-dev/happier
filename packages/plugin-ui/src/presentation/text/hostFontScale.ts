import { useSyncExternalStore } from 'react';
import { Dimensions, Platform } from 'react-native';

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
 * @internal The system text size a native text host applies on top of a text's own scale (Dynamic Type, Android's font
 * scale); 1 in a browser, which scales text through its own settings. Re-renders only when the value changes.
 */
export function useHappierHostFontScale(): number {
  const native = Platform.OS === 'ios' || Platform.OS === 'android';
  return useSyncExternalStore(native ? subscribeToWindow : subscribeNever, native ? readHostFontScale : readUnscaled, readUnscaled);
}
