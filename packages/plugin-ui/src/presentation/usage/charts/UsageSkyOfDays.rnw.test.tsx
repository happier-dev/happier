import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { SURFACE_CONTEXT_THEME_FIXTURE } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { HAPPIER_DATA_METRICS } from '../../data/dataMetrics.js';
import { resolveHappierTypeRoleStyle } from '../../text/typeRole.js';
import { UsageSkyOfDays, type UsageSkyLabels, type UsageSkyModel } from './UsageSkyOfDays.js';

const query = (root: HTMLElement, id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const labels: UsageSkyLabels = {
  formatValue: (value) => `${value} min`, month: (date) => date.slice(5, 7), day: (date) => date,
  levels: { quiet: 'Quiet', steady: 'Steady', busy: 'Busy', busiest: 'Busiest' },
  streakBestOngoing: (days) => `${days}-day streak, still going`, streakBest: (days) => `Best ${days}`, streakNow: (days) => `Now ${days}`,
  streakShort: (days) => `${days}-day streak`,
  key: { tie: 'Tie', notAttributed: 'Not attributed', noActivity: 'No activity', notRecorded: 'Not recorded', quieter: 'Quieter', busier: 'Busier',
    runs: 'Runs of 5+ days', average: '7-day average' },
  caption: 'How to read it',
  values: { show: 'Exact values', hide: 'Hide values', dateColumn: 'Day', valueColumn: 'Busy time', leaderColumn: 'Led by', noActivity: 'No activity',
    notRecorded: 'Not recorded', tie: 'Tie', notAttributed: 'Not attributed' },
};
const agents = [{ id: 'claude', name: 'Claude Code', color: '#eb6834' }, { id: 'codex', name: 'Codex', color: '#2a78d6' }];
const paint = { accent: '#007aff', paper: '#ffffff', dark: false };

describe('Sky of days', () => {

  it('draws the day still running as an open star that no run line reaches (acceptance r227 #76)', () => {
    const start = Date.UTC(2026, 10, 16);
    const days = (partial: boolean) => Array.from({ length: 10 }, (_, index) => ({
      date: new Date(start + index * 86_400_000).toISOString().slice(0, 10), state: 'active' as const,
      value: index === 9 ? 2 : 60 + index, leader: null, ...(partial && index === 9 ? { partial: true } : {}),
    }));
    const draw = (partial: boolean) => {
      const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents}
        model={{ encoding: 'amount', colourBy: 'intensity', days: days(partial) }} labels={labels} label="Sky of days" width={640} testID="sky" />);
      try {
        const open = [...mount.container.querySelectorAll('svg circle')].filter(node => node.getAttribute('fill') === paint.paper).length;
        const runEnds = [...mount.container.querySelectorAll('svg path')].map(node => node.getAttribute('d') ?? '')
          .filter(d => /^M[\d.]+,[\d.]+L/.test(d)).map(d => Math.max(...[...d.matchAll(/L([\d.]+),/g)].map(match => Number(match[1]))));
        return { open, reach: Math.max(0, ...runEnds) };
      } finally { mount.unmount(); }
    };
    const finished = draw(false);
    const running = draw(true);
    expect([finished.open, running.open]).toEqual([0, 1]);
    // The run line stops at the day before: it ends further left than when the last day is finished.
    expect(running.reach).toBeLessThan(finished.reach);
  });

  it('draws a historical partial amount as an open star with a coverage label', () => {
    const days = [
      { date: '2026-09-01', state: 'active' as const, value: 12, incomplete: true as const },
      { date: '2026-09-02', state: 'active' as const, value: 8 },
    ];
    const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents}
      model={{ encoding: 'amount', colourBy: 'intensity', days }} labels={{ ...labels, ...{ incomplete: 'Partial' } }}
      label="Sky of days" width={640} testID="sky" />);
    try {
      act(() => query(mount.container, 'sky-values-toggle')!.click());
      const table = query(mount.container, 'sky-values')!.textContent!;
      expect.soft(table).toContain('2026-09-01 · Partial');
      expect.soft(table).not.toContain('so far');
      expect([...mount.container.querySelectorAll('svg circle')].filter(node => node.getAttribute('fill') === paint.paper)).toHaveLength(1);
    } finally { mount.unmount(); }
  });

  it('fills attributed historical readings even when their cost is incomplete, keeping the running day open', () => {
    const days: UsageSkyModel['days'] = [
      { date: '2026-11-05', state: 'active', value: 12, incomplete: true, leader: { kind: 'agent', agentId: 'codex' } },
      { date: '2026-11-06', state: 'active', value: 8, incomplete: true, leader: { kind: 'agent', agentId: 'claude' } },
      { date: '2026-11-07', state: 'active', value: 3, incomplete: true, partial: true, leader: { kind: 'agent', agentId: 'codex' } },
    ];
    const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents}
      model={{ encoding: 'amount', colourBy: 'leadingAgent', days }} labels={{ ...labels, incomplete: 'Partial' }}
      label="Sky of days" width={640} testID="sky" />);
    try {
      const open = [...mount.container.querySelectorAll('svg circle')].filter(node => node.getAttribute('fill') === paint.paper).length;
      expect(open).toBe(1);
      act(() => query(mount.container, 'sky-values-toggle')!.click());
      const table = query(mount.container, 'sky-values')!.textContent!;
      expect(table).toContain('2026-11-05 · Partial');
      expect(table).toContain('Codex');
    } finally { mount.unmount(); }
  });

  it('keeps each drawing\'s gradients its own when two Skies share one page (wide and phone editions)', () => {
    const model: UsageSkyModel = { encoding: 'amount', colourBy: 'leadingAgent', days: [
      { date: '2026-09-01', state: 'active', value: 90, leader: { kind: 'agent', agentId: 'claude' } },
      { date: '2026-09-02', state: 'active', value: 40, leader: null },
    ] };
    const sky = (testID: string) => <UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents} model={model}
      labels={labels} label="Sky of days" width={640} testID={testID} />;
    const mount = mountThroughReactNativeWeb(<>{sky('sky-wide')}{sky('sky-phone')}</>);
    try {
      const ids = [...mount.container.querySelectorAll('[id]')].map((node) => node.id).filter((id) => id.startsWith('usage-sky-'));
      expect(ids.length).toBeGreaterThan(0);
      expect(new Set(ids).size).toBe(ids.length);
      // A fill must resolve inside its own drawing: a hidden edition must never own the other's paint.
      for (const svg of mount.container.querySelectorAll('svg')) {
        for (const node of svg.querySelectorAll('[fill^="url(#"]')) {
          const id = node.getAttribute('fill')!.slice(5, -1);
          expect(svg.querySelector(`[id="${id}"]`)).not.toBeNull();
        }
      }
    } finally { mount.unmount(); }
  });
  it('keeps a month that starts in the last days of the period inside the drawing (a phone sky ending on Nov 1)', () => {
    const start = Date.UTC(2026, 7, 4);
    const days = Array.from({ length: 90 }, (_, index) => ({
      date: new Date(start + index * 86_400_000).toISOString().slice(0, 10),
      state: 'active' as const, value: 30, leader: null,
    }));
    const model: UsageSkyModel = { encoding: 'amount', colourBy: 'leadingAgent', days };
    const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents} model={model}
      labels={labels} label="Sky of days" width={358} testID="sky-phone" />);
    try {
      const last = [...mount.container.querySelectorAll('svg text')].find((node) => node.textContent === '11');
      expect(last).toBeDefined();
      // A label that would start within a month label's width of the edge ends at the edge instead.
      expect(last!.getAttribute('text-anchor')).toBe('end');
    } finally { mount.unmount(); }
  });

  it('names a phone week by its first and last day, not by one month label (acceptance 1113 #11)', () => {
    const start = Date.UTC(2026, 10, 7);
    const days = Array.from({ length: 7 }, (_, index) => ({
      date: new Date(start + index * 86_400_000).toISOString().slice(0, 10),
      state: 'active' as const, value: 30 + index, leader: null,
    }));
    const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents}
      model={{ encoding: 'amount', colourBy: 'leadingAgent', days }} labels={labels} label="Sky of days" width={340} testID="sky-phone" />);
    try {
      const texts = [...mount.container.querySelectorAll('svg text')].map(node => node.textContent);
      expect(texts).toContain('2026-11-07');
      expect(texts).toContain('2026-11-13');
      expect(texts).not.toContain('11');
      const last = [...mount.container.querySelectorAll('svg text')].find(node => node.textContent === '2026-11-13');
      expect(last!.getAttribute('text-anchor')).toBe('end');
    } finally { mount.unmount(); }
  });
  it.each([0, 1])('keeps a phone streak label on day %s inside the plot at 324 px (acceptance 71 N5)', (day) => {
    const start = Date.UTC(2026, 10, 7);
    const days = Array.from({ length: 7 }, (_, index) => ({
      date: new Date(start + index * 86_400_000).toISOString().slice(0, 10),
      state: index === day ? 'active' as const : 'inactive' as const, value: index === day ? 40 : undefined, leader: null,
    }));
    const run = { startDate: days[day]!.date, endDate: days[day]!.date, days: 1 };
    const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents}
      model={{ encoding: 'amount', colourBy: 'leadingAgent', days, best: run }} labels={labels} label="Sky of days" width={324} testID="sky-phone" />);
    try {
      const label = [...mount.container.querySelectorAll('svg text')].find(node => node.textContent === '1-day streak');
      expect(label).toBeTruthy();
      const x = Number(label!.getAttribute('x'));
      const fontSize = resolveHappierTypeRoleStyle('meta', SURFACE_CONTEXT_THEME_FIXTURE, undefined).fontSize ?? 13;
      const extent = '1-day streak'.length * fontSize * HAPPIER_DATA_METRICS.averageCharacterEm;
      const left = label!.getAttribute('text-anchor') === 'end' ? x - extent : x;
      expect(left).toBeGreaterThanOrEqual(0);
    } finally { mount.unmount(); }
  });
  it('never overprints two phone streak labels on one line; the best keeps its words (acceptance 82 #2)', () => {
    const start = Date.UTC(2026, 10, 4);
    const days = Array.from({ length: 30 }, (_, index) => ({
      date: new Date(start + index * 86_400_000).toISOString().slice(0, 10),
      state: 'active' as const, value: 20 + (index % 5) * 10, leader: null,
    }));
    const best = { startDate: days[10]!.date, endDate: days[22]!.date, days: 13 };
    const current = { startDate: days[25]!.date, endDate: days[28]!.date, days: 4 };
    const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents}
      model={{ encoding: 'amount', colourBy: 'leadingAgent', days, best, current }}
      labels={{ ...labels, streakShort: (count, isBest) => `${count}-day streak${isBest ? ' · best' : ''}` }}
      label="Sky of days" width={358} testID="sky-phone" />);
    try {
      const fontSize = resolveHappierTypeRoleStyle('body', SURFACE_CONTEXT_THEME_FIXTURE, undefined).fontSize ?? 13;
      const extents = [...mount.container.querySelectorAll('svg text')].filter(node => /streak/.test(node.textContent ?? ''))
        .map(node => {
          const x = Number(node.getAttribute('x'));
          const width = (node.textContent ?? '').length * fontSize * HAPPIER_DATA_METRICS.averageCharacterEm;
          return { text: node.textContent, from: node.getAttribute('text-anchor') === 'end' ? x - width : x, width };
        });
      expect(extents.map(extent => extent.text)).toContain('13-day streak · best');
      for (const [index, a] of extents.entries())
        for (const b of extents.slice(index + 1))
          expect(a.from + a.width <= b.from || b.from + b.width <= a.from).toBe(true);
    } finally { mount.unmount(); }
  });
  it('keeps a phone week\'s top guide label clear below its streak bracket (acceptance 1113 #11)', () => {
    const start = Date.UTC(2026, 10, 7);
    const days = Array.from({ length: 7 }, (_, index) => ({
      date: new Date(start + index * 86_400_000).toISOString().slice(0, 10),
      state: 'active' as const, value: 30 + index, leader: null,
    }));
    const run = { startDate: days[0]!.date, endDate: days[6]!.date, days: 7 };
    const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents}
      model={{ encoding: 'amount', colourBy: 'leadingAgent', days, best: run, current: run }} labels={labels} label="Sky of days" width={340} testID="sky-phone" />);
    try {
      const top = [...mount.container.querySelectorAll('svg text')].filter(node => node.textContent === '36 min');
      expect(top.length).toBeGreaterThan(0);
      const bracket = [...mount.container.querySelectorAll('svg path')].map(node => node.getAttribute('d') ?? '')
        .map(d => /^M[\d.]+,([\d.]+)V([\d.]+)H/.exec(d)).find(Boolean);
      expect(bracket).toBeTruthy();
      const legsEnd = Number(bracket![1]);
      // The label's cap height (about 11 px above its baseline) must start below the bracket's legs.
      for (const node of top) expect(Number(node.getAttribute('y')) - 11).toBeGreaterThan(legsEnd);
    } finally { mount.unmount(); }
  });
  it('keeps the guide labels in the right-hand gutter on a phone, clear of the stars (acceptance 1121 #23)', () => {
    const start = Date.UTC(2026, 10, 7);
    const days = Array.from({ length: 7 }, (_, index) => ({
      date: new Date(start + index * 86_400_000).toISOString().slice(0, 10),
      state: 'active' as const, value: index === 0 ? 36 : 10 + index, leader: null,
    }));
    const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents}
      model={{ encoding: 'amount', colourBy: 'leadingAgent', days }} labels={labels} label="Sky of days" width={340} testID="sky-phone" />);
    try {
      const guides = [...mount.container.querySelectorAll('svg text')].filter(node => node.textContent === '36 min');
      expect(guides.length).toBeGreaterThan(0);
      for (const node of guides) {
        expect(node.getAttribute('text-anchor')).toBe('end');
        expect(Number(node.getAttribute('x'))).toBe(340);
      }
      const starsX = [...mount.container.querySelectorAll('svg circle')].map(node => Number(node.getAttribute('cx')));
      expect(Math.max(...starsX)).toBeLessThan(340 - 44);
    } finally { mount.unmount(); }
  });
  it('says each day exactly, keeps unknown apart from no activity, and names a tie by both Agents', () => {
    const model: UsageSkyModel = { encoding: 'amount', colourBy: 'leadingAgent', days: [
      { date: '2026-09-01', state: 'active', value: 90, leader: { kind: 'agent', agentId: 'claude' } },
      { date: '2026-09-02', state: 'active', value: 40, leader: { kind: 'tie', agentIds: ['claude', 'codex'] } },
      { date: '2026-09-03', state: 'inactive', value: 0 },
      { date: '2026-09-04', state: 'unknown' },
      { date: '2026-09-05', state: 'active', value: 10, leader: { kind: 'unknown' } },
    ] };
    const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents} model={model}
      labels={labels} label="Sky of days" width={640} testID="sky" />);
    try {
      const key = query(mount.container, 'sky-key')!.textContent;
      expect(key).toContain('Claude Code1');
      expect(key).toContain('Tie1');
      expect(key).toContain('Not attributed1');
      expect(key).toContain('No activity1');
      expect(key).toContain('Not recorded1');
      act(() => query(mount.container, 'sky-values-toggle')!.click());
      const values = query(mount.container, 'sky-values')!.textContent;
      expect(values).toContain('90 min');
      expect(values).toContain('Tie: Claude Code, Codex');
      // Unknown is not zero: the unrecorded day is never given an amount.
      expect(values).toContain('2026-09-04Not recorded');
      expect(values).not.toMatch(/2026-09-04\d/u);
    } finally { mount.unmount(); }
  });

  it('never shows a key for a class no day is in (design clarity 1203 #28)', () => {
    const model: UsageSkyModel = { encoding: 'amount', colourBy: 'leadingAgent', days: [
      { date: '2026-09-01', state: 'active', value: 90, leader: { kind: 'agent', agentId: 'claude' } },
      { date: '2026-09-02', state: 'active', value: 40, leader: { kind: 'agent', agentId: 'codex' } },
    ] };
    const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents} model={model}
      labels={labels} label="Sky of days" width={640} testID="sky" />);
    try {
      const key = query(mount.container, 'sky-key')!.textContent;
      expect(key).toContain('Claude Code1');
      expect(key).toContain('Codex1');
      for (const empty of ['Tie', 'Not attributed', 'No activity']) expect(key).not.toContain(empty);
    } finally { mount.unmount(); }
  });

  it('shows a busy day whose leader the owner could not name as not attributed, not as an unexplained gap', () => {
    const model: UsageSkyModel = { encoding: 'amount', colourBy: 'leadingAgent', days: [
      { date: '2026-09-01', state: 'active', value: 90, leader: null },
      { date: '2026-09-02', state: 'active', value: 40, leader: { kind: 'agent', agentId: 'codex' } },
    ] };
    const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={agents} model={model}
      labels={labels} label="Sky of days" width={640} testID="sky" />);
    try {
      expect(query(mount.container, 'sky-key')!.textContent).toContain('Not attributed1');
      act(() => query(mount.container, 'sky-values-toggle')!.click());
      expect(query(mount.container, 'sky-values')!.textContent).toContain('2026-09-0190 minNot attributed');
    } finally { mount.unmount(); }
  });

  it('draws an ordinal (public) model as levels only, never an amount', () => {
    const model: UsageSkyModel = { encoding: 'ordinal', colourBy: 'intensity', days: [
      { date: '2026-09-01', state: 'active', level: 4 }, { date: '2026-09-02', state: 'active', level: 1 }, { date: '2026-09-03', state: 'inactive' },
    ] };
    const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={[]} model={model}
      labels={labels} label="Sky of days" width={640} testID="sky" />);
    try {
      expect(mount.container.textContent).not.toMatch(/\d+ min/u);
      expect(query(mount.container, 'sky-key')!.textContent).toContain('Busiest1');
      act(() => query(mount.container, 'sky-values-toggle')!.click());
      expect(query(mount.container, 'sky-values')!.textContent).toContain('2026-09-01Busiest');
    } finally { mount.unmount(); }
  });
  it('keys the faint run lines and the 7-day band only when the sky draws them (82 #8: the caption no longer says them)', () => {
    const day = (index: number, lit: boolean) => ({ date: `2026-09-${String(index + 1).padStart(2, '0')}`,
      ...(lit ? { state: 'active' as const, value: 10 + index } : { state: 'inactive' as const, value: 0 }) });
    const sparse: UsageSkyModel = { encoding: 'amount', colourBy: 'intensity', days: Array.from({ length: 7 }, (_, index) => day(index, index % 3 === 0)) };
    const busy: UsageSkyModel = { encoding: 'amount', colourBy: 'intensity', days: Array.from({ length: 30 }, (_, index) => day(index, true)) };
    const key = (model: UsageSkyModel) => {
      const mount = mountThroughReactNativeWeb(<UsageSkyOfDays theme={SURFACE_CONTEXT_THEME_FIXTURE} paint={paint} agents={[]} model={model}
        labels={labels} label="Sky of days" width={640} testID="sky" />);
      try { return query(mount.container, 'sky-key')?.textContent ?? ''; } finally { mount.unmount(); }
    };
    const sparseKey = key(sparse);
    expect(sparseKey).not.toContain('Runs of 5+ days');
    expect(sparseKey).not.toContain('7-day average');
    const busyKey = key(busy);
    expect(busyKey).toContain('Runs of 5+ days');
    expect(busyKey).toContain('7-day average');
  });
});
