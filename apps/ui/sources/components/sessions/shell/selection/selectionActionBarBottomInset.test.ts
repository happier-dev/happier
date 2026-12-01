import { describe, expect, it } from 'vitest';

import { resolveSelectionActionBarBottomInset } from './selectionActionBarBottomInset';

describe('resolveSelectionActionBarBottomInset', () => {
    it('takes the floating "+" slot in the desktop column (the "+" steps aside while it shows)', () => {
        expect(resolveSelectionActionBarBottomInset({ bottomChromeHeight: 0, newSessionSlotBottom: -32 })).toBe(-32);
        expect(resolveSelectionActionBarBottomInset({ bottomChromeHeight: 80, newSessionSlotBottom: -32 })).toBe(-32);
    });

    it('floats above a measured bottom chrome (clears the tab bar)', () => {
        // 80px tab bar + 12 gap → the bar sits above the whole tab-bar footprint.
        expect(resolveSelectionActionBarBottomInset({ bottomChromeHeight: 80, newSessionSlotBottom: null })).toBe(92);
        for (const h of [56, 64, 80]) {
            expect(resolveSelectionActionBarBottomInset({ bottomChromeHeight: h, newSessionSlotBottom: null })).toBeGreaterThan(h);
        }
    });

    it('keeps a gap above the column foot with neither', () => {
        expect(resolveSelectionActionBarBottomInset({ bottomChromeHeight: 0, newSessionSlotBottom: null })).toBe(12);
    });
});
