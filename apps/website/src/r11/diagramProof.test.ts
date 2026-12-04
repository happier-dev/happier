// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import agents from './data/agents.js';
import bots from './data/bots.js';
import browser from './data/browser.js';
import computerUse from './data/computer-use.js';
import databases from './data/databases.js';
import files from './data/files.js';
import search from './data/search.js';
import servers from './data/servers.js';
import telemetry from './data/telemetry.js';
import terminal from './data/terminal.js';
import { cropAt } from './engines/diagram/crop.js';
import { renderEditorialHtml } from './editorialRenderer';

const PAGES = {
  agents,
  bots,
  browser,
  'computer-use': computerUse,
  databases,
  files,
  search,
  servers,
  telemetry,
  terminal,
};

describe('a feature diagram on phones', () => {
  it.each(Object.entries(PAGES))(
    '%s: every step keeps its proof as a readable phone crop',
    (slug, data) => {
      const page = document.createElement('div');
      page.innerHTML = renderEditorialHtml(slug, data);
      const steps = [...page.querySelectorAll('.ed-dg .dg__shot')];
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) {
        // The picture a phone shows: the step's own capture, or its `narrow` twin; a phone device is too small to read there.
        const phonePic = step.querySelector(':scope > .dg-pic:not(.only-wide)');
        expect(
          phonePic?.classList.contains('dg-pic--phone'),
          `step ${(step as HTMLElement).dataset.shot} shows a whole phone`,
        ).toBe(false);
        expect(
          phonePic?.querySelector('.ed-shot[data-mcrop]'),
          `step ${(step as HTMLElement).dataset.shot} has no phone crop`,
        ).toBeTruthy();
      }
    },
  );
});

// The board and the proof frame have their phone size in the server HTML, so nothing changes size when the page's script
// mounts the diagram (R20-ARRIVAL). The crop is CSS in the phone body's width (100cqw); evaluate it at a phone width.
const evalCss = (expr: string, w: number, vars: Record<string, number>): number => {
    const js = expr
        .replace(/var\(--([a-z]+)\)/g, (_, k: string) => String(vars[k]))
        .replace(/100cqw/g, String(w))
        .replace(/px/g, '')
        .replace(/calc\(/g, '(')
        .replace(/\bmin\(/g, 'Math.min(')
        .replace(/\bmax\(/g, 'Math.max(');
    return Function(`return ${js}`)() as number;
};
/** An inline style's custom properties, read from the attribute (jsdom drops values it cannot parse, such as cqw). */
const styleVars = (el: Element | null): Record<string, string> =>
    Object.fromEntries(
        (el?.getAttribute('style') ?? '')
            .split(';')
            .map((d) => /^\s*--([a-z]+)\s*:(.*)$/.exec(d))
            .filter((m): m is RegExpExecArray => !!m)
            .map((m) => [m[1], m[2].trim()]),
    );

describe('a feature diagram on arrival', () => {
    it.each(Object.entries(PAGES))('%s: the server HTML has the phone board and proof frame at their final size', (slug, data) => {
        const page = document.createElement('div');
        page.innerHTML = renderEditorialHtml(slug, data);
        const map = styleVars(page.querySelector('.ed-dg .dg__map'));
        const model = data.sections.find((s: { type: string }) => s.type === 'diagram').model;
        for (const w of [290, 320, 400]) {
            const bh = evalCss(map.bh ?? 'NaN', w, {});
            const dgt = evalCss(map.dgt ?? 'NaN', w, {});
            const dgh = evalCss(map.dgh ?? 'NaN', w, { bh, dgt });
            const crop = cropAt(model, w);
            expect(bh).toBeCloseTo(crop.bh, 2);
            expect(dgt).toBeCloseTo(crop.top, 2);
            expect(dgh).toBeCloseTo(crop.h, 2);
            expect(dgh).toBeGreaterThan(100);
        }
        // The frame holds the tallest picture a phone shows, at most a 1.25 frame: every picture fits and one fills it.
        const sha = Number(styleVars(page.querySelector('.ed-dg .dg__shots')).sha);
        const shapes = [...page.querySelectorAll<HTMLElement>('.ed-dg .dg__shot > .dg-pic:not(.only-wide)')].map((pic) => {
            const cap = pic.querySelector<HTMLElement>('.ed-shot');
            return cap ? Math.max(1.25, Number(styleVars(cap)[cap.hasAttribute('data-mcrop') ? 'mar' : 'ar'])) : 1.25;
        });
        expect(shapes.length).toBeGreaterThan(0);
        for (const r of shapes) expect(sha).toBeLessThanOrEqual(r + 1e-3);
        expect(Math.min(...shapes)).toBeCloseTo(sha, 3);
    });
});
