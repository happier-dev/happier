import { act, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { HappierText } from '../../text/Text.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import type { HappierLayoutChangeEvent } from '../../portableTypes.js';
import { UsageDailyChart } from './UsageDailyChart.js';
import { UsageRhythmChart, type UsageRhythmChartProps } from './UsageRhythmChart.js';
import { UsageChartStaticMarkup } from './chartKit.js';
import { UsageWeekTide } from './UsageRhythmEncodings.js';

const levels = ['No activity', 'Quiet', 'Steady', 'Busy', 'Busiest'];
const cells = [
  { id: 'known', row: 'day', column: 'one', label: 'Monday', value: 4, valueLabel: 'Busiest' },
  { id: 'missing', row: 'day', column: 'two', label: 'Tuesday', value: null, valueLabel: 'Not recorded' },
];
const series = [{ id: 'levels', label: 'Activity level', color: '#007aff', points: cells.map(cell => ({ id: cell.id, x: cell.label, y: cell.value })) }];
const rhythm: UsageRhythmChartProps = {
  label: 'Work rhythm', values: { show: 'Exact values', hide: 'Hide values', valueColumn: 'Activity level' },
  theme, testID: 'rhythm', spacing: { body: 12, blocks: 20, block: 8 },
  headings: { calendar: <HappierText>Active days</HappierText>, weekdayHour: <HappierText>Weekday and hour</HappierText>, byHour: <HappierText>By hour</HappierText> },
  calendar: { label: 'Calendar levels', unknownLabel: 'Not recorded', cells, rows: [{ id: 'day', label: '' }], columns: [{ id: 'one', label: '' }, { id: 'two', label: '' }] },
  punch: { label: 'Punch levels', unknownLabel: 'Not recorded', cells, rows: [{ id: 'day', label: '' }], columns: [{ id: 'one', label: '' }, { id: 'two', label: '' }] },
  hours: { label: 'Hourly levels', series, variant: 'bar', size: 'tile', width: 300, valueFormatter: value => levels[value] ?? 'Not recorded' },
};

describe('Original shared Usage forms', () => {
  it('moves through exact punch-card values with one plot target', () => {
    const mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, _id, renderTrigger) =>
      renderTrigger?.({ onHoverChange() {}, onFocusChange() {}, onPress() {} })
      ?? <button tabIndex={datum.keyboard === false ? -1 : 0} aria-label={`${datum.label}: ${datum.value}`}>{visual}</button>}>
      <UsageRhythmChart {...rhythm} calendar={undefined} width={430} />
    </ChartInteractionProvider>);
    try {
      const buttons = mount.container.querySelector('[data-testid="rhythm.punchcard"]')!
        .querySelectorAll<HTMLElement>('[role="button"], button');
      expect(buttons).toHaveLength(1);
      const [plot] = buttons;
      act(() => plot!.focus());
      const press = (key: string) => act(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
      expect(plot?.getAttribute('aria-label')).toContain('Work rhythm · Monday: Busiest');
      press('ArrowRight');
      expect(document.activeElement).toBe(plot);
      expect(plot?.getAttribute('aria-label')).toContain('Work rhythm · Tuesday: Not recorded');
      expect([...buttons].filter(button => button.tabIndex === 0)).toEqual([plot]);
      press('ArrowRight');
      expect(document.activeElement).toBe(plot);
      press('Home');
      expect(document.activeElement).toBe(plot);
      expect(plot?.getAttribute('aria-label')).toContain('Monday');
    } finally { mount.unmount(); }
  });
  it('keeps the narrow hourly strip keyboard-accessible with its original two marks', () => {
    const mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, _id, renderTrigger) =>
      renderTrigger?.({ onHoverChange() {}, onFocusChange() {}, onPress() {} })
      ?? <button tabIndex={datum.keyboard === false ? -1 : 0} aria-label={`${datum.label}: ${datum.value}`}>{visual}</button>}>
      <UsageRhythmChart {...rhythm} calendar={undefined} width={320} />
    </ChartInteractionProvider>);
    try {
      const buttons = mount.container.querySelector('[data-testid="rhythm.hours"]')!
        .querySelectorAll<HTMLElement>('[role="button"], button');
      expect(buttons).toHaveLength(2);
      const [monday, tuesday] = buttons;
      act(() => monday!.focus());
      const press = (key: string) => act(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
      press('ArrowRight');
      expect(document.activeElement).toBe(tuesday);
      expect(tuesday?.getAttribute('aria-label')).toContain('Tuesday');
      expect([...buttons].filter(button => button.tabIndex === 0)).toEqual([tuesday]);
      press('ArrowRight');
      expect(document.activeElement).toBe(tuesday);
      press('Home');
      expect(document.activeElement).toBe(monday);
    } finally { mount.unmount(); }
  });
  it.each([320, 430])('offers one exact-values path for every visible rhythm mark at width %s', width => {
    const mount = mountThroughReactNativeWeb(<UsageRhythmChart {...rhythm} width={width} />);
    try {
      expect(mount.container.querySelectorAll('[data-testid="rhythm.calendar.plot"], [data-testid="rhythm.punchcard.plot"]')).toHaveLength(width < 360 ? 1 : 2);
      const toggle = mount.container.querySelector<HTMLButtonElement>('[aria-label="Work rhythm · Exact values"]');
      expect(toggle).not.toBeNull();
      act(() => toggle!.click());
      const table = mount.container.querySelector('[role="table"]');
      expect(table?.textContent).toContain('Monday');
      expect(table?.textContent).toContain('Busiest');
      expect(table?.textContent).toContain('Not recorded');
    } finally { mount.unmount(); }
  });
  it('keeps static rhythm grids visual while the existing Values disclosure carries their readings', () => {
    const mount = mountThroughReactNativeWeb(<UsageChartStaticMarkup.Provider value><UsageRhythmChart {...rhythm} width={430} /></UsageChartStaticMarkup.Provider>);
    try {
      expect(mount.container.querySelector('[data-testid="rhythm.calendar.plot"]')).toBeNull();
      expect(mount.container.querySelector('[data-testid="rhythm.punchcard.plot"]')).toBeNull();
      expect(mount.container.querySelector('[data-testid="rhythm-values"]')?.textContent).toContain('Monday');
    } finally { mount.unmount(); }
  });
  it('renders Daily ordinal data without turning unknown into zero or levels into amounts', () => {
    const mount = mountThroughReactNativeWeb(<UsageDailyChart theme={theme} testID="daily" gap={10}
      chart={{ label: 'Daily activity levels', series, size: 'tile', width: 300, valueFormatter: value => levels[value] ?? 'Not recorded' }} />);
    try {
      const chart = mount.container.querySelector('[data-testid="daily.chart"]')!;
      expect(chart).not.toBeNull();
      expect(chart.getAttribute('aria-label')).toContain('Monday: Activity level 4');
      expect(chart.getAttribute('aria-label')).toContain('Tuesday: Activity level —');
      expect(chart.getAttribute('aria-label')).not.toMatch(/tokens|events|hours/u);
    } finally { mount.unmount(); }
  });

  it.each([430, 1000])('retains calendar and punch levels with their unknown labels at width %s', width => {
    const mount = mountThroughReactNativeWeb(<UsageRhythmChart {...rhythm} width={width} />);
    try {
      expect(mount.container.querySelector('[data-testid="rhythm.calendar"]')).not.toBeNull();
      expect(mount.container.querySelector('[data-testid="rhythm.punchcard"]')).not.toBeNull();
      expect(mount.container.querySelector('[data-testid="rhythm.hours"]')).toBeNull();
      expect(mount.container.textContent).toContain('Weekday and hour');
      act(() => mount.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
      const table = mount.container.querySelector('[role="table"]')!;
      expect(table.textContent).toContain('MondayBusiest');
      expect(table.textContent).toContain('TuesdayNot recorded');
    } finally { mount.unmount(); }
  });

  it('uses the host-projected hour strip on phones and keeps a punch-only form legible', () => {
    const mount = mountThroughReactNativeWeb(<UsageRhythmChart {...rhythm} calendar={undefined} width={320} />);
    try {
      expect(mount.container.querySelector('[data-testid="rhythm.calendar"]')).toBeNull();
      expect(mount.container.querySelector('[data-testid="rhythm.punchcard"]')).toBeNull();
      expect(mount.container.querySelector('[data-testid="rhythm.hours"]')).not.toBeNull();
      expect(mount.container.textContent).toContain('By hour');
      expect(mount.container.querySelector('[data-testid="rhythm.hours"]')!.getAttribute('aria-label')).toContain('Monday: Activity level 4');
    } finally { mount.unmount(); }
  });

  it('measures an interactive host without a fixed width and recomposes its admitted punch levels', () => {
    const mount = mountThroughReactNativeWeb(<UsageRhythmChart {...rhythm} />);
    try {
      // The unmeasured (including cold SSR) form stays a matrix until the platform reports its box.
      expect(mount.container.querySelector('[data-testid="rhythm.punchcard"]')).not.toBeNull();
      const body = mount.container.querySelector('[data-testid="rhythm.rhythm"]')!;
      const onLayout = (body as unknown as { __reactLayoutHandler?: (event: HappierLayoutChangeEvent) => void }).__reactLayoutHandler;
      expect(onLayout).toBeTypeOf('function');
      for (const width of [320, 430, 320]) {
        act(() => onLayout!({ nativeEvent: { layout: { x: 0, y: 0, width, height: 200 } } }));
        expect(mount.container.querySelector('[data-testid="rhythm.punchcard"]') !== null).toBe(width >= 360);
        expect(mount.container.querySelector('[data-testid="rhythm.hours"]') !== null).toBe(width < 360);
      }
    } finally { mount.unmount(); }
  });
});


