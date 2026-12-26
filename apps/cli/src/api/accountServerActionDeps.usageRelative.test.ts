import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { afterEach, expect, it, vi } from 'vitest';
import fastify, { type FastifyInstance } from 'fastify';
import axios from 'axios';
import { z } from 'zod/mini';
import { createActionExecutor, FeaturesResponseSchema } from '@happier-dev/protocol';
import { normalizeUsageQuery, resolveUsageQueryPeriod } from '@happier-dev/protocol/inputs/usageQuery';
import { UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryRequestSchema, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { resolveUsagePageAggregation, UsageQueryBatchResultSchema } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountServerActionDeps } from './accountServerActionDeps';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';

let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); cleanup = undefined; vi.restoreAllMocks(); });

function serveUsageAccounting(
  app: FastifyInstance,
  read: (query: ReturnType<typeof UsageAnalyticsQueryRequestSchema.parse>) => Promise<Omit<UsageAnalyticsQueryResponse, 'coverage' | 'contributions'>>,
) {
  app.post('/v2/usage/query-batch', async request => {
    const { queries } = UsageAnalyticsQueryBatchRequestSchema.parse(request.body);
    const results = await Promise.all(queries.map(async query => ({
      query,
      value: {
        ...await read(query),
        contributions: [],
        coverage: { status: 'complete', reasons: [], sources: [], missingDimensions: [],
          range: { ...query.dateRange, complete: true }, ranked: [] },
      },
    })));
    return { v: 1, results };
  });
}

