import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createMountedCurrentUiContextWrapper, renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { IntervalTimeline, UsageDayHorizon, UsageLaterHorizon } from '@happier-dev/plugin-ui/presentation';
import { AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY, AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { normalizeUsageQuery, resolveUsageQueryPeriod } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { resolveUsageHowYouWork } from '@happier-dev/protocol/usage/resolveUsageHowYouWork';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { act, createDeferred, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import {
  buildWidgetSurfaceArtifactHeaderV1,
  buildWidgetSurfaceArtifactIdV1,
  createUsageWidgetPresets,
  getWidgetSizeFootprintV1,
  flattenWidgetLayoutWidgetsV1,
  WidgetAreaLayoutV1Schema,
  WidgetAreaPresetV1Schema,
} from '@happier-dev/protocol/widgets';
import { usageQaAccountingFixture } from '@/dev/testkit/fixtures/usageQaAccountingFixture';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { formatUsageClockMinutes } from './usageHowYouWorkPresentation';
import { AUTOMATION_TEMPLATE_V02_PLAIN } from '../../../../../../../packages/protocol/src/automations/automationTemplateV02.testFixtures';

import { t } from '@/text';
import { UsageWidgetPage } from '../UsageWidgetPage';
import { UsageWidgetBody } from './UsageWidgetBody';

const account = createProviderSettingsAccountHarness();
let afterEachHome: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
  pathname: '/settings/usage',
  segments: ['(app)', 'settings', 'usage'],
}).module);

/** A Home card of this size: the footprint it declares and the body room it is given. */
const cardRoom = (size: 'small' | 'wide' | 'medium' | 'full' | 'tall' | 'large', width: number, height: number) => ({
  size, footprint: getWidgetSizeFootprintV1('home', size)!, geometry: { width, height }, bodyAllowance: height });

afterEach(async () => {
  standardCleanup();
  await afterEachHome?.dispose();
  afterEachHome = undefined;
  await account.reset();
  vi.restoreAllMocks();
});

it('renders only the chosen local day of Machine timeline work and returns to today when cleared', async () => {
  const { UsageParallelWidget } = await import('./UsageParallelWidget');
  const { resolveUsageWidgetQuery } = await import('./usageWidgetBatch');
  const { serverId } = await account.restore({ serverIdentityId: 'srv_machine_timeline_day', machines: [] });
  const minute = 60_000;
  const now = Date.UTC(2026, 11, 12, 12);
  const localMidnight = Date.UTC(2026, 11, 9, 23);
  const yesterday = Date.UTC(2026, 11, 11, 10);
  const today = Date.UTC(2026, 11, 12, 10);
  const facts = [
    { sessionId: 'earlier', startMs: localMidnight + minute, duration: 7 },
    { sessionId: 'later', startMs: yesterday, duration: 11 },
    { sessionId: 'today', startMs: today, duration: 3 },
  ].map(({ sessionId, startMs, duration }) => ({
    workId: JSON.stringify([sessionId, 'turn']), evidenceId: sessionId, agentId: 'claude',
    machineId: 'machine', kind: 'busy' as const, startMs, endMs: startMs + duration * minute,
  }));
  const body = (day?: string) => {
    const { query } = resolveUsageWidgetQuery({ timeZoneOffsetMinutes: 60 },
      { style: 'timeline', period: { relative: '7days' }, ...(day === undefined ? {} : { day }) },
      'usage_parallel', false)!;
    const period = resolveUsageQueryPeriod(query, now);
    const howYouWork = resolveUsageHowYouWork({
      period: { startMs: period.startMs!, endMs: period.endMs! },
      timeZoneOffsetMinutes: query.timeZoneOffsetMinutes, nowMs: now, detail: { status: 'available', facts },
    });
    const slice = { ...resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!, howYouWork };
    return <UsageParallelWidget id="usage_parallel" serverId={serverId} testID="timeline"
      presentation={{ style: 'timeline', day }} query={query} slice={slice} model={{ refresh: async () => {} }} />;
  };
  const screen = await renderMountedCurrentUiContext(body());
  try {
    const marks = () => screen.findAllByType(IntervalTimeline)
      .find(node => node.props.testID === 'timeline.lanes')?.props.intervals;
    expect(marks()).toMatchObject([{ id: `${facts[2].workId}:busy:0`, start: 660, end: 663 }]);
    await screen.update(body('2026-12-10'));
    expect(marks()).toMatchObject([{ id: `${facts[0].workId}:busy:0`, start: 1, end: 8 }]);
    await screen.update(body('2026-12-11'));
    expect(marks()).toMatchObject([{ id: `${facts[1].workId}:busy:0`, start: 660, end: 671 }]);
    await screen.update(body('2026-12-12'));
    expect(marks()).toMatchObject([{ id: `${facts[2].workId}:busy:0`, start: 660, end: 663 }]);
    await screen.update(body());
    expect(marks()).toMatchObject([{ id: `${facts[2].workId}:busy:0`, start: 660, end: 663 }]);
  } finally { await screen.unmount(); }
});

