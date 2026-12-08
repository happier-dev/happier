import { act, Profiler, type ReactNode } from 'react';
import { expect, it } from 'vitest';
import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import { UsageDaylight, UsageWeekTide } from './UsageRhythmEncodings.js';

const labels = {
  weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const,
  clock: (hour: number) => `${hour}:00`,
  peak: () => 'Peak',
  night: () => 'Night',
  caption: () => 'Daylight',
  values: { show: 'Values', hide: 'Hide', weekdayColumn: 'Day', hourColumn: 'Hour', valueColumn: 'Tokens',
    formatValue: (value: number) => `${value} tokens`, levelNames: [] },
};
const base = { label: 'Activity', paint: { accent: '#07f', paper: '#fff', dark: false }, theme, width: 498, testID: 'rhythm', labels };
const hours = Array.from({ length: 24 }, (_, hour) => hour + 1);
const grid = Array.from({ length: 7 }, () => hours);

it.each<{ name: string; chart: ReactNode; point: [number, number]; next: [number, number] }>([
  { name: 'Week Tide', chart: <UsageWeekTide {...base} model={{ encoding: 'amount', grid }} />, point: [274, 21], next: [294, 21] },
  { name: 'Daylight', chart: <UsageDaylight {...base} model={{ encoding: 'amount', hours, night: null }} />, point: [253, 45], next: [274, 45] },
])('mounts one $name drawing and inspects a point without rerendering on intra-point motion', ({ chart, point, next }) => {
  let commits = 0;
  const mounted = mountThroughReactNativeWeb(<Profiler id="Plot" onRender={() => { commits += 1; }}>
    <ChartInteractionProvider renderDatum={(datum, visual, _id, trigger) => <span data-datum={datum.value}>
      {trigger?.({ onHoverChange: () => {}, onFocusChange: () => {}, onPress: () => {} }) ?? visual}
    </span>}>
      {chart}
    </ChartInteractionProvider>
  </Profiler>);
  try {
    const root = mounted.container;
    expect(root.querySelectorAll('svg')).toHaveLength(1);
    expect(root.querySelectorAll('[data-datum]')).toHaveLength(0);
    const targets = root.querySelectorAll('[data-testid="rhythm.plot"]');
    expect(targets).toHaveLength(1);
    const plot = targets[0]!;
    const move = (x: number, y: number) => act(() => plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y })));
    move(...point);
    expect(root.querySelectorAll('[data-datum]')).toHaveLength(1);
    expect(root.querySelector('[data-datum]')?.getAttribute('data-datum')).toBe('13 tokens');
    const inspected = commits;
    for (const offset of [1, 2, 1, 0]) move(point[0] + offset, point[1]);
    expect(commits - inspected).toBe(0);
    move(...next);
    expect(root.querySelectorAll('[data-datum]')).toHaveLength(1);
    expect(root.querySelector('[data-datum]')?.getAttribute('data-datum')).toBe('14 tokens');
  } finally { mounted.unmount(); }
});
