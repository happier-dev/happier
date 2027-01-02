// @vitest-environment jsdom

import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { invokeTestInstanceHandler } from '@/dev/testkit/render/renderScreen';
import { getPreferredLanguage, t } from '@/text';
import { analyticsDatabaseDefinition, createSqliteAnalyticsStore } from '../../../../../../../packages/plugins/telemetry/src/analytics/sqliteStore';
import { createCaptureSqliteFixture } from '../../../../../../../packages/plugins/telemetry/src/testing/sqlite';
import { buildCollectionConditionMenu, type CollectionFilter } from '@happier-dev/plugin-ui/components';
import { HappyError } from '@/utils/errors/errors';


const viewport = vi.hoisted(() => ({
  width: 1440,
  height: 950,
  scale: 1,
  fontScale: 1,
}));
const nativeExport = vi.hoisted(() => ({
  os: 'web' as 'web' | 'ios',
  isShareAvailable: vi.fn(),
  share: vi.fn(),
}));
const cache = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock(),
);
vi.mock('expo-file-system', () => cache.module);
vi.mock('expo-sharing', () => ({ isAvailableAsync: nativeExport.isShareAvailable }));
vi.mock('react-native', async () => {
  const base = await (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => viewport,
    Dimensions: { get: () => viewport },
  });
  return {
    ...base,
    Platform: { ...base.Platform, get OS() { return nativeExport.os; } },
    Share: { share: nativeExport.share, sharedAction: 'shared', dismissedAction: 'dismissed' },
  };
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const router = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => router.module);
// Portal measurement and native menu SDKs are browser boundaries; the menus and popovers stay real.
vi.mock('@/utils/web/radixCjs', async () =>
  (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock(),
);
vi.mock('@/utils/web/reactDomCjs', async () =>
  (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock(),
);
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
    { maxHeight: 640, maxWidth: 720, placement: 'bottom' },
  ),
);
// The test renderer has no measured scroll viewport. Keep the product drawer and interactions intact.
vi.mock('@legendapp/list/react-native', async () =>
  (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }),
);
const modal = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    renderCustomModals: true,
  }),
);
vi.mock('@/modal', () => modal.module);
afterEach(() => {
  standardCleanup();
  router.resetParams();
});

const { ProductAnalyticsView } = await import('./ProductAnalyticsView');
const { ProductAnalyticsTab } = await import('./ProductAnalyticsTab');
const { readProductLiveSnapshot, readProductMarkers } = await import('./productAnalyticsReads');
const { createHostedAnalyticsReads, createTelemetryCaptureReads } = await import('../telemetryCaptureReads');
const database = await import('@happier-dev/database-protocol');
const { compareProductRegression, productAnalyticsBreakdownLimit, resolveDeploymentRegression } =
  await import('@happier-dev/plugins-telemetry/capture-views');
const { formatProductMedian } = await import('./productAnalyticsFormat');
const { readProductImpact } = await import('./productAnalyticsReads');
const { applyProductConditionEdit, buildProductConditionModel } =
  await import('./productFilters');
const { clusterProductDeployMarkers } = await import('./productAnalyticsModel');
const {
  createProductAnalyticsFixture,
  createProductImpactFixture,
  createProductMarkersFixture,
  createProductRetentionFixture,
  PRODUCT_ANALYTICS_NOW,
} = await import('@/dev/testkit/fixtures/productAnalyticsFixtures');
const { ModalProvider } = await import('@/modal');
const { CoreCollectionScope } =
  await import('@/components/ui/lists/collection/CoreCollectionScope');
const { AppPresentationPlatformProvider } =
  await import('@/components/ui/presentation/AppPresentationPlatformProvider');
const { dispatchEscapeToLayerStack } = await import('@/keyboard/escape');

type ViewProps = Parameters<typeof ProductAnalyticsView>[0];
type Filters = ViewProps['filters'];
const TEST_ID = 'product';
const DAY_START = Math.floor(PRODUCT_ANALYTICS_NOW / 86_400_000) * 86_400_000;
const ENDPOINT = {
  origin: 'https://t.acme.dev',
  publicKey: 'pub_test',
  serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN',
};

function view(overrides: Partial<ViewProps> = {}) {
  const props: ViewProps = {
    data: createProductAnalyticsFixture(),
    failure: null,
    environmentName: 'production',
    collectorName: 'prod-eu-1',
    window: { label: '7 d', ms: 7 * 86_400_000 },
    now: PRODUCT_ANALYTICS_NOW,
    filters: [],
    onFiltersChange: () => undefined,
    readImpact: () => Promise.resolve(createProductImpactFixture()),
    onSaveFunnel: null,
    retention: { kind: 'ready', retention: createProductRetentionFixture() },
    endpoint: ENDPOINT,
    testID: TEST_ID,
    ...overrides,
  };
  return (
    <AppPresentationPlatformProvider>
      <ModalProvider>
        <CoreCollectionScope>
          <ProductAnalyticsView {...props} />
        </CoreCollectionScope>
      </ModalProvider>
    </AppPresentationPlatformProvider>
  );
}

type TestNode = NonNullable<ReturnType<Awaited<ReturnType<typeof renderScreen>>['findByTestId']>>;
const textIn = (node: TestNode | null): string =>
  node ? node.children.map((child) => (typeof child === 'string' ? child : textIn(child))).join('') : '';

const selectedOf = (
  screen: Awaited<ReturnType<typeof renderScreen>>,
  id: string,
) => screen.findByTestId(`${TEST_ID}.kpi.${id}`)?.props['aria-selected'];


/** The chart lays its plot out from its own measured width; the test renderer has no layout, so report one. */
async function layOutTrend(screen: Awaited<ReturnType<typeof renderScreen>>, testID = TEST_ID) {
  const chart = screen.findAll(node => node.props.testID === `${testID}.trend.chart` && typeof node.props.onLayout === 'function')[0];
  await act(async () => {
    invokeTestInstanceHandler(chart, 'onLayout', { nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 280 } } }, 'trend chart');
  });
}

it('shows a localized time on the trend axis when one hourly bucket has data', async () => {
  const data = createProductAnalyticsFixture();
  const bucket = data.trend[0]!;
  const screen = await renderScreen(view({ data: { ...data, trend: [bucket] } }));
  await layOutTrend(screen);

  const bucketTime = new Intl.DateTimeFormat(getPreferredLanguage(), {
    weekday: 'short', hour: 'numeric', minute: '2-digit',
  }).format(bucket.at);
  expect(textIn(screen.findByTestId(`${TEST_ID}.trend.chart-axis-0`))).toBe(bucketTime);
});

it('labels only the running interval Now on a sparse hourly trend', async () => {
  const hour = 3_600_000;
  const now = Date.UTC(2026, 11, 27, 15, 30);
  const data = createProductAnalyticsFixture();
  const bucket = data.trend[0]!;
  const closed = [8, 9].map(hour => ({ ...bucket, at: Date.UTC(2026, 11, 27, hour) }));
  const screen = await renderScreen(view({ data: { ...data, trend: closed, trendBucketMs: hour }, now }));
  await layOutTrend(screen);

  const axis = (index: number) => textIn(screen.findByTestId(`${TEST_ID}.trend.chart-axis-${index}`));
  const closedTime = new Intl.DateTimeFormat(getPreferredLanguage(), {
    hour: 'numeric', minute: '2-digit',
  }).format(closed[1]!.at);
  expect(axis(1)).toBe(closedTime);

  const current = { ...bucket, at: Date.UTC(2026, 11, 27, 15) };
  await screen.update(view({ data: { ...data, trend: [...closed, current], trendBucketMs: hour }, now }));
  expect(axis(2)).toBe(t('deploymentTelemetry.product.impact.now'));
});

it('labels sparse hourly observations by their query grain', async () => {
  const data = createProductAnalyticsFixture();
  const base = data.trend[0]!;
  const hour = 3_600_000;
  const screen = await renderScreen(view({ data: {
    ...data,
    trend: [base, { ...base, at: base.at + 24 * hour }],
  } }));
  const expected = t('deploymentTelemetry.product.perBucket', {
    metric: t('deploymentTelemetry.product.metrics.visitors'),
    bucket: t('deploymentTelemetry.product.bucket.hour'),
  });
  expect(screen.findAll(node => textIn(node) === expected).length).toBeGreaterThan(0);
});

type NamedFunnel = { id: string; name: string; steps: { event: string; propertyFilter?: { key: string; value: string | number | boolean } }[] };

/** The collector's Actions as one Environment answers them: named funnels, a receipt, and retention. */
/** A visible list's read of the window before, for each row's change. */
const readsWindowBefore = ({ actionId, input }: { actionId: string; input: unknown }) => actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1
  && database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(input).until < PRODUCT_ANALYTICS_NOW;

function machineOverview(
  trend: ReturnType<typeof database.TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.result.parse>,
  options: { pageviews?: ReturnType<typeof database.TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.result.parse>; empty?: boolean } = {},
) {
  const dimension = (key: string) => ({
    rows: options.empty ? [] : [{ key, events: 2, uniqueActors: 2 }], hasMore: false,
  });
  return { trend, previous: trend, pageviews: options.pageviews ?? trend, breakdowns: {
    device: dimension('device'), service: dimension('service'), path: dimension('path'),
    referrer: dimension('referrer'), event: dimension('event'), browser: dimension('browser'),
  } };
}

function productReads(options: Readonly<{
  retentionFailsWhenFiltered?: boolean;
  filteredCustomEvents?: number;
  omitFunnelMeasurements?: boolean;
  readPath?: (input: Omit<Parameters<ReturnType<typeof createSqliteAnalyticsStore>['queryBreakdown']>[0], 'partition' | 'dimension'>)
    => ReturnType<ReturnType<typeof createSqliteAnalyticsStore>['queryBreakdown']>;
  readEntry?: (
    input: Omit<Parameters<ReturnType<typeof createSqliteAnalyticsStore>['queryBreakdown']>[0], 'partition' | 'dimension'>,
  ) => ReturnType<ReturnType<typeof createSqliteAnalyticsStore>['queryBreakdown']>;
  beforeRead?: (actionId: string, input: unknown) => Promise<void>;
  compare?: (funnelId: string | undefined, signal: AbortSignal | undefined) => unknown;
  recordedRelease?: string;
  readRelease?: (
    input: Omit<Parameters<ReturnType<typeof createSqliteAnalyticsStore>['queryBreakdown']>[0], 'partition' | 'dimension'>,
  ) => ReturnType<ReturnType<typeof createSqliteAnalyticsStore>['queryBreakdown']>;
  pagedProperties?: boolean;
}> = {}) {
  const calls: { actionId: string; input: unknown }[] = [];
  let revision = 3;
  let funnels: NamedFunnel[] = [
    { id: 'signup', name: 'Signup', steps: [{ event: '$pageview', propertyFilter: { key: 'path', value: '/pricing' } }, { event: 'signup' }] },
    { id: 'checkout', name: 'Checkout', steps: [
      { event: 'cart' }, { event: 'paid', propertyFilter: { key: 'plan', value: 'pro' } },
    ] },
  ];
  const schemas = database.TELEMETRY_ANALYTICS_SCHEMAS_V1;
  const reads = createTelemetryCaptureReads(async ({ actionId, input, signal }) => {
    calls.push({ actionId, input });
    await options.beforeRead?.(actionId, input);
    if (actionId === database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1) {
      const { filters, limit, since, until } = schemas.overview.input.parse(input);
      const totalEvents = filters?.length ? options.filteredCustomEvents ?? 4 : 4;
      const uniqueActors = filters?.length && options.filteredCustomEvents !== undefined ? null : 2;
      const trend = { totalEvents, uniqueActors, buckets: totalEvents > 0
        ? [{ at: PRODUCT_ANALYTICS_NOW - 3_600_000, events: totalEvents, uniqueActors }] : [] };
      const pageviews = filters?.length && options.filteredCustomEvents !== undefined
        ? { totalEvents: 0, uniqueActors: null, buckets: [] } : trend;
      const overview = machineOverview(trend, { pageviews });
      if (!options.readPath) return overview;
      const path = await options.readPath({ since, until, limit, filters });
      return { ...overview, breakdowns: { ...overview.breakdowns, path } };
    }
    if (actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1) {
      const { dimension, limit, offset, filters, since, until } = schemas.breakdown.input.parse(input);
      if (dimension.kind === 'path' && options.readPath) return options.readPath({ since, until, limit, offset, filters });
      if (dimension.kind === 'entry' && options.readEntry) return options.readEntry({ since, until, limit, offset, filters });
      if (dimension.kind === 'property' && dimension.key === 'billing' && dimension.scalarValues) {
        const rows = [
          { key: '2', propertyValue: 2, events: 3, uniqueActors: 2 },
          { key: '"2"', propertyValue: '2', events: 1, uniqueActors: 1 },
        ];
        return options.pagedProperties
          ? { rows: rows.slice(offset ?? 0, (offset ?? 0) + 1), hasMore: !offset }
          : { rows, hasMore: false };
      }
      if (dimension.kind === 'release' && options.readRelease) {
        return options.readRelease({ since, until, limit, offset, filters });
      }
      const key = dimension.kind === 'release' && options.recordedRelease ? options.recordedRelease : dimension.kind;
      return { rows: [{ key, events: 2, uniqueActors: 2 }], hasMore: false };
    }
    if (actionId === database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1) {
      const { funnelId } = schemas.funnelRead.input.parse(input);
      const active = funnelId === undefined ? funnels[0] : funnels.find(entry => entry.id === funnelId);
      if (!active) return { ok: false, errorCode: 'funnel_not_found', error: 'funnel_not_found' };
      return { definition: { revision, steps: funnels[0]!.steps, funnels }, activeFunnelId: active.id, funnels,
        steps: options.omitFunnelMeasurements ? [] : active.steps.map(({ event }, index) => ({
          index, event, actors: 2 - index, conversionFromStart: index ? 0.5 : 1,
          dropoffFromPrevious: index ? 0.5 : 0, medianSecondsFromPrevious: null })) };
    }
    if (actionId === database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1) {
      const edit = schemas.funnelSet.input.parse(input);
      expect(edit.expectedRevision).toBe(revision);
      funnels = edit.delete
        ? funnels.filter(entry => entry.id !== edit.funnelId)
        : funnels.some(entry => entry.id === edit.funnelId)
          ? funnels.map(entry => entry.id === edit.funnelId ? { ...entry, name: edit.name ?? entry.name, steps: edit.steps ?? entry.steps } : entry)
          : [...funnels, { id: edit.funnelId!, name: edit.name!, steps: edit.steps! }];
      revision++;
      return { ok: true };
    }
    if (actionId === database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1) {
      if (options.retentionFailsWhenFiltered && schemas.retention.input.parse(input).filters) {
        return { ok: false, errorCode: 'analytics_store_unavailable', error: 'analytics_store_unavailable' };
      }
      return { cohorts: [{ at: DAY_START, actors: 2, retention: [
        { dayOffset: 0, actors: 2, rate: 1 }, { dayOffset: 1, actors: null, rate: null },
        { dayOffset: 7, actors: null, rate: null }, { dayOffset: 30, actors: null, rate: null },
      ] }], stickiness: { dau: 2, wau: 2, mau: 2, dauOverWau: 1, dauOverMau: 1, wauOverMau: 1 } };
    }
    if (actionId === database.TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1) {
      const funnelId = typeof input === 'object' && input && 'funnelId' in input
        && typeof input.funnelId === 'string' ? input.funnelId : undefined;
      return options.compare?.(funnelId, signal) ?? { status: 'inconclusive', reasons: ['previous_deployment_required'] };
    }
    if (actionId === database.TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1) {
      const parsed = schemas.export.input.parse(input);
      return parsed.format === 'json'
        ? { format: 'json', events: [{ id: 'evt_1', at: PRODUCT_ANALYTICS_NOW - 1_000, name: '$pageview' }], hasMore: false, nextOffset: null }
        : { format: 'ndjson', ndjson: '{"id":"evt_1","name":"$pageview"}\n{"id":"evt_2","name":"signup"}', hasMore: false, nextOffset: null };
    }
    if (actionId === database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1) {
      schemas.names.input.parse(input);
      return { events: [{ name: '$pageview', count: 20 }, { name: 'signup', count: 8 }, { name: 'trial_started', count: 5 }], hasMore: false };
    }
    if (actionId === database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1) {
      schemas.properties.input.parse(input);
      return { propertyKeys: ['plan', 'billing'], hasMore: false };
    }
    if (actionId === database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1) {
      schemas.deleteActor.input.parse(input);
      return { deleted: 7 };
    }
    throw new Error(`Unexpected Action: ${actionId}`);
  }, { scope: { serverId: 'server', accountId: 'account' }, collectorMachineId: 'collector',
    environmentId: 'env', serverIdentityId: 'server' }, async (input) => {
    calls.push({ actionId: 'deployments.receipts.list', input });
    return { ok: true, items: [{ v: 1, id: 'release-2', environmentId: 'env', targetLinkId: 'link',
      revision: 1, operation: 'deploy', state: 'succeeded', requestKey: 'key', requestedByAccountId: 'account',
      actionOperationId: 'operation', requestedAtMs: PRODUCT_ANALYTICS_NOW - 120_000,
      settledAtMs: PRODUCT_ANALYTICS_NOW - 60_000, contentArtifactId: null,
      contentHeaderVersion: 1, contentBodyVersion: 1 }], nextCursor: null };
  });
  return { reads, calls, funnels: () => funnels };
}

