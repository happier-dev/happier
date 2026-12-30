// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { USE_CASES } from '../../useCases';
import { STORIES } from '.';
import { CARD, cardBox, cardSay, cardSVG, MOMENTS } from './cards.js';

const sprite = readFileSync('public/r11/marks/tree.svg', 'utf8');
const drawn = (slug: string) => cardSVG({ slug, story: STORIES[slug], css: readFileSync(`public/r11/styles/use-cases/${slug}.css`, 'utf8'), sprite });

describe('the cards on /use-cases', () => {
    it.each(Object.keys(STORIES))('%s: its picture is a whole SVG of its own, with every logo it uses', (slug) => {
        const svg = drawn(slug);
        const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
        expect(parsed.querySelector('parsererror')?.textContent ?? '').toBe('');
        for (const use of parsed.querySelectorAll('use')) expect(parsed.getElementById(use.getAttribute('href')!.slice(1)), use.getAttribute('href')!).not.toBeNull();
        expect(cardBox(STORIES[slug], MOMENTS[slug])[2] / cardBox(STORIES[slug], MOMENTS[slug])[3]).toBeCloseTo(CARD, 1);
    });

    it('says on a card only what somebody says in the story, inside the picture', () => {
        for (const [slug, moment] of Object.entries(MOMENTS)) {
            expect(USE_CASES.some((uc) => uc.slug === slug), slug).toBe(true);
            const say = cardSay(STORIES[slug], moment);
            expect(say, slug).toBeDefined();
            expect(say!.x, slug).toBeGreaterThan(0); expect(say!.x, slug).toBeLessThan(100);
            expect(say!.y, slug).toBeGreaterThan(0); expect(say!.y, slug).toBeLessThan(100);
        }
    });
});