it('parks Machine name reads on retained Usage cards and catches up on reveal', async () => {
  const { UsageParallelWidget } = await import('./UsageParallelWidget');
  const { UsageBreakdownsWidget } = await import('./UsageBreakdownsWidget');
  const { RankedRows } = await import('@happier-dev/plugin-ui/presentation');
  const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
  const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
  const storagePaths = await import('@/sync/domains/state/storageSubscriptions');
  const { MachinePublishedResourceSummaryV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourceSummaryV1');

  const scope = await account.restore({ serverIdentityId: 'srv_retained_usage_machines', machines: [] });
  const accounting = usageQaAccountingFixture();
  const timelineQuery = normalizeUsageQuery({ period: { startMs: Date.UTC(2026, 11, 10), endMs: Date.UTC(2026, 11, 11) }, timeZoneOffsetMinutes: 0 });
  const breakdownQuery = normalizeUsageQuery({ breakdown: ['machine'], metric: 'tokens' });
  const period = resolveUsageQueryPeriod(timelineQuery, Date.UTC(2026, 11, 12));
  const result = resolveUsagePageAggregation({ queries: [timelineQuery, breakdownQuery],
    accounting: [{ query: breakdownQuery, status: 'available', value: accounting }] }, bundledUsageModelPriceCatalog);
  const breakdown = result.results[1]!;
  const machineId = breakdown.accounting!.breakdowns!.machine![0]!.key;
  const howYouWork = resolveUsageHowYouWork({
    period: { startMs: period.startMs!, endMs: period.endMs! },
    timeZoneOffsetMinutes: 0, nowMs: Date.UTC(2026, 11, 12), detail: { status: 'available', facts: [{
      workId: JSON.stringify(['retained-run', 'turn']), evidenceId: 'retained-run', agentId: 'claude',
      machineId, kind: 'busy', startMs: period.startMs! + 60_000, endMs: period.startMs! + 6 * 60_000,
    }] },
  });
  const timeline = { ...result.results[0]!, howYouWork };
  const machines = Array.from({ length: 20 }, (_, index) => createMachineFixture({
    id: index === 0 ? machineId : `retained-machine-${index}`, metadata: createMachineMetadataFixture({
      displayName: index === 0 ? 'Original name' : `Machine ${index}`, host: `retained-host-${index}`,
    }),
  }));
  const [machine, ...peers] = machines;
  await publishMachineInventoryForTest(scope, machines);

  let inventorySubscriptions = 0;
  let commits = 0;
  const subscribe = storagePaths.subscribeStoragePaths;
  vi.spyOn(storagePaths, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
    const release = subscribe(paths, listener);
    if (!paths.some(path => path[0] === 'state' && ['machines', 'machineListByServerId'].includes(String(path[1])))) return release;
    inventorySubscriptions += 1;
    return () => { inventorySubscriptions -= 1; release(); };
  });
  const model = { refresh: async () => {} };
  const bodies = <React.Profiler id="usage-machine-names" onRender={() => { commits += 1; }}>
    <UsageParallelWidget id="usage_parallel" serverId={scope.serverId} testID="retained-timeline"
      presentation={{ style: 'timeline' }} query={timelineQuery} slice={timeline} model={model} />
    <UsageBreakdownsWidget id="usage_breakdowns" serverId={scope.serverId} testID="retained-breakdowns"
      query={breakdownQuery} slice={breakdown} model={model} />
  </React.Profiler>;
  const page = (active: boolean) => <PluginSurfaceFocusEligibilityProvider active={active}>{bodies}</PluginSurfaceFocusEligibilityProvider>;
  const screen = await renderMountedCurrentUiContext(page(true));
  try {
    const expectName = (name: string) => {
      expect(screen.findByType(IntervalTimeline).props.intervals[0]?.lane).toBe(name);
      expect(screen.findByType(RankedRows).props.rows.find((row: { id: string }) => row.id === machineId)?.label).toBe(name);
    };
    expectName('Original name');
    expect(inventorySubscriptions).toBeGreaterThan(0);
    const resourceUpdate = { ...machine!, daemonStateVersion: 2, daemonState: { resources: MachinePublishedResourceSummaryV1Schema.parse({
      v: 1, vitals: { state: 'unavailable', since: 1, reason: 'reader_failed' }, attention: { level: 'calm', reasons: [] },
    }) } };
    const visibleCommits = commits;
    await act(async () => publishMachineInventoryForTest(scope, [resourceUpdate, ...peers]));
    expect(commits).toBe(visibleCommits);

    await screen.update(page(false));
    const hiddenCommits = commits;
    await act(async () => publishMachineInventoryForTest(scope, [{
      ...resourceUpdate, metadataVersion: 2, metadata: { ...machine!.metadata!, displayName: 'Renamed machine' },
    }, ...peers]));
    expect({ inventorySubscriptions, commits: commits - hiddenCommits }).toEqual({ inventorySubscriptions: 0, commits: 0 });
    expectName('Original name');

    await screen.update(page(true));
    expectName('Renamed machine');
  } finally { await screen.unmount(); }
});

