import { act, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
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

function body(style: CalendarStyle): ReactNode {
  switch (style) {
    case 'planets': return <UsageNinetyPlanets {...base} />;
    case 'thread': return <UsageStreakThread {...base} />;
    case 'skyline': return <UsageWeeksSkyline {...base} />;
    case 'orbit': return <UsageAroundThePeriod {...base} />;
    case 'surface': return <UsageDaysOnSurface {...base} />;
    case 'rings': return <UsageRingedByStreaks {...base} />;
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
