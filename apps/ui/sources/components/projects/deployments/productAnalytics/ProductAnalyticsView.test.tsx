import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { invokeTestInstanceHandler } from '@/dev/testkit/render/renderScreen';

const viewport = vi.hoisted(() => ({
  width: 1440,
  height: 950,
  scale: 1,
  fontScale: 1,
}));
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => viewport,
    Dimensions: { get: () => viewport },
  }),
);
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
afterEach(standardCleanup);

const { ProductAnalyticsView } = await import('./ProductAnalyticsView');
const { ProductAnalyticsTab } = await import('./ProductAnalyticsTab');
const { createTelemetryCaptureReads } = await import('../telemetryCaptureReads');
const database = await import('@happier-dev/database-protocol');
const { applyProductConditionEdit, buildProductConditionModel } =
  await import('./productFilters');
const { clusterProductDeployMarkers } = await import('./productAnalyticsModel');
const {
  createProductAnalyticsFixture,
  createProductImpactFixture,
  createProductMarkersFixture,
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

describe('ProductAnalyticsView', () => {
  it('reads only presented dimensions, displays a receipt, and compares that deploy on demand', async () => {
    const calls: { actionId: string; input: unknown }[] = [];
    let funnelRevision = 1;
    let funnelSteps = [{ event: 'view' }, { event: 'buy' }];
    const reads = createTelemetryCaptureReads(async ({ actionId, input }) => {
      calls.push({ actionId, input });
      if (actionId === database.TELEMETRY_EVENTS_TREND_ACTION_ID_V1) {
        return { totalEvents: 4, uniqueActors: 2, buckets: [{ at: PRODUCT_ANALYTICS_NOW - 3_600_000, events: 4, uniqueActors: 2 }] };
      }
      if (actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1) {
        const { dimension } = database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(input);
        return { rows: [{ key: dimension.kind === 'entry' ? '/landing' : dimension.kind, events: 2, uniqueActors: 2 }], hasMore: false };
      }
      if (actionId === database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1) {
        return { definition: { revision: funnelRevision, steps: funnelSteps }, steps: funnelSteps.map(({ event }, i) => ({
          index: i, event, actors: 2 - i, conversionFromStart: i ? 0.5 : 1,
          dropoffFromPrevious: i ? 0.5 : 0, medianSecondsFromPrevious: null,
        })) };
      }
      if (actionId === database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1) {
        const saved = database.TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelSet.input.parse(input);
        expect(saved.expectedRevision).toBe(funnelRevision);
        funnelSteps = saved.steps.map(({ event }) => ({ event }));
        funnelRevision++;
        return { ok: true };
      }
      if (actionId === database.TELEMETRY_EVENTS_LIVE_ACTION_ID_V1) {
        return { buckets: [], activePages: [], recentEvents: [] };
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
      const screen = await renderScreen(
        <AppPresentationPlatformProvider><ModalProvider><CoreCollectionScope>
          <ProductAnalyticsTab reads={reads} active environmentName="production" collectorName="collector"
            window={{ label: '24 h', ms: 86_400_000 }} refreshKey={null} collectorReadiness={null}
            endpoint={ENDPOINT} canEditFunnel />
        </CoreCollectionScope></ModalProvider></AppPresentationPlatformProvider>,
      );
      await vi.waitFor(() => {
        expect(calls.map(call => call.actionId)).toHaveLength(10);
        expect(screen.findByTestId('project-deployments.telemetry.product.pages.row.path')).toBeTruthy();
      });
      const dimensions = () => calls
        .filter(call => call.actionId === database.TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)
        .map(call => database.TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(call.input).dimension.kind);
      expect(dimensions().sort()).toEqual(['browser', 'device', 'event', 'path', 'referrer']);
      expect(calls.filter(call => call.actionId === database.TELEMETRY_EVENTS_LIVE_ACTION_ID_V1)).toHaveLength(0);
      calls.length = 0;
      const funnel = 'project-deployments.telemetry.product.funnel';
      await act(async () => screen.pressByTestId(`${funnel}.edit`));
      await act(async () => screen.pressByTestId(`${funnel}.editor.save`));
      await vi.waitFor(() => expect(calls.map(call => call.actionId)).toContain(database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1));
      expect.soft(calls.map(call => call.actionId)).toEqual([
        database.TELEMETRY_FUNNEL_SET_ACTION_ID_V1, database.TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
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
          { serverId: 'server', environmentId: 'env', windowMs: 86_400_000, measure: { kind: 'product' } },
        ]);
      expect(screen.findByTestId('project-deployments.telemetry.product.inconclusive')).toBeTruthy();
    } finally {
      now.mockRestore();
    }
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

  it('turns the page into the live deploy comparison from its tag, and Esc reverses it', async () => {
    const readImpact = vi.fn(() =>
      Promise.resolve(createProductImpactFixture()),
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

  it('passes a typed read failure through to the page', async () => {
    const screen = await renderScreen(
      view({ data: null, failure: { code: 'analytics_store_unavailable' } }),
    );
    expect(screen.findAll(node => node.props.testID === `${TEST_ID}.unavailable` && node.props.diagnosticCode === 'analytics_store_unavailable')).not.toHaveLength(0);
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
