// @vitest-environment jsdom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TerminalBackground } from '../../components/TerminalBackground';

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('W34-M Pass 4: Website Canvas, Step-Rail, and Intro Cost Contracts', () => {
    it('8. TerminalBackground: 0 fillText on idle scroll settle, cancels rAF during scroll, dirty-only settle repaint, and 0 redraw on same-size resize', async () => {
        vi.useFakeTimers();
        Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true, writable: true });
        Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true, writable: true });
        Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true, writable: true });
        Object.defineProperty(window, 'matchMedia', {
            value: vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
            configurable: true,
            writable: true,
        });

        const fillText = vi.fn();
        const clearRect = vi.fn();
        const fakeCtx = {
            setTransform: vi.fn(),
            clearRect,
            scale: vi.fn(),
            fillText,
            font: '',
            textBaseline: '',
            fillStyle: '',
        };
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeCtx as unknown as CanvasRenderingContext2D);

        let rafId = 0;
        const rafQueue = new Map<number, FrameRequestCallback>();
        const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
            rafId += 1;
            rafQueue.set(rafId, cb);
            return rafId;
        });
        const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
            rafQueue.delete(id);
        });

        const host = document.createElement('div');
        document.body.appendChild(host);
        await act(async () => {
            render(<TerminalBackground />, host);
        });

        const initialDrawCalls = fillText.mock.calls.length;
        expect(initialDrawCalls).toBeGreaterThan(200);

        // 8a. 10 same-dimension resize events -> 0 extra fillText redraws!
        fillText.mockClear();
        for (let i = 0; i < 10; i += 1) {
            window.dispatchEvent(new Event('resize'));
        }
        expect(fillText).toHaveBeenCalledTimes(0);

        // 8b. 5 scroll-settle cycles while NO cells are flashing -> 0 fillText redraws (vs 5 * 600+ = 3000+)!
        for (let i = 0; i < 5; i += 1) {
            window.dispatchEvent(new Event('scroll'));
            vi.advanceTimersByTime(170);
        }
        expect(fillText).toHaveBeenCalledTimes(0);

        // 8c. Advance past max tick delay (600..1500ms) to trigger one flash tick (3-6 active cells),
        // then start scrolling: rAF must cancel immediately (0 ticks during scroll) and scroll settle
        // must repaint ONLY those 3-6 cells!
        vi.advanceTimersByTime(1600);
        expect(rafQueue.size).toBe(1);
        fillText.mockClear();
        rafSpy.mockClear();
        cancelRafSpy.mockClear();

        window.dispatchEvent(new Event('scroll'));
        expect(cancelRafSpy).toHaveBeenCalledTimes(1);
        expect(rafQueue.size).toBe(0);

        // Scroll settles after 160ms -> repaints only the 3-6 dirty cells, NOT all 600+ cells!
        vi.advanceTimersByTime(170);
        expect(fillText.mock.calls.length).toBeLessThanOrEqual(10);
        expect(fillText.mock.calls.length).toBeGreaterThan(0);

        await act(async () => {
            render(null, host);
        });
    });

    it('9. step-rail.js: fit() resolves computed font once across 8 stops (not 8x), boot rAF avoids duplicate place() reflow, and walk() reads before writing', async () => {
        Object.defineProperty(window, 'matchMedia', {
            value: vi.fn((q: string) => ({
                matches: q.includes('max-width'),
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            })),
            configurable: true,
            writable: true,
        });
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
            font: '',
            measureText: (s: string) => ({ width: s.length * 8 }),
        } as unknown as CanvasRenderingContext2D);
        vi.resetModules();
        const { armStepRail, stepRailHTML } = await import('./step-rail.js');

        const rafCbs: FrameRequestCallback[] = [];
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
            rafCbs.push(cb);
            return rafCbs.length;
        });

        const stops = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, label: `Step${i} Label` }));
        const wrap = document.createElement('div');
        wrap.innerHTML = stepRailHTML({ id: 'r1', label: 'Demo', stops });
        document.body.appendChild(wrap);
        const railEl = wrap.querySelector('[data-step-rail]') as HTMLElement;
        Object.defineProperty(railEl, 'clientWidth', { value: 360, configurable: true });
        railEl.scrollTo = vi.fn();

        const bcrSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 80, 40));
        const gcsSpy = vi.spyOn(window, 'getComputedStyle');

        const api = armStepRail(railEl);
        gcsSpy.mockClear();
        bcrSpy.mockClear();

        // Run boot rAF (relayout + initial walk).
        const firstRaf = rafCbs.shift();
        firstRaf?.(16);

        // fit() over 8 stops: at most 2 getComputedStyle calls (1 label font + 1 rail padding), not 9!
        expect(gcsSpy.mock.calls.length).toBeLessThanOrEqual(2);
        // Boot rAF should NOT call place() twice (once in relayout, once in walk) -> <= 3 bcr reads total (rail + btn + optional agent).
        expect(bcrSpy.mock.calls.length).toBeLessThanOrEqual(3);

        // walk(3) must read rects BEFORE mutating agent.style.opacity / data-jump (no write-before-read reflow).
        const agent = railEl.querySelector('.ed-loop__agent') as HTMLElement;
        const events: string[] = [];
        bcrSpy.mockImplementation(function (this: HTMLElement) {
            events.push('read');
            return new DOMRect(0, 0, 80, 40);
        });
        const origSetProp = agent.style.setProperty.bind(agent.style);
        vi.spyOn(agent.style, 'setProperty').mockImplementation((k, v) => {
            events.push(`write:${k}`);
            origSetProp(k, v);
        });
        const origToggle = agent.toggleAttribute.bind(agent);
        vi.spyOn(agent, 'toggleAttribute').mockImplementation((k, force) => {
            events.push(`attr:${k}`);
            return origToggle(k, force);
        });

        api.walk(3);
        const firstWriteIdx = events.findIndex((e) => e.startsWith('write:') || e.startsWith('attr:'));
        const lastReadIdx = events.lastIndexOf('read');
        expect(lastReadIdx).toBeGreaterThanOrEqual(0);
        expect(firstWriteIdx).toBeGreaterThan(lastReadIdx);

        api.destroy();
    });

    it('10. intro.js: overlay playback stops clearing glassCanvas once fully cleared, caches 2d contexts, and calls copy.line1() once instead of per element per frame', async () => {
        const { createIntro } = (await import('./intro.js')) as unknown as {
            createIntro: (opts: Record<string, unknown>) => {
                play: (opts?: Record<string, unknown>) => boolean;
                settle: () => void;
            };
        };
        Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true, writable: true });
        Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true, writable: true });
        Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true, writable: true });

        const ctxByCanvas = new WeakMap<HTMLCanvasElement, Record<string, unknown>>();
        let getContextCalls = 0;
        const clearRectByClass = new Map<string, number>();

        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
            getContextCalls += 1;
            let ctx = ctxByCanvas.get(this);
            if (!ctx) {
                const canvas = this;
                ctx = {
                    fillStyle: '',
                    font: '',
                    textAlign: '',
                    textBaseline: '',
                    globalAlpha: 1,
                    globalCompositeOperation: 'source-over',
                    filter: 'none',
                    imageSmoothingEnabled: true,
                    imageSmoothingQuality: 'high',
                    setTransform: vi.fn(),
                    clearRect: vi.fn(() => {
                        const cls = canvas.className || 'anon';
                        clearRectByClass.set(cls, (clearRectByClass.get(cls) ?? 0) + 1);
                    }),
                    fillRect: vi.fn(),
                    fillText: vi.fn(),
                    drawImage: vi.fn(),
                    beginPath: vi.fn(),
                    roundRect: vi.fn(),
                    fill: vi.fn(),
                    measureText: vi.fn((s: string) => ({ width: s.length * 10 })),
                    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
                    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
                    getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
                        const data = new Uint8ClampedArray(w * h * 4);
                        // Fill a small region with alpha 255 so buildOverlay creates cells.
                        for (let y = 0; y < Math.min(h, 40); y += 1) {
                            for (let x = 0; x < Math.min(w, 80); x += 1) {
                                data[(y * w + x) * 4 + 3] = 255;
                            }
                        }
                        return { data };
                    }),
                };
                ctxByCanvas.set(this, ctx);
            }
            return ctx as unknown as CanvasRenderingContext2D;
        });

        const rafRef: { current: FrameRequestCallback | null } = { current: null };
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
            rafRef.current = cb;
            return 1;
        });
        vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {
            rafRef.current = null;
        });

        const frame = document.createElement('div');
        const h1 = document.createElement('h1');
        const l1a = document.createElement('span');
        const l1b = document.createElement('span');
        const l2 = document.createElement('span');
        const r1 = document.createElement('div');
        const r2 = document.createElement('div');
        const r3 = document.createElement('div');
        document.body.append(frame, h1, l1a, l1b, l2, r1, r2, r3);
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 1000, 600));
        Object.defineProperty(frame, 'clientWidth', { value: 1000, configurable: true });
        Object.defineProperty(frame, 'clientHeight', { value: 600, configurable: true });

        let line1Calls = 0;
        const intro = createIntro({
            frame,
            stage: { rest: { cx: 500, cy: 500, R: 280, H: 600 }, ready: true },
            theme: () => 'dark',
            copy: {
                h1,
                box: frame,
                hl: h1,
                line1: () => {
                    line1Calls += 1;
                    return [l1a, l1b];
                },
                line2: l2,
                rest: [r1, r2, r3],
                items: [h1, r1, r2, r3],
            },
            hooks: { frame: vi.fn(), settled: vi.fn(), hold: vi.fn() },
        });

        const tStart = 1000;
        vi.spyOn(performance, 'now').mockReturnValue(tStart);
        expect(intro.play({ style: 'overlay' })).toBe(true);

        // Reset counters after play() initial build, then step through 40 frames in the post-clear window (t=3.05s..3.45s).
        line1Calls = 0;
        getContextCalls = 0;
        clearRectByClass.clear();

        // First advance to line time 3.05s (glass clearing finished: rel0=1.75, rel=1.25 -> done at 3.0s). The line's clock
        // starts 0.1 s after the mark's (intro.js MARK_LEAD), so that is 3.15 s after play.
        rafRef.current?.(tStart + 3150);
        const glassClearsAtDone = clearRectByClass.get('intro-glass') ?? 0;

        // Run 30 more frames between 3.06s and 3.45s.
        for (let i = 1; i <= 30; i += 1) {
            rafRef.current?.(tStart + 3150 + i * 13);
        }

        // After glass finishes clearing, 0 additional full-viewport glassCanvas clearRect calls!
        expect((clearRectByClass.get('intro-glass') ?? 0) - glassClearsAtDone).toBe(0);
        // Cached 2d contexts -> 0 per-frame getContext('2d') calls during animation ticks!
        expect(getContextCalls).toBe(0);
        // copy.line1() cached in buildOverlay -> 0 per-frame calls during animation ticks (vs 31 * 6 = 186)!
        expect(line1Calls).toBe(0);

        intro.settle();
    });
});
