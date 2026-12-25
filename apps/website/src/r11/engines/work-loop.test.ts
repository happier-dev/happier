import { describe, expect, it } from 'vitest';
import { workLoopHTML } from './work-loop.js';

const ids = (html: string, attr: string) => [...html.matchAll(new RegExp(`${attr}="([^"]+)"`, 'g'))].map((m) => m[1]);

describe('work loop', () => {
    it('rests on the merge, where a person decides, and names exactly the two stops that wait', () => {
        const html = workLoopHTML();
        const stops = html.match(/<button type="button" role="tab".*?<\/button>/g) ?? [];
        expect(stops).toHaveLength(10);
        expect(stops.filter((s) => s.includes('data-gate')).map((s) => /<b>(.*?)<\/b>/.exec(s)?.[1])).toEqual(['You merge', 'You release']);
        expect(stops.filter((s) => s.includes('aria-selected="true"')).map((s) => /<b>(.*?)<\/b>/.exec(s)?.[1])).toEqual(['You merge']);
    });

    it('closes on itself: every ending goes back to a stop on the track', () => {
        const html = workLoopHTML({ id: 'x' });
        expect(ids(html, 'data-wl-to')).toEqual(['alert', 'fix', 'task']);
        expect(ids(html, 'aria-controls').sort()).toEqual(ids(html, 'role="tabpanel" id').sort());
    });

    it('is a still list without controls when compact, so a picture never holds dead buttons', () => {
        const html = workLoopHTML({ compact: true });
        expect(html).not.toMatch(/<button|role="tab"/);
        expect(html.match(/class="wl-stop"/g)).toHaveLength(10);
    });
});
