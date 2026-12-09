/**
 * Canonical grey ink palette for the Happier Loading mark and website intro field.
 *
 * Mirrors the app theme ink roles (text.primary, text.secondary, text.tertiary, background.canvas)
 * so every surface that draws the grey Loading mark or its matching field shares one owner instead
 * of duplicating hex literals.
 */

export const LOADING_MARK_INK_HEX = Object.freeze({
  dark: Object.freeze({
    canvas: '#141212',
    primary: '#EFEFEF',
    secondary: '#A6A39F',
    tertiary: '#8E8A86',
  }),
  light: Object.freeze({
    canvas: '#F5F5F5',
    primary: '#222222',
    secondary: '#58585D',
    tertiary: '#6C6C70',
  }),
});

export const LOADING_MARK_INKS = Object.freeze({
  dark: Object.freeze({
    canvas: Object.freeze([20, 18, 18]),
    primary: Object.freeze([239, 239, 239]),
    secondary: Object.freeze([166, 163, 159]),
    tertiary: Object.freeze([142, 138, 134]),
  }),
  light: Object.freeze({
    canvas: Object.freeze([245, 245, 245]),
    primary: Object.freeze([34, 34, 34]),
    secondary: Object.freeze([88, 88, 93]),
    tertiary: Object.freeze([108, 108, 112]),
  }),
});

/**
 * One frozen grey GlyphTone per theme: `glyph-scene` caches toned palettes by `tone.ink` identity,
 * so callers reuse these objects instead of allocating per frame.
 */
export const LOADING_MARK_GREY_TONES = Object.freeze({
  dark: Object.freeze({ ink: LOADING_MARK_INKS.dark, colour: 0 }),
  light: Object.freeze({ ink: LOADING_MARK_INKS.light, colour: 0 }),
});

/** Canonical grey ink hex roles for `theme` (`"light"` or `"dark"`). */
export function loadingMarkInkHex(theme) {
  return LOADING_MARK_INK_HEX[theme === 'light' ? 'light' : 'dark'];
}

/** Canonical grey RGB ink roles for `theme` (`"light"` or `"dark"`). */
export function loadingMarkInkRgb(theme) {
  return LOADING_MARK_INKS[theme === 'light' ? 'light' : 'dark'];
}

/** Canonical grey GlyphTone (`colour: 0`) for `theme` (`"light"` or `"dark"`). */
export function loadingMarkGreyTone(theme) {
  return LOADING_MARK_GREY_TONES[theme === 'light' ? 'light' : 'dark'];
}
