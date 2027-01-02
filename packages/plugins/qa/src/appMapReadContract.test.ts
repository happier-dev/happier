import { describe, expect, it } from 'vitest';

import { AppMapReadResultSchema } from './appMapReadContract.js';

describe('AppMapReadResultSchema', () => {
    it('opens the map of a newer computer whose answer and pages carry fields this page does not know', () => {
        const page = { name: 'basket', title: 'Basket', way: ['Open the shop'], tests: [] };
        expect(AppMapReadResultSchema.parse({
            state: 'ready', pages: [{ ...page, later: 'a field of a newer version' }], unreadable: 0, later: [1],
        })).toEqual({ state: 'ready', pages: [page], unreadable: 0 });
    });

    it('still refuses a page without its title', () => {
        expect(AppMapReadResultSchema.safeParse({
            state: 'ready', pages: [{ name: 'basket', way: [], tests: [] }], unreadable: 0,
        }).success).toBe(false);
    });
});