it('names cold saved-Day runs through one scoped display read for only the drawn Sessions', async () => {
  const { UsageParallelWidget } = await import('./UsageParallelWidget');
  const { resolveUsageWidgetQuery } = await import('./usageWidgetBatch');
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const { publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
  const minute = 60_000;
  const day = '2026-12-10';
  const midnight = Date.UTC(2026, 11, 10);
  const now = Date.UTC(2026, 11, 12, 12);
  const persisted = createSessionMetadataHttpBoundary(() => ({}));
  const names = new Map<string, string>();
  const facts = Array.from({ length: 14 }, (_, index) => {
    const sessionId = `historical-${index}`;
    const name = `Historical run ${index}`;
    names.set(sessionId, name);
    persisted.replaceSession(sessionId, createPlainSessionCurrentProjectionRecordFixture({
      id: sessionId, metadataVersion: 7, metadata: { name, path: `/runs/${index}`, host: 'worker' },
    }));
    const startMs = midnight + (480 + 10 * index) * minute;
    return { workId: JSON.stringify([sessionId, 'turn']), evidenceId: sessionId, agentId: 'claude',
      machineId: 'machine', kind: 'busy' as const, startMs, endMs: startMs + 7 * minute };
  });
  const transport = createSessionReadBatchHttpBoundary(request => {
    if (request.path === '/v2/sessions' || request.path === '/v2/sessions/active') {
      return Response.json({ sessions: [], hasNext: false, nextCursor: null });
    }
    return persisted.handle(request.url, { method: request.method, headers: request.headers,
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    }) ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
  });
  const homes = await serveAccountHomes({ homes: [{ key: 'owner', serverUrl: 'https://saved-day-titles.test',
    accountId: 'saved-day-titles', currentAccount: true }], route: request => transport.handle(request) });
  afterEachHome = homes;
  await homes.restoreActiveConnection();
  const { sync } = await import('@/sync/syncEngine');
  await sync.refreshSessions({ awaitSessionListHydration: true });
  const serverId = homes.homes.owner!.id;
  publishAppliedActiveServerRuntimeAvailability(true);
  const { query } = resolveUsageWidgetQuery({ timeZoneOffsetMinutes: 0 },
    { style: 'timeline', period: { relative: '7days' }, day }, 'usage_parallel', false)!;
  const period = resolveUsageQueryPeriod(query, now);
  const howYouWork = resolveUsageHowYouWork({ period: { startMs: period.startMs!, endMs: period.endMs! },
    timeZoneOffsetMinutes: 0, nowMs: now, detail: { status: 'available', facts } });
  const slice = { ...resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!, howYouWork };
  const body = <UsageParallelWidget id="usage_parallel" serverId={serverId} testID="cold-timeline"
    presentation={{ style: 'timeline', day }} query={query} slice={slice} model={{ refresh: async () => {} }} />;
  const { WidgetPresentationProvider } = await import('@happier-dev/plugin-ui');
  const renderPlacement = (room: ReturnType<typeof cardRoom>) => <WidgetPresentationProvider value={room}>
    <WidgetFrameBodyRowsContext.Provider value={6}>{body}</WidgetFrameBodyRowsContext.Provider>
  </WidgetPresentationProvider>;
  const screen = await renderMountedCurrentUiContext(renderPlacement(cardRoom('small', 477, 96)));
  const rows = () => screen.findByType(UsageDayHorizon).props.rows as React.ComponentProps<typeof UsageDayHorizon>['rows'];
  const reads = () => homes.httpRequests.filter(request => request.path === '/v2/sessions/read-batch');
  const expectNames = (shown: typeof facts) => {
    for (const fact of shown) {
      expect(rows().find(row => row.id === fact.evidenceId)?.name).toBe(names.get(fact.evidenceId));
    }
  };
  const expectDisplayRead = (input: unknown, shown: typeof facts) => {
    expect(input).toMatchObject({ sessionIds: expect.arrayContaining(shown.map(fact => fact.evidenceId)),
      includeTurns: false, includeMessages: false });
    expect((input as { sessionIds: readonly string[] }).sessionIds).toHaveLength(shown.length);
  };
  try {
    // A short card draws the latest Sessions and names only those.
    const drawn = facts.slice(-7);
    await waitForHomeGovernance(() => expectNames(drawn));
    expect(reads()).toHaveLength(1);
    expectDisplayRead(reads()[0]!.body, drawn);

    await screen.update(renderPlacement(cardRoom('full', 1000, 232)));
    const remaining = facts.filter(fact => !drawn.includes(fact));
    await waitForHomeGovernance(() => expectNames(remaining));
    expect(reads()).toHaveLength(2);
    expectDisplayRead(reads()[1]!.body, remaining);
    expect(persisted.writes).toEqual([]);
  } finally { await screen.unmount(); }
});

it('shows the same later Automation page in Today and the Usage page and removes the fold when only tomorrow remains', async ({ onTestFailed }) => {
  let phase = 'restore Account';
  onTestFailed(() => { console.info('Later Automation publication stopped during', phase); });
  const now = Date.UTC(2026, 11, 12, 21);
  const minute = 60_000;
  const startedAt = performance.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now + Math.floor(performance.now() - startedAt));
  vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-60);
  const storedSchedule = (id: number, name: string, nextRunAt: number, enabled = true) => AutomationDefinitionDetailSchema.parse({
    id: `schedule-${id}`, workflowDefinitionId: null, targetType: 'newSession', existingSessionId: null,
    name, description: null, enabled: true, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
    assignments: [], managedTarget: null, templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN,
    triggers: [{ id: `33333333-3333-4333-8333-33333333333${id}`, revision: 1, enabled, createdAt: 1, updatedAt: 1,
      triggerDefinitionEnvelope: null, kind: 'schedule', nextRunAt,
      schedule: { kind: 'interval', scheduleExpr: null, everyMs: minute, timezone: null } }],
  });
  const tomorrow = storedSchedule(1, 'Tomorrow', now + 120 * minute);
  const continuation = createDeferred<void>();
  let holdContinuation = false;
  let laterPage = [storedSchedule(2, 'Build report', now + 15 * minute),
    storedSchedule(3, 'Send report', now + 90 * minute), storedSchedule(4, 'Paused', now + 30 * minute, false)];
  const { serverId } = await account.restore({ serverIdentityId: 'srv_later_today', machines: [], httpAnswers: {
    'POST /v2/usage/query': { body: usageQaAccountingFixture() },
    'POST /v3/automations/query': { select: async input => {
      const { cursor, managedTargetUnindexed, legacySessionLifecycleSelections } = input as {
        cursor?: string; managedTargetUnindexed?: boolean; legacySessionLifecycleSelections?: boolean;
      };
      if (managedTargetUnindexed || legacySessionLifecycleSelections) return { body: { automations: [], nextCursor: null } };
      if (cursor && holdContinuation) await continuation.promise;
      return { body: cursor ? { automations: laterPage, nextCursor: null } : { automations: [tomorrow], nextCursor: 'later' } };
    } },
  } });
  phase = 'prepare mounted Usage fixtures';
  const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
  const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const { publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
  publishAppliedActiveServerRuntimeAvailability(true);
  // The stock How you work preset defaults to Lanes. Save the Timeline view the test shares with Today.
  const preset = WidgetAreaPresetV1Schema.parse(createUsageWidgetPresets().find(view => view.id === 'how-you-work'));
  const today = flattenWidgetLayoutWidgetsV1(preset.items).find(item =>
    item.instance.definition.kind === 'builtin' && item.instance.definition.id === 'usage_parallel')!;
  const layout = WidgetAreaLayoutV1Schema.parse({
    v: 1,
    surface: { ...lifetime.scope, owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId: preset.id } },
    name: preset.name,
    items: [{ ...today, size: 'full', instance: { ...today.instance,
      bindings: { ...today.instance.bindings, style: { kind: 'value', value: 'timeline' } },
    } }],
  });
  account.home.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture({
    id: buildWidgetSurfaceArtifactIdV1(layout.surface), header: buildWidgetSurfaceArtifactHeaderV1(layout),
    title: preset.name, body: JSON.stringify(layout), isDecrypted: true,
    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: now, updatedAt: now,
  }, lifetime.scope.accountId));
  holdContinuation = true;
  const renderToday = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>
    <UsageWidgetBody id="usage_parallel" serverId={serverId}
      testID="today" input={{ period: { relative: 'today' }, style: 'timeline' }} />
  </PluginSurfaceFocusEligibilityProvider>;
  phase = 'mount Today';
  const screen = await renderScreen(renderToday(true), {
    wrapper: await createMountedCurrentUiContextWrapper(),
  });
  // The widget's own read names the hosted Site; other owners query the same route without it.
  const scheduleReads = () => account.home.requestsFor(`/v3/automations/query?${AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY}=1`).length;
  const publishScheduleChange = (ids: string[]) => publishHomeAccountChange(lifetime.scope.serverId, ids,
    { source: 'socket', changeKinds: ['automation'] });
  let page: Awaited<ReturnType<typeof renderScreen>> | undefined;
  const marks = (visit: Awaited<ReturnType<typeof renderScreen>>) => visit.findAllByType(IntervalTimeline)
    .find(node => typeof node.props.testID === 'string' && node.props.testID.endsWith('.laterToday.marks'));
  const scheduled = [
    { kind: 'point', end: null, datum: { label: 'Send report', value: formatUsageClockMinutes(23 * 60 + 30) } },
    { kind: 'point', end: null, datum: { label: 'Build report', value: formatUsageClockMinutes(22 * 60 + 15) } },
  ];
  try {
    try {
      phase = 'read Later today coverage before the continuation';
      await waitForHomeGovernance(() => expect(screen.findHostByTestId('today.laterToday.coverage')).toBeTruthy());
      expect(marks(screen)).toBeUndefined();
    } finally {
      holdContinuation = false;
      await act(async () => continuation.resolve());
    }
    phase = 'draw Today marks after the continuation';
    await waitForHomeGovernance(() => expect(marks(screen)?.props.intervals).toMatchObject(scheduled));

    phase = 'mount the Usage page';
    const geometry = {
      measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(0, 0, 1000, 280),
      getBoundingClientRect: () => ({ x: 0, y: 0, width: 1000, height: 280 }),
    };
    page = await renderMountedCurrentUiContext(
      <UsageWidgetPage initialFilters={{ layoutId: preset.id, period: 'today', metric: 'tokens', costMode: 'auto', focus: null,
        queryOverrides: { timeZoneOffsetMinutes: 60 } }} />,
      { createNodeMock: node => node.props.testID === 'usage-page'
        ? { getInnerViewRef: () => geometry } : geometry },
    );
    const usagePage = page;
    await act(async () => usagePage.findByTestId('usage-page')!.props.onLayout?.({
      nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 900 } },
    }));
    phase = 'admit the Timeline body in the Usage page viewport';
    const widget = `usage-area.widget.${today.instance.id}`;
    const frame = `${widget}.frame`;
    const measuredBody = () => usagePage.findHostByTestId(`${frame}.viewportBody`)
      ?? usagePage.findHostByTestId(`${frame}.viewport`);
    await waitForHomeGovernance(() => {
      expect(measuredBody()?.props.onLayout, 'Usage page Timeline frame').toBeTypeOf('function');
      expect(usagePage.findHostByTestId(`${widget}.bodyHeight`), 'Timeline body in the measured viewport').not.toBeNull();
    });
    await act(async () => measuredBody()?.props.onLayout({
      nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 280 } },
    }));
    phase = 'draw the same scheduled marks on the Usage page';
    await waitForHomeGovernance(() => expect(marks(usagePage)?.props.intervals, 'Usage page scheduled marks').toMatchObject(scheduled));
    const pageFoldId = marks(usagePage)!.props.testID.slice(0, -'.marks'.length);

    phase = 'remove both Later today folds after a schedule publication';
    laterPage = [];
    const beforeWake = scheduleReads();
    await act(async () => publishScheduleChange(['schedule-2', 'schedule-3']));
    await waitForHomeGovernance(() => {
      expect(scheduleReads()).toBeGreaterThan(beforeWake);
      expect(screen.findHostByTestId('today.laterToday')).toBeNull();
      expect(marks(usagePage)).toBeUndefined();
      expect(usagePage.findHostByTestId(pageFoldId)).toBeNull();
    });

    await page.unmount();
    page = undefined;
    phase = 'keep the hidden Today from reading on publication';
    await screen.update(renderToday(false));
    const beforeHiddenChange = scheduleReads();
    laterPage = [storedSchedule(5, 'Review report', now + 30 * minute)];
    await act(async () => publishScheduleChange(['schedule-5']));
    await flushHookEffects();
    expect(scheduleReads()).toBe(beforeHiddenChange);
    phase = 'draw the new schedule when Today reopens';
    await screen.update(renderToday(true));
    await waitForHomeGovernance(() => expect(marks(screen)?.props.intervals).toMatchObject([
      { kind: 'point', end: null, datum: { label: 'Review report', value: formatUsageClockMinutes(22 * 60 + 30) } },
    ]));
  } finally {
    await page?.unmount();
    await screen.unmount();
  }
});

