import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { UsageChartValues } from '../usage/charts/chartKit.js';
import { IntervalTimeline } from './IntervalTimeline.js';
import { StackedSeriesChart } from './StackedSeriesChart.js';
import { HappierDataValuesMenuContext, HappierDataValuesToggle, type HappierDataValuesMenuEntry } from './ValuesToggle.js';

const query = (root: HTMLElement, id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** The words inside a toggle carry its look; compare what the eye compares: ink and weight. */
function toggleLook(root: HTMLElement, id: string) {
  const words = query(root, id)!.querySelector<HTMLElement>('[dir]') ?? query(root, id)!.firstElementChild as HTMLElement;
  return { color: words.style.color, fontWeight: words.style.fontWeight };
}

describe('one values toggle under every chart', () => {
  it('reads the same quiet meta under a series chart, a timeline and a Usage chart', () => {
    const mount = mountThroughReactNativeWeb(<>
      <StackedSeriesChart theme={theme} label="Requests" width={480} size="full" testID="series"
        series={[{ id: 'used', label: 'Used', points: [{ id: 'a', x: 'A', y: 1 }, { id: 'b', x: 'B', y: 2 }] }]} />
      <IntervalTimeline theme={theme} label="Request timeline" size="full" domain={{ start: 0, end: 10 }} testID="timeline"
        geometry={{ width: 600, height: 200 }} intervals={[{ id: 'root', label: 'POST /checkout', start: 0, end: 10 }]} />
      <UsageChartValues theme={theme} label="Daily · Tokens" labels={{ show: 'Exact values', hide: 'Hide values' }} testID="usage"
        table={{ columns: [{ label: 'Day' }, { label: 'Tokens' }], rows: [['Mon', 1234]] }} />
    </>);
    try {
      const series = toggleLook(mount.container, 'series-values-toggle');
      expect(toggleLook(mount.container, 'timeline-values-toggle')).toEqual(series);
      expect(toggleLook(mount.container, 'usage-values-toggle')).toEqual(series);
      // Quiet: not the strong caption weight a bold word would take.
      expect(series.fontWeight).not.toBe('600');
    } finally { mount.unmount(); }
  });
});

describe("a frame's ⋯ takes every chart's values toggle", () => {
  function lender() {
    const entries = new Map<string, HappierDataValuesMenuEntry>();
    const lend = (key: string, entry: HappierDataValuesMenuEntry | null) => { if (entry) entries.set(key, entry); else entries.delete(key); };
    return { entries, lend, labels: () => [...entries.values()].map((entry) => entry.label) };
  }

  it('lends each toggle to the frame menu and opens the table under its chart from there', () => {
    const frame = lender();
    const table = { columns: [{ label: 'Day' }, { label: 'Tokens' }], rows: [['Mon', 1234]] as const };
    const mount = mountThroughReactNativeWeb(<HappierDataValuesMenuContext.Provider value={frame.lend}>
      <StackedSeriesChart theme={theme} label="Requests" width={480} size="full" testID="series"
        series={[{ id: 'used', label: 'Used', points: [{ id: 'a', x: 'A', y: 1 }, { id: 'b', x: 'B', y: 2 }] }]} />
      <UsageChartValues theme={theme} label="Daily · Tokens" labels={{ show: 'Exact values', hide: 'Hide values' }} testID="usage" table={table} />
      <UsageChartValues theme={theme} label="Mix" labels={{ show: 'Exact values', hide: 'Hide values' }} testID="keyed" table={table}
        lead={<span>Key</span>} />
    </HappierDataValuesMenuContext.Provider>);
    try {
      // No toggle under any chart, neither on its own line nor at the end of a key.
      expect(query(mount.container, 'series-values-toggle')).toBeNull();
      expect(query(mount.container, 'usage-values-toggle')).toBeNull();
      expect(query(mount.container, 'keyed-values-toggle')).toBeNull();
      expect(query(mount.container, 'keyed')?.textContent ?? mount.container.textContent).toContain('Key');
      expect(frame.labels().sort()).toEqual(['Details', 'Exact values', 'Exact values']);
      const usage = [...frame.entries.values()].find((entry) => entry.accessibilityLabel === 'Daily · Tokens · Exact values')!;
      act(() => usage.onPress());
      // The values open under their chart, and the menu entry now says what pressing does.
      expect(query(mount.container, 'usage-values')).not.toBeNull();
      expect(frame.labels()).toContain('Hide values');
    } finally { mount.unmount(); }
    expect(frame.entries.size).toBe(0);
  });
});

describe('a toggle the frame hosts draws nothing of its own (ui-refinements r16 P3 #3)', () => {
  it('lends its entry without resolving the inline text styles; standalone it still draws its quiet words', () => {
    let themeReads = 0;
    const counted = new Proxy(theme, { get(target, key, receiver) { themeReads += 1; return Reflect.get(target, key, receiver); } });
    const lent: HappierDataValuesMenuEntry[] = [];
    const hosted = mountThroughReactNativeWeb(<HappierDataValuesMenuContext.Provider value={(_key, entry) => { if (entry) lent.push(entry); }}>
      <HappierDataValuesToggle theme={counted} label="Exact values" expanded={false} onPress={() => undefined} testID="hosted-toggle" />
    </HappierDataValuesMenuContext.Provider>);
    try {
      expect(query(hosted.container, 'hosted-toggle')).toBeNull();
      expect(lent.map((entry) => entry.label)).toEqual(['Exact values']);
      expect(themeReads, 'theme reads for styles the hosted toggle never draws').toBe(0);
    } finally { hosted.unmount(); }
    const standalone = mountThroughReactNativeWeb(
      <HappierDataValuesToggle theme={theme} label="Exact values" expanded={false} onPress={() => undefined} testID="inline-toggle" />);
    try {
      expect(query(standalone.container, 'inline-toggle')?.textContent).toBe('Exact values');
      expect(toggleLook(standalone.container, 'inline-toggle').color).not.toBe('');
    } finally { standalone.unmount(); }
  });
});
