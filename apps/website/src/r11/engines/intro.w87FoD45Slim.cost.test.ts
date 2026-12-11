// @vitest-environment jsdom
import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadingGatheringDigits, loadingGatheringFlight, loadingMarkRadius } from '@happier-dev/brand/glyph-scene';

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('W87 FO-D45 website intro cost contracts and bit-exact parity', () => {
  it('intro-field.js: avoids redundant Math.hypot on quiet-zone fast paths and preserves bit-exact draw calls across 1440@2 and 390@2', async () => {
    const { markCells, markApproachScale } = (await import('./intro-mark.js')) as unknown as {
      markCells: () => Array<{ i: number; j: number; x: number; y: number; frontS: number }>;
      markApproachScale: (since: number, endS: number) => number;
    };
    const { createIntroField, markFeed } = (await import('./intro-field.js')) as unknown as {
      createIntroField: (plan: { W: number; H: number; gather: Array<{ n: number; emit: number }> }) => (
        ctx: CanvasRenderingContext2D,
        o: Record<string, unknown>,
      ) => number;
      markFeed: (o: Record<string, unknown>) => Record<string, unknown>;
    };

    const sheetCtx = { fillStyle: '', textAlign: '', textBaseline: '', font: '', fillText: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(sheetCtx as unknown as CanvasRenderingContext2D);
    Object.defineProperty(document, 'fonts', { configurable: true, value: { check: () => true } });

    const cells = markCells();
    const expected: Record<string, { sha: string; maxHypot: number }> = {
      '1440@2': { sha: '6268adcf355f0f07daa989dccb60be3ad8bddbe365916c7881d64373f83e63cb', maxHypot: 4000 },
      '390@2': { sha: 'ac65f826e420ea42f974cb2fbe9e653eda672388463df4138772b611017e9b95', maxHypot: 1200 },
    };

    for (const [vp, W, H] of [['1440@2', 1440, 900], ['390@2', 390, 844]] as const) {
      const cy = Math.round(H * 0.3);
      const box = { x: Math.round(W / 2 - 160), y: Math.round(cy - 160) };
      const mark = { cx: W / 2, cy, R: loadingMarkRadius };
      const feed = markFeed({
        cells, box, mark, W, H,
        gather: (i: number, c: number) => loadingGatheringFlight(i, c),
        gatherCount: loadingGatheringDigits,
        approach: markApproachScale,
      });
      const draw = createIntroField({
        W, H,
        gather: Array.from({ length: W < 600 ? 67 : 320 }, (_, i) => ({ n: i, emit: 0.1 + (i % 40) * 0.02 })),
      });
      const quiet = { line: { x0: W * 0.15, x1: W * 0.85, y0: H * 0.45, y1: H * 0.58 }, mark, Q: W < 600 ? 48 : 72 };
      const fh = crypto.createHash('sha256');
      const hypotSpy = vi.spyOn(Math, 'hypot');
      const ctx = {
        globalAlpha: 1,
        drawImage(_s: unknown, sx: number, sy: number, _sw: number, _sh: number, dx: number, dy: number) {
          fh.update(`${this.globalAlpha.toFixed(6)}:${sx},${sy},${dx},${dy};`);
        },
      };
      for (let i = 0; i < 60; i++) {
        const wt = i * 0.035;
        draw(ctx as unknown as CanvasRenderingContext2D, {
          theme: 'dark', dpr: 2, t: wt + 0.1, wt, quiet, free: () => true, feed,
          markAlpha: wt < 1.85 ? 1 : Math.max(0, 1 - (wt - 1.85) / 0.3),
        });
      }
      const hypotCalls = hypotSpy.mock.calls.length;
      hypotSpy.mockRestore();

      expect(fh.digest('hex'), `${vp} bit-exact draw parity`).toBe(expected[vp]!.sha);
      expect(hypotCalls, `${vp} quiet-zone Math.hypot calls`).toBeLessThan(expected[vp]!.maxHypot);
    }
  });

  it('intro.js: overlay assembly hoists Math.exp(-6) out of crit() and avoids redundant unchanged DOM style writes in paintOverlayCopy()', async () => {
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
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      let ctx = ctxByCanvas.get(this);
      if (!ctx) {
        ctx = {
          fillStyle: '', font: '', textAlign: '', textBaseline: '', globalAlpha: 1,
          globalCompositeOperation: 'source-over', filter: 'none', imageSmoothingEnabled: true, imageSmoothingQuality: 'high',
          setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), fillText: vi.fn(), drawImage: vi.fn(),
          beginPath: vi.fn(), roundRect: vi.fn(), fill: vi.fn(),
          measureText: vi.fn((s: string) => ({ width: s.length * 10 })),
          createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
          createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
          getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
            const data = new Uint8ClampedArray(w * h * 4);
            for (let y = 0; y < Math.min(h, 40); y += 1) {
              for (let x = 0; x < Math.min(w, 80); x += 1) data[(y * w + x) * 4 + 3] = 255;
            }
            return { data };
          }),
        };
        ctxByCanvas.set(this, ctx);
      }
      return ctx as unknown as CanvasRenderingContext2D;
    });

    const rafRef: { current: FrameRequestCallback | null } = { current: null };
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { rafRef.current = cb; return 1; });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => { rafRef.current = null; });

    const frame = document.createElement('div');
    const h1 = document.createElement('h1');
    const l1a = document.createElement('span');
    const l2 = document.createElement('span');
    const r1 = document.createElement('div');
    document.body.append(frame, h1, l1a, l2, r1);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 1000, 600));
    Object.defineProperty(frame, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(frame, 'clientHeight', { value: 600, configurable: true });

    const intro = createIntro({
      frame,
      stage: { rest: { cx: 500, cy: 500, R: 280, H: 600 }, ready: true },
      theme: () => 'dark',
      copy: { h1, box: frame, hl: h1, line1: () => [l1a], line2: l2, rest: [r1], items: [h1, r1] },
      hooks: { frame: vi.fn(), settled: vi.fn(), hold: vi.fn() },
    });

    const tStart = 1000;
    vi.spyOn(performance, 'now').mockReturnValue(tStart);
    expect(intro.play({ style: 'overlay' })).toBe(true);

    let expMinus6Calls = 0;
    const origExp = Math.exp;
    const expSpy = vi.spyOn(Math, 'exp').mockImplementation((x) => {
      if (x === -6) expMinus6Calls += 1;
      return origExp(x);
    });
    const r1SetOpacity = vi.spyOn(r1.style, 'opacity', 'set');

    // Step 15 frames during line assembly (t=0.2..0.7s, before hero elements begin appearing at rel0=1.75s).
    for (let i = 1; i <= 15; i += 1) {
      rafRef.current?.(tStart + 300 + i * 33);
    }

    expSpy.mockRestore();
    expect(expMinus6Calls, 'crit() must not recompute Math.exp(-6) per cell per frame').toBe(0);
    expect(r1SetOpacity.mock.calls.length, 'unchanged opacity=0 elements must not rewrite DOM style every frame').toBe(0);

    intro.settle();
  });
});
