import { describe, expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { ReadingDots, type ReadingDot } from './ReadingDots.js';

const MIN = 60_000;
const readings: ReadingDot[] = Array.from({ length: 30 }, (_, index) => ({
  at: index * 5 * MIN, value: 0.8 + index * 0.02, flagged: 0.8 + index * 0.02 > 1.2,
}));

describe('ReadingDots', () => {
  it('draws one dot per reading inside its plot, the flagged ones in their colour, and the limit as a labelled rule', () => {
    const view = mountThroughReactNativeWeb(<ReadingDots theme={theme} label="Checkout speed, last 30 runs" readings={readings}
      limit={{ value: 1.2, label: 'Your limit, 1.2 s' }} flagColor="#c80" width={300} plotHeight={60} startLabel="3 h ago" endLabel="Now" />);
    try {
      const dots = [...view.container.querySelectorAll('circle')];
      expect(dots).toHaveLength(30);
      expect(dots.filter((dot) => dot.getAttribute('fill') === '#c80')).toHaveLength(readings.filter((reading) => reading.flagged).length);
      for (const dot of dots) {
        const cy = Number(dot.getAttribute('cy'));
        expect(cy).toBeGreaterThanOrEqual(0);
        expect(cy).toBeLessThanOrEqual(60);
      }
      expect(view.container.querySelectorAll('line[stroke-dasharray]')).toHaveLength(1);
      expect(view.container.textContent).toContain('Your limit, 1.2 s');
      expect(view.container.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Checkout speed, last 30 runs');
    } finally { view.unmount(); }
  });

  it('stands the newest reading out as the larger dot at the end', () => {
    const view = mountThroughReactNativeWeb(<ReadingDots theme={theme} label="Runs" readings={readings} width={300} plotHeight={60}
      startLabel="3 h ago" endLabel="Now" />);
    try {
      const dots = [...view.container.querySelectorAll('circle')];
      const radii = dots.map((dot) => Number(dot.getAttribute('r')));
      expect(Math.max(...radii)).toBe(radii.at(-1));
      expect(radii.filter((radius) => radius === Math.max(...radii))).toHaveLength(1);
      expect(Number(dots.at(-1)?.getAttribute('cx'))).toBeGreaterThan(Number(dots[0]?.getAttribute('cx')));
    } finally { view.unmount(); }
  });

  it('ends its time axis at `until`, so readings that stopped stand short of the end', () => {
    const last = readings.at(-1)!.at;
    const props = { theme, label: 'Runs', readings, width: 300, plotHeight: 60, startLabel: '3 h ago', endLabel: 'Now' };
    const ending = mountThroughReactNativeWeb(<ReadingDots {...props} />);
    const stopped = mountThroughReactNativeWeb(<ReadingDots {...props} until={last + (last - readings[0]!.at)} />);
    try {
      const newestX = (view: typeof ending) => Number([...view.container.querySelectorAll('circle')].at(-1)?.getAttribute('cx'));
      // Half the axis has no readings: the newest dot stands near the middle, not at the end.
      expect(newestX(stopped)).toBeLessThan(newestX(ending) * 0.6);
    } finally { ending.unmount(); stopped.unmount(); }
  });
});