describe('Usage grids after a period change', () => {
  const calendar = (from: number, days: number) => {
    const dates = Array.from({ length: days }, (_, index) => {
      const day = from + index;
      const id = `2026-11-${String(day).padStart(2, '0')}`;
      return { id, day };
    });
    return <UsageRhythmChart {...rhythm} width={430} punch={undefined} hours={undefined} calendar={{
      ...rhythm.calendar!,
      columns: dates.map(({ id }) => ({ id, label: '' })),
      cells: dates.map(({ id, day }) => ({ id, row: 'day', column: id, label: `Nov ${day}`, value: day })),
    }} />;
  };
  const withDatumReader = (chart: ReactNode) => <ChartInteractionProvider renderDatum={(datum, _visual, _id, renderTrigger) =>
    <div data-reading={`${datum.label}: ${datum.value}`}>
      {renderTrigger?.({ onHoverChange() {}, onFocusChange() {}, onPress() {} })}
    </div>}>
    {chart}
  </ChartInteractionProvider>;

  it('keeps the mounted calendar readable and navigable when shrinking from 30 days to 7 removes its focus day', async () => {
    const mount = mountThroughReactNativeWeb(withDatumReader(calendar(1, 30)));
    const plot = () => mount.container.querySelector<HTMLElement>('[data-testid="rhythm.calendar.plot"]');
    const button = () => plot()?.querySelector<HTMLElement>('[role="button"], button');
    const press = (key: string) => act(() => button()?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
    try {
      const originalPlot = plot();
      act(() => button()?.focus());
      press('ArrowRight');
      expect(button()?.getAttribute('aria-label')).toBe('Work rhythm · Nov 2: 2');
      await mount.render(withDatumReader(calendar(24, 7)));
      expect(plot()).toBe(originalPlot);
      expect(button()?.getAttribute('aria-label')).toBe('Work rhythm · Nov 24: 24');
      press('ArrowRight');
      expect(button()?.getAttribute('aria-label')).toBe('Work rhythm · Nov 25: 25');
      act(() => plot()?.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 1, clientY: 1 })));
      expect(plot()?.querySelector('[data-reading]')?.getAttribute('data-reading')).toBe('Work rhythm · Nov 24: 24');
    } finally { mount.unmount(); }
  });

  it('keeps the selected calendar day when both periods include it', async () => {
    const mount = mountThroughReactNativeWeb(withDatumReader(calendar(1, 30)));
    const button = () => mount.container.querySelector<HTMLElement>('[data-testid="rhythm.calendar.plot"] [role="button"], [data-testid="rhythm.calendar.plot"] button');
    try {
      act(() => button()?.focus());
      act(() => button()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })));
      expect(button()?.getAttribute('aria-label')).toBe('Work rhythm · Nov 30: 30');
      await mount.render(withDatumReader(calendar(24, 7)));
      expect(button()?.getAttribute('aria-label')).toBe('Work rhythm · Nov 30: 30');
    } finally { mount.unmount(); }
  });
});

