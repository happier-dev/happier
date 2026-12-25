import { act, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import { resolveHappierTypeRoleStyle } from '../../text/typeRole.js';
import { HAPPIER_DATA_METRICS } from '../../data/dataMetrics.js';
import { UsageAgentRiver, UsageConstellation, UsageCrew, UsageOrbit, UsageScore, UsageShipped } from './UsageAgentsCharts.js';
import * as widgetPresentation from '../../../components/WidgetPresentation.js';

const paint = { accent: '#007aff', paper: '#fff', dark: false };
const agents = [{ id: 'claude', name: 'Claude Code', color: '#eb6834' }, { id: 'codex', name: 'Codex', color: '#2a78d6' }];
const common = { theme, paint, agents, width: 720, label: 'Usage', testID: 'chart' };
const percent = (share: number) => `${Math.round(share * 100)}%`;
const values = { show: 'Values', hide: 'Hide' };

// This renderer is the host presentation boundary. The chart and shared datum owners stay real.
function mount(chart: ReactNode) {
  return mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, testID) =>
    <button data-datum tabIndex={datum.keyboard === false ? -1 : 0} aria-hidden={datum.keyboard === false || undefined} data-testid={testID} aria-label={`${datum.label}: ${datum.value}`} data-subtitle={datum.subtitle}>{visual}</button>}>
    {chart}
  </ChartInteractionProvider>);
}
function target(root: HTMLElement, label: string) {
  const result = root.querySelector<HTMLElement>(`button[aria-label="${common.label} · ${label}"]`);
  expect(result, `Missing inspectable datum: ${label}`).not.toBeNull();
  expect(result!.closest('svg')).toBeNull();
  return result!;
}
function pointAt(root: HTMLElement, x: number, y: number) {
  const plot = root.querySelector<HTMLElement>('[data-testid="chart.plot"]');
  expect(plot, 'Missing chart plot target').not.toBeNull();
  act(() => plot!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y })));
}

