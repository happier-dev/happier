import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import * as React from 'react';
import { StyleSheet } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup, flushHookEffects } from '@/dev/testkit';
import * as pageAggregation from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import * as usageCost from '@happier-dev/protocol/usage/usageCost';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveAccountHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { captureUiUsageQueryAccountContext, decodeUsageQueryResource, getUsageQueryResourceStore, invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { UsageWidgetBody } from './UsageWidgetBody';
import { useUsageWidgetModel } from './usageWidgetBatch';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { visuallyHiddenStyle } from '@/components/ui/accessibility/visuallyHiddenStyle';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { ConnectedServiceQuotaGetResultV1Schema, ProviderAccountUsagePageProjectionWriteV1Schema, QualifiedProviderAccountUsageHistoryRequestV4Schema } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { ChartDatum, IntervalTimeline } from '@happier-dev/plugin-ui/presentation';
import type { UsageWidgetBodyModel } from '../useUsageWidgetResource';
import type { UsageBodyProps } from './usageBodyKit';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { ProviderAccountUsageDaySummaryBatchReadV1Schema, type ProviderAccountUsageDaySummaryBatchFrameV1, type ProviderAccountUsageDaySummaryBatchQueryV1 } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { PENDING_RESET_STARTS_READ_BATCH_PATH } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { ConnectedServicePoolSelectionGetResponseV1Schema } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import {
  DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
  selectConnectedServiceAuthGroupCandidate,
} from '../../../../../../cli/src/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { storage } from '@/sync/domains/state/storageStore';
import { getAppliedActiveServerSnapshot, publishAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

let previousSnapshot = getAppliedActiveServerSnapshot();
let previousAvailable = isAppliedActiveServerRuntimeAvailable();
let previousProfile = storage.getState().profile;
let previousScope = storage.getState().profileScope;
let home: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;

function serveAllowanceBatch(request: ServedHomeRequest, frames: (query: ProviderAccountUsageDaySummaryBatchQueryV1, index: number) => ProviderAccountUsageDaySummaryBatchFrameV1[]) {
  const { queries } = ProviderAccountUsageDaySummaryBatchReadV1Schema.parse(request.body);
  return new Response(queries.flatMap(frames).map(frame => `${JSON.stringify(frame)}\n`).join(''), {
    headers: { 'Content-Type': 'application/x-ndjson' },
  });
}

it('loads exact PlanFit history only while existing plan details are expanded', async () => {
  const { buildProviderAccountUsageDaySummaryV1 } = await import('@happier-dev/protocol/connect/providerAccountUsageDaySummary');
  const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
  const day = 86_400_000, now = Date.now(), today = Math.floor(now / day) * day;
  const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'plan-drill' };
  const source = { bindingKind: 'account' as const, ref };
  const recordKey = { providerId: 'codex', accountSubjectId: ref.accountId, subjectKind: 'account', quotaScope: 'account' } as const;
  const record = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordKey, recordId: buildProviderAccountUsageRecordId(recordKey),
    providerId: 'codex', accountSubject: { kind: 'providerSubject', id: ref.accountId }, observedAtMs: now, fetchedAtMs: now,
    staleAfterMs: day, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
    subscription: { status: 'subscribed', renewal: 'on', observedAtMs: now, staleAfterMs: day,
      currentPeriodStartAtMs: today, currentPeriodEndAtMs: today + day,
      monetaryFacts: [{ kind: 'paid', amount: 20, currency: 'USD', period: { startAtMs: today, endAtMs: today + day },
        source: { kind: 'provider', id: 'plan-drill', version: '1' }, effectiveAtMs: today, asOfMs: now }] },
    meters: [{ meterId: 'daily', label: 'Daily', used: 35, limit: 100, utilizationPct: 35, resetsAt: today + day,
      windowDurationMs: day, unit: 'count', status: 'ok', details: {} }] });
  const summary = buildProviderAccountUsageDaySummaryV1({ recordId: record.recordId, dayStartAtMs: today, snapshots: [record] });
  const coverage = { observationCount: 1, frontier: { id: 'current', observedAtMs: now } };
  const row = { content: { t: 'plain' as const, v: record }, metadata: { fetchedAt: now, staleAfterMs: day, status: 'ok' as const }, sources: [source] };
  const resolution = { source, recordId: record.recordId, providerAccountId: ref.accountId, fetchedAt: now, staleAfterMs: day };
  let exactReads = 0;
  const rawRanges: { startAtMs: number; endAtMs: number }[] = [];
  const profile = AccountProfileSchema.parse({ id: 'account-a', connectedAccountsV4: [{ ref, status: 'connected', authenticationModeId: 'manual',
    revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false,
    configurationRevision: null, scopes: [] }] });
  home = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-plan-drill.test', accountId: 'account-a', profile }],
    route: request => {
      if (request.path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
      if (request.path === '/v1/account/encryption/currentness') return Response.json({ mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
      if (request.path === PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH) return serveAllowanceBatch(request, (query, index) => {
        if ('teamQuota' in query || 'quota' in query) throw new Error('Expected a Usage record batch item');
        const frames: ProviderAccountUsageDaySummaryBatchFrameV1[] = [];
        if ('source' in query) {
          frames.push({ index, kind: 'source', value: resolution });
          if (query.includeCurrent) frames.push({ index, kind: 'record', value: { status: 'resolved', body: row } });
        }
        if ('includeCoverage' in query && query.includeCoverage) frames.push({ index, kind: 'summary', value: { status: 'resolved',
          summaries: [{ dayStartAtMs: today, content: { t: 'plain', v: summary }, coverage }], missingDays: [] } });
        if ('projection' in query && query.projection) {
          exactReads++;
          frames.push({ index, kind: 'projection', value: { status: 'resolved', etag: null, body: { projection: null, complete: false } } });
        }
        return frames;
      });
      if (request.path.endsWith('/sources/resolve')) return Response.json(resolution);
      if (request.path.endsWith('/record')) return Response.json(row);
      if (request.path.endsWith('/day-summaries')) return Response.json({ summaries: [{ dayStartAtMs: today, payload: {
        v: 1, coverage, content: { t: 'plain', v: summary } } }], missingDays: [] });
      if (request.path.endsWith('/history')) {
        if (request.method === 'PUT') return Response.json({ success: true });
        const query = parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedProviderAccountUsageHistoryRequestV4Schema,
          request.url.searchParams.get('query'));
        if ('projection' in query) { exactReads++; return Response.json({ projection: null, complete: false }); }
        if (!('history' in query)) throw new Error('Unexpected witness demand');
        rawRanges.push(query.history.range);
        return Response.json({ entries: [{ id: 'current', observedAtMs: now, record: row }], nextCursor: null });
      }
      if (request.path === PENDING_RESET_STARTS_READ_BATCH_PATH) return Response.json({ entries: [] });
      return undefined;
    } });
  const serverId = home.homes.a!.id;
  publishAppliedActiveServerSnapshot({ serverId, serverUrl: home.homes.a!.serverUrl, generation: 0 });
  const { TokenStorage } = await import('@/auth/storage/tokenStorage');
  const credentials = (await TokenStorage.getCredentialsForServerUrl(home.homes.a!.serverUrl))!;
  storage.setState({ profileScope: { serverId, accountId: 'account-a' }, profile });
  await getServerFeaturesSnapshot({ serverId, force: true });
  const view = (relative: 'year' | 'all') => <InjectedAuthProvider credentials={credentials}>
    <UsageWidgetBody id="usage_plan_fit" input={{ period: { relative } }} serverId={serverId} testID="fit-drill" />
  </InjectedAuthProvider>;
  const screen = await renderScreen(view('year'), { wrapper: await createMountedCurrentUiContextWrapper() });
  await expect.poll(() => screen.getTextContent()).toContain('$20');
  expect(screen.findHostByTestId('fit-drill.plan.plan-drill.details-header')).not.toBeNull();
  expect.soft(exactReads, 'default Plans Year must not acquire exact selected history').toBe(0);
  expect(rawRanges.every(range => range.startAtMs >= today)).toBe(true);
  await screen.pressByTestIdAsync('fit-drill.plan.plan-drill.details-header');
  await expect.poll(() => exactReads, { message: 'existing Details action acquires exact history' }).toBeGreaterThan(0);
  await screen.pressByTestIdAsync('fit-drill.plan.plan-drill.details-header');
  const before = exactReads;
  await screen.update(view('all'));
  await flushHookEffects({ cycles: 30 });
  expect(exactReads, 'collapsed Details must leave default Plans All bounded').toBe(before);
});
beforeEach(() => {
  previousSnapshot = getAppliedActiveServerSnapshot();
  previousAvailable = isAppliedActiveServerRuntimeAvailable();
  previousProfile = storage.getState().profile;
  previousScope = storage.getState().profileScope;
  publishAppliedActiveServerSnapshot({ serverId: 'home', serverUrl: 'https://capacity.test', generation: 0 }, true);
  storage.setState({ profileScope: { serverId: 'home', accountId: 'capacity-account' },
    profile: AccountProfileSchema.parse({ id: 'capacity-account', connectedAccountGroupsV4: ['first', 'second', 'duo', 'one'].map(groupId =>
      QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, groupId },
        displayName: groupId, incarnation: `${groupId}:1`, policy: { strategy: 'priority' }, generation: 1, runtimeStateRevision: 1,
        state: {}, members: [], activeConnectedAccountId: null, createdAt: 1, updatedAt: 1 })) }) });
});

