import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import usageOverviewAccountingCapture from '@/dev/testkit/fixtures/usageOverviewAccountingCapture.json';
import { UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderScreen, standardCleanup, flushHookEffects } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { serveProviderUsageCoverage } from '@/dev/testkit/harness/providerUsageCoverageHttpBoundary';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { storage } from '@/sync/domains/state/storage';
import type { UsageWidgetBodyModel } from '../useUsageWidgetResource';
import { readUsageWidgetQueryOverrides } from '../usageWidgetPageContext';
import { UsageWidgetBatchProvider, useUsageWidgetBatchCostBasis, type UsageWidgetCostBasis, useUsageWidgetBatchInventorySlice, useUsageWidgetDemand, useUsageWidgetModel } from './usageWidgetBatch';
import * as usageWidgetBatch from './usageWidgetBatch';
import { UsageWidgetBody } from './UsageWidgetBody';
import { WidgetFrameDemandContext, WidgetFrameInstanceIdContext } from '@/components/widgets/frame/widgetFrameDemand';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { createUsageWidgetPresets } from '../usageWidgetPresets';
import { flattenWidgetLayoutWidgetsV1, WidgetLayoutItemsV1Schema, type UsageBuiltinWidgetIdV1 } from '@happier-dev/protocol/widgets';
import { QualifiedConnectedServiceUsageSourceResolveV4Schema, type QualifiedConnectedServiceUsageSourceV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { USAGE_COACH_DETECTOR_IDS } from '@happier-dev/protocol/usage/coach/coachDetectorIds';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof React>();
  return { ...actual, useSyncExternalStore: vi.fn(actual.useSyncExternalStore) };
});

let home: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
afterEach(async () => {
  standardCleanup();
  retireActiveServerAccountScopeLifetime();
  invalidateUsageQueryResources();
  await home?.dispose();
  home = undefined;
  vi.restoreAllMocks();
  vi.mocked(React.useSyncExternalStore).mockClear();
});

