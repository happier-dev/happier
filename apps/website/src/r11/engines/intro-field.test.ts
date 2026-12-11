// @vitest-environment jsdom
// The intro's field (approved spec: design lab loading-mark-1205 website-intro, owner 12-08): its counts, the feed plan
// and the remnant's loop (15 fps, paused while hidden or scrolled away, never under reduced motion).
import { afterEach, describe, expect, it, vi } from 'vitest';

type Mod = {
  fieldCount: (W: number, H: number) => number;
  remnantCount: (W: number, H: number) => number;
  gathers: (n: number, share: number) => boolean;
  gatherShare: (W: number) => number;
  markFeed: (o: Record<string, unknown>) => {
    flights: unknown[];
    waits: Map<number, number>;
    origins: unknown[];
  };
  REMNANT_FPS: number;
  createRemnant: (
    o: Record<string, unknown>,
  ) => null | {
    mount: () => void;
    destroy: () => void;
    running: boolean;
    time: number;
    frames: number;
    count: number;
  };
};
const load = async () => (await import('./intro-field.js')) as unknown as Mod;

const media = (reduce: boolean) =>
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((q: string) => ({
      matches: reduce && q.includes('reduced-motion'),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('intro field', () => {
  it('sizes the field, the remnant and the line share per viewport as approved', async () => {
    const F = await load();
    expect(F.fieldCount(1440, 900)).toBe(173);
    expect(F.fieldCount(390, 844)).toBe(44);
    expect(F.remnantCount(1440, 900)).toBe(26);
    expect(F.remnantCount(390, 844)).toBe(7);
    // The lab's capture: 320 of the line's 1 038 glyphs at 1440, 67 of 373 on a phone.
    const share = (n: number, W: number) =>
      Array.from({ length: n }, (_, i) => i).filter((i) =>
        F.gathers(i, F.gatherShare(W)),
      ).length;
    expect(share(1038, 1440)).toBe(320);
    expect(share(373, 390)).toBe(67);
  });

  it('lands each character where the approaching mark holds its point, the mark full size at the last landing', async () => {
    const F = await load();
    const M = (await import('./intro-mark.js')) as unknown as {
      markCells: () => Array<{ i: number; j: number; x: number; y: number; frontS: number }>;
      markApproachScale: (since: number, endS: number) => number;
    };
    // The mark comes closer from 0.7 of its size, decelerating, and stands full size from the last landing on.
    expect(M.markApproachScale(0, 0.6)).toBeCloseTo(0.7, 9);
    expect(M.markApproachScale(0.3, 0.6)).toBeCloseTo(0.7 + 0.3 * 0.75, 9);
    expect(M.markApproachScale(0.6, 0.6)).toBe(1);
    expect(M.markApproachScale(1.5, 0.6)).toBe(1);
    const cells = M.markCells();
    const box = { x: 560, y: 100 }, mark = { cx: 720, cy: 260, R: 77 };
    const gather = (index: number, cycle: number) => ({ from: { x: 160 + index, y: 40 + cycle }, emitS: index * 0.1 + cycle * 3 });
    const base = { cells, box, mark, W: 1440, H: 900, gather, gatherCount: 22 };
    const full = F.markFeed(base).flights as Array<{ tx: number; ty: number; land: number }>;
    const near = F.markFeed({ ...base, approach: M.markApproachScale }).flights as Array<{ tx: number; ty: number; land: number }>;
    const last = Math.max(...near.map(f => f.land));
    let closer = 0;
    near.forEach((f, k) => {
      // On a cell of the mark's box grid.
      expect((f.tx - box.x - 4) % 8).toBe(0);
      expect((f.ty - box.y - 8) % 16).toBe(0);
      // Within half a cell of where the mark, grown to its size at this landing, holds the cell's point.
      const k0 = M.markApproachScale(f.land, last);
      expect(Math.abs(f.tx - (mark.cx + (full[k].tx - mark.cx) * k0))).toBeLessThanOrEqual(4);
      expect(Math.abs(f.ty - (mark.cy + (full[k].ty - mark.cy) * k0))).toBeLessThanOrEqual(8);
      const d = Math.hypot(f.tx - mark.cx, f.ty - mark.cy), D = Math.hypot(full[k].tx - mark.cx, full[k].ty - mark.cy);
      if (d < D - 4) closer++;
      if (f.land === last) expect([f.tx, f.ty]).toEqual([full[k].tx, full[k].ty]);
    });
    // Most characters land late, when the mark is nearly full size; the early ones land visibly closer.
    expect(closer).toBeGreaterThan(0);
  });

  it('feeds every body cell and starts every gathering glyph from the field', async () => {
    const F = await load();
    const cells = Array.from({ length: 162 }, (_, k) => ({
      i: k % 40,
      j: Math.floor(k / 40),
      x: 8 * (k % 40) + 4,
      y: 16 * Math.floor(k / 40) + 8,
      frontS: 0.4,
    }));
    const gather = (index: number, cycle: number) => ({
      from: { x: 160 + index, y: 40 + cycle },
      emitS: index * 0.1 + cycle * 3,
    });
    const plan = F.markFeed({
      cells,
      box: { x: 560, y: 100 },
      mark: { cx: 720, cy: 260, R: 77 },
      W: 1440,
      H: 900,
      gather,
      gatherCount: 22,
    });
    expect(plan.flights).toHaveLength(162);
    expect(plan.waits.size).toBe(162);
    // Each cell lands 0.04–0.14 s after the front would resolve it.
    for (const land of plan.waits.values()) {
      expect(land).toBeGreaterThanOrEqual(0.44);
      expect(land).toBeLessThanOrEqual(0.54);
    }
    expect(plan.origins).toHaveLength(22 * 3);
  });

  it('draws no remnant under reduced motion', async () => {
    media(true);
    const F = await load();
    expect(
      F.createRemnant({
        start: 3.5,
        theme: () => 'dark',
        free: () => () => true,
        hero: document.body,
      }),
    ).toBeNull();
    expect(document.querySelector('.intro-remnant')).toBeNull();
  });

  it('runs at 15 fps and pauses while hidden or off-screen, resuming where it was', async () => {
    media(false);
    vi.useFakeTimers();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const rafs: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafs.push(cb);
      return rafs.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {
      rafs.length = 0;
    });
    const ctx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      fillText: vi.fn(),
      globalAlpha: 1,
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    );
    let observe: ((on: boolean) => void) | null = null;
    (
      window as unknown as { IntersectionObserver: unknown }
    ).IntersectionObserver = class {
      constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) {
        observe = (on) => cb([{ isIntersecting: on }]);
      }
      observe() {}
      disconnect() {}
    };
    let hidden = false;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hidden,
    });
    const F = await load();
    const r = F.createRemnant({
      start: 3.5,
      theme: () => 'dark',
      free: () => () => true,
      hero: document.body,
    })!;
    r.mount();
    // One second of wall time: the loop wakes once per 1/15 s.
    const second = () => {
      for (let ms = 0; ms < 1000; ms += 1) {
        now += 1;
        vi.advanceTimersByTime(1);
        while (rafs.length) rafs.shift()!(now);
      }
    };
    const f0 = r.frames;
    second();
    expect(r.frames - f0).toBeGreaterThanOrEqual(F.REMNANT_FPS - 1);
    expect(r.frames - f0).toBeLessThanOrEqual(F.REMNANT_FPS + 1);
    // Hidden: no frames, and the clock does not run.
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    const t1 = r.time,
      f1 = r.frames;
    second();
    second();
    expect(r.running).toBe(false);
    expect(r.frames).toBe(f1);
    expect(r.time).toBe(t1);
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    second();
    expect(r.frames).toBeGreaterThan(f1);
    expect(r.time - t1).toBeLessThan(1.1);
    // Scrolled away (the hero leaves the viewport): stops; back on screen: runs.
    observe!(false);
    const f2 = r.frames;
    second();
    expect(r.running).toBe(false);
    expect(r.frames).toBe(f2);
    observe!(true);
    second();
    expect(r.frames).toBeGreaterThan(f2);
    r.destroy();
    expect(document.querySelector('.intro-remnant')).toBeNull();
  });

  it('uses Brand canonical grey ink for the ramp sheet and skips expired feed flights', async () => {
    const { loadingMarkInkHex } = await import('@happier-dev/brand/glyph-palette');
    const fillStyles: string[] = [];
    const drawImage = vi.fn();
    const ctx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      drawImage,
      fillText: vi.fn(),
      globalAlpha: 1,
      textAlign: 'center',
      textBaseline: 'middle',
      font: '',
      get fillStyle() {
        return fillStyles[fillStyles.length - 1] ?? '';
      },
      set fillStyle(v: string) {
        fillStyles.push(v);
      },
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    );
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { check: () => true },
    });
    const F = (await import('./intro-field.js')) as unknown as Mod & {
      createIntroField: (plan: { W: number; H: number; gather: Array<{ n: number; emit: number }> }) => (
        c: CanvasRenderingContext2D,
        o: Record<string, unknown>,
      ) => number;
    };
    const cells = [
      { i: 20, j: 10, x: 164, y: 168, frontS: 0.2 },
    ];
    const feed = F.markFeed({
      cells,
      box: { x: 560, y: 100 },
      mark: { cx: 720, cy: 260, R: 77 },
      W: 1440,
      H: 900,
      gather: (index: number, cycle: number) => ({
        from: { x: 160 + index, y: 40 + cycle },
        emitS: 0.1 + cycle * 3,
      }),
      gatherCount: 1,
    }) as { flights: unknown[]; waits: Map<number, number>; origins: unknown[]; maxFlightEnd: number };
    expect(feed.maxFlightEnd).toBeGreaterThan(0.25);

    const draw = F.createIntroField({ W: 1440, H: 900, gather: [] });
    const quiet = {
      line: { x0: 215, x1: 1223, y0: 332, y1: 533 },
      mark: { cx: 720, cy: 260, R: 77 },
      Q: 72,
    };
    const drawnDark = draw(ctx as unknown as CanvasRenderingContext2D, {
      theme: 'dark',
      dpr: 1,
      t: 0.1,
      wt: 0,
      quiet,
      free: () => true,
      feed,
      markAlpha: 1,
    });
    expect(drawnDark).toBeGreaterThan(0);
    expect(fillStyles).toContain(loadingMarkInkHex('dark').secondary);

    draw(ctx as unknown as CanvasRenderingContext2D, {
      theme: 'light',
      dpr: 1,
      t: 2.5,
      wt: 2.4,
      quiet,
      free: () => true,
      feed,
      markAlpha: 0,
    });
    expect(fillStyles).toContain(loadingMarkInkHex('light').secondary);
  });

  it('remnant steady-state frames clear only drawn glyph bounds instead of full viewport', async () => {
    media(false);
    vi.useFakeTimers();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { check: () => true } });
    const clearCalls: Array<[number, number, number, number]> = [];
    const ctx = {
      setTransform: vi.fn(),
      clearRect: vi.fn((x: number, y: number, w: number, h: number) => {
        clearCalls.push([x, y, w, h]);
      }),
      drawImage: vi.fn(),
      fillText: vi.fn(),
      globalAlpha: 1,
      textAlign: 'center',
      textBaseline: 'middle',
      font: '',
      fillStyle: '',
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    );
    const F = await load();
    const r = F.createRemnant({
      start: 3.5,
      theme: () => 'dark',
      free: () => () => true,
      hero: document.body,
    })!;
    r.mount();
    // Advance 3 steady-state frames and measure cleared pixel area on the 3rd frame.
    for (let f = 0; f < 3; f++) {
      clearCalls.length = 0;
      now += 70;
      vi.advanceTimersByTime(70);
    }
    const clearedArea = clearCalls.reduce((sum, [, , w, h]) => sum + w * h, 0);
    const fullViewportArea = 1440 * 900;
    expect(clearCalls.length).toBeGreaterThan(0);
    expect(clearedArea).toBeLessThan(fullViewportArea * 0.05);
    r.destroy();
  });
});
