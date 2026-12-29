// @vitest-environment jsdom

import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LocaleSuggestion } from '../components/LocaleSuggestion';
import { DownloadBadges } from '../components/DownloadBadges';
import { DESKTOP_PLATFORMS } from '../data/downloads';
import { LocaleProvider } from '../i18n';
import * as analytics from './analytics';
import { useSiteAnalytics } from './useSiteAnalytics';

const capture = vi.hoisted(() => {
    vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test');
    return vi.fn();
});
vi.mock('posthog-js/dist/module.slim.no-external', () => ({
    default: {
        capture,
        init: (_key: string, config: { loaded: () => void }) => config.loaded(),
        set_config: vi.fn(),
    },
}));

async function mountEffects(markup = '') {
    document.body.innerHTML = markup;
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    function PageEffects() {
        useSiteAnalytics();
        return null;
    }
    await act(async () => root.render(<PageEffects />));
    return async () => act(async () => root.unmount());
}

function downloads() {
    return capture.mock.calls.filter(([name]) => name === 'download_badge_clicked');
}

function clickWithoutLeaving(link: HTMLAnchorElement) {
    link.addEventListener('click', event => event.preventDefault(), { once: true });
    link.click();
}

async function start() {
    analytics.optIn();
    await vi.dynamicImportSettled();
    expect(analytics.getAnalyticsStatus()).toBe('active');
    return analytics;
}