describe('Agent chart exact data targets', () => {
  it('mounts one pointer target for 720 Score hours and preserves the exact table', () => {
    const chart = mount(<UsageScore {...common} model={{ weekStart: '2026-10-26', dayCount: 30, encoding: 'minutes',
      rows: [{ agentId: 'codex', hours: Array.from({ length: 30 }, () => Array.from({ length: 24 }, (_, i) => i + 1)) }] }}
      labels={{ day: String, clock: String, unknownAgent: 'Unknown', key: { light: 'Light', medium: 'Medium',
        strong: 'Strong', presence: 'Present', presenceNote: '' }, values: { ...values, agentColumn: 'Agent',
        dayColumn: 'Day', hoursColumn: 'Hours', formatHours: hours => hours.filter(value => value !== null).join(', ') } }} />);
    try {
      expect(chart.container.querySelectorAll('[data-datum], [data-testid="chart.plot"]')).toHaveLength(1);
      act(() => chart.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
      expect(chart.container.querySelector('[role="table"]')?.textContent).toContain('23, 24');
    } finally { chart.unmount(); }
  });

  it.each([
    { name: 'orbit', body: <UsageOrbit {...common} model={[{ agentId: 'codex', share: 1 }]} labels={{ percent, unknown: String, unknownAgent: 'Unknown', values: { ...values, agentColumn: 'Agent', shareColumn: 'Share' } }} /> },
    { name: 'constellation', body: <UsageConstellation {...common} model={{ nodes: [{ agentId: 'codex', share: 1 }, { agentId: 'claude', share: 0 }], edges: [{ from: 'codex', to: 'claude', kind: 'session', count: 2 }], unknownStarts: 0 }} labels={{ kinds: { session: 'Session', run: 'Run', native: 'Native' }, arrowNote: '', unknownStarts: String, nodesOnly: '', unknownAgent: 'Unknown', values: { ...values, agentColumn: 'Agent', shareColumn: 'Share', kindColumn: 'Kind', countColumn: 'Count' } }} /> },
  ])('keeps $name marks pointer-accessible and exposes one exact table to keyboard and assistive technology', ({ body }) => {
    const chart = mount(body);
    try {
      const marks = [...chart.container.querySelectorAll('[data-datum], path[role="button"]')];
      expect(marks.length).toBeGreaterThan(0);
      expect(marks.every(mark => mark.getAttribute('tabindex') === '-1' && mark.getAttribute('aria-hidden') === 'true')).toBe(true);
      const toggles = chart.container.querySelectorAll<HTMLButtonElement>('[aria-expanded="false"]');
      expect(toggles).toHaveLength(1);
      act(() => toggles[0]!.click());
      expect(chart.container.querySelector('[role="table"] [role="row"]')).not.toBeNull();
    } finally { chart.unmount(); }
  });

  it.each([
    { name: 'River', point: [4, 85] as const, label: 'Codex · First: 100%', body: <UsageAgentRiver {...common} model={{ width: 'share', weeks: [{ start: 'First', end: 'Last', partial: false, total: null, shares: [{ agentId: 'codex', share: 1 }] }, { start: 'Next', end: 'End', partial: false, total: null, shares: [{ agentId: 'codex', share: 1 }] }] }} labels={{ week: String, partialWeek: String, inline: String, caption: '', unknownAgent: 'Unknown', values: { ...values, weekColumn: 'Week', totalColumn: 'Total', formatTotal: String, percent } }} /> },
    { name: 'Shipped', point: [2, 80] as const, label: 'First · Codex: 1', body: <UsageShipped {...common} model={{ mode: 'weeks', total: 2, undated: 0, weeks: [{ start: 'First', spines: ['codex', 'claude'] }] }} labels={{ week: String, noDate: 'No date', countLine: String, mixed: 'Mixed', noMergeDate: 'No merge date', colourBy: 'agent', values: { ...values, weekColumn: 'Week', countColumn: 'Count' } }} /> },
  ])('uses one geometry plot for $name and mounts at most one active datum', ({ body, label, point }) => {
    const chart = mount(body);
    try {
      expect(chart.container.querySelectorAll('svg')).toHaveLength(1);
      expect(chart.container.querySelectorAll('[data-testid="chart.plot"]')).toHaveLength(1);
      expect(chart.container.querySelectorAll('[data-datum]')).toHaveLength(0);
      pointAt(chart.container, point[0], point[1]);
      expect(target(chart.container, label).getAttribute('aria-hidden')).toBe('true');
      expect(chart.container.querySelectorAll('[data-datum]')).toHaveLength(1);
    } finally { chart.unmount(); }
  });

  describe('Agent River inline labels', () => {
    function drawLabels(width: number, shares: readonly (readonly [number, number, number?] | null)[], encoding: 'share' | 'amount' = 'share', totals?: readonly (number | null)[]) {
      const weeks = shares.map((mix, index) => ({
        start: `Week ${index}`, end: `End ${index}`, partial: false,
        total: encoding === 'amount' ? (totals ? totals[index] ?? null : 100) : null,
        shares: mix === null ? null : [{ agentId: 'claude', share: mix[0] }, { agentId: 'codex', share: mix[1] },
          ...(mix[2] === undefined ? [] : [{ agentId: null, share: mix[2] }])],
      }));
      const chart = mount(<UsageAgentRiver {...common} width={width} model={{ width: encoding, weeks }}
        labels={{ week: String, partialWeek: String, inline: (name, share) => `${name} ${percent(share)}`,
          caption: '', unknownAgent: 'Unknown', values: { ...values, weekColumn: 'Week', percent } }} />);
      try {
        const text = [...chart.container.querySelectorAll('svg text')]
          .map(label => ({ text: label.textContent, x: Number.parseFloat(label.getAttribute('x') ?? '') }));
        act(() => chart.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
        return {
          labels: text.filter(label => label.text?.includes('%')),
          axis: text.filter(label => label.text?.startsWith('Week ')),
          exactValues: chart.container.querySelector('[role="table"]')!.textContent,
          key: chart.container.querySelector('[data-testid="chart.key"]')?.textContent ?? null,
        };
      } finally { chart.unmount(); }
    }

    it.each([
      { width: 358, week: 2, expected: ['Claude Code 62%', 'Codex 38%'] },
      { width: 800, week: 3, expected: ['Claude Code 50%', 'Codex 50%'] },
    ])('names both leading Agents at a week that fits on a $width px River', ({ width, week, expected }) => {
      // Cut 61's visitor preview. The Week of Nov 9 had 61.54% Claude, and Nov 16 had a 50/50 mix.
      const { labels, axis, key } = drawLabels(width, [
        [0, 0], [0.6, 0.4], [8 / 13, 5 / 13], [0.5, 0.5], [0, 0],
      ]);
      expect(labels.map(label => label.text)).toEqual(expected);
      expect(key).toBeNull();
      const firstWeek = axis.find(tick => tick.text === 'Week 0')!;
      const fourthWeek = axis.find(tick => tick.text === 'Week 3')!;
      const selectedWeekX = firstWeek.x + (fourthWeek.x - firstWeek.x) * week / 3;
      expect(labels[0]!.x).toBeCloseTo(selectedWeekX);
      expect(labels[1]!.x).toBeCloseTo(selectedWeekX);
    });

    it('keeps the inline text extent over the bands after eight measured zero weeks', () => {
      const shares = Array.from({ length: 12 }, (_, index) =>
        index < 8 ? [0, 0] as const : index === 8 ? [0.6, 0.4] as const : [0.61, 0.39] as const);
      const { labels, axis, exactValues } = drawLabels(358, shares);
      const week3 = axis.find(tick => tick.text === 'Week 3')!;
      const week6 = axis.find(tick => tick.text === 'Week 6')!;
      const lastZeroX = week6.x + (week6.x - week3.x) / 3;
      const fontSize = resolveHappierTypeRoleStyle('meta', theme, undefined).fontSize ?? 13;
      for (const label of labels) {
        const left = label.x - (label.text?.length ?? 0) * fontSize * 0.33;
        expect(left, `${label.text} extends into the zero-thickness band`).toBeGreaterThanOrEqual(lastZeroX);
      }
      expect(exactValues).toContain('Week 70%0%');
      expect(exactValues).toContain('Week 860%40%');
    });

    it('chooses the latest interior week when both bands have equally good room', () => {
      const { labels } = drawLabels(358, [[0.9, 0.1], [0.75, 0.25], [0.25, 0.75], [0.9, 0.1]]);
      expect(labels.map(label => label.text)).toEqual(['Claude Code 25%', 'Codex 75%']);
      expect(labels[0]!.x).toBe(labels[1]!.x);
    });

    it('names only the leader inline when the two bands never have room in the same week, and keys every band', () => {
      const { labels, key } = drawLabels(358, [
        [0.99, 0.01], [0.99, 0.01], [0.99, 0.01], [0.01, 0.99], [0.99, 0.01],
      ]);
      expect(labels.map(label => label.text)).toEqual(['Claude Code 99%']);
      // USAGE-LAB-FIDELITY 1202 D6: the unlabelled Codex band still needs its name (N3: every band is named).
      expect(key).toContain('Claude Code');
      expect(key).toContain('Codex');
    });

    it.each(['share', 'amount'] as const)('rounds a half-point pair to 100%% in %s mode and keeps its exact values', encoding => {
      const { labels, exactValues } = drawLabels(358, [[0.99, 0.01], [0.625, 0.375], [0.99, 0.01]], encoding);
      expect(labels.map(label => label.text)).toEqual(['Claude Code 63%', 'Codex 37%']);
      expect(exactValues).toContain('62.5%');
      expect(exactValues).toContain('37.5%');
    });

    it('rounds the displayed pair to its share of the week when there is another band', () => {
      const { labels } = drawLabels(358, [[0.99, 0.01], [0.425, 0.325, 0.25], [0.99, 0.01]]);
      expect(labels.map(label => label.text)).toEqual(['Claude Code 43%', 'Codex 32%']);
    });

    it('falls back to a single label when a private phone pair cannot fit inside its week', () => {
      // On a 90-day chart, the 60/40 second week has enough height, but the label width would put the pair over week 3.
      const shares = Array.from({ length: 14 }, (_, index) => index === 1 ? [0.6, 0.4] as const : [0.9, 0.1] as const);
      const { labels } = drawLabels(358, shares, 'amount');
      expect(labels.map(label => label.text)).toEqual(['Claude Code 90%']);
    });

    // The review's private amount fixture. Only the third week can hold a pair vertically.
    const steepMix = Array.from({ length: 13 }, (_, index) => index === 2 ? [0.85, 0.15] as const : [0.99, 0.01] as const);
    const steepTotals = steepMix.map((_, index) => index === 2 ? 1_000 : 1);

    it('centres a pair on the tall week when both labels fit across the taper', () => {
      const { labels, axis } = drawLabels(2880, steepMix, 'amount', steepTotals);
      expect(labels.map(label => label.text)).toEqual(['Claude Code 85%', 'Codex 15%']);
      const firstWeek = axis.find(tick => tick.text === 'Week 0')!;
      const fourthWeek = axis.find(tick => tick.text === 'Week 3')!;
      const selectedWeekX = firstWeek.x + (fourthWeek.x - firstWeek.x) * 2 / 3;
      expect(labels[0]!.x).toBeCloseTo(selectedWeekX);
      expect(labels[1]!.x).toBeCloseTo(selectedWeekX);
    });

    it('omits the pair when its centre is too close to the edge, even if it could shift inside the week', () => {
      const { labels, exactValues } = drawLabels(358, steepMix, 'amount', steepTotals);
      expect(labels).toEqual([]);
      expect(exactValues).toContain('85%');
      expect(exactValues).toContain('15%');
    });

    it('names every band in the shared key when no inline label fits a 358 px River', () => {
      // Cut 71's phone visitor River: no week has room for a pair or the leader alone.
      const { labels, key } = drawLabels(358, steepMix, 'amount', steepTotals);
      expect(labels).toEqual([]);
      expect(key).toContain('Claude Code');
      expect(key).toContain('Codex');
    });

    it('keeps shares in Values when neither label fits the isolated week marks', () => {
      const { labels, exactValues } = drawLabels(358, [null, [0.5, 0.5], null], 'amount', [null, 100, null]);
      expect(labels).toEqual([]);
      expect(exactValues).toContain('Week 150%50%');
    });
  });

  it.each([358, 720])('keeps every River week label clear of its neighbours over 14 weeks at %s px', (width) => {
    // On the 319 public page the opening partial-week label overlapped the next ordinary tick on phones.
    const weeks = Array.from({ length: 14 }, (_, index) => ({ start: `Week ${index}`, end: `End ${index}`, partial: index === 0 || index === 13, total: null,
      shares: [{ agentId: 'claude', share: 0.6 }, { agentId: 'codex', share: 0.4 }] }));
    const chart = mount(<UsageAgentRiver {...common} width={width} model={{ width: 'share', weeks }}
      labels={{ week: String, partialWeek: (start, end) => `${start}–${end} · part week`, inline: () => '',
        caption: '', unknownAgent: 'Unknown', values: { ...values, weekColumn: 'Week', percent } }} />);
    try {
      const charWidth = (resolveHappierTypeRoleStyle('micro', theme, undefined).fontSize ?? 11) * HAPPIER_DATA_METRICS.averageCharacterEm;
      const ticks = [...chart.container.querySelectorAll('svg text')].filter(label => label.textContent?.startsWith('Week '))
        .filter((label, index, all) => all.findIndex(other => other.textContent === label.textContent) === index)
        .map(label => {
          const x = Number.parseFloat(label.getAttribute('x') ?? '');
          const size = (label.textContent?.length ?? 0) * charWidth;
          const anchor = label.getAttribute('text-anchor');
          const left = anchor === 'end' ? x - size : anchor === 'middle' ? x - size / 2 : x;
          return { text: label.textContent, left, right: left + size };
        }).sort((a, b) => a.left - b.left);
      expect(ticks[0]?.text).toBe('Week 0–End 0 · part week');
      expect(ticks.at(-1)?.text).toBe('Week 13–End 13 · part week');
      if (width === 720) expect(ticks.some(tick => tick.text === 'Week 6')).toBe(true);
      for (let index = 1; index < ticks.length; index++) {
        expect(ticks[index]!.left, `${ticks[index - 1]!.text} overlaps ${ticks[index]!.text}`).toBeGreaterThanOrEqual(ticks[index - 1]!.right);
      }
    } finally { chart.unmount(); }
  });

  // Review 77B V7: "Claude 64%" sat over a week no tick named, so it read as the period's share beside Orbit's 62%.
  it('provides the week of the displayed share to the inline label and aligns its tick', () => {
    const weeks = Array.from({ length: 14 }, (_, index) => ({ start: `Week ${index}`, end: `End ${index}`, partial: false, total: null,
      shares: [{ agentId: 'claude', share: 0.6 }, { agentId: 'codex', share: 0.4 }] }));
    const chart = mount(<UsageAgentRiver {...common} width={720} model={{ width: 'share', weeks }}
      labels={{ week: String, partialWeek: String, inline: (name: string, _share: number, week?: string) => `Inline ${name} · ${week}`, caption: '', unknownAgent: 'Unknown',
        values: { ...values, weekColumn: 'Week', percent } }} />);
    try {
      const texts = [...chart.container.querySelectorAll('svg text')];
      const inline = texts.find(label => label.textContent?.startsWith('Inline '));
      expect(inline).toBeDefined();
      const tick = texts.find(label => label.textContent?.startsWith('Week ') && label.getAttribute('x') === inline!.getAttribute('x'));
      expect(tick).toBeDefined();
      expect(inline!.textContent).toContain(` · ${tick!.textContent}`);
    } finally { chart.unmount(); }
  });

  // Review 78 N7: on a dark theme the band labels took the theme's on-accent ink (dark), low on the blue band.
  it('inks each inline River label for its own band, whatever the theme', () => {
    const dark = { ...theme, colors: { ...theme.colors, text: '#f0f0f0', onAccent: '#111111' } };
    const weeks = Array.from({ length: 6 }, (_, index) => ({ start: `Week ${index}`, end: `End ${index}`, partial: false, total: null,
      shares: [{ agentId: 'claude', share: 0.55 }, { agentId: 'codex', share: 0.45 }] }));
    const chart = mount(<UsageAgentRiver {...common} theme={dark} width={720} model={{ width: 'share', weeks }}
      labels={{ week: String, partialWeek: String, inline: (name: string) => `Inline ${name}`, caption: '', unknownAgent: 'Unknown',
        values: { ...values, weekColumn: 'Week', percent } }} />);
    try {
      const inline = [...chart.container.querySelectorAll('svg text')].filter(label => label.textContent?.startsWith('Inline '));
      expect(inline.length).toBeGreaterThan(0);
      for (const label of inline) expect(label.getAttribute('fill'), label.textContent ?? '').toBe('#f0f0f0');
    } finally { chart.unmount(); }
  });

  it('inspects each River week through the actual sloping band shape', () => {
    const hovered: string[] = [];
    const chart = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, _testID, renderTrigger) => renderTrigger
      ? renderTrigger({ onHoverChange: (active) => { if (active) hovered.push(`${datum.label}: ${datum.value}`); }, onFocusChange: () => {}, onPress: () => {} }) : visual}>
      <UsageAgentRiver {...common} model={{ width: 'share', weeks: [
        { start: 'First', end: 'Last', partial: false, total: null, shares: [{ agentId: 'claude', share: 0.01 }, { agentId: 'codex', share: 0.99 }] },
        { start: 'Next', end: 'End', partial: false, total: null, shares: [{ agentId: 'claude', share: 0.99 }, { agentId: 'codex', share: 0.01 }] },
      ] }} labels={{ week: String, partialWeek: String, inline: String, caption: '', unknownAgent: 'Unknown',
        values: { ...values, weekColumn: 'Week', totalColumn: 'Total', formatTotal: String, percent } }} />
    </ChartInteractionProvider>);
    try {
      const drawn = [...chart.container.querySelectorAll('path[fill-opacity="0.9"]')].map((path) => path.getAttribute('d'));
      expect(drawn).toEqual([
        'M4,162.4C360,162.4 360,7.6 716,7.6L716,164C360,164 360,164 4,164Z',
        'M4,6C360,6 360,6 716,6L716,7.6C360,7.6 360,162.4 4,162.4Z',
      ]);
      expect(chart.container.querySelectorAll('[data-testid="chart.plot"]')).toHaveLength(1);
      expect(chart.container.querySelectorAll('path[data-testid^="chart.week."]')).toHaveLength(0);
      const plot = chart.container.querySelector<HTMLElement>('[data-testid="chart.plot"]')!;
      act(() => { plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 4, clientY: 163 })); });
      act(() => { plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 716, clientY: 10 })); });
      expect(hovered).toEqual(['Usage · Claude Code · First: 1%', 'Usage · Claude Code · Next: 99%']);
    } finally { chart.unmount(); }
  });

  it('inspects directed and self edges by hovering the drawn curve, not only its count label', () => {
    const hovered: string[] = [];
    const chart = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, _testID, renderTrigger) => renderTrigger
      ? renderTrigger({ onHoverChange: (active) => { if (active) hovered.push(datum.value); }, onFocusChange: () => {}, onPress: () => {} }) : visual}>
      <UsageConstellation {...common} model={{ nodes: [{ agentId: 'claude', share: 0.2 }, { agentId: 'codex', share: 0.8 }],
        edges: [{ from: 'claude', to: 'codex', kind: 'session', count: 1234 }, { from: 'claude', to: 'claude', kind: 'run', count: 2 }], unknownStarts: null }}
        labels={{ values: { show: 'Values', hide: 'Hide values', agentColumn: 'Agent', shareColumn: 'Share', kindColumn: 'Kind', countColumn: 'Count' }, kinds: { session: 'Session', run: 'Run', native: 'Native' }, arrowNote: '', unknownStarts: String, nodesOnly: 'Nodes only', unknownAgent: 'Unknown' }} />
    </ChartInteractionProvider>);
    try {
      const drawn = chart.container.querySelectorAll('path[marker-end]');
      for (const index of [0, 1]) {
        const hit = chart.container.querySelector(`path[data-testid="chart.edge.${index}"]`);
        expect(hit, `Edge ${index} has no interactive curve`).not.toBeNull();
        expect(hit!.getAttribute('d')).toBe(drawn[index]!.getAttribute('d'));
        act(() => { hit!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
      }
      expect(hovered).toEqual(['1,234', '2']);
    } finally { chart.unmount(); }
  });

  it('draws in its frame from the first paint, before measuring itself (Agents at 390: Score −261 then +270)', () => {
    // A chart with no width of its own drew nothing until its first layout event, so a settled body painted its legend
    // alone and grew by the whole chart a frame later. Inside a widget frame the frame's measured body room is its width.
    const { WidgetPresentationProvider } = widgetPresentation;
    const chart = mount(<WidgetPresentationProvider value={{ size: 'wide', footprint: { columns: 1, columnSpan: 1, rowSpan: 2, width: 'full', height: 'regular' },
      geometry: { width: 390, height: 300 } }}>
      <UsageScore {...common} width={undefined} model={{ weekStart: '2026-10-26', encoding: 'minutes', rows: [{ agentId: 'claude', hours: [[12, null]] }] }}
        labels={{ day: () => 'Monday', clock: (hour) => `${hour}:00`, unknownAgent: 'Unknown',
          key: { light: 'Light', medium: 'Medium', strong: 'Strong', presence: 'Present', presenceNote: 'Presence only' },
          values: { ...values, agentColumn: 'Agent', dayColumn: 'Day', hoursColumn: 'Hours', formatHours: () => '' } }} />
    </WidgetPresentationProvider>);
    try {
      expect(chart.container.querySelector('svg')).not.toBeNull();
      expect(chart.container.querySelector('[data-testid="chart.plot"]')).not.toBeNull();
      expect(chart.container.querySelector('svg[width="390"] rect')).not.toBeNull();
    } finally { chart.unmount(); }
  });

  it('leaves the unread end of a phone Score week out instead of drawing empty day strips (acceptance 1113 #14)', () => {
    const week = (read: number) => Array.from({ length: 7 }, (_, day) => day < read ? Array.from({ length: 24 }, (_, hour) => hour === 9 ? 20 : 0) : Array.from({ length: 24 }, () => null));
    const chart = mount(<UsageScore {...common} width={390} model={{ weekStart: '2026-11-09', encoding: 'minutes', rows: [{ agentId: 'claude', hours: week(5) }] }}
      labels={{ day: (day) => `Day ${day}`, clock: (hour) => `${hour}:00`, unknownAgent: 'Unknown',
        key: { light: 'Light', medium: 'Medium', strong: 'Strong', presence: 'Present', presenceNote: '' },
        values: { ...values, agentColumn: 'Agent', dayColumn: 'Day', hoursColumn: 'Hours', formatHours: () => '' } }} />);
    try {
      const texts = [...chart.container.querySelectorAll('svg text')].map((node) => node.textContent);
      expect(texts).toContain('Day 4');
      expect(texts).not.toContain('Day 5');
      expect(texts).not.toContain('Day 6');
    } finally { chart.unmount(); }
  });

  it.each([720, 390])('draws only the supplied calendar dates at width %s', (width) => {
    const chart = mount(<UsageScore {...common} width={width} model={{ weekStart: '2026-11-12', dayCount: 2, encoding: 'minutes',
      rows: [{ agentId: 'claude', hours: [[12], [null]] }] }}
      labels={{ day: (day) => `Day ${day}`, clock: String, unknownAgent: 'Unknown',
        key: { light: 'Light', medium: 'Medium', strong: 'Strong', presence: 'Present', presenceNote: '' },
        values: { ...values, agentColumn: 'Agent', dayColumn: 'Day', hoursColumn: 'Hours', formatHours: () => '' } }} />);
    try {
      const dates = [...chart.container.querySelectorAll('svg text')].map(node => node.textContent).filter(label => label?.startsWith('Day '));
      expect(dates).toEqual(['Day 0', 'Day 1']);
    } finally { chart.unmount(); }
  });

  it.each([720, 390])('exposes Score hour values at width %s without exposing unrecorded hours', (width) => {
    const chart = mount(<UsageScore {...common} width={width} model={{ weekStart: '2026-10-26', encoding: 'minutes', rows: [
      { agentId: 'claude', hours: [[12.345, null]] },
    ] }} labels={{ day: () => 'Monday', clock: (hour) => `${hour}:00`, unknownAgent: 'Unknown',
      key: { light: 'Light', medium: 'Medium', strong: 'Strong', presence: 'Present', presenceNote: 'Presence only' },
      values: { ...values, agentColumn: 'Agent', dayColumn: 'Day', hoursColumn: 'Hours', formatHours: (hours) => hours.flatMap((n, hour) => n === null ? [] : [`${hour}:00 ${n} min`]).join(', ') },
    }} />);
    try {
      const plot = chart.container.querySelector('[data-testid="chart.plot"]')!;
      const rect = chart.container.querySelector(`svg[width="${width}"] rect`)!;
      const x = Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')) / 2;
      const y = Number(rect.getAttribute('y')) + Number(rect.getAttribute('height')) / 2;
      const move = (clientX: number) => act(() => plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX, clientY: y })));
      move(x);
      // The hour is said once, in the value beside its minutes, not again in the title.
      const mark = target(chart.container, 'Claude Code · Monday: 0:00 12.345 min');
      expect(mark.getAttribute('aria-hidden')).toBe('true');
      expect(mark.getAttribute('tabindex')).toBe('-1');
      move(x + Number(rect.getAttribute('width')));
      expect(chart.container.querySelector('button[aria-label*="Usage · Claude Code · Monday"]')).toBeNull();
    } finally { chart.unmount(); }
  });

  it('retains precise Orbit and Crew shares and does not turn unknown shares into zero', () => {
    const model = [{ agentId: 'claude', share: 0.123456 }, { agentId: 'codex', share: null }];
    for (const body of [<UsageOrbit {...common} model={model} labels={{ values: { show: 'Values', hide: 'Hide values', agentColumn: 'Agent', shareColumn: 'Share' }, percent, unknown: (name) => name, unknownAgent: 'Unknown' }} />,
      <UsageCrew {...common} model={model} labels={{ percent, days: String, unknownAgent: 'Unknown' }} />]) {
      const chart = mount(body);
      try {
        target(chart.container, 'Claude Code: 12.35%');
        expect(chart.container.querySelector('button[aria-label="Usage · Codex: 0%"]')).toBeNull();
      } finally { chart.unmount(); }
    }
  });

  it('keeps known days without an unknown share slot and retains a measured zero share', () => {
    const chart = mount(<UsageCrew {...common} model={[
      { agentId: 'claude', share: 0, activeDays: 0 }, { agentId: 'codex', share: null, activeDays: 2 },
    ]} labels={{ percent, days: count => `${count} days`, unknownAgent: 'Unknown', unknownLabel: 'Not measured by source' }} />);
    try {
      target(chart.container, 'Claude Code: 0%');
      expect(chart.container.textContent).not.toContain('Not measured by source');
      expect(chart.container.textContent).toContain('0 days');
      expect(chart.container.textContent).toContain('2 days');
      expect(chart.container.textContent).not.toContain('—');
    } finally { chart.unmount(); }
  });

  it('keeps a Crew row to one line: its short coverage word at rest, the long reason on its share (82E N4)', () => {
    const chart = mount(<UsageCrew {...common} testID="crew" model={[
      { agentId: 'claude', share: 0.5, coverage: { long: 'Partial · some of its sources are incomplete', short: 'Partial' } },
    ]} labels={{ percent, days: String, unknownAgent: 'Unknown' }} />);
    try {
      const word = chart.container.querySelector('[data-testid="crew.coverage.claude"]')!;
      expect(word.textContent).toBe('Partial');
      expect(chart.container.textContent).not.toContain('some of its sources are incomplete');
    } finally { chart.unmount(); }
  });

  it.each([false, true])('explains partial weeks only when a week is marked (%s)', partial => {
    const partialCaption = 'Partial weeks are marked';
    const chart = mount(<UsageAgentRiver {...common} model={{ width: 'amount', weeks: [
      { start: 'first', end: 'last', partial, total: 2, shares: [{ agentId: 'claude', share: 1 }] },
      { start: 'next', end: 'next-end', partial: false, total: 2, shares: [{ agentId: 'claude', share: 1 }] },
    ] }} labels={{ week: String, partialWeek: (a, b) => `${a}–${b} partial`, inline: name => name, caption: '',
      partialCaption, unknownAgent: 'Unknown', values: { ...values, weekColumn: 'Week', percent } }} />);
    try {
      const axis = chart.container.querySelector('svg');
      expect(axis?.textContent?.includes('first–last partial')).toBe(partial);
      // How partial weeks read is said with the values, not under the river at rest (82E).
      expect(chart.container.textContent?.includes(partialCaption)).toBe(false);
      act(() => chart.container.querySelector<HTMLButtonElement>('[data-testid="chart-values-toggle"]')!.click());
      expect(chart.container.textContent?.includes(partialCaption)).toBe(partial);
    } finally { chart.unmount(); }
  });

  it('exposes each River week share with its own total and partial-week label', () => {
    const chart = mount(<UsageAgentRiver {...common} model={{ width: 'amount', weeks: [
      { start: 'first', end: 'last', partial: true, total: 1234.567, shares: [{ agentId: 'claude', share: 0.123456 }, { agentId: null, share: 0.876544 }] },
      { start: 'next', end: 'next-end', partial: false, total: null, shares: [{ agentId: 'claude', share: 1 }] },
    ] }} labels={{ week: String, partialWeek: (a, b) => `${a}–${b} partial`, inline: (name) => name, caption: '', unknownAgent: 'Unknown',
      values: { ...values, weekColumn: 'Week', totalColumn: 'Total', formatTotal: () => '1.2k tokens', percent } }} />);
    try {
      pointAt(chart.container, 4, 154);
      expect(target(chart.container, 'Claude Code · first–last partial: 12.35%').dataset.subtitle).toBe('Total: 1.2k tokens');
      pointAt(chart.container, 4, 100);
      target(chart.container, 'Unknown · first–last partial: 87.65%');
      act(() => chart.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
      expect(chart.container.querySelector('[role="table"]')!.textContent).toContain('12.35%');
      expect(chart.container.querySelector('[role="table"]')!.textContent).toContain('1,234.567');
      expect(chart.container.textContent).toContain('—');
      expect(chart.container.textContent).not.toContain('Not reported');
    } finally { chart.unmount(); }
  });

  it('names a band by agent and share only, keeping the cohort qualifier in the tooltip and in Values (design clarity 1203 #22)', () => {
    const chart = mount(<UsageAgentRiver {...common} model={{ width: 'amount',
      coverage: { short: 'Partial', long: 'Accounting history is incomplete' },
      weeks: [
        { start: 'Earlier', end: 'Earlier end', partial: false, total: 12, shares: [{ agentId: 'claude', share: 1 }] },
        { start: 'Reported', end: 'Reported end', partial: false, total: 12, shares: [{ agentId: 'claude', share: 1 }] },
        { start: 'Later', end: 'Later end', partial: false, total: 12, shares: [{ agentId: 'claude', share: 1 }] },
        { start: 'No mix', end: 'No mix end', partial: false, total: 38, shares: null },
      ] }} labels={{ week: String, partialWeek: String, inline: (name, share) => name + ' ' + percent(share), caption: '',
        unknownAgent: 'Unknown agent', values: { ...values, weekColumn: 'Week', totalColumn: 'Total', formatTotal: String, percent } }} />);
    try {
      expect(chart.container.querySelector('svg')?.textContent).toContain('Claude Code 100%');
      expect(chart.container.querySelector('svg')?.textContent).not.toContain('Partial');
      // The tooltip gives the brief qualifier, and Exact values explains it.
      expect(chart.container.textContent).not.toContain('Accounting history is incomplete');
      pointAt(chart.container, 240, 85);
      expect(target(chart.container, 'Claude Code · Reported: 100% · Partial').dataset.subtitle).toBe('Total: 12');
      act(() => chart.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
      const table = chart.container.querySelector('[role="table"]')!;
      expect(table.textContent).toContain('Reported12100% · Partial');
      expect(chart.container.textContent).toContain('Accounting history is incomplete');
      expect(table.textContent).toContain('No mix38—');
      const marks = [...chart.container.querySelectorAll('path[fill-opacity="0.9"]')].map(path => path.getAttribute('d'));
      expect(marks).toHaveLength(1);
      expect(marks[0]).not.toContain('716,'); // The final week has no mark at its axis tick.
    } finally { chart.unmount(); }
  });

  it('keeps an unknown River composition distinct from a measured zero share in marks and values', () => {
    const chart = mount(<UsageAgentRiver {...common} model={{ width: 'amount', weeks: [
      { start: 'Known', end: 'Known end', partial: false, total: 10, shares: [{ agentId: 'claude', share: 1 }] },
      { start: 'Unknown', end: 'Unknown end', partial: false, total: null, shares: null },
      { start: 'Quiet', end: 'Quiet end', partial: false, total: 0, shares: [] },
    ] }} labels={{ week: String, partialWeek: String, inline: String, caption: '', unknownAgent: 'Unknown agent',
      values: { ...values, weekColumn: 'Week', totalColumn: 'Total', formatTotal: String, percent } }} />);
    try {
      pointAt(chart.container, 4, 85);
      target(chart.container, 'Claude Code · Known: 100%');
      act(() => chart.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
      const rows = [...chart.container.querySelectorAll('[role="row"]')].map(row => row.textContent);
      expect(rows).toContain('Unknown——');
      expect(rows).toContain('Quiet00%');
    } finally { chart.unmount(); }
  });

  it('exposes Shipped weekly, undated and count-only data without inventing PR identities', () => {
    const labels = { values: { show: 'Values', hide: 'Hide values', countColumn: 'Count', weekColumn: 'Week' }, week: String, noDate: 'No date', countLine: (n: number) => `${n} merged PRs`, mixed: 'Mixed', noMergeDate: 'No merge date', colourBy: 'agent' as const };
    for (const model of [{ mode: 'weeks' as const, total: 3, undated: 1, weeks: [{ start: 'Week one', spines: ['claude', 'mixed'] }] }, { mode: 'count' as const, total: 3 }]) {
      const chart = mount(<UsageShipped {...common} labels={labels} model={model} />);
      try {
        if (model.mode === 'weeks') {
          pointAt(chart.container, 2, 80);
          target(chart.container, 'Week one · Claude Code: 1 merged PRs');
          pointAt(chart.container, 8, 80);
          target(chart.container, 'Week one · Mixed: 1 merged PRs');
          pointAt(chart.container, 681, 80);
          target(chart.container, 'No merge date: 1 merged PRs');
        } else {
          pointAt(chart.container, 0, 80);
          expect(chart.container.querySelector('button[aria-label="Usage: 3 merged PRs"]')).not.toBeNull();
        }
      } finally { chart.unmount(); }
    }
  });

  it('keeps a crowded phone Constellation\'s names apart and inside the drawing (acceptance 1113 #14)', () => {
    const names = ['Codex', 'Muse', 'Claude', 'OpenCode', 'oh-my-pi', 'Copilot', 'Kilo', 'Grok', 'Unknown', 'Antigravity', 'Auggie',
      'CodeBuddy', 'Cursor', 'Custom ACP Agent', 'Factory Droid', 'FX', 'Kimi', 'Pi', 'Qwen Code'];
    const crowd = names.map((name, index) => ({ id: `a${index}`, name, color: '#888888' }));
    const width = 342;
    const chart = mount(<UsageConstellation {...common} width={width} agents={crowd}
      model={{ nodes: crowd.map((agent, index) => ({ agentId: agent.id, share: index === 0 ? 0.6 : 0.02 })), edges: null, unknownStarts: null }}
      labels={{ values: { show: 'Values', hide: 'Hide values', agentColumn: 'Agent', shareColumn: 'Share', kindColumn: 'Kind', countColumn: 'Count' }, kinds: { session: 'Session', run: 'Run', native: 'Native' }, arrowNote: '', unknownStarts: String, nodesOnly: 'Nodes only', unknownAgent: 'Unknown' }} />);
    try {
      const size = 13;
      const boxes = [...chart.container.querySelectorAll('svg text')]
        // The halo is a stroked copy under each name; measure the name itself once.
        .filter(node => names.includes(node.textContent ?? '') && !node.getAttribute('stroke')).map(node => {
        const x = Number(node.getAttribute('x')), y = Number(node.getAttribute('y')), span = (node.textContent ?? '').length * size * 0.6;
        const anchor = node.getAttribute('text-anchor');
        const left = anchor === 'end' ? x - span : anchor === 'middle' ? x - span / 2 : x;
        return { text: node.textContent, left, right: left + span, y };
      });
      // An unlinked crowd keeps the seven composed slots (USAGE-ACCEPT-1118 #8); the values table keeps all 19.
      expect(boxes).toHaveLength(7);
      for (const box of boxes) {
        expect(box.left, box.text!).toBeGreaterThanOrEqual(0);
        expect(box.right, box.text!).toBeLessThanOrEqual(width);
      }
      for (const [index, a] of boxes.entries()) for (const b of boxes.slice(index + 1)) {
        const overlap = a.left < b.right && b.left < a.right && Math.abs(a.y - b.y) < size;
        expect(overlap, `${a.text} / ${b.text}`).toBe(false);
      }
    } finally { chart.unmount(); }
  });
  it.each([330, 720])('stops every Constellation arrow outside the names of the two Agents it joins at %i px', (width) => {
    const crowd = ['Muse', 'Claude', 'OpenCode', 'Codex'].map(name => ({ id: name.toLowerCase(), name, color: '#888888' }));
    const pairs = crowd.flatMap(from => crowd.filter(to => to !== from).map(to => [from, to] as const));
    const chart = mount(<UsageConstellation {...common} width={width} agents={crowd} model={{
      nodes: crowd.map(agent => ({ agentId: agent.id, share: 0.25 })),
      edges: pairs.map(([from, to]) => ({ from: from.id, to: to.id, kind: 'run' as const, count: 2 })), unknownStarts: 0,
    }} labels={{ values: { ...values, agentColumn: 'Agent', shareColumn: 'Share', kindColumn: 'Kind', countColumn: 'Count' },
      kinds: { session: 'Session', run: 'Run', native: 'Native' }, arrowNote: '', unknownStarts: String, nodesOnly: '', unknownAgent: 'Unknown' }} />);
    try {
      const size = 13;
      const nameBox = (name: string) => {
        const node = [...chart.container.querySelectorAll('svg text')].find(text => text.textContent === name)!;
        const x = Number(node.getAttribute('x')), y = Number(node.getAttribute('y')), half = name.length * size * 0.3;
        return { left: x - half, right: x + half, top: y - size * 0.75, bottom: y + size * 0.25 };
      };
      const arrows = [...chart.container.querySelectorAll('svg path')].filter(path => path.getAttribute('marker-end'));
      expect(arrows).toHaveLength(pairs.length);
      for (const [index, [from, to]] of pairs.entries()) {
        const [x1, y1, cx, cy, x2, y2] = arrows[index]!.getAttribute('d')!.match(/-?[\d.]+/gu)!.map(Number) as [number, number, number, number, number, number];
        for (const name of [from.name, to.name]) {
          const box = nameBox(name);
          for (let step = 0; step <= 100; step += 1) {
            const t = step / 100, u = 1 - t;
            const x = u * u * x1 + 2 * u * t * cx + t * t * x2, y = u * u * y1 + 2 * u * t * cy + t * t * y2;
            expect(x > box.left && x < box.right && y > box.top && y < box.bottom, `${from.name} to ${to.name} over ${name}`).toBe(false);
          }
        }
      }
    } finally { chart.unmount(); }
  });
  it('keeps the counts on crossing phone Constellation arrows readable', () => {
    const crowd = ['claude', 'codex', 'muse', 'opencode'].map(id => ({ id, name: id, color: '#888888' }));
    const chart = mount(<UsageConstellation {...common} width={330} agents={crowd} model={{
      nodes: crowd.map(agent => ({ agentId: agent.id, share: 0.25 })),
      edges: [{ from: 'claude', to: 'opencode', kind: 'session', count: 7 },
        { from: 'codex', to: 'muse', kind: 'run', count: 5 }], unknownStarts: 0,
    }} labels={{ values: { ...values, agentColumn: 'Agent', shareColumn: 'Share', kindColumn: 'Kind', countColumn: 'Count' },
      kinds: { session: 'Session', run: 'Run', native: 'Native' }, arrowNote: '', unknownStarts: String, nodesOnly: '', unknownAgent: 'Unknown' }} />);
    try {
      const counts = [...chart.container.querySelectorAll('svg text')]
        .filter(node => ['5', '7'].includes(node.textContent ?? '') && !node.getAttribute('stroke'));
      expect(counts).toHaveLength(2);
      const [a, b] = counts.map(node => ({ x: Number(node.getAttribute('x')), y: Number(node.getAttribute('y')) }));
      expect(Math.abs(a!.x - b!.x) >= 9 || Math.abs(a!.y - b!.y) >= 13).toBe(true);
    } finally { chart.unmount(); }
  });

  it('exposes Constellation node shares and typed directed edge counts, including self edges', () => {
    const chart = mount(<UsageConstellation {...common} model={{ nodes: [{ agentId: 'claude', share: 0.123456 }, { agentId: 'codex', share: null }],
      edges: [{ from: 'claude', to: 'codex', kind: 'session', count: 1234 }, { from: 'claude', to: 'claude', kind: 'run', count: 2 }], unknownStarts: null }}
      labels={{ values: { show: 'Values', hide: 'Hide values', agentColumn: 'Agent', shareColumn: 'Share', kindColumn: 'Kind', countColumn: 'Count' }, kinds: { session: 'Session', run: 'Run', native: 'Native' }, arrowNote: '', unknownStarts: String, nodesOnly: 'Nodes only', unknownAgent: 'Unknown' }} />);
    try {
      target(chart.container, 'Claude Code: 12.35%');
      target(chart.container, 'Codex: —');
      target(chart.container, 'Claude Code → Codex · Session: 1,234');
      target(chart.container, 'Claude Code → Claude Code · Run: 2');
    } finally { chart.unmount(); }
  });
});

it('fits dense Shipped weeks and identifies the Accent ramp without dropping exact merges', () => {
  const chart = mount(<UsageShipped {...common} width={320} model={{ mode: 'weeks', total: 22, undated: 0,
    weeks: [{ start: 'First', spines: Array(21).fill('codex') }, { start: 'Next', spines: ['claude'] }] }}
    labels={{ week: String, noDate: 'No date', countLine: String, mixed: 'Mixed', noMergeDate: 'No merge date',
      accentRamp: 'Weekly merge count', colourBy: 'accent', values: { ...values, weekColumn: 'Week', countColumn: 'Count' } }} />);
  try {
    const spines = [...chart.container.querySelectorAll('svg[width="320"] > rect')];
    expect(spines).toHaveLength(22);
    const rightEdge = (mark: Element) => Number(mark.getAttribute('x')) + Number(mark.getAttribute('width'));
    expect(Math.max(...spines.slice(0, 21).map(rightEdge))).toBeLessThan(Number(spines[21]!.getAttribute('x')));
    expect(spines[0]!.getAttribute('fill')).not.toBe(spines[21]!.getAttribute('fill'));
    expect(chart.container.textContent).toContain('Weekly merge count');
    act(() => chart.container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
    expect(chart.container.querySelectorAll('[role="table"] [role="row"]')).toHaveLength(23);
  } finally { chart.unmount(); }
});
