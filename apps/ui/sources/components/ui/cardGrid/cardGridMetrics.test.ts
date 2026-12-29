import { describe, expect, it } from 'vitest';

import { resolveCardGridSheetColumns } from './cardGridMetrics';

describe('resolveCardGridSheetColumns', () => {
    it('lays a standalone collection out about three to a phone row and more as the sheet widens (R6)', () => {
        // A 390 phone's sheet (390 − 2 × 16), a 520 window's, a wide page's, and an unmeasured sheet.
        expect(resolveCardGridSheetColumns(358, 1)).toBe(3);
        expect(resolveCardGridSheetColumns(488, 1)).toBe(4);
        expect(resolveCardGridSheetColumns(868, 1)).toBe(6);
        expect(resolveCardGridSheetColumns(1200, 1)).toBe(6);
        expect(resolveCardGridSheetColumns(0, 1)).toBe(1);
    });
});
