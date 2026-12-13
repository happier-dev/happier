import type { IconName } from './iconRegistry.generated';

/**
 * The downward nudge that puts an icon on a text run's OPTICAL centre.
 *
 * A row centres the icon box on the label's line box, which is geometrically correct and looks
 * wrong. A line box reserves descender space it usually does not use: for the 13px UI text here the
 * box is 16px, the baseline sits 12.6px down, and lowercase mass occupies roughly 5.8–12.6px — so
 * the ink the eye actually weighs is centred about a pixel BELOW the box centre. An icon centred on
 * the box therefore reads a pixel high, which is what makes menu rows and composer chips look
 * subtly off even though every measurement says `dy: 0`.
 *
 * The value is the midpoint between two defensible targets, because the right one depends on the
 * label's own letters. Aligning to the CAP-height centre needs almost no nudge and is what mixed-case
 * text like "Default" wants; aligning to the x-height centre needs ~1.4px and is what lowercase-only
 * text wants. Calibrating to either extreme visibly misses the other — measured at 1.37 the chip
 * glyphs read low against capitalised labels, and at 0 they read high against lowercase ones.
 */
export const ICON_LABEL_OPTICAL_NUDGE_PX = 0.7;

/**
 * Apply the nudge as a TRANSFORM, not a margin.
 *
 * A margin would be wrong twice over: inside a `alignItems: 'center'` row the margin box is what
 * gets centred, so only half of it lands as movement, and the other half silently grows the row.
 * A translate moves the drawn glyph and nothing else.
 */
export const ICON_LABEL_OPTICAL_NUDGE_STYLE: { transform: { translateY: number }[] } = {
    transform: [{ translateY: ICON_LABEL_OPTICAL_NUDGE_PX }],
};

/**
 * Glyphs whose strokes sit on a pixel boundary at a measured size, and the vertical nudge that puts them on whole rows.
 * The three-bar `list` glyph is symmetric about its box, so at 14px its middle bar centres on y = 7.0 and all three bars
 * spread over two rows at half ink: the chosen segment of the Git "Show as" control read fainter than the tree glyph
 * beside it (measured at 1440 and 390, light and dark). Half a pixel down lands every bar on one row. A size is listed
 * only once it has been measured: the nudge that fixes one size blurs another.
 */
const ICON_PIXEL_GRID_NUDGE_PX: Partial<Record<IconName, Readonly<Record<number, number>>>> = {
    list: { 14: 0.5 },
};

/** The vertical nudge, in pixels, that lands `name` drawn at `renderedSizePx` on whole pixel rows; 0 where none was measured. */
export function resolveIconPixelGridNudgePx(name: IconName, renderedSizePx: number): number {
    return ICON_PIXEL_GRID_NUDGE_PX[name]?.[renderedSizePx] ?? 0;
}

/**
 * How much of a glyph slot a brand mark (an Agent, provider or service logo) takes beside interface glyphs.
 *
 * Interface glyphs (Phosphor) keep their drawing inside a padded live area, so an 18 px chip glyph inks about
 * 15.5-16.5 px (measured in the composer: shield 15 x 16.5, rocket 16 x 15.5). Brand artwork is trimmed to its box
 * and mostly solid, so drawn at the slot size it inks the whole 18 px and reads a size larger than the glyphs
 * beside it. Three quarters of the slot, before the mark's own optical scale (`pickerIconScale`, which only evens
 * marks against each other), lands a solid mark on the glyphs' visual weight. `resolveBrandMarkGlyphSlotPx` is the
 * one place that applies it (`AgentGlyphSlotMark` draws an Agent's mark through it).
 */
const BRAND_MARK_GLYPH_SLOT_RATIO = 0.75;

/** The drawn size of a brand mark in a glyph slot of `slotPx`; `markScale` is the mark's own optical scale. */
export function resolveBrandMarkGlyphSlotPx(slotPx: number, markScale = 1): number {
    return Math.round(slotPx * BRAND_MARK_GLYPH_SLOT_RATIO * markScale);
}

/**
 * An interface glyph's ink across its slot: what is left is its own side bearing. Measured in the composer at 18 px
 * (path bounds, 2026-12-01): shield 13.5, rocket 14.2, "+" 12, so 14 of 18 (a 2 px bearing each side).
 */
const INTERFACE_GLYPH_INK_RATIO = 14 / 18;

/** The empty room an interface glyph leaves each side of its `slotPx` slot. */
export function resolveInterfaceGlyphBearingPx(slotPx: number): number {
    return (slotPx * (1 - INTERFACE_GLYPH_INK_RATIO)) / 2;
}

/**
 * How far a brand mark's slot gives back each side when the mark stands beside a label (a composer chip): the empty
 * room the smaller mark leaves past an interface glyph's own side bearing, so mark→label and edge→mark read as
 * glyph→label and edge→glyph (owner, 2026-12-01: the GPT mark's label stood ~1 px further off than the shield's).
 */
export function resolveBrandMarkSlotTrimPx(slotPx: number, markPx: number): number {
    return Math.max(0, (slotPx - markPx) / 2 - resolveInterfaceGlyphBearingPx(slotPx));
}
