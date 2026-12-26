import { expect, it } from 'vitest';

import { litSupporterNumbers } from './supporter-planet.js';

it('lights a named supporter whose number is above the active count, and still lights exactly that count', () => {
    // #7 was refunded: 8 active numbers out of 1–9, and #9 chose to show a name.
    const lit = litSupporterNumbers({ total: 8, entries: [{ number: 9, name: 'Nine', since: null }] }, 100);
    expect(lit.has(9)).toBe(true);
    expect(lit.size).toBe(8);
});

it('leaves a refunded number dark when the supporters around it show no name', () => {
    const active = [1, 2, 3, 4, 5, 6, 8, 9].map((number) => ({ number, name: null, since: null }));
    expect([...litSupporterNumbers({ total: 8, entries: active }, 100)].sort()).toEqual([1, 2, 3, 4, 5, 6, 8, 9]);
});

it('fills no gap for a listed supporter whose number is beyond the planet', () => {
    const entries = [1, 501].map((number) => ({ number, name: null, since: null }));
    expect([...litSupporterNumbers({ total: 2, entries }, 500)]).toEqual([1]);
});

it('never lights more dots than the planet has', () => {
    const lit = litSupporterNumbers({ total: 50, entries: [{ number: 60, name: 'Far', since: null }] }, 20);
    expect(lit.size).toBe(20);
    expect(lit.has(60)).toBe(false);
});
