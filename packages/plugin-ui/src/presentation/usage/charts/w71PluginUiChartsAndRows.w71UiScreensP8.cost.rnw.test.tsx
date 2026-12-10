import { afterEach, describe, expect, it, vi } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import { StackedSeriesChart } from '../../data/StackedSeriesChart.js';
import { HappierDataRows, HappierDataTable } from '../../data/DataRows.js';
import { UsageConstellation, UsageScore, UsageShipped } from './UsageAgentsCharts.js';
import { UsageRunLength, UsageSteeringTide } from './UsageWorkCharts.js';

const paint = { accent: '#007aff', paper: '#ffffff', dark: false };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('W71 Plugin-UI Usage Charts, StackedSeriesChart & DataRows Cost Contracts', () => {
  it('UsageConstellation eliminates O(N*A) agents.find, O(N) nodes.find per edge, and O(E^2) edges.some scans', () => {
    const agents = Array.from({ length: 16 }, (_, i) => ({
      id: `agent-${i}`,
      name: `Agent ${i}`,
      shortName: `A${i}`,
      color: `#${String((i * 19 + 32) % 256).padStart(2, '0')}5588`,
    }));
    const nodes = agents.slice(0, 12).map((agent, i) => ({
      agentId: agent.id,
      share: (12 - i) / 78,
    }));
    const edges = Array.from({ length: 36 }, (_, i) => ({
      from: `agent-${i % 12}`,
      to: `agent-${(i * 5 + 1) % 12}`,
      kind: (['session', 'run', 'native'] as const)[i % 3]!,
      count: i + 1,
    }));

    const origFind = Array.prototype.find;
    const origSome = Array.prototype.some;
    let agentOrNodeFinds = 0;
    let edgeSomeCalls = 0;
    vi.spyOn(Array.prototype, 'find').mockImplementation(function (this: unknown[], predicate: unknown, thisArg?: unknown) {
      if (this === agents || this === nodes) agentOrNodeFinds += 1;
      return origFind.call(this, predicate as never, thisArg);
    });
    vi.spyOn(Array.prototype, 'some').mockImplementation(function (this: unknown[], predicate: unknown, thisArg?: unknown) {
      const fnStr = String(predicate);
      if (fnStr.includes('edge.from') || fnStr.includes('edge.to')) edgeSomeCalls += 1;
      return origSome.call(this, predicate as never, thisArg);
    });

    const mounted = mountThroughReactNativeWeb(
      <ChartInteractionProvider renderDatum={(_datum, visual) => <>{visual}</>}>
        <UsageConstellation
          theme={theme}
          paint={paint}
          agents={agents}
          width={680}
          label="Collaboration"
          testID="constellation"
          model={{ nodes, edges, unknownStarts: 0 }}
          labels={{
            kinds: { session: 'Session', run: 'Run', native: 'Native' },
            arrowNote: 'Directed',
            unknownStarts: (n) => `${n} unknown`,
            nodesOnly: 'None',
            unknownAgent: 'Unknown',
            unknownLabel: 'Unknown',
            values: {
              show: 'Values',
              hide: 'Hide',
              agentColumn: 'Agent',
              shareColumn: 'Share',
              kindColumn: 'Kind',
              countColumn: 'Count',
            },
          }}
        />
      </ChartInteractionProvider>,
    );
    try {
      expect(agentOrNodeFinds).toBe(0);
      expect(edgeSomeCalls).toBe(0);
    } finally {
      mounted.unmount();
    }
  });

  it('UsageScore & UsageShipped index agents once instead of scanning agents.find per row/spine', () => {
    const agents = Array.from({ length: 16 }, (_, i) => ({
      id: `agent-${i}`,
      name: `Agent ${i}`,
      shortName: `A${i}`,
      color: `#${String((i * 17 + 16) % 256).padStart(2, '0')}6699`,
    }));
    const scoreRows = agents.map((agent) => ({
      agentId: agent.id,
      hours: Array.from({ length: 7 }, () => Array.from({ length: 24 }, (_, h) => (h % 4 === 0 ? 25 : null))),
    }));
    const weeks = Array.from({ length: 12 }, (_, w) => ({
      start: `2026-01-${String(w + 1).padStart(2, '0')}`,
      spines: Array.from({ length: 10 }, (_, j) => `agent-${(w + j) % 16}`),
    }));

    const origFind = Array.prototype.find;
    let agentFinds = 0;
    vi.spyOn(Array.prototype, 'find').mockImplementation(function (this: unknown[], predicate: unknown, thisArg?: unknown) {
      if (this === agents) agentFinds += 1;
      return origFind.call(this, predicate as never, thisArg);
    });

    const m1 = mountThroughReactNativeWeb(
      <ChartInteractionProvider renderDatum={(_datum, visual) => <>{visual}</>}>
        <UsageScore
          theme={theme}
          paint={paint}
          agents={agents}
          width={680}
          label="Score"
          testID="score"
          model={{ weekStart: '2026-01-05', encoding: 'minutes', rows: scoreRows }}
          labels={{
            day: (d) => `D${d}`,
            clock: (h) => `${h}:00`,
            key: { light: 'Light', medium: 'Medium', strong: 'Strong', presence: 'Busy', presenceNote: 'Busy' },
            unknownAgent: 'Unknown',
            other: 'Other',
            values: { show: 'Values', hide: 'Hide', agentColumn: 'Agent', dayColumn: 'Day', hoursColumn: 'Hours', formatHours: () => '1h' },
          }}
        />
      </ChartInteractionProvider>,
    );
    const m2 = mountThroughReactNativeWeb(
      <ChartInteractionProvider renderDatum={(_datum, visual) => <>{visual}</>}>
        <UsageShipped
          theme={theme}
          paint={paint}
          agents={agents}
          width={680}
          label="Shipped"
          testID="shipped"
          model={{ mode: 'weeks', weeks, undated: 2, total: 122 }}
          labels={{
            week: (s) => s,
            noDate: 'Undated',
            countLine: (n) => `${n}`,
            mixed: 'Mixed',
            noMergeDate: 'No date',
            colourBy: 'agent',
            values: { show: 'Values', hide: 'Hide', weekColumn: 'Week', countColumn: 'Count' },
          }}
        />
      </ChartInteractionProvider>,
    );
    try {
      expect(agentFinds).toBe(0);
    } finally {
      m1.unmount();
      m2.unmount();
    }
  });

  it('UsageSteeringTide & UsageRunLength avoid O(N^2) rows.includes and O(N*A) agents.find', () => {
    const agents = Array.from({ length: 20 }, (_, i) => ({
      id: `agent-${i}`,
      name: `Agent ${i}`,
      shortName: `A${i}`,
      color: `#${String((i * 13 + 20) % 256).padStart(2, '0')}44aa`,
    }));
    const tideRows = agents.map((agent, i) => ({
      agentId: agent.id,
      steersByHour: Array.from({ length: 24 }, (_, h) => (i < 10 && h % 3 === 0 ? 2 : 0)),
      phoneAnswersByHour: Array.from({ length: 24 }, () => 0),
      steers: i < 10 ? 16 : 0,
      busyMs: 3_600_000,
      perBusyHour: i < 10 ? 4 : 0,
      phoneAnswers: 0,
    }));
    const runRows = agents.map((agent, i) => ({
      agentId: agent.id,
      samples: 50,
      medianMs: 10_000 + i * 1_000,
      p90Ms: 60_000 + i * 2_000,
      durationsMs: Array.from({ length: 40 }, (_, j) => 5_000 + j * 1_000),
    }));

    const origFind = Array.prototype.find;
    const origIncludes = Array.prototype.includes;
    let agentFinds = 0;
    let rowIncludes = 0;
    vi.spyOn(Array.prototype, 'find').mockImplementation(function (this: unknown[], predicate: unknown, thisArg?: unknown) {
      if (this === agents) agentFinds += 1;
      return origFind.call(this, predicate as never, thisArg);
    });
    vi.spyOn(Array.prototype, 'includes').mockImplementation(function (this: unknown[], search: unknown, fromIndex?: number) {
      if (this.length === 10 && typeof search === 'object' && search !== null && 'steersByHour' in search) rowIncludes += 1;
      return origIncludes.call(this, search, fromIndex);
    });

    const m1 = mountThroughReactNativeWeb(
      <ChartInteractionProvider renderDatum={(_datum, visual) => <>{visual}</>}>
        <UsageSteeringTide
          theme={theme}
          paint={paint}
          agents={agents}
          width={800}
          label="Steering"
          testID="tide"
          model={{ night: { fromHour: 22, toHour: 6 }, rows: tideRows }}
          labels={{
            clock: (h) => `${h}:00`,
            unknownAgent: 'Unknown',
            perBusyHourHeader: 'Rate',
            fromPhoneHeader: 'Phone',
            perBusyHourUnit: '/h',
            answers: 'answers',
            rate: (v) => `${v ?? 0}`,
            detail: (s) => `${s ?? 0}`,
            count: (v) => `${v ?? 0}`,
            caption: 'Steers',
            unsteered: (names) => names.join(', '),
            values: { show: 'Values', hide: 'Hide', agentColumn: 'Agent', steersColumn: 'Steers' },
          }}
        />
      </ChartInteractionProvider>,
    );
    const m2 = mountThroughReactNativeWeb(
      <ChartInteractionProvider renderDatum={(_datum, visual) => <>{visual}</>}>
        <UsageRunLength
          theme={theme}
          paint={paint}
          agents={agents}
          width={680}
          label="Run length"
          testID="runlen"
          model={{ rows: runRows, openCount: 0, croppedCount: 0 }}
          labels={{
            duration: (ms) => `${Math.round(ms / 1000)}s`,
            unknownAgent: 'Unknown',
            detail: (p90, n) => `${p90}/${n}`,
            ticks: { minute: '1m', tenMinutes: '10m', hour: '1h', fourHours: '4h' },
            caption: 'Turns',
            values: { show: 'Values', hide: 'Hide', agentColumn: 'Agent', medianColumn: 'Med', p90Column: 'P90', samplesColumn: 'N', formatCount: String },
          }}
        />
      </ChartInteractionProvider>,
    );
    try {
      expect(agentFinds).toBe(0);
      expect(rowIncludes).toBe(0);
    } finally {
      m1.unmount();
      m2.unmount();
    }
  });

  it('StackedSeriesChart avoids O(S^2) legend slice, O(M*B) mark slice/reverse, and O(R*B) barRange scans', () => {
    const series = Array.from({ length: 16 }, (_, s) => ({
      id: `s-${s}`,
      label: `Series ${s}`,
      points: Array.from({ length: 48 }, (_, b) => ({ id: `b-${b}`, x: `B${b}`, y: (s + 1) * 5 + (b % 7) })),
    }));
    const marks = Array.from({ length: 12 }, (_, m) => ({
      seriesId: `s-${m}`,
      bucketId: `b-${40 + (m % 8)}`,
      label: `M${m}`,
    }));

    const origSlice = Array.prototype.slice;
    const origReverse = Array.prototype.reverse;
    let sliceCalls = 0;
    let reverseCalls = 0;
    vi.spyOn(Array.prototype, 'slice').mockImplementation(function (this: unknown[], start?: number, end?: number) {
      if (this === series || this.length === 48) sliceCalls += 1;
      return origSlice.call(this, start, end);
    });
    vi.spyOn(Array.prototype, 'reverse').mockImplementation(function (this: unknown[]) {
      reverseCalls += 1;
      return origReverse.call(this);
    });

    const mounted = mountThroughReactNativeWeb(
      <StackedSeriesChart
        theme={theme}
        label="Metrics"
        testID="stacked"
        width={640}
        viewportHeight={200}
        variant="line"
        size="full"
        showLegend
        reducedMotion
        series={series}
        marks={marks}
      />,
    );
    try {
      expect(sliceCalls).toBeLessThanOrEqual(4);
      expect(reverseCalls).toBe(0);
    } finally {
      mounted.unmount();
    }
  });

  it('HappierDataRows & HappierDataTable hoist per-row column filters and avoid per-column row filter allocations', () => {
    const columns = [
      { label: 'Name' },
      { label: 'Count', proportion: true },
      { label: 'Cost' },
      { label: 'Latency' },
      { label: 'Share' },
      { label: 'Updated', trailing: true },
    ];
    const rows = Array.from({ length: 60 }, (_, i) => [`Row ${i}`, i * 10 + 5, `$${i}.00`, `${i}ms`, `${i}%`, '1m']);

    const origFilter = Array.prototype.filter;
    let colOrRowFilters = 0;
    vi.spyOn(Array.prototype, 'filter').mockImplementation(function (this: unknown[], predicate: unknown, thisArg?: unknown) {
      if (this.length === columns.length || this.length === rows.length) colOrRowFilters += 1;
      return origFilter.call(this, predicate as never, thisArg);
    });

    const m1 = mountThroughReactNativeWeb(
      <HappierDataRows theme={theme} label="Rows" testID="data-rows" columns={columns} rows={rows} />,
    );
    const m2 = mountThroughReactNativeWeb(
      <HappierDataTable theme={theme} label="Table" testID="data-table" columns={columns} rows={rows} />,
    );
    try {
      expect(colOrRowFilters).toBeLessThanOrEqual(6);
    } finally {
      m1.unmount();
      m2.unmount();
    }
  });
});