it('keeps Later today beside the day on a wide card however busy the day is, and leaves a narrow card to the day (Today b)', async () => {
  const minute = 60_000;
  const dayStart = Date.UTC(2026, 11, 12);
  const now = dayStart + 12 * 60 * minute;
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const storedSchedule = (id: number, nextRunAt: number) => AutomationDefinitionDetailSchema.parse({
    id: `budget-${id}`, workflowDefinitionId: null, targetType: 'newSession', existingSessionId: null,
    name: `Run ${id}`, description: null, enabled: true, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
    assignments: [], managedTarget: null, templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN,
    triggers: [{ id: `44444444-4444-4444-8444-4444444444${String(id).padStart(2, '0')}`, revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
      triggerDefinitionEnvelope: null, kind: 'schedule', nextRunAt,
      schedule: { kind: 'interval', scheduleExpr: null, everyMs: minute, timezone: null } }],
  });
  const later = Array.from({ length: 10 }, (_, index) => storedSchedule(index + 1, now + (index + 1) * 25 * minute));
  await account.restore({ serverIdentityId: 'srv_today_budget', machines: [], httpAnswers: {
    'POST /v3/automations/query': { select: async input => {
      const { managedTargetUnindexed, legacySessionLifecycleSelections } = input as {
        managedTargetUnindexed?: boolean; legacySessionLifecycleSelections?: boolean;
      };
      return { body: { automations: managedTargetUnindexed || legacySessionLifecycleSelections ? [] : later, nextCursor: null } };
    } },
  } });
  const { UsageParallelWidget } = await import('./UsageParallelWidget');
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const { WidgetFrameBodyCaptionContext } = await import('@/components/widgets/frame/widgetFrameBodyCaption');
  const { WidgetPresentationProvider } = await import('@happier-dev/plugin-ui');
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const period = { startMs: dayStart, endMs: dayStart + 24 * 60 * minute };
  const query = normalizeUsageQuery({ period, timeZoneOffsetMinutes: 0 });
  const captions: (string | null)[] = [];
  const card = async (sessions: number, width: number) => {
    const facts = Array.from({ length: sessions }, (_, index) => ({ workId: JSON.stringify([`s${index}`, 't']), evidenceId: `s${index}-t`,
      agentId: 'claude', machineId: 'machine', kind: 'busy' as const,
      startMs: dayStart + (9 * 60 + index * 10) * minute, endMs: dayStart + (9 * 60 + index * 10 + 8) * minute }));
    const howYouWork = resolveUsageHowYouWork({ period, timeZoneOffsetMinutes: 0, nowMs: now, detail: { status: 'available', facts } });
    const slice = { ...resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!, howYouWork };
    return await renderMountedCurrentUiContext(<WidgetFrameBodyCaptionContext.Provider value={caption => { captions.push(caption); }}>
      <WidgetFrameBodyRowsContext.Provider value={6}>
        <WidgetPresentationProvider value={cardRoom(width > 600 ? 'full' : 'medium', width, 232)}>
          <UsageParallelWidget id="usage_parallel" serverId={lifetime.scope.serverId} testID="today" presentation={{ style: 'timeline' }}
            query={query} slice={slice} model={{ refresh: async () => {} }} />
        </WidgetPresentationProvider>
      </WidgetFrameBodyRowsContext.Provider>
    </WidgetFrameBodyCaptionContext.Provider>);
  };
  const laterRuns = (screen: Awaited<ReturnType<typeof card>>) => screen.findAllByType(UsageLaterHorizon)[0]?.props.runs as readonly { at: number }[] | undefined;
  const busy = await card(16, 900);
  try {
    // Soonest first, on the Usage clock.
    await vi.waitFor(() => expect(laterRuns(busy)?.map(run => run.at)).toEqual(later.map((_, index) => 12 + (index + 1) * 25 / 60)));
    expect(busy.findByType(UsageDayHorizon).props.rows).toHaveLength(16);
    expect(busy.findByType(UsageDayHorizon).props.width + busy.findByType(UsageLaterHorizon).props.width).toBe(900);
    // The card is titled Today, so its caption does not say it again.
    expect(captions.filter(Boolean)).toEqual([]);
  } finally { await busy.unmount(); }
  // Before the first run of the day, what is scheduled still stands beside the empty scene.
  const quiet = await card(0, 900);
  try {
    await vi.waitFor(() => expect(laterRuns(quiet)).toHaveLength(later.length));
    expect(quiet.findHostByTestId('today.nothingRan')).not.toBeNull();
  } finally { await quiet.unmount(); }
  const narrow = await card(2, 420);
  try {
    expect(narrow.findByType(UsageDayHorizon).props.width).toBe(420);
    expect(laterRuns(narrow)).toBeUndefined();
  } finally { await narrow.unmount(); }
});

