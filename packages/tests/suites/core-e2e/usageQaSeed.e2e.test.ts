import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import {
  ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
  AccountEncryptionCurrentnessResponseSchema,
} from '@happier-dev/protocol/account/encryptionMode';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { UsageNativeImportCoverageResultSchema } from '@happier-dev/protocol/usage/usageNativeImportCoverage';
import {
  UsageAnalyticsBreakdownDimensionSchema,
  UsageAnalyticsQueryBatchResponseSchema,
  UsageAnalyticsQueryRequestSchema,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import {
  openProviderAccountUsageDaySummaryV1,
  ProviderAccountUsageDaySummaryResponseV1Schema,
} from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import {
  openProviderAccountUsageHistoryPageV4,
  openProviderAccountUsageRecordV4,
  QualifiedProviderAccountUsageHistoryRequestV4Schema,
  QualifiedProviderAccountUsageHistoryResponseV4Schema,
} from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { encodeQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import {
  USAGE_SESSION_EVIDENCE_PATH,
  UsageSessionEvidenceResponseSchema,
} from '@happier-dev/protocol/usage/usageSessionEvidence';
import { expect, it } from 'vitest';

import { createTestAuth } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { seedUsageQaAccount } from '../../src/testkit/usageAnalytics';

it('seeds a fresh Account with coherent signed Usage views', async () => {
  const preset = process.env.HAPPIER_E2E_USAGE_QA_PRESET === 'scale' ? 'scale' : 'small';
  const testDir = await mkdtemp(join(tmpdir(), 'happier-usage-qa-'));
  let server: Awaited<ReturnType<typeof startServerLight>> | undefined;
  try {
    server = await startServerLight({ testDir, dbProvider: 'sqlite', extraEnv: { HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: 'true' } });
    const { baseUrl } = server;
    const full = UsageAnalyticsQueryRequestSchema.parse({
      includeSeries: true,
      includeActivity: true,
      activityResolution: 'both',
      includeInsights: true,
      includeLeaders: true,
      includeModelTimeline: true,
      includeEngineTimeline: true,
      includeMessageStats: true,
      includePriceCatalog: true,
      breakdowns: [...UsageAnalyticsBreakdownDimensionSchema.options],
    });
    const read = async (token: string, queries: unknown[]) => {
      const result = await fetchJson<unknown>(baseUrl + '/v2/usage/query-batch', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ queries }),
      });
      expect(result.status).toBe(200);
      return UsageAnalyticsQueryBatchResponseSchema.parse(result.data);
    };
    const control = await createTestAuth(baseUrl);
    const empty = await read(control.token, [full]);
    expect(empty.results[0]).toMatchObject({ value: { totals: { eventCount: 0 } } });

    const fixture = await seedUsageQaAccount({ baseUrl, preset });
    const batch = await read(fixture.auth.token, [
      full,
      { ...full, filters: { execution: 'happier' } },
      { ...full, filters: { execution: 'outside' } },
      { ...full, filters: { sessionIds: [fixture.sampleSessionId] } },
    ]);
    const results = batch.results.map(result => {
      if ('error' in result) throw new Error(result.error);
      return result.value;
    });
    expect(results).toHaveLength(4);
    const [all, happier, outside, session] = results;
    expect((happier.totals.tokens.total ?? 0) + (outside.totals.tokens.total ?? 0)).toBe(fixture.counts.tokens);
    expect(all.totals.eventCount).toBe(fixture.counts.events);
    expect(all.totals.tokens.total).toBe(fixture.counts.tokens);
    expect(all.series?.reduce((sum, day) => sum + (day.tokens.total ?? 0), 0)).toBe(fixture.counts.tokens);
    expect(happier.totals.eventCount).toBe(fixture.counts.sessions);
    expect(outside.totals.eventCount).toBe(fixture.counts.outsideSessions);
    expect(session.breakdowns?.session).toHaveLength(1);
    expect(session.totals.eventCount).toBe(1);
    expect(all.breakdowns?.agent).toHaveLength(4);
    expect(all.breakdowns?.project).toHaveLength(4);
    expect(all.breakdowns?.workspace).toHaveLength(4);
    expect(all.activity?.calendarDays?.length).toBeGreaterThan(1);
    expect(all.insights?.sessionsUsed).toBe(fixture.counts.sessions);
    expect(all.leaders?.sessions?.length).toBeGreaterThan(0);
    expect(all.modelTimeline?.length).toBeGreaterThan(0);
    expect(all.engineTimeline?.length).toBeGreaterThan(0);
    expect(batch.priceCatalog?.models['gpt-5.4']?.inputUsdPerMillion).toBeGreaterThan(0);
    expect(all.costFacts?.some(fact => (fact.amountUsd ?? 0) > 0)).toBe(true);
    expect(all.messageStats?.messageCount).toBeGreaterThan(0);

    const signed = async (path: string, body?: unknown) => {
      const result = await fetchJson<unknown>(baseUrl + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${fixture.auth.token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect(result.status, path.split('?')[0]).toBe(200);
      return result.data;
    };
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse(
      await signed(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1),
    );
    expect(currentness.mode).toBe('e2ee');
    expect(currentness.signedXWingRecipient).toBeDefined();
    const imports = UsageNativeImportCoverageResultSchema.parse(await signed(
      getActionSpec(USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1).serverTransport!.path,
      { agents: [], machines: [], sources: [] },
    ));
    expect(imports.imports).toHaveLength(4);
    expect(imports.imports.reduce((sum, item) => sum + item.recordCount, 0)).toBe(fixture.counts.outsideSessions);

    const projects = ProjectAccountRowListResponseV1Schema.parse(await signed(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { kinds: ['workspace-ref'] }));
    expect(projects.status).toBe('listed');
    if (projects.status !== 'listed') throw new Error('Missing admitted Workspace references');
    expect(projects.rows.map(({ key }) => 'id' in key && key.id).sort()).toEqual(all.breakdowns?.workspace?.map(({ key }) => key).sort());

    const nowMs = Date.now();
    const evidence = UsageSessionEvidenceResponseSchema.parse(await signed(USAGE_SESSION_EVIDENCE_PATH, {
      nowMs, readWorkFacts: true, requests: [{ query: { session: fixture.sampleSessionId } }],
    }));
    expect(evidence.requests[0].sessionIds).toEqual([fixture.sampleSessionId]);
    const [row] = evidence.results;
    expect(row.sessionId).toBe(fixture.sampleSessionId);
    expect(row.turns?.status).toBe(200);
    if (row.turns?.status !== 200) throw new Error('Missing admitted Work turn');
    expect(row.turns.body.turns).toHaveLength(1);
    const turn = row.turns.body.turns[0];
    expect((turn.terminalAt ?? 0) - turn.startedAt).toBe(fixture.sampleWorkDurationMs);

    const material = 'accountMachineKey' in fixture.auth ? {
      type: 'dataKey' as const,
      machineKey: fixture.auth.accountMachineKey,
      contentRoot: deriveAccountContentRootV2(fixture.auth.accountSigningSeed),
    } : undefined;
    const { accountMode } = fixture;
    for (const { recordId, dayStartAtMs, expectedUsed } of fixture.quota) {
      const current = openProviderAccountUsageRecordV4({ recordId, accountMode, material, record: await signed(
        `/v4/connect/qualified/provider-account-usage/record?${new URLSearchParams({ recordId })}`,
      ) });
      expect(current.meters[0].used).toBe(expectedUsed.at(-1));
      expect(current.subscription?.monetaryFacts?.some(fact => fact.kind === 'paid' && fact.amount > 0)).toBe(true);
      const range = { startAtMs: dayStartAtMs, endAtMs: nowMs + 1 };
      const history = await signed('/v4/connect/qualified/provider-account-usage/history?' + new URLSearchParams({
        query: encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedProviderAccountUsageHistoryRequestV4Schema,
          { recordId, history: { range, pageSize: 20 } }),
      }));
      const page = QualifiedProviderAccountUsageHistoryResponseV4Schema.parse(history);
      const opened = openProviderAccountUsageHistoryPageV4({ recordId, accountMode, material, page });
      expect(opened.entries.map(entry => entry.snapshot.meters[0].used)).toEqual(expectedUsed);
      const summaries = ProviderAccountUsageDaySummaryResponseV1Schema.parse(await signed(
        '/v4/connect/qualified/provider-account-usage/day-summaries?' + new URLSearchParams({
          query: JSON.stringify({ recordId, range, includeCoverage: true }),
        }),
      ));
      const summary = summaries.summaries.find(row => row.dayStartAtMs === dayStartAtMs);
      expect(summary?.payload.coverage.observationCount).toBe(3);
      if (!summary) throw new Error('Missing retained quota summary');
      const openedSummary = openProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs, accountMode, material, content: summary.payload.content });
      expect(openedSummary.windows[0]?.peakUsed).toBe(expectedUsed[2]);
    }
  } finally {
    try { await server?.stop(); } finally { await rm(testDir, { recursive: true, force: true }); }
  }
}, 180_000);
