import { act, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import { UsageDayInAgents, type UsageDayLabels } from './UsageDayInAgents.js';
import { UsageDaylight, UsageWeekTide } from './UsageRhythmEncodings.js';
import { UsageSkyOfDays, type UsageSkyLabels } from './UsageSkyOfDays.js';
import { UsageAgentMoons, UsageAtmosphere, UsageMachines, UsageProjects } from './UsagePlanetFamily.js';
import { UsageAroundThePeriod, UsageDaysOnSurface, UsageNinetyPlanets, UsageRingedByStreaks, UsageStreakThread, UsageWeeksSkyline, type UsageCalendarLabels } from './UsageCalendarForms.js';

const paint = { accent: '#007aff', paper: '#ffffff', dark: false };
const base = { theme, paint, width: 480, label: 'Activity', testID: 'chart' };
const values = { show: 'Values', hide: 'Hide', unknownLabel: 'Not measured by source' };
const agents = [{ id: 'codex', name: 'Codex', color: '#007aff' }];
const levels = ['No activity', 'Quiet', 'Steady', 'Busy', 'Busiest'];
const formatted = (value: number) => `${Math.round(value)} tokens`;
const calendarLabels: UsageCalendarLabels = {
  month: date => date, day: date => date, short: date => date, weekdayInitials: ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
  levels: { quiet: 'Quiet', steady: 'Steady', busy: 'Busy', busiest: 'Busiest' }, noActivity: 'No activity', notRecorded: 'Not recorded',
  quieter: 'Quieter', busier: 'Busier', best: String, now: String, ongoingBest: String,
  values: { ...values, dateColumn: 'Day', levelColumn: 'Level', weekColumn: 'Week', activeDaysColumn: 'Active days' },
};
const dayLabels: UsageDayLabels = {
  unknownAgent: 'Unknown agent', peakOnlyCaption: 'Peak', clock: hour => `${hour}:00`, duration: ms => `${Math.round(ms / 1000)} s`,
  atOnce: 'At once', turns: 'Turns', agentTime: 'Agent time', peak: (count, hour) => `${count} at ${hour}`, peakCount: String,
  peakLine: hour => String(hour), waiting: 'Waiting', caption: { lanes: 'Lanes', dial: 'Dial' },
  values: { ...values, agentColumn: 'Agent', agentTimeColumn: 'Agent time', spansColumn: 'Spans', formatSpan: (from, to) => `${from}–${to}` },
};
const skyLabels: UsageSkyLabels = {
  formatValue: formatted, month: date => date, day: date => date, levels: calendarLabels.levels,
  streakBestOngoing: String, streakBest: String, streakNow: String, streakShort: String,
  key: { tie: 'Tie', notAttributed: 'Not attributed', noActivity: 'No activity', notRecorded: 'Not recorded', quieter: 'Quieter', busier: 'Busier', runs: 'Runs of 5+ days', average: '7-day average' }, caption: 'Sky',
  values: { ...values, dateColumn: 'Day', valueColumn: 'Tokens', leaderColumn: 'Agent', noActivity: 'No activity', notRecorded: 'Not recorded', tie: 'Tie', notAttributed: 'Not attributed' },
};
const calendar = { period: { startMs: Date.UTC(2026, 8, 1), endMs: Date.UTC(2026, 8, 6), timeZoneOffsetMinutes: 0 }, days: [
  { date: '2026-09-01', level: 1 as const }, { date: '2026-09-02', level: 2 as const }, { date: '2026-09-03', level: 4 as const },
  { date: '2026-09-04', level: null }, { date: '2026-09-05', level: 0 as const },
] };
function pointAt(container: HTMLElement, x: number, y: number) {
  const plot = container.querySelector('[data-testid="chart.plot"]')!;
  act(() => plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y })));
}