it('reads no schedule for a card too narrow to draw it', async () => {
  const minute = 60_000;
  const dayStart = Date.UTC(2026, 11, 12);
  const now = dayStart + 12 * 60 * minute;
  vi.spyOn(Date, 'now').mockReturnValue(now);
  await account.restore({ serverIdentityId: 'srv_today_narrow', machines: [], httpAnswers: {
    'POST /v3/automations/query': { select: async () => ({ body: { automations: [], nextCursor: null } }) },
  } });
  const { UsageParallelWidget } = await import('./UsageParallelWidget');
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const { WidgetPresentationProvider } = await import('@happier-dev/plugin-ui');
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const query = normalizeUsageQuery({ period: { startMs: dayStart, endMs: dayStart + 24 * 60 * minute }, timeZoneOffsetMinutes: 0 });
  const howYouWork = resolveUsageHowYouWork({ period: { startMs: dayStart, endMs: dayStart + 24 * 60 * minute }, timeZoneOffsetMinutes: 0, nowMs: now,
    detail: { status: 'available', facts: [{ workId: JSON.stringify(['s0', 't']), evidenceId: 's0-t', agentId: 'claude', machineId: 'machine',
      kind: 'busy' as const, startMs: dayStart + 9 * 60 * minute, endMs: dayStart + 10 * 60 * minute }] } });
  const slice = { ...resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!, howYouWork };
  const card = async (width: number) => await renderMountedCurrentUiContext(<WidgetFrameBodyRowsContext.Provider value={6}>
    <WidgetPresentationProvider value={cardRoom(width > 600 ? 'full' : 'medium', width, 232)}>
      <UsageParallelWidget id="usage_parallel" serverId={lifetime.scope.serverId} testID="today" presentation={{ style: 'timeline' }}
        query={query} slice={slice} model={{ refresh: async () => {} }} />
    </WidgetPresentationProvider>
  </WidgetFrameBodyRowsContext.Provider>);
  const scheduleReads = () => account.home.requestsFor(`/v3/automations/query?${AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY}=1`).length;
  const narrow = await card(420);
  await flushHookEffects({ cycles: 5 });
  expect(narrow.findByType(UsageDayHorizon).props.width).toBe(420);
  expect(scheduleReads()).toBe(0);
  await narrow.unmount();
  const wide = await card(900);
  await vi.waitFor(() => expect(scheduleReads()).toBeGreaterThan(0));
  await wide.unmount();
});