function productTab(
  reads: ReturnType<typeof productReads>['reads'],
  refreshKey: number | null = null,
  canEditFunnel = true,
  window = { label: '24 h', ms: 86_400_000 },
  initialFunnelId?: string,
) {
  return (
    <AppPresentationPlatformProvider><ModalProvider><CoreCollectionScope>
      <ProductAnalyticsTab reads={reads} active environmentName="production" collectorName="collector"
        window={window} refreshKey={refreshKey} collectorReadiness={null}
        endpoint={ENDPOINT} canEditFunnel={canEditFunnel} initialFunnelId={initialFunnelId} />
    </CoreCollectionScope></ModalProvider></AppPresentationPlatformProvider>
  );
}

describe('ProductAnalyticsView', () => {
  it.each([['checkout', 'cart'], ['removed', '/pricing']])('opens the linked funnel %s or the first if it was removed', async (funnelId, firstStep) => {
    const { reads, calls } = productReads();
    const screen = await renderScreen(productTab(reads, null, true, undefined, funnelId));
    try {
      await vi.waitFor(() => expect(textIn(screen.findByTestId('project-deployments.telemetry.product.funnel.step.0'))).toContain(firstStep));
      if (funnelId === 'removed') {
        const requested = calls.filter(({ actionId }) => actionId === database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1);
        expect(requested[0]?.input).toMatchObject({ funnelId });
        expect(requested.at(-1)?.input).not.toHaveProperty('funnelId');
      }
    } finally {
      await screen.unmount();
    }
  });

  it('refreshes an open Deploy Impact on a collector push and stops when closed', async () => {
    const liveAt = PRODUCT_ANALYTICS_NOW - 60_000;
    const fixture = createCaptureSqliteFixture();
    for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
    const store = createSqliteAnalyticsStore(fixture.db, () => undefined);
    const partition = 'deploy-impact';
    let compareFails = false;
    const readTrend = (window: { since: number; until: number; bucketMs: number }) =>
      store.queryTrend({ ...window, partition });
    const readEventBreakdown = (window: { since: number; until: number; limit?: number; offset?: number }) =>
      store.queryBreakdown({ limit: productAnalyticsBreakdownLimit, ...window, partition, dimension: { kind: 'event' } });
    const { reads, calls } = productReads({
      compare: async (_funnelId, signal) => {
        if (compareFails) throw Object.assign(new Error('offline'), { code: 'telemetry_unavailable' });
        const until = Date.now();
        const comparison = await compareProductRegression({
          resolved: {
            basis: { liveDeploymentId: 'release-2', previousDeploymentId: 'release-1' },
            windows: [{ since: liveAt - (until - liveAt), until: liveAt }, { since: liveAt, until }],
          },
          kind: 'product',
          invokedAtMs: until,
          signal: signal ?? new AbortController().signal,
          readTrend,
          readEventBreakdown,
          readProductWindow: async window => ({
            trend: await readTrend(window),
            breakdowns: { path: null, referrer: null, event: await readEventBreakdown(window), browser: null, device: null },
          }),
        });
        return JSON.parse(JSON.stringify(comparison));
      },
    });
    await store.ingest(partition, [{ id: 'before', at: liveAt - 1_000, name: '$pageview', actorId: 'visitor-before' }]);
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    const root = 'project-deployments.telemetry.product';
    const comparisons = () => calls.filter(({ actionId }) => actionId === database.TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1);
    const reason = () => screen.findAll(node => node.props.testID === `${root}.inconclusive` && node.props.diagnosticCode)[0]?.props.diagnosticCode;
    try {
      await layOutTrend(screen, root);
      expect(comparisons()).toHaveLength(0);
      await screen.pressByTestIdAsync(`${root}.trend.tag.release-2`);
      await vi.waitFor(() => expect(reason()).toBe('observation_window_empty'));
      await store.ingest(partition, [{ id: 'after', at: PRODUCT_ANALYTICS_NOW, name: '$pageview', actorId: 'visitor-after' }]);
      now.mockReturnValue(PRODUCT_ANALYTICS_NOW + 1_000);
      await screen.update(productTab(reads, PRODUCT_ANALYTICS_NOW + 1_000));
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.kpi.impact.events`)).toBeTruthy());
      expect(comparisons()).toHaveLength(2);
      compareFails = true;
      now.mockReturnValue(PRODUCT_ANALYTICS_NOW + 1_500);
      await screen.update(productTab(reads, PRODUCT_ANALYTICS_NOW + 1_500));
      await vi.waitFor(() => expect(comparisons()).toHaveLength(3));
      await act(async () => {});
      expect(screen.findByTestId(`${root}.kpi.impact.events`)).toBeTruthy();
      await act(async () => {
        dispatchEscapeToLayerStack({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
      });
      now.mockReturnValue(PRODUCT_ANALYTICS_NOW + 2_000);
      await screen.update(productTab(reads, PRODUCT_ANALYTICS_NOW + 2_000));
      expect(comparisons()).toHaveLength(3);
    } finally {
      now.mockRestore();
      await screen.unmount();
      fixture.close();
    }
  });

  it('coalesces same-day collector pushes behind the in-flight Retention read', async () => {
    let finishRead!: () => void;
    const pending = new Promise<void>(resolve => { finishRead = resolve; });
    const retentionAction = database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1;
    const { reads, calls } = productReads({
      beforeRead: actionId => actionId === retentionAction ? pending : Promise.resolve(),
    });
    const retentionRequests = () => calls.filter(({ actionId }) => actionId === retentionAction);
    const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    try {
      await vi.waitFor(() => expect(retentionRequests()).toHaveLength(1));
      for (const offset of [5_000, 10_000, 15_000]) {
        await screen.update(productTab(reads, PRODUCT_ANALYTICS_NOW + offset));
      }
      expect(retentionRequests()).toHaveLength(1);

      await act(async () => { finishRead(); });
      await vi.waitFor(() => expect(retentionRequests()).toHaveLength(2));
    } finally {
      finishRead();
      await screen.unmount();
    }
  });

  it('lets in-flight Product queries finish and rejoins the most recent event push once', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const productActionIds = new Set<string>([
      database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1,
      database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1,
      database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
    ]);
    const { reads, calls } = productReads({
      beforeRead: (actionId) => productActionIds.has(actionId) ? pending : Promise.resolve(),
    });
    const requests = () => calls.filter(({ actionId }) => productActionIds.has(actionId));
    const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    try {
      expect(requests()).toHaveLength(2);
      for (const offset of [1, 2, 3, 4, 5]) {
        await screen.update(productTab(reads, PRODUCT_ANALYTICS_NOW + offset));
      }
      expect(requests()).toHaveLength(2);
      await act(async () => { release(); });
      await vi.waitFor(() => {
        expect(requests().filter(({ actionId }) => actionId === database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)).toHaveLength(2);
        expect(requests().filter(({ actionId }) => actionId === database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1)).toHaveLength(2);
      });
    } finally {
      release();
      await screen.unmount();
    }
  });

  it('shows the Overview refresh refusal beside retained numbers and retries without a push', async () => {
    let failOverview = false;
    const { reads } = productReads({
      beforeRead: async (actionId) => {
        if (failOverview && actionId === database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1) {
          throw new HappyError('analytics_store_unavailable', false, { code: 'analytics_store_unavailable' });
        }
      },
    });
    const root = 'project-deployments.telemetry.product';
    const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    try {
      const pageviews = () => textIn(screen.findByTestId(`${root}.kpi.pageviews`));
      const notice = () => screen.findByTestId(`${root}.offline`);
      await vi.waitFor(() => expect(pageviews()).toContain('4'));
      expect(notice()).toBeNull();

      failOverview = true;
      await screen.update(productTab(reads, PRODUCT_ANALYTICS_NOW + 1_000));
      await vi.waitFor(() => expect(notice()).not.toBeNull());
      expect(pageviews()).toContain('4');

      const unavailable = `${root}.unavailable`;
      await screen.pressByTestIdAsync(`${unavailable}-details-toggle`);
      expect(textIn(screen.findByTestId(`${unavailable}-details-code`))).toContain('analytics_store_unavailable');

      failOverview = false;
      await screen.pressByTestIdAsync(`${unavailable}-action`);
      await vi.waitFor(() => {
        expect(notice()).toBeNull();
        expect(screen.findByTestId(`${unavailable}-action`)).toBeNull();
      });
      expect(pageviews()).toContain('4');
    } finally {
      await screen.unmount();
    }
  });

  it.each([
    ['funnel', database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1, 'funnel.step.0', 'retention.table'],
    ['retention', database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1, 'retention.table', 'funnel.step.0'],
  ])('offers Retry after a pushed %s refresh is refused', async (part, failedAction, observed, sibling) => {
    let refuse = false;
    const { reads, calls } = productReads({
      beforeRead: async (actionId) => {
        if (refuse && actionId === failedAction) {
          throw new HappyError('analytics_store_unavailable', false, { code: 'analytics_store_unavailable' });
        }
      },
    });
    const root = 'project-deployments.telemetry.product';
    const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    try {
      await vi.waitFor(() => {
        expect(screen.findByTestId(`${root}.${observed}`)).not.toBeNull();
        expect(screen.findByTestId(`${root}.${sibling}`)).not.toBeNull();
      });
      refuse = true;
      await screen.update(productTab(reads, PRODUCT_ANALYTICS_NOW + 1_000));
      const retry = `${root}.${part}.unavailable-action`;
      await vi.waitFor(() => expect(screen.findByTestId(retry)).not.toBeNull());
      expect(screen.findByTestId(`${root}.${sibling}`)).not.toBeNull();
      expect(screen.findByTestId(`${root}.kpi.pageviews`)).not.toBeNull();

      refuse = false;
      calls.length = 0;
      await screen.pressByTestIdAsync(retry);
      await vi.waitFor(() => {
        expect(screen.findByTestId(`${root}.${observed}`)).not.toBeNull();
        expect(screen.findByTestId(retry)).toBeNull();
      });
      expect(calls.map(call => call.actionId)).toEqual([failedAction]);
    } finally {
      await screen.unmount();
    }
  });

  it('uses one Machine overview and reads receipts and other dimensions on their own demand', async () => {
    const calls: { actionId: string; input: unknown }[] = [];
    let funnelRevision = 1;
    let funnelSteps = [{ event: 'view' }, { event: 'buy' }];
    const reads = createTelemetryCaptureReads(async ({ actionId, input }) => {
      calls.push({ actionId, input });
      if (actionId === database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1) {
        return machineOverview({ totalEvents: 4, uniqueActors: 2, buckets: [{ at: PRODUCT_ANALYTICS_NOW - 3_600_000, events: 4, uniqueActors: 2 }] });
      }
      if (actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1) {
        const { dimension } = database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(input);
        return { rows: [{ key: dimension.kind === 'entry' ? '/landing' : dimension.kind, events: 2, uniqueActors: 2 }], hasMore: false };
      }
      if (actionId === database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1) {
        return { definition: { revision: funnelRevision, steps: funnelSteps },
          activeFunnelId: 'default', funnels: [{ id: 'default', name: 'Conversion', steps: funnelSteps }],
          steps: funnelSteps.map(({ event }, i) => ({
            index: i, event, actors: 2 - i, conversionFromStart: i ? 0.5 : 1,
            dropoffFromPrevious: i ? 0.5 : 0, medianSecondsFromPrevious: null,
          })) };
      }
      if (actionId === database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1) {
        const saved = database.TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelSet.input.parse(input);
        expect(saved.expectedRevision).toBe(funnelRevision);
        expect(saved).toMatchObject({ funnelId: 'default', name: 'Conversion' });
        if (saved.steps) funnelSteps = saved.steps.map(({ event }) => ({ event }));
        funnelRevision++;
        return { ok: true };
      }
      if (actionId === database.TELEMETRY_EVENTS_LIVE_ACTION_ID_V1) {
        return { buckets: [], activePages: [], recentEvents: [] };
      }
      if (actionId === database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1) {
        return { cohorts: [{ at: DAY_START, actors: 2, retention: [
          { dayOffset: 0, actors: 2, rate: 1 }, { dayOffset: 1, actors: null, rate: null },
          { dayOffset: 7, actors: null, rate: null }, { dayOffset: 30, actors: null, rate: null },
        ] }], stickiness: { dau: 2, wau: 2, mau: 2, dauOverWau: 1, dauOverMau: 1, wauOverMau: 1 } };
      }
      if (actionId === database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1) {
        database.TELEMETRY_ANALYTICS_SCHEMAS_V1.names.input.parse(input);
        return { events: [{ name: 'view', count: 10 }, { name: 'buy', count: 4 }], hasMore: false };
      }
      if (actionId === database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1) {
        database.TELEMETRY_ANALYTICS_SCHEMAS_V1.properties.input.parse(input);
        return { propertyKeys: ['plan', 'billing'], hasMore: false };
      }
      if (actionId === database.TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1) {
        return { status: 'inconclusive', reasons: ['previous_deployment_required'] };
      }
      throw new Error(`Unexpected Action: ${actionId}`);
    }, { scope: { serverId: 'server', accountId: 'account' }, collectorMachineId: 'collector',
      environmentId: 'env', serverIdentityId: 'server' }, async (input) => {
        calls.push({ actionId: 'deployments.receipts.list', input });
        return { ok: true, items: [{ v: 1, id: 'release-2', environmentId: 'env', targetLinkId: 'link',
          revision: 1, operation: 'deploy', state: 'succeeded', requestKey: 'key', requestedByAccountId: 'account',
          actionOperationId: 'operation', requestedAtMs: PRODUCT_ANALYTICS_NOW - 120_000,
          settledAtMs: PRODUCT_ANALYTICS_NOW - 60_000, contentArtifactId: null,
          contentHeaderVersion: 1, contentBodyVersion: 1 }], nextCursor: null };
    });
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    try {
      const tab = (window = { label: '24 h', ms: 86_400_000 }, refreshKey: number | null = null) => (
        <AppPresentationPlatformProvider><ModalProvider><CoreCollectionScope>
          <ProductAnalyticsTab reads={reads} active environmentName="production" collectorName="collector"
            window={window} refreshKey={refreshKey} collectorReadiness={null}
            endpoint={ENDPOINT} canEditFunnel />
        </CoreCollectionScope></ModalProvider></AppPresentationPlatformProvider>
      );
      const windowReads = () => calls.filter(call => !readsWindowBefore(call));
      const screen = await renderScreen(tab());
      await vi.waitFor(() => {
        expect(windowReads()).toHaveLength(4);
        expect(screen.findByTestId('project-deployments.telemetry.product.pages.row.path')).toBeTruthy();
        expect(screen.findByTestId(`project-deployments.telemetry.product.retention.cohort.${DAY_START}`)).toBeTruthy();
      });
      // Retention reads once, beside the page's reads, starting at midnight for the card's oldest cohort.
      expect(calls.filter(call => call.actionId === database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1)
        .map(call => call.input)).toEqual([{ serverId: 'server', environmentId: 'env',
        since: DAY_START - 30 * 86_400_000, until: PRODUCT_ANALYTICS_NOW, dayOffsets: [0, 1, 7, 30] }]);
      const dimensionsOf = (reads: typeof calls) => reads
        .filter(call => call.actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)
        .map(call => database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(call.input).dimension.kind);
      const dimensions = () => dimensionsOf(windowReads());
      expect(dimensions()).toEqual([]);
      // Each visible list reads the window before once.
      expect(dimensionsOf(calls.filter(readsWindowBefore)).sort()).toEqual(['browser', 'event', 'path', 'referrer']);
      expect(calls.filter(call => call.actionId === database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)).toEqual([{
        actionId: database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1,
        input: { serverId: 'server', environmentId: 'env', since: PRODUCT_ANALYTICS_NOW - 86_400_000,
          until: PRODUCT_ANALYTICS_NOW, bucketMs: 3_600_000, limit: expect.any(Number), includeVisitMetrics: true },
      }]);
      expect(calls.filter(call => call.actionId === 'deployments.receipts.list')).toHaveLength(1);
      expect(calls.filter(call => call.actionId === database.TELEMETRY_EVENTS_LIVE_ACTION_ID_V1)).toHaveLength(0);
      calls.length = 0;
      const funnel = 'project-deployments.telemetry.product.funnel';
      await act(async () => screen.pressByTestId(`${funnel}.edit`));
      await act(async () => screen.pressByTestId(`${funnel}.editor.save`));
      await vi.waitFor(() => expect(calls.map(call => call.actionId)).toContain(database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1));
      expect.soft(calls.map(call => call.actionId)).toEqual([
        database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1,
        database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1,
        database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
      ]);
      calls.length = 0;
      await act(async () => screen.pressByTestId('project-deployments.telemetry.product.pages.segment:entry'));
      expect(dimensions()).toEqual(['entry']);
      expect(windowReads()).toHaveLength(1);
      expect(dimensionsOf(calls)).toEqual(['entry', 'entry']);
      expect(screen.findByTestId('project-deployments.telemetry.product.pages.row./landing')).toBeTruthy();
      await layOutTrend(screen, 'project-deployments.telemetry.product');
      await act(async () => screen.pressByTestId('project-deployments.telemetry.product.trend.tag.release-2'));
      expect(calls.filter(call => call.actionId === database.TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1)
        .map(call => call.input)).toEqual([
          { serverId: 'server', environmentId: 'env', windowMs: 86_400_000, measure: { kind: 'product' }, funnelId: 'default' },
        ]);
      expect(screen.findByTestId('project-deployments.telemetry.product.inconclusive')).toBeTruthy();

      const retentionReads = () => calls.filter(call => call.actionId === database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1);
      const week = { label: '7 d', ms: 7 * 86_400_000 };
      calls.length = 0;
      await screen.update(tab(week));
      expect.soft(retentionReads()).toHaveLength(0);
      expect.soft(windowReads()).toHaveLength(3);
      expect(dimensions()).toEqual(['entry']);

      calls.length = 0;
      await act(async () => screen.pressByTestId('project-deployments.telemetry.product.pages.row./landing'));
      expect(windowReads()).toHaveLength(4);
      expect(retentionReads().map(call => call.input)).toEqual([expect.objectContaining({
        filters: [{ kind: 'path', operator: 'is', value: '/landing' }],
      })]);

      calls.length = 0;
      await screen.update(tab(week, PRODUCT_ANALYTICS_NOW));
      expect(windowReads()).toHaveLength(4);
      expect(retentionReads()).toHaveLength(1);
    } finally {
      now.mockRestore();
    }
  });

  it('shows the empty Funnel when its saved definition has no measured rows', async () => {
    const { reads } = productReads({ omitFunnelMeasurements: true });
    const screen = await renderScreen(productTab(reads));
    const funnel = 'project-deployments.telemetry.product.funnel';
    await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.none`)).not.toBeNull());
    expect(screen.findByTestId(`${funnel}.step.0`)).toBeNull();
  });

  it('switches named funnels with one funnel read, compares the chosen one, and creates and deletes funnels', async () => {
    const { reads, calls, funnels } = productReads();
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    try {
      const screen = await renderScreen(productTab(reads));
      const funnel = 'project-deployments.telemetry.product.funnel';
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.funnels:checkout`)).toBeTruthy());
      const stepTitle = () => textIn(screen.findByTestId(`${funnel}.step.0`));
      expect(stepTitle()).toContain('/pricing');

      calls.length = 0;
      await act(async () => screen.pressByTestId(`${funnel}.funnels:checkout`));
      await vi.waitFor(() => expect(stepTitle()).toContain('cart'));
      // One funnel read for the chosen funnel; the trend, breakdowns, retention and receipts keep their reads.
      expect(calls).toEqual([{ actionId: database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
        input: expect.objectContaining({ funnelId: 'checkout' }) }]);

      calls.length = 0;
      await layOutTrend(screen, 'project-deployments.telemetry.product');
      await act(async () => screen.pressByTestId('project-deployments.telemetry.product.trend.tag.release-2'));
      expect(calls.filter(call => call.actionId === database.TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1)
        .map(call => call.input)).toEqual([expect.objectContaining({ measure: { kind: 'product' }, funnelId: 'checkout' })]);
      await act(async () => {
        dispatchEscapeToLayerStack({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
      });

      calls.length = 0;
      await act(async () => screen.pressByTestId(`${funnel}.new`));
      await act(async () => screen.changeTextByTestId(`${funnel}.editor.name`, 'Trial'));
      await act(async () => screen.changeTextByTestId(`${funnel}.editor.event.0`, 'trial_started'));
      await act(async () => screen.changeTextByTestId(`${funnel}.editor.event.1`, 'trial_converted'));
      await act(async () => screen.pressByTestId(`${funnel}.editor.save`));
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.funnels:trial`)).toBeTruthy());
      expect(calls.map(call => [call.actionId, (call.input as { funnelId?: string }).funnelId])).toEqual([
        [database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1, undefined],
        [database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1, 'trial'],
        [database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1, 'trial'],
      ]);
      expect(funnels().map(entry => entry.name)).toEqual(['Signup', 'Checkout', 'Trial']);

      calls.length = 0;
      modal.spies.confirm.mockResolvedValueOnce(true);
      await act(async () => screen.pressByTestId(`${funnel}.edit`));
      await act(async () => screen.pressByTestId(`${funnel}.editor.delete`));
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.funnels:trial`)).toBeNull());
      expect(calls.map(call => call.input)).toEqual([
        expect.objectContaining({ limit: 50 }),
        expect.objectContaining({ funnelId: 'trial', delete: true }),
        expect.not.objectContaining({ funnelId: expect.anything() }),
      ]);
      expect(funnels().map(entry => entry.id)).toEqual(['signup', 'checkout']);
    } finally {
      now.mockRestore();
    }
  });

  it('shows a rejected funnel save and keeps the entered steps available for retry', async () => {
    let rejectSave = true;
    const { reads, funnels } = productReads({
      beforeRead: async (actionId) => {
        if (actionId === database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1 && rejectSave) {
          throw new HappyError('Home cannot be reached', true, { code: 'home_unreachable' });
        }
      },
    });
    const screen = await renderScreen(productTab(reads));
    const funnel = 'project-deployments.telemetry.product.funnel';
    const editor = `${funnel}.editor`;
    try {
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.new`)).toBeTruthy());
      await screen.pressByTestIdAsync(`${funnel}.new`);
      await act(async () => screen.changeTextByTestId(`${editor}.name`, 'Trial'));
      await act(async () => screen.changeTextByTestId(`${editor}.event.0`, 'trial_started'));
      await act(async () => screen.changeTextByTestId(`${editor}.event.1`, 'trial_converted'));
      await screen.pressByTestIdAsync(`${editor}.save`);
      expect(textIn(screen.findByTestId(`${editor}.failure`))).toContain(t('projects.deployments.unavailableTitle'));
      expect(funnels().some((definition) => definition.name === 'Trial')).toBe(false);

      rejectSave = false;
      await screen.pressByTestIdAsync(`${editor}.save`);
      await vi.waitFor(() => expect(screen.findByTestId(editor)).toBeNull());
      expect(funnels().at(-1)).toMatchObject({ name: 'Trial', steps: [
        { event: 'trial_started' }, { event: 'trial_converted' },
      ] });
    } finally {
      await screen.unmount();
    }
  });

  it('shows a rejected funnel save with a reload action for a changed Environment', async () => {
    let rejectSave = true;
    const { reads, funnels } = productReads({
      beforeRead: async (actionId) => {
        if (actionId === database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1 && rejectSave) {
          throw new HappyError('Environment changed', false, { code: 'deployment_conflict' });
        }
      },
    });
    const screen = await renderScreen(productTab(reads));
    const funnel = 'project-deployments.telemetry.product.funnel';
    const editor = `${funnel}.editor`;
    async function enterFunnel() {
      await screen.pressByTestIdAsync(`${funnel}.new`);
      await act(async () => screen.changeTextByTestId(`${editor}.name`, 'Trial'));
      await act(async () => screen.changeTextByTestId(`${editor}.event.0`, 'trial_started'));
      await act(async () => screen.changeTextByTestId(`${editor}.event.1`, 'trial_converted'));
      await screen.pressByTestIdAsync(`${editor}.save`);
    }
    try {
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.new`)).toBeTruthy());
      await enterFunnel();
      expect(textIn(screen.findByTestId(`${editor}.failure`))).toContain(t('projects.deployments.copy.refresh'));
      expect(funnels().some((definition) => definition.name === 'Trial')).toBe(false);

      rejectSave = false;
      await screen.pressByTestIdAsync(`${editor}.failure.action`);
      await vi.waitFor(() => expect(screen.findByTestId(editor)).toBeNull());
      await enterFunnel();
      await vi.waitFor(() => expect(funnels().at(-1)?.name).toBe('Trial'));
    } finally {
      await screen.unmount();
    }
  });

  it('preserves a saved event predicate when renaming a funnel or changing another step', async () => {
    const { reads, calls, funnels } = productReads();
    const screen = await renderScreen(productTab(reads));
    const funnel = 'project-deployments.telemetry.product.funnel';
    const predicate = { key: 'plan', value: 'pro' };
    try {
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.funnels:checkout`)).toBeTruthy());
      await screen.pressByTestIdAsync(`${funnel}.funnels:checkout`);
      await vi.waitFor(() => expect(textIn(screen.findByTestId(`${funnel}.step.0`))).toContain('cart'));
      await screen.pressByTestIdAsync(`${funnel}.edit`);
      await act(async () => screen.changeTextByTestId(`${funnel}.editor.name`, 'Paid checkout'));
      await screen.pressByTestIdAsync(`${funnel}.editor.save`);
      await vi.waitFor(() => expect(funnels()[1]).toMatchObject({
        name: 'Paid checkout', steps: [{ event: 'cart' }, { event: 'paid', propertyFilter: predicate }],
      }));
      const writes = () => calls.filter(({ actionId }) => actionId === database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1);
      expect(writes()[0]?.input).toEqual({ serverId: 'server', environmentId: 'env',
        expectedRevision: 3, funnelId: 'checkout', name: 'Paid checkout' });

      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.editor.save`)).toBeNull());
      await screen.pressByTestIdAsync(`${funnel}.edit`);
      await act(async () => screen.changeTextByTestId(`${funnel}.editor.event.0`, 'order_started'));
      await screen.pressByTestIdAsync(`${funnel}.editor.save`);
      await vi.waitFor(() => expect(funnels()[1]?.steps).toEqual([
        { event: 'order_started' }, { event: 'paid', propertyFilter: predicate },
      ]));
    } finally {
      await screen.unmount();
    }
  });

  it('writes and reopens a numeric property condition on a custom funnel step', async () => {
    const { reads, calls, funnels } = productReads();
    const screen = await renderScreen(productTab(reads));
    const funnel = 'project-deployments.telemetry.product.funnel';
    const editor = `${funnel}.editor`;
    const property = `${editor}.property.1`;
    try {
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.funnels:checkout`)).not.toBeNull());
      await screen.pressByTestIdAsync(`${funnel}.funnels:checkout`);
      await vi.waitFor(() => expect(textIn(screen.findByTestId(`${funnel}.step.0`))).toContain('cart'));
      await screen.pressByTestIdAsync(`${funnel}.edit`);

      expect(screen.findByTestId(`${property}.key`)?.props.value).toBe('plan');
      await act(async () => screen.changeTextByTestId(`${property}.key`, 'billing'));
      await screen.pressByTestIdAsync(`${property}.type:number`);
      expect(screen.findByTestId(`${editor}.save`)?.props.accessibilityState?.disabled).toBe(true);
      await act(async () => screen.changeTextByTestId(`${property}.value`, '2'));
      await screen.pressByTestIdAsync(`${editor}.save`);

      const writes = calls.filter(call => call.actionId === database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1);
      expect(writes).toHaveLength(1);
      const saved = database.TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelSet.input.parse(writes[0]?.input);
      expect(saved.steps?.[1]).toEqual({ event: 'paid', propertyFilter: { key: 'billing', value: 2 } });
      await vi.waitFor(() => expect(funnels()[1]?.steps[1]).toEqual(saved.steps?.[1]));
      await vi.waitFor(() => expect(screen.findByTestId(editor)).toBeNull());
    } finally {
      await screen.unmount();
    }

    const reopened = await renderScreen(productTab(reads));
    try {
      await vi.waitFor(() => expect(reopened.findByTestId(`${funnel}.funnels:checkout`)).not.toBeNull());
      await reopened.pressByTestIdAsync(`${funnel}.funnels:checkout`);
      await vi.waitFor(() => expect(textIn(reopened.findByTestId(`${funnel}.step.0`))).toContain('cart'));
      await reopened.pressByTestIdAsync(`${funnel}.edit`);
      expect(reopened.findByTestId(`${property}.key`)?.props.value).toBe('billing');
      expect(reopened.findByTestId(`${property}.value`)?.props.value).toBe('2');
      expect(reopened.findByTestId(`${property}.type:number`)?.props.accessibilityState?.selected).toBe(true);
    } finally {
      await reopened.unmount();
    }
  });

  it('hides the previous cohorts while the selected filter’s retention is pending', async () => {
    let finishRead!: () => void;
    const pending = new Promise<void>(resolve => { finishRead = resolve; });
    const { reads, calls } = productReads({
      beforeRead: async (actionId, input) => {
        if (actionId === database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1
          && database.TELEMETRY_ANALYTICS_SCHEMAS_V1.retention.input.parse(input).filters?.length) await pending;
      },
    });
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    const screen = await renderScreen(productTab(reads));
    const retention = 'project-deployments.telemetry.product.retention';
    const cohort = `${retention}.cohort.${DAY_START}`;
    try {
      await vi.waitFor(() => expect(screen.findByTestId(cohort)).not.toBeNull());
      await act(async () => screen.pressByTestId('project-deployments.telemetry.product.pages.row.path'));
      await vi.waitFor(() => expect(calls.filter(call => call.actionId === database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1)).toHaveLength(2));
      expect(screen.findByTestId(cohort)).toBeNull();
      await act(async () => finishRead());
      await vi.waitFor(() => expect(screen.findByTestId(cohort)).not.toBeNull());
    } finally {
      finishRead();
      await screen.unmount();
      now.mockRestore();
    }
  });

  it('shows a failed filtered retention read instead of the previous filter’s cohorts', async () => {
    const { reads, calls } = productReads({ retentionFailsWhenFiltered: true, filteredCustomEvents: 4 });
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    try {
      const screen = await renderScreen(productTab(reads));
      const retention = 'project-deployments.telemetry.product.retention';
      await vi.waitFor(() => expect(screen.findByTestId(`${retention}.cohort.${DAY_START}`)).toBeTruthy());
      await act(async () => screen.pressByTestId('project-deployments.telemetry.product.pages.row.path'));
      await vi.waitFor(() => expect(screen.findByTestId(`${retention}.unavailable`)).toBeTruthy());
      expect(screen.findByTestId(`${retention}.cohort.${DAY_START}`)).toBeNull();
      calls.length = 0;
      await screen.pressByTestIdAsync(`${retention}.unavailable-action`);
      await vi.waitFor(() => expect(calls.map(call => call.actionId)).toEqual([database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1]));
    } finally {
      now.mockRestore();
    }
  });

  it.each([4, 0])('shows filtered-empty only when the selection has no events (%i custom events)', async (total) => {
    const { reads } = productReads({ filteredCustomEvents: total });
    const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    const product = 'project-deployments.telemetry.product';
    try {
      await vi.waitFor(() => expect(screen.findByTestId(`${product}.pages.row.path`)).toBeTruthy());
      await screen.pressByTestIdAsync(`${product}.pages.row.path`);
      await vi.waitFor(() => expect(textIn(screen.findByTestId(`${product}.kpi.pageviews`))).toContain('0'));
      if (total === 0) {
        expect(screen.findByTestId(`${product}.filtered-empty`)).toBeTruthy();
      } else {
        expect(screen.findByTestId(`${product}.filtered-empty`)).toBeNull();
      }
    } finally { await screen.unmount(); }
  });

  it.each([
    { hasEvents: true, filtered: true },
    { hasEvents: true, filtered: false },
    { hasEvents: false, filtered: true },
    { hasEvents: false, filtered: false },
  ])('distinguishes an empty filter or period from first use ($hasEvents, $filtered)', async ({ hasEvents, filtered }) => {
    const fixture = createCaptureSqliteFixture();
    try {
      for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
      const store = createSqliteAnalyticsStore(fixture.db, () => undefined);
      const partition = 'product';
      if (hasEvents) {
        // Without a filter the visit lies before the shown period.
        const age = filtered ? 1_000 : 40 * 24 * 60 * 60 * 1_000;
        await store.ingest(partition, [{ id: 'page', name: '$pageview', path: '/home', at: Date.now() - age }]);
      }
      const { readAnalyticsOverview } = await import('../../../../../../../packages/plugins/telemetry/src/analytics/overview');
      const schemas = database.TELEMETRY_ANALYTICS_SCHEMAS_V1;
      const reads = createHostedAnalyticsReads({
        scope: { serverId: 'server', accountId: 'account' },
        serverIdentityId: 'server', environmentId: 'env', telemetryFunnel: null,
      }, {
        queryHostedAnalytics: async ({ operation, input }) => {
          if (operation === 'overview') return readAnalyticsOverview(store, { ...schemas.overview.input.parse(input), partition });
          if (operation === 'names') return store.listCatalog({ ...schemas.names.input.parse(input), partition, kind: 'names' });
          if (operation === 'retention') return store.queryRetention({ ...schemas.retention.input.parse(input), partition });
          throw new Error(`Unexpected analytics operation: ${operation}`);
        },
        readReceipts: async () => ({ ok: true, items: [], nextCursor: null }),
      });
      router.module.router.setParams({
        productFilters: filtered ? JSON.stringify([{ dimension: 'page', operator: 'is', value: '/missing' }]) : undefined,
      });
      const root = 'project-deployments.telemetry.product';
      const screen = await renderScreen(productTab(reads));
      try {
        if (hasEvents && !filtered) {
          await vi.waitFor(() => expect(textIn(screen.findByTestId(`${root}.kpi.pageviews`))).toContain('0'));
          expect(screen.findByTestId(`${root}.onboarding`)).toBeNull();
        } else if (hasEvents) {
          await vi.waitFor(() => expect(screen.findByTestId(`${root}.filtered-empty`)).not.toBeNull());
          expect(textIn(screen.findByTestId(`${root}.filter-line`))).toContain('/missing');
          await screen.pressByTestIdAsync(`${root}.clear-filters`);
          expect(router.spies.setParams).toHaveBeenLastCalledWith({ productFilters: undefined });
          await vi.waitFor(() => expect(textIn(screen.findByTestId(`${root}.kpi.pageviews`))).toContain('1'));
        } else {
          await vi.waitFor(() => expect(screen.findByTestId(`${root}.onboarding`)).not.toBeNull());
          expect(screen.findByTestId(`${root}.filtered-empty`)).toBeNull();
        }
      } finally {
        await screen.unmount();
      }
    } finally {
      fixture.close();
    }
  });

  it.each([false, true])('shows the funnel rate only when someone started (started: %s)', async (started) => {
    const fixture = createCaptureSqliteFixture();
    try {
      for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
      const store = createSqliteAnalyticsStore(fixture.db, () => undefined);
      const partition = 'product';
      const steps = [{ event: 'start' }, { event: 'buy' }];
      const at = Date.now() - 1_000;
      await store.ingest(partition, [
        { id: 'page', name: '$pageview', path: '/home', at, actorId: 'other' },
        { id: 'prior-start', name: 'start', at: at - 86_400_000, actorId: 'prior' },
        { id: 'prior-buy', name: 'buy', at: at - 86_400_000 + 1, actorId: 'prior' },
        ...(started ? [{ id: 'start', name: 'start', at, actorId: 'current' }] : []),
      ]);
      const { readAnalyticsOverview } = await import('../../../../../../../packages/plugins/telemetry/src/analytics/overview');
      const { readAnalyticsFunnel } = await import('../../../../../../../packages/plugins/telemetry/src/analytics/funnels');
      const schemas = database.TELEMETRY_ANALYTICS_SCHEMAS_V1;
      const reads = createHostedAnalyticsReads({
        scope: { serverId: 'server', accountId: 'account' },
        serverIdentityId: 'server', environmentId: 'env', telemetryFunnel: { revision: 1, steps },
      }, {
        queryHostedAnalytics: async ({ operation, input }) => {
          if (operation === 'overview') return readAnalyticsOverview(store, { ...schemas.overview.input.parse(input), partition });
          if (operation === 'funnel') return { definition: null, ...await readAnalyticsFunnel(store, {
            ...schemas.funnelRead.hostedInput.parse(input), partition, steps,
          }) };
          if (operation === 'retention') return store.queryRetention({ ...schemas.retention.input.parse(input), partition });
          throw new Error(`Unexpected analytics operation: ${operation}`);
        },
        readReceipts: async () => ({ ok: true, items: [], nextCursor: null }),
      });
      const screen = await renderScreen(productTab(reads));
      const root = 'project-deployments.telemetry.product';
      try {
        await vi.waitFor(() => expect(screen.findByTestId(`${root}.funnel.step.1`)).not.toBeNull());
        const funnel = textIn(screen.findByTestId(`${root}.funnel`));
        if (started) {
          expect(funnel).toContain('0%');
        } else {
          expect(funnel).not.toContain('0%');
          expect(funnel).toContain('—');
        }
      } finally {
        await screen.unmount();
      }
    } finally {
      fixture.close();
    }
  });

  it('offers the current card values in Add filter before a row is clicked', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    const { reads, calls } = productReads({
      readPath: async () => ({ rows: [{ key: '/pricing', events: 2, uniqueActors: 2 }], hasMore: false }),
    });
    const root = 'project-deployments.telemetry.product';
    const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    const fieldValues = (id: string) => {
      const filter: CollectionFilter = screen.findAll(node => node.props.testID === `${root}.filter-menu` && node.props.filter)[0]?.props.filter;
      return filter.model.availableFields.find(field => field.id === id)?.valueOptions?.map(option => option.value);
    };
    try {
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.pages.row./pricing`)).toBeTruthy());
      const initialReadCount = calls.length;
      expect.soft(fieldValues('page')).toContain('/pricing');
      expect(fieldValues('browser')).toContain('browser');
      expect(calls).toHaveLength(initialReadCount);
      await screen.pressByTestIdAsync(`${root}.devices.segment:os`);
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.devices.row.os`)).toBeTruthy());
      expect(fieldValues('os')).toContain('os');
      expect(fieldValues('browser')).toEqual([]);
      expect(calls.slice(initialReadCount).filter(call => !readsWindowBefore(call))).toEqual([
        { actionId: database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1, input: expect.objectContaining({ dimension: { kind: 'os' } }) },
      ]);
    } finally {
      await screen.unmount();
      now.mockRestore();
    }
  });

  it('pages the visible breakdown while its refreshed ranking is still loading', async () => {
    const fixture = createCaptureSqliteFixture();
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    const refresh = createDeferred<void>();
    const refreshedAt = PRODUCT_ANALYTICS_NOW + 2_000;
    try {
      for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
      const store = createSqliteAnalyticsStore(fixture.db, () => undefined);
      const partition = 'entry-pages';
      const paths = Array.from({ length: 10 }, (_, index) => `/article-${index}`);
      const promoted = paths[9]!;
      await store.ingest(partition, paths.map((path, index) => ({
        id: `page-${index}`, name: '$pageview', path, at: PRODUCT_ANALYTICS_NOW - 1_000, actorId: `reader-${index}`,
      })));
      const { reads, calls } = productReads({
        readEntry: async (input) => {
          if (input.until === refreshedAt && !input.offset) await refresh.promise;
          return store.queryBreakdown({ ...input, partition, dimension: { kind: 'entry' } });
        },
      });
      const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
      const card = 'project-deployments.telemetry.product.pages';
      const drawer = `${card}.drawer`;
      const entryReads = () => calls
        .filter(call => call.actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1 && !readsWindowBefore(call))
        .map(({ input }) => database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(input))
        .filter(({ dimension }) => dimension.kind === 'entry');
      try {
        await screen.pressByTestIdAsync(`${card}.segment:entry`);
        await vi.waitFor(() => expect(screen.findByTestId(`${card}.row.${paths[0]}`)).toBeTruthy());

        await store.ingest(partition, [{
          id: 'later-page', name: '$pageview', path: promoted, at: refreshedAt - 1_000, actorId: 'new-reader',
        }]);
        now.mockReturnValue(refreshedAt);
        await screen.update(productTab(reads, refreshedAt));
        await vi.waitFor(() => expect(entryReads().at(-1)?.until).toBe(refreshedAt));
        expect(screen.findByTestId(`${card}.row.${promoted}`)).toBeNull();

        const beforeOpen = entryReads().length;
        await screen.pressByTestIdAsync(`${card}.all`);
        expect(entryReads()).toHaveLength(beforeOpen);
        expect(screen.findByTestId(`${drawer}.row.${paths[0]}`)).toBeTruthy();
        await act(async () => refresh.resolve(undefined));
        await vi.waitFor(() => expect(screen.findByTestId(`${card}.row.${promoted}`)).toBeTruthy());
        await screen.pressByTestIdAsync(`${drawer}.more`);
        for (const path of paths) {
          expect(screen.findByTestId(`${drawer}.row.${path}`), path).toBeTruthy();
        }

        const modalId = modal.spies.show.mock.results.at(-1)?.value;
        expect(modalId).toBeDefined();
        await act(async () => { modal.module.Modal.hide(modalId!); });
        expect(screen.findByTestId(`${drawer}.search`)).toBeNull();
        await screen.pressByTestIdAsync(`${card}.all`);
        expect(screen.findByTestId(`${drawer}.row.${promoted}`)).toBeTruthy();
        await screen.pressByTestIdAsync(`${drawer}.more`);
        for (const path of paths) {
          expect(screen.findByTestId(`${drawer}.row.${path}`), path).toBeTruthy();
        }
      } finally {
        refresh.resolve(undefined);
        await act(async () => { modal.module.Modal.hideAll(); });
        await screen.unmount();
      }
    } finally {
      now.mockRestore();
      fixture.close();
    }
  });

  it('selects a Page filter from an All drawer row beyond the initial Analytics page', async () => {
    const fixture = createCaptureSqliteFixture();
    try {
      for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
      const store = createSqliteAnalyticsStore(fixture.db, () => undefined);
      const partition = 'product-pages';
      const lastPath = '/quarter-end-forecast';
      const paths = [...Array.from({ length: 30 }, (_, index) => `/article-${index}`), lastPath];
      const at = Date.now() - 1_000;
      expect(await store.ingest(partition, paths.map((path, index) => ({
        id: `page-${index}`, name: '$pageview', path, at, actorId: `visitor-${index}`,
      })))).toEqual({ accepted: 31 });
      const { reads, calls } = productReads({
        readPath: (input) => store.queryBreakdown({ ...input, partition, dimension: { kind: 'path' } }),
      });
      const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
      const root = 'project-deployments.telemetry.product';
      const drawer = `${root}.pages.drawer`;
      try {
        expect(screen.findByTestId(`${root}.pages.row./article-0`)).toBeTruthy();
        await screen.pressByTestIdAsync(`${root}.pages.all`);
        expect(screen.findByTestId(`${drawer}.search`)).toBeTruthy();
        await act(async () => screen.changeTextByTestId(`${drawer}.search`, 'quarter-end-forecast'));
        for (const offset of [8, 16, 24]) {
          await vi.waitFor(() => expect(screen.findByTestId(`${drawer}.more`), `continuation for offset ${offset}`).toBeTruthy());
          await screen.pressByTestIdAsync(`${drawer}.more`);
          expect(calls.some(({ actionId, input }) => actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1
            && database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(input).offset === offset)).toBe(true);
        }
        await vi.waitFor(() => expect(screen.findByTestId(`${drawer}.row.${lastPath}`), 'persisted last-page path').toBeTruthy());
        expect(screen.findByTestId(`${drawer}.more`)).toBeNull();
        await screen.pressByTestIdAsync(`${drawer}.row.${lastPath}`);
        await vi.waitFor(() => expect(screen.findByTestId(`${drawer}.search`)).toBeNull());
        const queries = calls.filter(call => call.actionId === database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1);
        expect(database.TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.input.parse(queries.at(-1)?.input).filters).toEqual([
          { kind: 'path', operator: 'is', value: lastPath },
        ]);
      } finally {
        await screen.unmount();
      }
    } finally {
      fixture.close();
    }
  });

  it('names a Release filter reopened from the URL and clears the product query selection', async () => {
    const { reads, calls } = productReads();
    const release = 'channel-2026.11.4';
    const root = 'project-deployments.telemetry.product';
    router.module.router.setParams({
      productFilters: JSON.stringify([{ dimension: 'release', operator: 'is', value: release }]),
    });
    const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    const overviewRequests = () => calls
      .filter(call => call.actionId === database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)
      .map(call => database.TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.input.parse(call.input));
    try {
      expect(overviewRequests()).toEqual([expect.objectContaining({
        filters: [{ kind: 'release', operator: 'is', value: release }],
      })]);
      const rail = screen.findByTestId(`${root}.filter-line`);
      expect(textIn(rail)).toContain(release);
      await screen.pressByTestIdAsync(`${root}.clear-all`);
      expect(router.spies.setParams).toHaveBeenLastCalledWith({ productFilters: undefined });
      expect(overviewRequests()).toHaveLength(2);
      expect(overviewRequests().at(-1)?.filters).toBeUndefined();
    } finally {
      await screen.unmount();
    }
  });

  it('retries Release continuation, preserves filters, and clears old choices for a new window', async () => {
    const fixture = createCaptureSqliteFixture();
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    try {
      for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
      const store = createSqliteAnalyticsStore(fixture.db, () => undefined);
      const partition = 'release-catalog';
      const versions = Array.from({ length: 10 }, (_, index) => `1.2.${index}`);
      const tenth = versions[9]!;
      const recent = '2.0.0';
      await store.ingest(partition, [...versions, recent].map((serviceVersion, index) => ({
        id: `purchase-${index}`, name: 'purchase', serviceVersion, actorId: `customer-${index}`,
        at: PRODUCT_ANALYTICS_NOW - (serviceVersion === recent ? 60_000 : 7_200_000),
      })));
      let failContinuation = true;
      const { reads, calls } = productReads({
        readRelease: (input) => {
          if (input.offset && failContinuation) {
            failContinuation = false;
            throw new HappyError('analytics_store_unavailable', false, { code: 'analytics_store_unavailable' });
          }
          return store.queryBreakdown({ ...input, partition, dimension: { kind: 'release' } });
        },
      });
      const eventFilter = { dimension: 'event', operator: 'is', value: 'purchase' };
      router.module.router.setParams({ productFilters: JSON.stringify([eventFilter]) });
      const chip = 'project-deployments.telemetry.product.release';
      const screen = await renderScreen(productTab(reads));
      const option = (version: string) => screen.findByTestId(`${chip}:${version}`);
      const action = (label: string) => screen.findByTestId(`${chip}.list`)?.findAll(node => {
        const { accessibilityLabel, children, onPress } = node.props;
        return typeof node.type === 'string' && typeof onPress === 'function' &&
          (accessibilityLabel === label || children === label);
      })[0];
      const releaseReads = () => calls
        .filter(({ actionId }) => actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)
        .map(({ input }) => database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(input))
        .filter(({ dimension }) => dimension.kind === 'release');
      try {
        expect(releaseReads()).toHaveLength(0);
        await screen.pressByTestIdAsync(chip);
        await vi.waitFor(() => expect(option(versions[0]!)).toBeTruthy());
        expect(option(tenth)).toBeNull();
        expect(releaseReads()).toHaveLength(1);
        expect(action(t('common.loadMore')), 'Release continuation').toBeTruthy();
        await act(async () => { action(t('common.loadMore'))!.props.onPress(); });
        await vi.waitFor(() => expect(action(t('common.retry'))).toBeTruthy());
        expect(option(versions[0]!)).toBeTruthy();
        expect(option(tenth)).toBeNull();
        await act(async () => { action(t('common.retry'))!.props.onPress(); });
        await vi.waitFor(() => expect(option(tenth)).toBeTruthy());
        expect(action(t('common.loadMore'))).toBeUndefined();
        expect(releaseReads()).toHaveLength(3);
        expect(releaseReads()[2]).toEqual(releaseReads()[1]);

        await screen.pressByTestIdAsync(`${chip}:${tenth}`);
        expect(JSON.parse(String(router.spies.setParams.mock.lastCall?.[0]?.productFilters))).toEqual([
          eventFilter, { dimension: 'release', operator: 'is', value: tenth },
        ]);
        await screen.pressByTestIdAsync(chip);
        await vi.waitFor(() => expect(option(versions[0]!)).toBeTruthy());
        expect(releaseReads().at(-1)?.filters).toEqual([{ kind: 'event', operator: 'is', value: 'purchase' }]);
        await screen.update(productTab(reads, null, true, { label: '1 h', ms: 3_600_000 }));
        await vi.waitFor(() => expect(option(recent)).toBeTruthy());
        expect(releaseReads().at(-1)).toMatchObject({ since: PRODUCT_ANALYTICS_NOW - 3_600_000 });
        expect(releaseReads().at(-1)?.offset ?? 0).toBe(0);
        expect(option(versions[0]!)).toBeNull();
        expect(option(tenth)).toBeTruthy();
      } finally {
        await screen.unmount();
      }
    } finally {
      now.mockRestore();
      fixture.close();
    }
  });

  it('loads the telemetry release catalog on opening the release chip and reopens the selected value', async () => {
    const version = 'sdk-canary-17';
    const { reads, calls } = productReads({ recordedRelease: version });
    const root = 'project-deployments.telemetry.product';
    const actions = (actionId: string) => calls.filter(call => call.actionId === actionId).map(call => call.input);
    const releaseReads = () => actions(database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)
      .map(input => database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(input))
      .filter(({ dimension }) => dimension.kind === 'release');
    const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    try {
      expect(actions('deployments.receipts.list')).toHaveLength(1);
      expect(releaseReads()).toHaveLength(0);
      expect(screen.findByTestId(`${root}.release`)).not.toBeNull();
      await screen.pressByTestIdAsync(`${root}.release`);
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.release:${version}`)).not.toBeNull());
      expect(releaseReads()).toMatchObject([{ dimension: { kind: 'release' } }]);
      await screen.pressByTestIdAsync(`${root}.release:${version}`);
      const filters = [{ dimension: 'release', operator: 'is', value: version }];
      expect(router.spies.setParams).toHaveBeenLastCalledWith({ productFilters: JSON.stringify(filters) });
      expect(actions(database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1).at(-1)).toMatchObject({
        filters: [{ kind: 'release', operator: 'is', value: version }],
      });
    } finally { await screen.unmount(); }
    const reopened = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    try {
      expect(textIn(reopened.findByTestId(`${root}.filter-line`))).toContain(version);
      await reopened.pressByTestIdAsync(`${root}.clear-all`);
      expect(actions(database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1).at(-1)).not.toHaveProperty('filters');
    } finally { await reopened.unmount(); }
  });

  it('preserves a numeric Property filter and a plain Event filter across URL reopen and clear', async () => {
    const { reads, calls } = productReads();
    const root = 'project-deployments.telemetry.product';
    router.module.router.setParams({ productFilters: JSON.stringify([
      { dimension: 'property', key: 'billing', operator: 'is_not', value: 2 },
      { dimension: 'event', operator: 'is', value: 'purchase' },
    ]) });
    const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    const overview = () => calls.filter(call => call.actionId === database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)
      .map(call => database.TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.input.parse(call.input));
    try {
      expect(overview()).toHaveLength(1);
      expect(overview()[0]?.filters).toEqual([
        { kind: 'property', key: 'billing', operator: 'is_not', value: 2 },
        { kind: 'event', operator: 'is', value: 'purchase' },
      ]);
      expect(textIn(screen.findByTestId(`${root}.filter-line`))).toContain('billing');
      await screen.pressByTestIdAsync(`${root}.clear-all`);
      expect(overview().at(-1)?.filters).toBeUndefined();
    } finally { await screen.unmount(); }
  });

  it('authors a typed analytics Property from the actual shared filter picker without idle catalog reads', async () => {
    const { reads, calls } = productReads();
    const root = 'project-deployments.telemetry.product';
    const eventFilter = { dimension: 'event', operator: 'is', value: 'purchase' };
    router.module.router.setParams({ productFilters: JSON.stringify([eventFilter]) });
    const mounted = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    const actions = (actionId: string) => calls.filter(call => call.actionId === actionId).map(call => call.input);
    const propertyReads = () => actions(database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)
      .map(input => database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(input))
      .filter(({ dimension }) => dimension.kind === 'property');
    try {
      expect(actions(database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1)).toHaveLength(0);
      expect(propertyReads()).toHaveLength(0);
      const filter: CollectionFilter = mounted.findAll(node => node.props.testID === `${root}.filter-menu` && node.props.filter)[0]?.props.filter;
      const menu = buildCollectionConditionMenu(filter, { query: '' });
      const open = [...menu.items, ...menu.groups.flatMap(group => group.items)]
        .find(item => item.id === `collection-filter:${JSON.stringify(['field', 'property'])}`)?.submenu?.content;
      expect(open, 'The Product filter menu offers a Property key and value picker').toBeDefined();
      let closed = false;
      const picker = await renderScreen(<>{open!({ close: () => { closed = true; }, maxHeight: 420 })}</>);
      try {
        expect(actions(database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1)).toHaveLength(1);
        expect(propertyReads()).toHaveLength(0);
        await picker.pressByTestIdAsync(`${root}.property-picker:properties:option:billing`);
        expect(propertyReads()).toMatchObject([{ dimension: { kind: 'property', key: 'billing', scalarValues: true },
          filters: [{ kind: 'event', operator: 'is', value: 'purchase' }] }]);
        await picker.pressByTestIdAsync(`${root}.property-picker:values:option:2`);
        expect(closed).toBe(true);
        const saved = router.spies.setParams.mock.lastCall?.[0]?.productFilters;
        expect(JSON.parse(String(saved))).toEqual([
          eventFilter, { dimension: 'property', key: 'billing', operator: 'is', value: 2 },
        ]);
        expect(actions(database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1).at(-1)).toMatchObject({
          filters: [{ kind: 'event', operator: 'is', value: 'purchase' },
            { kind: 'property', key: 'billing', operator: 'is', value: 2 }],
        });
      } finally { await picker.unmount(); }
    } finally { await mounted.unmount(); }
  });

  it('keeps an open Property picker on the same pages through an Overview push', async () => {
    const { reads, calls } = productReads({ pagedProperties: true });
    const root = 'project-deployments.telemetry.product';
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    const screen = await renderScreen(productTab(reads, PRODUCT_ANALYTICS_NOW));
    let closed = false;
    const content = () => {
      const filter: CollectionFilter = screen.findAll(node => node.props.testID === `${root}.filter-menu` && node.props.filter)[0]?.props.filter;
      const menu = buildCollectionConditionMenu(filter, { query: '' });
      const open = [...menu.items, ...menu.groups.flatMap(group => group.items)]
        .find(item => item.id === `collection-filter:${JSON.stringify(['field', 'property'])}`)?.submenu?.content;
      return <>{open!({ close: () => { closed = true; }, maxHeight: 420 })}</>;
    };
    const picker = await renderScreen(content());
    try {
      await picker.pressByTestIdAsync(`${root}.property-picker:properties:option:billing`);
      const more = picker.findAll(node => node.props.label === t('common.loadMore') && typeof node.props.onPress === 'function')[0];
      await act(async () => { more!.props.onPress(); });
      const secondPage = `${root}.property-picker:values:option:"2"`;
      expect(picker.findByTestId(secondPage)).toBeTruthy();

      now.mockReturnValue(PRODUCT_ANALYTICS_NOW + 1_000);
      await screen.update(productTab(reads, PRODUCT_ANALYTICS_NOW + 1_000));
      await picker.update(content());
      expect(picker.findByTestId(`${root}.property-picker:values:option:2`)).toBeTruthy();
      expect(picker.findByTestId(secondPage)).toBeTruthy();
      expect(calls.filter(({ actionId, input }) => actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1
        && database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(input).dimension.kind === 'property')).toHaveLength(2);
      await picker.pressByTestIdAsync(secondPage);
      expect(closed).toBe(true);
      expect(JSON.parse(String(router.spies.setParams.mock.lastCall?.[0]?.productFilters))).toEqual([
        { dimension: 'property', key: 'billing', operator: 'is', value: '2' },
      ]);

      const next = productReads({ pagedProperties: true });
      await screen.update(productTab(next.reads, PRODUCT_ANALYTICS_NOW + 1_000));
      await picker.update(content());
      expect(picker.findByTestId(`${root}.property-picker:values:option:2`)).toBeTruthy();
      expect(picker.findByTestId(secondPage)).toBeNull();
      const nextPages = next.calls.filter(({ actionId }) => actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)
        .map(({ input }) => database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(input))
        .filter(input => input.dimension.kind === 'property');
      expect(nextPages).toEqual([expect.objectContaining({ offset: 0 })]);
    } finally {
      now.mockRestore();
      await picker.unmount();
      await screen.unmount();
    }
  });

  it('keeps the filter model when only Live now changes', async () => {
    const data = createProductAnalyticsFixture();
    const filters: Filters = [];
    const onFiltersChange = () => undefined;
    const screen = await renderScreen(view({ data, filters, onFiltersChange }));
    const filterModel = () => screen.findAll(node => node.props.testID === `${TEST_ID}.filter-menu` && node.props.filter)[0]?.props.filter;
    const before = filterModel();
    expect(before).toBeTruthy();
    const minutes = data.live!.minutes.map((bucket, index, buckets) => index === buckets.length - 1
      ? { ...bucket, visitors: (bucket.visitors ?? 0) + 1 } : bucket);
    await screen.update(view({ data: { ...data, live: { ...data.live!, minutes } }, filters, onFiltersChange }));
    expect(filterModel()).toBe(before);
  });

  it('switches the trend to the pressed KPI in place', async () => {
    const screen = await renderScreen(view());
    expect(selectedOf(screen, 'visitors')).toBe(true);
    await act(async () => {
      screen.pressByTestId(`${TEST_ID}.kpi.pageviews`);
    });
    expect(selectedOf(screen, 'pageviews')).toBe(true);
    expect(selectedOf(screen, 'visitors')).toBe(false);
    // The chart now reads the chosen metric; the strip and the card keep their nodes (no remount of the page).
    expect(
      screen.findByTestId(`${TEST_ID}.trend.chart`)?.props.accessibilityLabel,
    ).toContain('Pageviews');
  });

  it('filters the page from a breakdown row, and the same row takes it off again', async () => {
    const seen: Filters[] = [];
    // The host owns the filters (the page URL); the harness holds them as the host would.
    function Host() {
      const [filters, setFilters] = React.useState<Filters>([]);
      return view({ filters, onFiltersChange: next => { seen.push(next); setFilters(next); } });
    }
    const screen = await renderScreen(<Host />);
    await act(async () => { screen.pressByTestId(`${TEST_ID}.pages.row./pricing`); });
    expect(seen.at(-1)).toEqual([{ dimension: 'page', operator: 'is', value: '/pricing' }]);
    expect(screen.findByTestId(`${TEST_ID}.pages.row./pricing`)?.props['aria-pressed']).toBe(true);
    await act(async () => { screen.pressByTestId(`${TEST_ID}.pages.row./pricing`); });
    expect(seen.at(-1)).toEqual([]);
  });

  it('keeps one condition per dimension through the shared filter model, flipping is to is not in place', () => {
    const data = createProductAnalyticsFixture();
    const start: Filters = [
      { dimension: 'source', operator: 'is', value: 'x.com' },
    ];
    const model = buildProductConditionModel(data, start);
    expect(
      model.rows.map((row) => [row.fieldId, row.operator, row.values]),
    ).toEqual([['source', 'is', ['x.com']]]);
    expect(
      model.availableFields.find((field) => field.id === 'source')?.operators,
    ).toEqual(['is', 'is_not']);
    const flipped = applyProductConditionEdit(start, {
      type: 'change',
      rowId: model.rows[0]!.id,
      condition: { fieldId: 'source', operator: 'is_not', values: ['x.com'] },
    });
    expect(flipped).toEqual([
      { dimension: 'source', operator: 'is_not', value: 'x.com' },
    ]);
    const replaced = applyProductConditionEdit(flipped, {
      type: 'add',
      condition: { fieldId: 'source', operator: 'is', values: ['github.com'] },
    });
    expect(replaced).toEqual([
      { dimension: 'source', operator: 'is', value: 'github.com' },
    ]);
    expect(
      applyProductConditionEdit(replaced, {
        type: 'remove',
        rowId: JSON.stringify(['source', 'is']),
      }),
    ).toEqual([]);
  });

  it('keeps ordinary Funnel and Page readings out of a comparison without paired coverage', async () => {
    const data = createProductAnalyticsFixture();
    const live = data.markers.find(marker => marker.live)!;
    const previous = data.markers.find(marker => marker.id !== live.id)!;
    const before = { since: live.at - 60_000, until: live.at };
    const after = { since: live.at, until: live.at + 60_000 };
    const readTrend = async (window: { since: number }) => ({
      totalEvents: window.since < live.at ? 7 : 11, uniqueActors: 2, buckets: [],
    });
    const readEventBreakdown = async (window: { since: number }) => ({
      rows: [{ key: '$pageview', events: (await readTrend(window)).totalEvents, uniqueActors: 2 }],
      hasMore: false,
    });
    const comparison = await compareProductRegression({
      resolved: { basis: { liveDeploymentId: live.id, previousDeploymentId: previous.id }, windows: [before, after] },
      kind: 'product',
      invokedAtMs: PRODUCT_ANALYTICS_NOW,
      signal: new AbortController().signal,
      readTrend,
      readEventBreakdown,
      readProductWindow: async window => ({
        trend: await readTrend(window),
        breakdowns: { path: null, referrer: null, event: await readEventBreakdown(window), browser: null, device: null },
      }),
    });
    const reads = createTelemetryCaptureReads(async ({ actionId }) => {
      expect(actionId).toBe(database.TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1);
      return JSON.parse(JSON.stringify(comparison));
    }, { scope: { serverId: 'server', accountId: 'account' }, collectorMachineId: 'collector',
      environmentId: 'env', serverIdentityId: 'server' });
    const impact = await readProductImpact(reads, live, data.markers, 7 * 86_400_000, null);
    expect(impact).toMatchObject({ kind: 'compared', metrics: expect.arrayContaining([{ id: 'events', before: 7, after: 11 }]) });
    const readImpact = vi.fn(() => Promise.resolve(impact));
    const screen = await renderScreen(view({ data, readImpact }));
    try {
      expect(screen.findByTestId(`${TEST_ID}.funnel.step.0`)).not.toBeNull();
      expect(screen.findByTestId(`${TEST_ID}.pages.row./pricing`)).not.toBeNull();
      await layOutTrend(screen);
      await act(async () => {
        screen.pressByTestId(`${TEST_ID}.trend.tag.${live.id}`);
      });
      expect(readImpact).toHaveBeenCalledWith(expect.objectContaining({ id: live.id, live: true }), expect.any(AbortSignal));
      expect(screen.findByTestId(`${TEST_ID}.impact-line`)).not.toBeNull();
      expect(screen.findByTestId(`${TEST_ID}.kpi.impact.events`)).not.toBeNull();
      expect.soft(screen.findByTestId(`${TEST_ID}.funnel.step.0`)).toBeNull();
      expect.soft(screen.findByTestId(`${TEST_ID}.pages.row./pricing`)).toBeNull();
      expect(screen.findByTestId(`${TEST_ID}.funnel.comparison-unavailable`)).not.toBeNull();
      expect(screen.findByTestId(`${TEST_ID}.pages.comparison-unavailable`)).not.toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('shows the two observed release intervals and compared Funnel facts from stored events', async () => {
    const data = createProductAnalyticsFixture();
    const day = 86_400_000;
    const hour = 3_600_000;
    const invokedAt = PRODUCT_ANALYTICS_NOW;
    const live = { ...data.markers.find(marker => marker.live)!, at: invokedAt - 3 * day + 3 * hour };
    const previous = data.markers[0]!;
    const markers = [previous, live];
    const resolved = await resolveDeploymentRegression({
      readPage: async () => ({
        items: [live, previous].map(marker => ({
          v: 1, id: marker.id, environmentId: 'env', targetLinkId: 'link', revision: 1,
          operation: 'deploy', state: 'succeeded', requestKey: marker.id, requestedByAccountId: 'account',
          actionOperationId: 'operation', requestedAtMs: marker.at - 1_000, settledAtMs: marker.at,
          contentArtifactId: null, contentHeaderVersion: 1, contentBodyVersion: 1,
        })),
        nextCursor: null,
      }),
      readSource: async id => ({
        label: { kind: 'repository', sha: (id === live.id ? 'b' : 'a').repeat(40) }, projectSourceId: 'repository',
      }),
      servingDeploymentId: live.id,
      windowMs: day,
      invokedAtMs: invokedAt,
    });
    if (!('windows' in resolved)) throw new Error('The previous and serving release must have comparable coverage');
    const [before, after] = resolved.windows;
    expect(before).toEqual({ since: live.at - day, until: live.at });
    expect(after).toEqual({ since: invokedAt - day, until: invokedAt });
    expect(after.since).toBeGreaterThan(before.until);

    const fixture = createCaptureSqliteFixture();
    try {
      for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
      const store = createSqliteAnalyticsStore(fixture.db, () => undefined);
      const partition = 'product-impact-intervals';
      const steps = [{ event: 'cart' }, { event: 'paid' }];
      expect(await store.ingest(partition, [
        { id: 'b1', at: before.since + 1_000, name: 'cart', actorId: 'before-one' },
        { id: 'b2', at: before.since + 21_000, name: 'paid', actorId: 'before-one' },
        { id: 'b3', at: before.since + 2_000, name: 'cart', actorId: 'before-drop' },
        { id: 'gap', at: before.until + 1_000, name: 'cart', actorId: 'outside-both' },
        { id: 'a1', at: after.since + 1_000, name: 'cart', actorId: 'after-one' },
        { id: 'a2', at: after.since + 16_000, name: 'paid', actorId: 'after-one' },
      ])).toEqual({ accepted: 6 });
      const readTrend = (window: { since: number; until: number; bucketMs: number }) =>
        store.queryTrend({ ...window, partition });
      const readEventBreakdown = (window: { since: number; until: number; limit?: number; offset?: number }) =>
        store.queryBreakdown({ limit: productAnalyticsBreakdownLimit, ...window, partition, dimension: { kind: 'event' } });
      const comparison = await compareProductRegression({
        resolved,
        kind: 'product',
        invokedAtMs: invokedAt,
        signal: new AbortController().signal,
        readTrend,
        readEventBreakdown,
        readProductWindow: async window => ({
          trend: await readTrend(window),
          breakdowns: { path: null, referrer: null, event: await readEventBreakdown(window), browser: null, device: null },
        }),
        readFunnel: window => store.queryFunnel({ ...window, partition, steps }),
      });
      const reads = createTelemetryCaptureReads(async ({ actionId }) => {
        expect(actionId).toBe(database.TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1);
        return JSON.parse(JSON.stringify(comparison));
      }, { scope: { serverId: 'server', accountId: 'account' }, collectorMachineId: 'collector',
        environmentId: 'env', serverIdentityId: 'server' });
      const impact = await readProductImpact(reads, live, markers, day, null);
      expect(impact).toMatchObject({
        kind: 'compared',
        metrics: expect.arrayContaining([
          { id: 'events', before: 3, after: 2 },
          { id: 'conversionRate', before: 0.5, after: 1 },
        ]),
        repositoryComparison: { projectSourceId: 'repository', beforeSha: 'a'.repeat(40), afterSha: 'b'.repeat(40) },
      });

      const screen = await renderScreen(view({ data: { ...data, markers }, readImpact: () => Promise.resolve(impact) }));
      try {
        await layOutTrend(screen);
        await screen.pressByTestIdAsync(`${TEST_ID}.trend.tag.${live.id}`);
        expect(screen.findByTestId(`${TEST_ID}.impact-line`)).not.toBeNull();
        await layOutTrend(screen);
        const date = (at: number) => new Intl.DateTimeFormat(getPreferredLanguage(), {
          month: 'short', day: 'numeric',
        }).format(at);
        expect.soft(textIn(screen.findByTestId(`${TEST_ID}.trend.impact.window.before`))).toContain(date(before.since));
        expect.soft(textIn(screen.findByTestId(`${TEST_ID}.trend.impact.window.after`))).toContain(date(after.since));
        expect.soft(screen.findByTestId(`${TEST_ID}.funnel.step.0`)?.props.accessibilityLabel).toContain('2 → 1');
        const funnel = textIn(screen.findByTestId(`${TEST_ID}.funnel`));
        expect.soft(funnel).toContain(formatProductMedian(20, getPreferredLanguage()));
        expect.soft(funnel).toContain(formatProductMedian(15, getPreferredLanguage()));
      } finally { await screen.unmount(); }
    } finally { fixture.close(); }
  });

  it.each([true, false])('opens the live deploy comparison and returns to the trend (comparison series: %s)', async (hasSeries) => {
    const fixture = createProductImpactFixture();
    if (fixture.kind !== 'compared') throw new Error('Expected a measured comparison');
    const readImpact = vi.fn<NonNullable<ViewProps['readImpact']>>(() =>
      Promise.resolve({ ...fixture, trend: hasSeries ? fixture.trend : [] }),
    );
    const screen = await renderScreen(view({ readImpact }));
    await layOutTrend(screen);
    expect(
      screen.findByTestId(`${TEST_ID}.kpi.impact.conversionRate`),
    ).toBeNull();
    await act(async () => {
      screen.pressByTestId(`${TEST_ID}.trend.tag.receipt-142`);
    });
    expect(readImpact).toHaveBeenCalledTimes(1);
    expect(readImpact.mock.calls[0]![0]).toMatchObject({
      version: 'v1.4.2',
      live: true,
    });
    // Every card below reads the compare result's before → after rows; the filter line names the pair.
    expect(
      screen.findByTestId(`${TEST_ID}.kpi.impact.conversionRate`),
    ).not.toBeNull();
    expect(screen.findByTestId(`${TEST_ID}.impact-line`)).not.toBeNull();
    expect(screen.findByTestId(`${TEST_ID}.trend`) !== null).toBe(hasSeries);
    expect(
      screen.findByTestId(`${TEST_ID}.pages.row./checkout`),
    ).not.toBeNull();
    await act(async () => {
      dispatchEscapeToLayerStack({
        key: 'Escape',
        preventDefault() {},
        stopPropagation() {},
      });
    });
    expect(
      screen.findByTestId(`${TEST_ID}.kpi.impact.conversionRate`),
    ).toBeNull();
    expect(screen.findByTestId(`${TEST_ID}.filter-line`)).not.toBeNull();
    expect(screen.findByTestId(`${TEST_ID}.trend.vs-previous`)).not.toBeNull();
  });

  it('lets the person choose an exact older receipt from its marker cluster before navigating', async () => {
    const data = createProductAnalyticsFixture();
    const olderAt = data.trend[5]!.at;
    const receipt = (id: string, at: number, state: 'succeeded' | 'running_unverified' | 'failed' = 'succeeded') => ({
      v: 1 as const, id, environmentId: 'env', targetLinkId: 'link',
      revision: 1, operation: 'deploy' as const, state,
      requestKey: id, requestedByAccountId: 'account', actionOperationId: id,
      requestedAtMs: at - 1_000, settledAtMs: at, contentArtifactId: null,
      contentHeaderVersion: 1, contentBodyVersion: 1,
    });
    // An app without a health check settles as running; a failed deploy never became a release.
    const receipts = [
      receipt('serving', data.trend.at(-2)!.at),
      receipt('failed', olderAt + 2_000, 'failed'),
      receipt('previous-2', olderAt + 1_000),
      receipt('previous-1', olderAt, 'running_unverified'),
    ];
    const reads = createTelemetryCaptureReads(async () => { throw new Error('No chart reads expected'); }, {
      scope: { serverId: 'server', accountId: 'account' }, collectorMachineId: 'collector',
      environmentId: 'env', serverIdentityId: 'server',
    }, async ({ state }) => ({ ok: true, items: receipts.filter(item => state === undefined || item.state === state), nextCursor: null }));
    const markers = await readProductMarkers(reads, 'serving', new AbortController().signal, 'en');
    expect(markers.map(({ id }) => id)).toEqual(['serving', 'previous-2', 'previous-1']);
    // People tell releases apart by when they went out, not by a receipt id.
    expect(markers[0]!.version).toBe(new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(data.trend.at(-2)!.at));
    const onOpenRelease = vi.fn();
    const readImpact = vi.fn(async () => createProductImpactFixture());
    const screen = await renderScreen(view({ data: { ...data, markers }, onOpenRelease, readImpact }));
    try {
      await layOutTrend(screen);
      await screen.pressByTestIdAsync(`${TEST_ID}.trend.tag.previous-2`);
      expect(onOpenRelease, 'opening a cluster must wait for the person to choose a receipt').not.toHaveBeenCalled();
      expect(screen.findByTestId(`${TEST_ID}.trend.release.previous-2`)).not.toBeNull();
      await screen.pressByTestIdAsync(`${TEST_ID}.trend.release.previous-1`);
      await vi.waitFor(() => expect(onOpenRelease).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'previous-1' })));
      expect(readImpact).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });

  it('renders the owner’s typed inconclusive reason instead of a comparison', async () => {
    const screen = await renderScreen(
      view({
        readImpact: () =>
          Promise.resolve({
            kind: 'inconclusive',
            reason: 'previous_deployment_required',
            version: 'v1.0.0',
            previousVersion: null,
            sinceMs: 60_000,
            previousLiveMs: null,
          }),
      }),
    );
    await layOutTrend(screen);
    await act(async () => {
      screen.pressByTestId(`${TEST_ID}.trend.tag.receipt-142`);
    });
    expect(screen.findByTestId(`${TEST_ID}.inconclusive`)?.props).toBeDefined();
    expect(
      screen.findByTestId(`${TEST_ID}.kpi.impact.conversionRate`),
    ).toBeNull();
  });

  it('retains the signed refusal code and shows how to reopen release impact', async () => {
    const { reads, calls } = productReads({
      compare: () => ({ ok: false, errorCode: 'invalid_envelope', error: 'invalid_envelope' }),
    });
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    const screen = await renderScreen(productTab(reads));
    const product = 'project-deployments.telemetry.product';
    try {
      await layOutTrend(screen, product);
      await screen.pressByTestIdAsync(`${product}.trend.tag.release-2`);
      await vi.waitFor(() => {
        expect(screen.findAll(node => node.props.testID === `${product}.impact-failed`
          && node.props.diagnosticCode === 'invalid_envelope')).not.toHaveLength(0);
      });
      expect(screen.getTextContent()).toMatch(/update.*home.*daemon.*try again/i);
      expect(calls.filter(call => call.actionId === database.TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1)).toHaveLength(1);
    } finally {
      now.mockRestore();
      await screen.unmount();
    }
  });

  it('opens Live now from the live count with the last 30 minutes', async () => {
    const screen = await renderScreen(view());
    expect(screen.findByTestId(`${TEST_ID}.live.panel`)).toBeNull();
    await act(async () => {
      screen.pressByTestId(`${TEST_ID}.live`);
    });
    expect(screen.findByTestId(`${TEST_ID}.live.panel`)).not.toBeNull();
    // The panel's chart owns its 30 one-minute buckets: −30 m → now.
    expect(screen.findByTestId(`${TEST_ID}.live.panel.bars`)?.props.accessibilityLabel).toContain('Live now');
    expect(screen.findByTestId(`${TEST_ID}.live.panel.readout`)).not.toBeNull();
    await act(async () => {
      screen.pressByTestId(`${TEST_ID}.live.panel.close`);
    });
    expect(screen.findByTestId(`${TEST_ID}.live.panel`)).toBeNull();
  });

  it('shows the green dot only while somebody is there, else the last visit', async () => {
    const live = createProductAnalyticsFixture();
    const screen = await renderScreen(view());
    expect(screen.findByTestId(`${TEST_ID}.live.dot`)).not.toBeNull();
    await screen.update(view({ data: { ...live, live: null, lastEventAt: PRODUCT_ANALYTICS_NOW - 3_600_000 }, onLiveOpenChange: () => undefined }));
    expect(screen.findByTestId(`${TEST_ID}.live.dot`)).toBeNull();
    expect(screen.findByTestId(`${TEST_ID}.live`)?.props.accessibilityLabel).toContain('Last visit');
  });

  it('says an empty Sources or Events card in one sentence, without columns or a way to a view of nothing', async () => {
    const data = createProductAnalyticsFixture();
    const none = { rows: [], total: 0 };
    const screen = await renderScreen(view({ data: { ...data, breakdowns: { ...data.breakdowns,
      sources: { referrers: none, utmSource: none, campaign: none } } } }));
    const text = textIn(screen.findByTestId(`${TEST_ID}.sources`));
    expect(text).toContain(t('deploymentTelemetry.product.cards.empty.sources'));
    expect(text).not.toContain(t('deploymentTelemetry.product.cards.columns.visitors'));
    expect(screen.findByTestId(`${TEST_ID}.pages.empty`)).toBeNull();
  });

  it('uses the scrubbed minute clock, visitors and throughput from the real Live Now observation', async () => {
    const fixture = createCaptureSqliteFixture();
    const minute = 60_000;
    const readAt = Math.floor(PRODUCT_ANALYTICS_NOW / minute) * minute;
    const older = readAt - 4 * minute;
    const anonymous = older - minute;
    try {
      for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
      const publish = vi.fn();
      const analytics = createSqliteAnalyticsStore(fixture.db, publish);
      const partition = 'live-scrub';
      const event = (id: string, actorId: string, at: number) => ({ id, actorId, at, name: '$pageview', path: '/pricing' });
      expect(await analytics.ingest(partition, [
        event('old-1', 'old-visitor', older + 1), event('old-2', 'old-visitor', older + 2), event('old-3', 'old-visitor', older + 3),
        ...Array.from({ length: 5 }, (_, i) => event(`current-${i}`, `visitor-${i % 2}`, readAt + i + 1)),
        { id: 'anonymous-1', at: anonymous + 1, name: '$pageview', path: '/without-actor' },
        { id: 'anonymous-2', at: anonymous + 2, name: '$pageview', path: '/without-actor' },
      ])).toEqual({ accepted: 10 });
      expect(publish).toHaveBeenCalledExactlyOnceWith(partition);
      const result = await analytics.queryLive({ partition, until: readAt + 10_000 });
      const now = readAt + 4 * minute;
      const live = readProductLiveSnapshot(new TextEncoder().encode(JSON.stringify({ result })));
      const screen = await renderScreen(view({ data: createProductAnalyticsFixture({ live }), now }));
      try {
        await screen.pressByTestIdAsync(`${TEST_ID}.live`);
        const panel = `${TEST_ID}.live.panel`;
        const chart = screen.findAll((node) => node.props.testID === `${panel}.bars` && typeof node.props.onLayout === 'function')[0];
        await act(async () => invokeTestInstanceHandler(chart, 'onLayout', { nativeEvent: { layout: { x: 0, y: 0, width: 680, height: 120 } } }, 'Live Now bars'));
        const textOf = (node: TestNode): string => node.children.map(child =>
          typeof child === 'string' ? child : textOf(child),
        ).join('');
        const readout = () => textOf(screen.findByTestId(`${panel}.readout`)!);
        const visitors = t('deploymentTelemetry.product.live.activeVisitors');
        const throughput = t('deploymentTelemetry.product.live.eventsPerMinute');
        expect(readout()).toContain(`2${visitors}5${throughput}`);
        expect.soft(textOf(screen.findByTestId(panel)!)).toContain('/without-actor—');
        await screen.pressByTestIdAsync(`${panel}.bars-bucket-${anonymous}`);
        expect.soft(readout()).toContain(`—${visitors}2${throughput}`);
        const historical = screen.findAll(node => typeof node.props.testID === 'string'
          && node.props.testID.startsWith(`${panel}.bars-bucket-`)
          && typeof node.props.accessibilityLabel === 'string'
          && node.props.accessibilityLabel.endsWith(`${visitors} 1`))[0];
        expect(historical).toBeDefined();
        await screen.pressByTestIdAsync(historical!.props.testID);
        const clock = new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' }).format(older);
        expect.soft(readout()).toContain(`1${visitors}3${throughput}`);
        expect(readout()).toContain(clock);
        await analytics.ingest(partition, [
          { id: 'later-anonymous', at: readAt + minute + 1, name: '$pageview', path: '/without-actor' },
        ]);
        const next = await analytics.queryLive({ partition, until: readAt + minute + 10_000 });
        const nextLive = readProductLiveSnapshot(new TextEncoder().encode(JSON.stringify({ result: next })));
        await screen.update(view({ data: createProductAnalyticsFixture({ live: nextLive }), now: now + minute }));
        expect.soft(screen.findByTestId(`${TEST_ID}.live`)?.props.accessibilityLabel).toContain('Last visit');
        expect.soft(screen.findByTestId(`${TEST_ID}.live.dot`)).toBeNull();
        expect(readout()).toContain(`1${visitors}3${throughput}`);
        expect(readout()).toContain(clock);
      } finally {
        await screen.unmount();
      }
    } finally {
      fixture.close();
    }
  });

  it('shows the zero-setup snippet until the first event, never the overview', async () => {
    const screen = await renderScreen(
      view({
        data: createProductAnalyticsFixture({
          readiness: 'waiting_for_first_data',
          live: null,
        }),
      }),
    );
    expect(screen.findByTestId(`${TEST_ID}.onboarding`)).not.toBeNull();
    expect(screen.findByTestId(`${TEST_ID}.kpi`)).toBeNull();
  });

  it('shows monthly cohorts and active counts with an anonymous Overview', async () => {
    const retention = createProductRetentionFixture();
    const screen = await renderScreen(view({
      data: createProductAnalyticsFixture({ actorsAvailable: false }),
      retention: { kind: 'ready', retention },
    }));
    const text = (id: string) => textIn(screen.findByTestId(`${TEST_ID}.retention.${id}`));
    expect(text('dau')).toContain('6,184');
    expect(text('wau')).toContain('31,420');
    expect(text('mau')).toContain('92,730');
    expect(text('stickiness')).toContain('6.7%');
    const today = retention.cohorts[0]!;
    const weekOld = retention.cohorts[7]!;
    // Today's cohort has only D0; a week-old cohort has D7 but not D30.
    expect(text(`cohort.${today.at}.d0`)).toBe('100%');
    expect(text(`cohort.${today.at}.d1`)).toBe('—');
    expect(text(`cohort.${weekOld.at}.d7`)).toMatch(/^\d+%$/);
    expect(text(`cohort.${weekOld.at}.d30`)).toBe('—');
    // The newest eight days stand; the rest open on demand.
    const oldest = retention.cohorts.at(-1)!;
    expect(screen.findByTestId(`${TEST_ID}.retention.cohort.${retention.cohorts[8]!.at}`)).toBeNull();
    await act(async () => screen.pressByTestId(`${TEST_ID}.retention.more`));
    expect(text(`cohort.${oldest.at}.d30`)).toMatch(/^\d+(\.\d)?%$/);
  });

  it('says why retention is empty in one quiet line', async () => {
    const empty = createProductRetentionFixture();
    const none = await renderScreen(view({ retention: { kind: 'ready', retention: { ...empty, cohorts: [], dau: 0, wau: 0, mau: 0, stickiness: null } } }));
    expect(none.findByTestId(`${TEST_ID}.retention.empty`)).not.toBeNull();
    expect(none.findByTestId(`${TEST_ID}.retention.table`)).toBeNull();
    await none.unmount();
    const anonymous = await renderScreen(view({
      data: createProductAnalyticsFixture({ actorsAvailable: false }),
      retention: { kind: 'ready', retention: { ...empty, cohorts: [], dau: 0, wau: 0, mau: 0, stickiness: null } },
    }));
    expect(anonymous.findByTestId(`${TEST_ID}.retention.no-actors`)).not.toBeNull();
    expect(textIn(anonymous.findByTestId(`${TEST_ID}.retention.dau`))).toContain('0');
    expect(textIn(anonymous.findByTestId(`${TEST_ID}.retention.mau`))).toContain('0');
    expect(anonymous.findByTestId(`${TEST_ID}.retention.table`)).toBeNull();
  });

  it('reads no retention before the first event', async () => {
    const calls: string[] = [];
    const reads = createTelemetryCaptureReads(async ({ actionId }) => {
      calls.push(actionId);
      if (actionId === database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1) return machineOverview({ totalEvents: 0, uniqueActors: null, buckets: [] }, { empty: true });
      if (actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1) return { rows: [], hasMore: false };
      if (actionId === database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1) return { events: [], hasMore: false };
      if (actionId === database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1) return { definition: null, steps: [] };
      throw new Error(`Unexpected Action: ${actionId}`);
    }, { scope: { serverId: 'server', accountId: 'account' }, collectorMachineId: 'collector',
      environmentId: 'env', serverIdentityId: 'server' }, async () => ({ ok: true, items: [], nextCursor: null }));
    const screen = await renderScreen(
      <AppPresentationPlatformProvider><ModalProvider><CoreCollectionScope>
        <ProductAnalyticsTab reads={reads} active environmentName="production" collectorName="collector"
          window={{ label: '24 h', ms: 86_400_000 }} refreshKey={null} collectorReadiness={null}
          endpoint={ENDPOINT} canEditFunnel={false} />
      </CoreCollectionScope></ModalProvider></AppPresentationPlatformProvider>,
    );
    await vi.waitFor(() => expect(screen.findByTestId('project-deployments.telemetry.product.onboarding')).not.toBeNull());
    expect(calls).not.toContain(database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1);
  });

  it('marks a pending Overview refresh while keeping the previous numbers visible', async () => {
    const gate = createDeferred<void>();
    let holdRefresh = false;
    const { reads } = productReads({
      beforeRead: async (actionId) => {
        if (holdRefresh && actionId === database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1) await gate.promise;
      },
    });
    const screen = await renderScreen(productTab(reads));
    const root = 'project-deployments.telemetry.product';
    const pageviews = () => textIn(screen.findByTestId(`${root}.kpi.pageviews`));
    const marker = () => screen.findByTestId(`${root}.refreshing`);
    try {
      await vi.waitFor(() => expect(pageviews()).toContain('4'));
      expect(marker()).toBeNull();
      holdRefresh = true;
      await screen.update(productTab(reads, PRODUCT_ANALYTICS_NOW));
      expect(pageviews()).toContain('4');
      expect(marker()).not.toBeNull();
      await act(async () => gate.resolve(undefined));
      expect(marker()).toBeNull();
      expect(pageviews()).toContain('4');
    } finally {
      gate.resolve(undefined);
      await screen.unmount();
    }
  });

  it('keeps Overview visible while Funnel is pending, then retries just the failed Funnel', async () => {
    const gate = createDeferred<void>();
    const code = 'deployment_content_unavailable';
    const phase = 'deployment.artifact.missing';
    let refuseFunnel = true;
    const { reads, calls } = productReads({
      beforeRead: async (actionId) => {
        if (actionId !== database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1 || !refuseFunnel) return;
        await gate.promise;
        throw new HappyError(code, false, {
          code,
          effectAttempted: false,
          failureCause: { phase, errorClass: 'TypeError', errorCode: code, httpStatus: null },
        });
      },
    });
    const screen = await renderScreen(productTab(reads));
    const root = 'project-deployments.telemetry.product';
    const overview = () => textIn(screen.findByTestId(`${root}.kpi.pageviews`));
    const card = `${root}.funnel.unavailable`;
    try {
      expect(calls.map(call => call.actionId)).toEqual(expect.arrayContaining([
        database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1, database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
      ]));
      expect(overview()).toContain('4');
      expect(screen.findByTestId(`${root}.trend`)).not.toBeNull();
      expect(screen.findByTestId(`${root}.funnel.reading`)).not.toBeNull();
      // Its figure and chart come from the same read, so they say that they are still loading instead of standing empty.
      const conversion = () => textIn(screen.findByTestId(`${root}.kpi.conversionRate`));
      expect(conversion()).toContain('Loading');
      await screen.pressByTestIdAsync(`${root}.kpi.conversionRate`);
      expect(screen.findByTestId(`${root}.trend.reading`)).not.toBeNull();
      await act(async () => gate.resolve(undefined));
      await vi.waitFor(() => expect(screen.findByTestId(`${card}-details-toggle`)).not.toBeNull());
      expect(conversion()).not.toContain('Loading');
      expect(screen.findByTestId(`${root}.trend.reading`)).toBeNull();
      await screen.pressByTestIdAsync(`${card}-details-toggle`);
      const disclosed = textIn(screen.findByTestId(`${card}-details-code`));
      expect(disclosed).toContain(code);
      expect(disclosed).toContain(phase);
      expect(overview()).toContain('4');
      expect(screen.findByTestId(`${root}.trend`)).not.toBeNull();
      refuseFunnel = false;
      calls.length = 0;
      await screen.pressByTestIdAsync(`${card}-action`);
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.funnel.step.0`)).not.toBeNull());
      expect(calls.map(call => call.actionId)).toEqual([database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1]);
    } finally {
      gate.resolve(undefined);
      await screen.unmount();
    }
  });

  it.each(['already open', 'still reading'] as const)('retires the %s comparison when switching named funnels', async (state) => {
    const compareResult = (after: number) => ({
      status: 'comparable', change: 0, changePercent: 0, worsePercent: 0,
      liveDeploymentId: 'release-2', previousDeploymentId: 'release-1',
      productDetails: { deviceShares: [], funnel: [{ before: 1, after: 1 }, { before: 0.1, after }] },
    });
    const signup = createDeferred<ReturnType<typeof compareResult>>();
    const checkout = createDeferred<ReturnType<typeof compareResult>>();
    const { reads, calls } = productReads({
      compare: (id) => id === 'checkout' ? checkout.promise : signup.promise,
    });
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    try {
      const screen = await renderScreen(productTab(reads));
      const root = 'project-deployments.telemetry.product';
      const funnel = `${root}.funnel`;
      const comparison = () => screen.findByTestId(`${root}.impact-line`);
      const figures = () => textIn(screen.findByTestId(`${funnel}.step.1`));
      const release = `${root}.trend.tag.release-2`;
      const requested = () => calls
        .filter(call => call.actionId === database.TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1)
        .map(call => call.input);
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.funnels:checkout`)).toBeTruthy());
      await layOutTrend(screen, root);
      await screen.pressByTestIdAsync(release);
      expect(requested()).toEqual([expect.objectContaining({ funnelId: 'signup' })]);
      if (state === 'already open') {
        await act(async () => signup.resolve(compareResult(0.9)));
        await vi.waitFor(() => expect(comparison()).not.toBeNull());
        expect(figures()).toContain('90.0%');
      }

      await screen.pressByTestIdAsync(`${funnel}.funnels:checkout`);
      await vi.waitFor(() => expect(figures()).toContain('paid'));
      expect(comparison()).toBeNull();
      expect(figures()).not.toContain('90.0%');
      await layOutTrend(screen, root);
      await screen.pressByTestIdAsync(release);
      expect(requested()).toEqual([
        expect.objectContaining({ funnelId: 'signup' }),
        expect.objectContaining({ funnelId: 'checkout' }),
      ]);
      await act(async () => checkout.resolve(compareResult(0.25)));
      expect(figures()).toContain('25.0%');
      await act(async () => signup.resolve(compareResult(0.9)));
      expect(figures()).toContain('25.0%');
      expect(figures()).not.toContain('90.0%');
      await screen.unmount();
    } finally {
      signup.resolve(compareResult(0.9));
      checkout.resolve(compareResult(0.25));
      now.mockRestore();
    }
  });

  it.each([
    ['action_failed', 'errors.tryAgain'],
    ['approval_stale', 'approvals.staleFailure'],
  ] as const)('says why an export failed in words, not as %s', async (code, sentence) => {
    const { reads } = productReads({ beforeRead: async (actionId) => {
      if (actionId === database.TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1) throw Object.assign(new Error(code), { code });
    } });
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    modal.spies.alert.mockClear();
    try {
      const screen = await renderScreen(productTab(reads));
      const more = 'project-deployments.telemetry.product.more';
      await vi.waitFor(() => expect(screen.findByTestId(more)).not.toBeNull());
      await act(async () => { screen.pressByTestId(more); });
      await vi.waitFor(() => expect(screen.findByTestId(`${more}.export`)).not.toBeNull());
      await act(async () => { screen.pressByTestId(`${more}.export`); });
      await vi.waitFor(() => expect(modal.spies.alert.mock.calls).toEqual([[
        t('deploymentTelemetry.product.actions.exportFailed'), t(sentence),
      ]]));
      await screen.unmount();
    } finally {
      now.mockRestore();
    }
  });

  it.each(['shared', 'shared with cleanup failure', 'sink failed', 'sharing unavailable', 'canceled'] as const)('reports the native export outcome when %s', async (outcome) => {
    const { reads, calls } = productReads();
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    const cachePath = cache.module.Paths.cache;
    if (outcome === 'sink failed') cache.module.Paths.cache = '';
    const cleanupFails = outcome === 'shared with cleanup failure';
    if (cleanupFails) {
      cache.deleteFile.mockImplementationOnce(() => { throw new Error('Cache file removal failed'); });
    }
    nativeExport.isShareAvailable.mockResolvedValue(outcome !== 'sharing unavailable');
    nativeExport.share.mockImplementation(async ({ url }: { url: string }) => {
      expect(cache.files.get(url)).toBeDefined();
      return { action: outcome === 'canceled' ? 'dismissed' : 'shared' };
    });
    modal.spies.alert.mockClear();
    try {
      const screen = await renderScreen(productTab(reads));
      const root = 'project-deployments.telemetry.product';
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.more`)).not.toBeNull());
      calls.length = 0;

      await act(async () => {
        screen.pressByTestId(`${root}.more`);
      });
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.more.export`)).not.toBeNull());

      nativeExport.os = 'ios';
      await act(async () => {
        screen.pressByTestId(`${root}.more.export`);
      });
      await vi.waitFor(() => {
        expect(calls.filter((call) => call.actionId === database.TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1)).toHaveLength(1);
        expect(screen.findByTestId(`${root}.more`)?.props.disabled).toBe(false);
      });
      expect(calls.find((call) => call.actionId === database.TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1)?.input).toEqual(
        expect.objectContaining({
          serverId: 'server',
          environmentId: 'env',
          since: PRODUCT_ANALYTICS_NOW - 86_400_000,
          until: PRODUCT_ANALYTICS_NOW,
          format: 'ndjson',
        }),
      );
      if (outcome === 'shared' || cleanupFails) {
        expect(modal.spies.alert.mock.calls).toEqual([[
          t('deploymentTelemetry.product.actions.exportTitle'),
          t('deploymentTelemetry.product.actions.exportComplete', { count: 2 }),
        ]]);
      } else if (outcome === 'canceled') {
        expect(modal.spies.alert).not.toHaveBeenCalled();
      } else {
        expect(modal.spies.alert.mock.calls).toEqual([[t('deploymentTelemetry.product.actions.exportFailed')]]);
      }
      expect(nativeExport.share).toHaveBeenCalledTimes(outcome === 'shared' || cleanupFails || outcome === 'canceled' ? 1 : 0);
      expect(cache.files.size).toBe(cleanupFails ? 1 : 0);
    } finally {
      nativeExport.os = 'web';
      nativeExport.share.mockReset();
      nativeExport.isShareAvailable.mockReset();
      cache.module.Paths.cache = cachePath;
      cache.files.clear();
      now.mockRestore();
    }
  });

  it.each([true, false])('offers Hosted Analytics privacy tools without a collector (can manage: %s)', async (canManage) => {
    const trend = { totalEvents: 1, uniqueActors: 1, buckets: [{ at: DAY_START, events: 1, uniqueActors: 1 }] };
    const breakdown = { rows: [], hasMore: false };
    const reads = createHostedAnalyticsReads({
      scope: { serverId: 'server-profile', accountId: 'account' },
      serverIdentityId: 'hosted-home', environmentId: 'env', telemetryFunnel: null,
    }, {
      queryHostedAnalytics: async ({ operation }) => {
        if (operation === 'overview') return { trend, previous: trend, pageviews: trend, breakdowns: {
          device: breakdown, service: breakdown, path: breakdown, referrer: breakdown, event: breakdown, browser: breakdown,
        } };
        if (operation === 'retention') return {
          cohorts: [], stickiness: { dau: 0, wau: 0, mau: 0, dauOverWau: null, dauOverMau: null, wauOverMau: null },
        };
        throw new Error(`Unexpected hosted analytics operation: ${operation}`);
      },
      readReceipts: async () => ({ ok: true, items: [], nextCursor: null }),
    });
    const screen = await renderScreen(productTab(reads, null, canManage));
    const root = 'project-deployments.telemetry.product';
    try {
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.trend`)).not.toBeNull());
      await screen.pressByTestIdAsync(`${root}.more`);
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.more.export`)).not.toBeNull());
      expect(Boolean(screen.findByTestId(`${root}.more.deleteActor`))).toBe(canManage);
    } finally {
      await screen.unmount();
    }
  });

  it.each(['pageviews', 'top pages', 'visits', 'bounceRate', 'conversionRate'] as const)(
    'creates a Data View from the displayed Home %s without a collector', async (source) => {
    const trend = { totalEvents: 1, uniqueActors: 1, buckets: [{ at: DAY_START, events: 1, uniqueActors: 1 }] };
    const breakdown = { rows: [], hasMore: false };
    const signup = { id: 'signup', name: 'Signup', steps: [{ event: 'signup_started' }, { event: 'signup_finished' }] };
    const checkout = { id: 'checkout', name: 'Checkout', steps: [
      { event: 'cart' }, { event: 'paid', propertyFilter: { key: 'amount', value: 42 } },
    ] };
    const visits = { visits: 2, bounces: 1, buckets: [{ at: DAY_START, visits: 2, bounces: 1 }] };
    const scope = { serverId: 'server-profile', accountId: 'account' };
    const readHosted: import('../telemetryCaptureReads').HostedAnalyticsQuery = async ({ operation, input }) => {
      if (operation === 'funnel') {
        const { steps = [] } = database.TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelRead.hostedInput.parse(input);
        return { definition: null, steps: steps.map(({ event }, index) => ({
          index, event, actors: 2 - index, conversionFromStart: index ? 0.5 : 1,
          dropoffFromPrevious: index ? 0.5 : 0, medianSecondsFromPrevious: null,
        })), conversionBuckets: [{ at: DAY_START, conversionFromStart: 0.5 }] };
      }
      if (operation === 'overview') return { trend, previous: trend, pageviews: trend,
        visitMetrics: { current: visits, previous: visits }, breakdowns: {
        device: breakdown, service: breakdown, path: { rows: [{ key: '/pricing', events: 1, uniqueActors: 1 }], hasMore: false }, referrer: breakdown, event: breakdown, browser: breakdown,
      } };
      if (operation === 'retention') return {
        cohorts: [], stickiness: { dau: 0, wau: 0, mau: 0, dauOverWau: null, dauOverMau: null, wauOverMau: null },
      };
      throw new Error(`Unexpected hosted analytics operation: ${operation}`);
    };
    const reads = createHostedAnalyticsReads({
      scope, serverIdentityId: 'hosted-home', environmentId: 'env',
      telemetryFunnel: { revision: 1, steps: signup.steps, funnels: [signup, checkout] },
    }, {
      queryHostedAnalytics: readHosted,
      readReceipts: async () => ({ ok: true, items: [], nextCursor: null }),
    });
    const frontDoor = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS } = await import('@happier-dev/plugin-sdk/resources');
    const { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1 } = await import('@happier-dev/protocol/artifacts/artifactActionsV1');
    const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
    const { DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
    const { HostedAnalyticsQueryInputV1Schema } = await import('@happier-dev/protocol/deployments/hostedAnalyticsQueryV1');
    const { createPluginTestkit, createTestResourceInvocationContext } = await import('@happier-dev/plugin-sdk/testing');
    const { createWorkBoardArtifactBoundary } = await import('../../../../../../../packages/protocol/src/boards/workBoardArtifactV1.testkit');
    const { createWorkBoardArtifactPortV1 } = await import('@happier-dev/protocol/boards/workBoardArtifactV1');
    const { createWorkBoardV1 } = await import('@happier-dev/protocol/boards/workBoardV1');
    const { WidgetInstanceActionInputSchemasV1 } = await import('@happier-dev/protocol/widgets/actionsV1');
    const { createWorkBoardWidgetActionPortV1 } = await import('@happier-dev/protocol/widgets/workBoardWidgetActionPortV1');
    const { PluginUiRendererV2Schema } = await import('@happier-dev/protocol/plugins/contributions/ui/v2');
    const { normalizePluginActionInputHintsV2 } = await import('@happier-dev/protocol/plugins/actions/v2');
    const { resolveConfiguredWidgetInputs } = await import('@happier-dev/protocol/widgets/widgetInputAdmissionV1');
    const { plugin } = await import('@happier-dev/plugins-analytics-views/manifest');
    type Actions = import('@happier-dev/plugin-sdk/actions').ActionsService;
    const artifactId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const boardId = 'analytics-board';
    const viewerId = 'permitted-viewer';
    const boardBoundary = createWorkBoardArtifactBoundary([createWorkBoardV1({ id: boardId, name: 'Analytics' })]);
    const board = createWorkBoardArtifactPortV1({ ...boardBoundary.transport, ...boardBoundary.forAccount(scope.accountId) });
    const widgets = createWorkBoardWidgetActionPortV1(board);
    const signal = new AbortController().signal;
    const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
    let artifact: ReturnType<typeof ArtifactActionOutputSchemasV1['artifact.get']['parse']>['artifact'] = null;
    const artifactReads: string[] = [];
    const invocation = (accountId: string) => {
      const execute = async (action: string, input: unknown): Promise<unknown> => {
        if (action === 'artifact.create') {
          const saved = ArtifactActionInputSchemasV1['artifact.create'].parse(input);
          if (!('body' in saved)) throw new Error('Expected the serialized View Artifact body');
          artifact = ArtifactActionOutputSchemasV1['artifact.get'].parse({ artifact: {
            artifactId, revision, ownerAccountId: accountId, header: saved.header, body: saved.body,
            access: 'owner', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
          } }).artifact;
          return { artifactId, revision };
        }
        if (action === 'artifact.get') {
          const request = ArtifactActionInputSchemasV1['artifact.get'].parse(input);
          artifactReads.push(request.artifactId);
          const savedArtifact = artifact;
          if (!savedArtifact || request.artifactId !== artifactId) return { artifact: null };
          if (accountId === savedArtifact.ownerAccountId) return { artifact: savedArtifact };
          return { artifact: accountId === viewerId ? { ...savedArtifact, access: 'view' } : null };
        }
        if (action === 'widgets.item.add') {
          const { surface, instance } = WidgetInstanceActionInputSchemasV1['widgets.item.add'].parse(input);
          const placed = await widgets.apply(surface, { kind: 'add', instance }, { surface: 'ui' }, signal);
          if (!placed.ok) throw new Error(placed.errorCode);
          return placed.result;
        }
        if (action !== DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1) return unavailable();
        const query = HostedAnalyticsQueryInputV1Schema.parse(input);
        return { ok: true, result: await readHosted({ ...query, scope }) };
      };
      return { requesterAccount: { accountId }, services: { actions: {
        execute: execute as Actions['execute'], observe: unavailable,
        executeAdmittedTargetedOperation: unavailable, observeAdmittedTargetedOperation: unavailable,
        executeWithExecutionOrigin: unavailable, executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
      } satisfies Actions } };
    };
    const invoke = vi.fn(async (action: string, input: unknown) => {
      expect(action).toBe(ACTION_INVOKE_ACTION_ID_V1);
      const addressed = ActionInvokeInputSchema.parse(input);
      expect(addressed.action.pluginId).toBe(ANALYTICS_VIEWS_PLUGIN_ID);
      if (addressed.input === undefined) throw new Error('Missing saved View Action input');
      return kit.invokeAction(addressed.action.localId, addressed.input, invocation(scope.accountId));
    });
    const factory = vi.spyOn(frontDoor, 'createFrontDoorUiActionExecutor').mockReturnValue(invoke);
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    const screen = await renderScreen(productTab(reads, null, false));
    const root = 'project-deployments.telemetry.product';
    try {
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.trend`)).not.toBeNull());
      if (source === 'top pages') {
        await vi.waitFor(() => expect(screen.findByTestId(`${root}.pages.createView`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${root}.pages.createView`);
      } else {
        if (source === 'conversionRate') {
          await vi.waitFor(() => expect(screen.findByTestId(`${root}.funnel.funnels:checkout`)).not.toBeNull());
          await screen.pressByTestIdAsync(`${root}.funnel.funnels:checkout`);
          await vi.waitFor(() => expect(textIn(screen.findByTestId(`${root}.funnel.step.1.title`))).toContain('paid'));
        }
        await screen.pressByTestIdAsync(`${root}.kpi.${source}`);
        await screen.pressByTestIdAsync(`${root}.more`);
        await vi.waitFor(() => expect(screen.findByTestId(`${root}.more.createView`), `Save action for the displayed ${source} measure`).not.toBeNull());
        await screen.pressByTestIdAsync(`${root}.more.createView`);
      }
      await vi.waitFor(() => expect(invoke).toHaveBeenCalled());
      const period = {
        serverId: 'hosted-home', environmentId: 'env',
        since: PRODUCT_ANALYTICS_NOW - 86_400_000, until: PRODUCT_ANALYTICS_NOW,
      };
      const bucketMs = 3_600_000;
      const expected = {
        pageviews: { measure: 'events', query: { operation: 'trend', input: { ...period, bucketMs, event: '$pageview' } } },
        'top pages': { measure: 'uniqueActors', query: {
          operation: 'breakdown', input: { ...period, dimension: { kind: 'path' }, limit: expect.any(Number) },
        } },
        visits: { measure: 'visits', query: { operation: 'overview', input: { ...period, bucketMs, includeVisitMetrics: true, limit: expect.any(Number) } } },
        bounceRate: { measure: 'bounceRate', query: { operation: 'overview', input: { ...period, bucketMs, includeVisitMetrics: true, limit: expect.any(Number) } } },
        conversionRate: { measure: 'conversionFromStart', query: { operation: 'funnel', input: { ...period, bucketMs, steps: checkout.steps } } },
      }[source];
      expect(invoke).toHaveBeenCalledExactlyOnceWith(ACTION_INVOKE_ACTION_ID_V1, {
        action: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.create },
        input: {
          title: expect.any(String),
          presentation: { kind: 'chart', measure: expected.measure },
          source: { kind: 'product-analytics', query: expected.query },
        },
      });
      expect(factory.mock.calls[0]?.[1]).toEqual({ serverId: 'server-profile', expectedAccountId: 'account' });
      const value = source === 'visits' ? 2 : source === 'bounceRate' || source === 'conversionRate' ? 0.5 : null;
      if (value !== null) {
        const saved = ArtifactActionOutputSchemasV1['artifact.create'].parse(await invoke.mock.results[0]?.value);
        await kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.place, {
          artifactId: saved.artifactId, serverId: scope.serverId, accountId: scope.accountId, boardId, instanceId: 'product-kpi',
        }, invocation(scope.accountId));

        const instance = (await board.readBoard(boardId))?.widgets?.[0]?.instance;
        if (instance?.definition.kind !== 'installed') throw new Error('Save did not place the registered widget');
        const { surface } = instance.definition;
        const ui = plugin.manifest.contributes?.ui;
        const widget = ui?.views?.find(view => view.id === surface.localId);
        if (widget?.container !== 'widget' || !widget.inputs) throw new Error('Missing saved View widget inputs');
        const renderer = PluginUiRendererV2Schema.parse(ui?.renderers?.find(contribution => contribution.id === widget.renderer));
        if (renderer.kind !== 'declarative' || renderer.documentSource?.kind !== 'resource') {
          throw new Error('Missing saved View document source');
        }
        const resource = kit.registration('resources', renderer.documentSource.resourceId);
        if (!resource) throw new Error('Missing saved View document resource');
        const binding = resolveConfiguredWidgetInputs({
          instance, descriptor: { inputs: normalizePluginActionInputHintsV2(widget.inputs, widget.inputSchema), inputSchema: widget.inputSchema }, providedContext: {}, viewerValues: {},
        });
        if (binding.status !== 'ready') throw new Error('The saved View reference did not bind after reopening');

        const measuredRows = [{ key: new Date(DAY_START).toISOString(), value, partial: false }];
        // Visits also zero-fill uncounted hours in the reopened window. Rate measures
        // still display only the bucket with an observed value.
        const rows = source === 'visits' ? expect.arrayContaining(measuredRows) : measuredRows;
        artifactReads.length = 0;
        const viewer = invocation(viewerId);
        const document = JSON.parse(String(await resource.read(createTestResourceInvocationContext({
          context: { kind: 'surface', mountInstanceKey: 'cold-board-widget', launchInput: binding.input },
          readAction: async (ref, input) => ({ ok: true, result: await kit.invokeAction(ref.localId, input, viewer) }),
        }))));
        expect(document).toMatchObject({ root: { children: expect.arrayContaining([expect.objectContaining({
          kind: 'chart', data: { kind: 'value', value: { rows } },
        })]) } });
        expect(artifactReads).toEqual([saved.artifactId]);
        expect(boardBoundary.updates).toEqual([boardId]);

        await expect(kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.read, binding.input, viewer))
          .resolves.toMatchObject({ measure: expected.measure, chart: { rows } });
        await expect(kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.read, binding.input, invocation('foreign-account')))
          .rejects.toMatchObject({ code: 'analytics_view_not_found' });
      }
    } finally {
      await screen.unmount();
      factory.mockRestore();
      now.mockRestore();
      await kit.dispose();
    }
  });

  it('prompts for actorId and deletes actor events through TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1 only when manage is allowed', async () => {
    const { reads, calls } = productReads();
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    modal.spies.prompt.mockClear();
    modal.spies.alert.mockClear();
    try {
      const screen = await renderScreen(productTab(reads, null, true));
      const root = 'project-deployments.telemetry.product';
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.more`)).not.toBeNull());
      calls.length = 0;

      // Cancelling the prompt does not invoke the destructive action.
      modal.spies.prompt.mockResolvedValueOnce(null);
      await act(async () => {
        screen.pressByTestId(`${root}.more`);
      });
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.more.deleteActor`)).not.toBeNull());
      await act(async () => {
        screen.pressByTestId(`${root}.more.deleteActor`);
      });
      expect(calls.filter((call) => call.actionId === database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1)).toHaveLength(0);

      // Submitting an actorId invokes TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1 with the active environment address.
      modal.spies.prompt.mockResolvedValueOnce('  actor_42  ');
      await act(async () => {
        screen.pressByTestId(`${root}.more`);
      });
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.more.deleteActor`)).not.toBeNull());
      await act(async () => {
        screen.pressByTestId(`${root}.more.deleteActor`);
      });
      await vi.waitFor(() => {
        expect(calls.filter((call) => call.actionId === database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1)).toHaveLength(1);
      });
      expect(calls.find((call) => call.actionId === database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1)?.input).toEqual({
        serverId: 'server',
        environmentId: 'env',
        actorId: 'actor_42',
      });
      expect(modal.spies.alert).toHaveBeenCalledTimes(1);

      // Without manage capability (`canEditFunnel={false}`), Delete actor is omitted while Export stays available.
      await screen.update(productTab(reads, null, false));
      await act(async () => {
        screen.pressByTestId(`${root}.more`);
      });
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.more.export`)).not.toBeNull());
      expect(screen.findByTestId(`${root}.more.deleteActor`)).toBeNull();
    } finally {
      now.mockRestore();
    }
  });

  it('reads properties on demand when the Properties segment is selected and renders returned property rows', async () => {
    const { reads, calls } = productReads();
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    try {
      const screen = await renderScreen(productTab(reads));
      const root = 'project-deployments.telemetry.product';
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.events.segment:properties`)).not.toBeNull());
      expect(calls.filter((call) => call.actionId === database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1)).toHaveLength(0);

      calls.length = 0;
      await act(async () => screen.pressByTestId(`${root}.events.segment:properties`));
      await vi.waitFor(() => {
        expect(calls.filter((call) => call.actionId === database.TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1)).toHaveLength(1);
        expect(screen.findByTestId(`${root}.events.row.plan`)).not.toBeNull();
        expect(screen.findByTestId(`${root}.events.row.billing`)).not.toBeNull();
      });
    } finally {
      now.mockRestore();
    }
  });

  it('reads event names on demand when the Funnel editor opens and lets the user pick a returned event name', async () => {
    const { reads, calls, funnels } = productReads();
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    try {
      const screen = await renderScreen(productTab(reads));
      const funnel = 'project-deployments.telemetry.product.funnel';
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.new`)).not.toBeNull());
      expect(calls.filter((call) => call.actionId === database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1)).toHaveLength(0);

      calls.length = 0;
      await act(async () => screen.pressByTestId(`${funnel}.new`));
      await vi.waitFor(() => {
        expect(calls.filter((call) => call.actionId === database.TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1)).toHaveLength(1);
        expect(screen.findByTestId(`${funnel}.editor.eventName.trial_started`)).not.toBeNull();
      });

      // The new funnel starts with one completed step; picking an event fills the second.
      expect(screen.findByTestId(`${funnel}.editor.save`)?.props.disabled).toBe(true);
      expect(screen.findByTestId(`${funnel}.editor.reason`)).not.toBeNull();
      expect(calls.filter(call => call.actionId === database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1)).toHaveLength(0);
      await act(async () => screen.pressByTestId(`${funnel}.editor.eventName.trial_started`));
      expect(screen.findByTestId(`${funnel}.editor.save`)?.props.disabled).toBe(false);
      expect(screen.findByTestId(`${funnel}.editor.reason`)).toBeNull();
      await act(async () => screen.changeTextByTestId(`${funnel}.editor.name`, 'Picked'));
      await act(async () => screen.pressByTestId(`${funnel}.editor.save`));
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.funnels:picked`)).not.toBeNull());
      const steps = [{ event: '$pageview' }, { event: 'trial_started' }];
      expect(calls.filter(call => call.actionId === database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1)).toEqual([
        expect.objectContaining({ input: expect.objectContaining({ steps }) }),
      ]);
      expect(funnels().find((entry) => entry.id === 'picked')?.steps).toEqual(steps);
    } finally {
      now.mockRestore();
    }
  });

  it('names the offline computer when saving a funnel and keeps the editor open', async () => {
    const machine = 'Analytics computer';
    const { reads } = productReads({ beforeRead: async (actionId) => {
      if (actionId === database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1) {
        throw new HappyError('target_unavailable', false, {
          code: 'target_unavailable',
          details: { diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' }, machineDisplayName: machine },
        });
      }
    } });
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    try {
      const screen = await renderScreen(productTab(reads));
      const funnel = 'project-deployments.telemetry.product.funnel';
      const editor = `${funnel}.editor`;
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.new`)).not.toBeNull());
      await screen.pressByTestIdAsync(`${funnel}.new`);
      await vi.waitFor(() => expect(screen.findByTestId(`${editor}.eventName.trial_started`)).not.toBeNull());
      await screen.pressByTestIdAsync(`${editor}.eventName.trial_started`);
      await act(async () => screen.changeTextByTestId(`${editor}.name`, 'Trial funnel'));
      await screen.pressByTestIdAsync(`${editor}.save`);
      await vi.waitFor(() => expect(textIn(screen.findByTestId(`${editor}.failure`))).toContain(t('errors.machineNotAnsweringNamed', { machine })));
      expect(screen.findByTestId(`${editor}.name`)?.props.value).toBe('Trial funnel');
    } finally {
      now.mockRestore();
    }
  });

  it('shows an unconfirmed funnel save and keeps the editor open for recovery', async () => {
    let replyLost = true;
    const { reads, funnels } = productReads({ beforeRead: async (actionId) => {
      if (actionId === database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1 && replyLost) {
        replyLost = false;
        throw new HappyError('outcome_unknown', false, { code: 'outcome_unknown' });
      }
    } });
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    try {
      const screen = await renderScreen(productTab(reads));
      const funnel = 'project-deployments.telemetry.product.funnel';
      const editor = `${funnel}.editor`;
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.new`)).not.toBeNull());
      await screen.pressByTestIdAsync(`${funnel}.new`);
      await vi.waitFor(() => expect(screen.findByTestId(`${editor}.eventName.trial_started`)).not.toBeNull());
      await screen.pressByTestIdAsync(`${editor}.eventName.trial_started`);
      await act(async () => screen.changeTextByTestId(`${editor}.name`, 'Trial funnel'));
      await screen.pressByTestIdAsync(`${editor}.save`);
      await vi.waitFor(() => expect(textIn(screen.findByTestId(`${editor}.failure`))).toContain(t('errors.scmOutcomeUnknown')));
      expect(screen.findByTestId(`${editor}.name`)?.props.value).toBe('Trial funnel');
      expect(funnels().some((entry) => entry.id === 'trial-funnel')).toBe(false);
      await screen.pressByTestIdAsync(`${editor}.save`);
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.funnels:trial-funnel`)).not.toBeNull());
      expect(funnels().filter((entry) => entry.id === 'trial-funnel')).toEqual([
        { id: 'trial-funnel', name: 'Trial funnel', steps: [{ event: '$pageview' }, { event: 'trial_started' }] },
      ]);
    } finally {
      now.mockRestore();
    }
  });
});

describe('clusterProductDeployMarkers', () => {
  it('joins receipts within one tag width and keeps the live release identifiable', () => {
    const [a, b, c, d, live] = createProductMarkersFixture();
    const clusters = clusterProductDeployMarkers([
      { marker: a!, x: 10 },
      { marker: b!, x: 200 },
      { marker: c!, x: 600 },
      { marker: d!, x: 640 },
      { marker: live!, x: 1000 },
    ]);
    expect(
      clusters.map((cluster) => [
        cluster.newest.version,
        cluster.markers.length,
        cluster.live,
      ]),
    ).toEqual([
      ['v1.3.8', 1, false],
      ['v1.3.9', 1, false],
      ['v1.4.1', 2, false],
      ['v1.4.2', 1, true],
    ]);
  });
});
