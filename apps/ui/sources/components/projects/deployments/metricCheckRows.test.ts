import { expect, it } from 'vitest';

import type { MetricCheckReading, MetricCheckRow } from '@/components/workflows/checks/monitoringMetricChecks';

import { metricCheckListRows } from './metricCheckRows';

it('shows the last available figure after a failed read on engines without Array.findLast', () => {
  const unavailable = { kind: 'unavailable' } as const;
  const check: MetricCheckRow = {
    key: 'sales', automationId: 'sales-check', triggerId: 'daily', name: 'Sales', projectId: null,
    sourceKind: 'workflow_metric', destination: { kind: 'workflow_trigger' },
    lastValue: unavailable, unit: unavailable, limits: unavailable, lastReadingAt: null,
    state: unavailable, canChange: false, setUpBy: null,
    trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: 10 } },
  };
  const readings: readonly MetricCheckReading[] = [
    { runId: 'earlier-look', at: 10, value: { kind: 'available', value: 30 }, state: 'fine' },
    { runId: 'last-available-look', at: 20, value: { kind: 'available', value: 25 }, state: 'fine' },
    { runId: 'failed-look', at: 30, value: unavailable, state: 'source_not_reachable' },
  ];
  const findLast = Object.getOwnPropertyDescriptor(Array.prototype, 'findLast');
  const rows = (() => {
    Reflect.deleteProperty(Array.prototype, 'findLast');
    try {
      return metricCheckListRows({ serverId: 'home', accountId: 'viewer' }, [check], new Map([[check.key, readings]]));
    } finally {
      if (findLast) Object.defineProperty(Array.prototype, 'findLast', findLast);
    }
  })();

  expect(rows[0]?.metric).toMatchObject({
    lastValue: { kind: 'available', value: 25 },
    lastReadingAt: 20,
    state: { kind: 'source_not_reachable' },
  });
});