it('gives the day the whole card when nothing is scheduled, with no empty column beside it', async () => {
  const minute = 60_000;
  const dayStart = Date.UTC(2026, 11, 12);
  const now = dayStart + 12 * 60 * minute;
  vi.spyOn(Date, 'now').mockReturnValue(now);
  await account.restore({ serverIdentityId: 'srv_today_unscheduled', machines: [], httpAnswers: {
    'POST /v3/automations/query': { select: async () => ({ body: { automations: [], nextCursor: null } }) },
  } });
  const { UsageParallelWidget } = await import('./UsageParallelWidget');
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const { WidgetPresentationProvider } = await import('@happier-dev/plugin-ui');
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const period = { startMs: dayStart, endMs: dayStart + 24 * 60 * minute };
  const query = normalizeUsageQuery({ period, timeZoneOffsetMinutes: 0 });
  const howYouWork = resolveUsageHowYouWork({ period, timeZoneOffsetMinutes: 0, nowMs: now, detail: { status: 'available', facts: [
    { workId: JSON.stringify(['s0', 't']), evidenceId: 's0-t', agentId: 'claude', machineId: 'machine', kind: 'busy' as const,
      startMs: dayStart + 9 * 60 * minute, endMs: dayStart + 10 * 60 * minute }] } });
  const slice = { ...resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!, howYouWork };
  const screen = await renderScreen(<WidgetFrameBodyRowsContext.Provider value={6}>
    <WidgetPresentationProvider value={cardRoom('full', 900, 232)}>
      <UsageParallelWidget id="usage_parallel" serverId={lifetime.scope.serverId} testID="today" presentation={{ style: 'timeline' }}
        query={query} slice={slice} model={{ refresh: async () => {} }} />
    </WidgetPresentationProvider>
  </WidgetFrameBodyRowsContext.Provider>);
  await vi.waitFor(() => expect(screen.findByType(UsageDayHorizon).props.width).toBe(900));
  await screen.unmount();
});

