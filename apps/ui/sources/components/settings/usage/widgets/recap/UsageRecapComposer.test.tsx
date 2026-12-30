import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeUsageQuery, type UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryRequestSchema, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { projectUsageAnalyticsBatchDelivery, repriceUsageAnalyticsResponse } from '@happier-dev/protocol/usage/usageCost';
import { installBrowserClipboardBoundary, standardCleanup } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { openUsageRecapComposer, UsageRecapComposer } from './UsageRecapComposer';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Item } from '@/components/ui/lists/Item';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { storage } from '@/sync/domains/state/storageStore';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { DEFAULT_PUBLIC_PROFILE_POLICY_V1 } from '@happier-dev/protocol/account/publicProfile';
import { DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1 } from '@happier-dev/protocol/account/publicProfilePublication';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { useOptionalCurrentUiContextReader, type CurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { executeCurrentUiContextAction } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

// The platform clipboard and the router are the effect boundaries; Action admission stays real.
const clipboard = vi.hoisted(() => vi.fn<(text: string) => Promise<void>>());
const captureImage = vi.hoisted(() => vi.fn<(target: { testID?: string }) => Promise<string>>());
vi.mock('react-native-view-shot', () => ({ captureRef: captureImage }));
beforeEach(() => { installBrowserClipboardBoundary(clipboard); });
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);

// The window is the platform boundary that decides phone versus wide; jsdom's default window stays the wide case.
const viewport = vi.hoisted(() => ({ current: { width: 1024, height: 768, scale: 1, fontScale: 1 } }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
  useWindowDimensions: () => viewport.current }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// Focus and dismissable-layer listeners belong to the browser; modal ownership stays real.
vi.mock('@/utils/web/radixCjs', async importOriginal => {
  const actual = await importOriginal<typeof import('@/utils/web/radixCjs')>();
  const Inline = (props: React.PropsWithChildren) => props.children;
  return { ...actual, requireRadixDismissableLayer: () => ({ Root: Inline, Branch: Inline }),
    requireRadixFocusScope: () => ({ Root: Inline }) };
});

let home: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
let commandReader: CurrentUiContextReader | null = null;
afterEach(async () => { viewport.current = { width: 1024, height: 768, scale: 1, fontScale: 1 }; standardCleanup(); clipboard.mockReset(); routerPush.mockReset(); retireActiveServerAccountScopeLifetime(); await home?.dispose(); home = undefined; vi.restoreAllMocks(); });
const accounting: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 1,
  tokens: { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
  cost: { reportedUsd: 3, estimatedUsd: 0, currency: 'USD' } } };

async function mount(route: Parameters<typeof serveAccountHomes>[0]['route'], query = normalizeUsageQuery({ agents: ['claude', 'codex'] }), beforeRender?: () => void,
  options: Readonly<{ publicProfiles?: boolean; onClose?: () => void; initialOutput?: 'badge' | 'profile_link'; modal?: boolean }> = {}) {
  await import('@/sync/ops/actions/defaultActionExecutor');
  const features = createRootLayoutFeaturesResponse();
  if (options.publicProfiles) features.features.account = { ...features.features.account, publicProfiles: { enabled: true } };
  home = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://recap-compose.test', accountId: 'a' }],
    route: request => request.path === '/v1/account/encryption/currentness'
      ? Response.json({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 })
      : request.path === '/v1/features' || request.path === '/v1/features/authenticated' ? Response.json(features)
      : route(request) });
  const server = home.homes.a!;
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
  const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
  await getServerFeaturesSnapshot({ serverId: server.id, force: true });
  let updateQuery!: (next: UsageQuery) => void;
  let openModal!: () => void;
  function Host() {
    commandReader = useOptionalCurrentUiContextReader();
    const [shownQuery, setQuery] = React.useState(query);
    updateQuery = setQuery;
    return <UsageRecapComposer query={shownQuery} serverId={server.id} onClose={options.onClose ?? (() => {})}
      {...(options.initialOutput ? { initialOutput: options.initialOutput } : {})} />;
  }
  function ModalHost() {
    commandReader = useOptionalCurrentUiContextReader();
    const Bridge = useCurrentUiContextCommandBridge();
    openModal = () => openUsageRecapComposer({ query, serverId: server.id }, Bridge);
    return null;
  }
  beforeRender?.();
  const screen = await renderMountedCurrentUiContext(options.modal ? <ModalHost /> : <Host />,
    { withModalProvider: options.modal, createNodeMock: element => {
      const { testID } = element.props as { testID?: string };
      return ['usage-recap-composer.card', 'usage-recap-image.card'].includes(testID ?? '') ? { testID } : null;
    } });
  if (options.modal) await act(async () => { openModal(); });
  return { screen, updateQuery };
}

