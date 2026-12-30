import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { UsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import { renderScreen, standardCleanup, flushHookEffects, createDeferred } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createTelemetryCollectorActionBoundary } from '@/dev/testkit/harness/telemetryCollectorActionBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { CurrentUiContextProvider, useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { createCurrentUiContextVoiceToolPort } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import { registerCurrentUiContextActionPort } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { usageAppCallsSourceId } from '@/sync/domains/usage/usageAppCallsSource';
import { t } from '@/text';
import { UsageWidgetPage } from './UsageWidgetPage';
import { useUsageAppEnvironments } from './useUsageAppEnvironments';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { UsageFilterBar } from './UsageFilterBar';
import { UsageCostFactsWidget } from './widgets/UsageCostFactsWidget';
import { HappierDataMetric, HappierPressable, HappierProvenanceChip, UsageBreakdownsBody } from '@happier-dev/plugin-ui/presentation';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import {
  buildUsageRouteParams,
  resolveUsagePageInitialFilters,
} from './usageRouteParams';
import {
  USAGE_SOURCES_SHOW_AGENTS,
  USAGE_SOURCES_SHOW_APPS,
  type UsageWidgetPageFilter,
} from './useUsageWidgetPageFilters';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => viewport,
  }),
);
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({
    pathname: '/settings/usage',
    segments: () => ['(app)', 'settings', 'usage'],
    params: () => ({}),
  }).module;
});
vi.mock('@/utils/web/radixCjs', async () =>
  (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock(),
);
vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
// The collector daemon's own RPC is an external boundary; Action admission and dispatch stay real.
const daemonRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: daemonRpc }));