it('says a quiet day as the empty scene, and a failed read as the failure with its retry (U7b D-1)', async () => {
  const minute = 60_000;
  const dayStart = Date.UTC(2026, 11, 12);
  const now = dayStart + 12 * 60 * minute;
  vi.spyOn(Date, 'now').mockReturnValue(now);
  await account.restore({ serverIdentityId: 'srv_today_states', machines: [], httpAnswers: {
    'POST /v3/automations/query': { select: async () => ({ body: { automations: [], nextCursor: null } }) },
  } });
  const { UsageParallelWidget } = await import('./UsageParallelWidget');
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const { repriceUsageAnalyticsResponse } = await import('@happier-dev/protocol/usage/usageCost');
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  const period = { startMs: dayStart, endMs: dayStart + 24 * 60 * minute };
  const query = normalizeUsageQuery({ period, timeZoneOffsetMinutes: 0 });
  const zeroTokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const accounting = (eventCount: number) => repriceUsageAnalyticsResponse({ v: 1, totals: { eventCount, tokens: zeroTokens,
    cost: { reportedUsd: null, estimatedUsd: null, invoiceUsd: null, currency: 'USD', costSource: 'none' } } }, bundledUsageModelPriceCatalog);
  // Session detail this device could not open: the day is unknown, never zero.
  const slice = (read: { status: 'available'; value: ReturnType<typeof accounting> } | { status: 'error' }) => {
    const base = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, ...read }] }, bundledUsageModelPriceCatalog).results[0]!;
    return { ...base, howYouWork: resolveUsageHowYouWork({ period, timeZoneOffsetMinutes: 0, nowMs: now }),
      sources: [...base.sources.filter(source => source.source !== 'how_you_work'), { source: 'how_you_work', status: 'unknown' as const }] };
  };
  const card = async (shown: ReturnType<typeof slice>) => await renderScreen(<WidgetFrameBodyRowsContext.Provider value={6}>
    <UsageParallelWidget id="usage_parallel" serverId={lifetime.scope.serverId} testID="today" presentation={{ style: 'timeline' }}
      query={query} slice={shown} model={{ refresh: async () => {} }} />
  </WidgetFrameBodyRowsContext.Provider>);
  // Nothing recorded today: the empty scene, not "aren't readable here".
  const quiet = await card(slice({ status: 'available', value: accounting(0) }));
  expect(quiet.findHostByTestId('today.nothingRan')).not.toBeNull();
  expect(quiet.findHostByTestId('today.empty')).toBeNull();
  await quiet.unmount();
  // The usage read failed: the failure and its retry.
  const failed = await card(slice({ status: 'error' }));
  expect(failed.findHostByTestId('today.unavailable')).not.toBeNull();
  expect(failed.findHostByTestId('today.empty')).toBeNull();
  expect(failed.findHostByTestId('today.nothingRan')).toBeNull();
  await failed.unmount();
  // Work ran today but its detail is not readable here: that stays the unknown scene.
  const unreadable = await card(slice({ status: 'available', value: accounting(3) }));
  expect(unreadable.findHostByTestId('today.empty')).not.toBeNull();
  await unreadable.unmount();
});

