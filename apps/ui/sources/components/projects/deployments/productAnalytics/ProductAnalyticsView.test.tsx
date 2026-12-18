import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { invokeTestInstanceHandler } from '@/dev/testkit/render/renderScreen';
import { t } from '@/text';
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
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
    { maxHeight: 640, maxWidth: 720, placement: 'bottom' },
  ),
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
const { createHostedAnalyticsReads, createTelemetryCaptureReads } = await import('../telemetryCaptureReads');
const database = await import('@happier-dev/database-protocol');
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

type NamedFunnel = { id: string; name: string; steps: { event: string; propertyFilter?: { key: string; value: string } }[] };

/** The collector's Actions as one Environment answers them: named funnels, a receipt, and retention. */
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
  beforeRead?: (actionId: string, input: unknown) => Promise<void>;
  compare?: (funnelId: string | undefined) => unknown;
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
  const reads = createTelemetryCaptureReads(async ({ actionId, input }) => {
    calls.push({ actionId, input });
    await options.beforeRead?.(actionId, input);
    if (actionId === database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1) {
      const { filters } = schemas.overview.input.parse(input);
      const totalEvents = filters?.length ? options.filteredCustomEvents ?? 4 : 4;
      const uniqueActors = filters?.length && options.filteredCustomEvents !== undefined ? null : 2;
      const trend = { totalEvents, uniqueActors, buckets: totalEvents > 0
        ? [{ at: PRODUCT_ANALYTICS_NOW - 3_600_000, events: totalEvents, uniqueActors }] : [] };
      const pageviews = filters?.length && options.filteredCustomEvents !== undefined
        ? { totalEvents: 0, uniqueActors: null, buckets: [] } : trend;
      return machineOverview(trend, { pageviews });
    }
    if (actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1) {
      return { rows: [{ key: schemas.breakdown.input.parse(input).dimension.kind, events: 2, uniqueActors: 2 }], hasMore: false };
    }
    if (actionId === database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1) {
      const { funnelId } = schemas.funnelRead.input.parse(input);
      const active = funnelId === undefined ? funnels[0]! : funnels.find(entry => entry.id === funnelId)!;
      return { definition: { revision, steps: funnels[0]!.steps, funnels }, activeFunnelId: active.id, funnels,
        steps: active.steps.map(({ event }, index) => ({ index, event, actors: 2 - index, conversionFromStart: index ? 0.5 : 1,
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
      return options.compare?.(funnelId) ?? { status: 'inconclusive', reasons: ['previous_deployment_required'] };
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
) {
  return (
    <AppPresentationPlatformProvider><ModalProvider><CoreCollectionScope>
      <ProductAnalyticsTab reads={reads} active environmentName="production" collectorName="collector"
        window={{ label: '24 h', ms: 86_400_000 }} refreshKey={refreshKey} collectorReadiness={null}
        endpoint={ENDPOINT} canEditFunnel={canEditFunnel} />
    </CoreCollectionScope></ModalProvider></AppPresentationPlatformProvider>
  );
}

describe('ProductAnalyticsView', () => {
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
      const screen = await renderScreen(tab());
      await vi.waitFor(() => {
        expect(calls.map(call => call.actionId)).toHaveLength(4);
        expect(screen.findByTestId('project-deployments.telemetry.product.pages.row.path')).toBeTruthy();
        expect(screen.findByTestId(`project-deployments.telemetry.product.retention.cohort.${DAY_START}`)).toBeTruthy();
      });
      // Retention reads once, beside the page's reads, over MAU's own 30 days with the card's four columns.
      expect(calls.filter(call => call.actionId === database.TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1)
        .map(call => call.input)).toEqual([{ serverId: 'server', environmentId: 'env',
        since: PRODUCT_ANALYTICS_NOW - 30 * 86_400_000, until: PRODUCT_ANALYTICS_NOW, dayOffsets: [0, 1, 7, 30] }]);
      const dimensions = () => calls
        .filter(call => call.actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)
        .map(call => database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(call.input).dimension.kind);
      expect(dimensions()).toEqual([]);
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
      expect(calls).toHaveLength(1);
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
      expect.soft(calls).toHaveLength(3);
      expect(dimensions()).toEqual(['entry']);

      calls.length = 0;
      await act(async () => screen.pressByTestId('project-deployments.telemetry.product.pages.row./landing'));
      expect(calls).toHaveLength(4);
      expect(retentionReads().map(call => call.input)).toEqual([expect.objectContaining({
        filters: [{ kind: 'path', operator: 'is', value: '/landing' }],
      })]);

      calls.length = 0;
      await screen.update(tab(week, PRODUCT_ANALYTICS_NOW));
      expect(calls).toHaveLength(4);
      expect(retentionReads()).toHaveLength(1);
    } finally {
      now.mockRestore();
    }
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
    const { reads } = productReads({ retentionFailsWhenFiltered: true });
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    try {
      const screen = await renderScreen(productTab(reads));
      const retention = 'project-deployments.telemetry.product.retention';
      await vi.waitFor(() => expect(screen.findByTestId(`${retention}.cohort.${DAY_START}`)).toBeTruthy());
      await act(async () => screen.pressByTestId('project-deployments.telemetry.product.pages.row.path'));
      await vi.waitFor(() => expect(screen.findByTestId(`${retention}.unavailable`)).toBeTruthy());
      expect(screen.findByTestId(`${retention}.cohort.${DAY_START}`)).toBeNull();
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

  it('keeps the filter model when only Live now changes', async () => {
    const data = createProductAnalyticsFixture();
    const filters: Filters = [];
    const onFiltersChange = () => undefined;
    const screen = await renderScreen(view({ data, filters, onFiltersChange }));
    const filterModel = () => screen.findAll(node => node.props.testID === `${TEST_ID}.filter-menu` && node.props.filter)[0]?.props.filter;
    const before = filterModel();
    expect(before).toBeTruthy();
    await screen.update(view({ data: { ...data, live: { ...data.live!, activeVisitors: data.live!.activeVisitors + 1 } }, filters, onFiltersChange }));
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

  it.each([true, false])('opens the live deploy comparison and returns to the trend (comparison series: %s)', async (hasSeries) => {
    const fixture = createProductImpactFixture();
    const readImpact = vi.fn(() =>
      Promise.resolve({ ...fixture, trend: hasSeries ? fixture.trend : [] }),
    );
    const screen = await renderScreen(view({ readImpact }));
    await layOutTrend(screen);
    expect(
      screen.findByTestId(`${TEST_ID}.kpi.impact.conversionRate`),
    ).toBeNull();
    await act(async () => {
      screen.pressByTestId(`${TEST_ID}.trend.tag.v1.4.2`);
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
      screen.pressByTestId(`${TEST_ID}.trend.tag.v1.4.2`);
    });
    expect(screen.findByTestId(`${TEST_ID}.inconclusive`)?.props).toBeDefined();
    expect(
      screen.findByTestId(`${TEST_ID}.kpi.impact.conversionRate`),
    ).toBeNull();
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

  it('shows DAU, WAU, MAU and stickiness over daily cohorts, with unobserved days as a quiet dash', async () => {
    const retention = createProductRetentionFixture();
    const screen = await renderScreen(view({ retention: { kind: 'ready', retention } }));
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
    const anonymous = await renderScreen(view({ data: createProductAnalyticsFixture({ actorsAvailable: false }) }));
    expect(anonymous.findByTestId(`${TEST_ID}.retention.no-actors`)).not.toBeNull();
    expect(anonymous.findByTestId(`${TEST_ID}.retention.table`)).toBeNull();
  });

  it('reads no retention before the first event', async () => {
    const calls: string[] = [];
    const reads = createTelemetryCaptureReads(async ({ actionId }) => {
      calls.push(actionId);
      if (actionId === database.TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1) return machineOverview({ totalEvents: 0, uniqueActors: null, buckets: [] }, { empty: true });
      if (actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1) return { rows: [], hasMore: false };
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
      await act(async () => gate.resolve(undefined));
      await vi.waitFor(() => expect(screen.findByTestId(`${card}-details-toggle`)).not.toBeNull());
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
      status: 'comparable', change: 0, changePercent: 0,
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
      expect(screen.findByTestId(`${root}.more.export`)).not.toBeNull();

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
      expect(screen.findByTestId(`${root}.more.export`)).not.toBeNull();
      expect(Boolean(screen.findByTestId(`${root}.more.deleteActor`))).toBe(canManage);
    } finally {
      await screen.unmount();
    }
  });

  it.each(['pageviews', 'top pages'] as const)('creates a Data View from the displayed Home %s without a collector', async (source) => {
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
    const frontDoor = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS } = await import('@happier-dev/plugin-sdk/resources');
    const invoke = vi.fn(async () => ({ artifactId: 'data-view', revision: { headerVersion: 1, bodyVersion: 1 } }));
    const factory = vi.spyOn(frontDoor, 'createFrontDoorUiActionExecutor').mockReturnValue(invoke);
    const now = vi.spyOn(Date, 'now').mockReturnValue(PRODUCT_ANALYTICS_NOW);
    const screen = await renderScreen(productTab(reads, null, false));
    const root = 'project-deployments.telemetry.product';
    try {
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.trend`)).not.toBeNull());
      if (source === 'pageviews') {
        await screen.pressByTestIdAsync(`${root}.kpi.pageviews`);
        await screen.pressByTestIdAsync(`${root}.more`);
        await screen.pressByTestIdAsync(`${root}.more.createView`);
      } else {
        await vi.waitFor(() => expect(screen.findByTestId(`${root}.pages.createView`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${root}.pages.createView`);
      }
      const period = {
        serverId: 'hosted-home', environmentId: 'env',
        since: PRODUCT_ANALYTICS_NOW - 86_400_000, until: PRODUCT_ANALYTICS_NOW,
      };
      expect(invoke).toHaveBeenCalledExactlyOnceWith(ACTION_INVOKE_ACTION_ID_V1, {
        action: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.create },
        input: {
          title: expect.any(String),
          presentation: { kind: 'chart', measure: source === 'pageviews' ? 'events' : 'uniqueActors' },
          source: { kind: 'product-analytics', query: source === 'pageviews'
            ? { operation: 'trend', input: { ...period, bucketMs: 3_600_000, event: '$pageview' } }
            : { operation: 'breakdown', input: { ...period, dimension: { kind: 'path' }, limit: expect.any(Number) } } },
        },
      });
      expect(factory.mock.calls[0]?.[1]).toEqual({ serverId: 'server-profile', expectedAccountId: 'account' });
    } finally {
      await screen.unmount();
      factory.mockRestore();
      now.mockRestore();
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
      await act(async () => {
        screen.pressByTestId(`${root}.more.deleteActor`);
      });
      expect(calls.filter((call) => call.actionId === database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1)).toHaveLength(0);

      // Submitting an actorId invokes TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1 with the active environment address.
      modal.spies.prompt.mockResolvedValueOnce('  actor_42  ');
      await act(async () => {
        screen.pressByTestId(`${root}.more`);
      });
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
      expect(screen.findByTestId(`${root}.more.export`)).not.toBeNull();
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

      // Default new funnel has step 0 = `$pageview` and step 1 = ''; pressing a chip fills the empty step.
      await act(async () => screen.pressByTestId(`${funnel}.editor.eventName.trial_started`));
      await act(async () => screen.changeTextByTestId(`${funnel}.editor.name`, 'Picked'));
      await act(async () => screen.pressByTestId(`${funnel}.editor.save`));
      await vi.waitFor(() => expect(screen.findByTestId(`${funnel}.funnels:picked`)).not.toBeNull());
      expect(funnels().find((entry) => entry.id === 'picked')?.steps).toEqual([
        { event: '$pageview' },
        { event: 'trial_started' },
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