it('keeps standalone All Capacity independent of accounting across unrelated Account and current-record wakes', async () => {
  const previousMachines = storage.getState().machines;
  const scope = { period: { relative: 'all' }, agents: [], machines: [], projects: [], sources: [], session: null, costBasis: 'auto' } as const;
  const now = Date.now() - 2_000;
  const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'capacity' };
  const source = { bindingKind: 'account' as const, ref };
  const recordKey = { providerId: 'codex', accountSubjectId: ref.accountId, subjectKind: 'account', quotaScope: 'account' } as const;
  let record = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
    providerId: 'codex', accountSubject: { kind: 'providerSubject', id: ref.accountId }, observedAtMs: now, fetchedAtMs: now,
    staleAfterMs: 600_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
    meters: [{ meterId: 'weekly', label: 'Weekly', usedPct: 40, utilizationPct: 40, used: null, limit: null,
      unit: 'count', status: 'ok', resetsAt: now + 86_400_000, windowDurationMs: 7 * 86_400_000 }] });
  let projection: ReturnType<typeof ProviderAccountUsagePageProjectionWriteV1Schema.parse> | null = null;
  let currentRead = createDeferred<void>();
  let holdCurrentRead = false;
  const historyRead = createDeferred<void>();
  let holdHistoryRead = false;
  const readResolution = () => ({ source, recordId: record.recordId, providerAccountId: ref.accountId,
    fetchedAt: record.fetchedAtMs, staleAfterMs: record.staleAfterMs });
  const readRecord = () => ({ content: { t: 'plain' as const, v: record }, sources: [source],
    metadata: { fetchedAt: record.fetchedAtMs, staleAfterMs: record.staleAfterMs, status: 'ok' as const } });
  const profile = AccountProfileSchema.parse({ id: 'account-a', connectedAccountsV4: [{ ref, status: 'connected', authenticationModeId: 'manual',
    revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false,
    configurationRevision: null, scopes: [] }] });
  home = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-capacity-demand.test', accountId: 'account-a', profile }],
    route: async request => {
      if (request.path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
      if (request.path === '/v1/account/encryption/currentness') return Response.json({ mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
      if (request.path === PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH) {
        if (holdCurrentRead) await currentRead.promise;
        return serveAllowanceBatch(request, (query, index) => {
          if ('teamQuota' in query || 'quota' in query) throw new Error('Expected a Usage record batch item');
          const frames: ProviderAccountUsageDaySummaryBatchFrameV1[] = [];
          if ('source' in query) {
            frames.push({ index, kind: 'source', value: readResolution() });
            if (query.includeCurrent) frames.push({ index, kind: 'record', value: { status: 'resolved', body: readRecord() } });
          }
          if ('includeCoverage' in query && query.includeCoverage) frames.push({ index, kind: 'summary', value: { status: 'resolved', summaries: [], missingDays: [] } });
          if ('projection' in query && query.projection) frames.push({ index, kind: 'projection', value: { status: 'resolved', etag: null,
            body: { projection, complete: projection !== null } } });
          return frames;
        });
      }
      if (request.path === '/v4/connect/qualified/provider-account-usage/sources/resolve') return Response.json(readResolution());
      if (request.path === '/v4/connect/qualified/provider-account-usage/record') {
        if (holdCurrentRead) await currentRead.promise;
        return Response.json(readRecord());
      }
      if (request.path === PENDING_RESET_STARTS_READ_BATCH_PATH) return Response.json({ entries: [{ sessionId: 'session', localId: 'held',
        reset: { source, recordId: record.recordId, meterId: 'weekly', witness: { id: 'accepted', observedAtMs: record.fetchedAtMs } },
        authorityCurrent: true }] });
      if (request.path === '/v4/connect/qualified/provider-account-usage/history') {
        if (request.method === 'HEAD') return new Response(null, { status: 405 });
        if (request.method === 'PUT') { projection = ProviderAccountUsagePageProjectionWriteV1Schema.parse(request.body); return Response.json({ success: true }); }
        if (holdHistoryRead) await historyRead.promise;
        const query = parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedProviderAccountUsageHistoryRequestV4Schema,
          request.url.searchParams.get('query'));
        return Response.json('projection' in query ? { projection, complete: projection !== null } : {
          entries: [{ id: 'accepted', observedAtMs: record.fetchedAtMs, record: { content: { t: 'plain', v: record },
            metadata: { fetchedAt: record.fetchedAtMs, staleAfterMs: 600_000, status: 'ok' }, sources: [source] } }], nextCursor: null });
      }
      return undefined;
    } });
  publishAppliedActiveServerSnapshot({ serverId: home.homes.a!.id, serverUrl: home.homes.a!.serverUrl, generation: 0 });
  const { TokenStorage } = await import('@/auth/storage/tokenStorage');
  const credentials = (await TokenStorage.getCredentialsForServerUrl(home.homes.a!.serverUrl))!;
  storage.setState({ profileScope: { serverId: home.homes.a!.id, accountId: 'account-a' },
    profile });
  await getServerFeaturesSnapshot({ serverId: home.homes.a!.id, force: true });
  // Transparent observers: the production projector and price logic remain real.
  const aggregate = vi.spyOn(pageAggregation, 'resolveUsagePageAggregation');
  const reprice = vi.spyOn(usageCost, 'repriceUsageAnalyticsResponse');
  const seen: UsageWidgetBodyModel[] = [];
  let resetModel: UsageWidgetBodyModel | undefined;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const accountLifetime = captureActiveServerAccountScopeLifetime();
  const { default: AgentInputResetStartPicker } = await import('@/components/sessions/agentInput/components/AgentInputResetStartPicker');
  function ResetProbe() {
    resetModel = useUsageWidgetModel({ session: 'session' }, 'usage_resets').model;
    return null;
  }
  function Capacity(props: Readonly<{ reset: boolean }>) {
    const { model, query } = useUsageWidgetModel({ ...scope, metric: 'tokens', breakdown: [] }, 'usage_capacity');
    seen.push(model);
    return <>{query && model.slice ? <UsageCapacityWidget id="usage_capacity" model={model} slice={model.slice} query={query}
      serverId={home!.homes.a!.id} testID="capacity" /> : null}{props.reset ? <>
        <AgentInputResetStartPicker sessionId="session" accountLifetime={accountLifetime} onSelect={() => {}} /><ResetProbe />
      </> : null}</>;
  }
  const view = (reset: boolean) => <InjectedAuthProvider credentials={credentials}><Capacity reset={reset} /></InjectedAuthProvider>;
  const screen = await renderScreen(view(false));
  try {
    await expect.poll(() => seen.at(-1)?.slice?.quota?.[0]?.current?.meters[0]?.usedPct).toBe(40);
    await expect.poll(() => seen.at(-1)?.slice?.pending).toBe(false);
    const first = seen.at(-1)!.slice!;
    expect(first.accounting).toBeUndefined();
    expect(first.quota?.[0]?.current?.meters[0]?.usedPct).toBe(40);
    expect(screen.findHostByTestId('capacity.cell.capacity')).not.toBeNull();
    expect(screen.getTextContent()).toContain('60%');
    expect(home.requests.filter(request => request.path.startsWith('/v4/connect/qualified/provider-account-usage/history'))
      .map(request => [request.method, request.path])).toEqual([]);
    expect(home.requests.filter(request => request.path === PENDING_RESET_STARTS_READ_BATCH_PATH)).toEqual([]);
    expect(first.quota?.[0]?.pageFacts).toBeUndefined();
    expect(first.quota?.[0]?.history).toBeUndefined();
    await expect.poll(() => seen.at(-1)?.pending).toBe(false);
    const quotaReadsBeforeHydration = home.requests.filter(request => request.path.startsWith('/v4/connect/qualified/provider-account-usage/')).length;
    for (let index = 0; index < 6; index++) {
      const machine = createMachineFixture({ id: 'unrelated-hydrating-machine', activeAt: now });
      const hydrated = { ...machine, metadata: { ...machine.metadata!, host: `hydrated-${index}.test`, displayName: `Hydrated ${index}` } };
      await act(async () => {
        storage.setState({ machines: { ...previousMachines, [machine.id]: hydrated } });
        await flushHookEffects({ cycles: 5 });
      });
      await expect.poll(() => seen.at(-1)?.pending).toBe(false);
    }
    expect(home.requests.filter(request => request.path.startsWith('/v4/connect/qualified/provider-account-usage/')))
      .toHaveLength(quotaReadsBeforeHydration);
    for (let index = 0; index < 6; index++) {
      await act(async () => {
        storage.setState(state => ({ profile: { ...state.profile, connectedAccountsV4: state.profile.connectedAccountsV4.map(account => ({
          ...account, lastUsedAt: now + index,
        })) } }));
        await flushHookEffects({ cycles: 5 });
      });
      await expect.poll(() => seen.at(-1)?.pending).toBe(false);
    }
    expect(home.requests.filter(request => request.path.startsWith('/v4/connect/qualified/provider-account-usage/')))
      .toHaveLength(quotaReadsBeforeHydration);
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1 } = await import('@happier-dev/protocol/changes');
    for (let index = 0; index < 8; index++) {
      await act(async () => {
        storage.setState(state => ({ profile: { ...state.profile } }));
        publishHomeAccountChange(home!.homes.a!.id, [`unrelated-${index}`], { changeKinds: ['session'], usageQueryAffects: false });
        record = { ...record, fetchedAtMs: now + index + 1, observedAtMs: now + index + 1,
          meters: record.meters.map(meter => ({ ...meter, usedPct: 41 + index, utilizationPct: 41 + index })) };
        publishHomeAccountChange(home!.homes.a!.id, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], { usageQueryAffects: true });
        await flushHookEffects({ cycles: 5 });
      });
      await expect.poll(async () => { await flushHookEffects({ cycles: 2 });
        return seen.at(-1)!.slice!.quota?.[0]?.current?.meters[0]?.usedPct; }).toBe(41 + index);
    }
    await flushHookEffects({ cycles: 10 });
    expect(home.requests.filter(request => request.path === '/v2/usage/query')).toHaveLength(0);
    expect(aggregate).toHaveBeenCalledTimes(0);
    expect(reprice).toHaveBeenCalledTimes(0);
    expect(seen.at(-1)!.slice!.quota?.[0]?.current?.meters[0]?.usedPct).toBe(48);
    expect(home.requests.filter(request => request.path.startsWith('/v4/connect/qualified/provider-account-usage/history'))
      .map(request => [request.method, request.path])).toEqual([]);
    const refreshedAt = record.fetchedAtMs + 1000;
    const readsBeforeObservation = home.requests.length;
    record = { ...record, fetchedAtMs: refreshedAt, observedAtMs: refreshedAt };
    await act(async () => {
      publishHomeAccountChange(home!.homes.a!.id, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], {
        changeKinds: ['account'], providerAccountUsageRecordIds: [record.recordId],
      });
    });
    await expect.poll(() => seen.at(-1)?.slice?.quota?.[0]?.current?.fetchedAtMs,
      { message: 'Plans and Overview share the Capacity observation' }).toBe(refreshedAt);
    expect(home.requests.slice(readsBeforeObservation).map(request => [request.method, request.path]))
      .toEqual([['GET', '/v4/connect/qualified/provider-account-usage/record']]);
    expect(seen.at(-1)?.slice?.quota?.[0]?.current?.meters[0]?.usedPct).toBe(48);
    // Source facts can settle before their Resource finishes publishing bytes.
    // Begin the held refresh only after the canonical read itself is idle.
    await expect.poll(() => seen.at(-1)?.pending).toBe(false);
    holdCurrentRead = true;
    let refreshing: ReturnType<UsageWidgetBodyModel['refresh']> | undefined;
    await act(async () => { refreshing = seen.at(-1)!.refresh(); await flushHookEffects({ cycles: 5 }); });
    try {
      await expect.poll(() => seen.at(-1)!.refreshing).toBe(true);
      expect(seen.at(-1)!.slice!.quota?.[0]?.current?.meters[0]?.usedPct).toBe(48);
      holdHistoryRead = true;
      await screen.update(view(true));
      await expect.poll(() => resetModel?.pending).toBe(true);
      currentRead.resolve();
      await refreshing;
      await expect.poll(() => home!.requests.some(request => request.path === PENDING_RESET_STARTS_READ_BATCH_PATH)).toBe(true);
      expect(resetModel?.pending).toBe(true);
      expect(resetModel?.slice?.quota?.[0]?.pageFacts).toBeUndefined();
      historyRead.resolve();
      await expect.poll(() => resetModel?.pending).toBe(false);
      expect(resetModel?.slice?.quota?.[0]?.pageFacts?.resetWitness?.id).toBe('accepted');
      expect(resetModel?.slice?.quota?.[0]?.waitingWork).toMatchObject({ status: 'available', entries: [{ localId: 'held' }] });
      expect(screen.findHostByTestId(`agent-input-reset-start-option.${ref.service.pluginId}/${ref.service.localId}:${ref.accountId}:weekly`)).not.toBeNull();
      const historyCalls = home.requests.filter(request => request.path.startsWith('/v4/connect/qualified/provider-account-usage/history')).length;
      const pendingCalls = home.requests.filter(request => request.path === PENDING_RESET_STARTS_READ_BATCH_PATH).length;
      const fullQuery = resetModel!.requestedQuery!.query;
      await screen.update(view(false));
      record = { ...record, fetchedAtMs: now + 100, observedAtMs: now + 100,
        meters: record.meters.map(meter => ({ ...meter, usedPct: 50, utilizationPct: 50 })) };
      await act(async () => { await seen.at(-1)!.refresh(); });
      expect(seen.at(-1)!.slice!.quota?.[0]?.current?.meters[0]?.usedPct).toBe(50);
      expect(screen.getTextContent()).toContain('50%');
      expect(seen.at(-1)!.slice!.quota?.[0]?.pageFacts).toBeUndefined();
      expect(home.requests.filter(request => request.path.startsWith('/v4/connect/qualified/provider-account-usage/history'))).toHaveLength(historyCalls);
      expect(home.requests.filter(request => request.path === PENDING_RESET_STARTS_READ_BATCH_PATH)).toHaveLength(pendingCalls);
      console.info('S4 Usage fixture demand', JSON.stringify({ currentOnlyHistoryReads: 0, currentOnlyPendingReads: 0,
        explicitResetHistoryRequests: historyCalls, explicitResetPendingReads: pendingCalls,
        historyRequestsAfterClosingDetail: historyCalls, pendingReadsAfterClosingDetail: pendingCalls }));
      // A different detailed range can show the current allowance while its
      // own history and Pending work are still being read.
      currentRead = createDeferred<void>();
      const context = captureUiUsageQueryAccountContext(credentials)!;
      const detail = getUsageQueryResourceStore(context).getEntry({ hostRead: 'usage.query', input: projectNativeJsonValueForTransport({
        queries: [normalizeUsageQuery({ ...fullQuery, period: { startMs: 0, endMs: now + 200 } })],
      }) });
      const reading = detail.refresh();
      const release = detail.subscribe(() => {}, false);
      try {
        const quota = () => {
          const value = detail.getSnapshot().value;
          return value && decodeUsageQueryResource(value).results[0]?.quota?.[0];
        };
        await expect.poll(() => quota()?.current?.meters[0]?.usedPct).toBe(50);
        expect(quota()?.pageFacts).toBeUndefined();
        expect(quota()?.waitingWork.status).toBe('unavailable');
        expect(detail.getSnapshot().pending).not.toBe('idle');
        await act(async () => {
          storage.setState({ profileScope: null });
          retireActiveServerAccountScopeLifetime();
          currentRead.resolve();
          await reading;
        });
        await screen.update(view(false));
        expect(seen.at(-1)?.slice).toBeNull();
      } finally { currentRead.resolve(); await reading; release(); }
    } finally { currentRead.resolve(); historyRead.resolve(); await refreshing; }
  } finally { currentRead.resolve(); historyRead.resolve(); await screen.unmount(); storage.setState({ machines: previousMachines }); }
});
afterEach(async () => {
  standardCleanup();
  retireActiveServerAccountScopeLifetime();
  invalidateUsageQueryResources();
  await home?.dispose();
  home = undefined;
  vi.restoreAllMocks();
  storage.setState({ profile: previousProfile, profileScope: previousScope });
  publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailable);
});

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

it('renders every overlapping pool membership without duplicating standalone Account facts', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const quota = ['work', 'personal', 'standalone'].map(accountId => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: Date.now(), fetchedAtMs: Date.now(), staleAfterMs: 60_000,
        source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [], planLabel: null },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  });
  const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: quota },
    pools: [{ query, value: [
      { group: { service, groupId: 'first' }, memberAccountIds: ['work', 'personal'], activeAccountId: 'work', selection: { status: 'pending' } },
      { group: { service, groupId: 'second' }, memberAccountIds: ['work', 'personal'], activeAccountId: null, selection: { status: 'pending' } },
    ] }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  const model = { requestedQuery: null, shownQuery: null, slice, pending: false, error: null,
    freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} } satisfies UsageWidgetBodyModel;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const renderSlice = (next: typeof slice) => <InjectedAuthProvider credentials={null}>
    <WidgetPresentationProvider value={{ size: 'large', footprint: { columns: 2, columnSpan: 2, rowSpan: 2, width: 'full', height: 'regular' },
      geometry: { width: 1180, height: 640 } }}>
      <UsageCapacityWidget id="usage_capacity" model={model} slice={next} query={query} serverId="home" testID="capacity" />
    </WidgetPresentationProvider>
  </InjectedAuthProvider>;
  const screen = await renderScreen(renderSlice(slice));
  expect(screen.findAllHostsByTestId('capacity.cell.work')).toHaveLength(2);
  expect(screen.findAllHostsByTestId('capacity.cell.personal')).toHaveLength(2);
  expect(screen.findAllHostsByTestId('capacity.cell.standalone')).toHaveLength(1);
  await screen.update(renderSlice({ ...slice, pools: slice.pools!.map(pool => ({ ...pool,
    selection: { status: 'error', machineId: 'machine', errorCode: 'MACHINE_RPC_TIMEOUT' },
  })) }));
  expect(screen.findHostByTestId('capacity.usedFirst.cause')).not.toBeNull();
  expect(screen.getTextContent()).toContain(t('usage.board.plans.usedFirstReadFailed'));
  const recovered = { ...slice, pools: slice.pools!.map(pool => {
    const candidates = pool.memberAccountIds.map(profileId => ({ profileId, priority: 1, createdAtMs: 1, enabled: true, leastLimitedScore: null }));
    return { ...pool, selection: { status: 'available' as const, machineId: 'machine', asOfMs: 200,
      value: ConnectedServicePoolSelectionGetResponseV1Schema.parse({ group: pool.group, observedAtMs: 200,
        selection: { selected: candidates[0], reason: 'selected', excluded: [], decisionTrace: {
          activeProfileId: candidates[0]!.profileId, reason: 'selected', strategy: 'priority', selectionBasis: 'active_stickiness',
          sticky: true, orderedEligibleCandidates: candidates, candidates: [],
        } } }),
    } };
  }) };
  const [firstPool, secondPool] = recovered.pools;
  expect(firstPool).toBeDefined();
  expect(secondPool).toBeDefined();
  const secondSelection = (selection: NonNullable<typeof slice.pools>[number]['selection']) =>
      renderSlice({ ...slice, pools: [firstPool!, { ...secondPool!, selection }] });
  await screen.update(secondSelection({ status: 'pending', machineId: 'machine' }));
  // The pool's head opens Why; its order is the cells' badges, never a second list (82C B5).
  expect(screen.findHostByTestId('capacity.usedFirst.first.why')).not.toBeNull();
  expect(screen.getTextContent()).toContain(t('usage.board.plans.hintLoading'));
  await screen.update(secondSelection({ status: 'not_loaded' }));
  expect(screen.getTextContent()).not.toContain(t('usage.board.plans.hintLoading'));
  expect(screen.getTextContent()).toContain(t('usage.board.page.notReadTitle'));
  await screen.update(secondSelection({ status: 'unsupported', machineId: 'machine', errorCode: 'unsupported' }));
  expect(screen.getTextContent()).toContain(t('usage.board.plans.usedFirstUnsupported'));
  expect(screen.getTextContent()).not.toContain(t('usage.board.plans.hintLoading'));
  await screen.update(renderSlice(recovered));
  expect(screen.findHostByTestId('capacity.usedFirst.cause')).toBeNull();
  expect(screen.getTextContent()).not.toContain(t('usage.board.plans.usedFirstReadFailed'));
  expect(screen.findAllHostsByTestId('capacity.cell.work')).toHaveLength(2);
  expect(screen.findHostByTestId('capacity.usedFirst.second.why')).not.toBeNull();
});