it('updates only Personal records for quota answers and keeps all How bodies quiet for Coach preferences', async () => {
  const nowMs = Date.UTC(2026, 10, 7, 12);
  vi.spyOn(Date, 'now').mockReturnValue(nowMs);
  const originalCoachPreferences = storage.getState().settings.usageCoachPreferencesV1;
  const { ProviderAccountUsageSnapshotV1Schema, buildProviderAccountUsageRecordId } = await import('@happier-dev/protocol/connect/account-usage-primitives');
  const { UsageSessionEvidenceRequestSchema, USAGE_SESSION_EVIDENCE_PATH } = await import('@happier-dev/protocol/usage/usageSessionEvidence');
  const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
  const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
  let eventCount = 1;
  let failAccounting = false;
  const accounting: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 1,
    tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
    cost: { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' } } };
  const quotas = ['first', 'second'].map(accountId => {
    const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId };
    const recordKey = { providerId: 'codex', accountSubjectId: accountId, subjectKind: 'account' as const, quotaScope: 'account' as const };
    const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
      providerId: 'codex', accountSubject: { kind: 'providerSubject', id: accountId }, observedAtMs: nowMs,
      fetchedAtMs: nowMs, staleAfterMs: 60_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [] });
    return { ref, snapshot, held: createDeferred<void>(), issued: false };
  });
  const profile = AccountProfileSchema.parse({ id: 'account-a', connectedAccountsV4: quotas.map(({ ref }) => ({ ref,
    status: 'connected', authenticationModeId: 'manual', revisionSemantics: 'revisioned',
    credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [] })) });
  const resolveAllowance = (source: QualifiedConnectedServiceUsageSourceV4) => {
    const quota = source.bindingKind === 'account' ? quotas.find(row => row.ref.accountId === source.ref.accountId) : undefined;
    if (!quota) throw new Error('Unexpected quota source');
    return { source, recordId: quota.snapshot.recordId, providerAccountId: quota.ref.accountId,
      fetchedAt: nowMs, staleAfterMs: quota.snapshot.staleAfterMs };
  };
  const readAllowance = async (recordId: string) => {
    const quota = quotas.find(row => row.snapshot.recordId === recordId);
    if (!quota) return null;
    quota.issued = true;
    await quota.held.promise;
    return { content: { t: 'plain' as const, v: quota.snapshot },
      metadata: { fetchedAt: nowMs, staleAfterMs: 60_000, status: 'ok' as const },
      sources: [{ bindingKind: 'account' as const, ref: quota.ref }] };
  };
  home = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-real-body-quota.test', accountId: 'account-a', profile }],
    route: async request => {
      if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
      if (request.path === '/v2/usage/query') return failAccounting ? Response.json({ error: 'accounting_refused' }, { status: 403 })
        : Response.json({ ...accounting, totals: { ...accounting.totals, eventCount } });
      if (request.path === USAGE_SESSION_EVIDENCE_PATH) {
        const input = UsageSessionEvidenceRequestSchema.parse(request.body);
        return Response.json({ requests: input.requests.map(row => ({ query: row.query, sessionIds: [] })), results: [] });
      }
      if (request.path === '/v4/connect/qualified/provider-account-usage/sources/resolve') {
        const source = parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedServiceUsageSourceResolveV4Schema, request.url.searchParams.get('source'));
        return Response.json(resolveAllowance(source));
      }
      const coverage = serveProviderUsageCoverage(request, { resolve: resolveAllowance, readRecord: readAllowance });
      if (coverage) return coverage;
      if (request.path === '/v4/connect/qualified/provider-account-usage/record') {
        return Response.json(await readAllowance(request.url.searchParams.get('recordId')!));
      }
      if (request.path === '/v1/account/entity-rows/connected-metadata/presentation'
        || request.path === '/v1/account/entity-rows/connected-metadata/acknowledgements')
        return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } });
      return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
    } });
  const server = home.homes.a!;
  const { sync } = await import('@/sync/sync');
  await sync.awaitBootstrapForegroundAcquisition();
  await sync.refreshSessions();
  await sync.refreshMachines();
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
  storage.setState({ profileScope: { serverId: server.id, accountId: 'account-a' },
    profile });
  await getServerFeaturesSnapshot({ serverId: server.id, force: true });
  const { TokenStorage } = await import('@/auth/storage/tokenStorage');
  const credentials = await TokenStorage.getCredentialsForServerUrl(server.serverUrl);
  const models = new Map<string, UsageWidgetBodyModel>();
  const executions = new Map<string, number>();
  const changes = new Map<string, string[]>();
  const readModel = usageWidgetBatch.useUsageWidgetModel;
  // Observe the real body's hook entry, retaining every hook, source and presentation decision.
  vi.spyOn(usageWidgetBatch, 'useUsageWidgetModel').mockImplementation((input, widgetId) => {
    const id = React.useContext(WidgetFrameInstanceIdContext)!;
    const result = readModel(input, widgetId);
    const previous = models.get(id);
    executions.set(id, (executions.get(id) ?? 0) + 1);
    changes.set(id, previous ? [...new Set([
      ...Object.keys(result.model).filter(key => result.model[key as keyof UsageWidgetBodyModel] !== previous[key as keyof UsageWidgetBodyModel]),
      ...Object.keys(result.model.slice ?? {}).filter(key => result.model.slice?.[key as keyof NonNullable<UsageWidgetBodyModel['slice']>] !== previous.slice?.[key as keyof NonNullable<UsageWidgetBodyModel['slice']>]).map(key => `slice.${key}`),
    ])] : []);
    models.set(id, result.model);
    return result;
  });
  const presetWidgets = flattenWidgetLayoutWidgetsV1(WidgetLayoutItemsV1Schema.parse(createUsageWidgetPresets().find(row => row.id === 'how-you-work')!.items));
  const personalRecords = presetWidgets.filter(({ instance }) =>
    instance.definition.kind === 'builtin' && instance.definition.id === 'usage_recap'
    && instance.bindings.style?.kind === 'value' && instance.bindings.style.value === 'personalRecords');
  expect(personalRecords).toHaveLength(1);
  const personalRecordsId = personalRecords[0]!.instance.id;
  // The same sky presentation also has admitted accounting-only measures.
  const widgets = [...presetWidgets, ...['tokens', 'cost'].map(metric => ({ ...presetWidgets[0]!, instance: {
    ...presetWidgets[0]!.instance, id: `accounting-${metric}`, bindings: { ...presetWidgets[0]!.instance.bindings,
      metric: { kind: 'value' as const, value: metric } },
  } }))];
  const clauses = readUsageWidgetQueryOverrides(normalizeUsageQuery({ granularity: 'day', timeZoneOffsetMinutes: 0 }));
  // Siblings acquire the shared quota and Coach sources. Personal records also
  // consumes its own quota for Best-used week and the chart's source status.
  function QuotaReader() {
    const demand = React.useContext(WidgetFrameDemandContext);
    React.useLayoutEffect(() => demand?.place('quota-reader', 'usage_plan_fit', true), [demand]);
    readModel({ period: { relative: '90days' } }, 'usage_plan_fit');
    return null;
  }
  function CoachReader() {
    const demand = React.useContext(WidgetFrameDemandContext);
    React.useLayoutEffect(() => demand?.place('coach-reader', 'usage_coach', true), [demand]);
    readModel({ period: { relative: '90days' } }, 'usage_coach');
    return null;
  }
  let rawSlices: readonly UsageQueryResultSlice[] = [];
  function SourceObserver() { rawSlices = usageWidgetBatch.useUsageWidgetBatchSlices(); return null; }
  function PlacedBody(props: React.ComponentProps<typeof UsageWidgetBody> & Readonly<{ instanceId: string }>) {
    const demand = React.useContext(WidgetFrameDemandContext);
    React.useLayoutEffect(() => demand?.place(props.instanceId, props.id, true), [demand, props.instanceId, props.id]);
    return <UsageWidgetBody {...props} />;
  }
  const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><CoreCollectionScope>
    <UsageWidgetBatchProvider clauses={clauses} queryWidgetIds={[...widgets.map(row => row.instance.id), 'quota-reader', 'coach-reader']}>
      <WidgetFrameInstanceIdContext.Provider value="quota-reader"><QuotaReader /></WidgetFrameInstanceIdContext.Provider>
      <WidgetFrameInstanceIdContext.Provider value="coach-reader"><CoachReader /></WidgetFrameInstanceIdContext.Provider>
      <SourceObserver />
      {widgets.map(({ instance }) => {
        if (instance.definition.kind !== 'builtin') throw new Error('Expected builtin Usage preset');
        return <WidgetFrameInstanceIdContext.Provider key={instance.id} value={instance.id}>
          <PlacedBody instanceId={instance.id} id={instance.definition.id as UsageBuiltinWidgetIdV1} input={{ period: { relative: '90days' },
            ...Object.fromEntries(Object.entries(instance.bindings).flatMap(([key, binding]) => binding.kind === 'value' ? [[key, binding.value]] : [])) }}
            serverId={server.id} testID={instance.id} />
        </WidgetFrameInstanceIdContext.Provider>;
      })}
    </UsageWidgetBatchProvider></CoreCollectionScope></InjectedAuthProvider>);
  try {
    await expect.poll(() => quotas.every(row => row.issued)).toBe(true);
    await expect.poll(() => models.size === widgets.length && [...models.values()].every(model => model.slice?.accounting
      && (!model.slice.shownQuery.includeSessionEvidence
        || model.slice.sources.some(source => source.source === 'how_you_work' && source.status !== 'pending')))).toBe(true);
    for (const metric of ['tokens', 'cost']) expect(models.get(`accounting-${metric}`)?.pending,
      `${metric}: accounting-only chart settles while unused private and quota sources are outstanding`).toBe(false);
    await flushHookEffects({ cycles: 30 });
    for (const quota of quotas) {
      const before = new Map(executions);
      changes.clear();
      await act(async () => { quota.held.resolve(); });
      await expect.poll(() => rawSlices.some(slice => slice.quota?.some(read => read.current?.recordId === quota.snapshot.recordId))).toBe(true);
      await flushHookEffects({ cycles: 50 });
      const rendered = Object.fromEntries([...executions].map(([id, count]) => [id, count - before.get(id)!]));
      console.info('USAGE-REAL-BODY-QUOTA', JSON.stringify({ source: quota.ref.accountId, rendered, changes: Object.fromEntries(changes) }));
      expect(models.get(personalRecordsId)?.slice?.quota?.some(read => read.current?.recordId === quota.snapshot.recordId)).toBe(true);
      for (const [id, count] of Object.entries(rendered)) {
        expect.soft(count, `${id}: quota publication executes only Personal records`).toBe(id === personalRecordsId ? 1 : 0);
      }
    }
    const detectorId = USAGE_COACH_DETECTOR_IDS.find(id => !originalCoachPreferences.disabledChecks.includes(id))!;
    const coachStatus = (slice: UsageQueryResultSlice) => slice.coach?.evaluations.find(row => row.detectorId === detectorId)?.status;
    await expect.poll(() => rawSlices.some(slice => coachStatus(slice) !== undefined)).toBe(true);
    const beforeCoachPreferences = new Map(executions);
    const priorSlices = new Map(rawSlices.map(slice => [slice.key, slice]));
    const coachKeys = rawSlices.filter(slice => coachStatus(slice) !== undefined).map(slice => slice.key);
    expect(rawSlices.filter(slice => coachStatus(slice) === 'disabled')).toEqual([]);
    changes.clear();
    await act(async () => { storage.getState().applySettingsLocal({ usageCoachPreferencesV1: { ...originalCoachPreferences,
      disabledChecks: [...originalCoachPreferences.disabledChecks, detectorId] } }); });
    await expect.poll(() => coachKeys.every(key => {
      const slice = rawSlices.find(row => row.key === key);
      return slice !== undefined && coachStatus(slice) === 'disabled';
    })).toBe(true);
    await flushHookEffects({ cycles: 30 });
    for (const slice of rawSlices) expect(slice.howYouWork, 'Coach-only preference retains the real private projection').toBe(priorSlices.get(slice.key)?.howYouWork);
    const preferenceRenders = Object.fromEntries([...executions].map(([id, count]) => [id, count - beforeCoachPreferences.get(id)!]));
    console.info('USAGE-REAL-BODY-COACH-PREFERENCE', JSON.stringify({ rendered: preferenceRenders, changes: Object.fromEntries(changes) }));
    for (const [id, count] of Object.entries(preferenceRenders)) expect.soft(count, `${id}: Coach-only preferences do not execute a How body`).toBe(0);
    const beforeAccounting = new Map(executions);
    eventCount = 2;
    await act(async () => { await models.values().next().value!.refresh(); });
    await expect.poll(() => [...models.values()].every(model => model.slice?.accounting?.totals.eventCount === 2)).toBe(true);
    for (const [id, count] of executions) expect(count - beforeAccounting.get(id)!, `${id}: real accounting still executes its body`).toBeGreaterThan(0);
    failAccounting = true;
    await act(async () => { await models.values().next().value!.refresh(); });
    await expect.poll(() => [...models.values()].every(model => model.error !== null)).toBe(true);
  } finally {
    storage.setState(state => ({ settings: { ...state.settings, usageCoachPreferencesV1: originalCoachPreferences } }));
    for (const quota of quotas) quota.held.resolve(); await screen.unmount();
  }
});

