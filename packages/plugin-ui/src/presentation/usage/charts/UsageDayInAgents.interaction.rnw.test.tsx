import { act } from 'react';
import { expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import { UsageDayInAgents, type UsageDayLabels } from './UsageDayInAgents.js';

const paint = { accent: '#007aff', paper: '#fff', dark: false };
const labels: UsageDayLabels = {
  unknownAgent: 'Unknown', peakOnlyCaption: 'Peak', clock: hour => `${hour}:00`, duration: ms => `${ms} ms`,
  atOnce: 'At once', turns: 'Turns', agentTime: 'Agent time', peak: String, peakCount: String,
  peakLine: String, waiting: 'Waiting', caption: { lanes: 'Lanes', dial: 'Dial' },
  values: { show: 'Values', hide: 'Hide', unknownLabel: 'Unknown', agentColumn: 'Agent', agentTimeColumn: 'Agent time', spansColumn: 'Spans', formatSpan: (from, to) => `${from}–${to}` },
};

it('uses one geometry plot for Day Dial sectors and mounts one active datum', () => {
  const chart = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual) =>
    <button data-datum={datum.value} tabIndex={datum.keyboard === false ? -1 : 0} aria-hidden={datum.keyboard === false || undefined}>{visual}</button>}>
    <UsageDayInAgents theme={theme} paint={paint} width={480} label="Activity" testID="chart" style="dial" agents={[]}
      labels={labels} model={{ date: '2026-09-01', lanes: [], atOnce: [0, 3, 1, 4], peak: { count: 4, atHour: 21, byAgent: [] }, waitCount: 0 }} />
  </ChartInteractionProvider>);
  try {
    expect(chart.container.querySelectorAll('svg')).toHaveLength(1);
    expect(chart.container.querySelectorAll('[data-testid="chart.plot"]')).toHaveLength(1);
    expect(chart.container.querySelectorAll('[data-datum]')).toHaveLength(0);
    const plot = chart.container.querySelector<HTMLElement>('[data-testid="chart.plot"]')!;
    act(() => plot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 295.5, clientY: 75.5 })));
    expect(chart.container.querySelector('[data-datum="4"]')).not.toBeNull();
    expect(chart.container.querySelectorAll('[data-datum]')).toHaveLength(1);
  } finally { chart.unmount(); }
});
