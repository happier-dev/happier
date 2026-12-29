import { describe, expect, it, vi } from 'vitest';
import * as coachEvaluation from './coach/evaluateUsageCoach.js';
import { getUsageQueryKey, normalizeUsageQuery, resolveUsageQueryPeriod, usageQueryToAnalyticsRequest, type UsageQuery } from '../inputs/usageQuery.js';
import { UsageAnalyticsQueryResponseSchema, UsageAnalyticsSourceCoverageSchema, type UsageAnalyticsQueryResponse } from './usageAnalyticsContracts.js';
import { readUsageAgentAccountingCalendar, projectUsageQuotaAccountSources, projectUsageQuotaCoverage, projectUsagePoolRoster, resolveUsageQuotaPageAggregation, resolveUsagePageAggregation, resolveUsagePageAccountingRequests, projectUsageAccountingSnapshotPrices, projectUsageAccountingSnapshotCalendar, retainUsageQueryResultReferences, UsageQueryBatchResultSchema, withdrawUsageQueryWork, readUsageSharedQuotaByQuery, mergeUsageSharedQuota, type UsageWorkSourceSnapshot } from './resolveUsagePageAggregation.js';
import type { UsageWorkEvidence } from './usageOutcomeAllocation.js';
import { buildProviderAccountUsageRecordId } from '../connect/providerAccountUsagePrimitives.js';
import { ConnectedServiceQuotaGetResultV1Schema } from '../connect/providerAccountUsageHistorySchemasV1.js';
import { projectUsagePlanInsights } from './usagePlanInsights.js';
import { USAGE_COACH_DETECTOR_IDS } from './coach/coachDetectorIds.js';
import { bundledUsageModelPriceCatalog } from './usageModelPriceCatalog.js';
import { readUsageScopeOptions } from './usageFilterOptions.js';
import { projectSessionUsageWorkEvidence, projectUsageQueryWorkEvidence } from './usageWorkEvidence.js';
import { RPC_ERROR_CODES } from '../rpc/errors.js';
import { projectUsageAnalyticsSummary, repriceUsageAnalyticsResponse } from './usageCost.js';
import { projectUsageAnalyticsResponseDemand } from './usageAnalyticsDemandProjection.js';

const tokens = { input: 12, output: 4, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 16 };
const accounting = UsageAnalyticsQueryResponseSchema.parse({
  v: 1, totals: { eventCount: 1, tokens, cost: { reportedUsd: 0.02, estimatedUsd: 0, currency: 'USD' } },
});

it('withdraws only the refused Session from a shared Work answer and preserves accounted usage', () => {
  const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeWorkEvidence: true, workProjection: 'detail' });
  const sessionIds = ['refused', 'allowed'];
  const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, contributions: sessionIds.map(sessionId => ({
    id: sessionId, observedAtMs: 150, sessionId, turnId: 'turn', agentId: 'claude', modelId: null,
    machineId: null, projectKey: null, workspaceId: null, source: 'runtime', tokens, cost: accounting.totals.cost,
  })) });
  const evidence: UsageWorkEvidence[] = sessionIds.map((sessionId, index) => ({
    sessionId, turnId: 'turn', repositoryKey: 'repo', checkpointRef: 'checkpoint',
    checkpointCommitSha: 'a'.repeat(40), commitSha: 'b'.repeat(40), attributionScope: 'no_happier_checkpoint_overlap_observed',
    pullRequest: { provider: { id: 'forge', kind: 'github', displayName: 'Forge', baseUrl: 'https://github.com',
      nameWithOwner: 'owner/repo', urlSafety: { allowedSchemes: ['https:'] } },
      number: index + 1, title: sessionId, url: `https://github.com/owner/repo/pull/${index + 1}`,
      baseBranch: 'main', headBranch: sessionId, state: 'merged' },
  }));
  const branchEvidence = evidence.map(({ pullRequest, ...checkpoint }) => ({
    ...checkpoint, branch: { ref: `refs/heads/${pullRequest.headBranch}`, headSha: checkpoint.commitSha },
  }));
  const source: UsageWorkSourceSnapshot = { query, status: 'partial', asOfMs: 250, evidence, branchEvidence,
    pullRequestReadSessions: sessionIds };
  const first = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, status: 'available', value }],
    work: [source] }, bundledUsageModelPriceCatalog);
  expect(first.results[0]!.work?.outcomes).toHaveLength(2);
  expect(first.results[0]!.workSummary?.pullRequestsRead).toBe(true);
  const { slice, source: retained } = withdrawUsageQueryWork(first.results[0]!, { sessionIds, source }, new Set(['refused']));
  expect(slice.accounting).toBe(first.results[0]!.accounting);
  expect(slice.work?.outcomes).toEqual([first.results[0]!.work?.outcomes[1]]);
  expect(slice.work?.branches).toEqual([first.results[0]!.work?.branches.find(row => row.branch.ref === 'refs/heads/allowed')]);
  expect(slice.workSummary ?? {}).not.toHaveProperty('pullRequestsRead');
  expect(slice.workSummary ?? {}).not.toHaveProperty('mergedPrCount');
  expect(slice.sources).toContainEqual({ source: 'work', status: 'partial', errorCode: 'work_evidence_failed',
    asOfMs: 250, unreadSessions: { not_entitled: 1 } });
  expect(retained?.evidence).toEqual([evidence[1]]);
  expect(retained?.branchEvidence).toEqual([branchEvidence[1]]);
  expect(retained?.pullRequestReadSessions).toEqual(['allowed']);
  expect(UsageQueryBatchResultSchema.safeParse({ ...first, results: [slice] }).success).toBe(true);

  const beforeRefusal: UsageWorkSourceSnapshot = { ...source, unreadSessions: { timed_out: 1, failed: 1 },
    unreadBySession: [['refused', 'timed_out'], ['allowed', 'failed']] };
  const hadUnread = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, status: 'available', value }],
    work: [beforeRefusal] }, bundledUsageModelPriceCatalog);
  const corrected = withdrawUsageQueryWork(hadUnread.results[0]!, { sessionIds, source: beforeRefusal }, new Set(['refused']));
  expect(corrected.slice.sources.find(row => row.source === 'work')?.unreadSessions).toEqual({ not_entitled: 1, failed: 1 });
});

it('projects producer coverage into distinct source states with the freshest observation', () => {
  const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 }, includeQuota: false });
  const sources = Array.from({ length: 100 }, (_, index) => UsageAnalyticsSourceCoverageSchema.parse({
    source: 'claude-sdk-result', path: 'runtime', status: 'partial', machineId: `machine-${index}`,
    eventCount: 1, asOfMs: index,
  }));
  sources.push({ ...sources[0]!, status: 'error', asOfMs: 50 });
  const value = { ...accounting, coverage: { status: 'partial' as const, reasons: [], missingDimensions: [], sources,
    range: { complete: false } } };
  const result = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }] }, bundledUsageModelPriceCatalog);
  expect(result.results[0]?.sources.filter(source => source.source === 'claude-sdk-result')).toEqual([
    { source: 'claude-sdk-result', status: 'partial', asOfMs: 99 },
    { source: 'claude-sdk-result', status: 'error', asOfMs: 50 },
  ]);
});

it('evaluates no Coach detectors for chart demand while retaining Session interval facts', () => {
  const evaluations = vi.spyOn(coachEvaluation, 'evaluateUsageCoach');
  try {
    const chart = normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 }, includeSessionEvidence: true, includeCoach: false });
    const read = (query: typeof chart) => resolveUsagePageAggregation({ queries: [query], nowMs: 1000,
      accounting: [{ query, value: accounting, status: 'available', asOfMs: 1000 }],
      howYouWork: [{ query, asOfMs: 1000, detail: { status: 'available', facts: [{ workId: 'work', evidenceId: 'turn',
        agentId: 'codex', machineId: null, kind: 'busy', startMs: 100, endMs: 400 }] } }] }, bundledUsageModelPriceCatalog).results[0]!;
    const first = read(chart);
    expect(evaluations.mock.calls.length).toBe(0);
    expect(first.coach).toBeUndefined();
    expect(first.howYouWork?.intervals?.agentTimeMs).toBe(300);
    const coach = read(normalizeUsageQuery({ ...chart, includeCoach: true }));
    expect(evaluations.mock.calls.length).toBe(1);
    expect(coach.coach).toBeDefined();
    expect(coach.howYouWork?.intervals?.agentTimeMs).toBe(300);
  } finally { evaluations.mockRestore(); }
});

it('delivers an available empty quota result after an admitted source settles', () => {
  const query = normalizeUsageQuery({ includeAccounting: false, includeQuota: true });
  const quota = projectUsageQuotaCoverage([
    { value: null, state: { source: 'quota:admitted', status: 'available' } },
  ], 'available');
  const page = UsageQueryBatchResultSchema.parse(resolveUsagePageAggregation({
    queries: [query], quota,
  }, bundledUsageModelPriceCatalog));
  expect(page.results[0]).toMatchObject({
    quota: [],
    pending: false,
    sources: expect.arrayContaining([
      { source: 'quota', status: 'available' }, { source: 'quota:admitted', status: 'available' },
    ]),
  });
});

it.each([false, true])('does not attach or await undemanded quota sources (accounting %s)', includeAccounting => {
  const query = normalizeUsageQuery({ includeAccounting, includeQuota: false, includeComparison: false,
    includeSessionEvidence: false, includeWorkEvidence: false });
  const slice = resolveUsagePageAggregation({ queries: [query], nowMs: 1000,
    accounting: [{ query, value: accounting, status: 'available', asOfMs: 1000 }],
    quota: { status: 'pending', value: [] },
    sources: [{ source: 'quota:other-visible-widget', status: 'pending' }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  expect(slice.quota).toBeUndefined();
  expect(slice.pools).toBeUndefined();
  expect(slice.sources.filter(source => source.source.startsWith('quota'))).toEqual([]);
  expect(slice.pending).toBe(false);
});

it.each([false, true])('uses the selected All calendar bounds in rich and compact snapshots (compact %s)', compact => {
  const endMs = Date.parse('2026-10-22T12:00:00Z');
  const observedAtMs = Date.parse('2026-10-21T23:00:00Z');
  const query = normalizeUsageQuery({ period: { relative: 'all' }, timeZoneOffsetMinutes: 120,
    includeActivity: true, includeModelTimeline: true, includeWorkEvidence: false, includeSessionEvidence: false });
  const rich = UsageAnalyticsQueryResponseSchema.parse({ ...accounting,
    contributions: [{ id: 'selected', observedAtMs, sessionId: null, turnId: null, agentId: 'codex', modelId: null,
      machineId: null, projectKey: null, workspaceId: null, source: null, tokens, cost: accounting.totals.cost }],
    coverage: { status: 'complete', reasons: [], missingDimensions: [], ranked: [],
      range: { startMs: 0, endMs, complete: true }, sources: [] } });
  const value = compact ? projectUsageAnalyticsSummary(rich, usageQueryToAnalyticsRequest(query, endMs)) : rich;
  const snapshot = projectUsageAccountingSnapshotCalendar({ query, period: { endMs }, value, status: 'available' });
  expect(snapshot.agentCalendarAccounting!.period).toEqual({ startMs: Date.parse('2026-10-21T22:00:00Z'), endMs });
  expect(snapshot.agentCalendarAccounting!.projection.days.map(day => day.date)).toEqual(['2026-10-22']);
  const page = resolveUsagePageAggregation({ queries: [query], accounting: [snapshot], nowMs: endMs }, bundledUsageModelPriceCatalog);
  expect(UsageQueryBatchResultSchema.safeParse(page).success).toBe(true);
  const result = page.results[0]!;
  expect(result.howYouWork!.agentCalendar!.days.map(day => day.date)).toEqual(['2026-10-22']);
  expect(result.comparison).toBeUndefined();
});

it.each([false, true])('keeps earlier private days and weekly accounting when composing an All calendar (compact %s)', compact => {
  const observedAtMs = Date.parse('1970-01-13T12:00:00Z');
  const endMs = Date.parse('1970-01-15T12:00:00Z');
  for (const firstPrivateDay of ['1970-01-08', '1970-01-12']) {
    const startMs = Date.parse(`${firstPrivateDay}T00:00:00Z`);
    const query = normalizeUsageQuery({ period: { relative: 'all' }, includeActivity: true,
      includeModelTimeline: true, includeWorkEvidence: false, includeSessionEvidence: true });
    const rich = UsageAnalyticsQueryResponseSchema.parse({ ...accounting,
      contributions: [{ id: 'selected', observedAtMs, sessionId: 'session', turnId: 'turn', agentId: 'codex', modelId: null,
        machineId: 'machine', projectKey: null, workspaceId: null, source: 'runtime',
        sourceContext: { path: 'runtime', execution: 'happier' }, tokens, cost: accounting.totals.cost }],
      coverage: { status: 'complete', reasons: [], missingDimensions: [], ranked: [],
        range: { startMs: 0, endMs, complete: true }, sources: [{ source: 'runtime', path: 'runtime', machineId: 'machine',
          status: 'available', historyComplete: true, eventCount: 1 }] } });
    const read = (requested: typeof query) => {
      const period = resolveUsageQueryPeriod(requested, endMs);
      const value = compact ? projectUsageAnalyticsSummary(rich, usageQueryToAnalyticsRequest(requested, endMs)) : rich;
      const page = resolveUsagePageAggregation({ queries: [requested], nowMs: endMs,
        accounting: [{ query: requested, period, value, status: 'available' }],
        howYouWork: [{ query: requested, detail: { status: 'available', facts: [{ workId: 'work', evidenceId: 'turn',
          agentId: 'codex', machineId: null, kind: 'busy', startMs: startMs + 1_000, endMs: startMs + 2_000 }] } }],
      }, bundledUsageModelPriceCatalog);
      expect(UsageQueryBatchResultSchema.safeParse(page).success).toBe(true);
      return page.results[0]!;
    };
    const bounded = read(query);
    const explicit = read(normalizeUsageQuery({ ...query, period: { startMs: 0, endMs } }));
    const calendar = bounded.howYouWork!.agentCalendar!;
    const previous = explicit.howYouWork!.agentCalendar!;
    expect(calendar.period).toEqual({ startMs, endMs });
    expect(calendar.days[0]!.date).toBe(firstPrivateDay);
    expect(calendar.days).toHaveLength(firstPrivateDay === '1970-01-08' ? 8 : 4);
    expect(calendar.periodSummary.totals.tokens).toBe(tokens.total);
    expect(calendar.periodSummary.totals.busyMs).toBe(1_000);
    expect(calendar.days[0]!.totals.busyMs).toBe(1_000);
    expect(calendar.days.find(day => day.date === '1970-01-13')!.totals.tokens).toBe(tokens.total);
    expect(calendar.weeks).toHaveLength(firstPrivateDay === '1970-01-08' ? 2 : 1);
    expect(new Set(calendar.weeks.map(week => week.startMs)).size).toBe(calendar.weeks.length);
    expect(calendar.weeks[0]!.startMs).toBe(startMs);
    expect(calendar.weeklyAgentMix.map(week => [week.startMs, week.endMs])).toEqual(calendar.weeks.map(week => [week.startMs, week.endMs]));
    expect(calendar.weeklyAgentMix.flatMap(week => week.mix)).toEqual(previous.weeklyAgentMix.flatMap(week => week.mix));
    expect(previous.period).toEqual({ startMs: 0, endMs });
    expect(previous.days).toHaveLength(15);
    expect(bounded.howYouWork!.intervals).toEqual(explicit.howYouWork!.intervals);
    expect(bounded.coach?.period).toEqual(explicit.coach?.period);
    expect(bounded.planInsights).toEqual(explicit.planInsights);
  }
});

it('keeps admitted compact daily tokens when private detail settles with an equivalent fresh accounting response', () => {
  const endMs = Date.parse('2026-12-14T12:00:00Z');
  const observedAtMs = endMs - 3_600_000;
  const query = normalizeUsageQuery({ period: { relative: '7days' }, includeActivity: true,
    includeComparison: false, includeWorkEvidence: false, includeSessionEvidence: true, includeCoach: false });
  const request = usageQueryToAnalyticsRequest(query, endMs);
  const contributions = [{ id: 'measured', observedAtMs, sessionId: 'session', turnId: 'turn', agentId: 'codex',
    modelId: null, machineId: null, projectKey: null, workspaceId: null, source: null, tokens, cost: accounting.totals.cost }];
  const readAccounting = () => projectUsageAnalyticsSummary(UsageAnalyticsQueryResponseSchema.parse({ ...accounting, contributions,
    coverage: { status: 'partial', reasons: [], missingDimensions: [], ranked: [], sources: [],
      range: { ...request.dateRange, complete: false } },
  }), request);
  const first = resolveUsagePageAggregation({ queries: [query], nowMs: endMs,
    accounting: [{ query, value: readAccounting(), status: 'available' }],
    howYouWorkProgress: new Map([[getUsageQueryKey(query), { pending: true }]]),
  }, bundledUsageModelPriceCatalog);
  const replacement = readAccounting();
  expect(replacement.contributions).toBeUndefined();
  const settled = resolveUsagePageAggregation({ queries: [query], nowMs: endMs, previous: first,
    accounting: [{ query, value: replacement, status: 'available' }],
    howYouWork: [{ query, detail: { status: 'partial', facts: [{ workId: 'work', evidenceId: 'turn', agentId: 'codex',
      machineId: null, kind: 'busy', startMs: observedAtMs - 1_000, endMs: observedAtMs }] } }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  expect(settled.howYouWork?.agentCalendar?.periodSummary.totals).toMatchObject({ tokens: 16, busyMs: 1_000 });
});

it('retains equal public projections when a source wrapper carries a different private projection identity', () => {
  const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 1_000 }, includeComparison: false,
    includeActivity: false, includeTranscriptEvidence: false, includeWorkEvidence: false });
  let factVisits = 0;
  const facts = [{ get workId() { factVisits++; return 'work'; }, evidenceId: 'turn', agentId: 'codex',
    machineId: null, kind: 'busy' as const, startMs: 100, endMs: 200 }];
  const inputs = { queries: [query], nowMs: 1_000,
    accounting: [{ query, status: 'available' as const, value: accounting }],
    howYouWork: [{ query, detail: { status: 'available' as const, facts } }] };
  const original = resolveUsagePageAggregation(inputs, bundledUsageModelPriceCatalog);
  const source = original.results[0]!;
  // In-process source wrappers carry the private admission symbol alongside
  // public facts. Its calculation value can differ from the published identity.
  const wrapped = { ...original, results: [{ ...source, howYouWork: { ...source.howYouWork! } }] };
  expect(wrapped.results[0]!.howYouWork).toEqual(source.howYouWork);
  expect(wrapped.results[0]!.howYouWork).not.toBe(source.howYouWork);
  const retained = retainUsageQueryResultReferences(original, wrapped);
  expect(retained, 'equal public facts must retain the already published batch').toBe(wrapped);
  factVisits = 0;
  const changed = resolveUsagePageAggregation({ ...inputs, previous: retained,
    quota: { status: 'pending', asOfMs: 2_000 } }, bundledUsageModelPriceCatalog);
  expect(changed.results[0]!.howYouWork).toBe(wrapped.results[0]!.howYouWork);
  expect(changed.results[0]!.sources).toContainEqual({ source: 'quota', status: 'pending', asOfMs: 2_000 });
  expect(factVisits, 'independent quota progress must not traverse retained Work facts').toBe(0);
  const realChange = resolveUsagePageAggregation({ ...inputs, previous: changed,
    howYouWork: [{ query, detail: { status: 'available', facts: [{ ...facts[0]!, endMs: 300 }] } }] }, bundledUsageModelPriceCatalog);
  expect(realChange.results[0]!.howYouWork!.intervals!.agentTimeMs).toBe(200);
});

it('does not derive Coach facts for accounting-only queries, while evidence queries retain Coach', () => {
  const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 1_000 }, includeContributions: true, includeSessionEvidence: false,
    includeTranscriptEvidence: false, includeWorkEvidence: false });
  const detailed = normalizeUsageQuery({ ...query, includeSessionEvidence: true });
  const value = repriceUsageAnalyticsResponse(UsageAnalyticsQueryResponseSchema.parse({ ...accounting,
    contributions: Array.from({ length: 128 }, (_, index) => ({ id: String(index), observedAtMs: 100,
      sessionId: 's', turnId: String(index), agentId: null, modelId: 'model', machineId: null, projectKey: null,
      workspaceId: null, source: null, eventCount: 1, tokens, tokenCategories: tokens, cost: accounting.totals.cost })),
    priceCatalog: { ...bundledUsageModelPriceCatalog, models: { model: { inputUsdPerMillion: 1, outputUsdPerMillion: 2 } } },
  }), { ...bundledUsageModelPriceCatalog, models: { model: { inputUsdPerMillion: 1, outputUsdPerMillion: 2 } } });
  let lookups = 0;
  value.priceCatalog!.models = new Proxy(value.priceCatalog!.models, {
    get(target, key, receiver) { lookups++; return Reflect.get(target, key, receiver); },
  });
  const project = (queries: typeof query[]) => resolveUsagePageAggregation({ queries,
    accounting: queries.map(query => ({ query, status: 'available' as const, value, asOfMs: 1_000 })) }, bundledUsageModelPriceCatalog);
  const compact = project([query]).results[0]!;
  expect(compact.accounting?.totals.tokens.total).toBe(value.totals.tokens.total);
  expect(compact.coach).toBeUndefined();
  expect(lookups).toBe(0);
  expect(project([detailed]).results[0]!.coach?.evaluations).toHaveLength(USAGE_COACH_DETECTOR_IDS.length);
});