it('does not render a mounted body for each sibling arriving during cohort collection', async () => {
  const renders = new Map<string, number>();
  const clauses = readUsageWidgetQueryOverrides(normalizeUsageQuery({ granularity: 'day' }));
  const declared = Array.from({ length: 8 }, (_, index) => String(index));
  const Probe = React.memo(function Probe({ id }: { id: string }) {
    const demand = React.useContext(WidgetFrameDemandContext);
    React.useLayoutEffect(() => demand?.place(id, 'usage_daily', true), [demand, id]);
    renders.set(id, (renders.get(id) ?? 0) + 1);
    useUsageWidgetModel({}, 'usage_daily');
    return null;
  });
  const children = declared.map(id => <WidgetFrameDemandProbe key={id} id={id} />);
  function WidgetFrameDemandProbe({ id }: { id: string }) {
    return <WidgetFrameInstanceIdContext.Provider value={id}><Probe id={id} /></WidgetFrameInstanceIdContext.Provider>;
  }
  const tree = (count: number) => <InjectedAuthProvider credentials={null}>
    <UsageWidgetBatchProvider clauses={clauses} queryWidgetIds={declared}>{children.slice(0, count)}</UsageWidgetBatchProvider>
  </InjectedAuthProvider>;
  const screen = await renderScreen(tree(1));
  const first = renders.get('0');
  expect(first).toBeGreaterThan(0);
  // Leave the last frame unplaced so the Resource has not changed entry.
  for (let count = 2; count < declared.length; count++) await screen.update(tree(count));
  expect(renders.size).toBe(7);
  expect(renders.get('0')).toBe(first);
  await screen.unmount();
});

