import { act } from 'react';
import { expect, it } from 'vitest';
import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import { UsageRunLength, UsageSteeringTide } from './UsageWorkCharts.js';

const common = { theme, paint: { accent: '#007aff', paper: '#fff', dark: false }, width: 390,
  agents: [{ id: 'codex', name: 'Codex', color: '#007aff' }], testID: 'chart' };

// The host presentation boundary implements the existing datum keyboard contract.
const renderDatum = (datum: import('../../data/ChartDatum.js').HappierChartDatum, visual: import('react').ReactNode) =>
  <button tabIndex={datum.keyboard === false ? -1 : 0} aria-hidden={datum.keyboard === false || undefined}
    aria-label={`${datum.label}: ${datum.value}`}>{visual}</button>;

it('gives Human loop one exact-values entry while retaining hourly pointer targets', () => {
  const chart = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={renderDatum}>
    <UsageSteeringTide {...common} label="Human loop" model={{ night: null, rows: Array.from({ length: 20 }, (_, index) => ({
      agentId: `agent-${index}`, steersByHour: Array(24).fill(2), phoneAnswersByHour: Array(24).fill(1),
      steers: 48, busyMs: 3600000, perBusyHour: 48, phoneAnswers: 24,
    })) }} labels={{ clock: hour => `${hour}:00`, unknownAgent: 'Unknown', perBusyHourHeader: 'Steers per busy hour',
      fromPhoneHeader: 'From phone', perBusyHourUnit: 'per busy hour', answers: 'answers', rate: String, count: String,
      detail: steers => `${steers} steers`, caption: 'Accepted steering', unsteered: names => names.join(', '),
      values: { show: 'Exact values', hide: 'Hide values', agentColumn: 'Agent and hour', steersColumn: 'Steers' } }} />
  </ChartInteractionProvider>);
  try {
    const stops = [...chart.container.querySelectorAll<HTMLElement>('button,[role="button"]')].filter(button => button.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0]!.getAttribute('aria-label')).toContain('Human loop');
    expect(stops[0]!.getAttribute('aria-label')).toContain('Exact values');
    act(() => stops[0]!.focus());
    expect(document.activeElement).toBe(stops[0]);
    expect(chart.container.querySelectorAll('button[tabindex="-1"]')).toHaveLength(0);
    expect(chart.container.querySelectorAll('[data-testid="chart.plot"]')).toHaveLength(1);
    const plot = chart.container.querySelector('[data-testid="chart.plot"]')!;
    act(() => plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 8, clientY: 15 })));
    expect(chart.container.querySelector('button[tabindex="-1"]')?.getAttribute('aria-label')).toBe('Human loop · agent-0 · 0:00: 2');
    act(() => stops[0]!.click());
    expect(chart.container.querySelector('[role="table"]')?.getAttribute('aria-label')).toBe('Human loop');
    expect(chart.container.textContent).toContain('agent-19 · 23:00');
  } finally { chart.unmount(); }
});

it('draws only the steered Agents, folds the busy rest into one line, and keeps every Agent in the values', () => {
  // USAGE-ACCEPT 1121 #5: sixteen flat lanes and a sixteen-row figure column for one Agent steered 0.1 an hour.
  const quiet = (agentId: string) => ({ agentId, steersByHour: Array(24).fill(0), phoneAnswersByHour: Array(24).fill(0),
    steers: 0, busyMs: 3600000, perBusyHour: 0, phoneAnswers: 0 });
  const chart = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={renderDatum}>
    <UsageSteeringTide {...common} width={1200} label="Human loop" model={{ night: null, rows: [
      { agentId: 'muse', steersByHour: Array.from({ length: 24 }, (_, hour) => hour === 9 ? 1 : 0), phoneAnswersByHour: Array(24).fill(0),
        steers: 1, busyMs: 36000000, perBusyHour: 0.1, phoneAnswers: 0 },
      quiet('claude'), quiet('codex'), quiet('grok'), quiet('kimi'),
    ] }} labels={{ clock: hour => `${hour}:00`, unknownAgent: 'Unknown', perBusyHourHeader: 'Steers per busy hour',
      fromPhoneHeader: 'From phone', perBusyHourUnit: 'per busy hour', answers: 'answers', rate: String, count: String,
      detail: steers => `${steers} steers`, caption: 'Accepted steering', unsteered: names => `Not steered: ${names.join(', ')}`,
      values: { show: 'Exact values', hide: 'Hide values', agentColumn: 'Agent and hour', steersColumn: 'Steers' } }} />
  </ChartInteractionProvider>);
  try {
    // One drawn lane with its figures row and a single plot interaction.
    expect(chart.container.querySelectorAll('button[tabindex="-1"]')).toHaveLength(0);
    expect(chart.container.querySelectorAll('[data-testid="chart.plot"]')).toHaveLength(1);
    expect(chart.container.textContent).toContain('Not steered: claude, Codex, grok, kimi');
    expect(chart.container.textContent).not.toContain('0 steers');
    const stop = [...chart.container.querySelectorAll<HTMLElement>('button,[role="button"]')].find(button => button.tabIndex === 0)!;
    act(() => stop.click());
    const table = chart.container.querySelector('[role="table"]')?.textContent ?? '';
    for (const agent of ['muse', 'claude', 'Codex', 'grok', 'kimi']) expect(table).toContain(`${agent} · 23:00`);
  } finally { chart.unmount(); }
});

