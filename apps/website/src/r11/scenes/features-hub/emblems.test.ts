import { describe, expect, it } from 'vitest';

import { FEATURE_GROUPS } from '../../navigation';
import { EMBLEMS } from './emblems.js';
import { fits, spyHTML } from './spy.js';

const items = FEATURE_GROUPS.flatMap((g) => g.items);
const words = (slug: string) => { const x = items.find((i) => i.slug === slug)!; return `${x.label} ${x.hint} ${EMBLEMS[slug][0]}`.toLowerCase(); };
const best = (said: string) => [...items].sort((a, b) => fits(words(b.slug), said) - fits(words(a.slug), said))[0].slug;

describe('the picture on /features', () => {
    it('hides one thing for every feature page', () => {
        expect(Object.keys(EMBLEMS).sort()).toEqual(items.map((i) => i.slug).sort());
        expect(spyHTML(items).match(/<li /g)).toHaveLength(items.length);
    });

    it.each([
        ['laptop sleeps', 'always-on'], ['change a number in excel', 'office-files'], ['slow query', 'databases'], ['ssh', 'remote-workspaces'],
        ['how much is left', 'usage'], ['telegram', 'channels'], ['host it myself', 'self-hosting'], ['pull requests', 'issues'],
    ])('finds "%s"', (said, slug) => { expect(best(said)).toBe(slug); });

    it('finds nothing when nothing fits', () => { expect(items.every((i) => fits(words(i.slug), 'zebra crossing') === 0)).toBe(true); });
});
