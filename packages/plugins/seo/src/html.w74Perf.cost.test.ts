import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { parsePage } from './html.js';

describe('parsePage documentEdges O(N) traversal cost contract (W74)', () => {
    it('avoids per-node Cheerio .closest() and .parents() CSS selector walks while preserving exact DOM edges', () => {
        const items: string[] = [];
        for (let i = 0; i < 200; i += 1) {
            items.push(`<li><a href="/item/${i}" rel="${i % 2 === 0 ? 'nofollow' : ''}">Item ${i}</a><img src="/img/${i}.png"></li>`);
        }
        const html = `<!doctype html><html><head><title>Test</title><link rel="canonical" href="https://example.com/"></head>
            <body>
                <header><nav><a href="/home">Home</a></nav></header>
                <main><section><div role="complementary"><a href="/side">Side</a></div><ul>${items.join('')}</ul></section></main>
                <noscript><a href="/ignored">Ignored</a></noscript>
            </body></html>`;

        const $probe = load('<div></div>');
        const cheerioProto = Object.getPrototypeOf(Object.getPrototypeOf($probe('div'))) as {
            closest: (...args: unknown[]) => unknown;
            parents: (...args: unknown[]) => unknown;
        };
        const closestSpy = vi.spyOn(cheerioProto, 'closest');
        const parentsSpy = vi.spyOn(cheerioProto, 'parents');
        try {
            const parsed = parsePage(html, 'https://example.com/');
            expect(closestSpy).toHaveBeenCalledTimes(0);
            expect(parentsSpy).toHaveBeenCalledTimes(0);

            const edges = parsed.analysis?.edges ?? [];
            expect(edges.some(edge => edge.targetUrl === 'https://example.com/ignored')).toBe(false);
            const home = edges.find(edge => edge.targetUrl === 'https://example.com/home');
            expect(home).toMatchObject({
                kind: 'link',
                anchor: 'Home',
                landmark: 'nav',
                domPath: 'html:nth-of-type(1) > body:nth-of-type(1) > header:nth-of-type(1) > nav:nth-of-type(1) > a:nth-of-type(1)',
            });
            const side = edges.find(edge => edge.targetUrl === 'https://example.com/side');
            expect(side).toMatchObject({ kind: 'link', landmark: 'complementary', anchor: 'Side' });
            const item50 = edges.find(edge => edge.targetUrl === 'https://example.com/item/50');
            expect(item50).toMatchObject({
                kind: 'link',
                landmark: 'main',
                nofollow: true,
                domPath: 'html:nth-of-type(1) > body:nth-of-type(1) > main:nth-of-type(1) > section:nth-of-type(1) > ul:nth-of-type(1) > li:nth-of-type(51) > a:nth-of-type(1)',
            });
        } finally {
            closestSpy.mockRestore();
            parentsSpy.mockRestore();
        }
    });
});