it('keeps bound cancellation on a prepared Usage HTTP request', async () => {
  const app = fastify();
  let entered!: () => void;
  let finish!: () => void;
  const reading = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { finish = resolve; });
  serveUsageAccounting(app, async () => {
    entered();
    await held;
    return { v: 1, totals: { eventCount: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } } };
  });
  app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
    settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
  app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
  app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
  app.get('/v1/account/profile', async () => ({ id: 'prepared-account', connectedAccountsV4: [], connectedAccountGroupsV4: [] }));
  cleanup = installAxiosFastifyAdapter({ app, origin: 'http://prepared-usage.test' });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} })));
  const request = axios.request.bind(axios);
  const signals: (AbortSignal | undefined)[] = [];
  // Observe only the genuine HTTP boundary; factory, preparation and Usage remain real.
  vi.spyOn(axios, 'request').mockImplementation(async config => {
    if (new URL(config.url!).pathname === '/v2/usage/query-batch') signals.push(config.signal instanceof AbortSignal ? config.signal : undefined);
    return await request(config);
  });
  const controller = new AbortController();
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'prepared-account',
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.fixture`, encryption: null };
  const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'prepared-home',
    serverApiUrl: 'http://prepared-usage.test', serverIdentityId: 'srv_prepared_usage' }).bindInvocation(controller.signal);
  let running: Promise<unknown> | undefined;
  try {
    const prepared = await executor.prepare('usage.query', { queries: [normalizeUsageQuery({ period: { startMs: 0, endMs: 1_000 },
      includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false })] }, { surface: 'mcp', serverId: 'prepared-home' });
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') throw new Error('Expected a prepared Usage invocation');
    running = prepared.invocation.run();
    await Promise.race([reading, running.then(() => { throw new Error('Usage settled before reaching HTTP'); })]);
    controller.abort(new Error('Prepared Usage caller cancelled'));
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every(signal => signal?.aborted === true)).toBe(true);
  } finally {
    controller.abort(); finish(); await running;
    await app.close();
  }
});

it.each(['cli', 'mcp'] as const)('uses Account night hours for the %s recorded activity query without private Session reads', async surface => {
  const app = fastify();
  let hours: { startHour: number; endHour: number } | null = { startHour: 23, endHour: 7 };
  const reads: string[] = [];
  app.addHook('preHandler', async request => { reads.push(request.url.split('?')[0]!); });
  serveUsageAccounting(app, async () => ({ v: 1, totals: { eventCount: 10,
    tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
    cost: { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' } }, activity: {
      weekdayHourBuckets: [{ weekday: 5, hour: 0, eventCount: 7 }, { weekday: 5, hour: 12, eventCount: 3 }],
    } }));
  app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
  app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: { usageNightHoursV1: hours } }, version: 1 }));
  app.get('/v1/account/profile', async () => ({ id: 'account', connectedAccountsV4: [], connectedAccountGroupsV4: [] }));
  cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage-night.test' });
  const credentials = { token: 'owner-token', encryption: null };
  const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"usage.query": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({
    token: credentials.token, credentials, serverId: 'home', serverHttpBaseUrl: 'http://usage-night.test',
  }) });
  const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 86_400_000 }, timeZoneOffsetMinutes: 120,
    includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false });
  const readSlice = async () => {
    const result = await executor.execute('usage.query', { queries: [query] }, { surface, serverId: 'home' });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    return UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results[0]!;
  };
  if (surface === 'mcp') {
    const summary = await readSlice();
    expect(summary.accounting?.totals.eventCount).toBe(10);
    expect(summary.howYouWork).toBeUndefined();
    expect(summary.incomplete?.omittedSections).toContain('howYouWork');
    expect(reads.filter(path => /^\/v[12]\/sessions(?:\/|$)/.test(path))).toEqual([]);
    await app.close();
    return;
  }
  const readNight = async () => {
    const slice = await readSlice();
    const ui = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value: slice.accounting, status: 'available' }],
      nightHours: hours }, bundledUsageModelPriceCatalog);
    expect(slice.howYouWork?.nightShift).toEqual(ui.results[0]?.howYouWork?.nightShift);
    return slice.howYouWork?.nightShift;
  };
  expect(await readNight()).toEqual({ startHour: 23, endHour: 7, recordedActivityCount: 7, observedBusyMs: null });
  hours = { startHour: 9, endHour: 17 };
  expect(await readNight()).toEqual({ startHour: 9, endHour: 17, recordedActivityCount: 3, observedBusyMs: null });
  hours = null;
  expect(await readNight()).toBeNull();
  expect(reads.filter(path => /^\/v[12]\/sessions(?:\/|$)/.test(path))).toEqual([]);
  await app.close();
});

it.each([
  { scenario: 'published while Accounting is outstanding', includeAccounting: true, observedOffset: 1_999, accountingOffset: 2_000,
    historyOffset: 2_000, quotaStatus: 'available' },
  { scenario: 'expires while the quota read is outstanding', includeAccounting: true, observedOffset: -1, accountingOffset: 100,
    historyOffset: 2_000, quotaStatus: 'stale' },
  { scenario: 'without Accounting demand', includeAccounting: false, observedOffset: -1, accountingOffset: 0,
    historyOffset: 0, quotaStatus: 'available' },
])('pins the relative range and ages quota at settlement: $scenario', async ({
  includeAccounting, observedOffset, accountingOffset, historyOffset, quotaStatus,
}) => {
  const nowMs = Date.UTC(2026, 9, 12, 12);
  let readClockMs = nowMs;
  vi.spyOn(Date, 'now').mockImplementation(() => readClockMs);
  const query = normalizeUsageQuery({ period: { relative: '7days' }, includeAccounting });
  const period = resolveUsageQueryPeriod(query, nowMs);
  const source = { bindingKind: 'account' as const, ref: { service: { pluginId: 'example.usage', localId: 'quota' }, accountId: 'work' } };
  const key = { providerId: 'test', accountSubjectId: 'subject', subjectKind: 'account' as const, quotaScope: 'account' as const };
  const recordId = buildProviderAccountUsageRecordId(key);
  const record = (observedAtMs: number) => ({ content: { t: 'plain', v: ProviderAccountUsageSnapshotV1Schema.parse({
    v: 1, recordId, recordKey: key, providerId: 'test', accountSubject: { kind: 'providerSubject', id: 'subject' },
    observedAtMs, fetchedAtMs: observedAtMs, staleAfterMs: 1_000, source: 'providerHttp',
    confidence: 'confirmed', state: 'loaded_data', meters: [],
  }) }, metadata: { fetchedAt: observedAtMs, staleAfterMs: 1_000, status: 'ok' }, sources: [source] });
  // The pre-query observation belongs to the pinned history, even when Home
  // publishes a new head after the query start.
  const initialObservedAt = nowMs - 1;
  let headObservedAt = initialObservedAt;
  const requests: ReturnType<typeof UsageAnalyticsQueryRequestSchema.parse>[] = [];
  const historyRanges: unknown[] = [];
  const app = fastify();
  serveUsageAccounting(app, async query => {
    requests.push(query);
    // Move the clock and publish any new head before Accounting is answered.
    readClockMs = nowMs + accountingOffset;
    headObservedAt = nowMs + observedOffset;
    return { v: 1, totals: { eventCount: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } } };
  });
  app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
  app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
  app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
  app.get('/v1/account/profile', async () => ({ id: 'account', connectedAccountsV4: [{ ref: source.ref, status: 'connected',
    authenticationModeId: null, revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
    configurationReady: true, configurationRevision: '1', scopes: [] }], connectedAccountGroupsV4: [] }));
  app.get('/v4/connect/qualified/provider-account-usage/sources/resolve', async () => ({ source, recordId,
    providerAccountId: 'subject', fetchedAt: headObservedAt, staleAfterMs: 1_000 }));
  app.get('/v4/connect/qualified/provider-account-usage/record', async () => record(headObservedAt));
  app.get('/v4/connect/qualified/provider-account-usage/history', async request => {
    const encoded = z.object({ query: z.string() }).parse(request.query);
    const historyRequest = z.looseObject({ history: z.looseObject({ range: z.object({ startAtMs: z.number(), endAtMs: z.number() }) }) }).parse(JSON.parse(encoded.query));
    historyRanges.push(historyRequest.history.range);
    // The older head crosses its TTL only while the quota answer is in flight.
    readClockMs = nowMs + historyOffset;
    return { entries: [{ id: 'history', observedAtMs: initialObservedAt, record: record(initialObservedAt) }], nextCursor: null };
  });
  app.post('/v2/pending/reset-starts/read', async () => ({ entries: [] }));
  cleanup = installAxiosFastifyAdapter({ app, origin: 'http://usage-relative.test' });
  const credentials = { token: 'owner-token', encryption: null };
  const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"usage.query": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createUnavailableActionTransportDeps(), ...createAccountServerActionDeps({ token: credentials.token, credentials,
    serverId: 'home', serverHttpBaseUrl: 'http://usage-relative.test' }) });
  const result = await executor.execute('usage.query', { queries: [query] }, { surface: 'cli', serverId: 'home' });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  const slice = UsageQueryBatchResultSchema.parse(result.ok ? result.result : undefined).results[0]!;
  expect(requests.map(request => request.dateRange)).toEqual(includeAccounting ? [period,
    { startMs: period.startMs! - (period.endMs! - period.startMs!), endMs: period.startMs }] : []);
  expect(historyRanges).toEqual([{ startAtMs: period.startMs, endAtMs: period.endMs }]);
  expect(slice.requestedQuery.period).toEqual({ relative: '7days' });
  expect(slice.shownQuery.period).toEqual({ relative: '7days' });
  expect(slice.quota?.[0]?.history?.entries).toHaveLength(1);
  expect(slice.quota?.[0]?.current?.observedAtMs).toBe(nowMs + observedOffset);
  for (const coverage of [slice.sources.find(state => state.source === 'quota'),
    slice.sources.find(state => state.source.startsWith('quota:'))]) {
    expect(coverage).toMatchObject({ status: quotaStatus, asOfMs: nowMs + observedOffset });
  }
  if (includeAccounting) expect(slice.comparison?.query.period).toEqual(requests[1]!.dateRange);
  else expect(slice).not.toHaveProperty('comparison');
});