it.each([390, 1200])('omits slots for unwitnessed Human loop figures at %i', width => {
  const chart = mountThroughReactNativeWeb(
    <UsageSteeringTide {...common} width={width} label="Human loop" model={{ night: null, rows: [
      { agentId: null, steersByHour: Array(24).fill(1), phoneAnswersByHour: Array(24).fill(null),
        steers: 24, busyMs: null, perBusyHour: null, phoneAnswers: null },
    ] }} labels={{ clock: hour => `${hour}:00`, unknownAgent: 'Agent not reported', perBusyHourHeader: 'Steers per busy hour',
      fromPhoneHeader: 'From phone', perBusyHourUnit: 'steers / busy hour', answers: 'answers',
      rate: value => value === null ? '—' : String(value), count: value => value === null ? '—' : String(value),
      detail: steers => `${steers} steers`, caption: 'Accepted steering', unsteered: names => names.join(', '),
      values: { show: 'Exact values', hide: 'Hide values', agentColumn: 'Agent and hour', steersColumn: 'Steers' } }} />);
  try {
    expect(chart.container.textContent).not.toMatch(/From phone|answers|steers \/ busy hour|—/);
    const laneLabels = [...chart.container.querySelectorAll('svg text')].map(label => label.textContent);
    expect(laneLabels).toContain('Agent not reported · 24 steers');
    const outsidePlot = chart.container.cloneNode(true) as HTMLElement;
    outsidePlot.querySelector('svg')?.remove();
    expect(outsidePlot.textContent).not.toMatch(/Agent not reported|24 steers/);
    const values = chart.container.querySelector<HTMLElement>('button,[role="button"]')!;
    act(() => values.click());
    expect(chart.container.querySelector('[role="table"]')?.textContent).not.toContain('From phone');
  } finally { chart.unmount(); }
});