it('keeps already registered demand quiet when a sibling adds a new accounting read', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(2_000);
  const clauses = readUsageWidgetQueryOverrides(normalizeUsageQuery({ granularity: 'day', timeZoneOffsetMinutes: 0 }));
  const period = { startMs: 1_000, endMs: 2_000 };
  const siblingRead = createDeferred<void>();
  const requestedAgents = new Set<string>();
  home = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-demand-subscription.test', accountId: 'account-a' }],
    route: async request => {
      if (request.path !== '/v2/usage/query') return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
      const query = UsageAnalyticsQueryRequestSchema.parse(request.body);
      const agent = query.filters?.agentIds?.[0];
      expect(query).toMatchObject({ dateRange: period, includeSeries: true, includeEngineTimeline: true });
      expect(query.filters?.agentIds).toHaveLength(1);
      if (agent !== 'claude' && agent !== 'codex') throw new Error('Unexpected Daily Agent');
      requestedAgents.add(agent);
      if (agent === 'codex') await siblingRead.promise;
      return Response.json(UsageAnalyticsQueryResponseSchema.parse(usageOverviewAccountingCapture[agent]));
    } });
  const server = home.homes.a!;
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
  storage.setState({ profileScope: { serverId: server.id, accountId: 'account-a' },
    profile: AccountProfileSchema.parse({ id: 'account-a' }) });
  const { TokenStorage } = await import('@/auth/storage/tokenStorage');
  const credentials = await TokenStorage.getCredentialsForServerUrl(server.serverUrl);
  let demandRenders = 0;
  const eventCounts = new Map<string, number>();
  function RegistrationOnly() {
    demandRenders++;
    useUsageWidgetDemand({ period }, 'usage_capacity');
    return null;
  }
  function Widget({ agent }: Readonly<{ agent: string }>) {
    const { model } = useUsageWidgetModel({ period, agents: [agent], metric: 'tokens', breakdown: [] }, 'usage_daily');
    const eventCount = model.slice?.accounting?.totals.eventCount;
    if (eventCount !== undefined) eventCounts.set(agent, eventCount);
    return null;
  }
  const registration = <RegistrationOnly key="capacity" />;
  const first = <Widget key="claude" agent="claude" />;
  const second = <Widget key="codex" agent="codex" />;
  const tree = (withSibling: boolean) => <InjectedAuthProvider credentials={credentials}>
    <UsageWidgetBatchProvider clauses={clauses}>{[registration, first, ...(withSibling ? [second] : [])]}</UsageWidgetBatchProvider>
  </InjectedAuthProvider>;
  const screen = await renderScreen(tree(false));
  try {
    await expect.poll(() => eventCounts.get('claude')).toBe(1);
    expect([...requestedAgents]).toEqual(['claude']);
    await flushHookEffects({ cycles: 20 });
    const before = demandRenders;
    await screen.update(tree(true));
    await expect.poll(() => requestedAgents.has('codex')).toBe(true);
    expect(eventCounts.has('codex')).toBe(false);
    await act(async () => { siblingRead.resolve(); });
    await expect.poll(() => eventCounts.get('codex')).toBe(2);
    await flushHookEffects({ cycles: 20 });
    expect(demandRenders - before, 'a new Resource entry and its first answer render zero existing registration readers').toBe(0);
  } finally { siblingRead.resolve(); await screen.unmount(); }
});

