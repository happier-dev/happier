/** An opaque or translucent CSS colour (`#rrggbb`, `rgb()`, `rgba()`) as its channels; null when it cannot be read. */
export function parseHappierRgba(color: string): readonly [number, number, number, number] | null {
  const value = color.trim();
  const hex = /^#([0-9a-fA-F]{6})$/u.exec(value);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff, 1];
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/u.exec(value);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])] : null;
}

function relativeLuminance(rgba: readonly [number, number, number, number]): number {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linear(rgba[0]) + 0.7152 * linear(rgba[1]) + 0.0722 * linear(rgba[2]);
}

/**
 * Of the theme's inks, the one that reads on a drawn mark (a band, a bar) of `mark`'s colour. Marks keep their data
 * colour in both themes, so the ink is chosen by the mark, not by the theme: the lightest ink on a saturated or dark
 * mark (white on Claude's orange and Codex's blue reads, as in the labs), the darkest only on a pale one. The split
 * sits where light text stops reading on a light fill. An unreadable colour keeps the first ink.
 */
export function happierInkOn(mark: string, inks: readonly [string, ...string[]]): string {
  const under = parseHappierRgba(mark);
  const read = inks.flatMap((ink) => {
    const rgba = parseHappierRgba(ink);
    return rgba ? [{ ink, luminance: relativeLuminance(rgba) }] : [];
  }).sort((a, b) => a.luminance - b.luminance);
  if (!under || read.length === 0) return inks[0];
  return relativeLuminance(under) > PALE_MARK_LUMINANCE ? read[0]!.ink : read[read.length - 1]!.ink;
}

/** Above this relative luminance a fill is pale (a yellow, a light tint): light text on it no longer reads. */
const PALE_MARK_LUMINANCE = 0.45;
