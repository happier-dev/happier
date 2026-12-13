import { describe, expect, it } from 'vitest';

import { resolveIconPixelGridNudgePx } from './iconOpticalAlignment';

// Measured on the Git "Show as" control (1440 and 390, light and dark): the three-bar `list` glyph drawn at 14px
// centres its middle bar on a pixel boundary (y = 7.0), so every bar spread over two rows at half ink and the chosen
// segment's glyph read fainter than the tree glyph beside it. Half a pixel down puts the bars on whole rows.
describe('resolveIconPixelGridNudgePx', () => {
    it('lands the three-bar list glyph on whole pixel rows at the 14px step', () => {
        expect(resolveIconPixelGridNudgePx('list', 14)).toBe(0.5);
    });

    it('leaves the list glyph alone at sizes that were not measured, and other glyphs alone', () => {
        expect(resolveIconPixelGridNudgePx('list', 16)).toBe(0);
        expect(resolveIconPixelGridNudgePx('tree-structure', 14)).toBe(0);
    });
});
