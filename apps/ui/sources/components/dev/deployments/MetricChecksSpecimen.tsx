import * as React from 'react';

import { MonitoringBody, type MonitoringView } from '@/components/monitoring/MonitoringScreen';
import { useMonitoringCheckFilter } from '@/components/monitoring/useMonitoringCheckFilter';
import { MetricCheckActionsContext, metricCheckListRows, type MetricCheckRowActions } from '@/components/projects/deployments/metricCheckRows';
import { projectSharedServiceChecks } from '@/components/projects/deployments/sharedServiceChecks';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { ItemList } from '@/components/ui/lists/ItemList';
import type { MetricCheckReading, MetricCheckRow } from '@/components/workflows/checks/monitoringMetricChecks';
import { createSharedHealthItemFixture } from '@/dev/testkit/fixtures/sharedServiceCheckFixtures';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';

/**
 * Dev-only specimen of the numbers in Monitoring (Agents at Work story 9): the real page, table, menu and filter over
 * fixture checks. `?who=numbers&state=mixed|story|fine|loading|unavailable|none|refused`, `?view=list|cards`.
 */
export const METRIC_CHECK_STATES = ['mixed', 'story', 'fine', 'loading', 'unavailable', 'none', 'refused'] as const;
export type MetricChecksState = typeof METRIC_CHECK_STATES[number];

const DAY = 86_400_000;
/** The last eight in the morning that has passed: before eight, today's looks would lie in the future. */
export const MORNING = new Date(Date.now() - 8 * 3_600_000).setHours(8, 0, 0, 0);
const SCOPE = Object.freeze({ serverId: 'specimen-server', accountId: 'specimen-account' });
const PROJECTS: ReadonlyMap<string, string> = new Map([['shop', 'Little Kiln shop'], ['office', 'Office']]);
const TRIGGER = { kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '0 8 * * *', everyMs: null, timezone: 'Europe/Berlin' } } as unknown as MetricCheckRow['trigger'];
const known = <T,>(value: T) => ({ kind: 'available' as const, value });
const UNKNOWN = Object.freeze({ kind: 'unavailable' as const });

/** A morning's look reads the finished day before it, a day as its source counts it. */
function dayBefore(at: number) {
  const day = new Date(at - DAY);
  const from = Date.UTC(day.getFullYear(), day.getMonth(), day.getDate());
  return { from, to: from + DAY };
}

type Limit = Readonly<{ value: number; direction: 'above' | 'below' }>;
export function checkSpecimen(id: string, name: string, values: readonly (number | null)[], limits: readonly Limit[],
  over: Partial<MetricCheckRow> = {}): Readonly<{ row: MetricCheckRow; readings: readonly MetricCheckReading[] }> {
  const past = (value: number, limit: Limit | undefined) => limit !== undefined && (limit.direction === 'above' ? value > limit.value : value < limit.value);
  const readings = values.map((value, index): MetricCheckReading => ({ runId: `${id}-look-${index}`, at: MORNING - (values.length - 1 - index) * DAY,
    period: dayBefore(MORNING - (values.length - 1 - index) * DAY),
    ...(value === null ? { value: UNKNOWN, reason: 'connected_service_run_materialization_blocked' }
      : { value: known(value), limits: limits.map((limit) => limit.value) }),
    state: value === null ? 'source_not_reachable' : past(value, limits[1]) ? 'crossed_second_limit' : past(value, limits[0]) ? 'crossed' : 'fine' }));
  const row: MetricCheckRow = { key: id, automationId: `automation-${id}`, triggerId: 'trigger-1', name, projectId: 'shop', sourceKind: 'data_view',
    // As the Home answers it: the number and its state come from the looks alone.
    lastValue: UNKNOWN, unit: UNKNOWN, limits: known(limits), lastReadingAt: null, state: UNKNOWN, canChange: true, setUpBy: null, trigger: TRIGGER,
    destination: { kind: 'data_view', artifactId: `view-${id}` }, ...over };
  return { row, readings };
}