it('keeps each pool in tiles at a desktop width with eleven accounts, frames a pool of one beside another pool, and says a percent-only reading as "left" (r226 #63)', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const now = Date.now();
  const pooledIds = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
  const outsideIds = ['o1', 'o2', 'o3', 'o4'];
  const quota = [...pooledIds, 'solo', ...outsideIds].map(accountId => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: now, fetchedAtMs: now, staleAfterMs: 60_000,
        source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: null, accountLabel: `Account ${accountId}`,
        // A percentage and a reset, no absolute used or limit (Muse on r226).
        meters: [{ meterId: 'weekly', label: 'Weekly', usedPct: 8, utilizationPct: 8, used: null, limit: null,
          unit: 'count', status: 'ok', resetsAt: now + 86_400_000, resetAtMs: now + 86_400_000, windowDurationMs: 7 * 86_400_000 }] },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  });
  const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: quota },
    pools: [{ query, value: [
      { group: { service, groupId: 'duo' }, memberAccountIds: pooledIds, activeAccountId: 'a1', selection: { status: 'pending' } },
      { group: { service, groupId: 'one' }, memberAccountIds: ['solo'], activeAccountId: 'solo', selection: { status: 'pending' } },
    ] }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  const model = { requestedQuery: null, shownQuery: null, slice, pending: false, error: null,
    freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} } satisfies UsageWidgetBodyModel;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const view = (width: number) => <InjectedAuthProvider credentials={null}>
    <WidgetPresentationProvider value={{ size: 'large', footprint: { columns: 2, columnSpan: 2, rowSpan: 2, width: 'full', height: 'regular' },
      geometry: { width, height: 640 } }}>
      <UsageCapacityWidget id="usage_capacity" model={model} slice={slice} query={query} serverId="home" testID="capacity" />
    </WidgetPresentationProvider>
  </InjectedAuthProvider>;
  // 994 px / 11 accounts < one cell, but each run's own cells fit: the pools keep their tiles.
  const screen = await renderScreen(view(994));
  expect.soft(screen.findHostByTestId('capacity.accounts')).toBeNull();
  expect.soft(screen.findHostByTestId('capacity.pool.duo')).not.toBeNull();
  // Beside a framed pool, a pool of one is framed and named like it, never a loose cell between two outlines.
  expect.soft(screen.findHostByTestId('capacity.pool.one')).not.toBeNull();
  expect.soft(screen.findHostByTestId('capacity.pool.one.label')).not.toBeNull();
  expect.soft(screen.findHostByTestId('capacity.pool.outside.label')).not.toBeNull();
  const leftText = t('usage.board.plans.cellLeft', { percent: '92%' });
  const cellText = (accountId: string) => {
    const cell = screen.findHostByTestId(`capacity.cell.${accountId}`);
    return cell ? visibleCapacityText(cell) : '';
  };
  // A percent-only reading prints what its label says: "92% left", never a bare "92%".
  expect.soft(cellText('o1')).toContain(leftText);
  expect.soft(screen.findHostByTestId('capacity.cell.o1')?.props.accessibilityLabel).toContain(leftText);
  expect.soft(screen.findHostByTestId('capacity.cell.o1')?.props.accessibilityLabel).not.toContain(`${leftText} left`);
  // A phone lists every account a row each, as accepted; the row says "left" too.
  await screen.update(view(358));
  expect.soft(screen.findHostByTestId('capacity.accounts')).not.toBeNull();
  expect.soft(cellText('solo')).toContain(leftText);
});

it('outlines a pool of two or more members, and a pool of one beside it', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const quota = ['work', 'personal', 'solo'].map(accountId => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: Date.now(), fetchedAtMs: Date.now(), staleAfterMs: 60_000,
        source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [], planLabel: null },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  });
  const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: quota },
    pools: [{ query, value: [
      { group: { service, groupId: 'duo' }, memberAccountIds: ['work', 'personal'], activeAccountId: 'work', selection: { status: 'pending' } },
      { group: { service, groupId: 'one' }, memberAccountIds: ['solo'], activeAccountId: 'solo', selection: { status: 'pending' } },
    ] }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  const model = { requestedQuery: null, shownQuery: null, slice, pending: false, error: null,
    freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} } satisfies UsageWidgetBodyModel;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <UsageCapacityWidget id="usage_capacity" model={model} slice={slice} query={query} serverId="home" testID="capacity" />
  </InjectedAuthProvider>);
  expect(screen.findHostByTestId('capacity.pool.duo')).not.toBeNull();
  // Beside an outlined pool a pool of one is outlined and named too (r226 #63).
  expect(screen.findHostByTestId('capacity.pool.one')).not.toBeNull();
  expect(screen.findHostByTestId('capacity.cell.solo')).not.toBeNull();
  // Each cell is an item of the meter list it sits in (axe aria-required-children on the list).
  expect(screen.findHostByTestId('capacity.cell.solo')?.props.role).toBe('listitem');
  // The outline is named: a framed set of cells says which pool it is.
  expect(screen.findHostByTestId('capacity.pool.duo.label')).not.toBeNull();
  // At full width (Plans) the pool order follows the meters; beside other widgets the meters are said once.
  expect(screen.findHostByTestId('capacity.usedFirst')).not.toBeNull();
  await screen.update(<InjectedAuthProvider credentials={null}>
    <WidgetPresentationProvider value={{ size: 'medium', footprint: { columns: 2, columnSpan: 2, rowSpan: 1, width: 'full', height: 'regular' }, geometry: { width: 900, height: 240 } }}>
      <UsageCapacityWidget id="usage_capacity" model={model} slice={slice} query={query} serverId="home" testID="capacity" />
    </WidgetPresentationProvider>
  </InjectedAuthProvider>);
  expect(screen.findHostByTestId('capacity.usedFirst')).toBeNull();
});

it('keeps each reset and renewal as an exact point when the shared plot cannot fit', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const now = Date.now();
  const recordKey = { providerId: 'anthropic', accountSubjectId: 'work', subjectKind: 'account', quotaScope: 'account' } as const;
  const read = ConnectedServiceQuotaGetResultV1Schema.parse({
    source: { ref: { service, accountId: 'work' }, bindingKind: 'account' },
    current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
      providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: 'work' },
      observedAtMs: now, fetchedAtMs: now, staleAfterMs: 60_000,
      source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: 'Max',
      subscription: { status: 'subscribed', observedAtMs: now, staleAfterMs: 60_000, renewal: 'on', currentPeriodEndAtMs: now + 86_400_000 },
      meters: ['Weekly', 'Monthly'].map((label, index) => ({ meterId: label, label, used: null, limit: null,
        usedPct: 40, utilizationPct: 40, unit: 'count', status: 'ok', resetAtMs: now + (index + 1) * 3_600_000,
        resetsAt: now + (index + 1) * 3_600_000 })) },
    pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
  });
  const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: [read] } }, bundledUsageModelPriceCatalog).results[0]!;
  const model = { requestedQuery: null, shownQuery: null, slice, pending: false, error: null,
    freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} } satisfies UsageWidgetBodyModel;
  const { UsageResetPlannerWidget } = await import('./UsageResetPlannerWidget');
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <WidgetPresentationProvider value={{ size: 'small', footprint: { columns: 2, columnSpan: 1, rowSpan: 1, width: 'half', height: 'compact' }, geometry: { width: 320, height: 96 } }}>
      <UsageResetPlannerWidget id="usage_resets" model={model} slice={slice} query={query} serverId="home" testID="reset" />
    </WidgetPresentationProvider>
  </InjectedAuthProvider>);
  expect(screen.findByTestId('reset.timeline-plot')).toBeNull();
  expect(screen.findByType(IntervalTimeline).props.intervals).toMatchObject([
    { kind: 'point', start: now + 3_600_000, end: now + 3_600_000 },
    { kind: 'point', start: now + 2 * 3_600_000, end: now + 2 * 3_600_000 },
    { kind: 'point', start: now + 86_400_000, end: now + 86_400_000 },
  ]);
  const rows = [0, 1, 2].map(index => screen.findHostByTestId(`reset.timeline-values-row-${index}`));
  expect(rows.every(Boolean)).toBe(true);
  expect(rows.every(row => !row!.props.accessibilityLabel.includes('End:'))).toBe(true);
  expect(screen.getTextContent()).toContain('Weekly');
  expect(screen.getTextContent()).toContain('Monthly');
});

it('splits each Resets lane of same-named accounts into the shared name and the number that tells them apart (r226 #64)', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const now = Date.now();
  const quota = ['m1', 'm2', 'm3'].map((accountId, index) => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: now, fetchedAtMs: now, staleAfterMs: 60_000, source: 'providerHttp', confidence: 'confirmed',
        state: 'loaded_data', planLabel: null, accountLabel: 'a-very-long-shared-address@example.com',
        meters: [{ meterId: 'weekly', label: 'Weekly', usedPct: 8, utilizationPct: 8, used: null, limit: null, unit: 'count', status: 'ok',
          resetsAt: now + (index + 1) * 3_600_000, resetAtMs: now + (index + 1) * 3_600_000, windowDurationMs: 7 * 86_400_000 }] },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  });
  const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: quota } }, bundledUsageModelPriceCatalog).results[0]!;
  const { UsageResetPlannerWidget } = await import('./UsageResetPlannerWidget');
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <WidgetPresentationProvider value={{ size: 'large', footprint: { columns: 2, columnSpan: 2, rowSpan: 2, width: 'full', height: 'regular' },
      geometry: { width: 994, height: 480 } }}>
      <UsageResetPlannerWidget id="usage_resets" model={{ refresh: async () => {} }} slice={slice} query={query} serverId="home" testID="reset" />
    </WidgetPresentationProvider>
  </InjectedAuthProvider>);
  const intervals = screen.findByType(IntervalTimeline).props.intervals as readonly Readonly<{ lane?: string; laneTitle?: string; laneDetail?: string }>[];
  // Three distinct lanes; each says the shared name on its title line and the number on its own line, so truncating
  // the long name never cuts the one fact that tells the three apart.
  expect.soft(new Set(intervals.map(interval => interval.lane)).size).toBe(3);
  expect.soft(intervals.map(interval => interval.laneTitle)).toEqual(Array(3).fill('a-very-long-shared-address@example.com'));
  expect.soft(new Set(intervals.map(interval => interval.laneDetail)).size).toBe(3);
  expect.soft(intervals.every(interval => /[123]/.test(interval.laneDetail ?? ''))).toBe(true);
});

it('names only pending accounts once in the held headline row, and drops it once nothing is pending', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const recordKey = { providerId: 'anthropic', accountSubjectId: 'work', subjectKind: 'account', quotaScope: 'account' } as const;
  const read = ConnectedServiceQuotaGetResultV1Schema.parse({
    source: { ref: { service, accountId: 'work' }, bindingKind: 'account' },
    current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
      providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: 'work' },
      observedAtMs: Date.now(), fetchedAtMs: Date.now(), staleAfterMs: 60_000,
      source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [], planLabel: null },
    pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
  });
  const settled = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: [read] } }, bundledUsageModelPriceCatalog).results[0]!;
  const pending = ['personal', 'shared'].map(accountId => ({ source: `quota:${createCanonicalJsonSigningInput({
    bindingKind: 'account', ref: { service, accountId },
  })}`, status: 'pending' as const }));
  const reading = { ...settled, sources: [...settled.sources, ...pending] };
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const render = (slice: typeof settled) => renderScreen(<InjectedAuthProvider credentials={null}>
    <UsageCapacityWidget id="usage_capacity" slice={slice} query={query} serverId="home" testID="capacity"
      model={{ refresh: async () => {} }} />
  </InjectedAuthProvider>);
  const screen = await render(reading);
  expect(screen.findByTestId('capacity.reading')).not.toBeNull();
  expect.soft(screen.getTextContent()).toContain(t('usage.board.plans.capacityReading', { count: 2 }));
  // The headline owns first-load progress; a second polite footer must stay quiet.
  expect.soft(screen.findAllByType(SurfaceFreshnessLine)).toHaveLength(0);
  // A never-read account in flight is said by that line, not drawn as a cell: on a cold load every account is in
  // flight, and drawing each as a dash cell grew the grid past its settled size (Plans #5: 838 → 400).
  expect(screen.findHostByTestId('capacity.cell.work')).not.toBeNull();
  expect(screen.findHostByTestId('capacity.cell.personal')).toBeNull();
  expect(screen.findHostByTestId('capacity.cell.shared')).toBeNull();
  expect((await render(settled)).findByTestId('capacity.reading')).toBeNull();
});

it.each([['loaded_data', true], ['loaded_empty', false], ['not_loaded', false]] as const)('says only an account that reported no allowance has none to show (%s, observed %s), never an unread placeholder (R5A-03)', async (state, observed) => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const recordKey = { providerId: 'anthropic', accountSubjectId: 'mail', subjectKind: 'account', quotaScope: 'account' } as const;
  const read = ConnectedServiceQuotaGetResultV1Schema.parse({
    source: { ref: { service, accountId: 'mail' }, bindingKind: 'account' },
    current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
      providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: 'mail' },
      observedAtMs: observed ? Date.now() : 0, fetchedAtMs: observed ? Date.now() : 0, staleAfterMs: 60_000,
      source: 'providerHttp', confidence: 'confirmed', state, meters: [], planLabel: null, accountLabel: 'Mail plan' },
    pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
  });
  const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: [read] } }, bundledUsageModelPriceCatalog).results[0]!;
  const model = { requestedQuery: null, shownQuery: null, slice, pending: false, error: null,
    freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} } satisfies UsageWidgetBodyModel;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <UsageCapacityWidget id="usage_capacity" model={model} slice={slice} query={query} serverId="home" testID="capacity" />
  </InjectedAuthProvider>);
  // An observed empty result keeps its segment and says so; a never-read placeholder is no segment at all,
  // only the one collapsed "not read yet" line (R1), never an epoch date or a silent dash.
  if (observed) {
    const cell = screen.findHostByTestId('capacity.cell.mail');
    expect(cell?.props.accessibilityLabel).toContain(t('usage.board.plans.cellNoAllowance'));
    expect(cell?.props.accessibilityLabel).not.toContain(t('usage.board.plans.cellUnknown'));
    // Standing in a figure's place the state reads as a sentence ("No allowance reported", C93-14), wrapping, not cut.
    const sentence = t('usage.board.plans.cellNoAllowance');
    expect(screen.getTextContent()).toContain(`${sentence.charAt(0).toLocaleUpperCase()}${sentence.slice(1)}`);
    expect(screen.findHostByTestId('capacity.unread')).toBeNull();
  } else {
    expect(screen.findHostByTestId('capacity.cell.mail')).toBeNull();
    expect(screen.getTextContent()).not.toContain(t('usage.board.plans.cellNoAllowance'));
    expect(screen.findByTestId('capacity.unread')).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('usage.board.plans.capacityNotRead', { count: 1 }));
    // The count at rest; the names one press away, so a long list never runs inside the hero (acceptance 11-22 #45).
    expect(screen.getTextContent()).not.toContain('Mail plan');
    expect(screen.findByTestId('capacity.unread-header')?.props.accessibilityLabel)
      .toContain(t('usage.board.plans.capacityNotRead', { count: 1 }));
    expect(screen.getTextContent()).not.toContain('1970');
    // A card on the Usage page says the same line: its header never stands over an empty body.
    const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
    const { UsageWidgetPageHeaderContext } = await import('./usageWidgetPageContext');
    const card = await renderScreen(<InjectedAuthProvider credentials={null}>
      <UsageWidgetPageHeaderContext.Provider value>
        <WidgetFrameBodyRowsContext.Provider value={4}>
          <UsageCapacityWidget id="usage_capacity" model={model} slice={slice} query={query} serverId="home" testID="card" />
        </WidgetFrameBodyRowsContext.Provider>
      </UsageWidgetPageHeaderContext.Provider>
    </InjectedAuthProvider>);
    expect(card.getTextContent()).toContain(t('usage.board.plans.capacityNotRead', { count: 1 }));
  }
});