describe('recap composer through authorized query and composition', () => {
  it('retains agent policy when a source choice composes its selected preview', async () => {
    const reads: unknown[] = [];
    const { screen } = await mount(request => {
      if (request.path !== '/v2/usage/query') return undefined;
      reads.push(request.body);
      return Response.json(accounting);
    });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    act(() => { storage.setState(current => ({ settings: { ...current.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
      v: 1, actions: { 'usage.recap.private.compose': { disabledSurfaces: ['agent'] } },
    }) } })); });
    const before = reads.length;
    const source = commandReader!.readCurrentUiContext()!.commands.find(command => command.title === 'usage.board.recap.sourceLabel: usage.board.recap.source_happier_only');
    expect(source).toBeDefined();
    await act(async () => { await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId: source!.id }, context: { surface: 'agent' } }); });
    await vi.waitFor(() => expect(screen.findAllByType(SurfaceStateCard).some(node =>
      String(node.props.diagnosticCode).includes('disabled'))).toBe(true));
    expect(reads).toHaveLength(before);
    await act(async () => { choice(screen, 'usage-recap-source').props.onSelectTab('whole_usage'); });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    expect(reads.length).toBeGreaterThan(before);
  });

  // Seen live 12-25: Skyline draws the period's days, which the sheet had never asked for, so its city was an empty plot.
  it('composes the days Skyline draws without another choice', async () => {
    const { screen } = await mount(request => request.path === '/v2/usage/query' ? Response.json({ ...accounting,
      activity: { calendarDays: [{ date: '2026-12-20', eventCount: 4 }], weekdayHourBuckets: [] } }) : undefined);
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    const { UsageStatCard } = await import('./UsageStatCard');
    expect(screen.findAllByType(UsageStatCard).find(node => node.props.testID === 'usage-recap-composer.card')!.props.model.days)
      .toContain(4);
  });

  it('returns the mounted delivery refusal without claiming a private image was saved', async () => {
    const { screen } = await mount(request => request.path === '/v2/usage/query' ? Response.json(accounting) : undefined);
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.save')?.props.accessibilityState.disabled).toBe(false));
    act(() => { storage.setState(current => ({ settings: { ...current.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
      v: 1, actions: { 'usage.recap.private.deliver': { disabledSurfaces: ['agent'] } },
    }) } })); });
    const save = commandReader!.readCurrentUiContext()!.commands.find(command => command.title === 'usage.board.recap.save');
    expect(save).toBeDefined();
    await act(async () => {
      expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
        input: { commandId: save!.id }, context: { surface: 'agent' } })).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    });
  });

  it.each([undefined, 'today', '7days'] as const)('previews and saves the private PNG for %s', async relative => {
    // Keep the admitted preview and delivery inputs on the same observation clock.
    const now = Date.UTC(2026, 11, 28, 12);
    const midnight = Date.UTC(2026, 11, 28);
    const startMs = midnight - (relative === 'today' ? 0 : relative === '7days' ? 6 : 89) * 86_400_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const ranges: unknown[] = [];
    const query = normalizeUsageQuery({ agents: ['claude', 'codex'], timeZoneOffsetMinutes: 0,
      ...(relative ? { period: { relative } } : {}) });
    const { screen } = await mount(request => {
      if (request.path !== '/v2/usage/query') return undefined;
      const { dateRange } = UsageAnalyticsQueryRequestSchema.parse(request.body);
      ranges.push(dateRange);
      const scoped = dateRange?.startMs === startMs && dateRange?.endMs === now;
      return Response.json(scoped ? accounting : { ...accounting, totals: { ...accounting.totals,
        tokens: { ...accounting.totals.tokens, input: 970, total: 972 } } });
    }, query, undefined, { modal: true });
    const button = () => screen.findByTestId('usage-recap-composer.save');
    await vi.waitFor(() => expect(button()?.props.accessibilityState.disabled).toBe(false));
    expect(screen.findByTestId('usage-recap-composer.card')?.props.accessibilityLabel).toContain('12');
    expect(ranges).toContainEqual({ startMs, endMs: now });
    const save = commandReader!.readCurrentUiContext()!.commands.find(command => command.title === 'usage.board.recap.save')!;
    const exportPng = 'data:image/png;base64,iVBORw==';
    const previewPng = 'data:image/png;base64,iVBORwA=';
    const capture = createDeferred<void>();
    captureImage.mockImplementationOnce(async target => {
      await capture.promise;
      return target.testID === 'usage-recap-image.card' ? exportPng : previewPng;
    });
    const download = { click: vi.fn(), style: {} };
    try {
      let pending!: ReturnType<typeof executeCurrentUiContextAction>;
      await act(async () => {
        pending = executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
          input: { commandId: save.id }, context: { surface: 'ui' } });
      });
      const renderStage = () => screen.findByTestId('usage-recap-image.stage');
      const started = await Promise.race([
        vi.waitFor(() => expect(renderStage() !== null || captureImage.mock.calls.length > 0).toBe(true)).then(() => null),
        pending,
      ]);
      expect(started).toBeNull();
      expect(button()?.props.accessibilityState.disabled).toBe(true);
      const stage = renderStage();
      if (stage) await act(async () => { stage.props.onLayout(); });
      await act(async () => {
        vi.stubGlobal('document', { createElement: () => download });
        capture.resolve();
        expect(await pending).toMatchObject({ ok: true, result: { value: { status: 'delivered' } } });
      });
      expect(download).toMatchObject({ href: exportPng, download: expect.stringMatching(/\.png$/) });
      expect(download.click).toHaveBeenCalledOnce();
      expect(ranges.every(range => JSON.stringify(range) === JSON.stringify({ startMs, endMs: now }))).toBe(true);
      // The device outcome shows in the footer line (GO 344 RI N3, PP-3 line 119).
      expect(textOf(screen.findByTestId('usage-recap-composer.note'))).toBe('usage.board.recap.saved');
    } finally {
      vi.unstubAllGlobals();
      captureImage.mockReset();
    }
  });

  it('shows a backfilled total and waits for another Save before downloading it', async () => {
    let response = accounting;
    const { screen } = await mount(request => request.path === '/v2/usage/query' ? Response.json(response) : undefined,
      undefined, undefined, { modal: true });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')?.props.accessibilityLabel).toContain('12'));
    response = { ...accounting, totals: { ...accounting.totals, tokens: { ...accounting.totals.tokens, input: 120, total: 122 } } };
    invalidateUsageQueryResources();
    const save = commandReader!.readCurrentUiContext()!.commands.find(command => command.title === 'usage.board.recap.save')!;
    const download = { click: vi.fn(), style: {} };
    captureImage.mockResolvedValue('data:image/png;base64,iVBORw==');
    try {
      const invokeSave = () => executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
        input: { commandId: save.id }, context: { surface: 'ui' } });
      const settleSave = async () => {
        let pending!: ReturnType<typeof invokeSave>;
        await act(async () => { pending = invokeSave(); });
        const stage = await Promise.race([
          vi.waitFor(() => expect(screen.findByTestId('usage-recap-image.stage')).not.toBeNull())
            .then(() => screen.findByTestId('usage-recap-image.stage')),
          pending.then(() => null),
        ]);
        let result!: Awaited<typeof pending>;
        await act(async () => {
          if (stage) {
            vi.stubGlobal('document', { createElement: () => download });
            stage.props.onLayout();
          }
          result = await pending;
        });
        return result;
      };
      const renewed = await settleSave();
      expect({
        result: renewed,
        card: screen.findByTestId('usage-recap-composer.card')?.props.accessibilityLabel,
        downloads: download.click.mock.calls.length,
      }).toMatchObject({ result: { ok: false, errorCode: 'cancelled' }, card: expect.stringContaining('122'), downloads: 0 });
      expect(screen.getTextContent()).toContain('usage.board.recap.previewChanged');
      expect(await settleSave()).toMatchObject({ ok: true, result: { value: { status: 'delivered' } } });
      expect(download.click).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
      captureImage.mockReset();
    }
  });

  it('lets agents and visible controls choose the same mounted image presentation, retiring departed output commands', async () => {
    const { screen } = await mount(publicHome(true, []), undefined, undefined, { publicProfiles: true });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    const command = (title: string) => commandReader!.readCurrentUiContext()?.commands.find(row => row.title === title);
    const sourceTitle = 'usage.board.recap.sourceLabel: usage.board.recap.source_happier_only';
    expect(command(sourceTitle)).toBeDefined();
    const sourceId = command(sourceTitle)!.id;
    await act(async () => { expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId: sourceId }, context: { surface: 'agent' } })).toMatchObject({ ok: true }); });
    expect(choice(screen, 'usage-recap-source').props.activeTabId).toBe('happier_only');
    await act(async () => { choice(screen, 'usage-recap-source').props.onSelectTab('whole_usage'); });
    expect(choice(screen, 'usage-recap-source').props.activeTabId).toBe('whole_usage');
    await act(async () => { outputTabs(screen)!.props.onSelectTab('badge'); });
    expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId: sourceId }, context: { surface: 'agent' } })).toMatchObject({ ok: false });
    const themeTitle = 'publicIdentity.share.theme: publicIdentity.share.theme_dark';
    await vi.waitFor(() => expect(command(themeTitle)).toBeDefined());
    await act(async () => { expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId: command(themeTitle)!.id }, context: { surface: 'agent' } })).toMatchObject({ ok: true }); });
    expect(choice(screen, 'usage-recap-share-theme').props.activeTabId).toBe('dark');
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.snippet'))).toBe('markdown|badge|tokens|dark'));
  });
  it('composes All personal usage without inventing an epoch start', async () => {
    const reads: ReturnType<typeof UsageAnalyticsQueryRequestSchema.parse>[] = [];
    const { screen } = await mount(request => {
      if (request.path !== '/v2/usage/query') return undefined;
      reads.push(UsageAnalyticsQueryRequestSchema.parse(request.body));
      return Response.json({ ...accounting, contributions: [{ id: 'all-observation', observedAtMs: Date.now() - 1000,
        eventCount: 1, sessionId: null, turnId: null, agentId: 'codex', modelId: null, machineId: null,
        projectKey: null, workspaceId: null, source: 'native', tokens: accounting.totals.tokens, cost: accounting.totals.cost }] });
    });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    await act(async () => {
      screen.findAllByType(SegmentedTabBar).find(node => node.props.testIDPrefix === 'usage-recap-period')!.props.onSelectTab('all');
    });
    await vi.waitFor(() => expect(reads.some(query => query.granularity === 'week')).toBe(true));
    const request = reads.find(query => query.granularity === 'week')!;
    expect(request.dateRange?.endMs).toEqual(expect.any(Number));
    expect(request.dateRange).not.toHaveProperty('startMs');
    await vi.waitFor(() => expect({
      disabled: screen.findByTestId('usage-recap-composer.save')!.props.accessibilityState.disabled,
      diagnostics: screen.findAllByType(SurfaceStateCard).flatMap(node => node.props.diagnosticCode ? [node.props.diagnosticCode] : []),
    }).toEqual({ disabled: false, diagnostics: [] }));
  });

  it('preserves a safe rejected compact-wire field behind the existing Details disclosure', async () => {
    const paths: string[] = [];
    const { screen } = await mount(request => {
      paths.push(request.path);
      if (request.path !== '/v2/usage/query-batch') return undefined;
      const input = UsageAnalyticsQueryBatchRequestSchema.parse(request.body);
      return Response.json({ v: 1, results: input.queries.map(query => ({ query, value: { ...accounting,
        totals: { ...accounting.totals, tokens: { ...accounting.totals.tokens, input: 'private-invalid-value' } } } })) });
    }, undefined, undefined, { modal: true });
    await vi.waitFor(() => expect({ paths, states: screen.findAllByType(SurfaceStateCard).map(node => ({
      kind: node.props.kind, title: node.props.title, diagnosticCode: node.props.diagnosticCode,
    })) }).toMatchObject({ states: expect.arrayContaining([expect.objectContaining({
      diagnosticCode: expect.stringContaining('results.0.value.totals.tokens.input'),
    })]) }));
    const details = screen.findAllByType(SurfaceStateCard).map(node => node.props.diagnosticCode).join('\n');
    expect(details).toContain('usage_query_result_invalid');
    expect(details).toContain('invalid_type');
    expect(details).not.toContain('private-invalid-value');
    expect(screen.findAllByType(SurfaceStateCard)[0]!.findAll(node => node.props.children === details)).toHaveLength(0);
    const disclosure = commandReader!.readCurrentUiContext()?.commands.find(command => command.title.endsWith(': approvals.technicalDetails'));
    expect(disclosure).toBeDefined();
    await act(async () => { expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId: disclosure!.id }, context: { surface: 'agent' } })).toMatchObject({ ok: true }); });
    expect(screen.findAllByType(SurfaceStateCard)[0]!.findAll(node => node.props.children === details).length).toBeGreaterThan(0);
  });

  it('composes the Overview compact read with its own selected facts instead of inheriting widget omissions', async () => {
    const requests: unknown[] = [];
    const { screen } = await mount(request => {
      if (request.path !== '/v2/usage/query-batch') return undefined;
      requests.push(request.body);
      const input = UsageAnalyticsQueryBatchRequestSchema.parse(request.body);
      const contributions = Array.from({ length: 41 }, (_, index) => ({ id: `recap-event-${index}`, observedAtMs: Date.now() - 1000,
        eventCount: 1,
        sessionId: null, turnId: null, agentId: 'codex', modelId: 'model', machineId: null, projectKey: null,
        workspaceId: null, source: 'native', tokens: accounting.totals.tokens, cost: {
          reportedUsd: [0.10000000000000002, 0.2, 0.3][index] ?? 0, estimatedUsd: 0, currency: 'USD',
          costSource: index === 2 ? 'provider_reported_api_equivalent' as const : 'provider_reported' as const } }));
      const value = repriceUsageAnalyticsResponse({ ...accounting, contributions, totals: { ...accounting.totals, eventCount: 41,
        tokens: { ...accounting.totals.tokens, input: 410, output: 82, total: 492 } } }, bundledUsageModelPriceCatalog);
      const chunks = [...projectUsageAnalyticsBatchDelivery({ v: 1, results: input.queries.map(query => ({ query, value })) }, input, true)];
      return new Response(chunks.map(chunk => JSON.stringify(chunk) + '\n').join(''),
        { headers: { 'Content-Type': 'application/x-ndjson' } });
    }, normalizeUsageQuery({ includeSeries: false, includeActivity: true, includeInsights: true, includeLeaders: true,
      includeComparison: false, includeQuotaHistory: false, includeSessionEvidence: false,
      includeTranscriptEvidence: false, includeWorkEvidence: false }));
    await vi.waitFor(() => expect({ ready: screen.findByTestId('usage-recap-composer.card') !== null,
      failures: screen.findAllByType(SurfaceStateCard).map(node => node.props.diagnosticCode) }).toMatchObject({ ready: true }));
    expect(screen.findByTestId('usage-recap-composer.card')!.props.accessibilityLabel).toContain('492');
    expect(screen.findByTestId('usage-recap-composer.save')!.props.accessibilityState.disabled).toBe(false);
    expect(requests).toHaveLength(1);
    // Linked-work allocation and private interval evidence explicitly admit detail;
    // the parent Overview's broad leaders and comparison are not acquired.
    expect(requests[0]).toMatchObject({ contributionQueries: [expect.anything()], sessionQueries: [], queries: [expect.objectContaining({
      includeInsights: true, includeLeaders: false, includeSeries: false,
      // The period's days are Skyline's city; turning that field off below drops the read again.
      includeActivity: true, breakdowns: ['agent'],
    })] });
    await act(async () => {
      for (const field of ['activeDays', 'streak', 'agentMix', 'parallel', 'work', 'cache', 'rhythm']) {
        screen.findByTestId(`usage-recap-field-${field}.switch`)!.props.onValueChange(false);
      }
    });
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.save')!.props.accessibilityState.disabled).toBe(false));
    expect(requests[1]).toMatchObject({ contributionQueries: [], sessionQueries: [], queries: [expect.objectContaining({
      includeInsights: false, includeLeaders: false, includeSeries: false, includeActivity: false, breakdowns: [],
    })] });
    expect(screen.findByTestId('usage-recap-composer.card')!.props.accessibilityLabel).toContain('492');
  });
  it('composes private Whole usage independently of public recap policy and page source filters, keeping its admitted preview on source-only updates', async () => {
    const requests: unknown[] = [];
    const { screen, updateQuery } = await mount(request => {
      if (request.path !== '/v2/usage/query') return undefined;
      requests.push(request.body);
      return Response.json(accounting);
    }, normalizeUsageQuery({ sources: ['native'], execution: 'outside' }), () => {
      storage.setState(current => ({ settings: { ...current.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
        v: 1, actions: { 'usage.recap.compose': { enabled: false } },
      }) } }));
    });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')!.props.accessibilityLabel).toContain('12'));
    const beforePageChange = requests.length;
    await act(async () => { updateQuery(normalizeUsageQuery({ sources: ['runtime'], execution: 'unknown' })); });
    expect(requests).toHaveLength(beforePageChange);
    expect(screen.findByTestId('usage-recap-composer.card')!.props.accessibilityLabel).toContain('12');
    for (const request of requests) {
      expect(request).not.toHaveProperty('filters.sources');
      expect(UsageAnalyticsQueryRequestSchema.parse(request).filters).not.toHaveProperty('execution');
    }
  });
  it('toggles Whole usage and Happier only through the same composition: Happier only asks for Happier execution, Whole drops it again', async () => {
    const requests: unknown[] = [];
    const { screen } = await mount(request => {
      if (request.path !== '/v2/usage/query') return undefined;
      requests.push(request.body);
      return Response.json(accounting);
    });
    const source = () => screen.findAllByType(SegmentedTabBar).find(node => node.props.testIDPrefix === 'usage-recap-source')!;
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    expect(source().props.activeTabId).toBe('whole_usage');
    expect(source().props.tabs.map((tab: { id: string }) => tab.id)).toEqual(['whole_usage', 'happier_only']);
    const executionOf = (request: unknown) => (UsageAnalyticsQueryRequestSchema.parse(request).filters as { execution?: string } | undefined)?.execution;
    expect(requests.map(executionOf)).toEqual(requests.map(() => undefined));
    const before = requests.length;
    await act(async () => { source().props.onSelectTab('happier_only'); });
    await vi.waitFor(() => expect(requests.slice(before).some(request => executionOf(request) === 'happier')).toBe(true));
    expect(source().props.activeTabId).toBe('happier_only');
    const during = requests.length;
    await act(async () => { source().props.onSelectTab('whole_usage'); });
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(during));
    expect(source().props.activeTabId).toBe('whole_usage');
    expect(requests.slice(during).every(request => executionOf(request) === undefined)).toBe(true);
  });
  it('admits a source change through the composition Action before showing different facts', async () => {
    const { screen } = await mount(request => request.path === '/v2/usage/query' ? Response.json(accounting) : undefined);
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    storage.setState(current => ({ settings: { ...current.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
      v: 1, actions: { 'usage.recap.private.compose': { enabled: false } },
    }) } }));
    await act(async () => {
      screen.findAllByType(SegmentedTabBar).find(node => node.props.testIDPrefix === 'usage-recap-source')!.props.onSelectTab('happier_only');
    });
    await vi.waitFor(() => expect(screen.findAllByType(SurfaceStateCard).some(node => node.props.kind === 'error')).toBe(true));
    expect(screen.findByTestId('usage-recap-composer.card')).toBeNull();
    expect(screen.findByTestId('usage-recap-composer.save')!.props.accessibilityState.disabled).toBe(true);
  });
  it('composes useful accounting with truthful incomplete coverage while private sources remain pending', async () => {
    const heldPrivate = createDeferred<Response>();
    const { screen } = await mount(request => request.path === '/v2/usage/query'
      ? Response.json({ ...accounting, contributions: [{ id: 'cost', observedAtMs: 500, sessionId: 'work-session',
        turnId: 'turn', agentId: null, modelId: null, machineId: null, projectKey: null, workspaceId: null, source: null,
        tokens: accounting.totals.tokens, cost: accounting.totals.cost }] })
      : request.path === '/v2/sessions/work-session' ? heldPrivate.promise : undefined,
      normalizeUsageQuery({ session: 'work-session' }));
    try {
      await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
      expect(screen.findByTestId('usage-recap-composer.card')!.props.accessibilityLabel).toContain('12');
      expect(screen.findByTestId('usage-recap-composer.save')!.props.accessibilityState.disabled).toBe(false);
    } finally { heldPrivate.resolve(Response.json({ error: 'not_found' }, { status: 404 })); }
  });

  it('retains a ready preview across ambient scope retirement and withdraws it when its Home credential retires', async () => {
    const { screen } = await mount(request => request.path === '/v2/usage/query' ? Response.json(accounting) : undefined);
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    await act(async () => { retireActiveServerAccountScopeLifetime(); });
    expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull();
    const server = home!.homes.a!;
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    await act(async () => { await TokenStorage.removeCredentialsForServerUrl(server.serverUrl, { serverId: server.id }); });
    expect(screen.findByTestId('usage-recap-composer.card')).toBeNull();
    expect(screen.findByTestId('usage-recap-composer.save')!.props.accessibilityState.disabled).toBe(true);
  });

  it('settles one admitted composition despite equivalent query and selected-field identity churn', async () => {
    const pending: ReturnType<typeof createDeferred<Response>>[] = [];
    const { screen, updateQuery } = await mount(request => {
      if (request.path !== '/v2/usage/query') return undefined;
      const deferred = createDeferred<Response>();
      pending.push(deferred);
      return deferred.promise;
    });
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
    const admitted = [...pending];
    await act(async () => {
      updateQuery(normalizeUsageQuery({ agents: ['codex', 'claude', 'claude'] }));
      screen.findByTestId('usage-recap-field-tokens.switch')!.props.onValueChange(true);
    });
    await act(async () => { admitted.forEach(deferred => deferred.resolve(Response.json(accounting))); });
    await vi.waitFor(() => expect({ ready: screen.findByTestId('usage-recap-composer.card') !== null,
      failure: screen.findAllByType(SurfaceStateCard).map(node => node.props.diagnosticCode),
      requests: pending.length }).toEqual({ ready: true, failure: [], requests: admitted.length }));
    expect(screen.findByTestId('usage-recap-composer.card')!.props.accessibilityLabel).toContain('12');
    expect(screen.findByTestId('usage-recap-composer.save')!.props.accessibilityState.disabled).toBe(false);
    pending.forEach(deferred => deferred.resolve(Response.json(accounting)));
  });

  // GO 344 RI N2: a field the period did not witness reads off and disabled, with its reason, instead of promising
  // content the card cannot draw; witnessed fields keep their selection.
  it('shows unwitnessed fields off and disabled with their reason', async () => {
    const { screen } = await mount(request => request.path === '/v2/usage/query' ? Response.json(accounting) : undefined);
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    const row = (field: string) => screen.findAllByType(Item).find(node => node.props.testID === `usage-recap-field-${field}`);
    const toggle = (field: string) => screen.findByTestId(`usage-recap-field-${field}.switch`);
    expect(row('work')?.props.subtitle).toBe('usage.board.recap.fieldUnavailable');
    expect({ value: toggle('work')?.props.value, disabled: toggle('work')?.props.disabled }).toEqual({ value: false, disabled: true });
    expect({ value: toggle('tokens')?.props.value, disabled: Boolean(toggle('tokens')?.props.disabled) }).toEqual({ value: true, disabled: false });
  });

  // GO 344 RI D8 (lab s2card-Cp, PP-3 line 109): a phone keeps the field list one push away behind a summary row,
  // never the desktop panel stacked three screens deep.
  it('puts the phone field list behind one summary row that pushes it, with a way back', async () => {
    viewport.current = { width: 390, height: 844, scale: 3, fontScale: 1 };
    const { screen } = await mount(request => request.path === '/v2/usage/query' ? Response.json(accounting) : undefined);
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    expect(screen.findByTestId('usage-recap-field-tokens.switch')).toBeNull();
    const summary = screen.findAllByType(Item).find(node => node.props.testID === 'usage-recap-fields');
    expect(summary?.props.showChevron).not.toBe(false);
    expect(String(summary?.props.subtitle)).toContain('usage.board.recap.fieldsSummary');
    await act(async () => { summary!.props.onPress(); });
    expect(screen.findByTestId('usage-recap-field-tokens.switch')).not.toBeNull();
    // The pushed list stands alone; the footer's Save stays reachable.
    expect(screen.findByTestId('usage-recap-composer.card')).toBeNull();
    expect(screen.findByTestId('usage-recap-composer.save')).not.toBeNull();
    await act(async () => { screen.findByTestId('usage-recap-fields.back')!.props.onPress(); });
    expect(screen.findByTestId('usage-recap-field-tokens.switch')).toBeNull();
    expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull();
  });

  it('does not read accounting to change the presentation of a ready private preview', async () => {
    const clock = vi.spyOn(Date, 'now');
    const beforeOpen = Date.now();
    clock.mockReturnValue(beforeOpen);
    const { screen } = await mount(request => request.path === '/v2/usage/query' ? Response.json(accounting) : undefined);
    const reads = () => home!.httpRequests.filter(request => request.path === '/v2/usage/query-batch').length;
    const ready = () => screen.findByTestId('usage-recap-composer.save')?.props.accessibilityState.disabled === false;
    await vi.waitFor(() => expect(ready()).toBe(true));
    expect(reads()).toBe(1);
    const opened = reads();
    clock.mockReturnValue(beforeOpen + 1_000);
    await act(async () => { screen.findAllByType(SelectionTiles)[0]!.props.onChange('sigil'); });
    await vi.waitFor(() => expect(ready()).toBe(true));
    expect.soft(reads() - opened, 'accounting reads per style selection').toBe(0);
    const styled = reads();
    clock.mockReturnValue(beforeOpen + 2_000);
    await act(async () => { choice(screen, 'usage-recap-format').props.onSelectTab('story'); });
    await vi.waitFor(() => expect(ready()).toBe(true));
    expect(reads() - styled, 'accounting reads per format selection').toBe(0);
  });

  it('keeps the last preview and style tiles while a source switch composes, never blanking them', async () => {
    let hold: ReturnType<typeof createDeferred<Response>> | null = null;
    const { screen } = await mount(request => {
      if (request.path !== '/v2/usage/query') return undefined;
      if (!hold) return Response.json(accounting);
      return hold.promise;
    });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    hold = createDeferred<Response>();
    await act(async () => {
      screen.findAllByType(SegmentedTabBar).find(node => node.props.testIDPrefix === 'usage-recap-source')!.props.onSelectTab('happier_only');
    });
    // The existing card and style tiles stay on screen until the new source settles.
    expect({ ready: screen.findByTestId('usage-recap-composer.card') !== null,
      failure: screen.findAllByType(SurfaceStateCard).map(node => node.props.diagnosticCode) }).toEqual({ ready: true, failure: [] });
    expect(screen.findAllByType(SelectionTiles)[0]!.props.options.every((option: { preview?: unknown }) => option.preview !== undefined)).toBe(true);
    expect(screen.findByTestId('usage-recap-composer.save')!.props.accessibilityState.disabled).toBe(true);
    await act(async () => { hold!.resolve(Response.json(accounting)); });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.save')!.props.accessibilityState.disabled).toBe(false));
  });
  it('exposes a rejected preparation as a recoverable terminal failure', async () => {
    // Invalid clock evidence rejects query preparation before the Action resolves; keep its internal path real.
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now');
    const { screen } = await mount(request => request.path === '/v2/usage/query' ? Response.json(accounting) : undefined,
      // Only the recap's own period preparation sees the invalid clock; feature decisions keep a real one.
      undefined, () => { clock.mockImplementation(() => new Error().stack?.includes('featureDecision') ? realNow() : Number.NaN); });
    clock.mockRestore();
    await vi.waitFor(() => expect(screen.findAllByType(SurfaceStateCard).some(node => node.props.kind === 'error')).toBe(true));
    const failure = screen.findAllByType(SurfaceStateCard).find(node => node.props.kind === 'error')!;
    await act(async () => { failure.props.action.onPress(); });
    await vi.waitFor(() => expect({ ready: screen.findByTestId('usage-recap-composer.card') !== null,
      failure: screen.findAllByType(SurfaceStateCard).map(node => node.props.diagnosticCode) }).toMatchObject({ ready: true }));
    expect(screen.findByTestId('usage-recap-composer.save')!.props.accessibilityState.disabled).toBe(false);
  });
});

