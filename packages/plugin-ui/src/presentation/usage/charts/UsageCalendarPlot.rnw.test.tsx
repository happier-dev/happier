import { resolveUsageQueryPeriod } from '@happier-dev/protocol/inputs/usageQuery';
import { act, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { projectUsageCalendarArtModel } from '../../../data/publicUsageChartModels.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import {
  UsageAroundThePeriod,
  UsageDaysOnSurface,
  UsageNinetyPlanets,
  UsageRingedByStreaks,
  UsageStreakThread,
  UsageWeeksSkyline,
  type UsageCalendarLabels,
} from './UsageCalendarForms.js';
import type { UsageCalendarArtModel } from './publicUsageChartModels.js';

const levels = { quiet: 'Quiet', steady: 'Steady', busy: 'Busy', busiest: 'Busiest' };
const labels: UsageCalendarLabels & Readonly<{ lit: (active: number, days: number) => string; noRuns: string }> = {
  month: String,
  day: String,
  short: String,
  weekdayInitials: ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
  levels,
  noActivity: 'No activity',
  notRecorded: 'Not recorded',
  quieter: 'Quieter',
  busier: 'Busier',
  best: days => `Best ${days}`,
  now: days => `Now ${days}`,
  ongoingBest: days => `Ongoing ${days}`,
  lit: (active, days) => `${active}/${days}`,
  noRuns: 'No runs',
  values: {
    show: 'Values', hide: 'Hide', dateColumn: 'Date', levelColumn: 'Level', weekColumn: 'Week', activeDaysColumn: 'Active days',
  },
};
const dayLevel = (index: number) => {
  switch (index) {
    case 0: return 1 as const;
    case 1: return 2 as const;
    case 2: return 4 as const;
    case 3: return null;
    default: return 0 as const;
  }
};
const startMs = Date.UTC(2026, 8, 7);
const calendar = {
  period: { startMs, endMs: startMs + 365 * 24 * 60 * 60 * 1000, timeZoneOffsetMinutes: 0 },
  days: Array.from({ length: 365 }, (_, index) => ({
    date: new Date(startMs + index * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    level: dayLevel(index),
  })),
};
const base = {
  label: 'Activity',
  paint: { accent: '#07f', paper: '#fff', dark: false },
  theme,
  width: 720,
  testID: 'calendar',
  model: calendar,
  labels,
  renderPlanet: () => <span />,
};
type CalendarStyle = 'planets' | 'thread' | 'skyline' | 'orbit' | 'surface' | 'rings';

function body(style: CalendarStyle, model: UsageCalendarArtModel = base.model): ReactNode {
  switch (style) {
    case 'planets': return <UsageNinetyPlanets {...base} model={model} />;
    case 'thread': return <UsageStreakThread {...base} model={model} />;
    case 'skyline': return <UsageWeeksSkyline {...base} model={model} />;
    case 'orbit': return <UsageAroundThePeriod {...base} model={model} />;
    case 'surface': return <UsageDaysOnSurface {...base} model={model} />;
    case 'rings': return <UsageRingedByStreaks {...base} model={model} />;
  }
}

function point(style: CalendarStyle): readonly [number, number] {
  switch (style) {
    case 'planets': {
      const cell = Math.max(8, Math.min(30, (720 - 18) / 53));
      return [18 + cell / 2, cell * 2.5];
    }
    case 'thread': return [8 + 2 / 364 * (720 - 16), 44];
    case 'skyline': return [720 / 53 * 0.5, 85];
    case 'orbit': {
      const angle = Math.PI * (0.85 + 2 / 364 * 1.55);
      return [363 + 286 * Math.cos(angle), 135 + 93.6 * Math.sin(angle)];
    }
    case 'surface': return [115 - 101 + 2.5 * (202 / 365), 115];
    case 'rings': return [360, 125 - 234 * 0.28];
  }
}

describe('Calendar plot targets', () => {
  it.each([
    ['planets', 'Busiest', 1],
    ['thread', 'Busiest', 1],
    ['skyline', 'Busiest', 1],
    ['orbit', 'Busiest', 1],
    ['surface', 'Busiest', 0],
    ['rings', '3', 2],
  ] as const)('mounts one $0 plot target for 365 $0 readings and preserves hover, press, and Values access', (style, value, svgCount) => {
    const selected: string[] = [];
    const mounted = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, _testID, renderTrigger) =>
      <button data-datum={datum.value} tabIndex={datum.keyboard === false ? -1 : 0} aria-hidden={datum.keyboard === false || undefined}>
        {renderTrigger ? renderTrigger({ onHoverChange: hovered => { if (hovered) selected.push(datum.value); }, onFocusChange: () => {}, onPress: () => selected.push(datum.value) }) : visual}
      </button>}>
      {body(style)}
    </ChartInteractionProvider>);
    try {
      const root = mounted.container;
      expect(root.querySelectorAll('[data-datum]')).toHaveLength(0);
      expect(root.querySelectorAll('[data-testid="calendar.plot"]')).toHaveLength(1);
      expect(root.querySelectorAll('svg')).toHaveLength(svgCount);
      const plot = root.querySelector<HTMLElement>('[data-testid="calendar.plot"]')!;
      const [x, y] = point(style);
      act(() => plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y })));
      expect(root.querySelectorAll('[data-datum]')).toHaveLength(1);
      expect(root.querySelector('[data-datum]')?.getAttribute('data-datum')).toBe(value);
      expect(selected).toEqual([value]);
      act(() => plot.firstElementChild!.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y })));
      expect(selected).toEqual([value, value]);
      act(() => root.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
      expect(root.querySelector('[role="table"] [role="row"]')).not.toBeNull();
    } finally {
      mounted.unmount();
    }
  });
});