it.each([null, 0, 10, 'full'] as const)('shows the reported spend allowance in the pool cell for cap %s', async (cap) => {
  // A full allowance is its bar and name: its figure is spoken, never drawn (82C B5); one below full draws it.
  const limit = cap === 'full' ? 10 : cap;
  const used = cap === 10 ? 4 : 0;
  const query = normalizeUsageQuery({});
  const service = { pluginId: 'happier.agent.grok', localId: 'grok' };
  const now = Date.now();
  const read = (accountId: string, meters: readonly unknown[]) => {
    const recordKey = { providerId: 'xai', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'group_member', groupId: 'billing' },
      current: { v: 1, recordKey, recordId: buildProviderAccountUsageRecordId(recordKey),
        providerId: 'xai', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: now, fetchedAtMs: now, staleAfterMs: 60_000, source: 'providerHttp',
        confidence: 'confirmed', state: 'loaded_data', meters, planLabel: null, accountLabel: accountId },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  };
  const spend = { meterId: 'on-demand', label: 'On-demand spend', unit: 'unknown', used, limit,
    remaining: limit === null ? limit : limit - used, utilizationPct: limit === 10 ? used * 10 : null,
    resetsAt: null, status: 'ok', limitScope: 'account' };
  const quota = [
    read('billing', limit === 0 ? [spend, { ...spend, meterId: 'included', label: 'Monthly included' }] : [spend]),
    read('second', [{ meterId: 'weekly', label: 'Weekly', unit: 'count', used: null, limit: null,
      utilizationPct: 20, resetsAt: null, status: 'ok' }]),
  ];
  const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: quota } }, bundledUsageModelPriceCatalog).results[0]!;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <UsageCapacityWidget id="usage_capacity" slice={slice} query={query} serverId="home" testID="capacity"
      model={{ refresh: async () => {} }} />
  </InjectedAuthProvider>);
  const cell = screen.findHostByTestId('capacity.cell.billing');
  const amount = limit === null ? `0 · ${t('usage.board.plans.cellNoAllowance')}` : limit === 0 ? t('settingsProvidersCollection.usage.amountNoAllowance')
    : t('settingsProvidersCollection.usage.amountLeftOfLimit', { amount: String(limit - used), limit: String(limit) });
  expect(cell?.props.accessibilityLabel).toContain(amount);
  if (cap === 0) {
    expect((cell?.props.accessibilityLabel as string).split(amount)).toHaveLength(2);
    expect(screen.getTextContent()).not.toContain('Monthly included');
    await screen.pressByTestIdAsync('capacity.values');
    expect(screen.getTextContent()).toContain('Monthly included');
  }
  if (cap === 'full') expect(screen.getTextContent()).not.toContain(amount);
  else expect(screen.getTextContent()).toContain(amount);
  if (cap === null) {
    await screen.unmount();
    const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
    for (const width of [390, 1180]) {
      const withEmpty = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available',
        value: [...quota, read('empty', [])] } }, bundledUsageModelPriceCatalog).results[0]!;
      const framed = await renderScreen(<InjectedAuthProvider credentials={null}>
        <WidgetPresentationProvider value={{ size: 'large', footprint: { columns: 2, columnSpan: 2, rowSpan: 2, width: 'full', height: 'regular' },
          geometry: { width, height: 600 } }}>
          <WidgetFrameBodyRowsContext.Provider value={5}>
            <UsageCapacityWidget id="usage_capacity" slice={withEmpty} query={query} serverId="home" testID="framed-spend"
              model={{ refresh: async () => {} }} />
          </WidgetFrameBodyRowsContext.Provider>
        </WidgetPresentationProvider>
      </InjectedAuthProvider>);
      expect.soft(framed.findHostByTestId('framed-spend.account.billing')?.props.accessibilityLabel).toContain(amount);
      expect.soft(framed.getTextContent()).toContain(amount);
      expect.soft(framed.findHostByTestId('framed-spend.account.empty')?.props.accessibilityLabel).toContain(t('usage.board.plans.cellUnknown'));
      await framed.unmount();
    }
  }
});

it.each([['medium', true, 520, false], ['tall', true, 520, false], ['full', true, 520, false], ['large', false, 520, false], ['large', false, 180, true]] as const)('draws one pooled bar with labels under its segments beside other widgets (%s), the per-account grid as a view of its own, and one row per account in a grid too narrow for its cells (native N2)', async (size, pooled, width, listed) => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const quota = [['work', 'loaded_data', 40], ['personal', 'loaded_data', 75], ['spare', 'not_loaded', null]].map(([accountId, state, usedPct]) => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId as string, subjectKind: 'account', quotaScope: 'account' } as const;
    const observed = state === 'loaded_data';
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: observed ? Date.now() : 0, fetchedAtMs: observed ? Date.now() : 0, staleAfterMs: 60_000,
        source: 'providerHttp', confidence: 'confirmed', state, planLabel: null,
        meters: usedPct === null ? [] : [{ meterId: 'weekly', label: 'Weekly', usedPct, utilizationPct: usedPct, used: null, limit: null,
          unit: 'count', status: 'ok', resetsAt: Date.now() + 86_400_000, resetAtMs: Date.now() + 86_400_000, windowDurationMs: 7 * 86_400_000 }] },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  });
  const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: quota } }, bundledUsageModelPriceCatalog).results[0]!;
  const model = { requestedQuery: null, shownQuery: null, slice, pending: false, error: null,
    freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} } satisfies UsageWidgetBodyModel;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <WidgetPresentationProvider value={{ size, footprint: { columns: 2, columnSpan: 1, rowSpan: 1, width: 'half', height: 'regular' },
      geometry: { width, height: 320 } }}>
      <UsageCapacityWidget id="usage_capacity" model={model} slice={slice} query={query} serverId="home" testID="capacity" />
    </WidgetPresentationProvider>
  </InjectedAuthProvider>);
  // Read accounts are segments; the never-read one is one quiet line, and the headline counts only reads.
  expect(screen.findHostByTestId('capacity.cell.work')).not.toBeNull();
  expect(screen.findHostByTestId('capacity.cell.personal')).not.toBeNull();
  expect(screen.findHostByTestId('capacity.cell.spare')).toBeNull();
  expect(screen.getTextContent()).toContain(t('usage.board.plans.capacityNotRead', { count: 1 }));
  expect(screen.getTextContent()).toContain(t('usage.board.plans.capacityAccounts', { count: 2 }));
  expect(screen.findHostByTestId('capacity.pooled') !== null).toBe(pooled);
  // A grid too narrow for its cells lists its accounts a row each.
  expect(screen.findHostByTestId('capacity.accounts') !== null).toBe(listed);
});

it('says Limits beside other widgets too narrow for a label per segment as the tightest account and one line, never a list beside the chart (R6 N12)', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const used = [10, 95, 20, 80, 30, 90, 40, 50];
  const quota = used.map((usedPct, index) => {
    const accountId = `acct${index}`;
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: Date.now(), fetchedAtMs: Date.now(), staleAfterMs: 60_000,
        source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: null,
        meters: [{ meterId: 'weekly', label: 'Weekly', usedPct, utilizationPct: usedPct, used: null, limit: null,
          unit: 'count', status: 'ok', resetsAt: Date.now() + 86_400_000, resetAtMs: Date.now() + 86_400_000, windowDurationMs: 7 * 86_400_000 }] },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  });
  const read = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: quota } }, bundledUsageModelPriceCatalog).results[0]!;
  // Two more accounts whose allowance could not be read: they are not "more" figures, and are said apart.
  const slice = { ...read, sources: [...read.sources, ...['unread1', 'unread2'].map(accountId => ({
    source: `quota:${createCanonicalJsonSigningInput({ bindingKind: 'account', ref: { service, accountId } })}`, status: 'error' as const }))] };
  const model = { requestedQuery: null, shownQuery: null, slice, pending: false, error: null,
    freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} } satisfies UsageWidgetBodyModel;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <WidgetPresentationProvider value={{ size: 'medium', footprint: { columns: 2, columnSpan: 1, rowSpan: 1, width: 'half', height: 'regular' },
      geometry: { width: 520, height: 320 } }}>
      <UsageCapacityWidget id="usage_capacity" model={model} slice={slice} query={query} serverId="home" testID="capacity" />
    </WidgetPresentationProvider>
  </InjectedAuthProvider>);
  // No selector pick: the tightest stands in with the anatomy the next account has (owner 11-11): its figure and meter,
  // the rest in one line. A three-row list with Show all made the right column ~240 px taller than Daily beside it.
  const text = screen.getTextContent();
  expect(screen.findHostByTestId('capacity.tightest')).not.toBeNull();
  expect(screen.findHostByTestId('capacity.nextMeter')).not.toBeNull();
  // One line under the figure (82D Limits): the reset, then the others, never a reset line and an others line.
  const line = String(screen.findHostByTestId('capacity.others')?.props.children);
  expect(line.startsWith(t('usage.board.plans.capacityResets', { time: '' }).trim().split(' ')[0]!)).toBe(true);
  expect(line.endsWith(`${t('usage.board.plans.limitsOthers', { count: 7, usedUp: 0 })} · ${t('usage.board.plans.limitsNotRead', { count: 2 })}`)).toBe(true);
  expect(text.split(t('usage.board.plans.capacityResets', { time: '' }).trim()).length - 1).toBe(1);
  expect(screen.findHostByTestId('capacity.pooled')).toBeNull();
  expect(screen.findHostByTestId('capacity.accounts')).toBeNull();
  expect(used.map((_, index) => `acct${index}`).filter(id => screen.findHostByTestId(`capacity.cell.${id}`) !== null)).toEqual([]);
});

it.each(['pending', 'not_loaded'] as const)('shows an observed headline with first-read progress (%s) and replaces it when a tighter account answers', async status => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const reads = ['roomy', 'tight'].map((accountId, index) => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: Date.now(), fetchedAtMs: Date.now(), staleAfterMs: 60_000,
        source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: null,
        meters: [{ meterId: 'week', label: 'Weekly', used: null, limit: null, usedPct: index ? 93 : 40,
          utilizationPct: index ? 93 : 40, unit: 'count', status: 'ok', resetsAt: null }] },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  });
  const settled = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: reads } }, bundledUsageModelPriceCatalog).results[0]!;
  const partial = { ...settled, quota: reads.slice(0, 1), sources: [...settled.sources, {
    source: `quota:${createCanonicalJsonSigningInput(reads[1]!.source)}`, status,
  }] };
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const body = (slice: typeof settled) => <InjectedAuthProvider credentials={null}>
    <UsageCapacityWidget id="usage_capacity" slice={slice} query={query} serverId="home" testID="capacity"
      model={{ refresh: async () => {} }} />
  </InjectedAuthProvider>;
  const screen = await renderScreen(body(partial));
  expect(screen.findHostByTestId('capacity.tightest')).not.toBeNull();
  expect(screen.getTextContent()).toContain('60%');
  if (status === 'pending') {
    expect(screen.findByTestId('capacity.reading')).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('usage.board.plans.capacityReading', { count: 1 }));
    expect(screen.findAllByType(SurfaceFreshnessLine)).toHaveLength(0);
  } else {
    // An unissued read is incomplete coverage, not an active "Reading 0 accounts".
    expect(screen.findByTestId('capacity.reading')).toBeNull();
    expect(screen.getTextContent()).not.toContain(t('usage.board.plans.capacityReading', { count: 0 }));
    expect(screen.getTextContent()).not.toContain(t('usage.board.plans.capacityAccounts', { count: 2 }));
    expect(screen.findAllByType(SurfaceFreshnessLine)).toHaveLength(1);
  }
  await screen.update(body(settled));
  expect(screen.findHostByTestId('capacity.tightest')).not.toBeNull();
  expect(screen.getTextContent()).toContain('7%');
  expect(screen.findByTestId('capacity.reading')).toBeNull();
});

// These checks count what is drawn, excluding the screen-reader-only hero reading.
function visibleCapacityText(node: ReactTestInstance): string {
  if (node.props.style === visuallyHiddenStyle) return '';
  return node.children.map(child => typeof child === 'string' ? child : visibleCapacityText(child)).join(' ');
}

it('says a lone account once: the headline names it, no cell repeats its figure, name or reset (Home 0% ×2)', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const now = Date.now();
  const read = (accountId: string, usedPct = 100, resetsAt: number | null = now + 86_400_000) => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: now, fetchedAtMs: now, staleAfterMs: 600_000,
        source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: null,
        meters: [{ meterId: 'weekly', label: 'Weekly', usedPct, utilizationPct: usedPct, used: null, limit: null,
          unit: 'count', status: 'ok', resetsAt, windowDurationMs: 7 * 86_400_000 }] },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  };
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const render = (accounts: readonly string[], usedPct = 100, resetsAt?: number | null) => {
    const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: accounts.map(id => read(id, usedPct, resetsAt)) } }, bundledUsageModelPriceCatalog).results[0]!;
    return renderScreen(<InjectedAuthProvider credentials={null}>
      <UsageCapacityWidget id="usage_capacity" slice={slice} query={query} serverId="home" testID="capacity"
        model={{ refresh: async () => {} }} />
    </InjectedAuthProvider>);
  };
  const lone = await render(['solo']);
  expect(lone.findHostByTestId('capacity.tightest')).not.toBeNull();
  // The headline says the figure and reset once; the cell keeps the bar and the account's name, with no figure.
  expect(visibleCapacityText(lone.root).split('0%').length - 1).toBe(1);
  expect(lone.getTextContent()).not.toContain(t('usage.board.plans.cellUsedUp'));
  expect(lone.findHostByTestId('capacity.cell.solo')).not.toBeNull();
  // A used-up limit the provider gave no reset for says so instead of leaving the time out.
  expect(lone.getTextContent()).not.toContain(t('usage.board.plans.resetNotGiven'));
  expect((await render(['solo'], 100, null)).getTextContent()).toContain(t('usage.board.plans.resetNotGiven'));
  // Two accounts still compare: each keeps its cell under the headline.
  const two = await render(['solo', 'work']);
  expect(two.findHostByTestId('capacity.cell.solo')).not.toBeNull();
  expect(two.findHostByTestId('capacity.cell.work')).not.toBeNull();
  expect(visibleCapacityText(two.root).split('0%').length - 1).toBe(3);
  const precise = await render(['solo'], 99.625);
  expect(precise.findAllByType(ChartDatum).find(node => node.props.testID === 'capacity.tightest-datum')?.props.datum.value).toContain('0.375');
});

