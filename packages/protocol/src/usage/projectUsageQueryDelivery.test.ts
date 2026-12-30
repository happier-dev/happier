import { bundledUsageModelPriceCatalog } from './usageModelPriceCatalog.js';
import { describe, expect, it, vi } from 'vitest';
import { getUsageQueryKey, normalizeUsageQuery } from '../inputs/usageQuery.js';
import { measureExternalActionResultResponseEnvelopeUtf8BytesV1 } from '../actions/externalActionLimits.js';
import { UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema } from './usageAnalyticsContracts.js';
import { projectUsageAnalyticsSummary } from './usageSummary.js';
import { createUsageAccountingSessionEvidence, projectUsageAccountingSessionIds, projectUsageAccountingSessionMembership } from './usageAccountingMembership.js';
import { resolveUsagePageAggregation, resolveUsageComparisonQuery, UsageQueryBatchResultSchema, type UsageAccountingSourceSnapshot } from './resolveUsagePageAggregation.js';
import { projectUsageQueryDelivery, withoutUsageCoach } from './projectUsageQueryDelivery.js';
import { createActionExecutor, type ActionExecutorDeps } from '../actions/actionExecutor.js';
import { getActionSpec } from '../actions/actionSpecs.js';
import { composeUsageRecap } from './composeUsageRecap.js';
import { UsageRecapPrivateComposeInputSchema } from './usageRecap.js';