function datums(children: ReactNode) {
  const mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual) => <button tabIndex={datum.keyboard === false ? -1 : 0} aria-hidden={datum.keyboard === false || undefined} data-datum-label={datum.label} data-datum-value={datum.value} data-datum-subtitle={datum.subtitle}>{visual}</button>}>{children}</ChartInteractionProvider>);
  return { ...mount, values: (additionalLabel = base.label) => {
    const entries = [...mount.container.querySelectorAll<HTMLButtonElement>('button[data-datum-value]')].map(node => ({ label: node.dataset.datumLabel, value: node.dataset.datumValue, subtitle: node.dataset.datumSubtitle }));
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every(entry => entry.label === base.label || entry.label === additionalLabel || entry.label?.startsWith(`${base.label} · `))).toBe(true);
    const marks = [...mount.container.querySelectorAll<HTMLElement>('[data-datum-value]')].filter(mark => !mark.closest('a'));
    expect(marks.every(mark => mark.tabIndex === -1 && mark.getAttribute('aria-hidden') === 'true')).toBe(true);
    const toggles = mount.container.querySelectorAll('[aria-expanded="false"]');
    expect(toggles.length).toBeGreaterThan(0);
    expect([...toggles].every(toggle => toggle.getAttribute('aria-label') === `${base.label} · ${values.show}`)).toBe(true);
    return entries;
  } };
}