it('says a lone account read a while ago once too, and a used-up lone plan offers one next step (Home 0% black and red)', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const now = Date.now();
  const observedAtMs = now - 3 * 3_600_000;
  const read = (usedPct: number) => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: 'solo', subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId: 'solo' }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: 'solo' },
        observedAtMs, fetchedAtMs: observedAtMs, staleAfterMs: 600_000,
        source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: null,
        meters: [{ meterId: 'weekly', label: 'Weekly', usedPct, utilizationPct: usedPct, used: null, limit: null,
          unit: 'count', status: 'ok', resetsAt: now + 86_400_000, windowDurationMs: 7 * 86_400_000 }] },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  };
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const render = (usedPct: number) => {
    const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: [read(usedPct)] } }, bundledUsageModelPriceCatalog).results[0]!;
    return renderScreen(<InjectedAuthProvider credentials={null}>
      <UsageCapacityWidget id="usage_capacity" slice={slice} query={query} serverId="home" testID="capacity"
        model={{ refresh: async () => {} }} />
    </InjectedAuthProvider>);
  };
  const usedUp = await render(100);
  // The headline says the figure; the cell under it names the account without a second, red figure.
  expect(visibleCapacityText(usedUp.root).split('0%').length - 1).toBe(1);
  expect(usedUp.getTextContent()).not.toContain(t('usage.board.plans.capacityTightestUnit', { name: 'solo' }));
  // Nothing is left: one next step, the same sign-in Capacity offers when nothing is connected.
  expect(usedUp.findAllHostsByTestId('capacity.nextStep')).toHaveLength(1);
  expect(usedUp.getTextContent()).toContain(t('usage.board.plans.capacityAddAccount'));
  // With allowance left there is nothing to do.
  const left = await render(40);
  expect(left.findAllHostsByTestId('capacity.nextStep')).toHaveLength(0);
});

it('keeps the selected account separate in Plans when the pool has no absolute capacities', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const now = Date.now();
  const quota = [['work', 40], ['credit-backed', 100], ['spare', 100]].map(([accountId, usedPct]) => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId as string, subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: now, fetchedAtMs: now, staleAfterMs: 600_000,
        source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: null,
        meters: [{ meterId: 'weekly', label: 'Weekly', usedPct, utilizationPct: usedPct, used: null, limit: null,
          unit: 'count', status: 'ok', resetsAt: now + 86_400_000, resetAtMs: now + 86_400_000, windowDurationMs: 7 * 86_400_000 },
          ...(accountId === 'credit-backed' ? [{ meterId: 'credits', label: 'Provider credits', unit: 'credits', status: 'ok',
            used: null, limit: null, remaining: 4, utilizationPct: null, resetsAt: null, isExhausted: false }] : [])] },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  });
  const base = resolveUsagePageAggregation({ queries: [query], nowMs: now, quota: { status: 'available', value: quota },
    pools: [{ query, value: [{ group: { service, groupId: 'duo' }, memberAccountIds: ['work', 'credit-backed'], activeAccountId: 'work', selection: { status: 'pending', machineId: 'machine' } }] }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  // The selector's current pick is 'work' (60% left), not the tightest account ('spare', used up).
  const slice = { ...base, pools: base.pools!.map(pool => {
    const candidates = ['work', 'credit-backed'].map(profileId => ({ profileId, priority: 1, createdAtMs: 1, enabled: true, leastLimitedScore: null }));
    return { ...pool, selection: { status: 'available' as const, machineId: 'machine', asOfMs: 200,
      value: ConnectedServicePoolSelectionGetResponseV1Schema.parse({ group: pool.group, observedAtMs: 200,
        selection: { selected: candidates[0], reason: 'selected', excluded: [], decisionTrace: {
          activeProfileId: 'work', reason: 'selected', strategy: 'priority', selectionBasis: 'active_stickiness',
          sticky: true, orderedEligibleCandidates: candidates, candidates: [
            { profileId: 'work', decision: 'selected', quotaEvidence: { status: 'fresh', remainingPercent: 60, exhausted: false } },
            { profileId: 'credit-backed', decision: 'eligible', quotaEvidence: { status: 'fresh', remainingPercent: 0, exhausted: false } },
          ],
        } } }) } };
  }) };
  const model = { requestedQuery: null, shownQuery: null, slice, pending: false, error: null,
    freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} } satisfies UsageWidgetBodyModel;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const { UsagePageCaptionHost } = await import('./usageBodyKit');
  const { WidgetFrameBodyCaptionContext } = await import('@/components/widgets/frame/widgetFrameBodyCaption');
  const captions: (string | null)[] = [];
  const lend = (caption: string | null) => { if (caption !== null && captions.at(-1) !== caption) captions.push(caption); };
  const medium = (shown: typeof base) => <InjectedAuthProvider credentials={null}>
    <WidgetFrameBodyCaptionContext.Provider value={lend}>
    <WidgetPresentationProvider value={{ size: 'medium', footprint: { columns: 2, columnSpan: 1, rowSpan: 2, width: 'half', height: 'regular' },
      geometry: { width: 520, height: 232 } }}>
      <UsageCapacityWidget id="usage_capacity" model={model} slice={shown} query={query} serverId="home" testID="capacity" />
    </WidgetPresentationProvider>
    </WidgetFrameBodyCaptionContext.Provider>
  </InjectedAuthProvider>;
  // The aggregate has a roster but no absolute caps. The selected account remains a separate Plans fact.
  const screen = await renderScreen(medium(base));
  // Until the selector answers the headline's room is held, and no count stands in for a figure it would replace.
  expect(screen.findHostByTestId('capacity.tightest')).toBeNull();
  expect(screen.findHostByTestId('capacity.accountsLine')).toBeNull();
  expect(screen.findHostByTestId('capacity.reading')).not.toBeNull();
  await screen.update(medium(slice));
  // Off the Usage page the headline names the account itself; the card is only named.
  expect(captions).toEqual([]);
  expect(screen.findHostByTestId('capacity.pooledHeadline')).toBeNull();
  await screen.update(<InjectedAuthProvider credentials={null}>
    <UsagePageCaptionHost metric={null} basisSaid={false} layoutId="plans">
      <UsageCapacityWidget id="usage_capacity" model={model} slice={slice} query={query} serverId="home" testID="capacity" />
    </UsagePageCaptionHost>
  </InjectedAuthProvider>);
  // The headline leads with the next account's own figure, so no second line says it again.
  expect(screen.findAllByType(ChartDatum).find(node => node.props.testID === 'capacity.tightest-datum')?.props.datum.value).toBe('60%');
  expect(screen.findHostByTestId('capacity.nextAccount')).toBeNull();
  const creditBacked = screen.findHostByTestId('capacity.cell.credit-backed');
  expect(creditBacked?.props.accessibilityLabel).toContain('0%');
  expect(creditBacked?.props.accessibilityLabel).not.toContain(t('usage.board.plans.cellUsedUp'));
  expect(screen.findHostByTestId('capacity.cell.spare')?.props.accessibilityLabel).toContain(t('usage.board.plans.cellUsedUp'));
  // A used-up account the pool works around is not a failure: its quota draws in ink, never rose (USAGE-DESIGN-PASS-57 #12).
  const { MeterBar } = await import('@/components/ui/lists/MeterBar');
  expect(screen.findAllByType(MeterBar).map(bar => bar.props.tone)).not.toContain('danger');
});

it('names the only account in the Limits headline beside other widgets, where no cell names it (owner 11-11)', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const now = Date.now();
  const recordKey = { providerId: 'anthropic', accountSubjectId: 'solo', subjectKind: 'account', quotaScope: 'account' } as const;
  const read = ConnectedServiceQuotaGetResultV1Schema.parse({
    source: { ref: { service, accountId: 'solo' }, bindingKind: 'account' },
    current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
      providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: 'solo' },
      observedAtMs: now, fetchedAtMs: now, staleAfterMs: 600_000,
      source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: null,
      meters: [{ meterId: 'weekly', label: 'Weekly', usedPct: 30, utilizationPct: 30, used: null, limit: null,
        unit: 'count', status: 'ok', resetsAt: now + 86_400_000, windowDurationMs: 7 * 86_400_000 }] },
    pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
  });
  const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: [read] } }, bundledUsageModelPriceCatalog).results[0]!;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <WidgetPresentationProvider value={{ size: 'medium', footprint: { columns: 2, columnSpan: 1, rowSpan: 2, width: 'half', height: 'regular' },
      geometry: { width: 520, height: 232 } }}>
      <UsageCapacityWidget id="usage_capacity" slice={slice} query={query} serverId="home" testID="capacity" model={{ refresh: async () => {} }} />
    </WidgetPresentationProvider>
  </InjectedAuthProvider>);
  expect(screen.getTextContent()).toMatch(/70%\s*left on \S/);
  expect(screen.findHostByTestId('capacity.cell.solo')).toBeNull();
});

it('names the window of a cell figure whenever its caption names another window (USAGE-LAB-FIDELITY 1202 D4)', async () => {
  const query = normalizeUsageQuery({});
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const now = Date.now();
  const meter = (meterId: string, label: string, remaining: number, windowDurationMs: number) => ({ meterId, label, unit: 'unknown',
    used: 100 - remaining, limit: 100, remaining, utilizationPct: 100 - remaining, usedPct: 100 - remaining, status: 'ok',
    resetsAt: now + windowDurationMs / 2, resetAtMs: now + windowDurationMs / 2, windowDurationMs });
  const quota = [['personal', 64, 38], ['work', 22, 81]].map(([accountId, weekly, session]) => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId as string, subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: now, fetchedAtMs: now, staleAfterMs: 60_000, source: 'providerHttp', confidence: 'confirmed',
        state: 'loaded_data', planLabel: null, meters: [
          meter('weekly', 'Weekly', weekly as number, 7 * 86_400_000), meter('session', '5-hour', session as number, 5 * 3_600_000)] },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  });
  const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: quota } }, bundledUsageModelPriceCatalog).results[0]!;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <UsageCapacityWidget id="usage_capacity" slice={slice} query={query} serverId="home" testID="capacity"
      model={{ refresh: async () => {} }} />
  </InjectedAuthProvider>);
  const amount = (left: number) => t('settingsProvidersCollection.usage.amountLeftOfLimit', { amount: String(left), limit: '100' });
  const text = screen.getTextContent();
  expect(text).toContain(`5-hour · ${amount(38)}`);
  expect(text).toContain(`Weekly · ${amount(64)}`);
  expect(text).toContain(`Weekly · ${amount(22)}`);
});

function pooledLimitsSlice(
  meters: Readonly<Record<string, Readonly<{ used: number; limit: number | null; label?: string; resetAfterMs?: number }>>>,
  selectionResult?: ReturnType<typeof selectConnectedServiceAuthGroupCandidate>,
  timing?: Readonly<{ staleAfterMs: number; resetAfterMs: number }>,
  pooled = true,
) {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const now = Date.now();
  const quota = Object.entries(meters).map(([accountId, { used, limit, label, resetAfterMs }]) => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    const usedPct = limit === null ? used : used / limit * 100;
    const resetAtMs = now + (resetAfterMs ?? timing?.resetAfterMs ?? 86_400_000);
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: now, fetchedAtMs: now, staleAfterMs: timing?.staleAfterMs ?? 600_000,
        source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: null, accountLabel: label,
        meters: [{ meterId: 'weekly', label: 'Weekly', usedPct, utilizationPct: usedPct, used: limit === null ? null : used, limit,
          unit: 'count', status: 'ok', resetsAt: resetAtMs, resetAtMs, windowDurationMs: 7 * 86_400_000,
          details: { limitCategory: 'usage_limit' } }] },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  });
  const group = { service, groupId: 'duo' };
  const selection = selectionResult ? {
    status: 'available' as const, machineId: 'machine', asOfMs: now,
    value: ConnectedServicePoolSelectionGetResponseV1Schema.parse({
      group, observedAtMs: now, activeAccountRef: { service, accountId: 'max' },
      selection: selectionResult,
    }),
  } : { status: 'pending' as const };
  const slice = resolveUsagePageAggregation({ queries: [query], nowMs: now, quota: { status: 'available', value: quota },
    pools: [{ query, value: pooled ? [{ group, memberAccountIds: ['max', 'pro'], activeAccountId: 'max', selection }] : [] }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  const model = { requestedQuery: null, shownQuery: null, slice, pending: false, error: null,
    freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} } satisfies UsageWidgetBodyModel;
  return { query, slice, model };
}

async function renderPooledLimits(fixture: ReturnType<typeof pooledLimitsSlice>, width: number, layoutId?: string) {
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const { WidgetFrameBodyCaptionContext } = await import('@/components/widgets/frame/widgetFrameBodyCaption');
  const { UsagePageCaptionHost } = await import('./usageBodyKit');
  const captions: string[] = [];
  const lend = (caption: string | null) => { if (caption !== null && captions.at(-1) !== caption) captions.push(caption); };
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <WidgetFrameBodyCaptionContext.Provider value={lend}>
      <WidgetPresentationProvider value={{ size: 'medium', footprint: { columns: 2, columnSpan: 1, rowSpan: 2, width: 'half', height: 'regular' },
        geometry: { width, height: 240 } }}>
        <UsagePageCaptionHost metric={null} basisSaid={false} {...(layoutId ? { layoutId } : {})}>
        <UsageCapacityWidget id="usage_capacity" model={fixture.model} slice={fixture.slice} query={fixture.query} serverId="home" testID="capacity" />
        </UsagePageCaptionHost>
      </WidgetPresentationProvider>
    </WidgetFrameBodyCaptionContext.Provider>
  </InjectedAuthProvider>);
  return { screen, captions };
}

it('fits equal Limits rows in severity and remaining-quota order and unfolds all 20 accounts', async () => {
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const { UsagePageCaptionHost } = await import('./usageBodyKit');
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
  const fixture = pooledLimitsSlice(Object.fromEntries(Array.from({ length: 20 }, (_, index) => {
    const number = index + 1;
    return [`plan-${number}`, { used: number * 5, limit: 100, label: `Plan ${number}` }];
  })));
  home = await serveAccountHomes({ homes: [{ key: 'limits', serverUrl: 'https://usage-limits-fold.test', accountId: 'limit-account' }],
    route: request => request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined });
  const server = home.homes.limits!;
  publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 }, true);
  const screen = await renderMountedCurrentUiContext(
    <WidgetFrameBodyRowsContext.Provider value={4}>
      <WidgetPresentationProvider value={{ size: 'medium', footprint: { columns: 2, columnSpan: 1, rowSpan: 2, width: 'half', height: 'regular' } }}>
        <UsagePageCaptionHost metric={null} basisSaid={false} layoutId="overview">
          <UsageCapacityWidget id="usage_capacity" {...fixture} serverId={server.id} testID="capacity" />
        </UsagePageCaptionHost>
      </WidgetPresentationProvider>
    </WidgetFrameBodyRowsContext.Provider>
  );
  const first = screen.getTextContent();
  expect(screen.findHostByTestId('capacity.account.plan-20')?.props.accessibilityLabel).toMatch(/^Plan 20.*0% left/);
  expect(screen.findHostByTestId('capacity.account.plan-20.reset')).not.toBeNull();
  expect(screen.findHostByTestId('capacity.account.plan-20')).not.toBeNull();
  expect(screen.findHostByTestId('capacity.account.plan-1')).toBeNull();
  expect(first.indexOf('Plan 20')).toBeLessThan(first.indexOf('Plan 19'));
  await screen.pressByTestIdAsync('capacity.accounts.overflow.toggle');
  expect(screen.findHostByTestId('capacity.account.plan-1')).not.toBeNull();
  // Larger text needs a wider column, or its reset is cut off ("Wed 12:0…").
  const resetWidth = () => StyleSheet.flatten(screen.findHostByTestId('capacity.account.plan-20.reset')!.props.style).width;
  const width = resetWidth();
  const uiFontScale = storage.getState().localSettings.uiFontScale;
  try {
    await act(async () => { storage.getState().applyLocalSettings({ uiFontScale: 1.5 }, { source: 'ui' }); });
    expect(resetWidth()).toBe(width * 1.5);
  } finally {
    await act(async () => { storage.getState().applyLocalSettings({ uiFontScale }, { source: 'ui' }); });
  }
});

