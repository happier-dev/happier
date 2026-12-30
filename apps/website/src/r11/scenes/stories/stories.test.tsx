// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LocaleProvider } from '../../../i18n';
import { R11UseCasePage } from '../../../pages/R11UseCasePage';
import { USE_CASES } from '../../useCases';
import { STORIES } from '.';
import { mount } from './stage.js';

const recordOf = (slug: string) => USE_CASES.find((uc) => uc.slug === slug)!;
const open = (slug: string) => {
    document.body.innerHTML = renderToStaticMarkup(<LocaleProvider locale="en" path={`/use-cases/${slug}`}><R11UseCasePage useCase={recordOf(slug)} /></LocaleProvider>);
    return document.body;
};
const words = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe.each(Object.keys(STORIES))('the story of %s', (slug) => {
    it('tells something in the world for every step, and keeps every step, how-to, link and question of the use case', () => {
        const uc = recordOf(slug), page = open(slug), links = [...page.querySelectorAll('main a[href]')].map((a) => a.getAttribute('href'));
        expect(STORIES[slug].steps).toHaveLength(uc.steps.length);
        uc.steps.forEach((step, i) => {
            const item = page.querySelector(`ol > #step-${i + 1}`);
            expect(words(item!.querySelector('h3'))).toBe(step.title);
            expect(words(item!.querySelector('.st__how'))).toBe(step.detail);
            expect(item!.querySelector('.st__pic [role="img"]')?.getAttribute('aria-label')).toBeTruthy();
        });
        const said = words(page);
        for (const text of [uc.title, uc.stepsTitle, uc.stepsLede, ...uc.outcomes.flatMap((o) => [o.title, o.detail]), ...uc.usedFeatures.map((f) => f.why), ...uc.faq.flatMap((f) => [f.q, f.a])]) expect(said).toContain(text);
        for (const href of [...uc.steps.map((s) => s.featureSlug), ...uc.usedFeatures.map((f) => f.slug), uc.setupDocHref]) if (href) expect(links).toContain(href);
        for (const id of ['steps', 'outcomes', 'features', 'faq']) expect(page.querySelector(`section#${id}`), id).not.toBeNull();
        expect(page.querySelectorAll('h1')).toHaveLength(1);
    });

    it('leads on to every other use case', () => {
        const next = [...open(slug).querySelectorAll('[aria-label="Other use cases"] a')].map((a) => a.getAttribute('href'));
        expect(next.sort()).toEqual(USE_CASES.filter((uc) => uc.slug !== slug).map((uc) => `/use-cases/${uc.slug}`).sort());
    });

    it('styles only its own page', () => {
        const css = readFileSync(`public/r11/styles/use-cases/${slug}.css`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@keyframes [^{]+\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
        const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((s) => !s.startsWith('@'));
        expect(selectors.filter((s) => !s.includes(`.ed--uc-${slug}`))).toEqual([]);
    });
});

describe('the stage', () => {
    /** A browser's scrolling, as far as the stage sees it: which steps have crossed the line. */
    const start = async (slug: string) => {
        const watching: Array<(entries: unknown[]) => void> = [];
        let crossed = 0;
        vi.stubGlobal('IntersectionObserver', class { constructor(fn: (entries: unknown[]) => void) { watching.push(fn); } observe() {} disconnect() {} });
        Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } });
        const page = open(slug), stage = page.querySelector<HTMLElement>('.st__stage')!, places = [...page.querySelectorAll('[data-step]')];
        places.forEach((p, i) => { p.getBoundingClientRect = () => ({ top: i < crossed ? 0 : 5000 }) as DOMRect; });
        mount(page.querySelector('[data-story]')!);
        await new Promise((done) => { setTimeout(done, 0); });
        return { stage, readTo: (n: number) => { crossed = n; watching.forEach((fn) => fn([{ isIntersecting: true }])); } };
    };

    it('says which step is being read and which have been, down the page and back up', async () => {
        const { stage, readTo } = await start('solo-builders');
        readTo(4);
        expect(stage.dataset).toMatchObject({ at: '3', been: '0 1 2 3' });
        readTo(2);
        expect(stage.dataset).toMatchObject({ at: '1', been: '0 1' });
    });

    it('keeps what somebody chose, and takes it back when it is pressed again', async () => {
        const { stage, readTo } = await start('solo-builders');
        const leave = stage.querySelector<HTMLButtonElement>('[data-set="hole=leave"]')!;
        readTo(5);
        leave.click();
        expect(leave.getAttribute('aria-pressed')).toBe('true');
        readTo(8);
        expect(stage.dataset).toMatchObject({ at: '7', hole: 'leave' });
        leave.click();
        expect(stage.dataset.hole).toBeUndefined();
    });
});