it('gives Run-length one exact-values keyboard entry regardless of distribution size', () => {
  const chart = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={renderDatum}>
    <UsageRunLength {...common} label="Run-length" model={{ openCount: 0, croppedCount: 0, rows: Array.from({ length: 20 }, (_, index) => ({
      agentId: `agent-${index}`, samples: 40, medianMs: 60000, p90Ms: 120000, durationsMs: Array.from({ length: 40 }, (_, dot) => (dot + 1) * 10000),
    })) }} labels={{ duration: ms => `${ms / 1000} seconds`, unknownAgent: 'Unknown', detail: (ms, n) => `${ms} ms · ${n}`,
      ticks: { minute: '1m', tenMinutes: '10m', hour: '1h', fourHours: '4h' }, caption: 'Closed turns',
      values: { show: 'Exact values', hide: 'Hide values', agentColumn: 'Agent', medianColumn: 'Median', p90Column: 'p90', samplesColumn: 'Samples', formatCount: String } }} />
  </ChartInteractionProvider>);
  try {
    const stops = [...chart.container.querySelectorAll<HTMLElement>('button,[role="button"]')].filter(button => button.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0]!.getAttribute('aria-label')).toContain('Exact values');
    expect(chart.container.querySelectorAll('button[tabindex="-1"]')).toHaveLength(0);
    expect(chart.container.querySelectorAll('[data-testid="chart.plot"]')).toHaveLength(1);
    const plot = chart.container.querySelector('[data-testid="chart.plot"]')!;
    const dot = chart.container.querySelector('svg circle')!;
    act(() => plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true,
      clientX: Number(dot.getAttribute('cx')), clientY: Number(dot.getAttribute('cy')) })));
    expect(chart.container.querySelectorAll('button[tabindex="-1"]')).toHaveLength(1);
    expect(chart.container.querySelector('button[tabindex="-1"]')?.getAttribute('aria-label')).toBe('Run-length · agent-0 · Median: 60 seconds');
    act(() => stops[0]!.focus());
    expect(document.activeElement).toBe(stops[0]);
    act(() => stops[0]!.click());
    expect(stops[0]!.getAttribute('aria-expanded')).toBe('true');
    expect(chart.container.querySelector('[role="table"]')?.getAttribute('aria-label')).toBe('Run-length');
    expect(chart.container.textContent).toContain('60 seconds');
    expect(chart.container.querySelector('[role="table"]')?.textContent).toContain('400000');
  } finally { chart.unmount(); }
});

it('keeps a phone Run length readable: long names cut beside their figures, crowded tick labels left to their rules', () => {
  // USAGE-ACCEPT 1121 #17: "Custom ACP Agen" ran into the plot and the "1 h" and "4 h" ticks read "1 h4 h". A phone says
  // the name with its figures above the plot (lab u3how-P), so the name is cut where those figures begin.
  const chart = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={renderDatum}>
    <UsageRunLength {...common} width={220} agents={[{ id: 'custom-acp', name: 'Custom ACP Agent', color: '#888' }]} label="Run-length"
      model={{ openCount: 0, croppedCount: 0, rows: [{ agentId: 'custom-acp', samples: 3, medianMs: 60000, p90Ms: 120000, durationsMs: [30000, 60000, 120000] }] }}
      labels={{ duration: ms => `${ms / 1000} s`, unknownAgent: 'Unknown', detail: (ms, n) => `p90 ${ms / 60000} min · ${n}`,
        ticks: { minute: '1 min', tenMinutes: '10 min', hour: '1 h', fourHours: '4 h' }, caption: 'Closed turns',
        values: { show: 'Exact values', hide: 'Hide values', agentColumn: 'Agent', medianColumn: 'Median', p90Column: 'p90', samplesColumn: 'Samples', formatCount: String } }} />
  </ChartInteractionProvider>);
  try {
    const drawn = [...chart.container.querySelectorAll('svg text')].map(node => node.textContent);
    expect(drawn).not.toContain('Custom ACP Agent');
    expect(drawn.some(text => text?.startsWith('Custom') && text.endsWith('…'))).toBe(true);
    expect(drawn).toContain('60 s · p90 2 min · 3');
    // The axis ends at the rule past the longest turn (82F F2), and that end keeps its words.
    expect(drawn).toContain('10 min');
    expect(drawn).not.toContain('4 h');
    const stop = [...chart.container.querySelectorAll<HTMLElement>('button,[role="button"]')].find(button => button.tabIndex === 0)!;
    act(() => stop.click());
    expect(chart.container.querySelector('[role="table"]')?.textContent).toContain('Custom ACP Agent');
  } finally { chart.unmount(); }
});

it('keeps both outer Run length labels where they fit and drops the first when they would collide (r227 #77, J-B61)', () => {
  const draw = (width: number) => {
    const chart = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={renderDatum}>
      <UsageRunLength {...common} width={width} agents={[{ id: 'custom-acp', name: 'Custom ACP Agent', color: '#888' }]} label="Run-length"
        model={{ openCount: 0, croppedCount: 0, rows: [{ agentId: 'custom-acp', samples: 3, medianMs: 60000, p90Ms: 120000, durationsMs: [30000, 60000, 120000] }] }}
        labels={{ duration: ms => `${ms / 1000} s`, unknownAgent: 'Unknown', detail: (ms, n) => `p90 ${ms / 60000} min · ${n} closed turns`,
          ticks: { minute: '1 min', tenMinutes: '10 min', hour: '1 h', fourHours: '4 h' }, caption: 'Closed turns',
          values: { show: 'Exact values', hide: 'Hide values', agentColumn: 'Agent', medianColumn: 'Median', p90Column: 'p90', samplesColumn: 'Samples', formatCount: String } }} />
    </ChartInteractionProvider>);
    try { return [...chart.container.querySelectorAll('svg text')].map(node => node.textContent); } finally { chart.unmount(); }
  };
  const roomy = draw(358);
  expect(roomy).toContain('1 min');
  expect(roomy).toContain('10 min');
  const tight = draw(64);
  expect(tight).toContain('10 min');
  expect(tight).not.toContain('1 min');
});

