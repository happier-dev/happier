// Paper ink: the light-theme counterpart of the dark bloom.
// The light planet palette is pastel (it was made for dots that glow on white). Printed as glyphs on paper,
// pastel reads washed out, so each colour keeps its hue and is pulled down to a deep, saturated ink:
// gold becomes amber, rose becomes magenta, azure becomes cobalt. The pastel original stays as the soft
// under-glow (see stage.js and art.js), so light mode has both a rich mark and a coloured halo.
export function deepInk(r, g, b, depth = 1) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0; const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d) { h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
  // warm yellows go muddy when darkened: lean them toward orange
  if (h > 28 && h < 62) h -= (h - 28) * 0.35;
  const S = Math.min(0.96, s * 1.15 + 0.3);
  const L = (0.15 + 0.17 * l) * (1.15 - 0.15 * depth);
  const c = (1 - Math.abs(2 * L - 1)) * S, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = L - c / 2;
  const [R, G, B] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((R + m) * 255), Math.round((G + m) * 255), Math.round((B + m) * 255)];
}

/** Chroma 0..1 of an rgb triple: how much colour a pastel cell carries (used as light-theme density). */
export const chroma = (r, g, b) => (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