describe('agent Usage coverage delivery', () => {
  it('admits turns in first-seen order with zero serialized membership keys', () => {
    const contributions = Array.from({ length: 2_077 }, (_, index) => ({
      id: `row-${index}`, observedAtMs: index, sessionId: `usage-session-${index % 142}`, turnId: `turn-${index}`,
      agentId: null, modelId: null, machineId: null, projectKey: null, workspaceId: null,
      source: 'runtime', sourceContext: { path: 'runtime', execution: 'happier' } as const,
      tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
      cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
    }));
    const first = contributions[0]!;
    const otherExecution = { ...first, sourceContext: { path: 'runtime', execution: 'outside' } as const };
    const stringify = JSON.stringify;
    let serialized = 0;
    const observe = vi.spyOn(JSON, 'stringify').mockImplementation((value: unknown) => {
      if (Array.isArray(value) && typeof value[0] === 'string' && value[0].startsWith('usage-session-')) serialized += 1;
      return stringify(value);
    });
    const evidence = createUsageAccountingSessionEvidence();
    try {
      for (const contribution of contributions) evidence.add(contribution);
      evidence.add(otherExecution);
      evidence.add(first);
    } finally {
      observe.mockRestore();
    }
    const { sessionMembership: membership } = evidence.value();
    expect(membership.turns).toHaveLength(contributions.length);
    expect(membership.turns[0]).toEqual({ sessionId: first.sessionId, turnId: first.turnId, executions: ['happier', 'outside'] });
    expect(membership.turns.map(turn => turn.turnId)).toEqual(contributions.map(row => row.turnId));
    expect(serialized).toBe(0);
  });

  it('keeps the captured H62 omitted exact-history Slice valid at the public Action JSON boundary', () => {
    const input = { period: { relative: '7days' as const }, includeQuota: false, includeCoach: false,
      includeTranscriptEvidence: false, includeSessionEvidence: false, includeWorkEvidence: false };
    const currentQuery = normalizeUsageQuery(input);
    // H62 did not materialize this optional host-demand field. Its identity
    // used the then-current canonical key order over the resulting query.
    const { includeQuotaExactHistory: _h62Absent, ...h62Query } = currentQuery;
    const h62Key = JSON.stringify(h62Query, [...Object.keys(h62Query), ...Object.keys(h62Query.period)].sort());
    const produced = resolveUsagePageAggregation({ queries: [currentQuery] }, bundledUsageModelPriceCatalog);
    const h62Reply = JSON.parse(JSON.stringify({ ...produced, results: produced.results.map(slice => ({
      ...slice, key: h62Key, requestedQuery: h62Query, shownQuery: h62Query,
    })) }));

    expect.soft(getUsageQueryKey(input)).toBe(h62Key);
    expect.soft(UsageQueryBatchResultSchema.safeParse(h62Reply).success).toBe(true);
    expect(getActionSpec('usage.query').outputSchema!.safeParse(h62Reply).success).toBe(true);
  });

  it('delivers retained accounting summaries without repeating calendar and repricing operands', () => {
    const endMs = 7 * 86_400_000;
    const tokens = { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 };
    const contributions = Array.from({ length: 2_077 }, (_, index) => ({ id: `row-${index}`,
      observedAtMs: Math.floor(index * endMs / 2_077), sessionId: `session-${index % 160}`,
      turnId: `turn-${index}`, agentId: `agent-${index % 4}`, modelId: null, machineId: null,
      projectKey: null, workspaceId: null, source: 'runtime', eventCount: 1, tokens,
      cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } }));
    const accounting = projectUsageAnalyticsSummary(UsageAnalyticsQueryResponseSchema.parse({ v: 1,
      totals: { eventCount: contributions.length, tokens: { ...tokens, input: 10 * contributions.length,
        output: 2 * contributions.length, total: 12 * contributions.length },
        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } }, contributions,
      sessionIds: projectUsageAccountingSessionIds(contributions),
      sessionMembership: projectUsageAccountingSessionMembership(contributions),
      coverage: { status: 'partial', reasons: ['incomplete_history'], missingDimensions: [], ranked: [],
        range: { startMs: 0, endMs, complete: false },
        sources: Array.from({ length: 288 }, (_, index) => ({ source: `source-${index}`, path: 'runtime',
          status: 'partial', eventCount: 1, asOfMs: endMs, historyComplete: false })) },
      activity: { calendarDays: Array.from({ length: 7 }, (_, index) => ({
        date: `1970-01-${String(index + 1).padStart(2, '0')}`, eventCount: 1 })),
        weekdayHourBuckets: Array.from({ length: 168 }, (_, index) => ({
          weekday: Math.floor(index / 24), hour: index % 24, eventCount: 1 })) },
    }), UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 0, endMs }, includeActivity: true }));
    expect(accounting.summary?.accountingCalendar).toBeDefined();
    const query = normalizeUsageQuery({ period: { startMs: 0, endMs }, includeActivity: true, includeComparison: false });
    const rich = resolveUsagePageAggregation({ queries: [query],
      accounting: [{ query, value: accounting, status: 'available' }] }, bundledUsageModelPriceCatalog);
    for (const surface of ['agent', 'mcp'] as const) {
      const delivered = projectUsageQueryDelivery(rich, surface);
      expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(delivered)).toBeLessThan(50 * 1024);
      const slice = UsageQueryBatchResultSchema.parse(delivered).results[0]!;
      expect(slice.accounting?.totals).toEqual(rich.results[0]!.accounting!.totals);
      expect(slice.accounting?.sessionMembership).toBeUndefined();
      console.info('[Usage retained summary delivery]', { surface,
        bytes: measureExternalActionResultResponseEnvelopeUtf8BytesV1(delivered) });
    }
    expect(projectUsageQueryDelivery(rich).results[0]?.accounting?.summary?.accountingCalendar).toBeDefined();
    expect(projectUsageQueryDelivery(rich).results[0]?.accounting?.sessionMembership).toEqual(accounting.sessionMembership);
    const recap = composeUsageRecap({ input: UsageRecapPrivateComposeInputSchema.parse({ query }), snapshot: rich.results[0]! });
    expect(recap.kind).toBe('composed');
    expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(recap)).toBeLessThan(50 * 1024);
    console.info('[Usage default private recap delivery]', { bytes: measureExternalActionResultResponseEnvelopeUtf8BytesV1(recap) });
  });
  it('delivers source status/kind counts through Usage Actions below the Pi tool budget, with CLI facts and Session recovery', async () => {
    // Reload 157: 288 coverage sources / 54,688 B, 142 Sessions / 2,077
    // contributions. Preserve that shape with synthetic content-free identities.
    const sources = Array.from({ length: 288 }, (_, index) => ({
      source: `runtime-source-${index}`.padEnd(23, 'x'),
      path: index < 286 ? 'runtime' as const : 'native' as const,
      status: index < 132 ? 'unknown' as const : index < 240 ? 'partial' as const : 'available' as const,
      machineId: `machine-${index}`.padEnd(36, 'x'), captureKind: index < 286 ? 'measured' as const : 'from_logs' as const,
      asOfMs: 1_799_999_999_999, eventCount: 1, historyComplete: false,
    }));
    const tokens = { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 };
    const contributions = Array.from({ length: 2_077 }, (_, index) => ({ id: `row-${index}`,
      observedAtMs: 150, sessionId: `session-${index % 142}`, turnId: `turn-${index}`, agentId: null,
      modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'runtime', tokens,
      cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
    }));
    const accounting = UsageAnalyticsQueryResponseSchema.parse({ v: 1,
      totals: { eventCount: contributions.length, tokens: { ...tokens, input: 10 * contributions.length,
        output: 2 * contributions.length, total: 12 * contributions.length },
        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } }, contributions,
      coverage: { status: 'partial', reasons: ['missing_baseline', 'incomplete_history'], sources,
        missingDimensions: [], range: { startMs: 100, endMs: 200, complete: false }, ranked: [] },
    });
    const query = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 } });
    const comparison = resolveUsageComparisonQuery(query)!;
    const rich = resolveUsagePageAggregation({ queries: [query],
      accounting: [{ query, value: accounting, status: 'available' },
        { query: comparison, value: { ...accounting, coverage: { ...accounting.coverage!,
          range: { startMs: 0, endMs: 100, complete: false } } }, status: 'available' }],
      work: [{ query, evidence: [], status: 'available', pullRequestReadSessions: [...new Set(contributions.map(row => row.sessionId))] }],
    }, bundledUsageModelPriceCatalog);
    // Substitute only the authenticated query transport. Action validation,
    // surface selection, aggregation and delivery all run their real owners.
    const invoke = async (batch: typeof rich, surface: 'cli' | 'agent' | 'mcp') => {
      // Other Action families are unreachable; this fixture supplies only the
      // authenticated Usage transport required by the production dispatcher.
      const executor = createActionExecutor({ usageActions: { query: async () => batch } } as ActionExecutorDeps);
      const result = await executor.execute('usage.query', {
        queries: batch.results.map(slice => slice.requestedQuery),
      }, { surface });
      if (!result.ok) throw new Error(`Usage Action refused: ${result.errorCode}`);
      return UsageQueryBatchResultSchema.parse(result.result);
    };
    const cli = await invoke(rich, 'cli');
    expect(cli.results[0]?.accounting?.coverage?.sources).toHaveLength(288);
    // Existing Pi TOOL_OUTPUT_MAX_BYTES, extensionSource.ts:18. No Usage cap.
    const toolBudget = 50 * 1024;
    const cliBytes = measureExternalActionResultResponseEnvelopeUtf8BytesV1(cli);
    expect(cliBytes).toBeGreaterThan(toolBudget);
    for (const surface of ['agent', 'mcp'] as const) {
      const delivery = await invoke(rich, surface);
      const deliveredBytes = measureExternalActionResultResponseEnvelopeUtf8BytesV1(delivery);
      expect(deliveredBytes).toBeLessThan(toolBudget);
      const slice = UsageQueryBatchResultSchema.parse(delivery).results[0]!;
      expect(slice.accounting?.totals).toEqual(accounting.totals);
      expect(slice.workSummary).toMatchObject({ sessionCount: 142, contributionCount: 2_077 });
      expect(slice.accounting?.coverage).toMatchObject({ sources: [], reasons: accounting.coverage!.reasons,
        sourceSummary: { sourceCount: 288, groups: [
          { path: 'runtime', captureKind: 'measured', status: 'unknown', sourceCount: 132, eventCount: 132 },
          { path: 'runtime', captureKind: 'measured', status: 'partial', sourceCount: 108, eventCount: 108 },
          { path: 'runtime', captureKind: 'measured', status: 'available', sourceCount: 46, eventCount: 46 },
          { path: 'native', captureKind: 'from_logs', status: 'available', sourceCount: 2, eventCount: 2 },
        ] } });
      expect(slice.comparison?.accounting?.totals).toEqual(accounting.totals);
      expect(slice.comparison?.accounting?.coverage).toMatchObject({ sources: [],
        sourceSummary: slice.accounting!.coverage!.sourceSummary, reasons: accounting.coverage!.reasons });
      expect(projectUsageQueryDelivery(delivery, surface)).toEqual(delivery);
    }
    const selected = normalizeUsageQuery({ ...query, session: 'session-0' });
    const detail = resolveUsagePageAggregation({ queries: [selected],
      accounting: [{ query: selected, value: { ...accounting,
        coverage: { ...accounting.coverage!, sources: sources.slice(0, 1) },
        contributions: contributions.filter(row => row.sessionId === 'session-0') }, status: 'available' }],
      work: [{ query: selected, evidence: [], status: 'available', pullRequestReadSessions: ['session-0'] }],
    }, bundledUsageModelPriceCatalog);
    for (const surface of ['agent', 'mcp'] as const) {
      const recovered = (await invoke(detail, surface)).results[0]!;
      expect(recovered.accounting?.coverage?.sources).toEqual(sources.slice(0, 1));
      expect(recovered.work?.allocations.length).toBeGreaterThan(0);
    }
    expect(rich.results[0]?.accounting?.coverage?.sources).toHaveLength(288);
  });

  it('withdraws a comparison that only Coach dates, and keeps one that accounting dates', () => {
    const query = normalizeUsageQuery({ period: { relative: 'year' }, includeSessionEvidence: true });
    const nowMs = 1_700_000_000_000;
    const read = (accounting: Pick<UsageAccountingSourceSnapshot, 'status' | 'errorCode' | 'value'>) =>
      resolveUsagePageAggregation({ queries: [query], nowMs, accounting: [{ query, ...accounting }] }, bundledUsageModelPriceCatalog).results[0]!;
    const failed = read({ status: 'error', errorCode: 'usage_query_failed' });
    expect(failed).toMatchObject({ coach: expect.anything(), comparison: expect.anything() });
    const withoutCoach = UsageQueryBatchResultSchema.parse({ v: 1, results: [withoutUsageCoach(failed)] }).results[0]!;
    expect(withoutCoach).not.toHaveProperty('comparison');
    expect(withoutCoach.sources).toContainEqual(expect.objectContaining({ source: 'accounting', status: 'error', errorCode: 'usage_query_failed' }));

    const range = { startMs: nowMs - 1000, endMs: nowMs, complete: true };
    const answered = withoutUsageCoach(read({ status: 'available', value: UsageAnalyticsQueryResponseSchema.parse({ v: 1,
      totals: { eventCount: 0, tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } },
      coverage: { status: 'complete', reasons: [], sources: [], missingDimensions: [], range, ranked: [] } }) }));
    expect(answered.comparison?.query.period).toEqual({ startMs: range.startMs - 1000, endMs: range.startMs });
  });
});