const BASKETS = [66, 65, 67, 64, 66, 68, 58, 57, 58, 59, 57, 56, 58, 60, 57, 58, 59, 57, 56, 58, 59, 57, 58, 58, 59, 57, 58, 60, 61, 62];
const ORDERS = [9, 11, 8, 10, 12, 13, 9, 10, 11, 12, 10, 9, 12, 14, 13, 11, 10, 12, 13, 12, 11, 14, 12, 13, 12, 11, 13, 14, 17, 18];
const SECONDS = [1.2, 1.3, 1.2, 1.4, 1.3, 1.2, 1.3, 1.5, 1.4, 1.3, 1.2, 1.3, 1.4, 1.3, 1.3, 1.2, 1.4, 1.3, 1.5, 1.4];
const FINE = [
  checkSpecimen('baskets', 'Baskets that are bought', BASKETS, [{ value: 50, direction: 'below' }, { value: 42, direction: 'below' }]),
  checkSpecimen('seconds', 'Product page, seconds to open', SECONDS, [{ value: 1.8, direction: 'above' }]),
];
const ADS = checkSpecimen('ads', 'Money spent on ads', [21, 19, 24, 22, 18, 20, 23, 21, 22, 19, 24, 22, 20, 21, null, null], [{ value: 30, direction: 'above' }]);
/** The approved picture's own morning: one that can't be read, and two that are fine. */
const STORY = [
  ADS,
  checkSpecimen('baskets', 'Baskets that are bought', BASKETS.slice(9), [{ value: 50, direction: 'below' }]),
  checkSpecimen('messages', 'Messages without an answer', BASKETS.slice(9).map(() => 0), [{ value: 4, direction: 'above' }]),
];
const MIXED = [
  checkSpecimen('signups', 'Newsletter signups', [...BASKETS.slice(4, 26), 55, 52, 47, 44], [{ value: 50, direction: 'below' }, { value: 42, direction: 'below' }]),
  checkSpecimen('refunds', 'Money paid back this week', [120, 90, 140, 110, 95, 130, 180, 240, 1240], [{ value: 300, direction: 'above' }, { value: 1000, direction: 'above' }], { projectId: 'office' }),
  ADS,
  ...FINE,
  checkSpecimen('orders', 'Orders waiting to be packed', ORDERS, [{ value: 25, direction: 'above' }], { state: { kind: 'paused', until: MORNING + 3 * DAY + 3_600_000 } }),
  checkSpecimen('returns', 'Parcels that came back', [], [{ value: 5, direction: 'above' }]),
  checkSpecimen('margin', 'Margin of each order', [], [], { limits: UNKNOWN, projectId: 'office' }),
  checkSpecimen('visits', 'Visitors from the spring catalogue', [31, 28, 34, 30, 37, 41], [{ value: 20, direction: 'below' }], { state: { kind: 'stopped' } }),
  checkSpecimen('packed', 'Parcels sent on the same day', ORDERS.map((value) => value + 70), [{ value: 60, direction: 'below' }], { canChange: false, setUpBy: null, projectId: null }),
  checkSpecimen('stock', 'Glaze in the store room', [14, 13, 13, 12, 9, 7], [{ value: 8, direction: 'below' }], { canChange: false, projectId: null }),
];
/** The person's own address checks, as their results reach the list. */
const ADDRESSES: readonly ManagedConfiguredCheckRow[] = projectSharedServiceChecks(SCOPE, { kind: 'ready', value: { unavailable: [], items: [
  { ...createSharedHealthItemFixture({ id: 'shop', name: 'littlekiln.example', triggerId: 't-shop', now: MORNING, state: 'up' }), environmentId: 'live', machineId: 'shop-computer', authorAccountId: 'nora' },
  { ...createSharedHealthItemFixture({ id: 'pay', name: 'pay.littlekiln.example', triggerId: 't-pay', now: MORNING, state: 'up' }), environmentId: 'live', machineId: 'shop-computer', authorAccountId: 'nora' },
] } }, new Map(), new Map()).rows.map((row) => ({ ...row, kind: 'configuredCheck',
  definitionFacts: { kind: 'available', observerMachineId: 'home', checks: [{ checkId: row.native.name === 'littlekiln.example' ? 'shop' : 'pay', name: 'HTTP',
    targetLabel: `https://${row.native.name}`, titleTarget: { kind: 'host', label: row.native.name }, periodMs: 60_000, domainId: null, keyFlow: null }] },
  native: { ...row.native, templateVersion: 1, triggers: [] } }) as unknown as ManagedConfiguredCheckRow);