it('fits a Home Limits card to its size and says how many accounts it leaves out (lab r3 limits3)', async () => {
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const { WidgetSummary } = await import('@/components/widgets/frame/WidgetSummary');
  // Plan 8 has 4% left, then every other plan more than half.
  const fixture = pooledLimitsSlice(Object.fromEntries(Array.from({ length: 8 }, (_, index) =>
    [`plan-${index + 1}`, { used: index === 7 ? 96 : 5 * (index + 1), limit: 100, label: `Plan ${index + 1}` }])), undefined, undefined, false);
  const card = async (size: 'small' | 'wide' | 'medium' | 'full', width: number, bodyAllowance: number) => {
    const footprint = getWidgetSizeFootprintV1('home', size)!;
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
      <WidgetFrameBodyRowsContext.Provider value={footprint.rowSpan * 2}>
        <WidgetPresentationProvider value={{ size, footprint, bodyAllowance, geometry: { width, height: bodyAllowance } }}>
          <UsageCapacityWidget id="usage_capacity" {...fixture} serverId="home" testID="capacity" />
        </WidgetPresentationProvider>
      </WidgetFrameBodyRowsContext.Provider>
    </InjectedAuthProvider>);
    const summary = screen.findByType(WidgetSummary).props;
    const shown = Array.from({ length: 8 }, (_, index) => index + 1)
      .filter(number => screen.findHostByTestId(`capacity.account.plan-${number}`) !== null).length;
    const more = screen.findHostByTestId('capacity.accounts.more')?.props.children;
    expect(screen.findHostByTestId('capacity.accounts.overflow.toggle')).toBeNull();
    const lead = screen.findHostByTestId('capacity.account.plan-8') !== null;
    await screen.unmount();
    // Every plan is fresh and each row says its own reset: the summary says nothing more (review 9.2).
    expect([summary.figure, summary.sentence, lead], size).toEqual(['4%', undefined, true]);
    return { shown, aside: summary.aside, more };
  };
  const more = (count: number) => t('homeWidgets.yourHomeMore', { count });
  expect(await card('small', 477, 89)).toEqual({ shown: 1, aside: more(7), more: undefined });
  expect(await card('wide', 998, 89)).toEqual({ shown: 2, aside: more(6), more: undefined });
  const medium = await card('medium', 477, 243);
  expect(medium.aside).toBeUndefined();
  expect(medium.shown).toBeGreaterThan(3);
  expect(medium.more).toBe(t('usage.board.plans.limitsMoreAboveHalf', { count: 8 - medium.shown }));
  // Two columns hold all eight.
  expect(await card('full', 998, 243)).toEqual({ shown: 8, aside: undefined, more: undefined });
});

it('says a limit already reset instead of a bare time that reads as still to come', async () => {
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const fixture = pooledLimitsSlice({ max: { used: 39, limit: 100, resetAfterMs: -3_600_000 }, pro: { used: 45, limit: 100, resetAfterMs: 3_600_000 } });
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <WidgetFrameBodyRowsContext.Provider value={4}>
      <UsageCapacityWidget id="usage_capacity" {...fixture} serverId="home" testID="capacity" />
    </WidgetFrameBodyRowsContext.Provider>
  </InjectedAuthProvider>);
  const passed = t('usage.board.plans.resetPassed');
  const reset = (id: string) => screen.findHostByTestId(`capacity.account.${id}.reset`)?.props.children;
  expect([reset('max'), reset('pro') === passed]).toEqual([passed, false]);
  expect(screen.findHostByTestId('capacity.account.max')?.props.accessibilityLabel).toContain(passed);
});

// Seen live 12-25: the headline still said "resets 1:10 AM" over rows that said the same window had already reset.
it('says the headline window already reset, as its row does', async () => {
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const fixture = pooledLimitsSlice({ max: { used: 45, limit: 100, resetAfterMs: -360_000 }, pro: { used: 39, limit: 100, resetAfterMs: -360_000 } });
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <UsageCapacityWidget id="usage_capacity" {...fixture} serverId="home" testID="capacity" />
  </InjectedAuthProvider>);
  expect(screen.getTextContent()).toContain(t('usage.board.plans.resetPassed'));
  expect(screen.getTextContent()).not.toMatch(/capacityResets|\bresets \d/);
});

it('says a failed Limits card with its failure and retry alone, and tints a row at risk from one tone (U7b D-3, D-4)', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const { MeterBar } = await import('@/components/ui/lists/MeterBar');
  const card = (slice: UsageBodyProps['slice']) => <InjectedAuthProvider credentials={null}>
    <WidgetFrameBodyRowsContext.Provider value={4}>
      <WidgetPresentationProvider value={{ size: 'medium', footprint: { columns: 2, columnSpan: 1, rowSpan: 2, width: 'half', height: 'regular' },
        geometry: { width: 520, height: 320 } }}>
        <UsageCapacityWidget id="usage_capacity" slice={slice} query={query} serverId="home" testID="capacity"
          model={{ refresh: async () => {} }} />
      </WidgetPresentationProvider>
    </WidgetFrameBodyRowsContext.Provider>
  </InjectedAuthProvider>;
  // Every allowance read failed: the card says so with its retry, never "Show all · 8" over no rows.
  const empty = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: [] } }, bundledUsageModelPriceCatalog).results[0]!;
  const failed = { ...empty, sources: [...empty.sources, ...Array.from({ length: 8 }, (_, index) => ({
    source: `quota:${createCanonicalJsonSigningInput({ bindingKind: 'account', ref: { service, accountId: `acct${index}` } })}`, status: 'error' as const }))] };
  const failedCard = await renderScreen(card(failed));
  expect(failedCard.findHostByTestId('capacity.accounts')).toBeNull();
  expect(failedCard.findHostByTestId('capacity.accounts.overflow')).toBeNull();
  await failedCard.unmount();
  // A plan nearly used up reads at risk in one tone: its meter and its figure agree.
  const read = pooledLimitsSlice({ low: { used: 92, limit: 100 }, roomy: { used: 20, limit: 100 } });
  const atRisk = await renderScreen(card(read.slice));
  const low = atRisk.findHostByTestId('capacity.account.low');
  expect(low).not.toBeNull();
  const tones = atRisk.findAllByType(MeterBar).map(bar => bar.props.tone);
  expect(tones).toContain('warning');
  expect(tones).not.toContain('danger');
});

// On the Usage page a Limits card whose every allowance read failed said "2 accounts", "4 accounts not read
// yet", "Couldn't read allowances" and a second Retry under the header's. It says its siblings' one "Not read" line, the
// accounts one press away, and leaves the cause and its Retry to the header.
it('says a failed Limits read on the Usage page as its siblings do: one Not read line, the accounts behind it, no second Retry', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const { UsageWidgetBatchProvider } = await import('./usageWidgetBatch');
  const { readUsageWidgetQueryOverrides } = await import('../usageWidgetPageContext');
  const empty = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: [] } }, bundledUsageModelPriceCatalog).results[0]!;
  const failed = { ...empty, sources: [...empty.sources, ...Array.from({ length: 4 }, (_, index) => ({
    source: `quota:${createCanonicalJsonSigningInput({ bindingKind: 'account', ref: { service, accountId: `acct${index}` } })}`, status: 'error' as const }))] };
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <UsageWidgetBatchProvider clauses={readUsageWidgetQueryOverrides(query)} enabled={false} page>
      <WidgetPresentationProvider value={{ size: 'medium', footprint: { columns: 2, columnSpan: 1, rowSpan: 2, width: 'half', height: 'regular' },
        geometry: { width: 520, height: 320 } }}>
        <UsageCapacityWidget id="usage_capacity" slice={failed} query={query} serverId="home" testID="capacity" model={{ refresh: async () => {} }} />
      </WidgetPresentationProvider>
    </UsageWidgetBatchProvider>
  </InjectedAuthProvider>);
  const text = screen.getTextContent();
  expect(text).toContain(t('usage.board.page.notReadTitle'));
  expect(text).not.toContain(t('common.retry'));
  expect(text).not.toContain(t('usage.board.page.coverageFailed', { sources: '' }).replace(/\s*\.$/, ''));
  expect(screen.findHostByTestId('capacity.accountsLine')).toBeNull();
  // The accounts stay one press away, after the one line: a count of them would say "not read" a second time.
  expect(text).not.toContain(t('usage.board.plans.capacityNotRead', { count: 4 }));
  expect(text.indexOf(t('usage.board.page.notReadTitle'))).toBeLessThan(text.indexOf(t('common.details')));
  await screen.pressByTestIdAsync('capacity.unread-header');
  expect(screen.getTextContent()).toContain('Claude account');
});

it('draws Limits on Overview and Plans as the one list of equal rows under the Usage hero, colour only at risk, the switching order kept on Plans (plan 07 row 6)', async () => {
  const decision = selectConnectedServiceAuthGroupCandidate({
    nowMs: Date.now(), activeProfileId: 'max', allowCurrentProfileRetry: true,
    policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority' },
    members: [{ profileId: 'max', priority: 2, createdAtMs: 1, enabled: true }, { profileId: 'pro', priority: 1, createdAtMs: 1, enabled: true }],
    memberStatesByProfileId: new Map(),
  });
  const fixture = pooledLimitsSlice({ max: { used: 26, limit: 100 }, pro: { used: 150, limit: 200 }, plus: { used: 10, limit: 100 } }, decision);
  const { slice } = fixture;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const { UsagePageCaptionHost } = await import('./usageBodyKit');
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const { WidgetSummary } = await import('@/components/widgets/frame/WidgetSummary');
  const { MeterBar } = await import('@/components/ui/lists/MeterBar');
  const page = (layoutId: 'overview' | 'plans') => <InjectedAuthProvider credentials={null}>
    <WidgetFrameBodyRowsContext.Provider value={8}>
      <WidgetPresentationProvider value={layoutId === 'overview'
        ? { size: 'medium', footprint: { columns: 2, columnSpan: 1, rowSpan: 2, width: 'half', height: 'regular' }, geometry: { width: 520, height: 320 } }
        : { size: 'large', footprint: { columns: 2, columnSpan: 2, rowSpan: 2, width: 'full', height: 'regular' }, geometry: { width: 1040, height: 320 } }}>
        <UsagePageCaptionHost metric={null} basisSaid={false} layoutId={layoutId}>
          <UsageCapacityWidget id="usage_capacity" model={fixture.model} slice={slice} query={fixture.query} serverId="home" testID="capacity" />
        </UsagePageCaptionHost>
      </WidgetPresentationProvider>
    </WidgetFrameBodyRowsContext.Provider>
  </InjectedAuthProvider>;
  for (const layoutId of ['overview', 'plans'] as const) {
    const screen = await renderScreen(page(layoutId));
    // One list, a row per account in risk order (Pro has the least left), never the pooled bar or pool-grouped cells.
    expect(screen.findHostByTestId('capacity.accounts'), layoutId).not.toBeNull();
    const text = screen.getTextContent();
    expect(['pro', 'max', 'plus'].map(id => screen.findHostByTestId(`capacity.account.${id}`) !== null), layoutId).toEqual([true, true, true]);
    expect(text.indexOf('25%'), layoutId).toBeLessThan(text.lastIndexOf('74%'));
    expect(['max', 'pro', 'plus'].filter(id => screen.findHostByTestId(`capacity.segment.${id}`) !== null
      || screen.findHostByTestId(`capacity.cell.${id}`) !== null), layoutId).toEqual([]);
    expect(screen.findHostByTestId('capacity.pool.duo'), layoutId).toBeNull();
    // Colour only at risk: no meter takes its provider's colour.
    expect(screen.findAllByType(MeterBar).map(bar => bar.props.fillColor).filter(Boolean), layoutId).toEqual([]);
    // The page keeps the Usage hero; the card summary is Home's.
    expect(screen.findAllByType(WidgetSummary), layoutId).toEqual([]);
    // Plans still says which account the pool uses first, under the rows.
    if (layoutId === 'plans') expect(screen.findHostByTestId('capacity.usedFirst.duo')).not.toBeNull();
    await screen.unmount();
  }
});

it('leads with the next reset and limits Medium to one week of Usage daybreaks without trimming Full', async () => {
  const { UsageResetPlannerWidget } = await import('./UsageResetPlannerWidget');
  const day = 86_400_000;
  const firstDaybreak = new Date(2026, 9, 8).getTime();
  const now = firstDaybreak + 3_600_000;
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const fixture = pooledLimitsSlice({
    later: { used: 50, limit: 100, label: 'Later plan', resetAfterMs: 8 * day },
    sooner: { used: 30, limit: 100, label: 'Sooner plan', resetAfterMs: 2 * day },
  });
  const render = (size: 'medium' | 'full') => <InjectedAuthProvider credentials={null}>
    <WidgetPresentationProvider value={{ size, footprint: { columns: 2, columnSpan: 2, rowSpan: 2, width: 'full', height: 'regular' },
      geometry: { width: 900, height: 450 } }}>
      <UsageResetPlannerWidget id="usage_resets" {...fixture} query={{ ...fixture.query, timeZoneOffsetMinutes: 840 }}
        serverId="home" testID="reset" />
    </WidgetPresentationProvider>
  </InjectedAuthProvider>;
  const screen = await renderScreen(render('medium'));
  expect(screen.getTextContent()).toContain('Sooner plan');
  // The card leads like every Home card: the countdown as its figure, whose plan starts over as its unit.
  const { WidgetSummary } = await import('@/components/widgets/frame/WidgetSummary');
  expect(screen.findByType(WidgetSummary).props).toMatchObject({ figure: '2d 0h', unit: 'until Sooner plan starts over' });
  // Medium is the coming week as one strip under the figure, as Wide draws it beside the figure; Full keeps the lanes.
  expect(screen.findHostByTestId('reset.week')).not.toBeNull();
  expect(screen.findAllByType(IntervalTimeline)).toEqual([]);
  await screen.update(render('full'));
  expect(screen.findByType(IntervalTimeline).props.intervals).toMatchObject([{ start: now + 2 * day }, { start: now + 8 * day }]);
});

