import { describe, expect, it } from 'vitest';

import { nextSupporterNumberFrom } from './fetchCloudPublicSupporters';

describe('nextSupporterNumberFrom', () => {
    it('steps past the highest number listed, even when earlier numbers have left', () => {
        expect(nextSupporterNumberFrom({ total: 2, entries: [{ number: 1 }, { number: 9 }] })).toBe(10);
    });

    it('steps past the count when the list is shorter than it', () => {
        expect(nextSupporterNumberFrom({ total: 5, entries: [{ number: 3 }] })).toBe(6);
        expect(nextSupporterNumberFrom({ total: 0, entries: [] })).toBe(1);
    });
});
