import { act, Profiler } from 'react';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { CapacityBar } from './CapacityBar.js';

// RNW selects its instant AnimatedMock in NODE_ENV=test. Exercise its actual JS animation driver.
vi.hoisted(() => {
  process.env.NODE_ENV = 'development';
});
afterAll(() => {
  process.env.NODE_ENV = 'test';
});

const fill = (root: HTMLElement) =>
  root.querySelector<HTMLElement>('[data-testid="meter-meter-fill"]')!;
const widthOf = (root: HTMLElement) =>
  Number.parseFloat(fill(root).style.width);
const wait = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

describe('an animated capacity meter (lab rv: 600 ms value ease, 320 ms tone cross-fade)', () => {
  const bar = (value: number, color: string, reducedMotion = false) => (
    <CapacityBar
      theme={theme}
      label="Memory in use"
      value={value}
      capacity={100}
      color={color}
      size="inline"
      showCaption={false}
      animated
      reducedMotion={reducedMotion}
      testID="meter"
    />
  );

  it('draws animation frames without React commits, including retargeting and reduced motion', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    let commits = 0;
    const measured = (value: number, reducedMotion = false, color = theme.colors.text) =>
      <Profiler id="capacity" onRender={() => { commits += 1; }}>{bar(value, color, reducedMotion)}</Profiler>;
    const mount = mountThroughReactNativeWeb(measured(20));
    const frames = async (count: number) => {
      // Separate acts prevent React batching every simulated frame into one commit.
      for (let frame = 0; frame < count; frame += 1) {
        await act(async () => { await vi.advanceTimersByTimeAsync(16); });
      }
    };
    try {
      await mount.render(measured(80));
      const start = commits;
      await frames(10);
      const drawn = widthOf(mount.container);
      expect(drawn).toBeGreaterThan(20);
      expect(drawn).toBeLessThan(80);
      await mount.render(measured(30, false, theme.colors.warning));
      expect(widthOf(mount.container)).toBeCloseTo(drawn, 5);
      await frames(45);
      expect(widthOf(mount.container)).toBeCloseTo(30, 0);
      console.info('CapacityBar animation commits:', commits - start);
      expect(commits - start).toBeLessThanOrEqual(1); // The explicit retarget render only.
      await mount.render(measured(90));
      await frames(5);
      await mount.render(measured(50, true));
      expect(widthOf(mount.container)).toBe(50);
      const reduced = commits;
      await frames(45);
      expect(commits).toBe(reduced);
      expect(widthOf(mount.container)).toBe(50);
    } finally { mount.unmount(); vi.useRealTimers(); }
  });

  it('eases from where it is to each new value and settles there, retargeting mid-way', async () => {
    const mount = mountThroughReactNativeWeb(bar(20, theme.colors.text));
    try {
      expect(widthOf(mount.container)).toBeCloseTo(20, 0);
      await mount.render(bar(60, theme.colors.text));
      // The new value does not jump: the fill starts from the drawn width.
      expect(widthOf(mount.container)).toBeLessThan(55);
      await wait(150);
      const midway = widthOf(mount.container);
      expect(midway).toBeGreaterThan(20);
      // A new sample retargets from the current width, not from the old target.
      await mount.render(bar(30, theme.colors.text));
      await wait(800);
      expect(widthOf(mount.container)).toBeCloseTo(30, 0);
    } finally {
      mount.unmount();
    }
  });

  it('cross-fades its colour when the tone changes, and jumps both under reduced motion', async () => {
    // An awaited React commit can cross the first real frame, changing a rounded
    // RGB channel before the starting-colour assertion. Control only the clock;
    // RNW's actual timing driver and colour interpolation still run.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const errors = vi.spyOn(console, 'error');
    const normalize = (color: string) => { const probe = document.createElement('div'); probe.style.backgroundColor = color; return probe.style.backgroundColor; };
    const mount = mountThroughReactNativeWeb(bar(40, theme.colors.text));
    try {
      const calm = normalize(fill(mount.container).style.backgroundColor);
      await mount.render(bar(40, theme.colors.warning));
      // The tone starts from the colour on screen…
      expect(normalize(fill(mount.container).style.backgroundColor)).toBe(calm);
      await act(async () => { await vi.advanceTimersByTimeAsync(160); });
      const midway = normalize(fill(mount.container).style.backgroundColor);
      expect(midway).not.toBe(calm);
      expect(midway).not.toBe(normalize(theme.colors.warning));
      await act(async () => { await vi.advanceTimersByTimeAsync(290); });
      // …and has settled on the new one once the cross-fade is over.
      expect(normalize(fill(mount.container).style.backgroundColor)).toBe(normalize(theme.colors.warning));
      await mount.render(bar(90, theme.colors.danger, true));
      expect(widthOf(mount.container)).toBeCloseTo(90, 0);
      expect(normalize(fill(mount.container).style.backgroundColor)).toBe(normalize(theme.colors.danger));
      expect(errors.mock.calls.filter((args) => String(args[0]).includes('Cannot update a component'))).toEqual([]);
    } finally { mount.unmount(); errors.mockRestore(); vi.useRealTimers(); }
  });
});
