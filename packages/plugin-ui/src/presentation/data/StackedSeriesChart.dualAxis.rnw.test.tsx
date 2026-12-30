import { describe, expect, it } from 'vitest';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import {
  StackedSeriesChart,
  type StackedSeriesPlot,
} from './StackedSeriesChart.js';

const days = ['nov2', 'nov9', 'nov16', 'nov23', 'nov29'];
const clicks = {
  id: 'clicks',
  label: 'Clicks',
  fillOpacity: 0.08,
  fillFade: true,
  points: days.map((id, index) => ({
    id,
    x: index,
    y: [200, 400, 300, 600, 500][index]!,
  })),
};
const impressions = {
  id: 'impressions',
  label: 'Impressions',
  axis: 'right' as const,
  points: days.map((id, index) => ({
    id,
    x: index,
    y: [12_000, 24_000, 18_000, 36_000, 30_000][index]!,
  })),
};
const text = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.textContent ?? null;

describe('two units on one plot', () => {
  it('reads each scale on the side it measures and hands a lens the second scale', () => {
    let plot: StackedSeriesPlot | undefined;
    const mount = mountThroughReactNativeWeb(
      <StackedSeriesChart
        theme={theme}
        label="Search"
        width={480}
        size="full"
        variant="area"
        series={[clicks, impressions]}
        showScaleValues
        scaleGutter={44}
        testID="search"
        renderPlotOverlay={(next) => {
          plot = next;
          return null;
        }}
      />,
    );
    try {
      expect(
        ['search-scale-0', 'search-scale-2'].map((id) =>
          text(mount.container, id),
        ),
      ).toEqual(['0', '600']);
      expect(
        ['search-right-scale-0', 'search-right-scale-2'].map((id) =>
          text(mount.container, id),
        ),
      ).toEqual(['0', '36,000']);
      // The primary scale moves to the leading edge once a second unit claims the trailing gutter.
      expect(
        mount.container.querySelector<HTMLElement>(
          '[data-testid="search-scale-2"]',
        )!.style.left,
      ).toBe('0px');
      expect(plot?.rightScale?.max).toBe(36_000);
      expect(plot!.rightScale!.yAt(36_000)).toBeLessThan(
        plot!.rightScale!.yAt(0),
      );
    } finally {
      mount.unmount();
    }
  });

  it('drops the empty scale when Clicks is hidden and restores it when Clicks returns', async () => {
    const chart = (series: readonly (typeof clicks | typeof impressions)[]) => (
      <StackedSeriesChart theme={theme} label="Search" width={480} size="full" variant="area"
        series={series} showScaleValues showGrid scaleGutter={44} testID="search" />
    );
    const view = mountThroughReactNativeWeb(chart([clicks, impressions]));
    try {
      expect(text(view.container, 'search-scale-0')).toBe('0');
      await view.render(chart([impressions]));
      expect(text(view.container, 'search-scale-0')).toBeNull();
      expect(text(view.container, 'search-right-scale-0')).toBe('0');
      expect(text(view.container, 'search-right-scale-2')).toBe('36,000');
      await view.render(chart([clicks, impressions]));
      expect(text(view.container, 'search-scale-2')).toBe('600');
      expect(text(view.container, 'search-right-scale-2')).toBe('36,000');
    } finally { view.unmount(); }
  });

  it('keeps a one-unit chart reading its scale from the trailing gutter', () => {
    const mount = mountThroughReactNativeWeb(
      <StackedSeriesChart
        theme={theme}
        label="Clicks"
        width={480}
        size="full"
        variant="area"
        series={[clicks]}
        showScaleValues
        scaleGutter={44}
        testID="single"
      />,
    );
    try {
      expect(
        mount.container.querySelector('[data-testid="single-right-scale-0"]'),
      ).toBeNull();
      expect(
        mount.container.querySelector<HTMLElement>(
          '[data-testid="single-scale-2"]',
        )!.style.right,
      ).toBe('4px');
    } finally {
      mount.unmount();
    }
  });

  it('fades an opted-in wash to the baseline', () => {
    const mount = mountThroughReactNativeWeb(
      <StackedSeriesChart
        theme={theme}
        label="Clicks"
        width={480}
        size="full"
        variant="area"
        series={[clicks, { ...impressions, fillOpacity: 0.08 }]}
        testID="fade"
      />,
    );
    try {
      const faded = mount.container.querySelector(
        '[data-testid="fade-fade-0-0"]',
      );
      expect(faded?.getAttribute('fill')).toMatch(/^url\(#chart-fade-/u);
      expect(
        mount.container.querySelector('[data-testid="fade-fade-1-0"]'),
      ).toBeNull();
    } finally {
      mount.unmount();
    }
  });
});