it('gathers a full Home calendar into one lane per service and lights the next reset alone (lab r2 lanesPic)', async () => {
  const { UsageResetPlannerWidget } = await import('./UsageResetPlannerWidget');
  const day = 86_400_000;
  const now = new Date(2026, 9, 8).getTime() + 3_600_000;
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const render = (resets: readonly number[]) => {
    const fixture = pooledLimitsSlice(Object.fromEntries(resets.map((days, index) =>
      [`plan-${index}`, { used: 30, limit: 100, label: `Plan ${index}`, resetAfterMs: days * day }])));
    return renderScreen(<InjectedAuthProvider credentials={null}>
      <WidgetPresentationProvider value={{ size: 'full', footprint: getWidgetSizeFootprintV1('home', 'full')!, geometry: { width: 998, height: 243 } }}>
        <UsageResetPlannerWidget id="usage_resets" {...fixture} serverId="home" testID="reset" />
      </WidgetPresentationProvider>
    </InjectedAuthProvider>);
  };
  const screen = await render([2, 1, 4, 9]);
  const timeline = screen.findByType(IntervalTimeline).props as React.ComponentProps<typeof IntervalTimeline>;
  // One lane, counted; what lies past the week is said at its end and stays among the exact values.
  expect(new Set(timeline.intervals.map(interval => interval.lane)).size).toBe(1);
  expect(timeline.intervals).toHaveLength(4);
  expect(timeline.intervals[0]).toMatchObject({ laneMeta: '4', laneAfter: expect.stringMatching(/→$/) });
  expect(timeline.domain.end).toBe(new Date(2026, 9, 15).getTime());
  // A mark names its plan in its reading.
  expect(timeline.intervals.map(interval => interval.datum?.label).sort()).toEqual(['Plan 0', 'Plan 1', 'Plan 2', 'Plan 3']);
  const lit = timeline.intervals.filter(interval => (timeline.renderMarker!(interval) as React.ReactElement<{ lit?: boolean }>).props.lit);
  expect(lit.map(interval => interval.start)).toEqual([now + day]);
  await screen.unmount();
  // Three plans keep a lane each.
  const few = await render([2, 1, 9]);
  expect(new Set((few.findByType(IntervalTimeline).props as React.ComponentProps<typeof IntervalTimeline>).intervals.map(interval => interval.lane)).size).toBe(3);
});

it('lists the resets after the one its summary leads with when the card has no room for lanes', async () => {
  const { UsageResetPlannerWidget } = await import('./UsageResetPlannerWidget');
  const day = 86_400_000;
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 9, 8, 11));
  const fixture = pooledLimitsSlice({
    later: { used: 50, limit: 100, label: 'Later plan', resetAfterMs: 8 * day },
    sooner: { used: 30, limit: 100, label: 'Sooner plan', resetAfterMs: 2 * day },
  });
  // Without a calendar size or lane room, the Resets body is the list under its summary.
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <UsageResetPlannerWidget id="usage_resets" {...fixture} serverId="home" testID="reset" />
  </InjectedAuthProvider>);
  const { WidgetSummary } = await import('@/components/widgets/frame/WidgetSummary');
  expect(screen.findByType(WidgetSummary).props.unit).toBe('until Sooner plan starts over');
  // The summary draws the next reset; the exact-values list still reads it first, then goes on from the one after it.
  expect(screen.findByTestId('reset.list.0')?.props.accessibilityLabel).toContain('Sooner plan');
  expect(screen.findByTestId('reset.list.1')?.props.accessibilityLabel).toContain('Later plan');
});

it.each([1440, 390])('keeps one Next line through an admitted selector change at %i px (Q43)', async (width) => {
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const { UsagePageCaptionHost } = await import('./usageBodyKit');
  type Member = 'max' | 'pro';
  const fixture = (selected: Member | null, maxUsed: number) => {
    const decision = selected === null ? undefined : selectConnectedServiceAuthGroupCandidate({
      nowMs: Date.now(), activeProfileId: selected, allowCurrentProfileRetry: true,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority' },
      members: ['max', 'pro'].map((profileId, priority) => ({ profileId, priority, createdAtMs: 1, enabled: true })),
      memberStatesByProfileId: new Map(),
    });
    const { query, slice, model } = pooledLimitsSlice({ max: { used: maxUsed, limit: 100 }, pro: { used: 150, limit: 200 } }, decision);
    return { query, model, slice: selected === null ? { ...slice, pools: slice.pools!.map(pool => ({ ...pool,
      selection: { status: 'pending' as const, machineId: 'machine' },
    })) } : slice };
  };
  const view = (selected: Member | null, maxUsed: number) => {
    const { query, model, slice } = fixture(selected, maxUsed);
    return <InjectedAuthProvider credentials={null}>
      <WidgetPresentationProvider value={{ size: 'large', footprint: { columns: 1, columnSpan: 1, rowSpan: 1, width: 'full', height: 'regular' },
        geometry: { width, height: 640 } }}>
        <UsagePageCaptionHost metric={null} basisSaid={false} layoutId="plans">
          <UsageCapacityWidget id="usage_capacity" model={model} slice={slice} query={query} serverId="home" testID="capacity" />
        </UsagePageCaptionHost>
      </WidgetPresentationProvider>
    </InjectedAuthProvider>;
  };
  const screen = await renderScreen(view('max', 26));
  const nextLine = () => String(screen.findHostByTestId('capacity.nextAccount')?.props.children);
  const nextLabel = t('common.next');
  expect(nextLine()).toMatch(new RegExp(`^${nextLabel}: .*74%`));

  // On a fresh mount after the flip, quota can publish before the daemon's new selection.
  await screen.update(view(null, 85));
  const loading = t('usage.board.plans.hintLoading');
  expect(screen.getTextContent()).toContain('22%');
  expect(nextLine()).toBe(`${nextLabel} · ${loading}`);
  expect(screen.getTextContent().split(loading)).toHaveLength(2);

  await screen.update(view('pro', 85));
  expect(nextLine()).toMatch(new RegExp(`^${nextLabel}: .*25%`));
  expect(screen.getTextContent()).not.toContain(loading);
  expect(screen.getTextContent().split(`${nextLabel}: `)).toHaveLength(2);
});

it('updates compact Limits to the daemon pick and its own reset for unaligned pool windows (R146)', async () => {
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const { formatPlanResetPhrase } = await import('./plans/UsagePlanParts');
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const day = 86_400_000;
  const view = (alphaUsed: number) => {
    const meters = {
      max: { label: 'Synthetic Alpha', used: alphaUsed, limit: 100, resetAfterMs: day },
      pro: { label: 'Synthetic Beta', used: 150, limit: 200, resetAfterMs: 2 * day },
    };
    const decision = selectConnectedServiceAuthGroupCandidate({
      nowMs: now, activeProfileId: null, allowCurrentProfileRetry: true,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'least_limited' },
      members: Object.keys(meters).map((profileId, priority) => ({ profileId, priority, createdAtMs: 1, enabled: true })),
      memberStatesByProfileId: new Map(Object.entries(meters).map(([id, meter]) => [id, {
        quotaSnapshot: {
          capturedAtMs: now, staleAfterMs: 600_000, effectiveRemainingPercent: 100 - meter.used / meter.limit * 100,
          meters: [{ meterId: 'weekly', limitCategory: 'usage_limit', remainingPct: 100 - meter.used / meter.limit * 100,
            resetAtMs: now + meter.resetAfterMs, providerLimitId: 'weekly' }],
        },
      }])),
    });
    const { model, slice, query } = pooledLimitsSlice(meters, decision);
    return <InjectedAuthProvider credentials={null}>
      <WidgetPresentationProvider value={{ size: 'medium', footprint: { columns: 2, columnSpan: 1, rowSpan: 2, width: 'half', height: 'regular' },
        geometry: { width: 520, height: 240 } }}>
        <UsageCapacityWidget id="usage_capacity" model={model} slice={slice} query={query} serverId="home" testID="capacity" />
      </WidgetPresentationProvider>
    </InjectedAuthProvider>;
  };
  const screen = await renderScreen(view(26));
  const headline = () => screen.findAllByType(ChartDatum).find(chart => chart.props.testID === 'capacity.tightest-datum')?.props.datum;
  expect(headline()).toMatchObject({
    label: 'Synthetic Alpha · Weekly', value: '74%', subtitle: formatPlanResetPhrase(now + day, now),
  });
  await screen.update(view(85));
  expect(headline()).toMatchObject({
    label: 'Synthetic Beta · Weekly', value: '25%', subtitle: formatPlanResetPhrase(now + 2 * day, now),
  });
});

it('leads Limits with the pool\'s remaining over its summed caps, across its counted members, one segment each (owner 12-05, lab d2top-A)', async () => {
  // Max 74 of 100 left and Pro 50 of 200 left: 124 / 300 = 41% (an unweighted mean of the two would say 50%).
  // Plus is outside the pool: the figure does not count it, so neither does the bar.
  const { screen, captions } = await renderPooledLimits(pooledLimitsSlice({
    max: { used: 26, limit: 100 }, pro: { used: 150, limit: 200 }, plus: { used: 10, limit: 100 } }), 900);
  const text = screen.getTextContent();
  expect(screen.findHostByTestId('capacity.pooledHeadline')).not.toBeNull();
  expect(text).toMatch(new RegExp(`41%\\s*${t('usage.board.plans.capacityPooledUnit', { count: 2 })}`));
  expect(captions).toEqual([]);
  // The pooled figure leads; no account is named as the headline.
  expect(screen.findHostByTestId('capacity.tightest')).toBeNull();
  expect(screen.findHostByTestId('capacity.nextMeter')).toBeNull();
  expect(['max', 'pro', 'plus'].filter(id => screen.findHostByTestId(`capacity.cell.${id}`) !== null)).toEqual(['max', 'pro']);
  expect(screen.findHostByTestId('capacity.cell.max')?.props.accessibilityLabel).toContain('74%');
  expect(String(screen.findHostByTestId('capacity.others')?.props.children)).toBe(t('usage.board.plans.limitsOthers', { count: 1, usedUp: 0 }));
});

it('keeps the settled Plans clock idle without a displayed reset or freshness deadline', async () => {
  const { installTimerCensus } = await import('@/dev/testkit/performance/timerCensus');
  const { sessionListRuntimeClock } = await import('@/hooks/session/sessionListRuntimeClock');
  const { useUsagePlans } = await import('./plans/useUsagePlans');
  const { renderHook } = await import('@/dev/testkit');
  const query = normalizeUsageQuery({ includeQuota: true, includeAccounting: false });
  const slice = resolveUsagePageAggregation({ queries: [query], nowMs: Date.now() }, bundledUsageModelPriceCatalog).results[0]!;
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const census = installTimerCensus(stack => stack.includes('/sessionListRuntimeClock.ts:') ? 'plans clock' : null);
  const otherReader = {};
  try {
    const hook = await renderHook(() => useUsagePlans(slice, async () => {}));
    try {
      const observedAt = hook.getCurrent().nowMs;
      expect(census.read().filter(timer => timer.consumer === 'plans clock')).toEqual([]);
      sessionListRuntimeClock.requestWake(otherReader, Date.now() + 60_000);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(hook.getCurrent().nowMs).toBe(observedAt);
      expect(census.read().filter(timer => timer.consumer === 'plans clock')).toEqual([]);
    } finally { await hook.unmount(); }
  } finally {
    sessionListRuntimeClock.clearWake(otherReader);
    census.stop();
    vi.useRealTimers();
  }
});

it.each([
  { reason: 'observation expiry', staleAfterMs: 1_000, resetAfterMs: 3_000 },
  { reason: 'window reset', staleAfterMs: 3_000, resetAfterMs: 1_000 },
])('replaces an idle pooled headline with its member count at $reason without rereading (B10)', async (timing) => {
  const { installTimerCensus } = await import('@/dev/testkit/performance/timerCensus');
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const census = installTimerCensus(stack => stack.includes('/sessionListRuntimeClock.ts:') ? 'runtime deadline' : null);
  try {
    const fixture = pooledLimitsSlice({ max: { used: 26, limit: 100 }, pro: { used: 150, limit: 200 } }, undefined, timing);
    const refresh = vi.spyOn(fixture.model, 'refresh');
    const { screen } = await renderPooledLimits(fixture, 900);
    const hasHeadline = () => screen.findHostByTestId('capacity.pooledHeadline') !== null;
    const runtimeTimers = () => census.read().filter(timer => timer.consumer === 'runtime deadline');
    expect(hasHeadline()).toBe(true);
    const untilExpiry = Math.min(timing.staleAfterMs, timing.resetAfterMs);
    expect(runtimeTimers()).toEqual([{ kind: 'timeout', delayMs: untilExpiry, consumer: 'runtime deadline' }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(untilExpiry - 1); });
    expect(hasHeadline()).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(hasHeadline()).toBe(false);
    expect(screen.getTextContent()).toContain(t('connectedServices.purposeTargets.poolAccounts', { count: 2 }));
    expect(runtimeTimers()).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
  } finally {
    census.stop();
    vi.useRealTimers();
  }
});

it('draws the pooled bar without labels where a segment cannot hold one, each segment naming its account on press (lab d2top at 390)', async () => {
  const { screen } = await renderPooledLimits(pooledLimitsSlice({ max: { used: 26, limit: 100 }, pro: { used: 150, limit: 200 } }), 200);
  expect(screen.getTextContent()).toContain('41%');
  expect(screen.findHostByTestId('capacity.segment.max')).not.toBeNull();
  expect(screen.findHostByTestId('capacity.segment.pro')).not.toBeNull();
  expect(['max', 'pro'].filter(id => screen.findHostByTestId(`capacity.cell.${id}`) !== null)).toEqual([]);
  const datums = screen.findAllByType(ChartDatum).map(datum => datum.props.datum.value);
  expect(datums).toEqual(expect.arrayContaining(['74%', '25%']));
});

it('orders the pooled bar by daemon preference even when the daemon keeps another account active', async () => {
  const decision = selectConnectedServiceAuthGroupCandidate({
    nowMs: Date.now(), activeProfileId: 'max', allowCurrentProfileRetry: true,
    policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority' },
    members: [
      { profileId: 'max', priority: 2, createdAtMs: 1, enabled: true },
      { profileId: 'pro', priority: 1, createdAtMs: 1, enabled: true },
    ],
    memberStatesByProfileId: new Map(),
  });
  expect(decision.selected?.profileId).toBe('max');
  const { screen } = await renderPooledLimits(pooledLimitsSlice({
    max: { used: 26, limit: 100 }, pro: { used: 150, limit: 200 },
  }, decision), 200);

  const segments = screen.findAllByType(ChartDatum).map(datum => datum.props.datum.value);
  expect(segments.filter(value => value === '25%' || value === '74%')).toEqual(['25%', '74%']);
  expect(screen.getTextContent()).toContain('41%');
});

