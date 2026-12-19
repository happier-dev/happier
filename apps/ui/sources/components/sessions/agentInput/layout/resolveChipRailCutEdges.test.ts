import { describe, expect, it } from 'vitest';

import { resolveChipRailCutEdges } from './resolveChipRailCutEdges';

// Chip rects relative to the rail's left edge, 6px apart, in a 300px rail.
const chip = (left: number, right: number) => ({ left, right });
const rail = { viewportWidth: 300, scrollLeft: 0 };

describe('resolveChipRailCutEdges', () => {
    it('ends the rail at the last whole chip when the next chip would be cut', () => {
        const items = [chip(0, 80), chip(86, 170), chip(176, 250), chip(256, 340)];
        // The fourth chip starts inside the rail but runs past it: it goes whole, not as "Wo…".
        expect(resolveChipRailCutEdges({ ...rail, items })).toEqual({ end: { solidUntilPx: 250, clearFromPx: 256 } });
    });

    it('keeps a chip that is mostly in view instead of hiding it behind a gap (QA-PHONE P2), clear of the scroll arrow', () => {
        // The 390 composer: a 298px rail whose folder chip starts at 155 and runs past the end. It stays, and fades
        // out before the 24px the arrow stands in.
        expect(resolveChipRailCutEdges({ viewportWidth: 298, scrollLeft: 0, items: [chip(0, 149), chip(155, 420)] }))
            .toEqual({ end: { solidUntilPx: 250, clearFromPx: 274 } });
        expect(resolveChipRailCutEdges({ ...rail, scrollLeft: 120, items: [chip(-120, 150), chip(156, 290)] }))
            .toEqual({ start: { clearUntilPx: 24, solidFromPx: 48 } });
    });

    it('leaves a rail alone when every chip is whole, and its trailing edge when it is scrolled to its end', () => {
        expect(resolveChipRailCutEdges({ ...rail, items: [chip(0, 80), chip(86, 170)] })).toEqual({});
        expect(resolveChipRailCutEdges({ ...rail, scrollLeft: 120, items: [chip(-120, -40), chip(0, 60), chip(66, 270)] }))
            .toEqual({ start: { clearUntilPx: 24, solidFromPx: 48 } });
    });

    it('hides nothing on a rail whose width is not measured yet', () => {
        expect(resolveChipRailCutEdges({ viewportWidth: 0, scrollLeft: 0, items: [chip(0, 80), chip(86, 170)] })).toEqual({});
    });

    it('fades the only chip in view before the scroll arrow when it is wider than the rail', () => {
        expect(resolveChipRailCutEdges({ ...rail, items: [chip(0, 420), chip(426, 500)] }))
            .toEqual({ end: { solidUntilPx: 252, clearFromPx: 276 } });
    });

    it('starts the rail at the first whole chip once the leading chip is scrolled partly out', () => {
        const items = [chip(-60, 20), chip(26, 110), chip(116, 200), chip(206, 290)];
        expect(resolveChipRailCutEdges({ ...rail, scrollLeft: 60, items })).toEqual({ start: { clearUntilPx: 20, solidFromPx: 26 } });
    });

    it('clips both ends of a rail scrolled into the middle', () => {
        const items = [chip(-60, 20), chip(26, 110), chip(116, 200), chip(206, 270), chip(290, 380)];
        expect(resolveChipRailCutEdges({ ...rail, scrollLeft: 60, items })).toEqual({
            start: { clearUntilPx: 20, solidFromPx: 26 },
            end: { solidUntilPx: 270, clearFromPx: 290 },
        });
    });

    it('hides a leading chip that only shows its tail, as the trailing edge hides one that only shows its head', () => {
        // Measured live at 390px (Account W composer, task attached, PRs & Issues pinned): a 306px rail scrolled to its
        // 147px end left "Use CLI settings" (143px wide) showing 38px of its tail, "ings", with only the fade over it.
        const live = [chip(-143, -109), chip(-105, 38), chip(42, 76), chip(80, 153), chip(157, 272)];
        expect(resolveChipRailCutEdges({ viewportWidth: 306, scrollLeft: 147, items: live }))
            .toEqual({ start: { clearUntilPx: 38, solidFromPx: 42 } });
        // Half the chip is still in view at 75px: it stays, clear of the arrow, rather than leaving a gap.
        const half = [chip(-106, -72), chip(-68, 75), chip(79, 113), chip(117, 190), chip(194, 309)];
        expect(resolveChipRailCutEdges({ viewportWidth: 306, scrollLeft: 110, items: half }))
            .toEqual({ start: { clearUntilPx: 24, solidFromPx: 48 }, end: { solidUntilPx: 258, clearFromPx: 282 } });
    });
});
