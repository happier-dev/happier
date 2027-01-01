import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import { UsageScore } from './UsageAgentsCharts.js';

const agents = [
  { id: 'claude', name: 'Claude Code', color: '#eb6834' },
  { id: 'codex', name: 'Codex', color: '#2a78d6' },
];
const hours = Array.from({ length: 24 }, () => 30);
const labels = {
  day: (day: number) => `Wed ${day + 11}`,
  clock: String,
  unknownAgent: 'Unknown',
  key: { light: 'Light', medium: 'Medium', strong: 'Strong', presence: 'Present', presenceNote: '' },
  values: { show: 'Values', hide: 'Hide', agentColumn: 'Agent', dayColumn: 'Day', hoursColumn: 'Hours', formatHours: (value: readonly (number | null)[]) => value.join(', ') },
};

describe('Score on a phone', () => {
  it('mounts one plot SVG for a 90-day Score', () => {
    const days = Array.from({ length: 90 }, () => hours);
    const chart = mountThroughReactNativeWeb(
      <UsageScore theme={theme} paint={{ accent: '#007aff', paper: '#fff', dark: false }} agents={agents} width={360} label="Score" testID="chart"
        model={{ weekStart: '2026-11-09', dayCount: days.length, encoding: 'minutes', rows: [{ agentId: 'codex', hours: days }] }}
        labels={labels} />,
    );
    try {
      expect(chart.container.querySelectorAll('svg[width="360"] circle')).toHaveLength(days.length * hours.length);
      expect(chart.container.querySelectorAll('svg[width="360"]')).toHaveLength(1);
    } finally {
      chart.unmount();
    }
  });

  it('is a weekday × hour grid: each day named in a left gutter that no hour mark draws under (lab u3ens-P, native N5)', () => {
    const chart = mountThroughReactNativeWeb(
      <UsageScore theme={theme} paint={{ accent: '#007aff', paper: '#fff', dark: false }} agents={agents} width={360} label="Score" testID="chart"
        model={{ weekStart: '2026-11-09', encoding: 'minutes', rows: [{ agentId: 'codex', hours: [hours, hours] }, { agentId: 'claude', hours: [hours] }] }}
        labels={labels} />,
    );
    try {
      const days = [...chart.container.querySelectorAll('svg[width="360"] > g')].filter((band) => band.querySelector('circle'));
      expect(days.length).toBe(2);
      for (const day of days) {
        const label = [...day.querySelectorAll('text')].find((text) => text.textContent?.startsWith('Wed'));
        expect(label).toBeDefined();
        const size = Number(label!.getAttribute('font-size'));
        const ticks = [...day.querySelectorAll('circle')];
        const left = Math.min(...ticks.map((tick) => Number(tick.getAttribute('cx')) - Number(tick.getAttribute('r'))));
        // The name sits beside its day's rows, and the gutter is at least as wide as the name.
        expect(left).toBeGreaterThanOrEqual(Number(label!.getAttribute('x')) + label!.textContent!.length * size * 0.6);
        const top = Math.min(...ticks.map((tick) => Number(tick.getAttribute('cy')) - Number(tick.getAttribute('r'))));
        expect(top).toBeLessThan(Number(label!.getAttribute('y')));
      }
      // The clock axis starts where the hours start, not under the gutter.
      const axis = [...chart.container.querySelectorAll('svg text')].find((text) => text.textContent === '0')!;
      const [first, second] = [...new Set([...days[0]!.querySelectorAll('circle')].map((tick) => Number(tick.getAttribute('cx'))))].sort((a, b) => a - b);
      expect(Number(axis.getAttribute('x'))).toBeCloseTo(first! - (second! - first!) / 2, 0);
    } finally {
      chart.unmount();
    }
  });

  // Hour 0 unread, hour 1 idle, hour 2 a light 10 min, hour 3 a strong 50 min.
  const read = [null, 0, 10, 50, ...Array.from({ length: 20 }, () => 0)];
  const mountPhone = (encoding: 'minutes' | 'presence') => mountThroughReactNativeWeb(
    <ChartInteractionProvider renderDatum={(_datum, visual, testID) => <button data-testid={testID}>{visual}</button>}>
      <UsageScore theme={theme} paint={{ accent: '#007aff', paper: '#fff', dark: false }} agents={agents} width={360} label="Score" testID="chart"
        model={{ weekStart: '2026-11-09', dayCount: 1, encoding, rows: [{ agentId: 'codex', hours: [read] }] }} labels={labels} />
    </ChartInteractionProvider>,
  );
  const dotAt = (chart: ReturnType<typeof mountPhone>, hour: number) => {
    const dots = [...chart.container.querySelectorAll('svg[width="360"] circle')].sort((a, b) => Number(a.getAttribute('cx')) - Number(b.getAttribute('cx')));
    // Every hour of the day keeps its dot (lab u3ens-P).
    expect(dots).toHaveLength(24);
    const dot = dots[hour]!;
    return { fill: dot.getAttribute('fill'), size: Number(dot.getAttribute('r')), strength: Number(dot.getAttribute('fill-opacity') ?? 1) };
  };

  it('draws an idle hour as a pale dot, and an unread hour paler still', () => {
    const chart = mountPhone('minutes');
    try {
      expect(dotAt(chart, 1).size).toBe(dotAt(chart, 2).size);
      expect(dotAt(chart, 1).fill).not.toBe(dotAt(chart, 2).fill);
      expect(dotAt(chart, 0).fill).toBe(dotAt(chart, 1).fill);
      expect(dotAt(chart, 0).strength).toBeLessThan(dotAt(chart, 1).strength);
      expect(dotAt(chart, 3).strength).toBeGreaterThan(dotAt(chart, 2).strength);
    } finally {
      chart.unmount();
    }
  });

  it('draws every busy hour alike under presence, keyed by one item, with idle hours not interactive', () => {
    const chart = mountPhone('presence');
    try {
      expect(dotAt(chart, 2)).toEqual(dotAt(chart, 3));
      expect(dotAt(chart, 1).fill).not.toBe(dotAt(chart, 2).fill);
      const text = chart.container.textContent ?? '';
      expect(text).toContain('Present');
      expect(text).not.toContain('Light');
      const plot = chart.container.querySelector('[data-testid="chart.plot"]')!;
      const ticks = [...chart.container.querySelectorAll('svg[width="360"] circle')];
      const moveToHour = (hour: number) => {
        const tick = ticks[hour]!;
        const clientX = Number(tick.getAttribute('cx'));
        act(() => plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX, clientY: 3 })));
        return chart.container.querySelector(`[data-testid="chart.hour.0.0.${hour}"]`);
      };
      expect(moveToHour(0)).toBeNull();
      expect(moveToHour(1)).toBeNull();
      expect(moveToHour(2)).not.toBeNull();
      expect(moveToHour(3)).not.toBeNull();
      expect(chart.container.querySelector('[data-testid="chart.hour.0.0.2"]')).toBeNull();
    } finally {
      chart.unmount();
    }
  });
});