it('allows the full tightest-account headline to wrap at phone width in Plans', async () => {
  const { screen } = await renderPooledLimits(pooledLimitsSlice({ max: { used: 26, limit: 100 }, pro: { used: 75, limit: null } }), 390, 'plans');
  const figure = screen.findAllByType(ChartDatum).find(node => node.props.testID === 'capacity.tightest-datum');
  const title = figure?.props.datum.label.split(' · ')[0];
  const headline = screen.findAll(node => typeof node.type === 'string'
    && node.props.children === t('usage.board.plans.capacityTightestUnit', { name: title })).at(0);
  expect(headline).toBeDefined();
  expect(headline?.props.numberOfLines).toBeUndefined();
});

it('distinguishes accounts with their usage switched off from unreported limits on Overview', async () => {
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
  const { UsagePageCaptionHost } = await import('./usageBodyKit');
  const fixture = pooledLimitsSlice({ max: { used: 26, limit: 100 } });
  const service = { pluginId: 'happier.agent.antigravity', localId: 'antigravity-account' };
  const ref = (accountId: string) => ({ service, accountId });
  const previous = storage.getState().settings.connectedServicesAccountUsageReadsByServiceIdV1;
  storage.getState().applySettingsLocal({ connectedServicesAccountUsageReadsByServiceIdV1: {
    [buildQualifiedConnectedAccountLocalSubjectId(ref('on'))]: true,
  } });
  try {
    const slice = { ...fixture.slice, sources: [...fixture.slice.sources, ...['off', 'on'].map(accountId => ({
      source: `quota:${createCanonicalJsonSigningInput({ bindingKind: 'account', ref: ref(accountId) })}`,
      status: 'not_loaded' as const,
    }))] };
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
      <WidgetFrameBodyRowsContext.Provider value={5}>
        <UsagePageCaptionHost metric={null} basisSaid={false} layoutId="overview">
          <UsageCapacityWidget id="usage_capacity" {...fixture} slice={slice} serverId="home" testID="capacity" />
        </UsagePageCaptionHost>
      </WidgetFrameBodyRowsContext.Provider>
    </InjectedAuthProvider>);
    expect(screen.findHostByTestId('capacity.account.on')?.props.accessibilityLabel).toContain(t('usage.board.plans.cellUnknown'));
    expect(screen.findHostByTestId('capacity.account.off')?.props.accessibilityLabel).toContain(t('connectedServicesSettings.usageOff'));
  } finally {
    storage.getState().applySettingsLocal({ connectedServicesAccountUsageReadsByServiceIdV1: previous });
  }
});

it('leads with the tightest account when a pool member has no cap, never with a bare member count', async () => {
  // Pro reports a percentage without a cap, so only Max could be summed: a single segment is no pooled headline.
  const { screen } = await renderPooledLimits(pooledLimitsSlice({ max: { used: 26, limit: 100 }, pro: { used: 75, limit: null } }), 900);
  expect(screen.findHostByTestId('capacity.pooledHeadline')).toBeNull();
  expect(screen.findHostByTestId('capacity.segment.max')).toBeNull();
  expect(screen.getTextContent()).not.toContain(t('usage.board.plans.capacityPooledUnit', { count: 1 }));
  // The allowances cannot be added up, so the figure is the lowest one read and the line names whose it is.
  expect(screen.findAllByType(ChartDatum).find(node => node.props.testID === 'capacity.tightest-datum')?.props.datum.value).toBe('25%');
  expect(screen.findHostByTestId('capacity.accountsLine')).toBeNull();
  expect(screen.findHostByTestId('capacity.cell.max')?.props.accessibilityLabel).toContain('74%');
  expect(screen.findHostByTestId('capacity.cell.pro')?.props.accessibilityLabel).toContain('25%');
});

it('shows the borrowed rows and the selector’s next account only on Plans', async () => {
  const { formatPlanResetPhrase } = await import('./plans/UsagePlanParts');
  const fixture = pooledLimitsSlice({});
  const group = fixture.slice.pools![0]!.group;
  const now = Date.now();
  const resetsAt = now + 86_430_000;
  const candidates = ['team:full', 'team:low'].map((profileId, priority) => ({
    profileId, priority, createdAtMs: 1, enabled: true, leastLimitedScore: priority === 0 ? 100 : 31,
  }));
  const slice = { ...fixture.slice, pools: [{ group, memberAccountIds: candidates.map(row => row.profileId), activeAccountId: null,
    selection: { status: 'available' as const, machineId: 'machine', value: ConnectedServicePoolSelectionGetResponseV1Schema.parse({
      group, observedAtMs: now,
      selection: { selected: candidates[1], reason: 'selected', excluded: [], decisionTrace: {
        activeProfileId: candidates[1]!.profileId, reason: 'selected', strategy: 'least_limited', selectionBasis: 'active_stickiness',
        sticky: true, orderedEligibleCandidates: candidates, candidates: [],
      } },
      borrowedQuota: candidates.map(row => ({ profileId: row.profileId, freshness: { capturedAtMs: now, staleAfterMs: 60_000 },
        windows: [{ meterId: 'weekly', label: 'Weekly', windowDurationMs: 604_800_000,
          remainingPct: row.leastLimitedScore, resetsAt }] })),
    }) },
  }] };
  const borrowed = { ...fixture, slice, model: { ...fixture.model, slice } };
  const { screen } = await renderPooledLimits(borrowed, 390, 'plans');
  expect(screen.findAllByType(ChartDatum).find(node => node.props.testID === 'capacity.tightest-datum')?.props.datum.value).toBe('31%');
  const low = screen.findHostByTestId('capacity.cell.team:low')?.props.accessibilityLabel?.split(',')[0];
  expect(low).toBeTruthy();
  expect(screen.getTextContent()).toContain(t('usage.board.plans.limitsNextUnit', { name: low! }));
  expect(screen.findHostByTestId('capacity.pooledHeadline')).toBeNull();
  expect(screen.getTextContent()).toContain('100%');
  expect(screen.getTextContent()).toContain('Weekly');
  expect(screen.getTextContent()).toContain(`Weekly · ${formatPlanResetPhrase(resetsAt, now)}`);
  const elsewhere = await renderPooledLimits(borrowed, 390, 'overview');
  expect(elsewhere.screen.findHostByTestId('capacity.nextAccount')).toBeNull();

  const { UsageResetPlannerWidget } = await import('./UsageResetPlannerWidget');
  const renderSchedule = (resetsAt: number | null) => {
    const pool = slice.pools[0]!;
    const selection = pool.selection;
    const value = selection.value;
    if (!value || !('selection' in value)) throw new Error('Expected admitted borrowed quota');
    const scheduleSlice = { ...slice, pools: [{ ...pool, selection: { ...selection,
      value: ConnectedServicePoolSelectionGetResponseV1Schema.parse({
        ...value, borrowedQuota: value.borrowedQuota?.map(row => ({ ...row,
          windows: row.windows.map(window => ({ ...window, resetsAt })),
        })),
      }),
    } }] };
    return renderScreen(<InjectedAuthProvider credentials={null}>
      <UsageResetPlannerWidget id="usage_resets" model={borrowed.model} slice={scheduleSlice}
        query={borrowed.query} serverId="home" testID="borrowedReset" />
    </InjectedAuthProvider>);
  };
  const scheduled = await renderSchedule(resetsAt);
  expect(scheduled.findByTestId('borrowedReset.list.0')).toBeTruthy();
  await scheduled.unmount();
  const settledEmpty = await renderSchedule(null);
  expect(settledEmpty.findByTestId('borrowedReset.noResets')).toBeTruthy();
});

it('includes a stale borrowed allowance in the headline when several pools are shown', async () => {
  const fixture = pooledLimitsSlice({ personal: { used: 10, limit: 100, label: 'Personal' } });
  const original = fixture.slice.pools![0]!.group;
  const now = Date.now();
  const pools = ['team:limited', 'team:spare'].map((profileId, index) => {
    const group = { ...original, groupId: `team-pool-${index}` };
    const candidate = { profileId, priority: 0, createdAtMs: 1, enabled: true, leastLimitedScore: 0.1 };
    return { group, memberAccountIds: [profileId], activeAccountId: null,
      selection: { status: 'available' as const, machineId: 'machine', value: ConnectedServicePoolSelectionGetResponseV1Schema.parse({
        group, observedAtMs: now,
        selection: { selected: candidate, reason: 'selected', excluded: [], decisionTrace: {
          activeProfileId: profileId, reason: 'selected', strategy: 'least_limited', selectionBasis: 'active_stickiness',
          sticky: true, orderedEligibleCandidates: [candidate], candidates: [],
        } },
        borrowedQuota: [{ profileId, freshness: { capturedAtMs: index === 0 ? now - 120_000 : now, staleAfterMs: 60_000 },
          windows: [{ meterId: 'weekly', label: 'Weekly', windowDurationMs: 604_800_000,
            remainingPct: index === 0 ? 10 : 80, resetsAt: now + 86_400_000 }] }],
      }) },
    };
  });
  const slice = { ...fixture.slice, pools };
  const { screen } = await renderPooledLimits({ ...fixture, slice, model: { ...fixture.model, slice } }, 390, 'plans');
  const headline = screen.findAllByType(ChartDatum).find(node => node.props.testID === 'capacity.tightest-datum');
  expect(headline?.props.datum.value).toBe('10%');
  expect(screen.getTextContent()).toContain(t('usage.board.plans.cellStale', { time: formatMoment(now - 120_000, now) }));
});

it.each([['large', 1180], ['medium', 480]] as const)('says "no allowance reported" once when every account reported none, with no track and no per-cell copy (%s, C93-1, C93-10)', async (size, width) => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const quota = ['studio', 'research'].map((accountId) => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: Date.now(), fetchedAtMs: Date.now(), staleAfterMs: 600_000,
        source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [], planLabel: null, accountLabel: accountId },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  });
  const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: quota } }, bundledUsageModelPriceCatalog).results[0]!;
  const model = { requestedQuery: null, shownQuery: null, slice, pending: false, error: null,
    freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} } satisfies UsageWidgetBodyModel;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <WidgetPresentationProvider value={{ size, footprint: { columns: 2, columnSpan: 2, rowSpan: 2, width: 'full', height: 'regular' },
      geometry: { width, height: 640 } }}>
      <UsageCapacityWidget id="usage_capacity" model={model} slice={slice} query={query} serverId="home" testID="capacity" />
    </WidgetPresentationProvider>
  </InjectedAuthProvider>);
  // One cause, said once on the line above the accounts; each cell stays its account.
  expect(screen.getTextContent().split(t('usage.board.plans.cellNoAllowance'))).toHaveLength(2);
  expect(screen.findHostByTestId('capacity.accountsLine')).not.toBeNull();
  expect(screen.findHostByTestId('capacity.cell.studio')).not.toBeNull();
  expect(screen.findHostByTestId('capacity.cell.research')).not.toBeNull();
  // Nothing to meter draws nothing: no empty track (it reads as 0% left) and no room held for one.
  expect(screen.findHostByTestId('capacity.pooled.track')).toBeNull();
  expect(screen.findHostByTestId('capacity.cell.studio.meterRoom')).toBeNull();
  // A screen reader on one cell still hears its state.
  expect(screen.findHostByTestId('capacity.cell.studio')?.props.accessibilityLabel).toContain(t('usage.board.plans.cellNoAllowance'));
});

it('qualifies the unreported pool once beside a metered pool', async () => {
  const { query, slice, model } = pooledLimitsSlice({
    max: { used: 26, limit: 100 }, pro: { used: 150, limit: 200 },
    studio: { used: 0, limit: 100 }, research: { used: 0, limit: 100 },
  });
  const firstPool = slice.pools![0]!;
  const quota = slice.quota!.map(read => firstPool.memberAccountIds.includes(read.source.ref.accountId)
    ? read : ConnectedServiceQuotaGetResultV1Schema.parse({ ...read, current: { ...read.current, meters: [] } }));
  storage.setState(state => ({ profile: { ...state.profile,
    connectedAccountGroupsV4: [...state.profile.connectedAccountGroupsV4, QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: { ...firstPool.group, groupId: 'unreported' }, displayName: 'Unreported pool',
      incarnation: 'unreported:1', policy: { strategy: 'priority' }, generation: 1, runtimeStateRevision: 1,
      state: {}, members: [], activeConnectedAccountId: null, createdAt: 1, updatedAt: 1,
    })],
  } }));
  const withTwoPools = { ...slice, quota, pools: [firstPool, {
    group: { ...firstPool.group, groupId: 'unreported' }, memberAccountIds: ['studio', 'research'],
    activeAccountId: null, selection: { status: 'pending' as const },
  }] };
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <WidgetPresentationProvider value={{ size: 'large', footprint: { columns: 2, columnSpan: 2, rowSpan: 2, width: 'full', height: 'regular' },
      geometry: { width: 580, height: 640 } }}>
      <UsageCapacityWidget id="usage_capacity" model={model}
        slice={withTwoPools} query={query} serverId="home" testID="capacity" />
    </WidgetPresentationProvider>
  </InjectedAuthProvider>);
  const qualifier = t('usage.board.plans.cellNoAllowance');
  expect(screen.getTextContent()).toContain('74%');
  expect(screen.findHostByTestId('capacity.pool.unreported')).not.toBeNull();
  expect(screen.getTextContent().toLowerCase().split(qualifier.toLowerCase())).toHaveLength(2);
  expect(screen.findHostByTestId('capacity.cell.studio')?.props.accessibilityLabel).toContain(qualifier);
  expect(screen.findHostByTestId('capacity.cell.research')?.props.accessibilityLabel).toContain(qualifier);
});

it('still says "no allowance reported" once when those readings are old (reload 308: cut to "no allowance report…" per cell at 390)', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const query = normalizeUsageQuery({});
  const old = Date.now() - 3_600_000;
  const quota = ['studio', 'research'].map((accountId) => {
    const recordKey = { providerId: 'anthropic', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    return ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service, accountId }, bindingKind: 'account' },
      current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'anthropic', accountSubject: { kind: 'providerSubject', id: accountId },
        observedAtMs: old, fetchedAtMs: old, staleAfterMs: 60_000,
        source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [], planLabel: null, accountLabel: accountId },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
  });
  const slice = resolveUsagePageAggregation({ queries: [query], quota: { status: 'available', value: quota } }, bundledUsageModelPriceCatalog).results[0]!;
  const model = { requestedQuery: null, shownQuery: null, slice, pending: false, error: null,
    freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} } satisfies UsageWidgetBodyModel;
  const { UsageCapacityWidget } = await import('./UsageCapacityWidget');
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
    <WidgetPresentationProvider value={{ size: 'large', footprint: { columns: 2, columnSpan: 2, rowSpan: 2, width: 'full', height: 'regular' },
      geometry: { width: 326, height: 640 } }}>
      <UsageCapacityWidget id="usage_capacity" model={model} slice={slice} query={query} serverId="home" testID="capacity" />
    </WidgetPresentationProvider>
  </InjectedAuthProvider>);
  expect(screen.getTextContent().split(t('usage.board.plans.cellNoAllowance'))).toHaveLength(2);
  expect(screen.findHostByTestId('capacity.accountsLine')).not.toBeNull();
});