it('updates filter inventory without rendering an unchanged visible widget', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(2_000);
  const accounting: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 1,
    tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
    cost: { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' } } };
  const scope = { period: { startMs: 1_000, endMs: 2_000 }, agents: [], machines: [], projects: [],
    sources: [], session: null, costBasis: 'auto' } as const;
  const clauses = readUsageWidgetQueryOverrides(normalizeUsageQuery({ granularity: 'day', timeZoneOffsetMinutes: 0 }));
  const inventoryRead = createDeferred<Response>();
  const heldRead = createDeferred<Response>();
  let eventCount = 1;
  let estimatedUsd = 0;
  home = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-inventory-render.test', accountId: 'account-a' }],
    route: request => {
      if (request.path !== '/v2/usage/query') return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
      const input = UsageAnalyticsQueryRequestSchema.parse(request.body);
      return input.filters?.agentIds?.some(id => id === 'claude' || id === 'codex')
        ? Response.json({ ...accounting, totals: { ...accounting.totals, eventCount,
          cost: { ...accounting.totals.cost, estimatedUsd } } })
        : (input.filters?.agentIds?.includes('held') ? heldRead : inventoryRead).promise.then(response => response.clone());
    } });
  const server = home.homes.a!;
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
  storage.setState({ profileScope: { serverId: server.id, accountId: 'account-a' },
    profile: AccountProfileSchema.parse({ id: 'account-a' }) });
  const { TokenStorage } = await import('@/auth/storage/tokenStorage');
  const credentials = await TokenStorage.getCredentialsForServerUrl(server.serverUrl);
  const inventoryQuery = normalizeUsageQuery({ ...scope, includeComparison: false });
  const renders = new Map<string, number>();
  const models = new Map<string, UsageWidgetBodyModel>();
  let inventory: ReturnType<typeof useUsageWidgetBatchInventorySlice>;
  let costChoices: UsageWidgetCostBasis['options'] = [];
  let costChoiceRenders = 0;
  const costChoiceSubscriptions: number[] = [];
  const subscribe = vi.mocked(React.useSyncExternalStore);
  const { subscribeToHostActivelyViewed } = await import('@/utils/runtime/useHostActivelyViewed');
  function CostChoices() {
    costChoiceRenders++;
    const before = subscribe.mock.calls.length;
    costChoices = useUsageWidgetBatchCostBasis().options;
    costChoiceSubscriptions.push(subscribe.mock.calls.slice(before)
      .filter(([subscribeToStore]) => subscribeToStore !== subscribeToHostActivelyViewed).length);
    return null;
  }
  function Widget(props: Readonly<{ agent: string }>) {
    renders.set(props.agent, (renders.get(props.agent) ?? 0) + 1);
    models.set(props.agent, useUsageWidgetModel({ ...scope, agents: [props.agent], metric: 'tokens', breakdown: [] }, 'usage_daily').model);
    return null;
  }
  function Inventory() { inventory = useUsageWidgetBatchInventorySlice(); return null; }
  function Held() { useUsageWidgetModel({ ...scope, agents: ['held'], metric: 'tokens', breakdown: [] }, 'usage_daily'); return null; }
  const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
    <UsageWidgetBatchProvider clauses={clauses} inventoryQuery={inventoryQuery}><Widget agent="claude" /><Widget agent="codex" /><Inventory /><CostChoices /><Held /></UsageWidgetBatchProvider>
  </InjectedAuthProvider>);
  try {
    await expect.poll(() => [...models.values()].every(model => model.slice?.accounting?.totals.eventCount === 1)).toBe(true);
    await flushHookEffects({ cycles: 20 });
    const before = new Map(renders);
    const slices = new Map([...models].map(([id, model]) => [id, model.slice]));
    await act(async () => { inventoryRead.resolve(Response.json({ ...accounting, totals: { ...accounting.totals, eventCount: 3_423 } })); });
    await expect.poll(() => inventory?.accounting?.totals.eventCount).toBe(3_423);
    await flushHookEffects({ cycles: 20 });
    for (const [id, model] of models) {
      expect(model.slice).toBe(slices.get(id));
      expect(renders.get(id)! - before.get(id)!, `${id}: inventory progress renders zero unchanged widgets while a sibling is still reading`).toBe(0);
    }
    const inventoryRendersByWidget = Object.fromEntries([...renders].map(([id, count]) => [id, count - before.get(id)!]));
    // The quiet path must still carry an actual changed accounting result to both consumers.
    heldRead.resolve(Response.json(accounting));
    await flushHookEffects({ cycles: 20 });
    eventCount = 2;
    const beforeChange = new Map(renders);
    const beforeCostChoiceChange = costChoiceRenders;
    await act(async () => { await models.get('claude')!.refresh(); });
    await expect.poll(() => [...models.values()].every(model => model.slice?.accounting?.totals.eventCount === 2)).toBe(true);
    for (const [id, model] of models) {
      expect(model.slice).not.toBe(slices.get(id));
      expect(renders.get(id)! - beforeChange.get(id)!, `${id}: changed accounting renders its consumer`).toBeGreaterThan(0);
    }
    expect.soft(costChoiceRenders - beforeCostChoiceChange, 'unchanged cost choices do not execute chrome for changed accounting counts').toBe(0);
    console.info('USAGE-INVENTORY-SUBSCRIPTION', JSON.stringify({ inventoryRendersByWidget,
      unchangedCostChoiceRenders: costChoiceRenders - beforeCostChoiceChange,
      changedRendersByWidget: Object.fromEntries([...renders].map(([id, count]) => [id, count - beforeChange.get(id)!])) }));
    estimatedUsd = 2;
    const beforeCostModeChange = costChoiceRenders;
    await act(async () => { await models.get('claude')!.refresh(); });
    await expect.poll(() => costChoices.includes('estimated')).toBe(true);
    expect(costChoiceRenders - beforeCostModeChange, 'a newly available cost mode reaches its choice consumer').toBeGreaterThan(0);
    expect([...new Set(costChoiceSubscriptions)], 'cost choices and their availability share one Resource subscription').toEqual([1]);
  } finally { inventoryRead.resolve(Response.json(accounting)); heldRead.resolve(Response.json(accounting)); await screen.unmount(); }
});

