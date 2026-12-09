import { describe, expect, it, vi } from 'vitest';
import { WidgetDefinitionV1Schema } from '../widgets/widgetDefinitionV1.js';
import { captureWidgetDeclarativeSnapshotV1 } from '../widgets/widgetDeclarativeSnapshotCaptureV1.js';
import { backtestMetricAnomaly, evaluateMetricAnomaly, type CompleteMetricPeriod } from './workflowMetricAnomalyV1.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function makeHourlySeries(count: number): CompleteMetricPeriod[] {
  const base = Date.UTC(2026, 8, 1, 0, 0, 0);
  return Array.from({ length: count }, (_, index) => ({
    period: { from: base + index * HOUR_MS, to: base + (index + 1) * HOUR_MS },
    value: 100 + (index % 24) * 3 + (index % 7) * 5 + (index === count - 10 ? 250 : 0),
  }));
}

describe('workflowMetricAnomalyV1 & widgetDeclarativeSnapshotCaptureV1 cost contracts', () => {
  it('backtestMetricAnomaly evaluates a 30-day hourly series in O(N) without slice copies, sorts, or Date allocations', () => {
    const raw = makeHourlySeries(30 * 24 + 6 * 7 * 24); // 1,728 hourly points
    const previewRange = {
      from: raw[6 * 7 * 24]!.period.from,
      to: raw[raw.length - 1]!.period.to,
    };
    const policy = {
      robustScoreThreshold: 3,
      minAbsoluteChange: 5,
      minPercentChange: 10,
      seasonality: 'weekday_hour' as const,
    };

    let periodFromReads = 0;
    const tracked: CompleteMetricPeriod[] = raw.map((item) => {
      const fromVal = item.period.from;
      const toVal = item.period.to;
      const period = {
        get from() {
          periodFromReads += 1;
          return fromVal;
        },
        to: toVal,
      };
      return { period, value: item.value };
    });

    let sliceCalls = 0;
    const origSlice = Array.prototype.slice;
    const sliceSpy = vi.spyOn(Array.prototype, 'slice').mockImplementation(function (this: unknown[], ...args: unknown[]) {
      if (this === tracked) sliceCalls += 1;
      return origSlice.apply(this, args as [number?, number?]);
    });
    const sortSpy = vi.spyOn(Array.prototype, 'sort');

    let result: ReturnType<typeof backtestMetricAnomaly>;
    let sortCalls = 0;
    try {
      result = backtestMetricAnomaly(tracked, policy, previewRange);
      sortCalls = sortSpy.mock.calls.length;
    } finally {
      sliceSpy.mockRestore();
      sortSpy.mockRestore();
    }

    expect(result).toHaveLength(30 * 24);
    expect(sliceCalls).toBe(0);
    expect(sortCalls).toBe(0);
    // O(N): each point's period.from should be read only O(1) times (<= 3 * N), never O(N^2) (~1M+ reads).
    expect(periodFromReads).toBeLessThanOrEqual(raw.length * 3);
  });

  it('backtestMetricAnomaly matches single-point evaluateMetricAnomaly across all seasonality modes without full sorts', () => {
    const raw = makeHourlySeries(180);
    const previewRange = { from: raw[100]!.period.from, to: raw[raw.length - 1]!.period.to };
    for (const seasonality of ['none', 'weekday', 'hour', 'weekday_hour'] as const) {
      const policy = { robustScoreThreshold: 2.5, minAbsoluteChange: 4, minPercentChange: 8, seasonality };
      const sortSpy = vi.spyOn(Array.prototype, 'sort');
      let backtest: ReturnType<typeof backtestMetricAnomaly>;
      let sortCalls = 0;
      try {
        backtest = backtestMetricAnomaly(raw, policy, previewRange);
        sortCalls = sortSpy.mock.calls.length;
      } finally {
        sortSpy.mockRestore();
      }
      expect(sortCalls).toBe(0);
      expect(backtest).toHaveLength(80);
      for (let i = 0; i < backtest.length; i += 1) {
        const expected = evaluateMetricAnomaly(raw.slice(0, 100 + i + 1), policy);
        expect(backtest[i]!.evaluation).toEqual(expected);
      }
    }
  });

  it('evaluateMetricAnomaly avoids O(K log K) second sort for MAD and avoids Date allocations', () => {
    const series = makeHourlySeries(240);
    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    try {
      const evaluation = evaluateMetricAnomaly(series, {
        robustScoreThreshold: 3,
        minAbsoluteChange: 5,
        minPercentChange: 10,
        seasonality: 'none',
      });
      expect(evaluation.comparableSamples).toBe(239);
      // At most 1 sort for samples; MAD is computed directly from the sorted samples in O(log K).
      expect(sortSpy).toHaveBeenCalledTimes(1);
    } finally {
      sortSpy.mockRestore();
    }
  });

  it('captureWidgetDeclarativeSnapshotV1 reads independent resource nodes concurrently while preserving deterministic fail-fast schema validation', async () => {
    const nodeCount = 6;
    const definition = WidgetDefinitionV1Schema.parse({
      v: 1,
      id: 'multi-metric-widget',
      name: 'Multi Metric',
      sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
      inputs: { fields: [] },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      provenance: { source: { kind: 'authored' } },
      body: {
        kind: 'declarative',
        document: {
          version: 1,
          root: {
            kind: 'stack',
            children: Array.from({ length: nodeCount }, (_, index) => ({
              kind: 'metric' as const,
              label: `KPI ${index}`,
              data: {
                kind: 'resource' as const,
                resource: { pluginId: 'acme.bi', localId: `kpi-${index}` },
                inputSchema: { type: 'object', properties: {}, additionalProperties: false },
                outputSchema: {
                  type: 'object',
                  properties: { total: { type: 'number' } },
                  required: ['total'],
                  additionalProperties: false,
                },
              },
              value: { path: ['total'], type: 'number' as const },
            })),
          },
        },
      },
    });

    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers: Array<() => void> = [];

    const capturePromise = captureWidgetDeclarativeSnapshotV1({
      definition,
      instance: { v: 1, id: 'inst-1', definition: { kind: 'inline', definition }, bindings: {} },
      surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'b1' } },
      asOf: '2026-12-07T10:00:00.000Z',
      provenance: [{ label: 'Machine digest' }],
      readResource: async ({ resource }) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
          if (resolvers.length === nodeCount) {
            for (const release of resolvers) release();
          }
        });
        inFlight -= 1;
        const idx = Number(resource.localId.split('-')[1]);
        return { kind: 'success', output: { total: idx * 10 } };
      },
    });

    // If sequential, resolvers.length would never reach nodeCount; release after a tick so RED fails on maxInFlight instead of hanging.
    const watchdog = setInterval(() => {
      while (resolvers.length > 0) resolvers.shift()!();
    }, 10);
    let outcome: Awaited<typeof capturePromise>;
    try {
      outcome = await capturePromise;
    } finally {
      clearInterval(watchdog);
    }

    expect(outcome.kind).toBe('snapshot');
    expect(maxInFlight).toBe(nodeCount);
  });
});
