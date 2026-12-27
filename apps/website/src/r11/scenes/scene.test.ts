// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let frames: FrameRequestCallback[] = [];
let show: (seen: boolean) => void = () => {};

beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('IntersectionObserver', class {
        constructor(report: (entries: { isIntersecting: boolean }[]) => void) { show = (isIntersecting) => report([{ isIntersecting }]); }
        observe() {}
    });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules(); });

it('runs a scene only while it is on screen, and never backwards', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    const { timeline } = await import('./scene.js');
    const times: number[] = [];
    timeline({ el: document.body, frame: (t: number) => times.push(t) });
    expect(frames).toHaveLength(0);

    show(true);
    frames.shift()?.(990); // the browser's frame began before the scene was seen
    frames.shift()?.(1006);
    expect(Math.min(...times)).toBe(0);
    expect(times.at(-1)).toBeCloseTo(0.016);

    show(false);
    const drawn = times.length;
    frames.shift()?.(1022);
    expect(times).toHaveLength(drawn);
    expect(frames).toHaveLength(0);
});
