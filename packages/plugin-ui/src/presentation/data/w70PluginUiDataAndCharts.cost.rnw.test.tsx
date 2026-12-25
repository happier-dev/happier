import { afterEach, describe, expect, it, vi } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { countPackageArrayCalls, mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import {
  IntervalTimeline,
  selectIntervalTrackRun,
  type IntervalTimelineInterval,
} from './IntervalTimeline.js';
import { UsageSkyOfDays, type UsageSkyLabels } from '../usage/charts/UsageSkyOfDays.js';
import { UsageDayInAgents, type UsageDayLabels } from '../usage/charts/UsageDayInAgents.js';

const paint = { accent: '#007aff', paper: '#ffffff', dark: false };

const skyLabels: UsageSkyLabels = {
  formatValue: (value) => `${value} min`,
  month: (date) => date.slice(5, 7),
  day: (date) => date,
  levels: { quiet: 'Quiet', steady: 'Steady', busy: 'Busy', busiest: 'Busiest' },
  streakBestOngoing: (days) => `${days}-day streak`,
  streakBest: (days) => `Best ${days}`,
  streakNow: (days) => `Now ${days}`,
  streakShort: (days) => `${days}-day streak`,
  key: {
    tie: 'Tie',
    notAttributed: 'Not attributed',
    noActivity: 'No activity',
    notRecorded: 'Not recorded',
    quieter: 'Quieter',
    busier: 'Busier',
    runs: 'Runs of 5+ days',
    average: '7-day average',
  },
  caption: 'How to read it',
  values: {
    show: 'Exact values',
    hide: 'Hide values',
    dateColumn: 'Day',
    valueColumn: 'Busy time',
    leaderColumn: 'Led by',
    noActivity: 'No activity',
    notRecorded: 'Not recorded',
    tie: 'Tie',
    notAttributed: 'Not attributed',
  },
};

const dayLabels: UsageDayLabels = {
  unknownAgent: 'Unknown',
  peakOnlyCaption: 'Peak',
  clock: (hour) => `${hour}:00`,
  duration: (ms) => `${ms} ms`,
  atOnce: 'At once',
  turns: 'Turns',
  agentTime: 'Agent time',
  peak: String,
  peakCount: String,
  peakLine: String,
  waiting: 'Waiting',
  caption: { lanes: 'Lanes', dial: 'Dial' },
  values: {
    show: 'Values',
    hide: 'Hide',
    unknownLabel: 'Unknown',
    agentColumn: 'Agent',
    agentTimeColumn: 'Agent time',
    spansColumn: 'Spans',
    formatSpan: (from, to) => `${from}-${to}`,
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('W70 Plugin-UI Data & Usage Charts Cost Contracts', () => {
  it('selectIntervalTrackRun picks nearest run on drag without allocating and sorting trackStops', () => {
    const track: IntervalTimelineInterval[] = Array.from({ length: 200 }, (_, i) => ({
      id: `run-${i}`,
      label: `Run ${i}`,
      lane: 'machine-a',
      start: i * 10,
      end: i * 10 + 6,
      pattern: i % 5 === 0 ? 'hatched' : 'solid',
    }));
    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    const filterSpy = vi.spyOn(Array.prototype, 'filter');

    const picked = selectIntervalTrackRun(track, { start: 0, end: 2000 }, 0.502);
    expect(picked).toBe('run-101');
    expect(sortSpy).toHaveBeenCalledTimes(0);
    expect(filterSpy).toHaveBeenCalledTimes(0);
  });

  it('IntervalTimeline packIntervalLanes partitions hatched waits without per-track sort calls', () => {
    const intervals: IntervalTimelineInterval[] = Array.from({ length: 80 }, (_, i) => ({
      id: `seg-${i}`,
      label: `Seg ${i}`,
      lane: `lane-${i % 8}`,
      track: `run-${i % 16}`,
      start: i * 10,
      end: i * 10 + 5,
      pattern: i % 3 === 0 ? 'hatched' : 'solid',
    }));
    const origSort = Array.prototype.sort;
    let hatchSortCalls = 0;
    vi.spyOn(Array.prototype, 'sort').mockImplementation(function (this: unknown[], compareFn?: (a: unknown, b: unknown) => number) {
      if (compareFn && String(compareFn).includes('hatched')) {
        hatchSortCalls += 1;
      }
      return origSort.call(this, compareFn as never);
    });
    const mounted = mountThroughReactNativeWeb(
      <IntervalTimeline
        theme={theme}
        label="Runs"
        layout="lanes"
        size="full"
        geometry={{ width: 640, height: 320 }}
        domain={{ start: 0, end: 1000 }}
        intervals={intervals}
      />,
    );
    expect(hatchSortCalls).toBe(0);
    mounted.unmount();
  });

  it('UsageSkyOfDays avoids per-day slice allocations and repeated findIndex scans', () => {
    const start = Date.UTC(2026, 0, 1);
    const days = Array.from({ length: 120 }, (_, i) => {
      const date = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
      const lit = i % 11 !== 10;
      return {
        date,
        state: lit ? ('active' as const) : ('quiet' as const),
        value: lit ? 10 + (i % 50) : 0,
        leader: lit ? 'claude' : null,
      };
    });
    const sliceCalls = countPackageArrayCalls('slice');
    const findIndexCalls = countPackageArrayCalls('findIndex');

    const mounted = mountThroughReactNativeWeb(
      <UsageSkyOfDays
        theme={theme}
        paint={paint}
        width={640}
        label="Sky of days"
        agents={[{ id: 'claude', name: 'Claude', color: '#eb6834' }]}
        model={{
          encoding: 'amount',
          colourBy: 'intensity',
          days,
          best: { startDate: days[11]!.date, endDate: days[20]!.date, days: 10 },
          current: { startDate: days[110]!.date, endDate: days[119]!.date, days: 10 },
        }}
        labels={skyLabels}
      />,
    );
    // Old code slices positions 120 times (once per day) and runs findIndex up to 6x per run.
    findIndexCalls.restore();
    sliceCalls.restore();
    expect(sliceCalls.count()).toBeLessThan(20);
    expect(findIndexCalls.count()).toBeLessThan(5);
    mounted.unmount();
  });

  it('UsageDayInAgents indexes agent colors once instead of calling agents.find per span', () => {
    const agents = Array.from({ length: 12 }, (_, i) => ({
      id: `agent-${i}`,
      name: `Agent ${i}`,
      color: `#${String(i + 1).padStart(6, '4')}`,
    }));
    const lanes = agents.map((agent, idx) => ({
      agentId: agent.id,
      agentTimeMs: 3_600_000,
      spans: Array.from({ length: 15 }, (_, s) => ({
        fromHour: (s * 1.4 + idx * 0.05) % 23,
        toHour: ((s * 1.4 + idx * 0.05) % 23) + 0.5,
        waits: [] as readonly (readonly [number, number])[],
      })),
    }));
    const findSpy = vi.spyOn(Array.prototype, 'find');
    const mounted = mountThroughReactNativeWeb(
      <UsageDayInAgents
        theme={theme}
        paint={paint}
        width={640}
        label="Day in agents"
        style="lanes"
        agents={agents}
        labels={dayLabels}
        model={{
          date: '2026-09-01',
          lanes,
          atOnce: Array.from({ length: 48 }, (_, i) => i % 4),
          peak: { count: 3, atHour: 14, byAgent: [{ agentId: 'agent-0', count: 2 }] },
          waitCount: 0,
        }}
      />,
    );
    const agentColorFinds = findSpy.mock.calls.filter(
      (call) => typeof call[0] === 'function' && String(call[0]).includes('agent'),
    );
    expect(agentColorFinds.length).toBeLessThan(10);
    mounted.unmount();
  });
});
