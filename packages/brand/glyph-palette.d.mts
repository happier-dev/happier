import type { LoadingMarkInk, GlyphTone } from './glyph-scene.mjs';

export type LoadingMarkInkHex = Readonly<{
  canvas: string;
  primary: string;
  secondary: string;
  tertiary: string;
}>;

export const LOADING_MARK_INK_HEX: Readonly<{
  dark: LoadingMarkInkHex;
  light: LoadingMarkInkHex;
}>;

export const LOADING_MARK_INKS: Readonly<{
  dark: LoadingMarkInk;
  light: LoadingMarkInk;
}>;

export const LOADING_MARK_GREY_TONES: Readonly<{
  dark: GlyphTone;
  light: GlyphTone;
}>;

export function loadingMarkInkHex(theme: 'dark' | 'light'): LoadingMarkInkHex;
export function loadingMarkInkRgb(theme: 'dark' | 'light'): LoadingMarkInk;
export function loadingMarkGreyTone(theme: 'dark' | 'light'): GlyphTone;