const NO_CHECKS: readonly ManagedConfiguredCheckRow[] = [];
const NOTHING = () => {};
const NEVER_RETIRES = { scope: SCOPE, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
const REFUSED = async (): Promise<never> => { throw new WorkflowActionError({ rawCode: 'home_unreachable', message: 'You’re offline. Nothing was changed.' }); };

export function MetricChecksSpecimen(props: Readonly<{ state: MetricChecksState; view: 'list' | 'cards' }>) {
  const { state } = props;
  const [view, setView] = React.useState<MonitoringView>(props.view === 'cards' ? 'grid' : 'list');
  const [changed, setChanged] = React.useState<ReadonlyMap<string, MetricCheckRow['state'] | null>>(new Map());
  const source = state === 'mixed' || state === 'refused' ? MIXED : state === 'story' ? STORY : state === 'fine' ? FINE : [];
  const metrics = React.useMemo(() => source.flatMap(({ row }) => {
    const next = changed.get(row.key);
    return next === null ? [] : [next === undefined ? row : { ...row, state: next }];
  }), [changed, source]);
  const [asked, setAsked] = React.useState<ReadonlyMap<string, MetricCheckReading>>(new Map());
  const history = React.useMemo(() => new Map(source.map(({ row, readings }) => {
    const now = asked.get(row.key);
    return [row.key, now ? [...readings, now] : readings];
  })), [asked, source]);
  const actions = React.useMemo((): MetricCheckRowActions => {
    if (state === 'refused') return { openDetails: NOTHING, open: REFUSED, pause: REFUSED, resume: REFUSED, stop: REFUSED,
      checkNow: { accountLifetime: NEVER_RETIRES, canAsk: () => true, look: async () => { throw new WorkflowActionError({ rawCode: 'machine_offline', message: 'machine_offline' }); } } };
    const write = (key: string, next: MetricCheckRow['state'] | null | undefined) => setChanged((current) => {
      const copy = new Map(current);
      if (next === undefined) copy.delete(key); else copy.set(key, next);
      return copy;
    });
    return { openDetails: NOTHING, open: async () => {}, pause: async (row, until) => write(row.key, { kind: 'paused', until }),
      resume: async (row) => write(row.key, UNKNOWN),
      stop: async (row) => {
        if (history.get(row.key)?.length) {
          write(row.key, { kind: 'stopped' });
          return { kind: 'stopped' };
        }
        write(row.key, null);
        return { kind: 'removed', undo: async () => write(row.key, undefined) };
      },
      checkNow: { accountLifetime: NEVER_RETIRES, canAsk: () => true, look: async (row) => {
        await new Promise<void>((resolve) => { setTimeout(resolve, 1_500); });
        const last = source.find((check) => check.row.key === row.key)?.readings.filter(({ value }) => value.kind === 'available').at(-1);
        if (last) setAsked((current) => new Map(current).set(row.key, { ...last, runId: 'asked', at: Date.now(), state: 'fine' }));
      } } };
  }, [history, source, state]);
  const checks = state === 'none' ? NO_CHECKS : ADDRESSES;
  const filter = useMonitoringCheckFilter(checks, metrics, PROJECTS);
  const all = React.useMemo(() => metricCheckListRows(SCOPE, metrics, history), [history, metrics]);
  const shown = React.useMemo(() => metricCheckListRows(SCOPE, filter.shownMetrics, history), [filter.shownMetrics, history]);
  const selection = React.useMemo(() => ({ selectedKey: null, onSelect: NOTHING, onSelectedRow: NOTHING }), []);
  return (
    <MetricCheckActionsContext.Provider value={actions}>
      <ItemList testID="monitoring" pageColumn="wide">
        <MonitoringBody rows={checks} scope={SCOPE} view={view} onView={setView} selection={selection} pending={null} reading={false} more={null}
          filter={filter} metrics={{ all, shown, retry: NOTHING,
            status: state === 'loading' || state === 'unavailable' ? state : 'ready' }} />
      </ItemList>
    </MetricCheckActionsContext.Provider>
  );
}