const agentTotals: UsageAnalyticsQueryResponse['totals'] = {
  eventCount: 1,
  tokens: {
    input: 10,
    output: 5,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 15,
  },
  cost: { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' },
};
const agentAccounting: UsageAnalyticsQueryResponse = {
  v: 1,
  totals: agentTotals,
  breakdowns: {
    source: [{ key: 'native', ...agentTotals }],
    agent: [{ key: 'claude', ...agentTotals }],
  },
};
const catalog: UsageModelPriceCatalog = {
  v: 1,
  models: {
    'gpt-5-mini': {
      inputUsdPerMillion: 2,
      outputUsdPerMillion: 4,
      cacheReadUsdPerMillion: 1,
      cacheWriteUsdPerMillion: 3,
    },
  },
  provenance: {
    source: 'litellm',
    origin: 'fetched',
    asOfMs: 1000,
    revision: 'catalog-nov-14',
    fetchStatus: 'ready',
  },
};
const tokens = {
  input: 1_000_000,
  output: 1_000_000,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  total: 2_000_000,
};
const operand = (
  modelId: string,
  callCount: number,
  reportedCost: { amount: number; currency: string } | null = null,
) => ({
  bucketStartMs: 1_000,
  provider: 'vendor',
  modelId,
  requestedModel: modelId,
  operation: 'chat',
  callCount,
  tokens,
  tokenCategories: tokens,
  reportedCost,
  firstSeenMs: 1_000,
  lastSeenMs: 2_000,
});

let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
let withdrawProjection: (() => void) | undefined;
let restorePopoverGlobals: (() => void) | undefined;
afterEach(async () => {
  withdrawProjection?.(); withdrawProjection = undefined;
  vi.restoreAllMocks();
  standardCleanup();
  restorePopoverGlobals?.();
  restorePopoverGlobals = undefined;
  viewport.width = 1440;
  retireActiveServerAccountScopeLifetime();
  invalidateUsageQueryResources();
  await home?.dispose();
  home = undefined;
});

// The page's own controls run its published commands through the mounted current-context port, as in the app shell.
function CurrentContextPort() {
  const reader = useOptionalCurrentUiContextReader();
  React.useEffect(() => {
    if (!reader) return;
    return registerCurrentUiContextActionPort((surface, hostAction) => createCurrentUiContextVoiceToolPort({
      reader, invocationSurface: surface, hostAction, readProjection: () => null, readNavigationBinding: () => null,
    }));
  }, [reader]);
  return null;
}

// The route is the page's display-choice owner: it echoes what the page writes, with no approval or setting.
let routed: Record<string, string | undefined> = {};
function RoutedUsagePage({ costMode }: { costMode?: 'reported' }) {
  const [params, setParams] = React.useState<
    Record<string, string | undefined>
  >({ layoutId: 'costs', period: '30days', costMode });
  routed = params;
  const initialFilters = React.useMemo(
    () => resolveUsagePageInitialFilters(params),
    [params],
  );
  const onLayoutChange = React.useCallback(
    (layoutId: string) => setParams((current) => ({ ...current, layoutId })),
    [],
  );
  const onFiltersChange = React.useCallback(
    (filters: Parameters<typeof buildUsageRouteParams>[0]) => {
      const { layoutId: _layoutId, ...owned } = buildUsageRouteParams(filters);
      setParams((current) => ({ ...current, ...owned }));
    },
    [],
  );
  return (
    <UsageWidgetPage
      initialFilters={initialFilters}
      onFiltersChange={onFiltersChange}
      onLayoutChange={onLayoutChange}
    />
  );
}

const visibleGeometry = {
  measureInWindow: (
    done: (x: number, y: number, width: number, height: number) => void,
  ) => done(0, 0, 1000, 300),
};
// One node for a card's whole life, as on a real host: React asks for it again on every render, and a card drops the
// place it measured on another node.
const cardGeometry = { ...visibleGeometry, style: {} };

async function mountUsagePageWithApps(
  items: readonly ReturnType<typeof operand>[],
  costMode?: 'reported',
  beforeEnvironmentResponse?: () => Promise<void | Response>,
  options?: { secondEnvironment?: boolean; collectorUnavailable?: (environmentId: string) => boolean },
) {
    const serverIdentityId = 'srv_usage_apps_page';
    const callCount = items.reduce((sum, item) => sum + item.callCount, 0);
    const reportedCostCallCount = items.reduce((sum, item) => sum + (item.reportedCost ? item.callCount : 0), 0);
    const collector = createTelemetryCollectorActionBoundary({ machineId: 'collector-1', accountId: 'account-a',
      serverIdentityId, readCosts: (input) => input.source.kind === 'environment' && options?.collectorUnavailable?.(input.source.environmentId)
        ? { ok: false, status: 'unavailable', code: 'collector_unavailable', reason: 'Collector unavailable' }
        : ({ ok: true, source: input.source, since: input.since,
        until: input.until, items: [...items],
        coverage: { callCount, tokenCategoryCallCount: callCount, reportedCostCallCount, lostObservations: 0, reason: null } }) });
    daemonRpc.mockImplementation(collector.answerDaemonRpc);
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
    const mountedHome = await serveActionHomes({
      homes: [
        {
          key: 'a',
          serverUrl: 'https://usage-your-apps-page.test',
          accountId: 'account-a',
          serverIdentityId,
          currentAccount: true,
        },
      ],
      route: async (request) => {
        if (
          request.path === '/v1/features' ||
          request.path === '/v1/features/authenticated'
        )
          return Response.json(createRootLayoutFeaturesResponse());
        if (request.path === '/v1/kv/bulk')
          return Response.json({ values: [] });
        if (request.path === '/v2/usage/query')
          return Response.json(agentAccounting);
        if (request.path === '/v1/account/usage/prices')
          return Response.json(catalog);
        if (request.path === '/v1/deployments/environments') {
          const response = await beforeEnvironmentResponse?.();
          if (response) return response;
          return Response.json({
            ok: true,
            nextCursor: null,
            coverage: 'complete',
            projectSources: [{ id: 'source-billing', name: 'billing-api' }],
            items: [
              {
                ...createDeploymentEnvironmentHeaderV1({
                  id: 'env-prod',
                  serverId: serverIdentityId,
                  projectSourceId: 'source-billing',
                  telemetryMachineId: 'collector-1',
                }),
                name: 'Production',
              },
              ...(options?.secondEnvironment ? [{
                ...createDeploymentEnvironmentHeaderV1({
                  id: 'env-staging',
                  serverId: serverIdentityId,
                  projectSourceId: 'source-billing',
                  telemetryMachineId: 'collector-1',
                }),
                name: 'Staging',
              }] : []),
            ],
          });
        }
        const collected = collector.handle(request);
        if (collected) return collected;
        return (
          artifacts.handle(request.url.toString(), { method: request.method }) ??
          createEmptyAccountBootstrapHttpResponse(request.path, {
            method: request.method,
          }) ??
          undefined
        );
      },
    });
    home = mountedHome;
    const server = mountedHome.homes.a!;
    withdrawProjection = collector.publishCommittedProjection(server.id);
    publishAppliedActiveServerSnapshot({
      serverId: server.id,
      serverUrl: server.serverUrl,
      generation: 0,
    });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const credentials = (await TokenStorage.getCredentialsForServerUrl(
      server.serverUrl,
    ))!;
    // A widget registers its usage demand only after its lazy body mounts.
    await import('./widgets/UsageWidgetBody');
    const screen = await renderScreen(
      <InjectedAuthProvider credentials={credentials}>
        <MainAppTabStateProvider>
          <AppPaneProvider>
            <CurrentUiContextProvider>
              <CurrentContextPort />
              <RoutedUsagePage costMode={costMode} />
            </CurrentUiContextProvider>
          </AppPaneProvider>
        </MainAppTabStateProvider>
      </InjectedAuthProvider>,
      {
        createNodeMock: (node) =>
          node.props.testID === 'usage-page'
            ? { getInnerViewRef: () => visibleGeometry }
            : cardGeometry,
      },
    );
    await act(async () =>
      screen
        .findByTestId('usage-page')!
        .props.onLayout?.({
          nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 900 } },
        }),
    );
    const { sync } = await import('@/sync/sync');
    await sync.awaitBootstrapForegroundAcquisition();
    const filters = (): readonly UsageWidgetPageFilter[] =>
      screen.findByType(UsageFilterBar).props.scopeFilters;
    const sources = () =>
      filters().find((filter) => filter.field === 'sources');
    const costFacts = () =>
      screen.findAllByType(UsageCostFactsWidget)[0]?.props.slice;
    return { screen, collector, filters, sources, costFacts, mountedHome };
}