describe('site analytics interactions', () => {
    beforeEach(() => {
        capture.mockClear();
    });

    afterEach(() => {
        analytics.optOut();
        document.body.replaceChildren();
        window.localStorage.clear();
        history.replaceState(null, '', '/');
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('measures currently visible sections and the comparison milestone after analytics starts on /es', async () => {
        // jsdom has no layout. Sample the currently intersecting targets of each
        // live observer, as the browser does on its next intersection delivery.
        let visible = new Set<Element>();
        const active = new Set<TestObserver>();
        class TestObserver {
            targets = new Set<Element>();
            constructor(readonly callback: IntersectionObserverCallback) {}
            observe(target: Element) { this.targets.add(target); active.add(this); }
            unobserve(target: Element) { this.targets.delete(target); }
            disconnect() { this.targets.clear(); active.delete(this); }
            takeRecords() { return []; }
        }
        vi.stubGlobal('IntersectionObserver', TestObserver);
        function sample() {
            for (const observer of active) {
                const entries = Array.from(observer.targets, target => ({ target, isIntersecting: visible.has(target) }));
                observer.callback(entries as IntersectionObserverEntry[], observer as unknown as IntersectionObserver);
            }
        }

        history.replaceState(null, '', '/es');
        const { render } = await import('../entry-server');
        const unmount = await mountEffects(render('/es'));
        const hero = document.querySelector('[data-section="hero"]')!;
        const comparison = document.querySelector('[data-section="vs-remote-control"]')!;
        const faq = document.querySelector('[data-section="faq"]')!;
        const related = () => capture.mock.calls.filter(([name]) => name === 'section_viewed' || name === 'comparison_viewed');
        try {
            visible = new Set([hero, comparison, faq]);
            sample();
            expect(related()).toEqual([]);
            visible.delete(faq);
            const analytics = await start();
            sample();
            const expected = [
                ['section_viewed', { section: 'hero' }],
                ['section_viewed', { section: 'vs-remote-control' }],
                ['comparison_viewed', { subject: 'claude-code-remote-control' }],
            ];
            expect.soft(related()).toEqual(expected);
            visible.clear();
            sample();
            visible.add(hero);
            sample();
            analytics.optOut();
            visible = new Set([faq]);
            sample();
            expect.soft(related()).toEqual(expected);
            visible.clear();
            analytics.optIn();
            sample();
            expect.soft(related()).toEqual(expected);
            visible.add(faq);
            sample();
            expect.soft(related()).toEqual([...expected, ['section_viewed', { section: 'faq' }]]);
        } finally {
            await unmount();
        }
        expect(active.size).toBe(0);
    });

    it('counts a language suggestion when it becomes visible after analytics starts', async () => {
        vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ja-JP']);
        const active = new Set<TestObserver>();
        class TestObserver {
            targets = new Set<Element>();
            constructor(readonly callback: IntersectionObserverCallback, readonly options?: IntersectionObserverInit) {}
            observe(target: Element) { this.targets.add(target); active.add(this); }
            unobserve(target: Element) { this.targets.delete(target); }
            disconnect() { this.targets.clear(); active.delete(this); }
            takeRecords() { return []; }
        }
        vi.stubGlobal('IntersectionObserver', TestObserver);
        const unmount = await mountEffects('<main data-section="hero"></main>');
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        try {
            await start();
            await act(async () => root.render(
                <LocaleProvider locale="en" path="/security" availableLocales={['en', 'ja']}>
                    <LocaleSuggestion />
                </LocaleProvider>,
            ));
            const suggestion = container.querySelector('[data-section="locale-suggestion"]')!;
            expect(suggestion).toBeInstanceOf(HTMLElement);
            const impressions = () => capture.mock.calls.filter(([name]) => name === 'section_viewed');
            expect(impressions()).toEqual([]);
            for (let delivery = 0; delivery < 2; delivery++) {
                for (const observer of active) {
                    const entries = Array.from(observer.targets, target => ({
                        target,
                        // The banner is at the bottom of the first viewport.
                        isIntersecting: target === suggestion && !observer.options?.rootMargin?.includes('-'),
                    }));
                    observer.callback(entries as IntersectionObserverEntry[], observer as unknown as IntersectionObserver);
                }
            }
            expect(impressions()).toEqual([['section_viewed', { section: 'locale-suggestion' }]]);
        } finally {
            await act(async () => root.unmount());
            await unmount();
        }
    });

    it.each([
        { locale: 'fr', path: '/fr', platform: 'MacIntel', ua: 'Macintosh; Intel Mac OS X', variant: 'mac-x86_64', detected: false },
        { locale: 'en', path: '/download', platform: 'Linux x86_64', ua: 'X11; Linux x86_64', variant: 'linux-x86_64', detected: true },
    ] as const)('counts only the chosen build on $path ($platform)', async ({ locale, path, platform, ua, variant, detected }) => {
        history.replaceState(null, '', path);
        vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
        vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
        const unmount = await mountEffects();
        const section = document.body.appendChild(document.createElement('section'));
        section.dataset.section = 'hero';
        const root = createRoot(section);
        try {
            const analytics = await start();
            await act(async () => root.render(
                <LocaleProvider locale={locale} path={path}><DownloadBadges /></LocaleProvider>,
            ));

            const build = DESKTOP_PLATFORMS.find(item => item.id === variant)!;
            const main = [...section.querySelectorAll<HTMLElement>('a, button')].find(
                control => control.textContent?.trim().endsWith(detected ? 'Linux' : 'macOS'),
            )!;
            async function chooseBuild() {
                if (detected) {
                    clickWithoutLeaving(main as HTMLAnchorElement);
                    return;
                }
                await act(async () => main.click());
                const choice = document.querySelector<HTMLAnchorElement>(`[role="menu"] a[href="${build.href}"]`)!;
                await act(async () => clickWithoutLeaving(choice));
            }

            if (detected) {
                await chooseBuild();
            } else {
                await act(async () => main.click());
                expect.soft(downloads()).toEqual([]);
                const choice = document.querySelector<HTMLAnchorElement>(`[role="menu"] a[href="${build.href}"]`)!;
                await act(async () => clickWithoutLeaving(choice));
            }
            const expected = [['download_badge_clicked', { store: 'desktop', location: 'hero', variant, detected }]];
            expect.soft(downloads()).toEqual(expected);
            const count = downloads().length;
            analytics.optOut();
            await chooseBuild();
            expect(downloads()).toHaveLength(count);

        } finally {
            await act(async () => root.unmount());
            await unmount();
        }
    });

    it.each(['/', '/fr'])('counts each native FAQ toggle on %s and ignores unrelated disclosures and opt-out', async (path) => {
        history.replaceState(null, '', path);
        const { render } = await import('../entry-server');
        const unmount = await mountEffects(render(path));
        const faq = document.querySelector<HTMLDetailsElement>('#faq details')!;
        const unrelated = document.body.appendChild(document.createElement('details'));
        unrelated.innerHTML = '<summary>Unrelated</summary>';
        const question = faq.querySelector(':scope > summary')!.textContent?.trim();
        const toggles = () => capture.mock.calls.filter(([name]) => name === 'faq_opened');
        function toggle(details: HTMLDetailsElement, open: boolean) {
            return new Promise<void>(resolve => {
                details.addEventListener('toggle', () => resolve(), { once: true });
                details.open = open;
            });
        }
        try {
            await toggle(faq, true);
            await toggle(faq, false);
            const analytics = await start();
            await toggle(faq, true);
            await toggle(faq, false);
            await toggle(unrelated, true);
            analytics.optOut();
            await toggle(faq, true);
            analytics.optIn();
            expect(toggles()).toEqual([
                ['faq_opened', { question, open: true }],
                ['faq_opened', { question, open: false }],
            ]);
        } finally {
            await unmount();
        }
    });
});
