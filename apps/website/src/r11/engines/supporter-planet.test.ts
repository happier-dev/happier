import { expect, it } from 'vitest';

import { litSupporterNumbers } from './supporter-planet.js';

it('lights a named supporter whose number is above the active count, and still lights exactly that count', () => {
    // #7 was refunded: 8 active numbers out of 1–9, and #9 chose to show a name.
    const lit = litSupporterNumbers({ total: 8, entries: [{ number: 9, name: 'Nine', since: null }] }, 100);
    expect(lit.has(9)).toBe(true);
    expect(lit.size).toBe(8);
});

it('never lights more dots than the planet has', () => {
    const lit = litSupporterNumbers({ total: 50, entries: [{ number: 60, name: 'Far', since: null }] }, 20);
    expect(lit.size).toBe(20);
    expect(lit.has(60)).toBe(false);
});