it('places every Run length median where it is: short turns spread along the axis instead of piling at its start (82F F2)', () => {
  const chart = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={renderDatum}>
    <UsageRunLength {...common} width={520} agents={[{ id: 'a', name: 'Qwen', color: '#888' }, { id: 'b', name: 'Claude', color: '#f80' }, { id: 'c', name: 'Muse', color: '#08f' }]}
      label="Run-length" model={{ openCount: 0, croppedCount: 0, rows: [
        { agentId: 'a', samples: 3, medianMs: 4000, p90Ms: 6000, durationsMs: [3000, 4000, 6000] },
        { agentId: 'b', samples: 3, medianMs: 7000, p90Ms: 40000, durationsMs: [2000, 7000, 40000] },
        { agentId: 'c', samples: 3, medianMs: 22000, p90Ms: 90000, durationsMs: [900, 22000, 90000] },
      ] }}
      labels={{ duration: ms => `${ms / 1000} s`, unknownAgent: 'Unknown', detail: (ms, n) => `p90 ${ms} · ${n}`,
        ticks: { minute: '1 min', tenMinutes: '10 min', hour: '1 h', fourHours: '4 h' }, caption: 'Closed turns',
        values: { show: 'Exact values', hide: 'Hide values', agentColumn: 'Agent', medianColumn: 'Median', p90Column: 'p90', samplesColumn: 'Samples', formatCount: String } }} />
  </ChartInteractionProvider>);
  try {
    const medians = [...chart.container.querySelectorAll('svg path')].filter(path => path.getAttribute('stroke-width') === '2')
      .map(path => Number(/^M([\d.]+),/.exec(path.getAttribute('d') ?? '')?.[1]));
    expect(medians).toHaveLength(3);
    expect(medians[0]).toBeLessThan(medians[1]!);
    expect(medians[1]).toBeLessThan(medians[2]!);
    const dots = [...chart.container.querySelectorAll('svg circle')].map(dot => Number(dot.getAttribute('cx')));
    // The shortest median (4 s) opens the axis at its 1 s rule; the one faster turn (0.9 s) rests at the axis start.
    expect(new Set(dots).size).toBe(dots.length);
    const drawn = [...chart.container.querySelectorAll('svg text')].map(node => node.textContent);
    expect(drawn).toContain('1 s');
    expect(drawn).not.toContain('4 h');
  } finally { chart.unmount(); }
});

it.each([{ openCount: 2, croppedCount: 3 }, { openCount: null, croppedCount: null }])(
  'shows only admitted exclusion counts when there are no durations (%j)', counts => {
    const chart = mountThroughReactNativeWeb(<UsageRunLength {...common} label="Run length"
      model={{ rows: [], ...counts }} labels={{ duration: String, unknownAgent: 'Unknown', detail: String,
        ticks: { minute: '1m', tenMinutes: '10m', hour: '1h', fourHours: '4h' }, caption: 'Closed turns',
        coverage: { closed: count => `Closed: ${count}`, open: count => `Open: ${count}`, cropped: count => `Cropped: ${count}` },
        values: { show: 'Values', hide: 'Hide', agentColumn: 'Agent', medianColumn: 'Median',
          p90Column: 'p90', samplesColumn: 'Samples', formatCount: String } }} />);
    try {
      expect(chart.container.textContent).toBe(counts.openCount === null ? '' : 'Open: 2 · Cropped: 3');
      expect(chart.container.querySelector('svg,[role="button"]')).toBeNull();
    } finally { chart.unmount(); }
  },
);
