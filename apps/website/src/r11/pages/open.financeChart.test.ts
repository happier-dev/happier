// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';

import { OPEN_COPY } from '../../data/openCopy';
import { renderOpen } from './html/open';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('style');
    document.body.replaceChildren();
});

it('draws other costs before clipping credits and scales both months to their displayed stacks', async () => {
    const main = document.createElement('main');
    main.id = 'main';
    main.dataset.pageCopy = JSON.stringify(OPEN_COPY);
    main.innerHTML = renderOpen(OPEN_COPY, 'en', true);
    document.body.replaceChildren(main);
    document.documentElement.lang = 'en';
    for (const [name, color] of [['--azure', '#112233'], ['--fg-3', '#223344'], ['--fg-4', '#334455']] as const) {
        document.documentElement.style.setProperty(name, color);
    }
    main.querySelectorAll('[data-stage], [data-hero-stage], canvas[data-dot-icon]').forEach(node => node.remove());
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: media.includes('prefers-reduced-motion') }));
    vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
    vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    const fills = new Map<HTMLCanvasElement, { color: string; top: number; height: number }[]>();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        const bars: { color: string; top: number; height: number }[] = [];
        fills.set(this, bars);
        const context = {
            fillStyle: '',
            setTransform() {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, arc() {}, moveTo() {}, fill() {},
            createRadialGradient: () => ({ addColorStop() {} }),
            fillRect(_x: number, top: number, _w: number, height: number) {
                bars.push({ color: context.fillStyle, top, height });
            },
        };
        return context as unknown as CanvasRenderingContext2D;
    });

    const month = (date: string, ai: number, servers: number) => ({
        month: date, chfPerUsd: 1, costs: { ai, servers, marketing: 50, software: 0 },
        costsTotal: ai + servers + 50, incomeReceived: 0, earnedUsd: { hosted: 0, supporter: 0 }, people: null,
    });
    const fetch = vi.fn(async (url: string) => url.endsWith('/finances.json')
        ? Response.json({
            schemaVersion: 1, generatedAt: '2026-06-02T00:00:00Z', asOf: '2026-05-31', currency: 'USD',
            scope: 'Synthetic example', fx: { source: 'Example rate', sourceUrl: 'https://example.com/rates' },
            months: [month('2026-04', 100, -100), month('2026-05', 60, 10)], goals: [],
        })
        : new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    await import('./open.js');

    await vi.waitFor(() => expect(main.querySelector('[data-chart]')).not.toBeNull());
    const [refund, control] = Array.from(main.querySelectorAll<HTMLCanvasElement>('[data-chart] canvas'));
    const refundBars = fills.get(refund!)!;
    const controlBars = fills.get(control!)!;
    expect(refundBars.map(bar => bar.color)).toEqual(['#223344', '#334455']);
    expect(controlBars.map(bar => bar.color)).toEqual(['#112233', '#223344', '#334455']);
    expect(refundBars.at(-1)?.height).toBeCloseTo(controlBars.at(-1)!.height);
    expect(refundBars.at(-1)?.top).toBeGreaterThan(0);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('/finances.json'))).toHaveLength(1);
});
