import * as React from 'react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useGlyphClock } from './useMomentClock';

beforeEach(() => vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => vi.useRealTimers());

it('schedules no moment frames in a retained inactive pane and resumes only its visible elapsed time', async () => {
    let seconds = 0;
    const motion = { kind: 'elapsed', durationS: Infinity, paused: false } as const;
    const paint = (time: number) => { seconds = time; };
    function Clock() { useGlyphClock(motion, 'ready', paint); return null; }
    const element = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}><Clock /></PluginSurfaceFocusEligibilityProvider>;
    const screen = await renderScreen(element(false));
    expect(vi.getTimerCount()).toBe(0);
    await screen.update(element(true));
    await act(async () => { vi.advanceTimersByTime(96); });
    expect(seconds).toBeGreaterThan(0);
    const held = seconds;
    await screen.update(element(false));
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(seconds).toBe(held);
    await screen.update(element(true));
    await act(async () => { vi.advanceTimersByTime(16); });
    expect(seconds).toBeGreaterThan(held);
    expect(seconds).toBeLessThan(held + 0.032);
    await screen.unmount();
    expect(vi.getTimerCount()).toBe(0);
});

it('renders nothing of its own when its retained pane is hidden and shown', async () => {
    let renders = 0;
    const motion = { kind: 'elapsed', durationS: Infinity, paused: true } as const;
    const paint = () => {};
    function Clock() { renders += 1; useGlyphClock(motion, 'ready', paint); return null; }
    // The pane keeps its body element: only the presentation fact flips.
    const clock = <Clock />;
    const element = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>{clock}</PluginSurfaceFocusEligibilityProvider>;
    const screen = await renderScreen(element(true));
    renders = 0;
    await screen.update(element(false));
    await screen.update(element(true));
    expect(renders).toBe(0);
    await screen.unmount();
});

it('holds an elapsed glyph scene while it waits and resumes its existing timeline without React commits', async () => {
    const frames: number[] = [];
    const paint = (seconds: number) => frames.push(seconds);
    let commits = 0;
    function Loading({ end }: { end: number }) {
        React.useLayoutEffect(() => { commits++; });
        useGlyphClock({ kind: 'elapsed', durationS: end, paused: false }, 'ready', paint);
        return null;
    }
    const screen = await renderScreen(<Loading end={0.048} />);
    await act(async () => { vi.advanceTimersByTime(112); });
    expect(frames).toEqual([0, 0.016, 0.032, 0.048]);
    expect(commits).toBe(1);
    await screen.update(<Loading end={0.08} />);
    await act(async () => { vi.advanceTimersByTime(128); });
    expect(frames.at(-1)).toBe(0.08);
    expect(commits).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
    await screen.unmount();
});

it('uses the admitted sequence time and samples once when the painter chooses Still', async () => {
    const samples: number[] = [];
    const paint = (seconds: number) => samples.push(seconds);
    const motion = {
        kind: 'sequence',
        readTimeS: (now: number) => 1 + now / 1000,
        continues: (seconds: number) => seconds < 1.05,
    } as const;
    function Clock({ ready }: { ready: 'ready' | 'still' }) { useGlyphClock(motion, ready, paint); return null; }
    const screen = await renderScreen(<Clock ready="still" />);
    expect(samples).toEqual([1]);
    expect(vi.getTimerCount()).toBe(0);
    await screen.update(<Clock ready="ready" />);
    await act(async () => { vi.advanceTimersByTime(128); });
    expect(samples.at(-1)).toBeGreaterThanOrEqual(1.05);
    expect(vi.getTimerCount()).toBe(0);
    await screen.unmount();
});

it('holds digit time outside the planet viewport while the backdrop continues', async () => {
    let shown: 'all' | 'backdrop' | 'hidden' = 'all';
    const listeners = new Set<() => void>();
    const viewport = { get: () => shown, subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    } };
    const show = (next: typeof shown) => act(async () => {
        shown = next;
        listeners.forEach(listener => listener());
    });
    const samples: [number, number][] = [];
    const paint = (time: number, digits: number) => { samples.push([time, digits]); };
    const motion = { kind: 'field-calm', epoch: 0, durationS: 4 } as const;
    function Clock() { useGlyphClock(motion, 'ready', paint, false, viewport, true); return null; }
    const screen = await renderScreen(<Clock />);
    await act(async () => { vi.advanceTimersByTime(640); });
    expect(samples.at(-1)).toEqual([0.64, 0.64]);
    expect(vi.getTimerCount()).toBe(1);
    await show('backdrop');
    await act(async () => { vi.advanceTimersByTime(2304); });
    expect(samples.at(-1)).toEqual([2.944, 0.64]);
    await show('hidden');
    const sampleCount = samples.length;
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(samples).toHaveLength(sampleCount);
    expect(vi.getTimerCount()).toBe(0);
    await show('all');
    expect(samples.at(-1)).toEqual([4, 0.64]);
    await act(async () => { vi.advanceTimersByTime(1360); });
    expect(samples.at(-1)).toEqual([4, 2]);
    expect(vi.getTimerCount()).toBe(1);
    await screen.unmount();
    expect(vi.getTimerCount()).toBe(0);
});

it('retypes settled digits without React commits and stops firing when the visible window loses focus', async () => {
    const browser = await installBrowserRuntimeForTests({ url: 'https://glyph.test/home' });
    let focused = true;
    const focus = vi.spyOn(browser.document, 'hasFocus').mockImplementation(() => focused);
    const paint = vi.fn();
    let commits = 0;
    function Clock({ digits }: { digits: boolean }) {
        React.useLayoutEffect(() => { commits++; });
        useGlyphClock(null, 'ready', paint, false, undefined, digits);
        return null;
    }
    const screen = await renderScreen(<Clock digits />);
    try {
        paint.mockClear();
        await act(async () => { vi.advanceTimersByTime(6000); });
        expect(paint).toHaveBeenCalledTimes(3);
        expect(commits).toBe(1);

        focused = false;
        browser.window.dispatchEvent(new browser.window.Event('blur'));
        paint.mockClear();
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(paint).not.toHaveBeenCalled();
        expect(commits).toBe(1);

        focused = true;
        browser.window.dispatchEvent(new browser.window.Event('focus'));
        paint.mockClear();
        await act(async () => { vi.advanceTimersByTime(6000); });
        expect(paint).toHaveBeenCalledTimes(3);
        expect(commits).toBe(1);

        await screen.update(<Clock digits={false} />);
        paint.mockClear();
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(paint).not.toHaveBeenCalled();
    } finally {
        await screen.unmount();
        focus.mockRestore();
        browser.restore();
    }
});
