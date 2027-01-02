import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ConnectedAccountUiProjectionEntryV1Schema } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import { installConnectedAccountDescriptorProjection } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { buildProviderAccountUsageMaterialChangesV1 } from '@happier-dev/protocol/changes/providerAccountUsage';
import { buildConnectedServicesAccountChangeV1, CHANGES_AFTER_CURSOR_HTTP_HEADER } from '@happier-dev/protocol/changes';
import type { ApiChangeEntry } from '@/sync/api/types/apiTypes';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { buildProviderAccountUsagePageProjectionV1, ProviderAccountUsagePageProjectionDemandV1Schema,
  packProviderAccountUsagePageProjectionV1 } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { ProviderAccountUsageDaySummaryBatchReadV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, type QualifiedConnectedServiceUsageSourceV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { UsageAnalyticsQueryBatchRequestSchema, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { flattenWidgetLayoutWidgetsV1, USAGE_BUILTIN_WIDGET_IDS_V1, WidgetLayoutItemsV1Schema } from '@happier-dev/protocol/widgets';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { WidgetFrameDemandContext, WidgetFrameInstanceIdContext } from '@/components/widgets/frame/widgetFrameDemand';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveProviderUsageCoverage } from '@/dev/testkit/harness/providerUsageCoverageHttpBoundary';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { buildUsageWidgetPageInventoryQuery, readUsageWidgetPageContext, readUsageWidgetPageScope,
  readUsageWidgetQueryOverrides, resolveUsageWidgetPageInitialQuery } from '../usageWidgetPageContext';
import { createUsageWidgetPresets } from '../usageWidgetPresets';
import { UsageWidgetBody } from './UsageWidgetBody';
import { UsageWidgetBatchProvider, useUsageWidgetBatchSlices } from './usageWidgetBatch';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';

let home: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
afterEach(async () => {
  standardCleanup();
  retireActiveServerAccountScopeLifetime();
  invalidateUsageQueryResources();
  await home?.dispose();
  home = undefined;
  vi.restoreAllMocks();
});

it.each([
  { producer: 'Profile', wake: 'mixed feed' },
  { producer: 'descriptor catalog', wake: 'mixed feed' },
  { producer: 'Profile', wake: 'midnight binding' },
])('settles stock Plans with late qualification by $producer and a $wake wake', async ({ producer, wake }) => {
    const midnight = Date.UTC(2026, 10, 26);
    const dayMs = 24 * 3600_000;
    const openedAtMs = wake === 'midnight binding' ? midnight - 30_000 : Date.UTC(2026, 10, 25, 12);
    let nowMs = openedAtMs;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    // Keep this quota-routing fixture independent of real CPU time. The Usage
    // Resource has its own clock test for delayed accounting wakes.
    vi.spyOn(performance, 'now').mockReturnValue(0);
    const usesDescriptors = producer === 'descriptor catalog';
    const records = Array.from({ length: 18 }, (_, index) => {
      const accountId = `fixture-${index}`;
      const service = index >= 16
        ? usesDescriptors ? { pluginId: 'test.quota.provider', localId: 'delayed-provider' }
          : { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }
        : { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
      const ref = { service, accountId };
      const source = { bindingKind: 'account' as const, ref };
      const recordKey = { providerId: 'codex', accountSubjectId: accountId, subjectKind: 'account' as const, quotaScope: 'account' as const };
      const snapshot = index === 3 || index === 6 ? null : ProviderAccountUsageSnapshotV1Schema.parse({ v: 1,
        recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'codex',
        accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: nowMs - 100, fetchedAtMs: nowMs - 100, staleAfterMs: 60_000, source: 'providerHttp', confidence: 'confirmed',
        state: 'loaded_data', meters: [{ meterId: 'weekly', label: 'Weekly', used: 20, limit: 100, utilizationPct: 20,
          unit: 'requests', resetsAt: wake === 'midnight binding' && index >= 16 ? nowMs - 100 : nowMs + 360000, windowDurationMs: 3600000, status: 'ok', details: {} }] });
      const row = { ref, status: 'connected', authenticationModeId: 'manual', revisionSemantics: 'revisioned',
        credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [] };
      const record = snapshot && { content: { t: 'plain' as const, v: snapshot }, metadata: {
        fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, status: 'ok' as const }, sources: [source] };
      return { source, snapshot, record, row, observations: snapshot ? [snapshot] : [] };
    });
    const acceptObservation = (row: typeof records[number], at: number) => {
      row.snapshot = ProviderAccountUsageSnapshotV1Schema.parse({ ...row.snapshot, observedAtMs: at, fetchedAtMs: at });
      row.record = { ...row.record!, content: { t: 'plain' as const, v: row.snapshot },
        metadata: { ...row.record!.metadata, fetchedAt: at } };
      row.observations.push(row.snapshot);
    };
    const profile = (all: boolean) => AccountProfileSchema.parse({ id: 'account-a',
      connectedAccountsV4: records.slice(0, all ? 18 : 16).map(row => row.row) });
    let servedProfile = profile(usesDescriptors);
    const held = createDeferred<void>();
    let accountingHold = held;
    const changes: ApiChangeEntry[] = [];
    let cursor = 0;
    const machineId = 'fixture-machine';
    const sessionId = 'fixture-session';
    let session = createSessionFixture({
      id: sessionId, active: false, activeAt: openedAtMs,
      metadata: { machineId, path: '/repo', host: 'tester.local' },
    });
    const metadata = createSessionMetadataHttpBoundary(() => ({ [sessionId]: session }));
    const sessionReads = createSessionReadBatchHttpBoundary(request => metadata.handle(request.url.href) ?? undefined);
    let machine = createMachineFixture({ id: machineId, active: false, activeAt: nowMs, presenceProtocolVersion: 1 });
    const machineRow = () => createPlainMachineRowFixture({ id: machineId, accountId: 'account-a', machine });
    let accountingStarts = 0;
    type Range = { startAtMs: number; endAtMs: number };
    const traffic: Array<{ route: string; recordId?: string; range?: Range; ref?: unknown }> = [];
    const costs = () => ['resolve', 'record', 'day-summaries', 'history'].map(route => traffic.filter(row => row.route === route).length);
    const resolveSource = (source: QualifiedConnectedServiceUsageSourceV4) => {
      traffic.push({ route: 'resolve', ref: source.ref });
      const snapshot = records.find(record => record.source.ref.accountId === source.ref.accountId)?.snapshot;
      return snapshot ? { source, recordId: snapshot.recordId, providerAccountId: snapshot.recordKey.accountSubjectId,
        fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs } : null;
    };
    const readDaySummaries = (recordId: string, range?: Range) => {
      traffic.push({ route: 'day-summaries', recordId, range });
      const row = records.find(record => record.snapshot?.recordId === recordId)!;
      const days = new Map<number, typeof row.observations>();
      for (const snapshot of row.observations) {
        const day = Math.floor(snapshot.fetchedAtMs / dayMs) * dayMs;
        if (!range || (range.startAtMs < day + dayMs && day < range.endAtMs)) {
          const group = days.get(day) ?? [];
          group.push(snapshot);
          days.set(day, group);
        }
      }
      return { summaries: [], missingDays: Array.from(days, ([dayStartAtMs, day]) => {
        const observedAtMs = day.at(-1)!.fetchedAtMs;
        return { dayStartAtMs, coverage: { observationCount: day.length, frontier: { id: String(observedAtMs), observedAtMs } } };
      }) };
    };
    const readProjection = (recordId: string, demand: ReturnType<typeof ProviderAccountUsagePageProjectionDemandV1Schema.parse>) => {
      const { range } = demand;
      const row = records.find(record => record.snapshot?.recordId === recordId)!;
      const entries = row.observations.map(snapshot => ({ id: String(snapshot.fetchedAtMs), observedAtMs: snapshot.fetchedAtMs, snapshot }))
        .filter(entry => range.startAtMs <= entry.observedAtMs && entry.observedAtMs < range.endAtMs);
      const last = entries.at(-1);
      const frontier = last ? { id: last.id, observedAtMs: last.observedAtMs } : null;
      const projection = buildProviderAccountUsagePageProjectionV1({ recordId, range, history: { entries, nextCursor: null } });
      return { projection: { recordId, demand, observationCount: entries.length, frontier,
        content: { t: 'plain' as const, v: packProviderAccountUsagePageProjectionV1(projection) } }, complete: true };
    };
    const accounting: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 1,
      tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
      cost: { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' } } };
    home = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://plans-replay.test', accountId: 'account-a',
      get profile() { return servedProfile; },
    }], route: async request => {
      if (request.path === '/v2/cursor') return Response.json({ cursor, changesFloor: 0 });
      if (request.path === '/v2/changes') {
        const header = request.headers.get(CHANGES_AFTER_CURSOR_HTTP_HEADER);
        const after = Number(header ?? request.url.searchParams.get('after'));
        return Response.json({ changes: changes.filter(row => row.cursor > after), nextCursor: cursor }, {
          headers: header === null ? {} : { [CHANGES_AFTER_CURSOR_HTTP_HEADER]: header },
        });
      }
      const sessionResponse = await sessionReads.handle(request);
      if (sessionResponse) return sessionResponse;
      if (request.path === '/v1/machines') return Response.json([machineRow()]);
      if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body,
        id => id === machineId ? machineRow() : null);
      if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
      if (request.path.startsWith('/v2/usage/query')) {
        accountingStarts++;
        await accountingHold.promise;
        if (request.path.endsWith('/query-batch')) {
          const batch = UsageAnalyticsQueryBatchRequestSchema.parse(request.body);
          return Response.json({ v: 1, results: batch.queries.map(query => ({ query, value: accounting })) });
        }
        return Response.json(accounting);
      }
      if (request.path === PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH && request.headers.get('accept') !== 'application/x-ndjson') {
        const { queries } = ProviderAccountUsageDaySummaryBatchReadV1Schema.parse(request.body);
        return Response.json({ results: queries.map(query => {
          if (!('recordId' in query)) throw new Error('Expected an addressed summary batch');
          return { recordId: query.recordId, status: 'resolved', ...readDaySummaries(query.recordId, query.range) };
        }) });
      }
      const coverage = serveProviderUsageCoverage(request, {
        resolve: resolveSource,
        readRecord: recordId => {
          traffic.push({ route: 'record', recordId });
          return records.find(record => record.snapshot?.recordId === recordId)?.record ?? null;
        },
        readSummary: readDaySummaries,
        readProjection: (recordId, projection) => {
          traffic.push({ route: 'history', recordId, range: projection.range });
          return readProjection(recordId, projection);
        },
      });
      if (coverage) return coverage;
      if (request.path.includes('/provider-account-usage/')) {
        const route = request.path.split('/').at(-1)!;
        const query = JSON.parse(request.url.searchParams.get('query') ?? 'null');
        const recordId = query?.recordId ?? request.url.searchParams.get('recordId') ?? undefined;
        if (route === 'resolve') {
          const source = JSON.parse(request.url.searchParams.get('source')!);
          return Response.json(resolveSource(source));
        }
        const range = query?.projection?.range ?? query?.history?.range ?? query?.range;
        if (route === 'day-summaries') return Response.json(readDaySummaries(recordId!, range));
        traffic.push({ route, recordId, range });
        const row = records.find(row => row.snapshot?.recordId === recordId)!;
        if (route === 'record') return Response.json(row.record);
        const entries = row.observations.map(snapshot => ({ id: String(snapshot.fetchedAtMs),
          observedAtMs: snapshot.fetchedAtMs, snapshot }));
        if (route === 'history') {
          if (query.projection) return Response.json(readProjection(recordId!, query.projection));
          const selected = entries.filter(entry => range.startAtMs <= entry.observedAtMs && entry.observedAtMs < range.endAtMs);
          return Response.json({ entries: selected.filter(entry => entry.observedAtMs > (query.history.cursor?.observedAtMs ?? -1))
            .map(({ id, observedAtMs, snapshot }) => ({ id, observedAtMs, record: { ...row.record, content: { t: 'plain', v: snapshot },
              metadata: { ...row.record?.metadata, fetchedAt: snapshot.fetchedAtMs } } })), nextCursor: null });
        }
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
    const scope = { serverId: server.id, accountId: 'account-a' };
    storage.setState({ profileScope: scope, profile: servedProfile });
    await getServerFeaturesSnapshot({ serverId: server.id, force: true });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const credentials = await TokenStorage.getCredentialsForServerUrl(server.serverUrl);
    const publishDescriptor = (capabilities: [] | ['usage']) => {
      const service = records.at(-1)!.source.ref.service;
      const descriptor = ConnectedAccountUiProjectionEntryV1Schema.parse({
        id: service.localId, serviceId: service.localId, pluginId: service.pluginId, title: service.localId,
        provenance: 'external', sourceKind: 'installed', diagnostics: [],
        authentication: { defaultModeId: 'api-key', modes: [{ id: 'api-key', kind: 'manual', outcomeReconciliation: 'none', fields: [] }] },
        capabilities, availability: { state: 'available', reason: 'resolved' },
      });
      installConnectedAccountDescriptorProjection({ scopeKey: server.id, status: 'ready',
        conflicts: [], errorReason: null, descriptors: [descriptor] }, captureActiveServerAccountScopeLifetime());
    };
    // Missing declarations are admitted for Home to resolve. Explicitly
    // declare this service without quota before exercising late qualification.
    if (usesDescriptors) publishDescriptor([]);
    const initial = resolveUsageWidgetPageInitialQuery({ initialFilters: { period: 'today', focus: null, costMode: 'auto', layoutId: 'plans' },
      nowMs, timeZoneOffsetMinutes: 0 });
    const pageScope = readUsageWidgetPageScope(initial);
    const period = projectNativeJsonValueForTransport(pageScope.period);
    const clauses = readUsageWidgetQueryOverrides(initial);
    const inventoryQuery = buildUsageWidgetPageInventoryQuery(clauses, readUsageWidgetPageContext(pageScope));
    const widgets = flattenWidgetLayoutWidgetsV1(WidgetLayoutItemsV1Schema.parse(createUsageWidgetPresets().find(row => row.id === 'plans')!.items));
    let slices: readonly UsageQueryResultSlice[] = [];
    function Observe() { slices = useUsageWidgetBatchSlices(); return null; }
    function Body(props: React.ComponentProps<typeof UsageWidgetBody> & Readonly<{ instanceId: string }>) {
      const demand = React.useContext(WidgetFrameDemandContext);
      React.useLayoutEffect(() => demand?.place(props.instanceId, props.id, true), [demand, props.instanceId, props.id]);
      return <UsageWidgetBody {...props} />;
    }
    const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><CoreCollectionScope>
      <UsageWidgetBatchProvider clauses={clauses} inventoryQuery={inventoryQuery}
        queryWidgetIds={widgets.map(({ instance }) => instance.id)}>
        <Observe />
        {widgets.map(({ instance }) => {
          if (instance.definition.kind !== 'builtin') throw new Error('Expected builtin Plans preset');
          const { id } = instance.definition;
          const usageWidgetId = USAGE_BUILTIN_WIDGET_IDS_V1.find(widgetId => widgetId === id);
          if (!usageWidgetId) throw new Error('Expected Usage builtin Plans preset');
          return <WidgetFrameInstanceIdContext.Provider key={instance.id} value={instance.id}>
            <Body instanceId={instance.id} id={usageWidgetId} input={{ ...pageScope, period,
              ...Object.fromEntries(Object.entries(instance.bindings).flatMap(([key, value]) => value.kind === 'value' ? [[key, value.value]] : [])) }}
              serverId={server.id} testID={instance.id} />
          </WidgetFrameInstanceIdContext.Provider>;
        })}
      </UsageWidgetBatchProvider>
    </CoreCollectionScope></InjectedAuthProvider>);
    const refreshProfile = async () => {
      servedProfile = profile(true);
      const { fetchAndApplyProfile } = await import('@/sync/engine/account/syncAccount');
      await fetchAndApplyProfile({ credentials: credentials!, applyProfile: value => storage.getState().applyProfile(value) });
    };
    try {
      await expect.poll(() => accountingStarts).toBeGreaterThan(0);
      await expect.poll(() => costs().slice(0, 3)).toEqual([16, 14, 14]);
      await expect.poll(() => slices.some(slice => slice.quota?.filter(q => q.current).length === 14)).toBe(true);
      expect(costs()).toEqual([16, 14, 14, 14]);
      nowMs += 13_200;
      // App shell qualification can publish after the first wave while the
      // page's long accounting response still owns the active Resource read.
      if (usesDescriptors) {
        await act(async () => { publishDescriptor(['usage']); });
      } else {
        await act(async () => refreshProfile());
      }
      await flushHookEffects({ cycles: 20 });
      expect(costs(), 'qualification is queued behind the active Plans read').toEqual([16, 14, 14, 14]);

      await act(async () => { held.resolve(); });
      await expect.poll(() => slices.some(slice => slice.accounting?.totals.eventCount === 1)
        && slices.every(slice => !slice.pending)
        && slices.some(slice => slice.quota?.filter(q => q.current).length === 16)).toBe(true);
      await flushHookEffects({ cycles: 30 });
      expect(costs(), 'resolve, head, summary and exact history each admit each source only once').toEqual([18, 16, 16, 16]);
      const history = traffic.filter(row => row.route === 'history');
      expect(new Set(history.map(row => row.range?.startAtMs))).toEqual(new Set([Date.UTC(2026, 10, 25)]));
      expect(new Set(history.map(row => row.recordId)).size).toBe(16);
      expect(new Set(traffic.filter(row => row.route === 'record').map(row => row.recordId)).size).toBe(16);

      const consume = async (rows: readonly Pick<ApiChangeEntry, 'kind' | 'entityId' | 'hint'>[]) => {
        if (rows.some(row => row.kind === 'session' && row.entityId === sessionId)) {
          session = { ...session, updatedAt: nowMs };
          metadata.replaceSession(sessionId);
        }
        changes.push(...rows.map(row => ({ ...row, cursor: ++cursor, changedAt: nowMs })));
        await act(async () => { await sync.resumeSync('socket-reconnect'); });
      };
      if (wake === 'midnight binding') {
        const row = records[16]!;
        const snapshot = row.snapshot!;
        const exactRead = () => slices.flatMap(slice => slice.quota ?? [])
          .find(quota => quota.current?.recordId === snapshot.recordId && quota.pageFacts?.historyStatus === 'complete');
        await expect.poll(() => exactRead()?.current?.recordId).toBe(snapshot.recordId);
        expect(exactRead()?.unusedCapacity?.windows.map(value => value.window.resetAtMs)).toEqual([snapshot.meters[0]!.resetsAt]);
        nowMs = midnight + 1_000;
        expect(nowMs - snapshot.observedAtMs).toBeLessThan(snapshot.staleAfterMs);
        const before = traffic.length;
        await consume([buildConnectedServicesAccountChangeV1(row.source.ref.service)]);
        await expect.poll(() => traffic.slice(before).filter(request => request.route === 'resolve').length).toBe(2);
        await expect.poll(() => slices.every(slice => !slice.pending)).toBe(true);
        await flushHookEffects({ cycles: 30 });
        const reads = traffic.slice(before);
        expect.soft(exactRead()?.unusedCapacity?.windows, 'Today must not show yesterday’s ended cycle').toEqual([]);
        expect.soft(reads.filter(request => request.route === 'day-summaries').map(request => request.range))
          .toEqual(records.slice(16).map(() => ({ startAtMs: midnight, endAtMs: nowMs })));
        expect.soft(reads.filter(request => request.route === 'record').map(request => request.recordId).sort())
          .toEqual(records.slice(16).map(row => row.snapshot!.recordId).sort());
        return;
      }

      const recordId = records[0]!.snapshot!.recordId;
      const mark = traffic.length;
      await act(async () => {
        publishHomeAccountChange(server.id, buildProviderAccountUsageMaterialChangesV1(recordId).map(row => row.entityId),
          { changeKinds: ['account'], usageQueryAffects: true, usageAccountingAffects: false,
            providerAccountUsageRecordIds: [recordId] });
      });
      await expect.poll(() => costs()[1]).toBe(17);
      await flushHookEffects({ cycles: 30 });
      const namedWake = traffic.slice(mark);
      expect(namedWake.filter(row => row.route === 'resolve')).toEqual([]);
      expect(namedWake.filter(row => row.route === 'record')).toEqual([{ route: 'record', recordId, range: undefined }]);
      expect(namedWake.every(row => row.recordId === recordId)).toBe(true);

      const named = [0, 1, 2, 4].map(index => records[index]!.snapshot!.recordId);
      const [global, exact] = buildProviderAccountUsageMaterialChangesV1(named[3]!, {
        dayStartAtMs: openedAtMs - 12 * 3600_000, afterCursor: 1, publication: { kind: 'summary', afterCursor: 1 },
      });
      const mixedPage = [
        { kind: 'session', entityId: sessionId },
        ...named.slice(0, 3).map(id => buildProviderAccountUsageMaterialChangesV1(id)[1]),
        { kind: 'machine', entityId: machineId },
        global, exact,
      ];
      const bindingTargets = records.slice(16);
      const beforeProfile = structuredClone(servedProfile.connectedAccountsV4);
      const rebound = bindingTargets[0]!;
      for (const cause of ['equal profile', 'equal binding', 'changed binding', 'equal binding on mixed page', 'changed binding on mixed page'] as const) {
        const bindingInPage = cause === 'equal binding on mixed page' || cause === 'changed binding on mixed page';
        const rebinds = cause === 'changed binding' || cause === 'changed binding on mixed page';
        const beforeBindings = bindingTargets.map(row => row.snapshot!.recordId);
        nowMs++;
        accountingHold = createDeferred<void>();
        const before = traffic.length;
        const beforeAccounting = accountingStarts;
        await consume([{ kind: 'session', entityId: sessionId }]);
        await expect.poll(() => accountingStarts).toBeGreaterThan(beforeAccounting);
        if (cause === 'equal profile') {
          // An unchanged Profile may be materialized while an accounting read is still outstanding.
          await act(async () => refreshProfile());
        } else {
          if (rebinds) {
            const previous = rebound.snapshot!;
            const subject = bindingInPage ? 'fixture-rebound-mixed' : 'fixture-rebound';
            const recordKey = { ...previous.recordKey, accountSubjectId: subject };
            rebound.snapshot = ProviderAccountUsageSnapshotV1Schema.parse({ ...previous, recordKey,
              recordId: buildProviderAccountUsageRecordId(recordKey), accountSubject: { kind: 'providerSubject', id: subject } });
            rebound.record = { ...rebound.record!, content: { t: 'plain', v: rebound.snapshot } };
            rebound.observations = [rebound.snapshot];
          }
          if (!bindingInPage) await consume([buildConnectedServicesAccountChangeV1(rebound.source.ref.service)]);
        }
        // The named observation changed those records' day coverage. The
        // two service-binding operands receive no new observation.
        for (const index of [0, 1, 2, 4]) acceptObservation(records[index]!, nowMs - 1);
        machine = { ...machine, active: !machine.active, activeAt: nowMs, updatedAt: nowMs };
        await consume(bindingInPage
          ? [...mixedPage, buildConnectedServicesAccountChangeV1(rebound.source.ref.service)]
          : mixedPage);
        await act(async () => accountingHold.resolve());
        await expect.poll(() => traffic.slice(before).filter(row => row.route === 'record').length).toBeGreaterThanOrEqual(named.length);
        await expect.poll(() => slices.every(slice => !slice.pending)).toBe(true);
        await flushHookEffects({ cycles: 30 });
        const mixed = traffic.slice(before);
        console.info('M68 fixture costs', { producer, cause, costs: ['resolve', 'record', 'day-summaries', 'history']
          .map(route => mixed.filter(row => row.route === route).length) });
        expect(servedProfile.connectedAccountsV4).toEqual(beforeProfile);
        expect(storage.getState().profile.connectedAccountsV4).toEqual(beforeProfile);
        const bindings = bindingTargets.map(row => row.snapshot!.recordId);
        expect(bindings).toEqual(rebinds ? [rebound.snapshot!.recordId, beforeBindings[1]] : beforeBindings);
        const expectedRecords = cause === 'equal profile' ? named : [...named, ...bindings];
        const expectedHistory = rebinds ? [...named, rebound.snapshot!.recordId] : named;
        expect.soft(mixed.filter(row => row.route === 'resolve').map(row => JSON.stringify(row.ref)).sort()).toEqual(
          cause === 'equal profile' ? [] : bindingTargets.map(row => JSON.stringify(row.source.ref)).sort());
        for (const route of ['record', 'day-summaries']) {
          expect.soft(mixed.filter(row => row.route === route).map(row => row.recordId).sort(), `${cause}: ${route}`)
            .toEqual([...expectedRecords].sort());
        }
        // The ordinary history reader can reuse unchanged admitted coverage.
        expect.soft(mixed.filter(row => row.route === 'history').map(row => row.recordId).sort(), cause)
          .toEqual([...expectedHistory].sort());
        expect(slices.some(slice => slice.quota?.some(quota => quota.current?.recordId === rebound.snapshot!.recordId))).toBe(true);
      }
    } finally {
      held.resolve();
      accountingHold.resolve();
      await screen.unmount();
    }
  },
);