const PAGE = 'https://recap-compose.test/@ada';
function ownerRead(state: 'published' | 'draft') {
  return { kind: 'ready', context: { handle: 'ada', identity: { name: 'Ada' },
    service: { displayName: 'Recap Home', publicBaseUrl: 'https://recap-compose.test' }, urls: {
      page: PAGE, json: `${PAGE}/json`, badgeBase: `${PAGE}/badge`, card: `${PAGE}/card.svg`, og: `${PAGE}/og.png`,
      report: 'mailto:operator@recap-compose.test',
    } }, record: { state, policy: DEFAULT_PUBLIC_PROFILE_POLICY_V1, metadata: {}, projectSelections: [],
    query: normalizeUsageQuery({ period: { relative: '90days' } }), snapshot: null, layout: { v: 1, items: [] },
    appearance: DEFAULT_PUBLIC_PROFILE_APPEARANCE_V1, updatedAtMs: 1, publishedAtMs: state === 'published' ? 1 : null, restriction: null } };
}
/** The Home's real embed formatter is the server's; this boundary answers with a recognisable snippet per selection. */
function publicHome(published: boolean, requests: string[], currentPage = () => PAGE) {
  return (request: Parameters<Parameters<typeof serveAccountHomes>[0]['route']>[0]) => {
    requests.push(`${request.method} ${request.path}${request.url.search}`);
    if (request.path === '/v2/usage/query') return Response.json(accounting);
    if (request.path === '/v1/account/public-profile' && request.method === 'GET') return Response.json(ownerRead(published ? 'published' : 'draft'));
    if (request.path !== '/v1/account/public-profile/embed') return undefined;
    const q = request.url.searchParams;
    if (!published) return Response.json({ kind: 'unavailable', reason: 'not_published' });
    if (q.get('metric') === 'merged-prs') return Response.json({ kind: 'unavailable', reason: 'field_hidden' });
    const page = currentPage();
    const image = q.get('kind') === 'badge' ? `${page}/badge/${q.get('metric')}.svg` : `${page}/card.svg`;
    return Response.json({ kind: 'ready', url: `${image}?theme=${q.get('theme')}`,
      snippet: `${q.get('syntax')}|${q.get('kind')}|${q.get('metric') ?? '-'}|${q.get('theme')}`, accessibleLabel: '@ada · Recap Home' });
  };
}
const outputTabs = (screen: Awaited<ReturnType<typeof mount>>['screen']) =>
  screen.findAllByType(SegmentedTabBar).find(node => node.props.testIDPrefix === 'usage-recap-output');