function streakModel(levels: readonly UsageCalendarArtModel['days'][number]['level'][], counts: Pick<UsageCalendarArtModel, 'currentStreakDays' | 'bestStreakDays'> = {}): UsageCalendarArtModel {
  return {
    period: { ...calendar.period, endMs: startMs + levels.length * 86_400_000 },
    days: levels.map((level, index) => ({ date: calendar.days[index]!.date, level })),
    ...counts,
  };
}

function readCalendarValues(root: HTMLElement): (string | null)[][] {
  act(() => root.querySelector<HTMLButtonElement>('[data-testid="calendar-values-toggle"]')!.click());
  return [...root.querySelectorAll('[data-testid="calendar-values"] [role="row"]')].map(row =>
    Array.from(row.querySelectorAll('[role="cell"]'), cell => cell.textContent),
  ).filter(row => row.length > 0);
}

describe('Calendar chart readings', () => {
  it.each(['planets', 'skyline', 'orbit', 'surface'] as const)('states both supplied streaks on %s and leaves unreported streaks unnamed', async style => {
    const shared = streakModel([0, 1, 2, 3], { currentStreakDays: 3, bestStreakDays: 3 });
    const mount = mountThroughReactNativeWeb(body(style, shared));
    const streakWords = () => mount.container.querySelector('[data-testid="calendar-streaks"]');
    try {
      expect.soft(streakWords()?.textContent ?? '').toContain('Now 3');
      expect.soft(streakWords()?.textContent ?? '').toContain('Best 3');

      const distinct = streakModel([1, 1, 1, 1, 0, 1, 1, 1], { currentStreakDays: 3, bestStreakDays: 4 });
      await mount.render(body(style, distinct));
      expect.soft(streakWords()?.textContent ?? '').toContain('Now 3');
      expect.soft(streakWords()?.textContent ?? '').toContain('Best 4');

      // The visible days alone cannot establish a streak when the producer omits both counts.
      await mount.render(body(style, streakModel([1, null, 2, 3, 4])));
      expect(streakWords()).toBeNull();
    } finally { mount.unmount(); }
  });

  it('uses words until the Thread can draw the two run annotations', async () => {
    const distinct = streakModel([1, 1, 1, 1, 0, 1, 1, 1], { currentStreakDays: 3, bestStreakDays: 4 });
    const mount = mountThroughReactNativeWeb(<UsageStreakThread {...base} width={undefined} model={distinct} />);
    try {
      const streakWords = mount.container.querySelector('[data-testid="calendar-streaks"]');
      expect.soft(streakWords?.textContent ?? '').toContain('Now 3');
      expect.soft(streakWords?.textContent ?? '').toContain('Best 4');

      await mount.render(body('thread', distinct));
      expect([...mount.container.querySelectorAll('svg text')].map(mark => mark.textContent)).toEqual(
        expect.arrayContaining(['Now 3', 'Best 4']),
      );
      expect(mount.container.querySelector('[data-testid="calendar-streaks"]')).toBeNull();
    } finally { mount.unmount(); }
  });

  it('keeps streak names under the three-day ring threshold', () => {
    const mount = mountThroughReactNativeWeb(body('rings', streakModel([0, 1, 2], { currentStreakDays: 2, bestStreakDays: 2 })));
    try {
      const streakWords = mount.container.querySelector('[data-testid="calendar-streaks"]');
      expect.soft(streakWords?.textContent ?? '').toContain('Now 2');
      expect.soft(streakWords?.textContent ?? '').toContain('Best 2');
      expect(mount.container.textContent).toContain('No runs');
      expect(mount.container.querySelector('[data-testid="calendar-values-toggle"]')).toBeNull();
    } finally { mount.unmount(); }
  });

  it('uses the best ring annotation and also states a distinct current streak', () => {
    const distinct = streakModel([1, 1, 1, 1, 0, 1, 1, 1], { currentStreakDays: 3, bestStreakDays: 4 });
    const mount = mountThroughReactNativeWeb(body('rings', distinct));
    try {
      expect([...mount.container.querySelectorAll('svg text')].map(mark => mark.textContent)).toContain('Best 4');
      expect(mount.container.querySelector('[data-testid="calendar-streaks"]')?.textContent).toBe('Now 3');
    } finally { mount.unmount(); }
  });

  it('names an ongoing best once on its ring', () => {
    const shared = streakModel([0, 1, 2, 3], { currentStreakDays: 3, bestStreakDays: 3 });
    const mount = mountThroughReactNativeWeb(body('rings', shared));
    try {
      const annotations = [...mount.container.querySelectorAll('svg text')].map(mark => mark.textContent);
      expect(annotations).toContain('Ongoing 3');
      expect(annotations).not.toContain('Best 3');
      expect(mount.container.querySelector('[data-testid="calendar-streaks"]')).toBeNull();
    } finally { mount.unmount(); }
  });

  it.each([350, 390])('opens both plotted endpoints and every Values date for Last year at %i px', width => {
    const timeZoneOffsetMinutes = 0;
    const period = resolveUsageQueryPeriod({ period: { relative: 'year' }, timeZoneOffsetMinutes }, Date.UTC(2027, 8, 9, 12));
    const first = '2026-09-10';
    const last = '2027-09-09'; // Thursday, so the final Monday week is clipped.
    const model = projectUsageCalendarArtModel({
      period: { startMs: period.startMs!, endMs: period.endMs!, timeZoneOffsetMinutes },
      days: [{ date: first, level: 0 }],
    });
    const selected: string[] = [];
    const mount = mountThroughReactNativeWeb(
      <ChartInteractionProvider renderDatum={(datum, visual, _testID, renderTrigger) =>
        renderTrigger?.({ onHoverChange: () => {}, onFocusChange: () => {}, onPress: () => selected.push(datum.label + ' ' + datum.value) }) ?? visual
      }>
        <UsageNinetyPlanets {...base} width={width} model={model} />
      </ChartInteractionProvider>,
    );
    try {
      const root = mount.container;
      const plot = root.querySelector('[data-testid="calendar.plot"]')!;
      const marks = [...root.querySelector('svg')!.querySelectorAll('circle')];
      const firstMark = marks[0]!;
      const lastMark = marks.at(-1)!;
      for (const mark of [firstMark, lastMark]) {
        const x = Number(mark.getAttribute('cx'));
        const y = Number(mark.getAttribute('cy'));
        expect.soft(x).toBeGreaterThan(0);
        expect.soft(x).toBeLessThan(width);
        // Dispatch only points a person can press within the plot.
        if (x < width) act(() => plot.firstElementChild!.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y })));
      }
      expect.soft(selected).toEqual([`Activity · ${first} No activity`, `Activity · ${last} Not recorded`]);
      const rows = readCalendarValues(root);
      expect(rows).toHaveLength(365);
      expect(rows.map(row => row[0])).toEqual(model.days.map(day => day.date));
      expect(rows[0]).toEqual([first, 'No activity']);
      expect(rows.at(-1)).toEqual([last, 'Not recorded']);
    } finally { mount.unmount(); }
  });

  it('distinguishes unknown weeks, observed zero and mixed reads in Skyline Values', () => {
    const model = streakModel([
      null, null, null, null, null, null, null,
      1, 0, null, 4, null, 0, null,
      0, 0, null, null, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0,
      1, 0, 2, // The selected period ends on Wednesday; every admitted day in this week was observed.
    ]);
    const mount = mountThroughReactNativeWeb(body('skyline', model));
    try {
      expect(readCalendarValues(mount.container)).toEqual([
        ['2026-09-07', 'Not recorded'],
        ['2026-09-14', expect.stringMatching(/^2\b.*Not recorded.*\b3\b/u)],
        ['2026-09-21', expect.stringMatching(/^0\b.*Not recorded.*\b2\b/u)],
        ['2026-09-28', '0'],
        ['2026-10-05', '2'],
      ]);
    } finally { mount.unmount(); }
  });
});
