import { describe, expect, it } from 'vitest';

import { getDiffStats } from './calculateDiff';

describe('getDiffStats', () => {
    it('does not count the last line as changed when text is added after it', () => {
        expect(getDiffStats('We ship on Friday.', 'We ship on Friday.\nCoffee is on us.')).toEqual({ additions: 1, deletions: 0 });
        expect(getDiffStats('', 'First line')).toEqual({ additions: 1, deletions: 0 });
        expect(getDiffStats('Old line', 'New line')).toEqual({ additions: 1, deletions: 1 });
    });
});