const choice = (screen: Awaited<ReturnType<typeof mount>>['screen'], prefix: string) =>
  screen.findAllByType(SegmentedTabBar).find(node => node.props.testIDPrefix === prefix)!;
const textOf = (node: { props: { children?: unknown } } | null) => [node?.props.children].flat().join('');

describe('recap composer public outputs', () => {
  it('makes the Image from the current public profile only through the public Action, saying so, with its prerequisite', async () => {
    const requests: string[] = [];
    const { screen } = await mount(publicHome(false, requests), undefined, undefined, { publicProfiles: true });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    const privateReads = () => requests.filter(row => row.includes('/v2/usage/query')).length;
    const before = privateReads();
    await act(async () => { choice(screen, 'usage-recap-image-source').props.onSelectTab('public_profile'); });
    // The public source reads the captured Account's public page, never private Usage, and says what it is.
    await vi.waitFor(() => expect(screen.findAllByType(SurfaceStateCard).some(node =>
      node.props.title === 'publicIdentity.share.unpublished_image')).toBe(true));
    expect(requests.some(row => row.startsWith('GET /v1/account/public-profile'))).toBe(true);
    expect(privateReads()).toBe(before);
    expect(textOf(screen.findByTestId('usage-recap-composer.note'))).toBe('publicIdentity.share.imageFromProfileNote');
    // Controls that only shape a private read leave; private-only fields are not offered.
    expect(screen.findAllByType(SegmentedTabBar).some(node => node.props.testIDPrefix === 'usage-recap-period')).toBe(false);
    expect(screen.findByTestId('usage-recap-field-dollars')).toBeNull();
    expect(screen.findByTestId('usage-recap-composer.save')!.props.accessibilityState.disabled).toBe(true);
    // An agent reaches the same choice through the mounted command, and the private Image comes back whole.
    const back = commandReader!.readCurrentUiContext()!.commands.find(command =>
      command.title === 'publicIdentity.share.imageFrom: publicIdentity.share.imageFrom_usage');
    expect(back).toBeDefined();
    await act(async () => { await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId: back!.id }, context: { surface: 'agent' } }); });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    expect(choice(screen, 'usage-recap-image-source').props.activeTabId).toBe('usage');
    expect(screen.findByTestId('usage-recap-field-dollars')).not.toBeNull();
  });
  it('retains agent policy when the mounted Copy command reaches the clipboard Action', async () => {
    const { screen } = await mount(publicHome(true, []), undefined, undefined, { publicProfiles: true, initialOutput: 'badge' });
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.snippet'))).toBe('markdown|badge|tokens|auto'));
    act(() => { storage.setState(current => ({ settings: { ...current.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
      v: 1, actions: { 'clipboard.write': { disabledSurfaces: ['agent'] } },
    }) } })); });
    const copy = commandReader!.readCurrentUiContext()!.commands.find(command => command.title === 'common.copy');
    expect(copy).toBeDefined();
    await act(async () => { expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId: copy!.id }, context: { surface: 'agent' } })).toMatchObject({ ok: false, errorCode: 'action_disabled' }); });
    expect(clipboard).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.note'))).toBe('publicIdentity.share.copyFailed'));
    clipboard.mockResolvedValueOnce(undefined);
    await screen.pressByTestIdAsync('usage-recap-share.copy');
    await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith('markdown|badge|tokens|auto'));
  });

  it.each([
    ['private card', 'usage.recap.private.compose', undefined],
    ['profile link', 'account.public_profile.get', 'profile_link'],
    ['badge', 'account.public_profile.embed.get', 'badge'],
  ] as const)('keeps the read refusal on the mounted %s Retry', async (_name, actionId, initialOutput) => {
    const now = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now');
    const read = publicHome(true, []);
    const { screen } = await mount(request => {
      const failedPath = initialOutput === 'badge' ? '/v1/account/public-profile/embed' : '/v1/account/public-profile';
      return initialOutput && request.path === failedPath
        ? Response.json({ error: 'temporary_unavailable' }, { status: 503 })
        : read(request);
    }, undefined, () => {
      if (!initialOutput) clock.mockImplementation(() => new Error().stack?.includes('featureDecision') ? now() : Number.NaN);
    }, { publicProfiles: true, initialOutput });
    clock.mockRestore();
    const retryCommand = () => commandReader!.readCurrentUiContext()!.commands.find(command => command.title === 'common.retry');
    await vi.waitFor(() => expect(retryCommand()).toBeDefined());
    act(() => { storage.setState(current => ({ settings: { ...current.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
        v: 1, actions: { [actionId]: { disabledSurfaces: ['agent'] } },
    }) } })); });
    await act(async () => { expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
      input: { commandId: retryCommand()!.id }, context: { surface: 'agent' } })).toMatchObject({ ok: false, errorCode: 'action_disabled' }); });
    expect(screen.findAllByType(SurfaceStateCard).some(node => String(node.props.diagnosticCode).includes('action_disabled'))).toBe(true);
  });

  it('offers Image, Profile link, Badge and Card only where public profiles are enabled', async () => {
    const { screen } = await mount(request => request.path === '/v2/usage/query' ? Response.json(accounting) : undefined);
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    expect(outputTabs(screen)).toBeUndefined();
    standardCleanup(); retireActiveServerAccountScopeLifetime(); await home?.dispose(); home = undefined;
    const enabled = await mount(publicHome(true, []), undefined, undefined, { publicProfiles: true });
    await vi.waitFor(() => expect(outputTabs(enabled.screen)?.props.tabs.map((tab: { id: string }) => tab.id))
      .toEqual(['image', 'profile_link', 'badge', 'card']));
    expect(outputTabs(enabled.screen)!.props.activeTabId).toBe('image');
  });

  it('opens on the output its caller asked for, so a just-published page lands on its badge', async () => {
    const { screen } = await mount(publicHome(true, []), undefined, undefined, { publicProfiles: true, initialOutput: 'badge' });
    await vi.waitFor(() => expect(outputTabs(screen)?.props.activeTabId).toBe('badge'));
    expect(screen.findByTestId('usage-recap-composer.card')).toBeNull();
  });

  it('mounts only the selected preview, formats the chosen badge through the embed Action and copies exactly that text', async () => {
    const requests: string[] = [];
    const { screen } = await mount(publicHome(true, requests), undefined, undefined, { publicProfiles: true });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    await act(async () => { screen.findAllByType(SelectionTiles)[0]!.props.onChange('sigil'); });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.save')!.props.accessibilityState.disabled).toBe(false));
    await act(async () => { outputTabs(screen)!.props.onSelectTab('badge'); });
    const composedBefore = requests.filter(line => line.includes('/v2/usage/query')).length;
    expect(screen.findByTestId('usage-recap-composer.card')).toBeNull();
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.snippet'))).toBe('markdown|badge|tokens|auto'));
    // Light and dark README previews draw the Home's own badge images, never a local look-alike.
    expect(screen.findByTestId('usage-recap-share.preview-light')!.props.source).toMatchObject({ uri: `${PAGE}/badge/tokens.svg?theme=light` });
    expect(screen.findByTestId('usage-recap-share.preview-dark')!.props.source).toMatchObject({ uri: `${PAGE}/badge/tokens.svg?theme=dark` });
    const embeds = () => requests.filter(line => line.includes('/v1/account/public-profile/embed?')).length;
    const opened = embeds();
    expect(opened).toBe(3);
    await act(async () => { choice(screen, 'usage-recap-share-syntax').props.onSelectTab('html'); });
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.snippet'))).toBe('html|badge|tokens|auto'));
    expect.soft(embeds() - opened, 'embed reads per syntax selection').toBe(1);
    const formatted = embeds();
    await act(async () => { choice(screen, 'usage-recap-share-theme').props.onSelectTab('dark'); });
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.snippet'))).toBe('html|badge|tokens|dark'));
    expect.soft(embeds() - formatted, 'embed reads per theme selection').toBe(1);
    const beforeUrl = requests.length;
    await act(async () => { choice(screen, 'usage-recap-share-syntax').props.onSelectTab('url'); });
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.snippet'))).toBe('url|badge|tokens|dark'));
    expect.soft(requests.slice(beforeUrl).filter(line => {
      if (!line.includes('/v1/account/public-profile/embed?')) return false;
      const options = new URLSearchParams(line.split('?')[1]);
      return options.get('theme') === 'dark' && options.get('syntax') === 'url';
    })).toHaveLength(1);
    await act(async () => { choice(screen, 'usage-recap-share-syntax').props.onSelectTab('html'); });
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.snippet'))).toBe('html|badge|tokens|dark'));
    clipboard.mockResolvedValueOnce(undefined);
    await act(async () => { screen.findByTestId('usage-recap-share.copy')!.props.onPress(); });
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.note'))).toBe('publicIdentity.share.copied'));
    expect(clipboard).toHaveBeenLastCalledWith('html|badge|tokens|dark');
    // A hidden metric explains its prerequisite instead of offering a badge that shows nothing.
    await act(async () => { screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'usage-recap-share.metric')!.props.onSelect('merged-prs'); });
    await vi.waitFor(() => expect(screen.findAllByType(SurfaceStateCard).some(node =>
      node.props.action?.label === 'publicIdentity.share.previewProfile')).toBe(true));
    expect(screen.findByTestId('usage-recap-share.copy')!.props.accessibilityState.disabled).toBe(true);
    expect(requests.filter(line => line.includes('/v2/usage/query')).length).toBe(composedBefore);
    // Back on Image, the person's earlier selection is still theirs.
    await act(async () => { outputTabs(screen)!.props.onSelectTab('image'); });
    await vi.waitFor(() => expect(screen.findByTestId('usage-recap-composer.card')).not.toBeNull());
    expect(screen.findAllByType(SelectionTiles)[0]!.props.value).toBe('sigil');
  });

  it('refreshes both Badge previews if the published profile moves during formatting', async () => {
    const requests: string[] = [];
    let page = PAGE;
    const { screen } = await mount(publicHome(true, requests, () => page), undefined, undefined,
      { publicProfiles: true, initialOutput: 'badge' });
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.snippet'))).toBe('markdown|badge|tokens|auto'));
    expect(screen.findByTestId('usage-recap-share.preview-light')?.props.source).toMatchObject({ uri: `${page}/badge/tokens.svg?theme=light` });
    const before = requests.length;
    page = `${new URL(PAGE).origin}/@ada-new`;
    await act(async () => { choice(screen, 'usage-recap-share-syntax').props.onSelectTab('html'); });
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.snippet'))).toBe('html|badge|tokens|auto'));
    expect.soft(screen.findByTestId('usage-recap-share.preview-light')?.props.source).toMatchObject({ uri: `${page}/badge/tokens.svg?theme=light` });
    expect.soft(screen.findByTestId('usage-recap-share.preview-dark')?.props.source).toMatchObject({ uri: `${page}/badge/tokens.svg?theme=dark` });
    expect(requests.slice(before).filter(row => row.includes('/v1/account/public-profile/embed?'))).toHaveLength(3);
  });

  it('never claims a refused copy and keeps the link selectable to copy by hand', async () => {
    const { screen } = await mount(publicHome(true, []), undefined, undefined, { publicProfiles: true });
    await vi.waitFor(() => expect(outputTabs(screen)).toBeDefined());
    await act(async () => { outputTabs(screen)!.props.onSelectTab('profile_link'); });
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.link'))).toBe(PAGE));
    expect(screen.findByTestId('usage-recap-share.link')!.props.selectable).toBe(true);
    clipboard.mockRejectedValueOnce(new Error('Clipboard unavailable'));
    await act(async () => { screen.findByTestId('usage-recap-share.copy')!.props.onPress(); });
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.note'))).toBe('publicIdentity.share.copyFailed'));
    expect(clipboard).toHaveBeenLastCalledWith(PAGE);
    clipboard.mockResolvedValueOnce(undefined);
    await act(async () => { screen.findByTestId('usage-recap-share.copy')!.props.onPress(); });
    await vi.waitFor(() => expect(textOf(screen.findByTestId('usage-recap-share.note'))).toBe('publicIdentity.share.copied'));
  });

  it('explains an unpublished profile and leads to its preview without publishing anything', async () => {
    const requests: string[] = [];
    const onClose = vi.fn();
    const { screen } = await mount(publicHome(false, requests), undefined, undefined, { publicProfiles: true, onClose });
    await vi.waitFor(() => expect(outputTabs(screen)).toBeDefined());
    for (const tab of ['profile_link', 'badge', 'card'] as const) {
      await act(async () => { outputTabs(screen)!.props.onSelectTab(tab); });
      await vi.waitFor(() => expect(screen.findAllByType(SurfaceStateCard).find(node =>
        node.props.action?.label === 'publicIdentity.share.previewProfile')?.props.title).toBe(`publicIdentity.share.unpublished_${tab}`));
      expect(screen.findByTestId('usage-recap-share.copy')).toBeNull();
    }
    const prerequisite = screen.findAllByType(SurfaceStateCard).find(node => node.props.action?.label === 'publicIdentity.share.previewProfile')!;
    await act(async () => { prerequisite.props.action.onPress(); });
    expect(onClose).toHaveBeenCalled();
    expect(routerPush).toHaveBeenCalledWith('/settings/account/public-profile');
    // Nothing was written to the public profile: no publish, update or refresh.
    expect(requests.filter(line => line.includes('/v1/account/public-profile') && !line.startsWith('GET'))).toEqual([]);
  });
});
