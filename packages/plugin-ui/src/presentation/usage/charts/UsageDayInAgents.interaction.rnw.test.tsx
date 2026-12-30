import { act } from 'react';
import { expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import { UsageDayInAgents, type UsageDayLabels, type UsageDayModel } from './UsageDayInAgents.js';

const paint = { accent: '#007aff', paper: '#fff', dark: false };
const labels: UsageDayLabels = {
  unknownAgent: 'Unknown', peakOnlyCaption: 'Peak', clock: hour => `${hour}:00`, duration: ms => `${ms} ms`,
  atOnce: 'At once', turns: 'Turns', agentTime: 'Agent time', peak: String, peakCount: count => `${count} at once`,
  peakLine: String, waiting: 'Waiting', caption: { lanes: 'Lanes', dial: 'Dial' },
  values: { show: 'Values', hide: 'Hide', unknownLabel: 'Unknown', agentColumn: 'Agent', agentTimeColumn: 'Agent time', spansColumn: 'Spans', formatSpan: (from, to) => `${from}–${to}` },
};

function mountDial(model: UsageDayModel) {
  return mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual) =>
    <button data-datum={datum.value} tabIndex={datum.keyboard === false ? -1 : 0} aria-hidden={datum.keyboard === false || undefined}>{visual}</button>}>
    <UsageDayInAgents theme={theme} paint={paint} width={480} label="Activity" testID="chart" style="dial" agents={[]}
      labels={labels} model={model} />
  </ChartInteractionProvider>);
}

function scaleRings(container: HTMLElement) {
  return [...container.querySelectorAll('svg circle[fill="none"][stroke-width="1"]')].map(circle => ({
    label: circle.parentElement?.querySelector('text')?.textContent,
    radius: Number(circle.getAttribute('r')),
  }));
}

it('uses one geometry plot and keeps the 2, 4, 6 scale for a four-turn peak', () => {
  const chart = mountDial({ date: '2026-09-01', lanes: [], atOnce: [0, 3, 1, 4],
    peak: { count: 4, atHour: 21, byAgent: [] }, waitCount: 0 });
  try {
    expect(chart.container.querySelectorAll('svg')).toHaveLength(1);
    expect(scaleRings(chart.container).map(ring => ring.label)).toEqual(['2', '4', '6']);
    expect(chart.container.querySelectorAll('[data-testid="chart.plot"]')).toHaveLength(1);
    expect(chart.container.querySelectorAll('[data-datum]')).toHaveLength(0);
    const plot = chart.container.querySelector<HTMLElement>('[data-testid="chart.plot"]')!;
    act(() => plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 295.5, clientY: 75.5 })));
    expect(chart.container.querySelector('[data-datum="4"]')).not.toBeNull();
    expect(chart.container.querySelectorAll('[data-datum]')).toHaveLength(1);
  } finally { chart.unmount(); }
});

it('draws six and nine simultaneous turns at different radii and identifies the nine-turn peak', () => {
  const chart = mountDial({
    date: '2026-09-01',
    lanes: [{
      agentId: 'codex',
      spans: Array.from({ length: 9 }, (_, index) => ({ fromHour: index < 6 ? 6 : 9, toHour: 10, waits: [] })),
      agentTimeMs: 27 * 3_600_000,
    }],
    atOnce: Array.from({ length: 96 }, (_, bin) => bin >= 24 && bin < 40 ? (bin < 36 ? 6 : 9) : 0),
    peak: { count: 9, atHour: 9, byAgent: [{ agentId: 'codex', count: 9 }] },
    waitCount: 0,
  });
  try {
    expect(chart.container.textContent).toContain('9 at once');
    const dial = chart.container.querySelector<SVGGElement>('svg g[transform^="translate"]')!;
    const path = dial.querySelector('path[stroke-linejoin="round"]')!.getAttribute('d')!;
    const points = [...path.matchAll(/(?:M|L)([-.\d]+),([-.\d]+)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
    const sixTurns = points[30]!;
    const nineTurns = points[38]!;
    const peak = dial.querySelector('circle[r="3.2"]')!;
    const peakPoint = { x: Number(peak.getAttribute('cx')), y: Number(peak.getAttribute('cy')) };
    const center = Number(chart.container.querySelector('svg')!.getAttribute('height')) / 2;
    const radius = (point: { x: number; y: number }) => Math.hypot(point.x - center, point.y - center);

    expect(radius(nineTurns) - radius(sixTurns)).toBeGreaterThan(1);
    const rings = scaleRings(chart.container);
    expect(rings.map(ring => ring.label)).toEqual(['3', '6', '9']);
    expect(radius(sixTurns)).toBeCloseTo(rings[1]!.radius, 0);
    expect(radius(nineTurns)).toBeCloseTo(rings[2]!.radius, 0);
    expect(radius(peakPoint)).toBeCloseTo(rings[2]!.radius, 0);

    const plot = chart.container.querySelector<HTMLElement>('[data-testid="chart.plot"]')!;
    const offset = Number(dial.getAttribute('transform')!.match(/^translate\(([-.\d]+),/)![1]);
    act(() => plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: offset + sixTurns.x, clientY: sixTurns.y })));
    expect(chart.container.querySelector('[data-datum="6"]')).not.toBeNull();
    act(() => plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: offset + peakPoint.x, clientY: peakPoint.y })));
    expect(chart.container.querySelector('[data-datum="9"]')).not.toBeNull();
  } finally { chart.unmount(); }
});