it('keeps batch chrome consumers quiet while mounting widgets collect and keeps memoized bodies quiet on parent rerenders', async () => {
  const widgetIds = ['w-1', 'w-2', 'w-3', 'w-4', 'w-5', 'w-6'] as const;
  const clauses = readUsageWidgetQueryOverrides(normalizeUsageQuery({ period: { relative: '30days' } }));
  const inventoryQuery = normalizeUsageQuery({ period: { relative: '30days' } });
  const input = { period: { relative: '30days' }, agents: [], machines: [], projects: [], sources: [], session: null, costBasis: 'auto', metric: 'tokens', breakdown: [] } as const;
  let chromeRenders = 0;
  let bodyModelExecutions = 0;
  const readModel = usageWidgetBatch.useUsageWidgetModel;
  vi.spyOn(usageWidgetBatch, 'useUsageWidgetModel').mockImplementation((widgetInput, widgetId) => {
    bodyModelExecutions++;
    return readModel(widgetInput, widgetId);
  });
  const ChromeProbe = React.memo(function ChromeProbe() {
    chromeRenders++;
    useUsageWidgetBatchCostBasis();
    return null;
  });
  function MountWidget({ id }: Readonly<{ id: string }>) {
    const demand = React.useContext(WidgetFrameDemandContext);
    React.useLayoutEffect(() => demand?.place(id, 'usage_daily', true), [demand, id]);
    return (
      <WidgetFrameInstanceIdContext.Provider value={id}>
        <UsageWidgetBody id="usage_daily" input={input} serverId="srv-1" testID={`usage.${id}`} />
      </WidgetFrameInstanceIdContext.Provider>
    );
  }
  function Harness({ mountedCount, parentTick }: Readonly<{ mountedCount: number; parentTick: number }>) {
    return (
      <InjectedAuthProvider credentials={null}>
        <UsageWidgetBatchProvider enabled clauses={clauses} inventoryQuery={inventoryQuery} queryWidgetIds={widgetIds}>
          <ChromeProbe />
          {widgetIds.slice(0, mountedCount).map(id => <MountWidget key={id} id={id} />)}
        </UsageWidgetBatchProvider>
        {parentTick > 0 ? null : null}
      </InjectedAuthProvider>
    );
  }
  const screen = await renderScreen(<Harness mountedCount={0} parentTick={0} />);
  try {
    expect(chromeRenders).toBe(1);
    // Mounting widgets 1..5 while collecting === true must not churn UsageWidgetBatchContext
    // and re-render chrome consumers on every widget registration.
    for (let count = 1; count <= 5; count++) {
      await act(async () => { await screen.update(<Harness mountedCount={count} parentTick={0} />); });
    }
    expect(chromeRenders, 'chrome consumer renders 0 extra times while cohort is still collecting').toBe(1);
    // Complete the cohort (widget 6 mounts -> collecting flips false).
    await act(async () => { await screen.update(<Harness mountedCount={6} parentTick={0} />); });
    const rendersAfterCohort = chromeRenders;
    const bodyExecutionsBeforeParentTick = bodyModelExecutions;
    // An unrelated parent re-render must not re-run memoized UsageWidgetBody instances.
    await act(async () => { await screen.update(<Harness mountedCount={6} parentTick={1} />); });
    expect(chromeRenders).toBe(rendersAfterCohort);
    expect(bodyModelExecutions - bodyExecutionsBeforeParentTick, 'unchanged UsageWidgetBody skips rerender on parent update').toBe(0);
  } finally {
    await screen.unmount();
  }
});
