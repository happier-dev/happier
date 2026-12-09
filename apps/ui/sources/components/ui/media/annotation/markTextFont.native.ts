import { Asset } from 'expo-asset';
import { Skia, type SkFont, type SkTypeface } from '@shopify/react-native-skia';

import type { MeasureMarkText } from './markGeometry';

/* eslint-disable @typescript-eslint/no-require-imports -- bundled font asset */
const INTER_SEMIBOLD = require('@/assets/fonts/Inter-SemiBold.ttf');
/* eslint-enable @typescript-eslint/no-require-imports */

let typeface: SkTypeface | null = null;
let loading: Promise<SkTypeface | null> | null = null;
let cachedFontsTypeface: SkTypeface | null = null;
const cachedFonts = new Map<number, SkFont>();

function clearCachedMarkFonts(): void {
  for (const font of cachedFonts.values()) {
    try {
      font.dispose?.();
    } catch {
      // Cleanup never blocks typeface swap.
    }
  }
  cachedFonts.clear();
  cachedFontsTypeface = typeface;
}

/**
 * Text marks are Inter semibold on every platform (MIS §3.4), and Skia reads it from the bundled file
 * because the OS font manager doesn't know app fonts. The canvas and the flatten both wait on this one load.
 */
export function loadMarkTypeface(): Promise<SkTypeface | null> {
  loading ??= (async () => {
    const asset = Asset.fromModule(INTER_SEMIBOLD);
    if (!asset.localUri) await asset.downloadAsync();
    const data = await Skia.Data.fromURI(asset.localUri ?? asset.uri);
    try {
      typeface = Skia.Typeface.MakeFreeTypeFaceFromData(data);
    } finally {
      data?.dispose?.();
    }
    if (cachedFontsTypeface !== typeface) {
      clearCachedMarkFonts();
    }
    return typeface;
  })();
  return loading;
}

export function markFont(fontSize: number): SkFont {
  return Skia.Font(typeface ?? undefined, fontSize);
}

/** Shared font handle owned by this module; callers must not dispose it. */
export function getCachedMarkFont(fontSize: number): SkFont {
  if (cachedFontsTypeface !== typeface) {
    clearCachedMarkFonts();
  }
  const bucket = Math.max(1, Math.round(fontSize * 4));
  let font = cachedFonts.get(bucket);
  if (!font) {
    font = Skia.Font(typeface ?? undefined, bucket / 4);
    cachedFonts.set(bucket, font);
  }
  return font;
}

export const measureMarkText: MeasureMarkText = (text, fontSize) => {
  return getCachedMarkFont(fontSize).getTextWidth(text);
};