describe('Rhythm and planet chart datum targets', () => {
  it.each(['lanes', 'dial'] as const)('discloses %s concurrency, exact agent time, witnessed spans and waits', style => {
    const mount = datums(<UsageDayInAgents {...base} style={style} agents={agents} labels={dayLabels} model={{ date: '2026-09-01', lanes: [{ agentId: 'codex', agentTimeMs: 1234, spans: [{ fromHour: 2, toHour: 4, waits: [[3, 3.5]] }] }], atOnce: [0, 3], peak: { count: 3, atHour: 18, byAgent: [{ agentId: 'codex', count: 3 }] }, waitCount: 1 }} />);
    try {
      expect(mount.container.querySelectorAll('[data-testid="chart.plot"]')).toHaveLength(1);
      expect(mount.container.querySelectorAll('button[data-datum-value]')).toHaveLength(0);
      const points = style === 'dial' ? [[281, 130], [350, 26.4], [416, 50.3], [428, 61.5]]
        : [[316, 39], [430, 87], [108, 87], [119, 87]];
      const peakLabel = 'At once · 18:00';
      const entries = points.flatMap(([x, y]) => {
        pointAt(mount.container, x!, y!);
        return mount.values(peakLabel);
      });
      expect(entries).toEqual(expect.arrayContaining([
        { label: peakLabel, value: '3', subtitle: undefined },
        expect.objectContaining({ label: 'Activity · Codex', value: '1 s', subtitle: 'Agent time' }),
        expect.objectContaining({ value: '2–4' }),
        expect.objectContaining({ value: '3–3.5' }),
      ]));
      expect(mount.container.querySelector('svg button')).toBeNull();
      act(() => mount.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
      const table = mount.container.querySelector('[role="table"]')!;
      expect(table.textContent).toContain('1,234 ms');
      expect(table.textContent).toContain('3–3.5');
      expect(table.textContent).toContain('18:00');
    } finally { mount.unmount(); }
  });
  it('cuts a long lane name in the Parallel work gutter with an ellipsis and keeps it whole in Values (acceptance 1122 #38)', () => {
    const long = [{ id: 'custom-acp', name: 'Custom ACP Agent', color: '#888' }];
    const mount = datums(<UsageDayInAgents {...base} width={720} style="lanes" agents={long} labels={dayLabels} model={{ date: '2026-09-01',
      lanes: [{ agentId: 'custom-acp', agentTimeMs: 1234, spans: [{ fromHour: 2, toHour: 4, waits: [] }] }], atOnce: [0, 1],
      peak: { count: 1, atHour: 2, byAgent: [{ agentId: 'custom-acp', count: 1 }] }, waitCount: 0 }} />);
    try {
      const drawn = [...mount.container.querySelectorAll('svg text')].map(node => node.textContent ?? '');
      expect(drawn).not.toContain('Custom ACP Agent');
      expect(drawn.some(text => text.startsWith('Custom') && text.endsWith('…'))).toBe(true);
      act(() => mount.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
      expect(mount.container.querySelector('[role="table"]')!.textContent).toContain('Custom ACP Agent');
    } finally { mount.unmount(); }
  });
  it.each(['week', 'daylight'] as const)('retains exact amounts, unknown and ordinal readings in %s marks', style => {
    const labels = { weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const, clock: (hour: number) => `${hour}:00`, peak: String, night: () => 'Night', caption: () => 'Daylight', values: { ...values, weekdayColumn: 'Weekday', hourColumn: 'Hour', valueColumn: 'Tokens', formatValue: formatted, levelNames: levels } };
    for (const encoding of ['amount', 'ordinal'] as const) {
      const hours = [encoding === 'amount' ? 1234.56789 : 4, null, 0];
      const mount = datums(style === 'week' ? <UsageWeekTide {...base} labels={labels} model={{ encoding, grid: [hours] }} /> : <UsageDaylight {...base} labels={labels} model={{ encoding, hours, night: null }} />);
      try {
        const points = style === 'week' ? [[34, 36], [53, 49], [72, 49]] : [[10, 30], [30, 30], [50, 30]];
        const readings = points.flatMap(([x, y]) => {
          pointAt(mount.container, x!, y!);
          return mount.values().map(entry => entry.value);
        });
        expect(readings).toEqual(expect.arrayContaining([encoding === 'amount' ? '1235 tokens' : 'Busiest', values.unknownLabel, encoding === 'amount' ? '0 tokens' : 'No activity']));
        act(() => mount.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
        expect(mount.container.textContent).toContain(values.unknownLabel);
        expect(mount.container.textContent).not.toContain('—');
        if (encoding === 'amount') expect(mount.container.querySelector('[role="table"]')!.textContent).toContain('1,234.56789');
      } finally { mount.unmount(); }
    }
  });
  it('draws the partial Week Tide amount and labels the highest eligible cell as the peak', () => {
    const peak = (_weekday: number, _hour: number, amount: number) => `Peak $${amount.toFixed(2)}`;
    const labelMoney = (amount: number) => `$${amount.toFixed(2)}`;
    const model = { encoding: 'amount' as const, grid: [[2, 1.5]], peakIneligibleCells: [[0, 0]] as const };
    const mount = datums(<UsageWeekTide {...base} labels={{ weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      clock: String, peak, values: { ...values, weekdayColumn: 'Day', formatValue: labelMoney, levelNames: levels } }}
      model={model} />);
    try {
      pointAt(mount.container, 34, 36);
      expect(mount.values()).toContainEqual(expect.objectContaining({ value: '$2.00', subtitle: undefined }));
      expect(mount.container.textContent).toContain('Peak $1.50');
      expect(mount.container.textContent).not.toContain('Peak $2.00');
    } finally { mount.unmount(); }
  });
  it('names the Week tide peak beside its dot on the side its label fits (design acceptance 72B N8)', () => {
    // 72B: the 1440 half-column card pinned "lun. 12:00 · Très chargé" to its top-left instead of beside the peak.
    const tide = (day: number, peakHour: number) => Array.from({ length: 7 }, (_, row) => Array.from({ length: 24 }, (_, hour) => row === day && hour === peakHour ? 9 : 1));
    const labels = (text: string) => ({ weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const, clock: String,
      peak: () => text, values: { ...values, weekdayColumn: 'Day', formatValue: formatted, levelNames: levels } });
    const peakLabel = (container: HTMLElement, text: string) => [...container.querySelectorAll('svg text')].find(node => node.textContent === text);
    for (const [width, day, hour, anchor] of [[450, 0, 12, 'start'], [720, 6, 12, 'start'], [720, 6, 20, 'end'], [358, 0, 1, 'start']] as const) {
      const mount = datums(<UsageWeekTide {...base} width={width} labels={labels('Mon 12:00 · Busy')} model={{ encoding: 'amount', grid: tide(day, hour) }} />);
      try {
        expect(mount.container.querySelector('[data-testid="chart-peak"]'), `${width}px keeps no line above the drawing`).toBeNull();
        expect(peakLabel(mount.container, 'Mon 12:00 · Busy')?.getAttribute('text-anchor'), `${width}px, hour ${hour}`).toBe(anchor);
      } finally { mount.unmount(); }
    }
    // USAGE-ACCEPT 1121 #17: on a phone the label beside the dot would print over the ridge above (the phone's
    // "Sun 20:00" over a Saturday evening that rises and falls every hour), so it is said on the line above the drawing.
    const evening = tide(6, 20).map((row, day) => day === 5 ? row.map((value, hour) => hour >= 12 && hour % 2 === 0 ? 8 : value) : row);
    const phone = datums(<UsageWeekTide {...base} width={358} labels={labels('Sun 20:00 · 9')} model={{ encoding: 'amount', grid: evening }} />);
    try {
      expect(phone.container.querySelector('[data-testid="chart-peak"]')?.textContent).toBe('Sun 20:00 · 9');
      expect(peakLabel(phone.container, 'Sun 20:00 · 9')).toBeUndefined();
    } finally { phone.unmount(); }
    // A label that fits on neither side of its dot is said once above the drawing, never clipped or over the weekday names.
    const long = 'Wednesday 12:00 · the busiest hour of the whole typical week';
    const narrow = datums(<UsageWeekTide {...base} width={300} labels={labels(long)} model={{ encoding: 'amount', grid: tide(2, 12) }} />);
    try {
      expect(narrow.container.querySelector('[data-testid="chart-peak"]')?.textContent).toBe(long);
      expect(peakLabel(narrow.container, long)).toBeUndefined();
    } finally { narrow.unmount(); }
  });
  it('never prints the Week tide peak over a ridge above it: it takes the clear side, else the line above (acceptance 78 N13)', () => {
    // 78 N13: "Wed 11:00 · 1 h 37 min" printed to the right of its dot, over Monday's afternoon ridge.
    const labels = { weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const, clock: String,
      peak: () => 'Wed 11:00 · 1 h 37 min', values: { ...values, weekdayColumn: 'Day', formatValue: formatted, levelNames: levels } };
    const peakLabel = (container: HTMLElement) => [...container.querySelectorAll('svg text')].find(node => node.textContent === 'Wed 11:00 · 1 h 37 min');
    const grid = (busy: (hour: number) => boolean) => Array.from({ length: 7 }, (_, row) => Array.from({ length: 24 }, (_, hour) =>
      row === 2 && hour === 11 ? 10 : row === 0 && busy(hour) ? 8 : 0));
    const afternoon = datums(<UsageWeekTide {...base} width={480} labels={labels} model={{ encoding: 'amount', grid: grid(hour => hour >= 12 && hour <= 15) }} />);
    try {
      expect(peakLabel(afternoon.container)?.getAttribute('text-anchor')).toBe('end');
    } finally { afternoon.unmount(); }
    // A Monday that rises and falls every hour leaves no clear place beside the dot on either side.
    const jagged = datums(<UsageWeekTide {...base} width={480} labels={labels} model={{ encoding: 'amount', grid: grid(hour => hour % 2 === 0) }} />);
    try {
      expect(peakLabel(jagged.container)).toBeUndefined();
      const above = jagged.container.querySelector<HTMLElement>('[data-testid="chart-peak"]');
      expect(above?.textContent).toBe('Wed 11:00 · 1 h 37 min');
      // M33: the line above stands over its hour, not at the card's left edge where it reads as a caption.
      const dot = Number(jagged.container.querySelector('svg circle')?.getAttribute('cx'));
      const left = parseFloat(above!.style.marginLeft);
      expect(left).toBeGreaterThan(0);
      expect(left).toBeLessThan(dot);
    } finally { jagged.unmount(); }
  });
  it('keeps the Week tide peak beside its dot over weekdays with nothing drawn, at the half-column and phone widths (89b N8)', () => {
    // 89b N8: a Thursday 10:00 peak under three empty weekdays went to the line above the drawing at 486.5 px and 328 px,
    // though no data was drawn beside its dot; only the empty weekdays' resting lines passed there.
    const labels = { weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const, clock: String,
      peak: () => 'Thu 10:00 · 1 h 30 min', values: { ...values, weekdayColumn: 'Day', formatValue: formatted, levelNames: levels } };
    const grid = Array.from({ length: 7 }, (_, row) => Array.from({ length: 24 }, (_, hour) =>
      row === 3 && hour === 10 ? 90 : row === 3 && hour >= 11 ? 30 : row === 4 && hour >= 11 ? 20 : 0));
    for (const width of [328, 486.5]) {
      const mount = datums(<UsageWeekTide {...base} width={width} labels={labels} model={{ encoding: 'amount', grid }} />);
      try {
        expect(mount.container.querySelector('[data-testid="chart-peak"]'), `${width}px keeps no line above the drawing`).toBeNull();
        expect([...mount.container.querySelectorAll('svg text')].find(node => node.textContent === 'Thu 10:00 · 1 h 30 min')
          ?.getAttribute('text-anchor'), `${width}px`).toBe('start');
      } finally { mount.unmount(); }
    }
  });
  it('uses the highest eligible Daylight hour in the caption while retaining the partial amount', () => {
    const model = { encoding: 'amount' as const, hours: [2, 1.5], night: null, peakIneligibleHours: [0] };
    const mount = datums(<UsageDaylight {...base} labels={{ clock: String, night: () => 'Night',
      caption: hour => hour === null ? 'No peak' : `Peak hour ${hour}`,
      values: { ...values, hourColumn: 'Hour', valueColumn: 'Cost', formatValue: amount => `$${amount.toFixed(2)}`, levelNames: levels } }}
      model={model} />);
    try {
      pointAt(mount.container, 10, 30);
      expect(mount.values()).toContainEqual(expect.objectContaining({ value: '$2.00', subtitle: undefined }));
      // The busiest hour is read with the values, not as a caption at rest (82E).
      expect(mount.container.textContent).not.toContain('Peak hour');
      act(() => mount.container.querySelector<HTMLButtonElement>('[data-testid="chart-values-toggle"]')!.click());
      expect(mount.container.textContent).toContain('Peak hour 1');
      expect(mount.container.textContent).not.toContain('Peak hour 0');
    } finally { mount.unmount(); }
  });
  it('discloses sky stars and floor marks without exposing ordinal levels as private amounts', () => {
    for (const encoding of ['amount', 'ordinal'] as const) {
      const mount = datums(<UsageSkyOfDays {...base} agents={agents} labels={skyLabels} model={{ encoding, colourBy: 'intensity', days: [
        { date: '2026-09-01', state: 'active', value: 1234.56789, level: 4 }, { date: '2026-09-02', state: 'unknown' }, { date: '2026-09-03', state: 'inactive' },
        { date: '2026-09-04', state: 'active', value: null, level: 1 },
      ] }} />);
      try {
        expect(mount.container.querySelectorAll('[data-testid="chart.plot"]')).toHaveLength(1);
        expect(mount.container.querySelectorAll('button[data-datum-value]')).toHaveLength(0);
        const dots = mount.container.querySelectorAll('svg circle[fill*="-core-"],svg circle[r="1.6"],svg circle[r="0.9"]');
        expect(dots).toHaveLength(4);
        const entries = [...dots].flatMap(dot => {
          pointAt(mount.container, Number(dot.getAttribute('cx')), Number(dot.getAttribute('cy')));
          return mount.values();
        });
        expect(entries.map(entry => entry.value)).toEqual(expect.arrayContaining([encoding === 'amount' ? '1235 tokens' : 'Busiest', 'Not recorded', 'No activity']));
        if (encoding === 'amount') expect(entries).toContainEqual(expect.objectContaining({ label: 'Activity · 2026-09-04', value: 'Not recorded' }));
        act(() => mount.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
        if (encoding === 'amount') expect(mount.container.querySelector('[role="table"]')!.textContent).toContain('1,234.56789');
      } finally { mount.unmount(); }
    }
  });
  it('keeps exact night-window share on its existing label, and never turns an unknown share into zero', () => {
    for (const share of [0.123456789, null]) {
      const mount = datums(<UsageDaylight {...base} labels={{ clock: String, night: () => 'Night window', caption: () => '', values: { ...values, hourColumn: 'Hour', valueColumn: 'Tokens', formatValue: formatted, levelNames: levels } }} model={{ encoding: 'amount', hours: [10], night: { fromHour: 23, toHour: 7, share } }} />);
      try {
        pointAt(mount.container, 70, 15);
        expect(mount.values()).toContainEqual(expect.objectContaining({ label: 'Activity · Night window', value: share === null ? values.unknownLabel : '12.35%' }));
        act(() => mount.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
        expect(mount.container.querySelector('[role="table"]')!.textContent).toContain(share === null ? 'Night window' : '12.35%');
      } finally { mount.unmount(); }
    }
  });
  it.each(['planets', 'thread', 'skyline', 'orbit', 'surface', 'rings'] as const)('makes %s calendar marks disclose their admitted day level or run length', style => {
    const props = { ...base, model: calendar, labels: { ...calendarLabels, lit: (active: number) => String(active), noRuns: 'No runs' }, renderPlanet: () => <span>Planet</span> };
    const bodies = { planets: <UsageNinetyPlanets {...props} />, thread: <UsageStreakThread {...props} />, skyline: <UsageWeeksSkyline {...props} />, orbit: <UsageAroundThePeriod {...props} />, surface: <UsageDaysOnSurface {...props} />, rings: <UsageRingedByStreaks {...props} /> };
    const mount = datums(bodies[style]);
    try {
      const points = {
        planets: [[33, 105], [33, 135], [33, 165]],
        thread: [[240, 44], [356, 44], [472, 44]],
        skyline: [[240, 85]],
        orbit: [[321, 45], [451, 136], [305, 221]],
        surface: [[115, 115], [155, 115], [196, 115]],
        rings: [[240, 61]],
      } as const;
      expect(mount.container.querySelectorAll('[data-testid="chart.plot"]')).toHaveLength(1);
      expect(mount.container.querySelectorAll('button[data-datum-value]')).toHaveLength(0);
      const entries = points[style].flatMap(point => {
        pointAt(mount.container, point[0], point[1]);
        return mount.values();
      });
      expect(entries).toEqual(expect.arrayContaining([expect.objectContaining({ value: style === 'rings' ? '3' : 'Busiest' })]));
      if (!['rings', 'skyline'].includes(style)) expect(entries.map(entry => entry.value)).toEqual(expect.arrayContaining(['Not recorded', 'No activity']));
      expect(mount.container.querySelector('svg button')).toBeNull();
    } finally { mount.unmount(); }
  });
  it('discloses exact moon shares and missing attribution without inventing hidden days', () => {
    const mount = datums(<UsageAgentMoons {...base} agents={agents} model={{ agents: [{ agentId: 'codex', share: 0.123456789 }, { agentId: null, share: null }], periodDays: 90 }} labels={{ percent: value => `${Math.round(value * 100)}%`, days: (days, total) => `${days}/${total}`, unknownAgent: 'Unknown agent', caption: () => 'Moons', values: { ...values, agentColumn: 'Agent', shareColumn: 'Share', daysColumn: 'Days' } }} />);
    try {
      expect(mount.values()).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'Activity · Codex', value: '12.35%' }), expect.objectContaining({ label: 'Activity · Unknown agent', value: values.unknownLabel })]));
      act(() => mount.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
      expect(mount.container.querySelector('[role="table"]')!.textContent).toContain('12.35%');
      expect(mount.container.textContent).toContain(values.unknownLabel);
      expect(mount.container.textContent).not.toContain('—');
    } finally { mount.unmount(); }
  });
  it('discloses machine counts and exact shares, project destinations and weekly atmosphere peaks', () => {
    const mount = datums(<><UsageMachines {...base} model={{ kinds: [{ kind: 'laptop', count: 2, agentTimeShare: 0.123456789, coverage: { status: 'partial', method: 'runtime' } }], coverage: { status: 'partial', method: 'runtime' } }} labels={{ kind: kind => kind, percent: value => `${Math.round(value * 100)}%`, unavailable: 'Unavailable', empty: 'Empty', values: { ...values, kindColumn: 'Kind', countColumn: 'Count', shareColumn: 'Share' } }} /><UsageProjects {...base} model={{ links: [{ label: 'Garden', url: 'https://example.com/garden' }] }} labels={{ empty: 'Empty' }} /><UsageAtmosphere {...base} model={{ weeks: [{ startMs: 1, endMs: 2, peak: 3, coverage: { status: 'partial', method: 'runtime' } }, { startMs: 2, endMs: 3, peak: 0, coverage: { status: 'unknown', method: 'unknown' } }] }} labels={{ week: start => `Week ${start}`, peak: (count, partial) => `${count} at once${partial ? ' · Partial' : ''}`, firstWeek: 'First', caption: () => 'Atmosphere', values: { ...values, weekColumn: 'Week', peakColumn: 'Peak', notRecorded: 'Not recorded' } }} /></>);
    try {
      pointAt(mount.container, 262.3, 208.2);
      expect(mount.values()).toEqual(expect.arrayContaining([
        expect.objectContaining({ value: '12.35%' }),
        expect.objectContaining({ label: 'Activity · Garden', value: 'https://example.com/garden' }),
        expect.objectContaining({ label: 'Activity · Week 1', value: '3 at once · Partial' }),
      ]));
      pointAt(mount.container, 169, 140);
      expect(mount.values()).toContainEqual(expect.objectContaining({ label: 'Activity · Week 2', value: 'Not recorded' }));
      expect(mount.container.querySelector('a[href="https://example.com/garden"]')).not.toBeNull();
      act(() => { for (const toggle of mount.container.querySelectorAll<HTMLButtonElement>('[aria-expanded="false"]')) toggle.click(); });
      expect([...mount.container.querySelectorAll('[role="table"]')].map(table => table.textContent).join(' ')).toContain('12.35%');
    } finally { mount.unmount(); }
  });
  it('picks and anchors a Sky value when the drawing scales down within its host', () => {
    const mount = datums(<UsageSkyOfDays {...base} labels={skyLabels} agents={agents} model={{ encoding: 'ordinal', colourBy: 'intensity', days: [{ date: '2026-09-01', state: 'active', level: 4 }] }} />);
    try {
      const plot = mount.container.querySelector<HTMLElement>('[data-testid="chart.plot"]')!;
      const svg = mount.container.querySelector('svg[viewBox]')!;
      const [, , width, height] = svg.getAttribute('viewBox')!.split(' ').map(Number);
      const star = svg.querySelector('circle[fill*="-core-"]')!;
      plot.getBoundingClientRect = () => new DOMRect(24, 12, width! / 2, height! / 2);
      pointAt(mount.container, 24 + Number(star.getAttribute('cx')) / 2, 12 + Number(star.getAttribute('cy')) / 2);
      const target = mount.container.querySelector<HTMLButtonElement>('button[data-datum-value="Busiest"]')!;
      expect(target.getAttribute('aria-hidden')).toBe('true');
      expect(target.closest('[role="img"]')).toBeNull();
      expect(target.parentElement!.style.left).toMatch(/%$/u);
      expect(target.parentElement!.style.top).toMatch(/%$/u);
    } finally { mount.unmount(); }
  });
  it.each([
    { name: 'streak ring', value: '3', point: [240, 61], body: <UsageRingedByStreaks {...base} model={calendar} labels={{ ...calendarLabels, noRuns: 'No runs' }} /> },
    { name: 'dial concurrency sector', value: '3', point: [395, 175], body: <UsageDayInAgents {...base} agents={agents} labels={dayLabels} style="dial" model={{ date: '2026-09-01', lanes: [], atOnce: [0, 3, 1, 4], peak: { count: 4, atHour: 21, byAgent: [] }, waitCount: 0 }} /> },
    { name: 'weekday ridge', value: '1235 tokens', point: [34, 36], body: <UsageWeekTide {...base} model={{ encoding: 'amount', grid: [[1234.56789, 0, 100]] }} labels={{ weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], clock: String, peak: String, values: { ...values, weekdayColumn: 'Day', formatValue: formatted, levelNames: levels } }} /> },
    { name: 'surface meridian', value: 'Busiest', point: [115, 115], body: <UsageDaysOnSurface {...base} model={calendar} labels={{ ...calendarLabels, lit: String }} renderPlanet={() => null} /> },
    { name: 'weekly atmosphere', value: '3', point: [197.6, 82.1], body: <UsageAtmosphere {...base} model={{ weeks: [{ startMs: 1, endMs: 2, peak: 3, coverage: { status: 'partial', method: 'runtime' } }] }} labels={{ week: String, peak: String, firstWeek: 'First', caption: () => 'Atmosphere', values: { ...values, weekColumn: 'Week', peakColumn: 'Peak', notRecorded: 'Not recorded' } }} /> },
  ])('keeps the full $name pointer geometry and offers one exact-values keyboard path', ({ body, value, point }) => {
    const selected: string[] = [];
    const mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, _id, trigger) => trigger ? trigger({ onHoverChange: hovered => { if (hovered) selected.push(datum.value); }, onFocusChange: focused => { if (focused) selected.push(datum.value); }, onPress: () => { selected.push(datum.value); } }) : visual}>
      {body}
    </ChartInteractionProvider>);
    try {
      expect(mount.container.querySelector('svg button')).toBeNull();
      const toggles = mount.container.querySelectorAll<HTMLButtonElement>('[aria-expanded="false"]');
      expect(toggles).toHaveLength(1);
      act(() => toggles[0]!.click());
      expect(mount.container.querySelector('[role="table"] [role="row"]')).not.toBeNull();
      const plot = mount.container.querySelector('[data-testid="chart.plot"]')!;
      const target = plot.firstElementChild!;
      expect(target.getAttribute('aria-hidden')).toBe('true');
      expect(target.getAttribute('tabindex')).toBe('-1');
      const [x, y] = point;
      pointAt(mount.container, x!, y!);
      act(() => target.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y, detail: 1 })));
      expect(selected).toEqual([value, value]);
    } finally { mount.unmount(); }
  });
});
