import { describe, expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { TickRibbon, type TickRibbonTick } from './TickRibbon.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 27);
const domain = { start: NOW - 90 * DAY, end: NOW };

function ticks(count: number): TickRibbonTick[] {
  return Array.from({ length: count }, (_, index) => ({
    at: NOW - ((index * 89) / count) * DAY,
    magnitude: (index % 50) + 1,
    marked: index % 17 === 0,
    outlined: index % 23 === 0,
  }));
}

const query = (root: HTMLElement, id: string) =>
  root.querySelectorAll(`[data-testid="${id}"]`);

describe('TickRibbon', () => {
  it('draws its plot at the height a small card gives it, the tallest tick and its dot inside that height', () => {
    const view = mountThroughReactNativeWeb(
      <TickRibbon theme={theme} label="Runs" ticks={ticks(12)} domain={domain} width={240}
        startLabel="8:00" endLabel="Now" plotHeight={48} />,
    );
    try {
      const svg = view.container.querySelector('svg');
      expect(svg?.getAttribute('height')).toBe('48');
      const tops = [...view.container.querySelectorAll('path')].flatMap((path) =>
        [...(path.getAttribute('d') ?? '').matchAll(/V(-?[\d.]+)/g)].map((match) => Number(match[1])));
      expect(Math.min(...tops)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...tops)).toBeLessThanOrEqual(48);
    } finally { view.unmount(); }
  });

  it('draws a thousand ticks as one path per tone, and the edge only when it falls inside the domain', () => {
    const inside = mountThroughReactNativeWeb(
      <TickRibbon
        theme={theme}
        label="Sessions"
        ticks={ticks(1000)}
        domain={domain}
        width={600}
        startLabel="90 days ago"
        endLabel="Today"
        edge={{ at: NOW - 60 * DAY, label: '60 days' }}
      />,
    );
    const outside = mountThroughReactNativeWeb(
      <TickRibbon
        theme={theme}
        label="Sessions"
        ticks={ticks(1000)}
        domain={domain}
        width={600}
        startLabel="90 days ago"
        endLabel="Today"
        edge={{ at: NOW - 365 * DAY, label: '365 days' }}
      />,
    );
    try {
      expect(
        inside.container.querySelectorAll('path').length,
      ).toBeLessThanOrEqual(4);
      expect(query(inside.container, 'tick-ribbon-edge')).toHaveLength(1);
      expect(query(outside.container, 'tick-ribbon-edge')).toHaveLength(0);
    } finally {
      inside.unmount();
      outside.unmount();
    }
  });

  it('reads as its label to assistive technology and says so when the domain holds nothing', () => {
    const empty = mountThroughReactNativeWeb(
      <TickRibbon
        theme={theme}
        label="No sessions in 90 days"
        ticks={[]}
        domain={domain}
        width={600}
        startLabel="90 days ago"
        endLabel="Today"
        emptyLabel="Nothing yet"
      />,
    );
    try {
      expect(
        empty.container.querySelector('[aria-label="No sessions in 90 days"]'),
      ).not.toBeNull();
      expect(empty.container.textContent).toContain('Nothing yet');
      expect(empty.container.querySelectorAll('path')).toHaveLength(0);
    } finally {
      empty.unmount();
    }
  });
});
