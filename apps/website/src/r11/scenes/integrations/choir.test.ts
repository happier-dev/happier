import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { markURL, moreMarksSVG } from '../../engines/home-tree-html.js';
import { INTEGRATION_COUNT, INTEGRATION_GROUPS } from '../../engines/integrations';
import { MORE_MARKS_URL } from '../../engines/tree-mark.js';
import { choirHTML } from './choir.js';

describe('the choir on /integrations', () => {
    it('has one singer for every name, and each logo it draws is in a sheet', () => {
        const page = choirHTML(INTEGRATION_GROUPS, markURL), more = moreMarksSVG();
        expect(page.match(/<li /g)).toHaveLength(INTEGRATION_COUNT);
        for (const [, id] of page.matchAll(/more\.svg#([^"]+)"/g)) expect(more).toContain(`<symbol id="${id}"`);
    });

    it('draws from a sheet that is up to date (else: pnpm run generate:tree-marks)', () => {
        expect(readFileSync(`public${MORE_MARKS_URL}`, 'utf8')).toBe(moreMarksSVG());
    });
});