describe('Week tide Exact values', () => {
  it.each([320, 1440])('keeps each weekday and all 24 measured hours after a %s px layout', width => {
    const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
    const clock = (hour: number) => `${String(hour).padStart(2, '0')}:00`;
    const grid = weekdays.map((_, weekday) => Array.from({ length: 24 }, (_, hour) => weekday * 24 + hour));
    const mount = mountThroughReactNativeWeb(<UsageWeekTide theme={theme} paint={{ accent: '#007aff', paper: '#fff', dark: false }}
      width={width} label="Week tide" testID="tide" model={{ encoding: 'amount', grid }} labels={{ weekdays, clock, peak: () => 'Peak hour',
        values: { ...rhythm.values, weekdayColumn: 'Day', levelNames: levels, formatValue: String } }} />);
    try {
      act(() => mount.container.querySelector<HTMLButtonElement>('[data-testid="tide-values-toggle"]')!.click());
      const table = mount.container.querySelector<HTMLElement>('[role="table"]')!;
      const onLayout = (table as unknown as { __reactLayoutHandler: (event: HappierLayoutChangeEvent) => void }).__reactLayoutHandler;
      act(() => onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 200 } } }));
      const headers = [...table.querySelectorAll('[role="columnheader"]')];
      expect(headers.map(header => header.textContent)).toEqual(['Day', ...grid[0]!.map((_, hour) => clock(hour))]);
      const rows = [...table.querySelectorAll('[role="row"]')].slice(1);
      expect(rows.map(row => [...row.querySelectorAll('[role="cell"]')].map(cell => cell.textContent)))
        .toEqual(grid.map((hours, weekday) => [weekdays[weekday], ...hours.map(String)]));
      for (let ancestor = headers[24]?.parentElement; ancestor && ancestor !== table; ancestor = ancestor.parentElement) {
        if (getComputedStyle(ancestor).overflowX === 'auto' || getComputedStyle(ancestor).overflowX === 'scroll') return;
      }
      expect.fail('Exact values are inside a horizontal scroll area');
    } finally { mount.unmount(); }
  });
});