describe('resolveUsagePageAggregation', () => {
  it('conserves rounded public fact operands at query admission without rounding selected raw money', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 900 }, includeComparison: false,
      includeQuotaHistory: false, includeInsights: true, includeActivity: false, includeSeries: false,
      includeLeaders: false, includeModelTimeline: false, includeMessageStats: false,
      includeSessionEvidence: true, includeTranscriptEvidence: true, includeWorkEvidence: true,
      workProjection: 'detail', breakdown: ['agent'] });
    const contributions = [0.10000000000000002, 0.2, 0.3].map((reportedUsd, index) => ({
      id: `fraction-${index}`, eventCount: 1, observedAtMs: 150, sessionId: null, turnId: null,
      agentId: 'codex', modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'runtime', tokens,
      cost: { reportedUsd, estimatedUsd: 0, currency: 'USD',
        costSource: index === 2 ? 'provider_reported_api_equivalent' as const : 'provider_reported' as const },
    }));
    const value = repriceUsageAnalyticsResponse({ ...accounting, contributions, totals: { ...accounting.totals, eventCount: 3,
      tokens: { ...tokens, input: 36, output: 12, total: 48 } } }, bundledUsageModelPriceCatalog);
    const batch = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }] }, bundledUsageModelPriceCatalog);
    for (const candidate of [batch, JSON.parse(JSON.stringify(batch))]) {
      const admitted = UsageQueryBatchResultSchema.safeParse(candidate);
      expect(admitted.success, JSON.stringify(admitted.error?.issues.map(issue => ({ code: issue.code, path: issue.path })))).toBe(true);
    }
    expect(batch.results[0]!.accounting!.totals.cost.effectiveUsd).toBe(0.6);
    const serialized = JSON.parse(JSON.stringify(batch));
    serialized.results[0].costFactTotals[0].amountUsd = 1;
    expect(UsageQueryBatchResultSchema.safeParse(serialized).success).toBe(false);
  });

  it('reads only the requested population when no comparison is consumed', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    expect(resolveUsagePageAccountingRequests([query], 200)).toHaveLength(2);
    const currentOnly = normalizeUsageQuery({ ...query, includeComparison: false });
    expect(resolveUsagePageAccountingRequests([currentOnly], 200)).toEqual([currentOnly]);
    expect(resolveUsagePageAggregation({ queries: [currentOnly] }, bundledUsageModelPriceCatalog).results[0]).not.toHaveProperty('comparison');
  });
  it('keeps a rolling retained accounting answer with its witnessed comparison until replacement settles', () => {
    const nowMs = Date.parse('2026-11-07T12:00:00Z');
    const query = normalizeUsageQuery({ period: { relative: '30days' }, includeSessionEvidence: false,
      includeWorkEvidence: false, includeActivity: false, includeModelTimeline: false });
    const withCoverage = (atMs: number) => UsageAnalyticsQueryResponseSchema.parse({ ...accounting,
      coverage: { status: 'complete', reasons: [], missingDimensions: [], ranked: [], sources: [],
        range: { ...resolveUsageQueryPeriod(query, atMs), complete: true } } });
    const oldComparison = resolveUsagePageAccountingRequests([query], nowMs)[1]!;
    const initial = resolveUsagePageAggregation({ queries: [query], nowMs, accounting: [
      { query, period: resolveUsageQueryPeriod(query, nowMs), value: withCoverage(nowMs), status: 'available' },
      { query: oldComparison, value: accounting, status: 'available' },
    ] }, bundledUsageModelPriceCatalog);
    const prior = UsageQueryBatchResultSchema.parse(initial).results[0]!;
    expect(prior.comparison?.accounting).toBeDefined();
    const laterMs = nowMs + 1_000;
    const newComparison = resolveUsagePageAccountingRequests([query], laterMs)[1]!;
    expect(newComparison.period).not.toEqual(oldComparison.period);
    const pending = resolveUsagePageAggregation({ queries: [query], nowMs: laterMs, previous: initial, accounting: [
      { query, period: resolveUsageQueryPeriod(query, laterMs), value: prior.accounting, status: 'pending' },
      { query: newComparison, status: 'pending' },
      { query: oldComparison, value: prior.comparison!.accounting, status: 'pending' },
    ] }, bundledUsageModelPriceCatalog);
    const retained = UsageQueryBatchResultSchema.parse(pending).results[0]!;
    expect(retained.accounting).toEqual(prior.accounting);
    expect(retained.comparison?.query).toEqual(oldComparison);
    expect(retained.comparison?.accounting).toEqual(prior.comparison!.accounting);
    const settled = resolveUsagePageAggregation({ queries: [query], nowMs: laterMs, previous: pending, accounting: [
      { query, period: resolveUsageQueryPeriod(query, laterMs), value: withCoverage(laterMs), status: 'available' },
      { query: newComparison, value: accounting, status: 'available' },
    ] }, bundledUsageModelPriceCatalog);
    const replacement = UsageQueryBatchResultSchema.parse(settled).results[0]!;
    expect(replacement.comparison?.query).toEqual(newComparison);
    expect(replacement.comparison?.accounting).toBeDefined();
  });
  it('preserves operation update requirements beside usable accounting in the public Usage result', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const updateRequired = { kind: 'update_required' as const, operation: 'session.detail', component: 'server' as const,
      reason: 'session_read_batch_unsupported' };
    const result = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, status: 'available', value: accounting }],
      work: [{ query, status: 'unsupported', errorCode: 'update_required', updateRequired }],
      howYouWork: [{ query, errorCode: 'update_required', updateRequired }] }, bundledUsageModelPriceCatalog);
    const slice = UsageQueryBatchResultSchema.parse(result).results[0]!;
    expect(slice.accounting?.totals).toEqual(accounting.totals);
    for (const source of ['work', 'how_you_work']) expect(slice.sources).toContainEqual(expect.objectContaining({
      source, errorCode: 'update_required', updateRequired }));
    const recovered = UsageQueryBatchResultSchema.parse(resolveUsagePageAggregation({ queries: [query], previous: result,
      accounting: [{ query, status: 'available', value: accounting }], work: [{ query, status: 'available', evidence: [] }],
      howYouWork: [{ query, detail: { status: 'available', facts: [] } }] }, bundledUsageModelPriceCatalog)).results[0]!;
    for (const source of ['work', 'how_you_work']) {
      expect(recovered.sources.find(row => row.source === source)).not.toHaveProperty('updateRequired');
      expect(recovered.sources.find(row => row.source === source)).not.toHaveProperty('errorCode');
    }
  });

  it.each(['all_personal_history', 'public_eligible_personal'] as const)(
    'visits no unchanged Work, interval or Coach facts across quota-only progress (%s)', population => {
    const query = normalizeUsageQuery({ population, period: { startMs: 100, endMs: 1_000 }, includeActivity: true });
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting,
      contributions: Array.from({ length: 1_000 }, (_, index) => ({ id: `row-${index}`, observedAtMs: 150,
        sessionId: index === 0 ? null : `session-${index}`, turnId: 'turn', agentId: 'claude', modelId: null,
        machineId: null, projectKey: null, workspaceId: null, source: 'native:claude',
        sourceContext: { path: 'native', execution: index === 0 ? 'outside' : 'happier' }, tokens, cost: accounting.totals.cost })),
      coverage: { status: 'complete', reasons: [], missingDimensions: [], ranked: [], sources: [],
        range: { startMs: 100, endMs: 1_000, complete: true } },
    });
    const request = usageQueryToAnalyticsRequest(query, 1_000);
    const summarize = (contributions: NonNullable<typeof value.contributions>) =>
      ({ ...projectUsageAnalyticsSummary({ ...value, contributions }, request, contributions), contributions });
    const withSummary = summarize(value.contributions!);
    let accountingVisits = 0;
    let intervalVisits = 0;
    let workVisits = 0;
    let coachVisits = 0;
    const witness: UsageWorkEvidence = { sessionId: 'session-1', turnId: 'turn', repositoryKey: 'repo',
      checkpointRef: 'checkpoint', checkpointCommitSha: 'a'.repeat(40), commitSha: 'b'.repeat(40),
      attributionScope: 'no_happier_checkpoint_overlap_observed', pullRequest: {
        provider: { id: 'forge', kind: 'github', displayName: 'Forge', baseUrl: 'https://github.com',
          nameWithOwner: 'owner/repo', urlSafety: { allowedSchemes: ['https:'] } },
        number: 1, title: 'Observed work', url: 'https://github.com/owner/repo/pull/1',
        baseBranch: 'main', headBranch: 'feature', state: 'merged',
      } };
    const evidence = [witness];
    Object.defineProperty(evidence, 0, { enumerable: true, get: () => { workVisits++; return witness; } });
    for (const row of value.contributions!) {
      const sessionId = row.sessionId;
      Object.defineProperty(row, 'sessionId', { enumerable: true, get: () => { accountingVisits++; return sessionId; } });
      const observedAtMs = row.observedAtMs;
      Object.defineProperty(row, 'observedAtMs', { enumerable: true, get: () => { coachVisits++; return observedAtMs; } });
    }
    const facts = Array.from({ length: 1_000 }, (_, index) => ({
      get workId() { intervalVisits++; return `session-${index}`; }, evidenceId: `interval-${index}`,
      agentId: 'claude', machineId: null, kind: 'busy' as const, startMs: 110, endMs: 160,
    }));
    const inputs = { queries: [query], nowMs: 1_000,
      accounting: [{ query, value: withSummary, status: 'available' as const, asOfMs: 1_000 }],
      work: [{ query, status: 'available' as const, evidence }],
      howYouWork: [{ query, asOfMs: 1_000, detail: { status: 'available' as const, facts } }],
    };
    let previous = resolveUsagePageAggregation(inputs, bundledUsageModelPriceCatalog);
    expect(accountingVisits).toBeGreaterThan(0);
    expect(intervalVisits).toBeGreaterThan(0);
    expect(workVisits).toBeGreaterThan(0);
    expect(coachVisits).toBeGreaterThan(0);
    const original = previous.results[0]!;
    for (const allocation of [...original.work!.allocations, ...original.work!.branchAllocations]) {
      const witnesses = allocation.evidence;
      Object.defineProperty(allocation, 'evidence', { enumerable: true, get: () => { workVisits++; return witnesses; } });
    }
    accountingVisits = intervalVisits = workVisits = coachVisits = 0;
    for (let revision = 0; revision < 10; revision++) previous = resolveUsagePageAggregation({ ...inputs, previous,
      quota: { status: 'pending', asOfMs: revision },
      sources: [{ source: 'native:capture', status: revision % 2 ? 'available' : 'pending', asOfMs: revision }],
    }, bundledUsageModelPriceCatalog);
    expect({ accountingVisits, intervalVisits, workVisits, coachVisits })
      .toEqual({ accountingVisits: 0, intervalVisits: 0, workVisits: 0, coachVisits: 0 });
    expect(previous.results[0]!.work).toBe(original.work);
    expect(previous.results[0]!.howYouWork).toBe(original.howYouWork);
    expect(previous.results[0]!.coach).toBe(original.coach);

    const pending = { ...inputs, work: [{ query, status: 'pending' as const }], howYouWork: undefined,
      sources: [{ source: 'how_you_work', status: 'pending' as const }] };
    let retained = resolveUsagePageAggregation({ ...pending, previous }, bundledUsageModelPriceCatalog);
    accountingVisits = intervalVisits = workVisits = coachVisits = 0;
    for (let revision = 0; revision < 10; revision++) retained = resolveUsagePageAggregation({ ...pending, previous: retained,
      quota: { status: 'pending', asOfMs: revision },
    }, bundledUsageModelPriceCatalog);
    expect({ accountingVisits, intervalVisits, workVisits, coachVisits })
      .toEqual({ accountingVisits: 0, intervalVisits: 0, workVisits: 0, coachVisits: 0 });
    expect(retained.results[0]!.howYouWork!.intervals).toEqual(original.howYouWork!.intervals);

    const changed = resolveUsagePageAggregation({ ...inputs, previous,
      accounting: [{ ...inputs.accounting[0]!, value: summarize(value.contributions!.slice(1, 2)) }],
    }, bundledUsageModelPriceCatalog);
    expect(accountingVisits).toBeGreaterThan(0);
    expect(changed.results[0]!.work!.allocations).toHaveLength(1);
    expect(changed.results[0]!.coach).not.toBe(original.coach);
    expect(original.coach!.findings.some(row => row.detectorId === 'outside_usage')).toBe(true);
    expect(changed.results[0]!.coach!.findings.some(row => row.detectorId === 'outside_usage')).toBe(false);
    accountingVisits = intervalVisits = workVisits = 0;
    const configured = resolveUsagePageAggregation({ ...inputs, previous, coachPreferences: {
      v: 1, disabledChecks: ['outside_usage'], modelSuggestion: 'suggest_with_estimates',
    } }, bundledUsageModelPriceCatalog);
    expect(configured.results[0]!.coach!.evaluations.find(row => row.detectorId === 'outside_usage')!.status).toBe('disabled');
    expect(configured.results[0]!.work).toBe(original.work);
    expect(configured.results[0]!.howYouWork).toBe(original.howYouWork);
    expect(intervalVisits).toBe(0);
    expect(workVisits).toBe(0);
    const changedDetail = resolveUsagePageAggregation({ ...inputs, previous, howYouWork: [{ ...inputs.howYouWork[0]!,
      detail: { ...inputs.howYouWork[0]!.detail, facts: [{ ...facts[0]!, endMs: 180 }] },
    }] }, bundledUsageModelPriceCatalog);
    expect(changedDetail.results[0]!.howYouWork!.intervals!.agentTimeMs).toBe(70);
    expect(changedDetail.results[0]!.work).toBe(original.work);
    expect(changedDetail.results[0]!.coach).toBe(original.coach);
  });

  it('keeps interval facts admitted across fresh equal evidence while accounting changes', () => {
    const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 1_000 }, includeComparison: false,
      includeActivity: false, includeTranscriptEvidence: false, includeWorkEvidence: false });
    const facts = Array.from({ length: 1_000 }, (_, index) => ({ workId: `work-${index}`,
      evidenceId: `turn-${index}`, agentId: null, machineId: null, kind: 'busy' as const,
      startMs: 100, endMs: 200 }));
    let intervalPasses = 0;
    const countPasses = (rows: typeof facts) => new Proxy(rows, {
      get(target, property, receiver) {
        if (property === Symbol.iterator) intervalPasses += 1;
        return Reflect.get(target, property, receiver);
      },
    });
    const first = resolveUsagePageAggregation({ queries: [query], nowMs: 1_000,
      accounting: [{ query, status: 'available', value: accounting }],
      howYouWork: [{ query, detail: { status: 'available', facts, activityAtMs: [150] } }],
      nightHours: { startHour: 0, endHour: 6 } }, bundledUsageModelPriceCatalog);
    const changedAccounting = { ...accounting, totals: { ...accounting.totals, eventCount: 2 } };
    const second = resolveUsagePageAggregation({ queries: [query], nowMs: 1_000, previous: first,
      accounting: [{ query, status: 'available', value: changedAccounting }],
      howYouWork: [{ query, detail: { status: 'available', facts: countPasses(facts.map(fact => ({ ...fact }))),
        activityAtMs: [150] } }], nightHours: { startHour: 0, endHour: 6 } }, bundledUsageModelPriceCatalog);
    expect(second.results[0]!.accounting?.totals.eventCount).toBe(2);
    expect(second.results[0]!.howYouWork?.intervals).toBe(first.results[0]!.howYouWork?.intervals);
    expect(intervalPasses).toBe(0);

    const changedFacts = facts.map((fact, index) => index === 0 ? { ...fact, endMs: 300 } : { ...fact });
    const third = resolveUsagePageAggregation({ queries: [query], nowMs: 1_000, previous: second,
      accounting: [{ query, status: 'available', value: changedAccounting }],
      howYouWork: [{ query, detail: { status: 'available', facts: countPasses(changedFacts),
        activityAtMs: [150] } }], nightHours: { startHour: 0, endHour: 6 } }, bundledUsageModelPriceCatalog);
    expect(third.results[0]!.howYouWork?.intervals?.agentTimeMs).toBe(first.results[0]!.howYouWork!.intervals!.agentTimeMs + 100);
    expect(intervalPasses).toBe(2);
  });

  it('reads preceding totals without acquiring unused chart or message-count sections and preserves repriced comparisons', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, breakdown: ['agent', 'model'],
      includeSeries: true, includeInsights: true, includeActivity: true, includeLeaders: true,
      includeModelTimeline: true, includeMessageStats: true });
    const [current, comparison] = resolveUsagePageAccountingRequests([query], 200);
    expect(current).toEqual(query);
    expect(usageQueryToAnalyticsRequest(comparison!, 200)).toMatchObject({
      dateRange: { startMs: 0, endMs: 100 }, breakdowns: [], includeSeries: false,
      includeInsights: false, includeActivity: false, includeLeaders: false,
      includeModelTimeline: false, includeMessageStats: false,
    });
    const value = (input: number): UsageAnalyticsQueryResponse => ({ v: 1,
      totals: { eventCount: 1, tokens: { ...tokens, input, total: input + tokens.output },
        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } },
      priceCatalog: { ...bundledUsageModelPriceCatalog, models: { model: { inputUsdPerMillion: 1, outputUsdPerMillion: 1 } } },
      contributions: [{ id: `input-${input}`, observedAtMs: input, sessionId: null, turnId: null, agentId: null,
        modelId: 'model', machineId: null, projectKey: null, workspaceId: null, source: null,
        eventCount: 1, tokens: { ...tokens, input, total: input + tokens.output },
        tokenCategories: { ...tokens, input, total: input + tokens.output },
        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } }],
    });
    const result = resolveUsagePageAggregation({ queries: [query], accounting: [
      { query: current!, value: value(24), status: 'available' },
      { query: comparison!, value: value(12), status: 'available' },
    ], pricingOverrides: { model: { kind: 'rates', inputUsdPerMillion: 3, outputUsdPerMillion: 2 } } }, bundledUsageModelPriceCatalog);
    expect(result.results[0]?.accounting?.totals.tokens.total).toBe(28);
    expect(result.results[0]?.comparison?.accounting?.totals.tokens.total).toBe(16);
    expect(result.results[0]?.accounting?.totals.cost.apiEquivalentUsd).toBeCloseTo(80 / 1_000_000);
    expect(result.results[0]?.comparison?.accounting?.totals.cost.apiEquivalentUsd).toBeCloseTo(44 / 1_000_000);
  });

  it('shares an accounting-only calendar across sibling presentation and evidence flags without reusing private detail', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 1_000 }, includeActivity: true,
      includeModelTimeline: false, includeWorkEvidence: false, includeSessionEvidence: false, includeTranscriptEvidence: false });
    const sibling = normalizeUsageQuery({ ...query, metric: 'cost', includeModelTimeline: true });
    const detailed = normalizeUsageQuery({ ...query, includeSessionEvidence: true });
    const refused = normalizeUsageQuery({ ...detailed, includeTranscriptEvidence: true });
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, contributions: [{ id: 'one', observedAtMs: 150,
      sessionId: 'session', turnId: 'turn', agentId: 'claude', modelId: null, machineId: null,
      projectKey: null, workspaceId: null, source: 'runtime', tokens, cost: accounting.totals.cost }] });
    const result = resolveUsagePageAggregation({ queries: [query, sibling, detailed, refused],
      accounting: [query, sibling, detailed, refused].map(query => ({ query, value, status: 'available' as const })),
      howYouWork: [{ query: detailed, detail: { status: 'available', facts: [{ workId: 'work', evidenceId: 'turn',
        agentId: 'activity-only', machineId: null, kind: 'busy', startMs: 110, endMs: 160 }] } },
      { query: refused, detail: { status: 'unknown' }, errorCode: 'permission_denied' }],
    }, bundledUsageModelPriceCatalog);
    const calendar = result.results[0]!.howYouWork!.agentCalendar!;
    expect(result.results[1]!.howYouWork!.agentCalendar).toBe(calendar);
    expect(result.results[2]!.howYouWork!.agentCalendar!.periodSummary.totals.busyMs).toBe(50);
    expect(result.results[2]!.howYouWork!.agentCalendar).not.toBe(calendar);
    for (const slice of result.results) {
      expect(readUsageAgentAccountingCalendar(slice)?.periodSummary.agents.map(agent => agent.agentId)).toEqual(['claude']);
    }
    const restored = UsageQueryBatchResultSchema.parse(JSON.parse(JSON.stringify(result))).results[2]!;
    expect(readUsageAgentAccountingCalendar(restored)?.periodSummary.agents.map(agent => agent.agentId)).toEqual(['claude']);
    expect(result.results[3]!.howYouWork!.agentCalendar!.periodSummary.totals.busyMs).toBeNull();
    expect(result.results[3]!.howYouWork!.agentCalendar!.periodSummary.totals.tokens).toBe(16);
    expect(UsageQueryBatchResultSchema.safeParse(result).success).toBe(true);
  });

  it('carries one accounting calendar in the existing read snapshot and invalidates its exact numeric basis', () => {
    const project = projectUsageAccountingSnapshotCalendar;
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeActivity: true });
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, contributions: [{ id: 'one', observedAtMs: 150,
      sessionId: 'session', turnId: 'turn', agentId: 'claude', modelId: null, machineId: null,
      projectKey: null, workspaceId: null, source: 'runtime', tokens, cost: accounting.totals.cost }] });
    const row = value.contributions![0]!;
    let reads = 0;
    Object.defineProperty(row, 'observedAtMs', { get: () => { reads++; return 150; }, enumerable: true });
    const snapshot = { query, value, status: 'available' as const };
    const first = project(snapshot);
    expect(first.agentCalendarAccounting!.projection.periodSummary.totals.tokens).toBe(16);
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    expect(project(first)).toBe(first);
    const sibling = project({ ...snapshot, query: normalizeUsageQuery({ ...query, includeModelTimeline: true }) }, [first]);
    expect(sibling.agentCalendarAccounting).toBe(first.agentCalendarAccounting);
    expect(reads).toBe(0);
    for (const changed of [
      { ...snapshot, query: normalizeUsageQuery({ ...query, costBasis: 'estimated' }) },
      { ...snapshot, query: normalizeUsageQuery({ ...query, timeZoneOffsetMinutes: 120 }) },
      { ...snapshot, query: normalizeUsageQuery({ ...query, period: { startMs: 151, endMs: 200 } }) },
      { ...snapshot, value: { ...value } },
    ]) expect(project(changed, [first]).agentCalendarAccounting).not.toBe(first.agentCalendarAccounting);
    expect(project({ ...first, value: undefined, status: 'error', errorCode: 'permission_denied' }).agentCalendarAccounting).toBeUndefined();
    expect(project({ ...first, query: normalizeUsageQuery({ ...query, includeActivity: false, includeModelTimeline: false }) })
      .agentCalendarAccounting).toBeUndefined();
  });

  it('withdraws retained public detail when its admitted accounting turns change without changing ordinary retention', () => {
    for (const population of ['all_personal_history', 'public_eligible_personal'] as const) {
      const query = normalizeUsageQuery({ population, period: { startMs: 100, endMs: 1_000 } });
      const value = (turnIds: readonly string[]) => UsageAnalyticsQueryResponseSchema.parse({ ...accounting,
        contributions: turnIds.map(turnId => ({ id: turnId, observedAtMs: 700, sessionId: 'mixed', turnId,
          agentId: turnId === 'old' ? 'claude' : 'codex', modelId: null, machineId: null, projectKey: null,
          workspaceId: null, source: 'runtime', tokens, cost: accounting.totals.cost })),
      });
      const initial = value(['old', 'new']);
      const session = { id: 'mixed', metadata: null, agentState: null,
        sessionTurns: { v: 1 as const, sessionId: 'mixed', updatedAt: 900, turns: [
          { turnId: 'old', agentId: 'claude', status: 'completed' as const, startedAt: 100, terminalAt: 500, updatedAt: 500 },
          { turnId: 'new', agentId: 'codex', status: 'completed' as const, startedAt: 600, terminalAt: 900, updatedAt: 900 },
        ] } };
      const previous = resolveUsagePageAggregation({ queries: [query],
        accounting: [{ query, status: 'available', value: initial }], howYouWork: [{ query, asOfMs: 1_000,
          detail: projectUsageQueryWorkEvidence({ query, sessions: [session], contributions: initial.contributions }),
        }],
      }, bundledUsageModelPriceCatalog);
      expect(previous.results[0]?.howYouWork?.runLengths?.sampleCount).toBe(2);
      const unchangedMembership = resolveUsagePageAggregation({ queries: [query], previous,
        accounting: [{ query, status: 'available', value: value(['new', 'old']) }],
        sources: [{ source: 'how_you_work', status: 'pending' }],
      }, bundledUsageModelPriceCatalog);
      expect(unchangedMembership.results[0]?.howYouWork).toEqual(previous.results[0]?.howYouWork);
      const refreshed = resolveUsagePageAggregation({ queries: [query], previous,
        accounting: [{ query, status: 'available', value: value(['new']) }],
        sources: [{ source: 'how_you_work', status: 'pending' }],
      }, bundledUsageModelPriceCatalog);
      if (population === 'public_eligible_personal') {
        expect(refreshed.results[0]?.howYouWork).toMatchObject({ detailStatus: 'unknown', intervals: null, runLengths: null });
      } else expect(refreshed.results[0]?.howYouWork).toEqual(previous.results[0]?.howYouWork);
    }
  });

  it('carries shared chart summaries through the real query projection and withdraws refused detail', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeActivity: true });
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, contributions: [{
      id: 'one', observedAtMs: 150, sessionId: 'session', turnId: 'turn', agentId: 'claude', modelId: null,
      machineId: null, projectKey: null, workspaceId: null, source: 'runtime', tokens, cost: accounting.totals.cost,
    }] });
    const witness: UsageWorkEvidence = { sessionId: 'session', turnId: 'turn', repositoryKey: 'repo',
      checkpointRef: 'checkpoint', checkpointCommitSha: 'a'.repeat(40), commitSha: 'b'.repeat(40),
      attributionScope: 'no_happier_checkpoint_overlap_observed', pullRequest: {
        provider: { id: 'forge', kind: 'github', displayName: 'Forge', baseUrl: 'https://github.com',
          nameWithOwner: 'owner/repo', urlSafety: { allowedSchemes: ['https:'] } },
        number: 1, title: 'Private title', url: 'https://github.com/owner/repo/pull/1',
        baseBranch: 'main', headBranch: 'feature', state: 'merged',
      } };
    const project = () => resolveUsagePageAggregation({ queries: [query],
      accounting: [{ query, status: 'available', value }], work: [{ query, status: 'partial', evidence: [witness] }],
      howYouWork: [{ query, asOfMs: 200, detail: { status: 'partial',
        facts: [{ workId: 'work', evidenceId: 'turn', agentId: 'claude', machineId: null, kind: 'busy', startMs: 110, endMs: 150 }],
        closedTurns: [{ workId: 'work', agentId: 'claude', status: 'completed', startMs: 110, endMs: 150 }],
        acceptedInputs: [{ inputId: 'steer', workId: 'work', turnId: 'turn', acceptedAtMs: 120, deliveryKind: 'steer' }],
        collaboration: [{ evidenceId: 'child', workId: 'work', sourceSessionId: 'session', targetId: 'child',
          sourceAgentId: 'claude', targetAgentId: 'codex', observedAtMs: 130, relation: 'native' }],
      } }],
    }, bundledUsageModelPriceCatalog);
    const first = project();
    expect(first.results[0]?.howYouWork).toMatchObject({ runLengths: { sampleCount: 1 },
      steering: { byAgent: [expect.objectContaining({ agentId: 'claude', steeringCount: 1 })] },
      collaboration: { edges: [{ sourceAgentId: 'claude', targetAgentId: 'codex', relation: 'native', count: 1 }] },
      agentCalendar: { days: [expect.objectContaining({ totals: expect.objectContaining({ tokens: 16 }) })] },
    });
    expect(first.results[0]?.mergedOutcomes).toMatchObject({ linkedMergedCount: 1, undatedMergedCount: 1 });
    expect(UsageQueryBatchResultSchema.safeParse(first).success).toBe(true);
    expect(UsageQueryBatchResultSchema.safeParse({ ...first, results: [{ ...first.results[0],
      mergedOutcomes: { ...first.results[0]!.mergedOutcomes, undatedMergedCount: 99 },
    }] }).success).toBe(false);
    const corrected = resolveUsagePageAggregation({ queries: [query], previous: first,
      accounting: [{ query, status: 'available', value: { ...value,
        contributions: [{ ...value.contributions![0]!, agentId: 'codex' }],
      } }], work: [{ query, status: 'partial', evidence: [witness] }],
    }, bundledUsageModelPriceCatalog);
    expect(corrected.results[0]?.work).toEqual(first.results[0]?.work);
    expect(corrected.results[0]?.mergedOutcomes?.outcomes[0]?.leadingAgentIds).toEqual(['codex']);
    expect(UsageQueryBatchResultSchema.safeParse(corrected).success).toBe(true);
    const refused = resolveUsagePageAggregation({ queries: [query], previous: first,
      accounting: [{ query, status: 'available', value }], howYouWork: [{ query, detail: { status: 'unknown' } }],
      work: [{ query, status: 'error', evidence: [], errorCode: 'permission_denied' }],
    }, bundledUsageModelPriceCatalog);
    expect(refused.results[0]?.howYouWork).toMatchObject({ runLengths: null, steering: null, collaboration: null });
    expect(refused.results[0]?.mergedOutcomes).toBeUndefined();
    expect(UsageQueryBatchResultSchema.safeParse(refused).success).toBe(true);
    expect(UsageQueryBatchResultSchema.safeParse({ ...refused, results: [{ ...refused.results[0],
      howYouWork: { ...refused.results[0]!.howYouWork, agentCalendar: first.results[0]!.howYouWork!.agentCalendar },
    }] }).success).toBe(false);
    const calendar = first.results[0]!.howYouWork!.agentCalendar!;
    const withoutPrivateMetrics = (metrics: typeof calendar.periodSummary.totals) => ({
      ...metrics, busyMs: null, steeringCount: null, peakParallel: null,
    });
    const accountingPeriod = { ...calendar.periodSummary, totals: withoutPrivateMetrics(calendar.periodSummary.totals),
      agents: calendar.periodSummary.agents.map(agent => ({ ...agent, metrics: withoutPrivateMetrics(agent.metrics) })),
    };
    expect(UsageQueryBatchResultSchema.safeParse({ ...refused, results: [{ ...refused.results[0],
      howYouWork: { ...refused.results[0]!.howYouWork, agentCalendar: { ...calendar,
        coverage: { ...calendar.coverage, busy: 'unavailable', steering: 'unavailable' },
        periodSummary: accountingPeriod, days: [], weeks: [], hours: [], hourOfDayBuckets: [], weeklyPeakParallel: [],
      } },
    }] }).success).toBe(false);
    expect(UsageQueryBatchResultSchema.safeParse({ ...refused, results: [{ ...refused.results[0],
      howYouWork: { ...refused.results[0]!.howYouWork, agentCalendar: { ...calendar,
        coverage: { ...calendar.coverage, busy: 'unavailable', steering: 'unavailable' },
        periodSummary: accountingPeriod, days: [], weeks: [], hours: [], weekdayHourBuckets: [], weeklyPeakParallel: [],
      } },
    }] }).success).toBe(false);
    expect(UsageQueryBatchResultSchema.safeParse({ ...refused, results: [{ ...refused.results[0],
      howYouWork: { ...refused.results[0]!.howYouWork, agentCalendar: { ...calendar,
        coverage: { ...calendar.coverage, busy: 'unavailable', steering: 'unavailable' },
        days: [], weeks: [], hours: [], weekdayHourBuckets: [], hourOfDayBuckets: [], weeklyPeakParallel: [],
      } },
    }] }).success).toBe(false);
  });
  it('publishes one answered-approval population from opened Session evidence to Coach and Human loop', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const completion = { tool: 'Bash', createdAt: 110, completedAt: 140, status: 'approved' };
    const detail = projectSessionUsageWorkEvidence({ id: 'session', metadata: null, agentState: { completedRequests: {
      within: completion, earlier: { ...completion, createdAt: 90 },
      immediate: { ...completion, createdAt: 150, completedAt: 150 },
    } } });
    const result = resolveUsagePageAggregation({ queries: [query],
      accounting: [{ query, status: 'available', value: accounting }],
      howYouWork: [{ query, asOfMs: 200, detail }],
    }, bundledUsageModelPriceCatalog);
    const slice = result.results[0]!;
    expect(slice.howYouWork?.permissions).toMatchObject({ pairedDecisionCount: 3, decisionLatencyMs: 80 });
    expect(slice.coach?.findings.find(row => row.detectorId === 'approval_friction')?.measurements)
      .toEqual(expect.arrayContaining([{ metric: 'permission_requests', value: 3, unit: 'count' },
        { metric: 'permission_wait', value: 80, unit: 'milliseconds' }]));
    expect(UsageQueryBatchResultSchema.safeParse(result).success).toBe(true);
  });
  it('reads a period without any work as no messages, and stays unknown where messages could have been missed', () => {
    const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 100 } });
    const none = { selected: 0, admitted: 0, notRead: 0 };
    const read = (input: Readonly<{ query?: typeof query; eventCount?: number; sessionCoverage?: typeof none; errorCode?: string }>) => {
      const { query: asked = query, eventCount = 0, ...snapshot } = input;
      const slice = UsageQueryBatchResultSchema.parse(resolveUsagePageAggregation({ queries: [asked],
        accounting: [{ query: asked, status: 'available', value: { ...accounting, totals: { ...accounting.totals, eventCount } } }],
        howYouWork: [{ query: asked, asOfMs: 200, detail: { status: 'unknown' }, ...snapshot }] }, bundledUsageModelPriceCatalog)).results[0]!;
      return { inputs: slice.howYouWork?.inputs, permissions: slice.howYouWork?.permissions, intervals: slice.howYouWork?.intervals,
        status: slice.sources.find(source => source.source === 'how_you_work')?.status };
    };
    expect(read({ sessionCoverage: none })).toEqual({ permissions: null, intervals: null, status: 'available',
      inputs: { acceptedCount: 0, steeringCount: 0, byDeliveryKind: { newTurn: 0, followUp: 0, steer: 0 } } });
    // Work outside Happier has usage without a Session, and a project finds its Sessions only through usage.
    expect(read({ sessionCoverage: none, eventCount: 1 }).inputs).toBeNull();
    expect(read({ sessionCoverage: none, query: normalizeUsageQuery({ ...query, projects: ['project'] }) }).inputs).toBeNull();
    expect(read({ sessionCoverage: { ...none, selected: 2 } }).inputs).toBeNull();
    expect(read({ sessionCoverage: none, errorCode: 'usage_history_read_failed' }).inputs).toBeNull();
    expect(read({}).inputs).toBeNull();
  });
  it('carries separate Activity and Coach Session coverage through retry and retirement', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeTranscriptEvidence: false });
    const project = (selected: number, admitted: number, coachUnread = 0) => resolveUsagePageAggregation({ queries: [query],
      accounting: [{ query, status: 'available', value: accounting }],
      howYouWork: [{ query, asOfMs: 200, sessionCoverage: { selected, admitted, notRead: 0 },
        coachSessionCoverage: { selected, admitted, notRead: coachUnread },
        detail: { status: admitted < selected ? 'partial' : 'available', facts: [] } }],
    }, bundledUsageModelPriceCatalog);
    const partial = project(5, 3, 2);
    const activityCoverage = { selected: 5, admitted: 3, notRead: 0 };
    const coachCoverage = { selected: 5, admitted: 3, notRead: 2 };
    expect(partial.results[0]?.howYouWork?.sessionCoverage).toEqual(activityCoverage);
    expect(partial.results[0]?.coach?.sessionCoverage).toEqual(coachCoverage);
    expect(partial.results[0]?.howYouWork?.detailStatus).toBe('partial');
    expect(UsageQueryBatchResultSchema.safeParse(partial).success).toBe(true);
    const pending = resolveUsagePageAggregation({ queries: [query], previous: partial,
      sources: [{ source: 'how_you_work', status: 'pending' }] }, bundledUsageModelPriceCatalog);
    expect(pending.results[0]?.howYouWork?.sessionCoverage).toEqual(activityCoverage);
    expect(pending.results[0]?.coach?.sessionCoverage).toEqual(coachCoverage);
    const recovered = project(5, 5);
    expect(recovered.results[0]?.howYouWork?.sessionCoverage).toEqual({ selected: 5, admitted: 5, notRead: 0 });
    expect(recovered.results[0]?.coach?.sessionCoverage).toEqual({ selected: 5, admitted: 5, notRead: 0 });
    expect(recovered.results[0]?.howYouWork?.intervals?.agentTimeMs).toBe(0);
    expect(project(0, 0).results[0]?.coach?.sessionCoverage).toEqual({ selected: 0, admitted: 0, notRead: 0 });
    const refused = resolveUsagePageAggregation({ queries: [query], previous: recovered,
      howYouWork: [{ query, detail: { status: 'unknown' } }] }, bundledUsageModelPriceCatalog);
    expect(refused.results[0]?.howYouWork?.sessionCoverage).toBeUndefined();
    expect(refused.results[0]?.coach?.sessionCoverage).toBeUndefined();
    expect(UsageQueryBatchResultSchema.safeParse({ ...partial, results: [{ ...partial.results[0],
      howYouWork: { ...partial.results[0]!.howYouWork, sessionCoverage: { selected: 3, admitted: 5 } },
    }] }).success).toBe(false);
  });
  it('updates authorized source labels without reparsing admitted source facts on refresh', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeSessionEvidence: false, includeWorkEvidence: false });
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, coverage: { status: 'complete', reasons: [],
      missingDimensions: [], range: { startMs: 100, endMs: 200, complete: true }, ranked: [],
      sources: [{ source: 'runtime', path: 'runtime', status: 'available', machineId: 'machine', eventCount: 1 }] } });
    const parse = vi.spyOn(UsageAnalyticsSourceCoverageSchema.shape.source._zod, 'run');
    try {
      const first = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }],
        sourceLocations: [{ machineId: 'machine', displayLocation: 'Current machine' }] }, bundledUsageModelPriceCatalog);
      const second = resolveUsagePageAggregation({ queries: [query], previous: first,
        accounting: [{ query, value: first.results[0]!.accounting, status: 'available' }] }, bundledUsageModelPriceCatalog);
      expect(first.results[0]!.accounting!.coverage!.sources[0]).toHaveProperty('displayLocation', 'Current machine');
      expect(second.results[0]!.accounting!.coverage!.sources[0]).not.toHaveProperty('displayLocation');
      expect(parse.mock.calls.length, 'source-label refresh is not external admission').toBe(0);
      expect(UsageQueryBatchResultSchema.safeParse(second).success).toBe(true);
    } finally { parse.mockRestore(); }
  });
  it('reuses admitted accounting source-location projection across independent source publications', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeSessionEvidence: false,
      includeWorkEvidence: false, includeActivity: false, includeModelTimeline: false });
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, coverage: { status: 'partial', reasons: [],
      missingDimensions: [], range: { startMs: 100, endMs: 200, complete: false }, ranked: [], sources: [
        { source: 'native', path: 'native', status: 'partial', eventCount: 1 },
        { source: 'runtime', path: 'runtime', status: 'available', machineId: 'machine', eventCount: 1 },
      ] } });
    const snapshots = [{ query, value, status: 'available' as const }];
    const sourceLocations = [{ machineId: 'machine', displayLocation: 'Current machine' }];
    const first = resolveUsagePageAggregation({ queries: [query], accounting: snapshots, sourceLocations }, bundledUsageModelPriceCatalog);
    expect(first.results[0]!.accounting!.coverage!.sources[1]).toHaveProperty('displayLocation', 'Current machine');
    // The same admitted A value feeds several evidence/query publications. A
    // previous slice must not be needed to avoid copying and comparing it again.
    const next = resolveUsagePageAggregation({ queries: [query], accounting: snapshots,
      sourceLocations: sourceLocations.map(row => ({ ...row })), quota: { status: 'pending' } }, bundledUsageModelPriceCatalog);
    expect(next.results[0]!.accounting).toBe(first.results[0]!.accounting);
    const renamed = resolveUsagePageAggregation({ queries: [query], accounting: snapshots,
      sourceLocations: [{ machineId: 'machine', displayLocation: 'Renamed machine' }] }, bundledUsageModelPriceCatalog);
    expect(renamed.results[0]!.accounting!.coverage!.sources[1]).toHaveProperty('displayLocation', 'Renamed machine');
    const removed = resolveUsagePageAggregation({ queries: [query], accounting: snapshots }, bundledUsageModelPriceCatalog);
    expect(removed.results[0]!.accounting!.coverage!.sources.every(row => !('displayLocation' in row))).toBe(true);
    expect(removed.results[0]!.accounting).not.toBe(renamed.results[0]!.accounting);
    expect(UsageQueryBatchResultSchema.safeParse(next).success).toBe(true);
  });
  it('reconciles changed accounting fields once and retains its unchanged contribution population', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeSessionEvidence: false, includeWorkEvidence: false });
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, contributions: Array.from({ length: 100 }, (_, index) => ({
      id: String(index), observedAtMs: 150, sessionId: null, turnId: null, agentId: null, modelId: null,
      machineId: null, projectKey: null, workspaceId: null, source: null, tokens, cost: accounting.totals.cost,
    })) });
    // Keep the changed member after the large unchanged population, as in a
    // late coverage/insight revision. Count real data reads, not elapsed time.
    const insights = { activeDays: 1, longestStreakDays: 1, sessionsUsed: 0, messagesUsed: 0, modelsTried: 0, favoriteModelChangeCount: 0 };
    const before = { ...value, insights };
    const after = { ...structuredClone(value), insights: { ...insights, activeDays: 2 } };
    let visits = 0;
    for (const row of after.contributions!) {
      const observedAtMs = row.observedAtMs;
      Object.defineProperty(row, 'observedAtMs', { enumerable: true, get() { visits++; return observedAtMs; } });
    }
    const previous = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value: before, status: 'available' }] }, bundledUsageModelPriceCatalog);
    expect(retainUsageQueryResultReferences({ ...previous, results: [...previous.results] }, previous)).toBe(previous);
    const current = { ...previous, results: previous.results.map(slice => ({ ...slice, accounting: after })) };
    const result = retainUsageQueryResultReferences(current, previous);
    expect(result.results[0]!.accounting!.insights!.activeDays).toBe(2);
    expect(result.results[0]!.accounting!.contributions).toBe(previous.results[0]!.accounting!.contributions);
    expect(visits).toBeLessThanOrEqual(after.contributions!.length);
    visits = 0;
    const progress = retainUsageQueryResultReferences({ ...result,
      results: result.results.map(slice => ({ ...slice, pending: true })) }, result);
    expect(progress.results[0]!.accounting).toBe(result.results[0]!.accounting);
    expect(visits, 'independent source progress must not revisit the already reconciled accounting population').toBe(0);
  });
  it('retains unchanged source rows while admitting sibling progress and corrected source facts', () => {
    const query = normalizeUsageQuery({ period: { relative: 'all' }, includeSessionEvidence: false, includeWorkEvidence: false });
    const base = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value: accounting, status: 'available' }] }, bundledUsageModelPriceCatalog);
    const sources = [{ source: 'accounting', status: 'available' as const, asOfMs: 100 },
      { source: 'accounting', status: 'partial' as const },
      { source: 'quota', status: 'pending' as const }];
    const previous = { ...base, results: [{ ...base.results[0]!, sources }] };
    const changedQuota = { source: 'quota', status: 'available' as const, asOfMs: 200 };
    const after = retainUsageQueryResultReferences({ ...base, results: [{ ...base.results[0]!,
      sources: [{ ...sources[0]! }, { ...sources[1]! }, changedQuota] }] }, previous);
    expect(after.results[0]!.sources.slice(0, 2)).toEqual(sources.slice(0, 2));
    expect(after.results[0]!.sources[0]).toBe(sources[0]);
    expect(after.results[0]!.sources[1]).toBe(sources[1]);
    expect(after.results[0]!.sources[2]).toBe(changedQuota);
    for (const corrected of [{ ...sources[0]!, asOfMs: 101 },
      { ...sources[0]!, status: 'error' as const, errorCode: 'permission_denied' },
      { ...sources[0]!, updateRequired: { kind: 'update_required' as const, operation: 'usage.read',
        component: 'server' as const, reason: 'unsupported_schema' } }]) {
      const next = retainUsageQueryResultReferences({ ...after, results: [{ ...after.results[0]!,
        sources: [corrected, { ...sources[1]! }, { ...changedQuota }] }] }, after);
      expect(next.results[0]!.sources[0]).toBe(corrected);
      expect(next.results[0]!.sources[1]).toBe(sources[1]);
      expect(next.results[0]!.sources[2]).toBe(changedQuota);
    }
  });
  it('retains unaffected contribution identities when one admitted fact changes under the same ID', () => {
    const query = normalizeUsageQuery({ period: { relative: 'all' }, includeSessionEvidence: false, includeWorkEvidence: false });
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, contributions: Array.from({ length: 3600 }, (_, index) => ({
      id: String(index), observedAtMs: 150, sessionId: null, turnId: null, agentId: null, modelId: null,
      machineId: null, projectKey: null, workspaceId: null, source: null, tokens, cost: accounting.totals.cost })) });
    const previous = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }] }, bundledUsageModelPriceCatalog);
    let unchangedReads = 0;
    for (const row of value.contributions!.slice(0, -1)) {
      const cost = row.cost;
      Object.defineProperty(row, 'cost', { enumerable: true, get() { unchangedReads++; return cost; } });
    }
    const last = value.contributions!.at(-1)!;
    const changed = { ...last, observedAtMs: 151 };
    const current = { ...previous, results: previous.results.map(slice => ({ ...slice,
      accounting: { ...value, contributions: [...value.contributions!.slice(0, -1), changed] } })) };
    const after = retainUsageQueryResultReferences(current, previous).results[0]!.accounting!;
    expect(after.contributions!.slice(0, -1).every((row, index) => row === value.contributions![index])).toBe(true);
    expect(after.contributions!.at(-1)).toBe(changed);
    expect(after.contributions!.at(-1)!.observedAtMs).toBe(151);
    expect(unchangedReads, 'a changed contribution must not deep-walk unaffected admitted rows').toBe(0);
  });
  it.each([false, true])('admits stable accounting references in the producer snapshot before independent publications (private evidence %s)', includeSessionEvidence => {
    const query = normalizeUsageQuery({ period: { relative: 'all' }, includeSessionEvidence,
      includeWorkEvidence: false, includeActivity: false, includeModelTimeline: false });
    const before = UsageAnalyticsQueryResponseSchema.parse({ ...accounting,
      priceCatalog: bundledUsageModelPriceCatalog,
      contributions: Array.from({ length: 3600 }, (_, index) => ({ id: String(index), observedAtMs: 150,
        sessionId: null, turnId: null, agentId: null, modelId: null, machineId: null, projectKey: null,
        workspaceId: null, source: null, tokens, tokenCategories: tokens, cost: accounting.totals.cost })) });
    const baseline = projectUsageAccountingSnapshotPrices({ query, value: before, status: 'available' }, undefined, bundledUsageModelPriceCatalog);
    const previous = baseline.priceProjection!.value;
    const input = structuredClone(before);
    const admitted = projectUsageAccountingSnapshotPrices({ query, value: input, status: 'available' }, undefined, bundledUsageModelPriceCatalog, undefined, previous);
    expect(admitted.priceProjection!.value).toBe(previous);
    let reads = 0;
    // Private Coach checks consume priced rows; withheld evidence keeps the projection compact.
    const expectRows = (value: typeof previous) => includeSessionEvidence
      ? expect(value.contributions).toHaveLength(3600) : expect(value.contributions).toBeUndefined();
    expectRows(admitted.priceProjection!.value);
    for (const row of admitted.priceProjection!.input.contributions!) {
      const id = row.id;
      Object.defineProperty(row, 'id', { enumerable: true, get() { reads++; return id; } });
    }
    for (let revision = 0; revision < 12; revision++) {
      const next = projectUsageAccountingSnapshotPrices(admitted, undefined, bundledUsageModelPriceCatalog, undefined, previous);
      expect(next).toBe(admitted);
      expect(next.priceProjection!.value).toBe(previous);
      expectRows(next.priceProjection!.value);
    }
    expect(reads, 'unrelated publications must not inspect already admitted accounting rows').toBe(0);
  });
  it('retains unpriced coverage when borrowed demand has no cost facts to reprice', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, breakdown: ['agent'],
      includeInsights: false, includeMessageStats: false, includeSessionEvidence: false, includeWorkEvidence: false });
    const admitted = usageQueryToAnalyticsRequest(query);
    const requested = { ...admitted, breakdowns: [] };
    const supplied = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, coverage: {
      status: 'partial', reasons: ['unpriced_tokens'],
      sources: [{ source: 'runtime', path: 'runtime', status: 'available', eventCount: 1, historyComplete: true }],
      missingDimensions: [], ranked: [{ dimension: 'agent', totalEntries: 1, returnedEntries: 1, complete: true }],
      range: { complete: true },
    } });

    expect(supplied.costFacts).toBeUndefined();
    const projected = projectUsageAnalyticsResponseDemand(supplied, admitted, requested);

    expect(projected).toBeDefined();
    expect(projected?.coverage).toEqual({ ...supplied.coverage, ranked: [] });
    expect(projected?.totals).toBe(supplied.totals);
    expect(projected?.costFacts).toBeUndefined();
  });
  it('retains accounting identity when covered demand adds only absent optional members', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeInsights: false,
      includeMessageStats: false, includeSessionEvidence: false, includeWorkEvidence: false });
    const request = usageQueryToAnalyticsRequest(query);
    const native = { ...accounting, totals: { ...accounting.totals,
      cost: { ...accounting.totals.cost, apiEquivalentUsd: undefined } } };
    const projected = projectUsageAnalyticsResponseDemand(native, request, request)!;
    expect(JSON.stringify(projected)).toBe(JSON.stringify(accounting));
    const admitted = projectUsageAccountingSnapshotPrices({ query, value: projected, status: 'available' },
      undefined, bundledUsageModelPriceCatalog, undefined, accounting);
    expect(admitted.value, 'covered demand does not replace value-equal admitted accounting').toBe(accounting);
    const changed = { ...projected, totals: { ...projected.totals, eventCount: 2 } };
    const replacement = projectUsageAccountingSnapshotPrices({ query, value: changed, status: 'available' },
      undefined, bundledUsageModelPriceCatalog, undefined, accounting);
    expect(replacement.value?.totals.eventCount).toBe(2);
    expect(replacement.value?.totals.tokens).toBe(accounting.totals.tokens);
  });
  it('reuses snapshot pricing only for the same response, tariffs and cost basis', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, contributions: [{ id: 'one', observedAtMs: 150,
      sessionId: null, turnId: null, agentId: null, modelId: 'model', machineId: null, projectKey: null, workspaceId: null, source: null,
      tokens, cost: accounting.totals.cost }] });
    const overrides = { model: { kind: 'rates' as const, inputUsdPerMillion: 2, outputUsdPerMillion: 1 } };
    const projected = projectUsageAccountingSnapshotPrices({ query, value, status: 'available' }, overrides, bundledUsageModelPriceCatalog);
    expect(projectUsageAccountingSnapshotPrices(projected, structuredClone(overrides), bundledUsageModelPriceCatalog)).toBe(projected);
    const sibling = projectUsageAccountingSnapshotPrices({ query: normalizeUsageQuery({ ...query,
      includeTranscriptEvidence: !query.includeTranscriptEvidence }), value, status: 'available' }, structuredClone(overrides), bundledUsageModelPriceCatalog, [projected]);
    expect(sibling.priceProjection).toBe(projected.priceProjection);
    expect(projected.priceProjection?.value.totals.cost.apiEquivalentUsd).toBeCloseTo(28 / 1_000_000);
    const repriced = projectUsageAccountingSnapshotPrices(projected, { model: { ...overrides.model, inputUsdPerMillion: 3 } }, bundledUsageModelPriceCatalog, [projected]);
    expect(repriced.priceProjection?.value.totals.cost.apiEquivalentUsd).toBeCloseTo(40 / 1_000_000);
    const replaced = projectUsageAccountingSnapshotPrices({ ...projected, value: { ...value,
      contributions: value.contributions!.map(row => ({ ...row, tokens: { ...tokens, input: 24, total: 28 } })) } }, overrides, bundledUsageModelPriceCatalog, [projected]);
    expect(replaced.priceProjection?.value.totals.cost.apiEquivalentUsd).toBeCloseTo(52 / 1_000_000);
    const selected = projectUsageAccountingSnapshotPrices({ ...projected, query: normalizeUsageQuery({ ...query, costBasis: 'api_equivalent' }) }, overrides, bundledUsageModelPriceCatalog, [projected]);
    expect(selected.priceProjection?.value.costPresentation?.mode).toBe('api_equivalent');
    expect(projectUsageAccountingSnapshotPrices(projected, undefined, bundledUsageModelPriceCatalog).priceProjection).toBeUndefined();
    expect(projectUsageAccountingSnapshotPrices({ ...projected, value: undefined }, overrides, bundledUsageModelPriceCatalog).priceProjection).toBeUndefined();
    expect(projected.value).toBe(value);
    expect(projected.priceProjection?.value.totals.cost.reportedUsd).toBe(value.totals.cost.reportedUsd);
  });
  it('keeps quota-only slices free of accounting and private evidence in a mixed batch', () => {
    const full = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const quota = normalizeUsageQuery({ ...full, includeAccounting: false });
    expect(resolveUsagePageAccountingRequests([quota])).toEqual([]);
    expect(resolveUsagePageAccountingRequests([full, quota])).toEqual(resolveUsagePageAccountingRequests([full]));
    const batch = resolveUsagePageAggregation({ queries: [full, quota], quota: { status: 'unsupported' },
      accounting: [full, quota].map(query => ({ query, value: accounting, status: 'available' })),
      sources: [{ source: 'how_you_work', status: 'pending' }],
    }, bundledUsageModelPriceCatalog);
    expect(batch.results[0]!.accounting).toBeDefined();
    expect(batch.results[1]).toMatchObject({ requestedQuery: quota, shownQuery: quota, pending: false });
    for (const field of ['accounting', 'comparison', 'work', 'howYouWork', 'coach', 'costFactTotals']) expect(batch.results[1]).not.toHaveProperty(field);
    expect(UsageQueryBatchResultSchema.safeParse(batch).success).toBe(true);
    expect(UsageQueryBatchResultSchema.safeParse({ ...batch, results: [{ ...batch.results[1], accounting }] }).success).toBe(false);
    const refreshed = resolveUsagePageAggregation({ queries: [quota], previous: batch, quota: { status: 'unsupported' } }, bundledUsageModelPriceCatalog);
    expect(refreshed.results[0]).toBe(batch.results[1]);
  });
  it('projects only an admitted Session’s broker windows alongside owned quota', async () => {
    const recipient = normalizeUsageQuery({ session: ['recipient-session'], includeAccounting: false });
    const overlap = normalizeUsageQuery({ ...recipient, includeQuotaHistory: !recipient.includeQuotaHistory });
    const foreign = normalizeUsageQuery({ ...recipient, session: ['foreign-session'] });
    const excluded = normalizeUsageQuery({ ...recipient, includeQuota: false });
    const publicQuery = normalizeUsageQuery({ ...recipient, population: 'public_eligible_personal' });
    const unscoped = normalizeUsageQuery({ ...recipient, session: null });
    const queries = [recipient, overlap, foreign, excluded, publicQuery, unscoped];
    const shared = {
      resourceId: 'team-share', service: { pluginId: 'example.accounts', localId: 'contributor' },
      windows: [{ meterId: 'weekly', label: 'Weekly', windowDurationMs: 604800000, remainingPct: 98, resetsAt: null },
        { meterId: 'rolling', label: 'Rolling 5h', windowDurationMs: 18000000, remainingPct: 100, resetsAt: null }],
    };
    const read = vi.fn(async (sessionId: string) => sessionId === 'recipient-session'
      ? { kind: 'available' as const, value: shared }
      : { kind: 'error' as const, errorCode: 'resource_forbidden' });
    const sharedByQuery = await readUsageSharedQuotaByQuery(queries, read);
    expect(read.mock.calls.map(([session]) => session)).toEqual(['recipient-session', 'foreign-session']);
    const owned = { status: 'unsupported' as const, errorCode: 'no_connected_accounts' };
    const quotaByQuery = new Map(queries.map(query => {
      const key = getUsageQueryKey(query);
      return [key, mergeUsageSharedQuota(owned, sharedByQuery.get(key)) ?? owned] as const;
    }));
    const batch = UsageQueryBatchResultSchema.parse(resolveUsagePageAggregation({ queries, quotaByQuery }, bundledUsageModelPriceCatalog));
    for (const slice of batch.results.slice(0, 2)) {
      expect(slice.sharedQuota).toEqual([shared]);
      expect(slice.quota).toBeUndefined();
      expect(slice.sources).toContainEqual({ source: 'quota', status: 'available' });
    }
    expect(batch.results[2]).not.toHaveProperty('sharedQuota');
    expect(batch.results[2]?.sources).toContainEqual({ source: 'quota', status: 'error', errorCode: 'resource_forbidden' });
    expect(batch.results.slice(3).every(slice => !slice.sharedQuota)).toBe(true);
  });
  it('preserves a personal reconnect failure alongside available Team quota', async () => {
    const query = normalizeUsageQuery({ session: ['recipient-session'], includeAccounting: false });
    const shared = {
      resourceId: 'team-share', service: { pluginId: 'example.accounts', localId: 'contributor' },
      windows: [{ meterId: 'weekly', label: 'Weekly', windowDurationMs: 604800000, remainingPct: 98, resetsAt: null }],
    };
    const sharedByQuery = await readUsageSharedQuotaByQuery([query], async () => ({ kind: 'available', value: shared }));
    const resolve = (accounts: Parameters<typeof projectUsageQuotaAccountSources>[0]) => {
      const { unavailable } = projectUsageQuotaAccountSources(accounts, () => ['usage']);
      const quota = mergeUsageSharedQuota(unavailable, sharedByQuery.get(getUsageQueryKey(query)));
      return UsageQueryBatchResultSchema.parse(resolveUsageQuotaPageAggregation({ queries: [query], quota })).results[0]!;
    };
    const teamOnly = resolve([]);
    expect(teamOnly.sharedQuota).toEqual([shared]);
    expect(teamOnly.sources.filter(source => source.source.startsWith('quota') && source.status === 'error')).toEqual([]);

    const combined = resolve([{ ref: { service: shared.service }, status: 'needs_reauth' }]);
    expect(combined.sharedQuota).toEqual([shared]);
    expect(combined.sources).toContainEqual({ source: 'quota:personal', status: 'error', errorCode: 'connected_account_needs_reauth' });
  });
  it('projects Work allocations only for the slice that requested Work evidence', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeWorkEvidence: false });
    const workQuery = normalizeUsageQuery({ ...query, includeWorkEvidence: true });
    const contribution = { id: 'one', observedAtMs: 150, sessionId: 'session', turnId: null, agentId: null,
      modelId: null, machineId: null, projectKey: null, workspaceId: null, source: null,
      tokens, cost: accounting.totals.cost };
    const observed = { ...accounting, contributions: [contribution] };
    const batch = resolveUsagePageAggregation({ queries: [query, workQuery], accounting: [query, workQuery].map(query => ({
      query, status: 'available' as const, value: observed,
    })) }, bundledUsageModelPriceCatalog);
    expect(batch.results[0]?.accounting?.contributions).toEqual([contribution]);
    expect(batch.results[0]?.work).toBeUndefined();
    expect(batch.results[1]?.work?.allocations.map(row => row.contributionId)).toEqual([contribution.id]);
    expect(UsageQueryBatchResultSchema.safeParse(batch).success).toBe(true);
  });
  it('does not retain an unobserved initial Coach in place of the first admitted accounting evidence', () => {
    const nowMs = Date.UTC(2026, 9, 14, 12);
    const query = normalizeUsageQuery({ period: { relative: '7days' } });
    const initial = resolveUsagePageAggregation({ queries: [query], nowMs,
      accounting: [{ query, status: 'pending' }], sources: [{ source: 'how_you_work', status: 'pending' }] }, bundledUsageModelPriceCatalog);
    expect(initial.results[0]?.coach?.asOfMs).toBeNull();
    const arrived = resolveUsagePageAggregation({ queries: [query], nowMs, previous: initial,
      accounting: [{ query, status: 'available', value: accounting, asOfMs: nowMs }],
      sources: [{ source: 'how_you_work', status: 'pending' }] }, bundledUsageModelPriceCatalog);
    expect(arrived.results[0]?.coach).toMatchObject({ asOfMs: nowMs, currentness: 'current' });
    expect(UsageQueryBatchResultSchema.safeParse(arrived).success).toBe(true);
  });
  it('keeps accounting-backed Coach findings stale after a failed compact replacement', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 300 }, session: 'session',
      includeSessionEvidence: true, includeCoach: true, includeWorkEvidence: false });
    const cost = accounting.totals.cost;
    const rich = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, contributions: [100, 200].map((cacheRead, index) => {
      const requestTokens = { ...tokens, cacheRead, cacheWrite: 100, total: tokens.total + cacheRead + 100 };
      return { id: `request-${index}`, sessionId: 'session', turnId: `turn-${index}`, modelId: 'claude-sonnet-4-5',
        agentId: 'claude', source: 'native', observedAtMs: 150 + index * 50, eventCount: 1,
        machineId: null, projectKey: null, workspaceId: null, tokens: requestTokens, tokenCategories: requestTokens, cost };
    }) });
    const compact = projectUsageAnalyticsSummary(rich, usageQueryToAnalyticsRequest(query, 300), rich.contributions);
    const observed = { ...compact, contributions: rich.contributions };
    const evidence = { query, asOfMs: 300, detail: { status: 'partial' as const },
      coachSessionCoverage: { selected: 1, admitted: 1 } };
    const first = resolveUsagePageAggregation({ queries: [query], nowMs: 300,
      accounting: [{ query, value: observed, status: 'available', asOfMs: 300 }], howYouWork: [evidence],
    }, bundledUsageModelPriceCatalog);
    const original = first.results[0]!.coach!;
    expect(original.findings.map(row => row.detectorId)).toEqual(['context_bloat', 'cache_economics']);
    const previous = { ...first, results: first.results.map(slice => ({ ...slice, accounting: compact })) };
    const failedRead = { queries: [query], nowMs: 310, previous,
      accounting: [{ query, status: 'error' as const, errorCode: 'database_transaction_timeout' }],
      howYouWork: [{ ...evidence, asOfMs: 310 }],
    };
    const failedBatch = resolveUsagePageAggregation(failedRead, bundledUsageModelPriceCatalog);
    const failed = failedBatch.results[0]!;
    expect(failed.accounting?.totals).toEqual(compact.totals);
    expect(failed.sources).toContainEqual(expect.objectContaining({ source: 'accounting', errorCode: 'database_transaction_timeout' }));
    expect(failed.coach).toMatchObject({ currentness: 'stale', asOfMs: original.asOfMs,
      findings: original.findings.map(finding => ({ evidenceKey: finding.evidenceKey, currentness: 'stale', remedy: null, action: null })) });
    expect(UsageQueryBatchResultSchema.safeParse(failedBatch).success).toBe(true);
    const retried = resolveUsagePageAggregation({ ...failedRead, previous: failedBatch,
      accounting: [{ ...failedRead.accounting[0]!, value: failed.accounting }],
    }, bundledUsageModelPriceCatalog).results[0]!;
    expect(retried.coach?.findings).toEqual(failed.coach?.findings);
    const withdrawn = resolveUsagePageAggregation({ ...failedRead,
      howYouWork: [{ query, asOfMs: 310, detail: { status: 'unknown' }, coachSessionCoverage: { selected: 1, admitted: 0 } }],
    }, bundledUsageModelPriceCatalog).results[0]!;
    expect(withdrawn.coach?.findings).toMatchObject([{ detectorId: 'cache_economics', currentness: 'stale',
      cacheCauses: [], evidence: [{ kind: 'accounting', observedAtMs: 100 }] }]);
    const recovered = resolveUsagePageAggregation({ ...failedRead, previous: failedBatch,
      accounting: [{ query, status: 'available', value: observed, asOfMs: 310 }],
    }, bundledUsageModelPriceCatalog).results[0]!;
    expect(recovered.coach).toMatchObject({ currentness: 'current', asOfMs: 310,
      findings: original.findings.map(finding => ({ evidenceKey: finding.evidenceKey, currentness: 'current' })) });
  });
  it('keeps relative accounting comparisons exact while older private charts and Coach evidence are retained during refresh', () => {
    const nowMs = Date.UTC(2026, 9, 13, 12);
    const laterMs = nowMs + 797_526;
    const query = normalizeUsageQuery({ period: { relative: '7days' }, includeActivity: true });
    const period = resolveUsageQueryPeriod(query, nowMs);
    const laterPeriod = resolveUsageQueryPeriod(query, laterMs);
    const observed = (range: typeof period) => UsageAnalyticsQueryResponseSchema.parse({ ...accounting,
      coverage: { status: 'partial', reasons: [], missingDimensions: [], ranked: [], sources: [], range: { ...range, complete: false } },
    });
    const first = resolveUsagePageAggregation({ queries: [query], nowMs,
      accounting: [{ query, period, value: observed(period), status: 'available', asOfMs: nowMs }],
      howYouWork: [{ query, asOfMs: nowMs, detail: { status: 'partial', facts: [
        { workId: 'work', evidenceId: 'turn', agentId: 'codex', machineId: null, kind: 'busy', startMs: nowMs - 500, endMs: nowMs - 100 },
      ] } }],
    }, bundledUsageModelPriceCatalog);
    const refreshed = resolveUsagePageAggregation({ queries: [query], nowMs: laterMs, previous: first,
      accounting: [{ query, period: laterPeriod, value: observed(laterPeriod), status: 'available', asOfMs: laterMs }],
      sources: [{ source: 'how_you_work', status: 'pending' }],
    }, bundledUsageModelPriceCatalog);
    const slice = refreshed.results[0]!;
    expect(slice.coach).toMatchObject({ period, currentness: 'stale' });
    expect(slice.howYouWork?.agentCalendar?.periodSummary.totals.busyMs).toBe(400);
    expect(slice.howYouWork?.agentCalendar?.period).toEqual(period);
    expect(slice.accounting?.coverage?.range).toMatchObject(laterPeriod);
    expect(slice.comparison?.query).toEqual(resolveUsagePageAccountingRequests([query], laterMs)[1]);
    const parsed = UsageQueryBatchResultSchema.safeParse(refreshed);
    expect(parsed.success, parsed.success ? undefined : JSON.stringify(parsed.error.issues)).toBe(true);
    expect(UsageQueryBatchResultSchema.safeParse({ ...refreshed, results: [{ ...slice, comparison: {
      ...slice.comparison, query: resolveUsagePageAccountingRequests([query], nowMs)[1],
    } }] }).success).toBe(false);
    const failed = resolveUsagePageAggregation({ queries: [query], nowMs: laterMs, previous: first,
      accounting: [{ query, period: laterPeriod, status: 'error', errorCode: 'usage_query_failed' }],
      sources: [{ source: 'how_you_work', status: 'pending' }],
    }, bundledUsageModelPriceCatalog);
    expect(failed.results[0]?.accounting?.coverage?.range).toMatchObject(period);
    expect(failed.results[0]?.comparison?.query).toEqual(first.results[0]?.comparison?.query);
    expect(UsageQueryBatchResultSchema.safeParse(failed).success).toBe(true);
    const refused = resolveUsagePageAggregation({ queries: [query], nowMs: laterMs, previous: refreshed,
      accounting: [{ query, period: laterPeriod, value: observed(laterPeriod), status: 'available', asOfMs: laterMs }],
      howYouWork: [{ query, asOfMs: laterMs, detail: { status: 'unknown' }, errorCode: 'permission_denied' }],
    }, bundledUsageModelPriceCatalog);
    expect(refused.results[0]?.howYouWork?.agentCalendar?.periodSummary.totals.busyMs).toBeNull();
    expect(refused.results[0]?.howYouWork?.agentCalendar?.period).toEqual(laterPeriod);
    expect(UsageQueryBatchResultSchema.safeParse(refused).success).toBe(true);
    const credentialRefusal = resolveUsagePageAggregation({ queries: [query], nowMs: laterMs, previous: refreshed,
      accounting: [{ query, period: laterPeriod, value: observed(laterPeriod), status: 'available', asOfMs: laterMs }],
      howYouWork: [{ query, asOfMs: laterMs, errorCode: 'credential_scope_denied' }],
    }, bundledUsageModelPriceCatalog).results[0]!;
    expect(credentialRefusal.sources).toContainEqual(expect.objectContaining({
      source: 'how_you_work', status: 'error', errorCode: 'credential_scope_denied',
    }));
    expect(credentialRefusal.howYouWork?.agentCalendar?.periodSummary.totals.busyMs).toBeNull();
    const completed = resolveUsagePageAggregation({ queries: [query], nowMs: laterMs, previous: refreshed,
      accounting: [{ query, period: laterPeriod, value: observed(laterPeriod), status: 'available', asOfMs: laterMs }],
      howYouWork: [{ query, asOfMs: laterMs, detail: { status: 'partial', facts: [
        { workId: 'work', evidenceId: 'turn', agentId: 'codex', machineId: null, kind: 'busy', startMs: laterMs - 1_000, endMs: laterMs },
      ] } }],
    }, bundledUsageModelPriceCatalog);
    expect(completed.results[0]?.howYouWork?.agentCalendar?.periodSummary.totals.busyMs).toBe(1_000);
    expect(completed.results[0]?.howYouWork?.agentCalendar?.period).toEqual(laterPeriod);
    expect(UsageQueryBatchResultSchema.safeParse(completed).success).toBe(true);
    const unboundedCoverage = resolveUsagePageAggregation({ queries: [query], nowMs: laterMs,
      accounting: [{ query, period: laterPeriod, value: observed({ startMs: laterPeriod.startMs }),
        status: 'available', asOfMs: laterMs }],
    }, bundledUsageModelPriceCatalog);
    expect(unboundedCoverage.results[0]?.coach?.period).toEqual(laterPeriod);
    expect(UsageQueryBatchResultSchema.safeParse(unboundedCoverage).success).toBe(true);
  });
  it('uses the witnessed relative range for comparison and private detail even when accounting fails', () => {
    const nowMs = Date.UTC(2026, 9, 12, 12);
    const query = normalizeUsageQuery({ period: { relative: '7days' } });
    const period = resolveUsageQueryPeriod(query, nowMs);
    const absolute = normalizeUsageQuery({ period });
    const requests = resolveUsagePageAccountingRequests([query], nowMs);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual(query);
    expect(requests[1]).toEqual(resolveUsagePageAccountingRequests([absolute], nowMs)[1]);
    const input = { accounting: [{ query, status: 'error' as const }], nowMs,
      howYouWork: [{ query, asOfMs: nowMs, detail: { status: 'partial' as const, facts: [
        { workId: 'old', evidenceId: 'old', agentId: null, machineId: null, kind: 'busy' as const,
          startMs: Date.UTC(2026, 8, 1), endMs: Date.UTC(2026, 8, 1, 1) },
        { workId: 'current', evidenceId: 'current', agentId: null, machineId: null, kind: 'busy' as const,
          startMs: nowMs - 3_600_000, endMs: nowMs },
      ] } }] };
    const batch = resolveUsagePageAggregation({ ...input, queries: [query] }, bundledUsageModelPriceCatalog);
    const slice = batch.results[0]!;
    expect(slice.requestedQuery).toEqual(query);
    expect(slice.shownQuery).toEqual(query);
    expect(slice.howYouWork?.intervals).toMatchObject({ period, agentTimeMs: 3_600_000 });
    expect(slice.coach?.period).toEqual(period);
    expect(slice.comparison?.query).toEqual(requests[1]);
    expect(UsageQueryBatchResultSchema.safeParse(batch).success).toBe(true);
    const absoluteSlice = resolveUsagePageAggregation({ ...input, queries: [absolute],
      accounting: [{ query: absolute, status: 'error' }],
      howYouWork: input.howYouWork.map(snapshot => ({ ...snapshot, query: absolute })),
    }, bundledUsageModelPriceCatalog).results[0]!;
    expect(slice.howYouWork).toEqual(absoluteSlice.howYouWork);
    expect(slice.comparison?.query).toEqual(absoluteSlice.comparison?.query);
    expect(UsageQueryBatchResultSchema.safeParse({ ...batch, results: [{ ...slice,
      howYouWork: { ...slice.howYouWork, intervals: { ...slice.howYouWork!.intervals, period: { startMs: 0, endMs: nowMs } } },
    }] }).success).toBe(false);
    const otherPeriod = { startMs: 2000, endMs: 3000 };
    expect(UsageQueryBatchResultSchema.safeParse({ v: 1, results: [{ ...absoluteSlice, coach: undefined, howYouWork: undefined,
      accounting: { ...accounting, coverage: { status: 'complete', reasons: [], sources: [], missingDimensions: [], ranked: [],
        range: { ...otherPeriod, complete: true } } },
      comparison: { query: normalizeUsageQuery({ ...absolute, period: { startMs: 1000, endMs: 2000 } }),
        source: { source: 'comparison', status: 'unknown' } },
    }] }).success).toBe(false);
    const all = normalizeUsageQuery({ period: { relative: 'all' } });
    expect(resolveUsagePageAccountingRequests([all], nowMs)).toEqual([all]);
    expect(resolveUsagePageAccountingRequests([normalizeUsageQuery({})], nowMs)).toHaveLength(1);
  });
  it('shares already-admitted quota history across query slices instead of reparsing each copy', () => {
    const source = { ref: { service: { pluginId: 'test.provider', localId: 'subscription' }, accountId: 'one' }, bindingKind: 'account' as const };
    const recordKey = { providerId: 'provider', accountSubjectId: 'one', subjectKind: 'account', quotaScope: 'account' } as const;
    const snapshot = { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'provider',
      accountSubject: { kind: 'providerSubject', id: 'one' }, observedAtMs: 150, fetchedAtMs: 150, staleAfterMs: 100,
      source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [] };
    // Genuine input boundary validation happens once before projection.
    const quota = ConnectedServiceQuotaGetResultV1Schema.parse({ source, current: snapshot,
      history: { entries: Array.from({ length: 1000 }, (_, index) => ({ id: `history-${index}`, observedAtMs: index, snapshot })), nextCursor: null },
      pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' } });
    const queries = Array.from({ length: 8 }, (_, index) => normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, agents: [`agent-${index}`] }));
    const start = performance.now();
    const batch = resolveUsagePageAggregation({ queries, quota: { status: 'available', value: [quota] }, nowMs: 150 }, bundledUsageModelPriceCatalog);
    const ms = performance.now() - start;
    console.info('[PERF-RENDER aggregation]', JSON.stringify({ slices: queries.length, historyEntries: 1000,
      retainedQuotaReferences: batch.results.filter(slice => slice.quota?.[0] === quota).length, ms }));
    expect(batch.results.every(slice => slice.quota?.[0] === quota)).toBe(true);
    expect(UsageQueryBatchResultSchema.safeParse(batch).success).toBe(true);
    const denied = resolveUsagePageAggregation({ queries, previous: batch, quota: { status: 'error', errorCode: 'denied' } }, bundledUsageModelPriceCatalog);
    expect(denied.results.every(slice => slice.quota === undefined)).toBe(true);
  });
  it('adds only authorized machine display locations and retires them when unavailable while accepting older source rows', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const coverage: NonNullable<UsageAnalyticsQueryResponse['coverage']> = { status: 'partial', reasons: [], missingDimensions: [], range: { complete: false }, ranked: [], sources: [
      { source: 'runtime', path: 'runtime', status: 'available', eventCount: 1, machineId: 'work', captureKind: 'measured' },
      { source: 'history', path: 'native', status: 'partial', eventCount: 1, machineId: 'missing', captureKind: 'from_logs' },
      { source: 'legacy', path: 'legacy', status: 'unknown', eventCount: 1 },
    ] };
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, coverage,
      breakdowns: { machine: [{ key: 'work', label: 'Work', eventCount: 1, tokens, cost: accounting.totals.cost }] },
    });
    const first = resolveUsagePageAggregation({ queries: [query], accounting: [{ query,
      value, status: 'available' }], sourceLocations: [{ machineId: 'work', displayLocation: 'Workstation' }] }, bundledUsageModelPriceCatalog);
    expect(first.results[0]?.accounting?.coverage?.sources).toEqual([
      { ...coverage.sources[0], displayLocation: 'Workstation' }, coverage.sources[1], coverage.sources[2],
    ]);
    expect(UsageQueryBatchResultSchema.safeParse(first).success).toBe(true);
    // The ranked chart can omit a machine that still has admitted coverage. It
    // must remain selectable without inventing identities for older source rows.
    expect(readUsageScopeOptions(first.results, 'machines', ['selected'])).toEqual(new Map([
      ['work', 'Work'], ['missing', 'missing'], ['selected', 'selected'],
    ]));
    expect(first.results[0]?.accounting?.breakdowns?.machine).toHaveLength(1);
    const retired = resolveUsagePageAggregation({ queries: [query], previous: first,
      accounting: [{ query, status: 'error', errorCode: 'network_error' }], sourceLocations: [] }, bundledUsageModelPriceCatalog);
    expect(retired.results[0]?.accounting?.coverage?.sources.every(source => !('displayLocation' in source))).toBe(true);
    expect(UsageAnalyticsQueryResponseSchema.safeParse({ ...accounting, coverage: { ...coverage,
      sources: [{ ...coverage.sources[0], displayLocation: '/private/project' }] } }).success).toBe(false);
    for (const errorCode of ['permission_denied', RPC_ERROR_CODES.FORBIDDEN,
      RPC_ERROR_CODES.TEAM_AUTHENTICATION_REQUIRED, RPC_ERROR_CODES.TEAM_AUTHENTICATION_UNAVAILABLE]) {
      const denied = resolveUsagePageAggregation({ queries: [query], previous: first,
        accounting: [{ query, status: 'error', errorCode }] }, bundledUsageModelPriceCatalog);
      expect(readUsageScopeOptions(denied.results, 'machines', ['selected']), errorCode)
        .toEqual(new Map([['selected', 'selected']]));
    }
  });
  it('resolves Account night hours once while honoring explicit snapshot overrides and clearing retained hours', () => {
    const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 86_400_000 } });
    const source = { query, status: 'available' as const, value: { ...accounting, activity: {
      weekdayHourBuckets: [{ weekday: 4, hour: 0, eventCount: 7 }, { weekday: 4, hour: 12, eventCount: 3 }],
    } } };
    const input = { queries: [query], accounting: [source],
      accountSettings: { usageNightHoursV1: { startHour: 23, endHour: 7 } } };
    const preferred = resolveUsagePageAggregation(input, bundledUsageModelPriceCatalog);
    expect(preferred.results[0]?.howYouWork?.nightShift).toEqual({ startHour: 23, endHour: 7,
      recordedActivityCount: 7, observedBusyMs: null });
    expect(resolveUsagePageAggregation({ ...input, nightHours: { startHour: 9, endHour: 17 } }, bundledUsageModelPriceCatalog)
      .results[0]?.howYouWork?.nightShift).toMatchObject({ startHour: 9, endHour: 17, recordedActivityCount: 3 });
    expect(resolveUsagePageAggregation({ ...input, previous: preferred, accountSettings: { usageNightHoursV1: null },
      howYouWork: [{ query, nightHours: { startHour: 23, endHour: 7 }, detail: { status: 'partial', facts: [] } }] }, bundledUsageModelPriceCatalog)
      .results[0]?.howYouWork?.nightShift).toBeNull();
    expect(resolveUsagePageAggregation({ ...input, nightHours: null }, bundledUsageModelPriceCatalog).results[0]?.howYouWork?.nightShift).toBeNull();
  });

  it('reprojects chosen night hours while retaining the exact query private interval evidence during a reread', () => {
    const hour = 3_600_000;
    const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 24 * hour } });
    const value = { ...accounting, activity: { weekdayHourBuckets: [
      { weekday: 4, hour: 0, eventCount: 7 }, { weekday: 4, hour: 12, eventCount: 3 },
    ] } };
    const source = { query, value, status: 'available' as const };
    const first = resolveUsagePageAggregation({ queries: [query], accounting: [source],
      nightHours: { startHour: 22, endHour: 6 }, howYouWork: [{ query, detail: { status: 'partial',
        facts: [{ workId: 'w', evidenceId: 'e', agentId: null, machineId: null, kind: 'busy', startMs: 0, endMs: hour }],
        acceptedInputs: [], permissions: [] } }] }, bundledUsageModelPriceCatalog);
    const revised = resolveUsagePageAggregation({ queries: [query], accounting: [source], previous: first,
      nightHours: { startHour: 9, endHour: 17 }, sources: [{ source: 'how_you_work', status: 'pending' }] }, bundledUsageModelPriceCatalog);
    expect(revised.results[0]?.howYouWork).toMatchObject({ detailStatus: 'partial',
      intervals: { agentTimeMs: hour, night: { startHour: 9, endHour: 17, busyMs: 0, activityCount: null } },
      nightShift: { startHour: 9, endHour: 17, recordedActivityCount: 3, observedBusyMs: 0 } });
    const cleared = resolveUsagePageAggregation({ queries: [query], accounting: [source], previous: revised,
      nightHours: null, sources: [{ source: 'how_you_work', status: 'pending' }] }, bundledUsageModelPriceCatalog);
    expect(cleared.results[0]?.howYouWork?.nightShift).toBeNull();
    expect(cleared.results[0]?.howYouWork?.intervals?.night).toBeNull();
    const refused = resolveUsagePageAggregation({ queries: [query], accounting: [source], previous: revised,
      nightHours: { startHour: 9, endHour: 17 }, howYouWork: [{ query, detail: { status: 'unknown' } }] }, bundledUsageModelPriceCatalog);
    expect(refused.results[0]?.howYouWork).toMatchObject({ detailStatus: 'unknown', intervals: null,
      nightShift: { recordedActivityCount: 3, observedBusyMs: null } });
  });

  it('attributes observed API-equivalent value to the exact connected account and qualifies price multiples by period and currency', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const service = { pluginId: 'test.provider', localId: 'subscription' };
    const source = { ref: { service, accountId: 'one' }, bindingKind: 'account' as const };
    const recordKey = { providerId: 'provider', accountSubjectId: 'one', subjectKind: 'account', quotaScope: 'account' } as const;
    const read = ConnectedServiceQuotaGetResultV1Schema.parse({ source, current: {
      v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'provider',
      accountSubject: { kind: 'providerSubject', id: 'one' }, observedAtMs: 150, fetchedAtMs: 150, staleAfterMs: 100,
      source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [], subscription: {
        status: 'subscribed', renewal: 'on', observedAtMs: 150, staleAfterMs: 100,
        currentPeriodStartAtMs: 100, currentPeriodEndAtMs: 200,
        enteredMonthlyPrice: { amount: 2, currency: 'USD', enteredAtMs: 100 },
      },
    }, pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' } });
    const contribution = { id: 'one', eventCount: 1, observedAtMs: 140, sessionId: 's', turnId: 't', agentId: 'agent',
      modelId: 'model', machineId: null, projectKey: null, workspaceId: null, source: 'runtime', tokens,
      cost: { reportedUsd: 20, estimatedUsd: 8, apiEquivalentUsd: 4, pricingSource: 'user:override:model', currency: 'USD' },
      providerAttribution: 'known' as const, connectedAccount: source.ref };
    const value: UsageAnalyticsQueryResponse = { ...accounting, contributions: [contribution,
      { ...contribution, id: 'switched', connectedAccount: { ...source.ref, accountId: 'two' }, cost: { ...contribution.cost, apiEquivalentUsd: 60 } },
      { ...contribution, id: 'different-service', connectedAccount: { ...source.ref, service: { ...service, localId: 'another' } } },
      { ...contribution, id: 'unknown', providerAttribution: 'unknown' as const },
    ] };
    const project = (quota = read, supplied = value, selectedQuery = query) => projectUsagePlanInsights({ query: selectedQuery,
      nowMs: 150, accounting: supplied, quota: [quota] }).accounts[0]!.value;
    expect(project()).toMatchObject({ status: 'available', kind: 'api_equivalent', amountUsd: 4, currency: 'USD',
      period: { startMs: 100, endMs: 200 }, coverage: 'partial', pricedContributionCount: 1, unknownAccountContributionCount: 1,
      pricingSources: ['user:override:model'], priceMultiple: { status: 'available', multiple: 2, priceKind: 'entered',
        priceAmount: 2, currency: 'USD', period: { startAtMs: 100, endAtMs: 200 } } });
    const relative = normalizeUsageQuery({ period: { relative: '7days' } });
    const endMs = Date.parse('2026-10-11T20:30:00Z');
    const period = { startMs: endMs - 7 * 86_400_000, endMs };
    const relativeResult = resolveUsagePageAggregation({ queries: [relative], quota: { status: 'available', value: [read] }, accounting: [{ query: relative,
      status: 'available', value: { ...value, coverage: { status: 'partial', reasons: [], missingDimensions: [],
        range: { ...period, complete: false }, ranked: [], sources: [] } } }] }, bundledUsageModelPriceCatalog);
    expect(relativeResult.results[0]).toMatchObject({ shownQuery: relative,
      planInsights: { accounts: [{ value: { status: 'available', amountUsd: 4, period } }] }, coach: { period } });
    const pooledUnusedValue = UsageQueryBatchResultSchema.parse(relativeResult).results[0]!.planInsights?.pooledUnusedValue;
    expect(pooledUnusedValue).toEqual({ status: 'insufficient_basis', reason: 'meter_window_attribution_unavailable' });
    expect(project({ ...read, current: { ...read.current!, subscription: { ...read.current!.subscription!,
      enteredMonthlyPrice: { amount: 2, currency: 'EUR', enteredAtMs: 100 } } } })).toMatchObject({ amountUsd: 4,
        priceMultiple: { status: 'insufficient_basis', reason: 'currency_mismatch' } });
    expect(project(read, value, normalizeUsageQuery({ period: { startMs: 90, endMs: 200 } }))).toMatchObject({
      priceMultiple: { status: 'insufficient_basis', reason: 'period_mismatch' } });
    expect(project(read, { ...value, contributions: [{ ...contribution, cost: { reportedUsd: 20, estimatedUsd: 8, currency: 'USD' } }] }))
      .toMatchObject({ status: 'insufficient_basis', reason: 'account_usage_unpriced' });
    expect(project(read, { ...value, contributions: [{ ...contribution, providerAttribution: 'unknown' as const }] }))
      .toMatchObject({ status: 'insufficient_basis', reason: 'account_attribution_unavailable' });
    const unpriced = { ...contribution, id: 'unpriced', cost: { reportedUsd: 20, estimatedUsd: 8, currency: 'USD' } };
    expect(project(read, { ...value, contributions: [contribution, unpriced] })).toMatchObject({ status: 'available',
      amountUsd: 4, coverage: 'partial', pricedContributionCount: 1, unpricedContributionCount: 1 });
    expect(project({ ...read, current: { ...read.current!, subscription: { ...read.current!.subscription!,
      enteredMonthlyPrice: { amount: 0, currency: 'USD', enteredAtMs: 100 } } } })).toMatchObject({
      priceMultiple: { status: 'insufficient_basis', reason: 'zero_price' } });
    const complete = UsageAnalyticsQueryResponseSchema.parse({ ...value, contributions: [contribution,
      { ...contribution, id: 'native-without-account', providerSource: 'native', connectedAccount: null },
      { ...contribution, id: 'api', providerSource: 'provider', providerConnectionId: 'api-connection', connectedAccount: null }],
      coverage: { status: 'complete', reasons: [], sources: [], missingDimensions: [], range: { complete: true }, ranked: [] } });
    expect(project(read, complete)).toMatchObject({ amountUsd: 4, coverage: 'complete', unknownAccountContributionCount: 0 });
    const missingAccount = UsageAnalyticsQueryResponseSchema.parse({ ...complete, contributions: [contribution,
      { ...contribution, id: 'missing-native-account', providerSource: 'native', connectedAccount: undefined }] });
    expect(project(read, missingAccount)).toMatchObject({ amountUsd: 4, coverage: 'partial', unknownAccountContributionCount: 1 });
  });
  it('projects window weather and model-specific headroom without ranking unrelated models or inventing account value', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100000, endMs: 200000 } });
    const recordKey = { providerId: 'provider', accountSubjectId: 'one', subjectKind: 'account', quotaScope: 'account' } as const;
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const quota = ConnectedServiceQuotaGetResultV1Schema.parse({
      source: { ref: { service: { pluginId: 'test.provider', localId: 'subscription' }, accountId: 'one' }, bindingKind: 'account' },
      current: { v: 1, recordId, recordKey, providerId: 'provider', accountSubject: { kind: 'providerSubject', id: 'one' },
        observedAtMs: 150000, fetchedAtMs: 150000, staleAfterMs: 100000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
        meters: [{ meterId: 'model', label: 'Model allowance', modelId: 'witnessed-model', used: 25, limit: 100, utilizationPct: 25, unit: 'requests', status: 'ok', resetsAt: 200000, resetAtMs: 200000, windowDurationMs: 100000 }] },
      pace: [{ meterId: 'model', value: { status: 'available', window: { recordId, meterId: 'model', resetAtMs: 200000, windowStartAtMs: 100000, windowDurationMs: 100000 },
        usedFraction: 0.25, elapsedFraction: 0.5, evenPaceFraction: 0.5, pace: 0.5, projectedResetUtilizationFraction: 0.5, qualification: 'confirmed', sampleCount: 1 } }],
      targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' },
    });
    const slice = resolveUsagePageAggregation({ queries: [query], nowMs: 150000, quota: { status: 'available', value: [quota] } }, bundledUsageModelPriceCatalog).results[0]!;
    expect(slice).toMatchObject({ planInsights: { accounts: [{
      value: { status: 'insufficient_basis', reason: 'account_attribution_unavailable' },
      weather: [{ meterId: 'model', status: 'available', outlook: 'within_even_pace', projectedUsedFraction: 0.5, sampleCount: 1, method: 'witnessed_linear_pace' }],
      modelHeadroom: [{ meterId: 'model', modelId: 'witnessed-model', status: 'available', remainingFraction: 0.75, method: 'model_specific_quota_meter' }],
    }] } });
    // A pool saw this account refused after the reading: what is left and the forecast of that reading no longer count.
    const sibling = ConnectedServiceQuotaGetResultV1Schema.parse({ ...quota, source: { ...quota.source, ref: { ...quota.source.ref, accountId: 'two' } } });
    const quotaRead = { status: 'available' as const, value: [quota, sibling] };
    const pools = (untilMs?: number) => [{ query, value: [{ group: { service: quota.source.ref.service, groupId: 'pool' }, activeAccountId: null,
      selection: { status: 'pending' as const }, memberAccountIds: ['one', 'two'],
      ...(untilMs === undefined ? {} : { quotaRefusals: [{ accountId: 'one', untilMs }] }) }] }];
    const plans = (input: Omit<Parameters<typeof resolveUsagePageAggregation>[0], 'queries' | 'quota'>) =>
      resolveUsagePageAggregation({ queries: [query], quota: quotaRead, ...input }, bundledUsageModelPriceCatalog);
    const measured = { weather: [{ status: 'available' }], modelHeadroom: [{ status: 'available', remainingFraction: 0.75 }] };
    const before = plans({ nowMs: 150000, pools: pools() });
    expect(before.results[0]).toMatchObject({ planInsights: { accounts: [measured, measured] } });
    const refused = plans({ nowMs: 150000, pools: pools(200000), previous: before });
    expect(refused.results[0]).toMatchObject({ planInsights: { accounts: [
      { weather: [{ status: 'insufficient_basis' }], modelHeadroom: [{ status: 'available', remainingFraction: 0 }] }, measured] } });
    expect(plans({ nowMs: 150000, pools: pools(), previous: refused }).results[0]).toMatchObject({ planInsights: { accounts: [measured, measured] } });
    const stale = resolveUsagePageAggregation({ queries: [query], nowMs: 250000, quota: { status: 'available', value: [quota] } }, bundledUsageModelPriceCatalog).results[0]!;
    expect(stale).toMatchObject({ planInsights: { accounts: [{ weather: [{ status: 'insufficient_basis', reason: 'stale' }],
      modelHeadroom: [{ status: 'insufficient_basis', reason: 'stale' }] }] } });
    const justStarted = ConnectedServiceQuotaGetResultV1Schema.parse({ ...quota,
      current: { ...quota.current!, meters: [{ ...quota.current!.meters[0]!, resetAtMs: 250000, resetsAt: 250000 }] },
      pace: [{ meterId: 'model', value: { status: 'unavailable', reason: 'zero_elapsed' } }],
    });
    expect.soft(resolveUsagePageAggregation({ queries: [query], nowMs: 150000, quota: { status: 'available', value: [justStarted] } }, bundledUsageModelPriceCatalog).results[0])
      .toMatchObject({ planInsights: { accounts: [{ modelHeadroom: [{ status: 'available', modelId: 'witnessed-model', remainingFraction: 0.75 }] }] } });
    const meter = { ...quota.current!.meters[0]!, resetAtMs: 180000, resetsAt: 180000, windowDurationMs: 40000 };
    const subscription = { status: 'subscribed', renewal: 'on', observedAtMs: 150000, staleAfterMs: 100000,
      currentPeriodStartAtMs: 100000, currentPeriodEndAtMs: 200000, enteredMonthlyPrice: { amount: 20, currency: 'EUR', enteredAtMs: 100000 } };
    const ended = { ...quota.current!, observedAtMs: 138000, fetchedAtMs: 138000, subscription, meters: [{ ...meter, resetAtMs: 140000, resetsAt: 140000 }] };
    const resetRead = ConnectedServiceQuotaGetResultV1Schema.parse({ ...quota, current: { ...quota.current!, meters: [meter],
      subscription },
      history: { entries: [{ id: 'one', observedAtMs: 138000, snapshot: ended }, { id: 'duplicate', observedAtMs: 138000, snapshot: ended },
        { id: 'same-second-correction', observedAtMs: 138001, snapshot: { ...ended, observedAtMs: 138001, fetchedAtMs: 138001,
          meters: [{ ...ended.meters[0]!, resetAtMs: 140356, resetsAt: 140356 }] } }], nextCursor: null },
    });
    expect.soft(resolveUsagePageAggregation({ queries: [query], nowMs: 150000, quota: { status: 'available', value: [resetRead] } }, bundledUsageModelPriceCatalog).results[0])
      .toMatchObject({ planInsights: { accounts: [{ pricePerReset: [{ status: 'available', amount: 20, currency: 'EUR', priceKind: 'entered',
        recordedResetCount: 1, coverage: 'recorded_subset', method: 'period_price_divided_by_recorded_resets' }] }] } });
    const invalidRead = { ...resetRead, history: { entries: [{ id: 'not-recorded', observedAtMs: 150000,
      snapshot: { ...ended, observedAtMs: 150000, state: 'not_loaded' as const, meters: [{ ...meter, resetAtMs: 150000, resetsAt: 150000 }] } }], nextCursor: null } };
    expect.soft(resolveUsagePageAggregation({ queries: [query], nowMs: 150000, quota: { status: 'available', value: [invalidRead] } }, bundledUsageModelPriceCatalog).results[0])
      .toMatchObject({ planInsights: { accounts: [{ pricePerReset: [{ status: 'insufficient_basis', reason: 'recorded_resets_unavailable' }] }] } });
    expect.soft(UsageQueryBatchResultSchema.safeParse({ v: 1, results: [{ ...slice, quota: undefined }] }).success).toBe(false);
  });
  it('reports an ended recorded week with explicit partial coverage, never a perfection score or assumed human presence', () => {
    const startMs = Date.UTC(2026, 9, 5);
    const endMs = Date.UTC(2026, 9, 12);
    const query = normalizeUsageQuery({ period: { startMs, endMs } });
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, activity: {
      calendarDays: [{ date: '2026-10-05', eventCount: 1 }, { date: '2026-10-07', eventCount: 2 }],
      weekdayHourBuckets: [],
    } });
    const slice = resolveUsagePageAggregation({ queries: [query], nowMs: endMs, accounting: [{ query, value, status: 'available' }] }, bundledUsageModelPriceCatalog).results[0]!;
    expect(slice).toMatchObject({ planInsights: { recordedWeek: { status: 'available', startMs, endMs,
      recordedActiveDays: 2, recordedEvents: 3, coverage: 'partial', method: 'recorded_calendar_week', humanPresence: 'unknown' } } });
    expect(slice).not.toHaveProperty('planInsights.recordedWeek.score');
    expect.soft(UsageQueryBatchResultSchema.safeParse({ v: 1, results: [{ ...slice,
      planInsights: { ...slice.planInsights, recordedWeek: { ...slice.planInsights!.recordedWeek, endMs: endMs + 1 } } }] }).success).toBe(false);
    const completeAccounting = UsageAnalyticsQueryResponseSchema.parse({ ...value,
      coverage: { status: 'complete', reasons: [], sources: [], missingDimensions: [], range: { complete: true }, ranked: [] } });
    expect(resolveUsagePageAggregation({ queries: [query], nowMs: endMs, accounting: [{ query, value: completeAccounting, status: 'available' }] }, bundledUsageModelPriceCatalog).results[0])
      .toMatchObject({ planInsights: { recordedWeek: { coverage: 'partial', accountingCoverage: 'complete', intervalCoverage: 'unknown' } } });
    expect(resolveUsagePageAggregation({ queries: [query], nowMs: endMs - 1, accounting: [{ query, value, status: 'available' }] }, bundledUsageModelPriceCatalog).results[0])
      .toMatchObject({ planInsights: { recordedWeek: { status: 'insufficient_basis', reason: 'week_not_ended' } } });
  });
  it('re-prices historical API-equivalent facts through Account overrides without changing vendor reports', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const historicalTokens = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 1_000_000 };
    const cost = { reportedUsd: 4, estimatedUsd: 1.75, currency: 'USD', costSource: 'provider_reported' };
    const value = UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: { eventCount: 1, tokens: historicalTokens, cost },
      contributions: [{ id: 'history', observedAtMs: 150, sessionId: 's', turnId: 't', agentId: 'codex', modelId: 'gpt-5.2',
        machineId: null, projectKey: null, workspaceId: null, source: 'runtime', tokens: historicalTokens, tokenCategories: historicalTokens, cost }],
      costFacts: [{ kind: 'reported', amountUsd: 4, currency: 'USD', source: 'provider_reported', tokens: historicalTokens,
        eventCount: 1, asOfMs: 150, complete: false }],
    });
    const result = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }],
      pricingOverrides: { 'gpt-5.2': { kind: 'rates', inputUsdPerMillion: 9, outputUsdPerMillion: 1 } },
    }, bundledUsageModelPriceCatalog);
    expect(result.results[0]!.costFactTotals?.find(fact => fact.kind === 'api_equivalent')?.amountUsd).toBe(9);
    expect(result.results[0]!.accounting!.totals.cost.reportedUsd).toBe(4);
    expect(result.results[0]!.accounting!.contributions![0]!.cost.estimatedUsd).toBe(1.75);
    expect(result.results[0]!.costFactTotals?.find(fact => fact.kind === 'reported')?.amountUsd).toBe(4);
    const retained = resolveUsagePageAggregation({ queries: [query], previous: result,
      accounting: [{ query, status: 'error', errorCode: 'network_error' }],
      pricingOverrides: { 'gpt-5.2': { kind: 'rates', inputUsdPerMillion: 13, outputUsdPerMillion: 1 } } }, bundledUsageModelPriceCatalog);
    expect(retained.results[0]!.costFactTotals?.find(fact => fact.kind === 'api_equivalent')?.amountUsd).toBe(13);
  });
  it('offers a query-bound recurring digest recipe without choosing or creating its Automation', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, machines: ['selected-machine'], costBasis: 'reported' });
    const result = resolveUsagePageAggregation({ queries: [query],
      accounting: [{ query, value: accounting, status: 'available', asOfMs: 200 }] }, bundledUsageModelPriceCatalog);
    const coach = result.results[0]!.coach!;
    expect(coach).toHaveProperty('digestSuggestion', {
      kind: 'recurring_automation', queryKey: result.results[0]!.key, lookbackMs: 100,
      query, actionId: 'workflow.trigger.add', requiredInputs: ['project', 'trigger'],
      target: { kind: 'inline', definition: expect.objectContaining({
        blocks: expect.arrayContaining([
          expect.objectContaining({ kind: 'step', id: 'digest' }),
          expect.objectContaining({ kind: 'action', actionId: 'notifications.notify_me' }),
        ]),
      }) },
    });
    expect(coach.digestSuggestion).not.toHaveProperty('project');
    expect(coach.digestSuggestion).not.toHaveProperty('trigger');
    expect(UsageQueryBatchResultSchema.safeParse(result).success).toBe(true);
    const emptyPeriod = normalizeUsageQuery({ ...query, period: { startMs: 100, endMs: 100 } });
    expect(resolveUsagePageAggregation({ queries: [emptyPeriod] }, bundledUsageModelPriceCatalog).results[0]!.coach).not.toHaveProperty('digestSuggestion');
  });
  it('keeps conservative witnessed accounting freshness and never substitutes an unavailable source or the clock', () => {
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, coverage: { status: 'partial', reasons: [],
      sources: [{ source: 'a', path: 'native', status: 'available', asOfMs: 180, eventCount: 1 },
        { source: 'b', path: 'runtime', status: 'partial', asOfMs: 160, eventCount: 1 },
        { source: 'c', path: 'unknown', status: 'unsupported', asOfMs: 1, eventCount: 0 }],
      missingDimensions: [], range: { complete: false }, ranked: [] } });
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const slice = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }] }, bundledUsageModelPriceCatalog).results[0]!;
    expect(slice.coach).toMatchObject({ asOfMs: 160, currentness: 'current' });
    expect(slice.sources.find(row => row.source === 'accounting')?.asOfMs).toBe(160);
    const unknown = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value: accounting, status: 'available' }] }, bundledUsageModelPriceCatalog).results[0]!;
    expect(unknown.coach).toMatchObject({ asOfMs: null, currentness: 'unknown' });
  });
  it('totals each monetary kind and denomination with all contributing source provenance', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const fact = { kind: 'reported' as const, currency: 'USD', amountUsd: 2, tokens, eventCount: 1, asOfMs: 180, complete: true };
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, costFacts: [
      { ...fact, source: 'native:a' }, { ...fact, source: 'runtime:b', amountUsd: 3, asOfMs: 150, complete: false },
      { ...fact, source: 'native:a', currency: 'EUR', amountUsd: 4 },
      { ...fact, source: 'invoice', kind: 'invoice', amountUsd: 10 },
      { ...fact, source: 'unknown', kind: 'unpriced', amountUsd: null },
    ] });
    const result = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }] }, bundledUsageModelPriceCatalog);
    expect(result.results[0]).toHaveProperty('costFactTotals', [
      { ...fact, amountUsd: 5, tokens: { input: 24, output: 8, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 32 }, eventCount: 2, asOfMs: 150, complete: false, sources: ['native:a', 'runtime:b'] },
      { ...fact, currency: 'EUR', amountUsd: 4, sources: ['native:a'] },
      { ...fact, kind: 'invoice', amountUsd: 10, sources: ['invoice'] },
      { ...fact, kind: 'unpriced', amountUsd: null, sources: ['unknown'] },
    ]);
    const slice = result.results[0]!;
    expect(UsageQueryBatchResultSchema.safeParse({ ...result, results: [{ ...slice, accounting: undefined }] }).success).toBe(false);
    expect(UsageQueryBatchResultSchema.safeParse({ ...result, results: [{ ...slice,
      costFactTotals: slice.costFactTotals?.map(total => ({ ...total, sources: ['fictional'] })),
    }] }).success).toBe(false);
  });
  it('carries overlapping qualified pools separately from unique quota accounting and withdraws denied selector evidence', () => {
    const query = normalizeUsageQuery({ machines: ['selected-machine'] });
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const selected = { profileId: 'work', priority: 1, createdAtMs: 1, enabled: true, leastLimitedScore: 80 };
    const group = { service, groupId: 'primary' };
    const value = { group, observedAtMs: 100, selection: { selected, reason: 'selected' as const, excluded: [],
      decisionTrace: { activeProfileId: 'work', reason: 'selected' as const, strategy: 'priority' as const,
        selectionBasis: 'active_stickiness' as const, sticky: true, orderedEligibleCandidates: [selected], candidates: [] } } };
    const pools = [
      { group, memberAccountIds: ['work', 'personal'], activeAccountId: 'work',
        selection: { status: 'available' as const, machineId: 'selected-machine', value, asOfMs: 100 } },
      { group: { service, groupId: 'secondary' }, memberAccountIds: ['work'], activeAccountId: null,
        selection: { status: 'error' as const, errorCode: 'permission_denied', value } },
    ];
    const nowMs = 100;
    function quotaRead(accountId: string, limit: number, used: number, meter?: {
      utilizationPct?: number; resetsAt?: number | null; windowDurationMs?: number;
    }) {
      const recordKey = { providerId: 'codex', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
      return ConnectedServiceQuotaGetResultV1Schema.parse({ source: { ref: { service, accountId }, bindingKind: 'account' },
        current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'codex',
          accountSubject: { kind: 'providerSubject', id: accountId }, observedAtMs: nowMs, fetchedAtMs: nowMs,
          staleAfterMs: 300_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: null,
          meters: [{ meterId: 'weekly', label: 'Weekly', used, limit, utilizationPct: used / limit * 100,
            unit: 'count', status: 'ok', resetsAt: 604_800_000, windowDurationMs: 604_800_000, ...meter }] }, pace: [], targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' } });
    }
    const result = resolveUsagePageAggregation({ queries: [query], nowMs, pools: [{ query, value: pools }],
      quota: { status: 'available', value: [quotaRead('work', 100, 26, { utilizationPct: 60 }), quotaRead('personal', 200, 150)] } }, bundledUsageModelPriceCatalog);
    expect(result.results[0]).toMatchObject({ pools: [pools[0], {
      group: pools[1]!.group, memberAccountIds: ['work'], activeAccountId: null,
      selection: { status: 'error', errorCode: 'permission_denied' },
    }] });
    const headline = UsageQueryBatchResultSchema.parse(result).results[0]!.pooledHeadline;
    expect(headline).toMatchObject({ kind: 'available', accountCount: 2, windowLabel: 'Weekly',
      segments: [{ accountId: 'work', meterId: 'weekly' }, { accountId: 'personal', meterId: 'weekly' }] });
    expect.soft(headline?.kind === 'available' ? headline.remainingFraction : undefined).toBeCloseTo(124 / 300);
    for (const meter of [{ resetsAt: null }, { windowDurationMs: undefined }]) {
      const missingClock = resolveUsagePageAggregation({ queries: [query], nowMs, pools: [{ query, value: pools }],
        quota: { status: 'available', value: [quotaRead('work', 100, 26, meter), quotaRead('personal', 200, 150, meter)] },
      }, bundledUsageModelPriceCatalog);
      expect.soft(missingClock.results[0]!.pooledHeadline, JSON.stringify(meter))
        .toEqual({ kind: 'member_count', accountCount: 2 });
    }
    expect(UsageQueryBatchResultSchema.safeParse({ ...result, results: [{ ...result.results[0], pools: [pools[1]] }] }).success).toBe(false);
  });
  it('shows an account its pool saw refused as used up until its reset, and the last reading after it', () => {
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const query = normalizeUsageQuery({ includeAccounting: false });
    const hour = 3_600_000;
    const refusedUntilMs = 5 * hour;
    const read = (accountId: string) => {
      const recordKey = { providerId: 'codex', accountSubjectId: accountId, subjectKind: 'account', quotaScope: 'account' } as const;
      const meter = { used: 10, limit: 100, utilizationPct: 10, unit: 'count', status: 'ok' };
      return ConnectedServiceQuotaGetResultV1Schema.parse({ source: { ref: { service, accountId }, bindingKind: 'account' },
        current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'codex',
          accountSubject: { kind: 'providerSubject', id: accountId }, observedAtMs: 1, fetchedAtMs: 1,
          staleAfterMs: 300_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: null,
          meters: [
            { ...meter, meterId: 'session', label: 'Session', resetsAt: refusedUntilMs - 1_000, resetAtMs: refusedUntilMs - 1_000, windowDurationMs: 5 * hour },
            { ...meter, meterId: 'weekly', label: 'Weekly', resetsAt: 100 * hour, windowDurationMs: 168 * hour },
          ] },
        pace: ['session', 'weekly'].map(meterId => ({ meterId, value: { status: 'unavailable', reason: 'not_loaded' } })),
        targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' } });
    };
    const member = (connectedAccountId: string, state = {}) => ({ v: 1 as const, connectedAccountId, priority: 1, enabled: true,
      state, createdAt: 0, updatedAt: 0 });
    const pools = [{ group: { service, groupId: 'pool' }, activeAccountId: 'other', selection: { status: 'pending' as const },
      ...projectUsagePoolRoster([member('refused', { quotaExhaustedUntilMs: refusedUntilMs, lastFailureKind: 'usage_limit' }), member('other')]) }];
    const quota = [read('refused'), read('other')];
    const at = (nowMs: number) => UsageQueryBatchResultSchema.parse(resolveUsageQuotaPageAggregation({ queries: [query], nowMs,
      pools: [{ query, value: pools }], quota: { status: 'available', value: quota } })).results[0]!;

    const [refused, other] = at(2 * hour).quota!;
    expect(refused!.current?.meters).toMatchObject([
      { meterId: 'session', remainingPct: 0, usedPct: 100, isExhausted: true, resetsAt: refusedUntilMs, resetAtMs: refusedUntilMs },
      { meterId: 'weekly', used: 10, resetsAt: 100 * hour },
    ]);
    expect(refused!.pace.map(({ meterId }) => meterId)).toEqual(['weekly']);
    expect(other).toEqual(quota[1]);
    expect(at(refusedUntilMs).quota).toEqual(quota);
  });
  it('takes only the limit the vendor named from an account whose limits renew together', () => {
    const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
    const recordKey = { providerId: 'claude', accountSubjectId: 'refused', subjectKind: 'account', quotaScope: 'account' } as const;
    const query = normalizeUsageQuery({ includeAccounting: false });
    const meter = { used: 10, limit: 100, utilizationPct: 10, unit: 'count', status: 'ok', resetsAt: 9_000, windowDurationMs: 8_000 };
    const usedUp = (names: readonly string[], lastFailureProviderLimitId: string) => {
      const read = ConnectedServiceQuotaGetResultV1Schema.parse({ source: { ref: { service, accountId: 'refused' }, bindingKind: 'account' },
        current: { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'claude',
          accountSubject: { kind: 'providerSubject', id: 'refused' }, observedAtMs: 1, fetchedAtMs: 1,
          staleAfterMs: 300_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', planLabel: null,
          meters: names.map(meterId => ({ ...meter, meterId, label: meterId, providerLimitId: meterId })) },
        pace: names.map(meterId => ({ meterId, value: { status: 'unavailable', reason: 'not_loaded' } })),
        targets: [], waitingWork: { status: 'unavailable', reason: 'unsupported' } });
      const pools = [{ group: { service, groupId: 'pool' }, activeAccountId: null, selection: { status: 'pending' as const },
        ...projectUsagePoolRoster([{ v: 1, connectedAccountId: 'refused', priority: 1, enabled: true, createdAt: 0, updatedAt: 0,
          state: { quotaExhaustedUntilMs: 9_000, lastFailureKind: 'usage_limit', lastFailureProviderLimitId } }]) }];
      const [refused] = UsageQueryBatchResultSchema.parse(resolveUsageQuotaPageAggregation({ queries: [query], nowMs: 5_000,
        pools: [{ query, value: pools }], quota: { status: 'available', value: [read] } })).results[0]!.quota!;
      expect(refused!.pace.map(({ meterId }) => meterId))
        .toEqual(refused!.current!.meters.filter(row => !row.isExhausted).map(row => row.meterId));
      return refused!.current!.meters.filter(row => row.isExhausted).map(row => row.meterId);
    };
    for (const names of [['seven_day', 'seven_day_opus'], ['seven_day_opus', 'seven_day']]) {
      expect.soft(usedUp(names, 'seven_day_opus')).toEqual(['seven_day_opus']);
      expect.soft(usedUp(names, 'seven_day')).toEqual(['seven_day']);
      // A name this reading does not use leaves only the reset to go by.
      expect.soft(usedUp(names, 'renamed_limit')).toEqual([names[0]]);
    }
  });
  it('retains exact admitted pool decisions through repeated failed reads and replaces them on recovery', () => {
    const query = normalizeUsageQuery({ includeAccounting: false, machines: ['machine'] });
    const group = { service: { pluginId: 'test.provider', localId: 'account' }, groupId: 'pool' };
    const selected = { profileId: 'work', priority: 1, createdAtMs: 1, enabled: true, leastLimitedScore: 80 };
    const value = { group, observedAtMs: 100, selection: { selected, reason: 'selected' as const, excluded: [],
      decisionTrace: { activeProfileId: 'work', reason: 'selected' as const, strategy: 'priority' as const,
        selectionBasis: 'active_stickiness' as const, sticky: true, orderedEligibleCandidates: [selected], candidates: [] } } };
    const pool = { group, memberAccountIds: ['work'], activeAccountId: 'work',
      selection: { status: 'available' as const, machineId: 'machine', value, asOfMs: 100 } };
    const quota = { status: 'unsupported' as const };
    const first = resolveUsagePageAggregation({ queries: [query], quota, pools: [{ query, value: [pool] }] }, bundledUsageModelPriceCatalog);
    let previous = first;
    for (const errorCode of ['MACHINE_RPC_TIMEOUT', 'connected_service_request_failed']) {
      previous = resolveUsagePageAggregation({ queries: [query], previous, quota, pools: [{ query, value: [{ ...pool,
        selection: { status: 'error', machineId: 'machine', errorCode } }] }] }, bundledUsageModelPriceCatalog);
      expect(previous.results[0]?.pools?.[0]?.selection).toEqual({ status: 'stale', machineId: 'machine', value, asOfMs: 100, errorCode });
      expect(previous.results[0]?.sources).toContainEqual({ source: 'selection:test.provider/account:pool', status: 'stale', asOfMs: 100, errorCode });
      expect(previous.results[0]?.pending).toBe(false);
      expect(UsageQueryBatchResultSchema.safeParse(previous).success).toBe(true);
    }
    for (const errorCode of ['denied', 'permission_denied', 'unauthorized', 'forbidden', 'stale_surface', 'cancelled']) {
      const refused = resolveUsagePageAggregation({ queries: [query], previous, quota, pools: [{ query, value: [{ ...pool,
        selection: { status: 'error', machineId: 'machine', errorCode } }] }] }, bundledUsageModelPriceCatalog);
      expect(refused.results[0]?.pools?.[0]?.selection.value).toBeUndefined();
      const failedAfterRefusal = resolveUsagePageAggregation({ queries: [query], previous: refused, quota, pools: [{ query, value: [{ ...pool,
        selection: { status: 'error', machineId: 'machine', errorCode: 'MACHINE_RPC_TIMEOUT' } }] }] }, bundledUsageModelPriceCatalog);
      expect(failedAfterRefusal.results[0]?.pools?.[0]?.selection.value).toBeUndefined();
    }
    const offline = resolveUsagePageAggregation({ queries: [query], previous, quota, pools: [{ query, value: [{ ...pool,
      selection: { status: 'unsupported', errorCode: 'no_machine' } }] }] }, bundledUsageModelPriceCatalog);
    expect(offline.results[0]?.pools?.[0]?.selection).toMatchObject({ status: 'stale', machineId: 'machine', value, asOfMs: 100, errorCode: 'no_machine' });
    const changedMachine = resolveUsagePageAggregation({ queries: [query], previous, quota, pools: [{ query, value: [{ ...pool,
      selection: { status: 'error', machineId: 'other', errorCode: 'MACHINE_RPC_TIMEOUT' } }] }] }, bundledUsageModelPriceCatalog);
    expect(changedMachine.results[0]?.pools?.[0]?.selection.value).toBeUndefined();
    const changedMembership = resolveUsagePageAggregation({ queries: [query], previous, quota, pools: [{ query, value: [{ ...pool,
      memberAccountIds: ['personal'], selection: { status: 'error', machineId: 'machine', errorCode: 'MACHINE_RPC_TIMEOUT' } }] }] }, bundledUsageModelPriceCatalog);
    expect(changedMembership.results[0]?.pools?.[0]?.selection.value).toBeUndefined();
    const recovered = resolveUsagePageAggregation({ queries: [query], previous, quota, pools: [{ query, value: [{ ...pool,
      selection: { ...pool.selection, value: { ...value, observedAtMs: 200 }, asOfMs: 200 } }] }] }, bundledUsageModelPriceCatalog);
    expect(recovered.results[0]?.pools?.[0]?.selection).toEqual({ ...pool.selection, value: { ...value, observedAtMs: 200 }, asOfMs: 200 });
    expect(resolveUsagePageAggregation({ queries: [query], previous, quota, pools: [{ query, value: [] }] }, bundledUsageModelPriceCatalog).results[0]?.pools).toEqual([]);
  });
  it('publishes all Coach evidence states on the same admitted query rather than a separate detector read', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const result = resolveUsagePageAggregation({ queries: [query],
      accounting: [{ query, value: accounting, status: 'available', asOfMs: 200 }] }, bundledUsageModelPriceCatalog);
    expect(result).toMatchObject({ results: [{ coach: {
      period: { startMs: 100, endMs: 200 },
      evaluations: expect.arrayContaining([
        expect.objectContaining({ detectorId: 'duplicated_instructions', status: 'insufficient_evidence' }),
        expect.objectContaining({ detectorId: 'cache_busting_prompt_changes', status: 'insufficient_evidence' }),
      ]),
    } }] });
    const unavailable = resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog);
    expect(unavailable.results[0]?.coach).toMatchObject({ asOfMs: null, currentness: 'unknown', findings: [] });
    expect(unavailable.results[0]?.coach?.evaluations).toHaveLength(USAGE_COACH_DETECTOR_IDS.length);
  });
  it('uses witnessed private approval pairs only on their admitted Coach query', () => {
    const query = normalizeUsageQuery({ session: 'session', period: { startMs: 100, endMs: 200 } });
    const other = normalizeUsageQuery({ ...query, session: 'other' });
    const detail = { status: 'partial' as const, facts: [], acceptedInputs: [], permissions: [{
      requestId: 'request', workId: JSON.stringify(['session', 'turn']), requestedAtMs: 120,
      decidedAtMs: 160, toolId: 'Bash', answeringClientCategory: null,
    }] };
    const result = resolveUsagePageAggregation({ queries: [query, other], howYouWork: [{ query, detail, asOfMs: 200 }] }, bundledUsageModelPriceCatalog);
    expect(result.results[0]).toHaveProperty('coach.findings', expect.arrayContaining([
      expect.objectContaining({ detectorId: 'approval_friction', coverage: 'partial',
        measurements: expect.arrayContaining([{ metric: 'permission_wait', value: 40, unit: 'milliseconds' }]) }),
    ]));
    expect(result.results[1]).toHaveProperty('coach.findings', []);
    const pending = resolveUsagePageAggregation({ queries: [query, other], previous: result,
      sources: [{ source: 'how_you_work', status: 'pending' }],
      accounting: [{ query, value: accounting, status: 'available', asOfMs: 210 }] }, bundledUsageModelPriceCatalog);
    expect(pending.results[0]?.coach).toMatchObject({ currentness: 'stale', findings: [
      expect.objectContaining({ detectorId: 'approval_friction', currentness: 'stale', remedy: null, action: null }),
    ] });
    expect(pending.results[1]).toHaveProperty('coach.findings', []);
    expect(UsageQueryBatchResultSchema.safeParse(pending).success).toBe(true);
    const failed = resolveUsagePageAggregation({ queries: [query, other], previous: result,
      howYouWork: [{ query, errorCode: 'usage_session_evidence_read_failed' }] }, bundledUsageModelPriceCatalog);
    expect(failed.results[0]?.sources).toContainEqual({ source: 'how_you_work', status: 'stale', asOfMs: 200, errorCode: 'usage_session_evidence_read_failed' });
    expect(failed.results[0]?.coach?.findings[0]?.evidenceKey).toBe(result.results[0]?.coach?.findings[0]?.evidenceKey);
    expect(failed.results[0]?.coach?.findings[0]).toMatchObject({ currentness: 'stale', remedy: null, action: null });
    expect(failed.results[1]).toHaveProperty('coach.findings', []);
    expect(UsageQueryBatchResultSchema.safeParse(failed).success).toBe(true);
    for (const errorCode of ['denied', 'permission_denied', 'unauthorized', 'forbidden', 'stale_surface', 'cancelled']) {
      const refused = resolveUsagePageAggregation({ queries: [query], previous: result, howYouWork: [{ query, errorCode }] }, bundledUsageModelPriceCatalog);
      expect(refused.results[0]).toHaveProperty('coach.findings', []);
      expect(refused.results[0]?.howYouWork?.intervals).toBeNull();
      expect(UsageQueryBatchResultSchema.safeParse(refused).success).toBe(true);
    }
    const refusedBeforeFailure = resolveUsagePageAggregation({ queries: [query], previous: result,
      howYouWork: [{ query, detail: { status: 'unknown' }, errorCode: 'usage_session_evidence_read_failed' }] }, bundledUsageModelPriceCatalog);
    expect(refusedBeforeFailure.results[0]).toHaveProperty('coach.findings', []);
    expect(UsageQueryBatchResultSchema.safeParse(refusedBeforeFailure).success).toBe(true);
    const denied = resolveUsagePageAggregation({ queries: [query], howYouWork: [{ query,
      detail: { ...detail, status: 'unknown' }, asOfMs: 200 }], previous: result }, bundledUsageModelPriceCatalog);
    expect(denied.results[0]).toHaveProperty('coach.findings', []);
    expect(UsageQueryBatchResultSchema.safeParse({ ...result, results: [{ ...result.results[0],
      sources: [{ source: 'how_you_work', status: 'unknown' }] }] }).success).toBe(false);
  });
  it('retains an open-query finding identity when only its observation clock advances', () => {
    const query = normalizeUsageQuery({ session: 'session', period: { startMs: 100 } });
    const detail = { status: 'partial' as const, facts: [], acceptedInputs: [], permissions: [{
      requestId: 'request', workId: JSON.stringify(['session', 'turn']), requestedAtMs: 120,
      decidedAtMs: 160, toolId: 'Bash', answeringClientCategory: null,
    }] };
    const read = (asOfMs: number, decidedAtMs = 160) => resolveUsagePageAggregation({ queries: [query],
      howYouWork: [{ query, detail: { ...detail, permissions: [{ ...detail.permissions[0]!, decidedAtMs }] }, asOfMs }] }, bundledUsageModelPriceCatalog);
    const first = read(200).results[0]!.coach!.findings.find(row => row.detectorId === 'approval_friction')!;
    const refreshed = read(201).results[0]!.coach!.findings.find(row => row.detectorId === 'approval_friction')!;
    expect(first).toBeDefined();
    expect(refreshed).toMatchObject({ evidenceKey: first.evidenceKey, asOfMs: 201, period: { startMs: 100, endMs: 201 } });
    const changed = read(201, 170).results[0]!.coach!.findings.find(row => row.detectorId === 'approval_friction')!;
    expect(changed.evidenceKey).not.toBe(first.evidenceKey);
  });
  it('keeps opened allowance facts separate from accounting totals', () => {
    const query = normalizeUsageQuery({});
    const allowance = { source: { bindingKind: 'account' as const, ref: {
      service: { pluginId: 'test.provider', localId: 'account' }, accountId: 'personal',
    } }, current: null, pace: [], targets: [], waitingWork: { status: 'unavailable' as const, reason: 'read_failed' as const } };
    const result = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value: accounting, status: 'available' }],
      quota: { status: 'available', value: [allowance] } }, bundledUsageModelPriceCatalog);
    expect(result.results[0]?.quota).toEqual([allowance]);
    expect(result.results[0]?.accounting?.totals).toEqual(accounting.totals);
    expect(UsageQueryBatchResultSchema.safeParse({ ...result, results: [{ ...result.results[0],
      sources: [{ source: 'quota', status: 'error', errorCode: 'denied' }] }] }).success).toBe(false);
  });
  it('retains exact-query authorized facts on refresh failure without retaining denied or changed-scope facts', () => {
    const query = normalizeUsageQuery({ agents: ['a'] });
    const other = normalizeUsageQuery({ agents: ['b'] });
    const previous = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value: accounting, status: 'available' }] }, bundledUsageModelPriceCatalog);
    const refreshed = resolveUsagePageAggregation({ queries: [query, other], previous,
      accounting: [{ query, status: 'error', errorCode: 'usage_analytics_query_failed' }, { query: other, status: 'error' }] }, bundledUsageModelPriceCatalog);
    expect(refreshed.results[0]?.accounting).toEqual(accounting);
    expect(refreshed.results[0]?.sources).toContainEqual({ source: 'accounting', status: 'error', errorCode: 'usage_analytics_query_failed' });
    expect(refreshed.results[1]?.accounting).toBeUndefined();
    for (const errorCode of ['denied', 'permission_denied']) {
      const denied = resolveUsagePageAggregation({ queries: [query], previous, accounting: [{ query, status: 'error', errorCode }] }, bundledUsageModelPriceCatalog);
      expect(denied.results[0]?.accounting).toBeUndefined();
    }
  });
  it('projects producer progress only into the slice that observed it', () => {
    const query = normalizeUsageQuery({ agents: ['a'] });
    const other = normalizeUsageQuery({ agents: ['b'] });
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, coverage: {
      status: 'partial', reasons: ['incomplete_history'], missingDimensions: [], range: { complete: false }, ranked: [],
      sources: [{ source: 'native:capture', path: 'native', status: 'pending', eventCount: 1, asOfMs: 200 }],
    } });
    const result = resolveUsagePageAggregation({ queries: [query, other], accounting: [{ query, value, status: 'available' }] }, bundledUsageModelPriceCatalog);
    expect(result.results[0]?.sources).toContainEqual({ source: 'native:capture', status: 'pending', asOfMs: 200 });
    expect(result.results[1]?.sources.some(source => source.source === 'native:capture')).toBe(false);
  });
  it('retains exact preceding-period facts on ordinary comparison refresh failure', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const comparison = resolveUsagePageAccountingRequests([query], 200)[1]!;
    const previous = resolveUsagePageAggregation({ queries: [query], accounting: [
      { query, value: accounting, status: 'available' }, { query: comparison, value: accounting, status: 'available', asOfMs: 100 },
    ] }, bundledUsageModelPriceCatalog);
    const result = resolveUsagePageAggregation({ queries: [query], previous, accounting: [
      { query, value: accounting, status: 'available' }, { query: comparison, status: 'error', errorCode: 'usage_query_failed' },
    ] }, bundledUsageModelPriceCatalog);
    expect(result.results[0]?.comparison).toMatchObject({ accounting, source: { status: 'error', asOfMs: 100 } });
    const denied = resolveUsagePageAggregation({ queries: [query], previous, accounting: [
      { query, value: accounting, status: 'available' }, { query: comparison, status: 'error', errorCode: 'permission_denied' },
    ] }, bundledUsageModelPriceCatalog);
    expect(denied.results[0]?.accounting).toEqual(accounting);
    expect(denied.results[0]?.comparison?.accounting).toBeUndefined();
  });
  it('delivers the accounting refusal for a rolling Session comparison without witnessed coverage', () => {
    const nowMs = Date.parse('2026-11-18T21:22:00Z');
    const query = normalizeUsageQuery({ period: { relative: '7days' }, session: 'usage-fixture',
      includeComparison: true, includeInsights: true, includeQuota: false, includeSessionEvidence: false, includeWorkEvidence: false });
    const result = resolveUsagePageAggregation({ queries: [query], nowMs,
      accounting: [{ query, period: resolveUsageQueryPeriod(query, nowMs), status: 'error', errorCode: 'denied' }],
    }, bundledUsageModelPriceCatalog);

    const [slice] = UsageQueryBatchResultSchema.parse(result).results;
    expect(slice?.sources).toContainEqual({ source: 'accounting', status: 'error', errorCode: 'denied' });
    expect(slice?.accounting).toBeUndefined();
    expect(slice?.comparison).toBeUndefined();
    expect(slice?.pending).toBe(false);
  });
  it('publishes available rolling accounting totals without an unwitnessed comparison', () => {
    const nowMs = Date.parse('2026-11-18T21:22:00Z');
    const query = normalizeUsageQuery({ period: { relative: '7days' }, includeComparison: true,
      includeQuota: false, includeSessionEvidence: false, includeWorkEvidence: false });
    const period = resolveUsageQueryPeriod(query, nowMs);
    const result = resolveUsagePageAggregation({ queries: [query], nowMs,
      accounting: [{ query, period, value: accounting, status: 'available' }],
    }, bundledUsageModelPriceCatalog);

    const [slice] = UsageQueryBatchResultSchema.parse(result).results;
    expect(slice?.accounting?.totals).toEqual(accounting.totals);
    expect(slice?.comparison).toBeUndefined();
    expect(slice?.pending).toBe(false);
  });
  it('exposes private witnessed work only on its exact admitted query slice', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const other = normalizeUsageQuery({ period: { startMs: 0, endMs: 100 } });
    const result = resolveUsagePageAggregation({ queries: [query, other], howYouWork: [{ query, detail: {
      status: 'partial', facts: [{ workId: 't', evidenceId: 't', kind: 'busy', agentId: null, machineId: null, startMs: 100, endMs: 180 }],
      permissions: [], acceptedInputs: [],
    } }] }, bundledUsageModelPriceCatalog);
    expect(result.results[0]?.howYouWork).toMatchObject({ detailStatus: 'partial', intervals: { elapsedBusyMs: 80 } });
    expect(result.results[1]?.howYouWork).toMatchObject({ detailStatus: 'unknown', intervals: null });
    const pending = resolveUsagePageAggregation({ queries: [query], previous: result,
      sources: [{ source: 'how_you_work', status: 'pending' }] }, bundledUsageModelPriceCatalog);
    expect(pending.results[0]?.howYouWork).toEqual(result.results[0]?.howYouWork);
    expect(pending.results[0]?.coach?.currentness).not.toBe('current');
    const unavailable = resolveUsagePageAggregation({ queries: [query], previous: result,
      howYouWork: [{ query, detail: { status: 'unknown' } }] }, bundledUsageModelPriceCatalog);
    expect(unavailable.results[0]?.howYouWork?.intervals).toBeNull();
  });
  it('honors Account check choices before evaluation and while prior detail is retained', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const detail = { status: 'partial' as const, permissions: [{ workId: 'turn', requestId: 'permission',
      requestedAtMs: 120, decidedAtMs: 160, toolId: 'Bash', answeringClientCategory: null }], facts: [], acceptedInputs: [] };
    const previous = resolveUsagePageAggregation({ queries: [query], howYouWork: [{ query, detail, asOfMs: 200 }] }, bundledUsageModelPriceCatalog);
    expect(previous.results[0]!.coach!.findings.some(finding => finding.detectorId === 'approval_friction')).toBe(true);
    const coachPreferences = { v: 1 as const, disabledChecks: ['approval_friction' as const], modelSuggestion: 'off' as const };
    for (const source of [{ howYouWork: [{ query, detail, asOfMs: 200 }] },
      { previous, sources: [{ source: 'how_you_work', status: 'pending' as const }] }]) {
      const coach = resolveUsagePageAggregation({ queries: [query], ...source, coachPreferences }, bundledUsageModelPriceCatalog).results[0]!.coach!;
      expect(coach.evaluations.find(row => row.detectorId === 'approval_friction')?.status).toBe('disabled');
      expect(coach.evaluations.find(row => row.detectorId === 'model_misfit')?.status).toBe('disabled');
      expect(coach.findings).toEqual([]);
    }
    const disabled = resolveUsagePageAggregation({ queries: [query], howYouWork: [{ query, detail, asOfMs: 200 }], coachPreferences }, bundledUsageModelPriceCatalog);
    const enabledAgain = resolveUsagePageAggregation({ queries: [query], previous: disabled,
      sources: [{ source: 'how_you_work', status: 'pending' }] }, bundledUsageModelPriceCatalog).results[0]!.coach!;
    expect(enabledAgain.evaluations.find(row => row.detectorId === 'approval_friction')?.status).toBe('insufficient_evidence');
    const openQuery = normalizeUsageQuery({ period: { startMs: 100 } });
    const openPrevious = resolveUsagePageAggregation({ queries: [openQuery], howYouWork: [{ query: openQuery, detail, asOfMs: 200 }] }, bundledUsageModelPriceCatalog);
    const openPending = resolveUsagePageAggregation({ queries: [openQuery], previous: openPrevious, coachPreferences,
      sources: [{ source: 'how_you_work', status: 'pending' }] }, bundledUsageModelPriceCatalog).results[0]!.coach!;
    expect(openPending.evaluations.find(row => row.detectorId === 'approval_friction')?.status).toBe('disabled');
    const unavailable = resolveUsagePageAggregation({ queries: [query], previous,
      sources: [{ source: 'how_you_work', status: 'pending' }], coachPreferences: null }, bundledUsageModelPriceCatalog).results[0]!.coach!;
    expect(unavailable.findings).toEqual([]);
    expect(unavailable.evaluations.every(row => row.status === 'insufficient_evidence')).toBe(true);
  });
  it.each([
    { status: 'unsupported' },
    { status: 'error', errorCode: 'work_evidence_failed' },
    { status: 'error', errorCode: 'forbidden', evidence: [], branchEvidence: [] },
    { status: 'partial', evidence: [], branchEvidence: [] },
  ] satisfies readonly Omit<UsageWorkSourceSnapshot, 'query'>[])('does not date pending Work from an unreadable $status answer ($errorCode)', work => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 250 }, includeWorkEvidence: true });
    const read = [{ query, value: accounting, status: 'available' as const }];
    const previous = resolveUsagePageAggregation({ queries: [query], accounting: read,
      work: [{ query, ...work, asOfMs: 225 }] }, bundledUsageModelPriceCatalog);
    expect(previous.results[0]?.sources.find(source => source.source === 'work')?.asOfMs).toBe(225);
    const pending = resolveUsagePageAggregation({ queries: [query], accounting: read,
      work: [{ query, status: 'pending' }], previous }, bundledUsageModelPriceCatalog);
    const slice = UsageQueryBatchResultSchema.parse(pending).results[0]!;
    expect(slice.sources).toContainEqual({ source: 'work', status: 'pending' });
  });

  it('keeps an equal unknown Work observation until accounting admits a Work read', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 250 }, includeWorkEvidence: true });
    const project = (input: Parameters<typeof resolveUsagePageAggregation>[0]) =>
      resolveUsagePageAggregation(input, bundledUsageModelPriceCatalog);
    const read = { query, value: accounting, status: 'available' as const };
    const previous = project({ queries: [query], accounting: [read], work: [{ query, status: 'unknown', asOfMs: 225 }] });
    const pending = [{ query, status: 'pending' as const }];
    const replacing = project({ queries: [query], accounting: [{ ...read, status: 'pending' }], work: pending, previous });
    const work = (batch: typeof previous) => batch.results[0]?.sources.find(source => source.source === 'work');
    expect(work(replacing)).toBe(work(previous));

    const admitted = project({ queries: [query], previous, work: pending, accounting: [{ ...read, value: { ...accounting,
      contributions: [{ id: 'accounting-event', sessionId: 'work-session', turnId: 'work-turn', observedAtMs: 200,
        agentId: null, modelId: null, machineId: null, projectKey: null, workspaceId: null, source: null, tokens,
        cost: { reportedUsd: 0.02, estimatedUsd: 0, currency: 'USD' } }],
    } }] });
    expect(work(admitted)).toEqual({ source: 'work', status: 'pending' });
  });

  it('composes Work only from the exact admitted accounting query and witnessed turns', () => {
    const query = normalizeUsageQuery({ session: 'session', period: { startMs: 100, endMs: 200 } });
    const other = normalizeUsageQuery({ ...query, agents: ['other'] });
    const contribution = { id: 'cost', observedAtMs: 150, sessionId: 'session', turnId: 'turn', agentId: null,
      modelId: null, machineId: null, projectKey: null, workspaceId: null, source: null, tokens,
      cost: { reportedUsd: 0.02, estimatedUsd: 0, currency: 'USD' } };
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, contributions: [contribution] });
    const witness: UsageWorkEvidence = { sessionId: 'session', turnId: 'turn', repositoryKey: 'repo',
      checkpointRef: 'checkpoint', checkpointCommitSha: 'a'.repeat(40), commitSha: 'b'.repeat(40),
      attributionScope: 'no_happier_checkpoint_overlap_observed', pullRequest: {
        provider: { id: 'forge', kind: 'github', displayName: 'Forge', baseUrl: 'https://github.com',
          nameWithOwner: 'owner/repo', urlSafety: { allowedSchemes: ['https:'] } },
        number: 1, title: 'Work', url: 'https://github.com/owner/repo/pull/1', baseBranch: 'main', headBranch: 'feature', state: 'open',
      } };
    const result = resolveUsagePageAggregation({ queries: [query, other], accounting: [{ query, value, status: 'available' }],
      work: [{ query, status: 'available', asOfMs: 225, evidence: [witness], pullRequestReadSessions: ['session'] }] }, bundledUsageModelPriceCatalog);
    expect(result.results[0]?.work?.allocations).toMatchObject([{ contributionId: contribution.id, reason: 'allocated', outcome: { repositoryKey: 'repo' } }]);
    expect(result.results[0]?.sources).toContainEqual({ source: 'work', status: 'available', asOfMs: 225 });
    expect(result.results[0]?.workSummary).toMatchObject({ pullRequestsRead: true, mergedPrCount: 0 });
    expect(result.results[1]?.work).toBeUndefined();
    expect(UsageQueryBatchResultSchema.safeParse(result).success).toBe(true);
    const pending = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }],
      work: [{ query, status: 'pending' }], previous: result }, bundledUsageModelPriceCatalog);
    expect(pending.results[0]?.work).toEqual(result.results[0]?.work);
    const pendingSlice = UsageQueryBatchResultSchema.parse(pending).results[0]!;
    expect(pendingSlice.sources).toContainEqual({ source: 'work', status: 'pending', asOfMs: 225 });
    expect(pendingSlice.workSummary?.pullRequestsRead).toBeUndefined();
    expect(pendingSlice.workSummary?.mergedPrCount).toBeUndefined();
    expect(pendingSlice.mergedOutcomes).toBeUndefined();
    const changedValue = UsageAnalyticsQueryResponseSchema.parse({ ...value, contributions: [{ ...contribution, tokens: { ...tokens, input: 14, total: 18 } }] });
    const changed = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value: changedValue, status: 'available' }],
      work: [{ query, status: 'pending' }], previous: result }, bundledUsageModelPriceCatalog);
    expect(changed.results[0]?.work?.allocations[0]).toMatchObject({ contributionId: contribution.id, reason: 'allocated' });
    expect(changed.results[0]?.accounting?.contributions).toMatchObject([{ id: contribution.id, tokens: { input: 14, total: 18 } }]);
    const partialFailure = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }],
      work: [{ query, status: 'partial', asOfMs: 200, errorCode: 'work_evidence_failed', evidence: [witness] }] }, bundledUsageModelPriceCatalog);
    const retrying = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }],
      work: [{ query, status: 'pending' }], previous: partialFailure }, bundledUsageModelPriceCatalog);
    expect(retrying.results[0]?.work, 'retrying Work keeps its observed partial facts').toEqual(partialFailure.results[0]?.work);
    expect(retrying.results[0]?.sources).toContainEqual({ source: 'work', status: 'pending', asOfMs: 200 });
    expect(retrying.results[0]?.pending).toBe(true);
    const repeatedFailure = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }],
      work: [{ query, status: 'partial', asOfMs: 200, errorCode: 'work_evidence_failed', evidence: [witness] }], previous: retrying }, bundledUsageModelPriceCatalog);
    expect(repeatedFailure.results[0], 'the same failed evidence settles to the same answer').toEqual(partialFailure.results[0]);
    const recovered = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }],
      work: [{ query, status: 'partial', asOfMs: 200, evidence: [] }], previous: repeatedFailure }, bundledUsageModelPriceCatalog);
    expect(recovered.results[0]?.work?.outcomes).toEqual([]);
    expect(recovered.results[0]?.sources).toContainEqual({ source: 'work', status: 'partial', asOfMs: 200 });
    expect(recovered.results[0]).not.toBe(repeatedFailure.results[0]);
    const completedPartialFailure = resolveUsagePageAggregation({ queries: [query], previous: partialFailure,
      accounting: [{ query, value, status: 'available' }], work: [{ query, status: 'error', errorCode: 'work_evidence_failed' }] }, bundledUsageModelPriceCatalog);
    expect(completedPartialFailure.results[0]?.sources).toContainEqual({ source: 'work', status: 'stale', asOfMs: 200,
      errorCode: 'work_evidence_failed' });
    let failed = result;
    for (let attempt = 0; attempt < 2; attempt++) {
      failed = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }], previous: failed,
        work: [{ query, status: 'error', errorCode: 'work_evidence_failed' }] }, bundledUsageModelPriceCatalog);
      expect(failed.results[0]?.work).toEqual(result.results[0]?.work);
      expect(failed.results[0]?.sources).toContainEqual({ source: 'work', status: 'stale', asOfMs: 225, errorCode: 'work_evidence_failed' });
      expect(UsageQueryBatchResultSchema.safeParse(failed).success).toBe(true);
    }
    const failedSource = failed.results[0]!.sources.find(source => source.source === 'work')!;
    const independentProgress = resolveUsagePageAggregation({ queries: [query], previous: failed,
      accounting: [{ query, value, status: 'pending' }], work: [{ query, status: 'error', errorCode: 'work_evidence_failed' }] }, bundledUsageModelPriceCatalog);
    expect(independentProgress.results[0]!.sources.find(source => source.source === 'work'),
      'independent accounting progress preserves the incumbent completed Work failure').toBe(failedSource);
    const updateRequired = { kind: 'update_required' as const, operation: 'session.detail', component: 'server' as const,
      reason: 'session_read_batch_unsupported' };
    const changedFailure = resolveUsagePageAggregation({ queries: [query], previous: independentProgress,
      accounting: [{ query, value, status: 'pending' }],
      work: [{ query, status: 'error', errorCode: 'work_evidence_failed', updateRequired }] }, bundledUsageModelPriceCatalog);
    expect(changedFailure.results[0]!.sources.find(source => source.source === 'work')).toMatchObject({ updateRequired });
    const clearedRequirement = resolveUsagePageAggregation({ queries: [query], previous: changedFailure,
      accounting: [{ query, value, status: 'pending' }], work: [{ query, status: 'error', errorCode: 'work_evidence_failed' }] }, bundledUsageModelPriceCatalog);
    expect(clearedRequirement.results[0]!.sources.find(source => source.source === 'work')).not.toHaveProperty('updateRequired');
    const recoveredEmpty = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }], previous: failed,
      work: [{ query, status: 'partial', evidence: [] }] }, bundledUsageModelPriceCatalog);
    expect(recoveredEmpty.results[0]?.work?.outcomes).toEqual([]);
    const quarantined = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }], previous: failed,
      work: [{ query, status: 'error', errorCode: 'work_evidence_failed', evidence: [], branchEvidence: [] }] }, bundledUsageModelPriceCatalog);
    expect(quarantined.results[0]?.work?.outcomes).toEqual([]);
    const revoked = resolveUsagePageAggregation({ queries: [query], accounting: [{ query, value, status: 'available' }],
      work: [{ query, status: 'error', errorCode: 'unauthorized', evidence: [witness] }], previous: failed }, bundledUsageModelPriceCatalog);
    expect(revoked.results[0]?.work?.allocations).toMatchObject([{ contributionId: contribution.id, reason: 'missing_evidence', outcome: null, evidence: [] }]);
    expect(revoked.results[0]?.work?.outcomes).toEqual([]);
    expect(revoked.results[0]?.sources).toContainEqual({ source: 'work', status: 'error', errorCode: 'unauthorized' });
    expect(UsageQueryBatchResultSchema.safeParse({ ...result, results: [{ ...result.results[0], accounting }] }).success).toBe(false);
    expect(UsageQueryBatchResultSchema.safeParse({ ...result, results: [{ ...result.results[0],
      sources: [{ source: 'work', status: 'unsupported' }] }] }).success).toBe(false);
    expect(UsageQueryBatchResultSchema.safeParse({ ...result, results: [{ ...result.results[0], work: {
      ...result.results[0]!.work, allocations: result.results[0]!.work!.allocations.map(row => ({ ...row, reason: 'invented_reason' })),
    } }] }).success).toBe(false);
  });

  it('keeps the witnessed night count in pending whole-Session intervals while accounting advances', () => {
    const query = normalizeUsageQuery({ session: ['session'], period: { relative: 'all' },
      timeZoneOffsetMinutes: 0, includeActivity: true, includeCoach: false, includeQuota: false,
      includeComparison: false, includeSessionEvidence: true, includeWorkEvidence: false });
    const nightHours = { startHour: 0, endHour: 6 };
    const firstEnd = 1_000;
    const nextEnd = 2_000;
    const readAccounting = (endMs: number, eventCount: number) => ({
      query, period: { endMs }, status: 'available' as const,
      value: UsageAnalyticsQueryResponseSchema.parse({ ...accounting, totals: { ...accounting.totals, eventCount },
        activity: { weekdayHourBuckets: [{ weekday: 4, hour: 0, eventCount }] },
        coverage: { status: 'partial', reasons: ['incomplete_history'], missingDimensions: [], ranked: [], sources: [],
          range: { endMs, complete: false } },
      }),
    });
    const detail = { status: 'available' as const, facts: [{ workId: 'session', evidenceId: 'turn',
      agentId: null, machineId: null, kind: 'busy' as const, startMs: 100, endMs: 400 }] };
    const previous = resolveUsagePageAggregation({ queries: [query], nightHours, nowMs: firstEnd,
      accounting: [readAccounting(firstEnd, 1)],
      howYouWork: [{ query, detail: { ...detail, activityAtMs: [firstEnd - 100] }, asOfMs: firstEnd + 10 }],
    }, bundledUsageModelPriceCatalog);
    const previousIntervals = previous.results[0]?.howYouWork?.intervals;
    expect(previousIntervals?.night?.activityCount).toBe(1);
    const inProgress = resolveUsagePageAggregation({ queries: [query], previous, nightHours, nowMs: nextEnd,
      accounting: [readAccounting(nextEnd, 2)], sources: [{ source: 'how_you_work', status: 'pending', asOfMs: firstEnd + 10 }],
    }, bundledUsageModelPriceCatalog);
    const slice = inProgress.results[0]!;
    expect(slice).toMatchObject({ pending: true, accounting: { totals: { eventCount: 2 }, coverage: { range: { endMs: nextEnd } } },
      howYouWork: { intervals: { period: { startMs: 0, endMs: firstEnd }, elapsedBusyMs: 300,
        night: { busyMs: 300, activityCount: 1 } }, nightShift: { recordedActivityCount: 2 } } });
    expect(slice.howYouWork?.intervals).toEqual(previousIntervals);
    expect(slice.howYouWork?.activity?.weekdayHourBuckets).toEqual([{ weekday: 4, hour: 0, eventCount: 2 }]);
    expect(slice.sources).toContainEqual({ source: 'how_you_work', status: 'pending', asOfMs: firstEnd + 10 });
    expect(UsageQueryBatchResultSchema.safeParse(inProgress)).toMatchObject({ success: true });
    for (const status of ['available', 'stale'] as const) {
      expect(UsageQueryBatchResultSchema.safeParse({ ...inProgress, results: [{ ...slice,
        sources: slice.sources.map(source => source.source === 'how_you_work' ? { ...source, status } : source),
      }] }).success).toBe(false);
    }
    expect(UsageQueryBatchResultSchema.safeParse({ ...inProgress, results: [{ ...slice,
      sources: slice.sources.map(source => source.source === 'how_you_work' ? { ...source, asOfMs: firstEnd - 1 } : source),
    }] }).success).toBe(false);
    const failed = resolveUsagePageAggregation({ queries: [query], previous: inProgress, nightHours, nowMs: nextEnd,
      accounting: [readAccounting(nextEnd, 2)], howYouWork: [{ query, errorCode: 'timeout' }],
    }, bundledUsageModelPriceCatalog);
    expect(failed.results[0]?.howYouWork?.intervals).toEqual(previousIntervals);
    expect(failed.results[0]?.sources).toContainEqual({ source: 'how_you_work', status: 'stale', asOfMs: firstEnd + 10, errorCode: 'timeout' });
    expect(UsageQueryBatchResultSchema.safeParse(failed)).toMatchObject({ success: true });
    const settled = resolveUsagePageAggregation({ queries: [query], previous: inProgress, nightHours, nowMs: nextEnd,
      accounting: [readAccounting(nextEnd, 2)],
      howYouWork: [{ query, detail: { ...detail, activityAtMs: [firstEnd - 100, firstEnd + 100] }, asOfMs: nextEnd + 10 }],
    }, bundledUsageModelPriceCatalog);
    expect(settled.results[0]).toMatchObject({ pending: false,
      howYouWork: { intervals: { period: { startMs: 0, endMs: nextEnd }, night: { activityCount: 2 } },
        nightShift: { recordedActivityCount: 2 } } });
    expect(settled.results[0]?.sources).toContainEqual({ source: 'how_you_work', status: 'available', asOfMs: nextEnd + 10 });
    expect(UsageQueryBatchResultSchema.safeParse(settled).success).toBe(true);
  });

  it('answers Personal Records from admitted turns with no contribution rows', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeWorkEvidence: true,
      workProjection: 'summary', includeCoach: false });
    const merges = [100, 199, 200, undefined];
    const turns = merges.map((_, index) => ({ sessionId: 'session', turnId: `turn-${index}`, executions: ['happier' as const] }));
    const evidence: UsageWorkEvidence[] = turns.map(({ sessionId, turnId }, index) => ({
      sessionId, turnId, repositoryKey: 'repo', checkpointRef: 'checkpoint',
      checkpointCommitSha: 'a'.repeat(40), commitSha: 'b'.repeat(40), attributionScope: 'no_happier_checkpoint_overlap_observed',
      pullRequest: { provider: { id: 'forge', kind: 'github', displayName: 'Forge', baseUrl: 'https://github.com',
        nameWithOwner: 'owner/repo', urlSafety: { allowedSchemes: ['https:'] } },
        number: index + 1, title: turnId, url: `https://github.com/owner/repo/pull/${index + 1}`,
        baseBranch: 'main', headBranch: turnId, state: 'merged', mergedAtMs: merges[index] },
    }));
    const resolve = (readSessions: string[]) => resolveUsagePageAggregation({ queries: [query], nowMs: 250,
      accounting: [{ query, value: { ...accounting, sessionIds: ['session'], sessionMembership: { turns } }, status: 'available' }],
      work: [{ query, status: readSessions.length ? 'available' : 'partial', evidence, pullRequestReadSessions: readSessions }],
    }, bundledUsageModelPriceCatalog);
    const complete = UsageQueryBatchResultSchema.parse(resolve(['session'])).results[0]!;
    expect(complete.accounting?.contributions).toBeUndefined();
    expect(complete.workSummary).toMatchObject({ mergedPrCount: 4, mergedInPeriodCount: 2 });
    expect(UsageQueryBatchResultSchema.parse(resolve([])).results[0]?.workSummary?.mergedInPeriodCount).toBeUndefined();
  });

  it('delivers merged outcomes for an all-time Session with a witnessed end and no lower bound', () => {
    const nowMs = Date.parse('2026-10-23T07:00:00Z');
    const query = normalizeUsageQuery({ session: ['session'], period: { relative: 'all' },
      includeCoach: false, includeWorkEvidence: true });
    const period = resolveUsageQueryPeriod(query, nowMs);
    const value = UsageAnalyticsQueryResponseSchema.parse({
      ...accounting, contributions: [],
      coverage: { status: 'partial', reasons: ['incomplete_history'], missingDimensions: [], ranked: [], sources: [],
        range: { ...period, complete: false } },
    });
    const result = resolveUsagePageAggregation({ queries: [query], nowMs,
      accounting: [{ query, period, value, status: 'available' }],
      work: [{ query, status: 'available', evidence: [], pullRequestReadSessions: [] }],
    }, bundledUsageModelPriceCatalog);
    expect(result.results[0]?.mergedOutcomes).toMatchObject({
      period: { startMs: 0, endMs: nowMs }, linkedMergedCount: 0,
    });
    expect(UsageQueryBatchResultSchema.safeParse(result).success).toBe(true);
  });

  it.each([true, false])('projects a known Grok merge through an open widget period when PR coverage is %s', pullRequestsRead => {
    const mergedAtMs = Date.parse('2026-12-22T19:50:00Z');
    const asOfMs = mergedAtMs + 60_000;
    const sessionId = 'release-report';
    const turnId = 'merge-report';
    const cost = { reportedUsd: 1.25, estimatedUsd: 0, currency: 'USD' };
    const evidence: UsageWorkEvidence[] = [{ sessionId, turnId, repositoryKey: 'usage-fixture/merged-work',
      checkpointRef: 'checkpoint', checkpointCommitSha: 'a'.repeat(40), commitSha: 'b'.repeat(40),
      attributionScope: 'no_happier_checkpoint_overlap_observed',
      pullRequest: { provider: { id: 'forge', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com',
        nameWithOwner: 'usage-fixture/merged-work', urlSafety: { allowedSchemes: ['https:'] } },
        number: 1, title: 'Fix the reconnect report', url: 'https://github.com/usage-fixture/merged-work/pull/1',
        baseBranch: 'main', headBranch: 'work', state: 'merged', mergedAtMs },
    }];
    const read = (inputPeriod: UsageQuery['period']) => {
      const query = normalizeUsageQuery({ period: inputPeriod, includeSessionEvidence: false,
        includeQuota: false, includeComparison: false, includeWorkEvidence: true });
      const period = resolveUsageQueryPeriod(query, asOfMs);
      const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting, totals: { eventCount: 1, tokens, cost },
        contributions: [{ id: 'grok-usage', observedAtMs: mergedAtMs - 1_000, sessionId, turnId,
          agentId: 'grok', modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'runtime',
          sourceContext: { path: 'runtime', execution: 'happier' }, tokens, cost }],
        coverage: { status: 'partial', reasons: ['incomplete_history'], missingDimensions: [], ranked: [], sources: [],
          range: { ...period, complete: false } },
      });
      const result = resolveUsagePageAggregation({ queries: [query], nowMs: asOfMs + 86_400_000,
        accounting: [{ query, period, value, status: 'available', asOfMs }],
        work: [{ query, status: 'partial', evidence, pullRequestReadSessions: pullRequestsRead ? [sessionId] : [], asOfMs }],
      }, bundledUsageModelPriceCatalog);
      return UsageQueryBatchResultSchema.parse(result).results[0]!;
    };
    const usage = read({ relative: '30days' });
    const home = read({});
    expect(usage.accounting?.contributions?.[0]?.cost.reportedUsd).toBe(1.25);
    expect(usage.work?.allocations[0]?.outcome?.pullRequest.state).toBe('merged');
    expect(usage.mergedOutcomes?.mergeWeeks).toHaveLength(1);
    expect(home.work).toEqual(usage.work);
    expect(home.mergedOutcomes).toMatchObject({ period: { startMs: 0, endMs: asOfMs }, linkedMergedCount: 1,
      mergeWeeks: [{ count: 1 }], outcomes: [{ mergedAtMs, attribution: 'single', leadingAgentIds: ['grok'] }] });
    expect(home.mergedOutcomes?.mergedInPeriodCount).toBe(pullRequestsRead ? 1 : undefined);
    const outside = read({ startMs: mergedAtMs + 1 }).mergedOutcomes;
    expect(outside).toMatchObject({ linkedMergedCount: 1, outsidePeriodMergedCount: 1, mergeWeeks: [] });
    expect(outside?.mergedInPeriodCount).toBe(pullRequestsRead ? 0 : undefined);
  });

  it('does not promote an unread Work allocation into known-zero merged outcomes during rolling rereads', () => {
    const query = normalizeUsageQuery({ population: 'public_eligible_personal', period: { relative: '90days' },
      includeSessionEvidence: false, includeWorkEvidence: true });
    const nowMs = Date.parse('2026-10-23T07:00:00Z');
    const read = (previous: ReturnType<typeof resolveUsagePageAggregation> | undefined, nowMs: number,
      status: 'pending' | 'error' | 'available') => {
      const period = resolveUsageQueryPeriod(query, nowMs);
      const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting,
        contributions: [{ id: 'admitted-personal-request', observedAtMs: nowMs - 1_000, sessionId: 'session', turnId: 'turn',
          agentId: 'codex', modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'runtime',
          sourceContext: { path: 'runtime', execution: 'happier' }, tokens, cost: accounting.totals.cost }],
        coverage: { status: 'partial', reasons: ['incomplete_history'], missingDimensions: [], ranked: [], sources: [],
          range: { ...period, complete: false } },
      });
      return resolveUsagePageAggregation({ queries: [query], previous, nowMs,
        accounting: [{ query, period, value, status: 'available', asOfMs: nowMs }],
        work: [{ query, status, ...(status === 'available' ? { evidence: [], branchEvidence: [], pullRequestReadSessions: ['session'] }
          : status === 'error' ? { errorCode: 'work_evidence_failed' } : {}) }],
      }, bundledUsageModelPriceCatalog);
    };
    const cold = read(undefined, nowMs, 'error');
    expect(cold.results[0]?.work?.allocations).toMatchObject([{ reason: 'missing_evidence', outcome: null }]);
    expect(cold.results[0]?.mergedOutcomes).toBeUndefined();
    expect(cold.results[0]?.workSummary).toBeUndefined();
    for (const status of ['pending', 'error'] as const) {
      const reread = read(cold, nowMs + 30_000, status);
      expect(reread.results[0]?.mergedOutcomes).toBeUndefined();
      expect(UsageQueryBatchResultSchema.safeParse(reread).success).toBe(true);
    }
    const partial = resolveUsagePageAggregation({ queries: [query], previous: cold, nowMs,
      accounting: [{ query, status: 'available', value: cold.results[0]!.accounting }],
      work: [{ query, status: 'partial', errorCode: 'work_evidence_failed',
        unreadSessions: { failed: 1 }, evidence: [], branchEvidence: [] }],
    }, bundledUsageModelPriceCatalog);
    expect(partial.results[0]?.sources).toContainEqual(expect.objectContaining({
      source: 'work', status: 'partial', errorCode: 'work_evidence_failed',
    }));
    expect(partial.results[0]?.work?.outcomes).toEqual([]);
    expect(partial.results[0]?.workSummary?.mergedPrCount).toBeUndefined();
    expect(partial.results[0]?.mergedOutcomes).toBeUndefined();
    expect(UsageQueryBatchResultSchema.safeParse(partial).success).toBe(true);

    const observedEmpty = read(cold, nowMs + 30_000, 'available');
    expect(observedEmpty.results[0]?.mergedOutcomes).toMatchObject({ linkedMergedCount: 0 });
    expect(observedEmpty.results[0]?.workSummary?.mergedPrCount).toBe(0);
    expect(observedEmpty.results[0]?.publicProfileEvidence?.facts.mergedPrs).toBe(0);
    expect(observedEmpty.results[0]?.publicProfileEvidence?.lenses).toContainEqual({ execution: 'happier', facts: { mergedPrs: 0, mergedPrsInPeriod: 0 } });
    const pendingReplacement = UsageQueryBatchResultSchema.parse(read(observedEmpty, nowMs + 60_000, 'pending')).results[0]!;
    expect.soft(pendingReplacement.sources).toContainEqual({ source: 'work', status: 'pending' });
    expect.soft(pendingReplacement.workSummary?.pullRequestsRead).toBeUndefined();
    expect.soft(pendingReplacement.workSummary?.mergedPrCount).toBeUndefined();
    expect.soft(pendingReplacement.mergedOutcomes).toBeUndefined();
    expect.soft(pendingReplacement.publicProfileEvidence?.facts.mergedPrs).toBeUndefined();
    expect.soft(pendingReplacement.publicProfileEvidence?.lenses.some(lens => lens.facts.mergedPrs !== undefined) ?? false).toBe(false);
    const failedReplacement = read(observedEmpty, nowMs + 60_000, 'error');
    expect(failedReplacement.results[0]?.sources).toContainEqual({ source: 'work', status: 'stale', errorCode: 'work_evidence_failed' });
    expect(failedReplacement.results[0]?.mergedOutcomes).toBeUndefined();
    expect(failedReplacement.results[0]?.workSummary?.mergedPrCount).toBeUndefined();
    expect(failedReplacement.results[0]?.publicProfileEvidence?.facts.mergedPrs).toBeUndefined();
    expect(UsageQueryBatchResultSchema.safeParse(failedReplacement).success).toBe(true);
  });

  it.each(['sessions', 'transcripts'] as const)('keeps the retained partial %s cause through failure, refusal and recovery', phase => {
    const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 }, includeComparison: false,
      includeActivity: true, includeSessionEvidence: true, includeCoach: false, includeQuota: false, includeWorkEvidence: false });
    const cause = { source: `how_you_work:${phase}`, status: 'partial', errorCode: 'encrypted_access_pending' } as const;
    const source = 'how_you_work';
    const detail = { status: 'partial', facts: [{ workId: 'work', evidenceId: 'busy',
      agentId: 'codex', machineId: null, kind: 'busy', startMs: 200, endMs: 600 }] } as const;
    const read = (input: Partial<Parameters<typeof resolveUsagePageAggregation>[0]>) => resolveUsagePageAggregation({
      queries: [query], accounting: [{ query, value: accounting, status: 'available' }], ...input,
    }, bundledUsageModelPriceCatalog);
    const partial = read({ howYouWork: [{ query, detail }], sources: [cause] });
    expect(partial.results[0]?.howYouWork).toMatchObject({ detailStatus: 'partial', intervals: { agentTimeMs: 400 } });
    const failed = read({ previous: partial, howYouWork: [{ query, errorCode: 'timeout' }],
      sources: [{ source: cause.source, status: 'error', errorCode: 'timeout' }] });
    expect(failed.results[0]?.howYouWork?.intervals).toEqual(partial.results[0]?.howYouWork?.intervals);
    expect.soft(failed.results[0]?.sources).toContainEqual(cause);
    expect(failed.results[0]?.sources).toContainEqual({ source, status: 'stale', errorCode: 'timeout' });
    const refused = read({ previous: failed, howYouWork: [{ query, errorCode: 'permission_denied' }] });
    expect(refused.results[0]?.howYouWork).toMatchObject({ detailStatus: 'unknown', intervals: null });
    expect(refused.results[0]?.sources).toContainEqual({ source, status: 'error', errorCode: 'permission_denied' });
    expect(refused.results[0]?.sources).not.toContainEqual(cause);
    const pending = read({ previous: refused, sources: [{ source, status: 'pending' }] });
    expect(pending.results[0]?.howYouWork).toMatchObject({ detailStatus: 'unknown', intervals: null });
    expect(pending.results[0]?.sources.filter(state => state.source.startsWith(source))).toEqual([{ source, status: 'pending' }]);
    const recovered = read({ previous: pending, howYouWork: [{ query, detail: { ...detail, status: 'available' } }] });
    expect(recovered.results[0]?.howYouWork).toMatchObject({ detailStatus: 'available', intervals: { agentTimeMs: 400 } });
    expect(recovered.results[0]?.sources.filter(state => state.source.startsWith(source))).toEqual([{ source, status: 'available' }]);
  });

  it('keeps the retained partial accounting cause on current and comparison reads only while holding their values', () => {
    const query = normalizeUsageQuery({ period: { startMs: 1000, endMs: 2000 }, includeComparison: true,
      includeSessionEvidence: false, includeCoach: false, includeQuota: false, includeWorkEvidence: false });
    const comparison = resolveUsagePageAccountingRequests([query], 2000)[1]!;
    const subjects = [query, comparison];
    const read = (input: Partial<Parameters<typeof resolveUsagePageAggregation>[0]>) =>
      resolveUsagePageAggregation({ queries: [query], ...input }, bundledUsageModelPriceCatalog);
    const valueFor = (query: UsageQuery) => UsageAnalyticsQueryResponseSchema.parse({ ...accounting, coverage: {
      status: 'partial', reasons: ['incomplete_history'], sources: [], ranked: [], missingDimensions: [],
      range: { ...query.period, complete: false },
    } });
    const observed = subjects.map(query => ({ query, value: valueFor(query), status: 'partial' as const, errorCode: 'dependency_unavailable' }));
    const partial = read({ accounting: observed });
    const pending = read({ previous: partial, accounting: observed.map(({ query, value }) => ({ query, value, status: 'pending' })) });
    const first = pending.results[0]!;
    expect(first.accounting).toMatchObject({ coverage: { status: 'partial', reasons: ['incomplete_history'] } });
    expect(first.comparison?.accounting).toEqual(partial.results[0]?.comparison?.accounting);
    expect.soft(first.sources).toContainEqual({ source: 'accounting', status: 'pending', errorCode: 'dependency_unavailable' });
    expect.soft(first.comparison?.source).toEqual({ source: 'comparison', status: 'pending', errorCode: 'dependency_unavailable' });
    const failed = read({ previous: pending, accounting: subjects.map(query => ({ query, status: 'error', errorCode: 'timeout' })) });
    expect(failed.results[0]?.accounting).toEqual(first.accounting);
    expect(failed.results[0]?.comparison?.accounting).toEqual(first.comparison?.accounting);
    expect(failed.results[0]?.sources).toContainEqual({ source: 'accounting', status: 'error', errorCode: 'timeout' });
    const refused = read({ previous: failed, accounting: subjects.map(query => ({ query, status: 'error', errorCode: 'permission_denied' })) });
    expect(refused.results[0]?.accounting).toBeUndefined();
    expect(refused.results[0]?.comparison?.accounting).toBeUndefined();
    const next = read({ previous: refused, accounting: subjects.map(query => ({ query, status: 'pending' })) });
    expect(next.results[0]?.accounting).toBeUndefined();
    expect(next.results[0]?.sources).toContainEqual({ source: 'accounting', status: 'pending' });
    expect(next.results[0]?.comparison?.source).toEqual({ source: 'comparison', status: 'pending' });
  });

  it('settles admitted private detail independently of a pending sibling source', () => {
    const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 100 }, includeWorkEvidence: false });
    const sibling = normalizeUsageQuery({ ...query, agents: ['codex'] });
    const result = resolveUsagePageAggregation({ queries: [query, sibling],
      accounting: [query, sibling].map(query => ({ query, status: 'available' as const, value: accounting })),
      quota: { status: 'unsupported' },
      howYouWork: [{ query, asOfMs: 100, detail: { status: 'partial', facts: [] } }],
      sources: [{ source: 'how_you_work', status: 'pending' }],
    }, bundledUsageModelPriceCatalog);
    expect(result.results[0]?.pending).toBe(false);
    expect(result.results[0]?.sources.filter(source => source.source === 'how_you_work'))
      .toEqual([{ source: 'how_you_work', status: 'partial', asOfMs: 100 }]);
    expect(result.results[1]?.pending).toBe(true);
    expect(result.results[1]?.sources).toContainEqual({ source: 'how_you_work', status: 'pending' });
    expect(UsageQueryBatchResultSchema.safeParse(result).success).toBe(true);
  });

  it('shares equivalent requests while keeping independently pinned requests separate', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, agents: ['b', 'a'] });
    const equivalent = normalizeUsageQuery({ ...query, agents: ['a', 'b', 'a'] });
    const pinned = normalizeUsageQuery({ ...query, period: { startMs: 0, endMs: 100 } });
    const result = resolveUsagePageAggregation({ queries: [query, equivalent, pinned], accounting: [
      { query, status: 'available', value: accounting, asOfMs: 200 },
    ], quota: { status: 'pending' } }, bundledUsageModelPriceCatalog);
    expect(result.results).toHaveLength(2);
    expect(result.results[0]?.accounting?.totals.tokens.total).toBe(16);
    expect(result.results[0]?.requestedQuery.period).toEqual({ startMs: 100, endMs: 200 });
    expect(result.results[1]?.accounting).toBeUndefined();
    expect(result.results[1]?.shownQuery.period).toEqual({ startMs: 0, endMs: 100 });
    expect(result.results.every(slice => slice.pending)).toBe(true);
    expect(UsageQueryBatchResultSchema.safeParse(result).success).toBe(true);
  });

  it('retains A facts without manufacturing zeros while quota and capture are pending', () => {
    const query = normalizeUsageQuery({});
    const result = resolveUsagePageAggregation({ queries: [query], accounting: [
      { query, status: 'available', value: accounting },
    ], quota: { status: 'not_loaded' }, sources: [{ source: 'native:capture', status: 'pending' }] }, bundledUsageModelPriceCatalog);
    expect(result.results[0]?.accounting?.totals).toEqual(accounting.totals);
    expect(result.results[0]).not.toHaveProperty('quota');
    expect(result.results[0]?.sources).toEqual([
      { source: 'accounting', status: 'available' },
      { source: 'quota', status: 'not_loaded' },
      { source: 'work', status: 'not_loaded' },
      { source: 'native:capture', status: 'pending' },
    ]);
    expect(result.results[0]?.pending).toBe(true);
  });

  it.each(['unchanged', 'changed', 'reordered'] as const)('admits %s repeated-name source coverage with linear fact visits', mode => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeSessionEvidence: false });
    const base = resolveUsagePageAggregation({ queries: [query], accounting: [] }, bundledUsageModelPriceCatalog);
    const visitsFor = (size: number) => {
      let visits = 0;
      const sources = Array.from({ length: size }, (_, asOfMs) => ({
        source: 'runtime', get status() { visits += 1; return 'available' as const; }, asOfMs,
      }));
      const previous = { ...base, results: [{ ...base.results[0]!, sources }] };
      const current = { ...previous, results: [{ ...previous.results[0]!,
        sources: (mode === 'reordered' ? [...sources].reverse() : sources)
          .map(({ source, status, asOfMs }) => ({ source, status, asOfMs: mode === 'changed' ? asOfMs! + size : asOfMs })),
      }] };
      visits = 0;
      const retained = retainUsageQueryResultReferences(current, previous);
      expect(retained === previous).toBe(mode === 'unchanged');
      expect(retained.results[0]!.sources.map(source => source.asOfMs)).toEqual(current.results[0]!.sources.map(source => source.asOfMs));
      return visits;
    };
    // Captured Account coverage repeats one source name 80 times.
    const small = visitsFor(80);
    const large = visitsFor(160);
    console.info('[PERF-RENDER source-admission]', { mode, rows: [80, 160], factVisits: [small, large] });
    expect(large, 'doubling coverage must only double admission work').toBeLessThanOrEqual(small * 2);
  });

  it('retains reordered repeated-name source facts while admitting a changed refusal', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeSessionEvidence: false });
    const base = resolveUsagePageAggregation({ queries: [query], accounting: [] }, bundledUsageModelPriceCatalog);
    const sources = [1, 2, 3].map(asOfMs => ({ source: 'runtime', status: 'available' as const, asOfMs }));
    const previous = { ...base, results: [{ ...base.results[0]!, sources }] };
    const current = { ...previous, results: [{ ...previous.results[0]!, sources: [
      { ...sources[2]! }, { ...sources[0]! }, { ...sources[1]!, status: 'error' as const, errorCode: 'forbidden' },
    ] }] };
    const retained = retainUsageQueryResultReferences(current, previous);
    expect(retained.results[0]!.sources[0]).toBe(sources[2]);
    expect(retained.results[0]!.sources[1]).toBe(sources[0]);
    expect(retained.results[0]!.sources[2]).toEqual(current.results[0]!.sources[2]);
    expect(retained.results[0]!.sources[2]).not.toBe(sources[1]);
  });

  it('keeps unchanged slices referentially stable when another source advances', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, agents: ['a'] });
    const other = normalizeUsageQuery({ ...query, agents: ['b'] });
    const first = resolveUsagePageAggregation({ queries: [query, other], accounting: [
      { query, status: 'available', value: accounting },
    ], sources: [{ source: 'how_you_work', status: 'available' }] }, bundledUsageModelPriceCatalog);
    const next = resolveUsagePageAggregation({ queries: [query, other], previous: first, accounting: [
      { query, status: 'available', value: accounting }, { query: other, status: 'available', value: accounting },
    ], sources: [{ source: 'how_you_work', status: 'available' }] }, bundledUsageModelPriceCatalog);
    expect(next.results[0]).toBe(first.results[0]);
    expect(next.results[1]).not.toBe(first.results[1]);
    expect(next.results[1]?.accounting?.totals.tokens.total).toBe(16);
    const pending = resolveUsagePageAggregation({ queries: [query, other], previous: next, accounting: [
      { query, status: 'available', value: accounting }, { query: other, status: 'available', value: accounting },
    ], sources: [{ source: 'how_you_work', status: 'pending' }] }, bundledUsageModelPriceCatalog);
    const refreshed = resolveUsagePageAggregation({ queries: [query, other], previous: pending, accounting: [
      { query, status: 'available', value: accounting },
      { query: other, status: 'available', value: { ...accounting, totals: { ...accounting.totals, eventCount: 2 } } },
    ], sources: [{ source: 'how_you_work', status: 'available' }] }, bundledUsageModelPriceCatalog);
    const settled = retainUsageQueryResultReferences(refreshed, pending, next);
    expect(settled.results[0], 'a changed sibling must not lose the unchanged slice identity after pending detail settles').toBe(next.results[0]);
    expect(settled.results[1]?.accounting?.totals.eventCount).toBe(2);
  });

  it('retains accounting identities while independent source progress replaces their slice', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const comparisonQuery = normalizeUsageQuery({ ...query, period: { startMs: 0, endMs: 100 } });
    const value = UsageAnalyticsQueryResponseSchema.parse({ ...accounting,
      priceCatalog: { ...bundledUsageModelPriceCatalog, models: { model: { inputUsdPerMillion: 2, outputUsdPerMillion: 1 } } },
      coverage: { status: 'complete', reasons: [], missingDimensions: [], range: { complete: true }, ranked: [],
        sources: [{ source: 'runtime', path: 'runtime', status: 'available', eventCount: 1, machineId: 'machine' }] },
    });
    const compose = (previous: ReturnType<typeof resolveUsagePageAggregation> | undefined,
      status: 'pending' | 'available', displayLocation: string, current = value) => resolveUsagePageAggregation({
        queries: [query], previous, nowMs: 200,
        sourceLocations: [{ machineId: 'machine', displayLocation }],
        accounting: [{ query, status: 'available', value: current },
          { query: comparisonQuery, status: 'available', value }],
        sources: [{ source: 'how_you_work', status }],
      }, bundledUsageModelPriceCatalog);
    const initial = compose(undefined, 'pending', 'Dev box');
    const settled = compose(initial, 'available', 'Dev box');
    expect(settled.results[0]).not.toBe(initial.results[0]);
    expect(settled.results[0]?.sources).toContainEqual({ source: 'how_you_work', status: 'available' });
    // Source progress must not invalidate the existing accounting-keyed view
    // projections or their contribution/ranking work in every mounted body.
    expect(settled.results[0]?.accounting).toBe(initial.results[0]?.accounting);
    expect(settled.results[0]?.comparison?.accounting).toBe(initial.results[0]?.comparison?.accounting);
    expect(settled.results[0]?.planInsights).toBe(initial.results[0]?.planInsights);
    expect(settled.results[0]?.comparison).toBe(initial.results[0]?.comparison);
    const renamed = compose(settled, 'available', 'Renamed box');
    expect(renamed.results[0]?.accounting).not.toBe(settled.results[0]?.accounting);
    expect(renamed.results[0]?.accounting?.coverage?.sources[0]?.displayLocation).toBe('Renamed box');
    const changed = compose(renamed, 'available', 'Renamed box', {
      ...structuredClone(value), totals: { ...value.totals, eventCount: 2 },
    });
    expect(changed.results[0]?.accounting?.totals.eventCount).toBe(2);
    expect(changed.results[0]?.accounting?.priceCatalog).toBe(renamed.results[0]?.accounting?.priceCatalog);
    expect(changed.results[0]?.comparison?.accounting).toBe(renamed.results[0]?.comparison?.accounting);
    const repriced = compose(changed, 'available', 'Renamed box', { ...value,
      priceCatalog: { ...value.priceCatalog!, models: { model: { inputUsdPerMillion: 3, outputUsdPerMillion: 1 } } },
    });
    expect(repriced.results[0]?.accounting?.priceCatalog).not.toBe(changed.results[0]?.accounting?.priceCatalog);
    expect(repriced.results[0]?.accounting?.priceCatalog?.models.model?.inputUsdPerMillion).toBe(3);
    const reobserved = compose(changed, 'available', 'Renamed box', { ...value,
      priceCatalog: { ...structuredClone(value.priceCatalog!), provenance: { ...value.priceCatalog!.provenance,
        asOfMs: value.priceCatalog!.provenance.asOfMs + 1 } },
    });
    expect(reobserved.results[0]?.accounting?.priceCatalog?.models).toBe(changed.results[0]?.accounting?.priceCatalog?.models);
    expect(reobserved.results[0]?.accounting?.priceCatalog?.provenance.asOfMs).toBe(value.priceCatalog!.provenance.asOfMs + 1);
    const withdrawn = resolveUsagePageAggregation({ queries: [query], previous: changed,
      accounting: [{ query, status: 'not_loaded' }] }, bundledUsageModelPriceCatalog);
    expect(withdrawn.results[0]?.accounting).toBeUndefined();
  });

  it('refuses mismatched shown-query identity and unavailable facts in the public result', () => {
    const query = normalizeUsageQuery({});
    const result = resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog);
    expect(UsageQueryBatchResultSchema.safeParse({ ...result, results: [{ ...result.results[0], key: 'wrong' }] }).success).toBe(false);
    expect(UsageQueryBatchResultSchema.safeParse({ ...result, credentials: 'not query authority' }).success).toBe(false);
  });

  it('names and composes the exact preceding range without assigning those facts to the current period', () => {
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, timeZoneOffsetMinutes: 120 });
    const previousPeriod = resolveUsagePageAccountingRequests([query], 200)[1]!;
    const result = resolveUsagePageAggregation({ queries: [query], accounting: [
      { query, status: 'pending' }, { query: previousPeriod, status: 'available', value: accounting },
    ] }, bundledUsageModelPriceCatalog);
    expect(result.results[0]).toMatchObject({
      requestedQuery: { period: { startMs: 100, endMs: 200 } },
      comparison: { query: { period: { startMs: 0, endMs: 100 }, timeZoneOffsetMinutes: 120 }, accounting },
    });
    expect(result.results[0]?.accounting).toBeUndefined();
  });
});