const frameTitles = (screen: Awaited<ReturnType<typeof mountUsagePageWithApps>>['screen']) =>
  screen.findAllByType(WidgetFrame).map((frame) => frame.props.title);

async function openSources(screen: Awaited<ReturnType<typeof mountUsagePageWithApps>>['screen']) {
  restorePopoverGlobals = withPopoverWebGlobals();
  await screen.pressByTestIdAsync('usage-filters.sources');
}

describe('Usage Sources: Agents or Your apps', () => {
  it('keeps hidden Sources inventory idle and resumes it on presentation', async () => {
    const allowFirst = createDeferred<void>();
    let delayed = false;
    const { mountedHome } = await mountUsagePageWithApps([], undefined, () => {
      if (delayed) return Promise.resolve();
      delayed = true;
      return allowFirst.promise;
    });
    const authority = captureActiveServerAccountScopeLifetime()!;
    const reads = () => mountedHome.httpRequests.filter(request => request.path === '/v1/deployments/environments');
    let renders = 0;
    let names: readonly string[] | undefined;
    const Inventory = React.memo(function Inventory() {
      renders++;
      names = useUsageAppEnvironments(authority, true).environments?.map(environment => environment.name);
      return null;
    });
    const layout = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider
      active={presented} presentationActive={presented}><Inventory /></PluginSurfaceFocusEligibilityProvider>;
    const inventory = await renderScreen(layout(false));
    try {
      await flushHookEffects({ cycles: 12, turns: 12 });
      const hiddenMountReads = reads().length;
      expect.soft(hiddenMountReads).toBe(0);
      await inventory.update(layout(true));
      await expect.poll(() => reads().length).toBe(1);
      await inventory.update(layout(false));
      const rendersOnHide = renders;
      const abortedWhileHidden = reads()[0]?.signal?.aborted;
      allowFirst.resolve();
      await flushHookEffects({ cycles: 20, turns: 20 });
      const hiddenResponseRenders = renders - rendersOnHide;
      console.info('[usage-waste] hidden inventory', { hiddenMountReads, abortedWhileHidden, hiddenResponseRenders });
      expect.soft(abortedWhileHidden).toBe(true);
      expect.soft(hiddenResponseRenders).toBe(0);
      expect.soft(names).toBeUndefined();
      await inventory.update(layout(true));
      await expect.poll(() => names).toEqual(['Production']);
      const reopenedReads = reads().length;
      await inventory.update(layout(false));
      await inventory.update(layout(true));
      await flushHookEffects({ cycles: 12, turns: 12 });
      expect.soft(reopenedReads).toBe(2);
      expect(reads()).toHaveLength(reopenedReads);
    } finally {
      allowFirst.resolve();
      await inventory.unmount();
    }
  });

  it.each(['desktop', 'phone'] as const)('shows an app list failure in Sources and recovers on Retry on %s', async (device) => {
    const phone = device === 'phone';
    viewport.width = phone ? 390 : 1440;
    let fail = true;
    const { screen, sources, mountedHome } = await mountUsagePageWithApps([], undefined, async () =>
      fail ? Response.json({ error: 'unavailable' }, { status: 503 }) : undefined);
    const reads = () => mountedHome.httpRequests.filter(request => request.path === '/v1/deployments/environments');
    const retryId = phone ? 'usage-filters.scope.retry-apps' : 'usage-filters.sources.retry-apps';
    if (phone) {
      restorePopoverGlobals = withPopoverWebGlobals();
      await screen.pressByTestIdAsync('usage-filters.scope');
      await screen.pressByTestIdAsync('usage-filters.scope:open:sources');
    } else {
      await openSources(screen);
    }
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId(retryId)).not.toBeNull();
      expect(screen.getTextContent()).toContain(t('pluginSurfaces.state.namedFailed', { name: t('usage.board.page.sourcesApps') }));
    });
    expect(reads()).toHaveLength(1);
    expect(sources()?.options.some(option => option.id === USAGE_SOURCES_SHOW_APPS)).toBe(false);

    fail = false;
    await screen.pressByTestIdAsync(retryId);
    await waitForHomeGovernance(() => {
      expect(sources()?.options.some(option => option.id === USAGE_SOURCES_SHOW_APPS)).toBe(true);
      expect(screen.findByTestId(retryId)).toBeNull();
    });
    expect(reads()).toHaveLength(2);
  });

  it("switches the same Costs widgets to the apps' collector calls at the viewer's prices and back, never summing the two", async () => {
    const { screen, collector, filters, sources, costFacts, mountedHome } = await mountUsagePageWithApps(
      [operand('gpt-5-mini', 3), operand('llama-3.3-70b', 1)]);

    const environmentRequests = () => mountedHome.httpRequests.filter(request => request.path === '/v1/deployments/environments');
    await flushHookEffects({ cycles: 8, turns: 8 });
    expect(environmentRequests()).toHaveLength(0);
    await openSources(screen);
    // Agents lead; the opened chooser offers Your apps once it finds an app with a collector.
    await waitForHomeGovernance(() =>
      expect(sources()?.options.map((option) => option.id)).toContain(
        USAGE_SOURCES_SHOW_APPS,
      ),
    );
    expect(sources()?.shown).toBe('agents');
    expect(environmentRequests()).toHaveLength(1);
    expect(filters().map((filter) => filter.field)).toEqual([
      'sources',
      'agents',
      'machines',
      'projects',
    ]);

    await screen.pressByTestIdAsync(`usage-filters.sources:sources.show:${USAGE_SOURCES_SHOW_APPS}`);
    await flushHookEffects({ cycles: 40 });
    expect(JSON.parse(routed.scope!).sources).toEqual([
      usageAppCallsSourceId('env-prod'),
    ]);
    await waitForHomeGovernance(() => {
      expect(filters().map((filter) => filter.field)).toEqual([
        'sources',
        'environments',
      ]);
      expect(sources()?.shown).toBe('apps');
      expect(costFacts()?.costFactTotals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'api_equivalent', amountUsd: 6 }),
          expect.objectContaining({
            kind: 'unpriced',
            eventCount: 1,
            amountUsd: null,
          }),
        ]),
      );
    });
    expect(collector.reads).toContainEqual(
      expect.objectContaining({ source: expect.objectContaining({ environmentId: 'env-prod' }) }),
    );
    // App calls have no Agent: the Costs ranking by agent ranks the Environments that made them, under their name.
    await waitForHomeGovernance(() => {
      expect(frameTitles(screen)).toContain('Environments');
      expect(frameTitles(screen)).not.toContain('Agents');
      const ranking = screen.findAllByType(UsageBreakdownsBody)[0]?.props.model;
      expect(ranking?.blocks.map((block: { id: string }) => block.id)).toEqual(['source']);
      expect(ranking?.blocks[0].rows.map((row: { label: string }) => row.label)).toEqual(['Production']);
      // The cost lead owns the lower-bound qualification for this ranking.
      const rankingFrame = screen.findAllByType(WidgetFrame).find(frame => frame.props.title === 'Environments');
      const apiBasis = t('usage.board.page.basisApiEquivalent');
      expect(rankingFrame?.props.source ?? '').not.toContain(apiBasis);
      expect(ranking!.blocks[0].rows[0].value).toBe(6);
      expect(ranking!.blocks[0].rows[0].annotation).not.toContain(t('usage.board.page.atLeast'));
      expect(ranking!.blocks[0].rows[0].annotation).not.toContain(t('usage.board.page.costRowPartUnpriced'));
      expect(ranking!.blocks[0].rows[0].annotation).not.toContain(apiBasis);
    });
    expect(screen.findByTestId('usage-page.cards')?.props.accessibilityElementsHidden).not.toBe(true);
    expect(
      mountedHome.httpRequests
        .filter((request) => request.path === '/v2/usage/query')
        .some((request) => JSON.stringify(request.body).includes('app_calls:')),
      'App calls never reach the Agents ledger',
    ).toBe(false);

    await screen.pressByTestIdAsync(`usage-filters.sources:sources.show:${USAGE_SOURCES_SHOW_AGENTS}`);
    await flushHookEffects({ cycles: 40 });
    expect(JSON.parse(routed.scope!).sources).toEqual([]);
    await waitForHomeGovernance(() => {
      expect(sources()?.shown).toBe('agents');
      expect(
        costFacts()?.costFactTotals?.some(
          (fact: { kind: string }) => fact.kind === 'unpriced',
        ),
      ).toBe(false);
      expect(frameTitles(screen)).toContain('Agents');
    });
    expect(screen.findByTestId('usage-page.appsNothingRecorded') ?? null).toBeNull();
  });

  it('refreshes the retained Environment inventory only for the Home that changed', async () => {
    let empty = true;
    const { screen, sources, mountedHome } = await mountUsagePageWithApps([], undefined, async () =>
      empty ? Response.json({ ok: true, nextCursor: null, coverage: 'complete', projectSources: [], items: [] }) : undefined);
    const authority = captureActiveServerAccountScopeLifetime()!;
    const reads = () => mountedHome.httpRequests.filter(request => request.path === '/v1/deployments/environments');
    const hasApps = () => sources()?.options.some(option => option.id === USAGE_SOURCES_SHOW_APPS);
    await openSources(screen);
    await waitForHomeGovernance(() => expect(reads()).toHaveLength(1));
    await flushHookEffects({ cycles: 20, turns: 20 });
    expect(hasApps()).toBe(false);
    await screen.pressByTestIdAsync('usage-filters.sources');
    const { entityId } = buildDeploymentAccountChangeV1({ environmentId: 'env-prod', projectSourceId: 'source-billing', revision: 1 });
    empty = false;
    await act(async () => { publishHomeAccountChange('another-home', [entityId], { changeKinds: ['account'] }); });
    await screen.pressByTestIdAsync('usage-filters.sources');
    await flushHookEffects();
    expect(hasApps()).toBe(false);
    expect(reads()).toHaveLength(1);
    await screen.pressByTestIdAsync('usage-filters.sources');
    await act(async () => { publishHomeAccountChange(authority.scope.serverId, [entityId], { changeKinds: ['account'] }); });
    await flushHookEffects();
    expect(reads()).toHaveLength(1);
    await screen.pressByTestIdAsync('usage-filters.sources');
    await waitForHomeGovernance(() => expect(hasApps()).toBe(true));
    expect(reads()).toHaveLength(2);
  });

  it('drills from an Environment cost row into the Environment filter and clears it again', async () => {
    const { screen, filters, sources, costFacts } = await mountUsagePageWithApps(
      [operand('gpt-5-mini', 1, { amount: 4, currency: 'USD' })], 'reported', undefined, { secondEnvironment: true });
    await openSources(screen);
    await waitForHomeGovernance(() => expect(sources()?.options.map(option => option.id)).toContain(USAGE_SOURCES_SHOW_APPS));
    await screen.pressByTestIdAsync(`usage-filters.sources:sources.show:${USAGE_SOURCES_SHOW_APPS}`);
    await screen.pressByTestIdAsync('usage-filters.sources');
    const source = usageAppCallsSourceId('env-prod');
    const drill = () => screen.findAllByType(UsageBreakdownsBody)[0]?.props.model.blocks[0];
    const drillId = () => `${drill()?.testID}.drill.${source}`;
    await waitForHomeGovernance(() => expect(drill()?.rows).toHaveLength(2));
    await screen.pressByTestIdAsync(drillId());
    await waitForHomeGovernance(() => {
      expect(JSON.parse(routed.scope!).sources).toEqual([source]);
      expect(filters().find(filter => filter.field === 'environments')?.selected).toEqual(['env-prod']);
      expect(drill()?.rows).toHaveLength(1);
      expect(costFacts()?.shownQuery.sources).toEqual([source]);
      expect(screen.findAllByType(HappierPressable).find(row => row.props.testID === drillId())?.props.selected).toBe(true);
    });
    await screen.pressByTestIdAsync(drillId());
    await waitForHomeGovernance(() =>
      expect(JSON.parse(routed.scope!).sources).toEqual([source, usageAppCallsSourceId('env-staging')]));
  });

  it('attributes reported Costs to the provider after Show switches to Your apps', async () => {
    const { screen, sources } = await mountUsagePageWithApps(
      [operand('gpt-5-mini', 1, { amount: 4, currency: 'USD' })], 'reported',
    );
    await openSources(screen);
    await waitForHomeGovernance(() => expect(sources()?.options.map(option => option.id)).toContain(USAGE_SOURCES_SHOW_APPS));
    await screen.pressByTestIdAsync(`usage-filters.sources:sources.show:${USAGE_SOURCES_SHOW_APPS}`);
    const perMillion = () => screen.findAllByType(HappierDataMetric)
      .find(metric => String(metric.props.testID).endsWith('.perMtok'));
    const breakdowns = () => screen.findAllByType(WidgetFrame).find(frame => frame.props.title === 'Environments');
    await waitForHomeGovernance(() => {
      expect(sources()?.shown).toBe('apps');
      expect(perMillion()?.props.value).toBe(2);
      expect(breakdowns()).toBeDefined();
    });

    const providerLabel = t('usage.board.page.factReportedByProvider');
    await waitForHomeGovernance(() => {
      // The page's basis selector names the provider once; the lead's basis chip would only repeat it (82 #5).
      expect(screen.findByType(UsageFilterBar).props.resolvedCostBasisLabel).toBe(providerLabel);
      expect(screen.findAllByType(HappierProvenanceChip).map(chip => chip.props.label)).not.toContain(providerLabel);
    });
    expect(perMillion()?.props.caption ?? '').not.toContain(providerLabel);
    expect(breakdowns()?.props.source ?? '').not.toContain(providerLabel);
    expect(screen.getTextContent()).not.toMatch(/reported by agents/i);
    const rows = screen.findAllByType(UsageBreakdownsBody)[0]?.props.model.blocks[0]?.rows;
    expect(rows).toHaveLength(1);
    expect(rows![0]?.annotation).not.toContain(providerLabel);
  });

  it('says once, with its scene and a way to the apps, when the shown apps recorded no model call in the period', async () => {
    viewport.width = 390;
    let unavailable = true;
    const { screen, sources, mountedHome, costFacts } = await mountUsagePageWithApps([], undefined, undefined, {
      secondEnvironment: true, collectorUnavailable: id => id === 'env-staging' && unavailable,
    });
    restorePopoverGlobals = withPopoverWebGlobals();
    await screen.pressByTestIdAsync('usage-filters.scope');
    const environmentRequests = () => mountedHome.httpRequests.filter(request => request.path === '/v1/deployments/environments');
    await flushHookEffects({ cycles: 8, turns: 8 });
    expect(environmentRequests()).toHaveLength(0);
    await screen.pressByTestIdAsync('usage-filters.scope:open:sources');
    await waitForHomeGovernance(() => expect(sources()?.options.map((option) => option.id)).toContain(USAGE_SOURCES_SHOW_APPS));
    expect(environmentRequests()).toHaveLength(1);
    await screen.pressByTestIdAsync(`usage-filters.scope:sources.show:${USAGE_SOURCES_SHOW_APPS}`);
    await waitForHomeGovernance(() => expect(costFacts()?.accounting?.coverage?.reasons).toContain('incomplete_history'));
    expect.soft(screen.findByTestId('usage-page.appsNothingRecorded') ?? null).toBeNull();
    expect.soft(screen.findByTestId('usage-page.cards')?.props.accessibilityElementsHidden).toBe(false);
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(t('usage.board.page.coverageReason_incomplete_history')));

    unavailable = false;
    await act(async () => { invalidateUsageQueryResources(); });
    await waitForHomeGovernance(() => {
      const empty = screen.findAllByType(EmptyState).find((state) => state.props.testID === 'usage-page.appsNothingRecorded');
      expect(empty?.props).toEqual(expect.objectContaining({ scene: 'searchWaiting',
        primaryAction: expect.objectContaining({ testID: 'usage-page.appsNothingRecorded.action' }) }));
    });
    // Starting a session is the Agents' next step, not the apps'.
    expect(screen.findByTestId('usage-page.header.nothingRecordedAction') ?? null).toBeNull();
    // The scene says it once: the cards step aside (still reading, so the page keeps deciding) rather than each saying "Nothing yet".
    expect(screen.findByTestId('usage-page.cards')?.props.accessibilityElementsHidden).toBe(true);
    await flushHookEffects({ cycles: 40 });
    expect(screen.findAllByType(EmptyState).some((state) => state.props.testID === 'usage-page.appsNothingRecorded')).toBe(true);
  });
});