it('says who works now from the Activity owner, draws the running turn to now, and says nothing about work it cannot see', async () => {
  const minute = 60_000;
  const dayStart = Date.UTC(2026, 11, 12);
  const now = dayStart + 12 * 60 * minute;
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const { serverId } = await account.restore({ serverIdentityId: 'srv_today_working', machines: [], httpAnswers: {
    'POST /v3/automations/query': { select: async () => ({ body: { automations: [], nextCursor: null } }) },
  } });
  const { UsageParallelWidget } = await import('./UsageParallelWidget');
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const { WidgetPresentationProvider } = await import('@happier-dev/plugin-ui');
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { createSessionFixture } = await import('@/dev/testkit');
  const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
  // 'fresh' works on its first turn, which has no record yet.
  const publish = (thinking: boolean, seq: number) => act(async () => {
    storage.getState().applyServerScopedSessionListRows(serverId, ['running', 'fresh'].map(id => buildSessionListRenderableFromSession(createSessionFixture({
      id, serverId, seq, active: true, presence: 'online', thinking, thinkingAt: now - 1_000, activeAt: now - 1_000, updatedAt: now - 1_000,
      latestTurnStatus: thinking ? 'in_progress' : 'completed', latestTurnStatusObservedAt: thinking ? now - 30 * minute : now,
    }))), { source: 'ordinary', mode: 'append' });
  });
  const period = { startMs: dayStart, endMs: now };
  const query = normalizeUsageQuery({ period, timeZoneOffsetMinutes: 0 });
  const busy = (id: string, from: number, to: number | null) => ({ workId: JSON.stringify([id, `t${from}`]), evidenceId: `${id}-${from}`, agentId: 'claude',
    machineId: 'machine', kind: 'busy' as const, startMs: dayStart + from * minute, endMs: to === null ? null : dayStart + to * minute });
  const howYouWork = resolveUsageHowYouWork({ period, timeZoneOffsetMinutes: 0, nowMs: now, detail: { status: 'available', facts: [
    busy('done', 540, 600), busy('done', 610, null), busy('running', 570, 580)] } });
  const slice = { ...resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!, howYouWork };
  await publish(true, 1);
  const screen = await renderMountedCurrentUiContext(<WidgetPresentationProvider value={cardRoom('tall', 477, 540)}>
    <WidgetFrameBodyRowsContext.Provider value={12}>
      <UsageParallelWidget id="usage_parallel" serverId={serverId} testID="today" presentation={{ style: 'timeline' }}
        query={query} slice={slice} model={{ refresh: async () => {} }} />
    </WidgetFrameBodyRowsContext.Provider>
  </WidgetPresentationProvider>);
  try {
    const rows = () => screen.findByType(UsageDayHorizon).props.rows as React.ComponentProps<typeof UsageDayHorizon>['rows'];
    const working = t('usage.board.howYouWork.workingNowCount', { count: 2 });
    expect(rows()).toMatchObject([{ id: 'done', live: false, spans: [{ from: 9, to: 10 }] },
      { id: 'running', live: true, spans: [{ from: 9.5 }, { from: 11.5, to: 12 }] }]);
    expect(screen.getTextContent()).toContain(working);
    // Work that runs now never hides the missing end of another Session.
    expect(screen.findHostByTestId('today.unknownEnds')).not.toBeNull();
    expect(screen.findHostByTestId('today.session.running')).not.toBeNull();
    await publish(false, 2);
    expect(rows().find(row => row.id === 'running')).toMatchObject({ live: false, spans: [{ from: 9.5 }] });
    expect(screen.getTextContent()).not.toContain(working);
  } finally { await screen.unmount(); }
});
