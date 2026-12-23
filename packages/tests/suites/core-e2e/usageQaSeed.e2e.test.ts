import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';

import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import {
  ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
  AccountEncryptionCurrentnessResponseSchema,
} from '@happier-dev/protocol/account/encryptionMode';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { formatUsageAnalyticsBatchAccept } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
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
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { isUsageQaPreset, seedUsageQaAccount } from '../../src/testkit/usageAnalytics';
import { provisionUsageQaSeedAccount } from '../../src/testkit/usageQa/provisionUsageQaSeedAccount';

const preset = process.env.HAPPIER_E2E_USAGE_QA_PRESET ?? 'small';
const census = preset === 'census';
const profileDir = census ? process.env.HAPPIER_E2E_USAGE_QA_CPU_PROFILE_DIR : undefined;

async function profileCensusRequest(baseUrl: string, token: string, seededAt: number, pid: number | undefined) {
  const query = { dateRange: { startMs: seededAt - 30 * 86_400_000, endMs: seededAt },
    includeSeries: true, breakdowns: ['agent', 'model', 'project'] };
  const fromUs = Number(process.hrtime.bigint() / 1000n);
  const response = await fetch(`${baseUrl}/v2/usage/query-batch`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
      Accept: formatUsageAnalyticsBatchAccept() },
    body: JSON.stringify({ queries: [query], contributionQueries: [query] }),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('ndjson');
  if (!response.body) throw new Error('Usage census NDJSON returned no body');
  const lines = createInterface({ input: Readable.fromWeb(response.body as ReadableStream<Uint8Array>), crlfDelay: Infinity });
  let eventCount: number | undefined;
  let rows = 0;
  let firstAggregateUs: number | undefined;
  let firstContributionUs: number | undefined;
  for await (const line of lines) {
    const frame = UsageAnalyticsQueryBatchResponseSchema.parse(JSON.parse(line));
    const result = frame.results[0];
    if (result && 'value' in result) {
      eventCount = result.value.totals.eventCount;
      firstAggregateUs ??= Number(process.hrtime.bigint() / 1000n);
    }
    for (const page of frame.contributionPages ?? []) {
      if (page.rows.length) firstContributionUs ??= Number(process.hrtime.bigint() / 1000n);
      rows += page.rows.length;
    }
  }
  const toUs = Number(process.hrtime.bigint() / 1000n);
  expect(eventCount).toBe(147_211);
  expect(rows).toBe(eventCount);
  expect(firstAggregateUs).toBeDefined();
  expect(firstContributionUs).toBeDefined();
  if (firstAggregateUs === undefined || firstContributionUs === undefined) throw new Error('Usage census stream was incomplete');
  expect(firstAggregateUs).toBeLessThanOrEqual(firstContributionUs);
  console.info('[usage-census-profile-window]', JSON.stringify({ pid, fromUs, firstAggregateUs, firstContributionUs, toUs,
    eventCount, rows, serverTiming: response.headers.get('server-timing') }));
}

it('seeds a fresh Account with coherent signed Usage views', async () => {
  if (!isUsageQaPreset(preset)) throw new Error(`Unknown Usage QA preset: ${preset}`);
  const testDir = await mkdtemp(join(tmpdir(), 'happier-usage-qa-'));
  let server: Awaited<ReturnType<typeof startServerLight>> | undefined;
  let postgres: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
  try {
    if (profileDir) {
      if (!isAbsolute(profileDir) || /\s/.test(profileDir)) throw new Error('Use an absolute, space-free Usage CPU profile directory');
      await mkdir(profileDir, { recursive: true });
    }
    if (census) postgres = await startDatabaseWorkbenchPostgres();
    server = await startServerLight({ testDir, dbProvider: postgres ? 'postgres' : 'sqlite', extraEnv: {
      ...(postgres ? { DATABASE_URL: postgres.homeDatabaseUrl } : {}),
      HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: 'true',
      ...(profileDir ? { NODE_OPTIONS: [process.env.NODE_OPTIONS, '--cpu-prof', `--cpu-prof-dir=${profileDir}`].filter(Boolean).join(' ') } : {}),
    } });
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
        body: JSON.stringify({ queries }), timeoutMs: census ? 180_000 : undefined,
      });
      expect(result.status).toBe(200);
      return UsageAnalyticsQueryBatchResponseSchema.parse(result.data);
    };
    const control = await createTestAuth(baseUrl);
    const empty = await read(control.token, [full]);
    expect(empty.results[0]).toMatchObject({ value: { totals: { eventCount: 0 } } });

    const seededAt = Date.now();
    const account = await provisionUsageQaSeedAccount(baseUrl);
    const fixture = await seedUsageQaAccount({ baseUrl, preset, nowMs: seededAt, ...account });
    if (profileDir) await profileCensusRequest(baseUrl, fixture.auth.token, seededAt, server.proc.child.pid);
    const batch = await read(fixture.auth.token, [
      full,
      { ...(census ? {} : full), filters: { execution: 'happier' } },
      { ...(census ? {} : full), filters: { execution: 'outside' } },
      { ...(census ? { breakdowns: ['session'] } : full), filters: { sessionIds: [fixture.sampleSessionId] } },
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
    expect(happier.totals.eventCount).toBe(fixture.counts.sessions * (census ? 2 : 1));
    expect(outside.totals.eventCount).toBe(fixture.counts.outsideSessions);
    expect(session.breakdowns?.session).toHaveLength(1);
    expect(session.totals.eventCount).toBe(census ? 2 : 1);
    expect(all.breakdowns?.agent).toHaveLength(census ? 2 : 4);
    expect(all.breakdowns?.project).toHaveLength(census ? 6 : 4);
    expect(all.breakdowns?.workspace).toHaveLength(census ? 6 : 4);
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
    expect(imports.imports).toHaveLength(census ? 2 : 4);
    expect(imports.imports.reduce((sum, item) => sum + item.recordCount, 0)).toBe(census ? 146_971 : outside.totals.eventCount);
    if (census) {
      expect(imports.imports.map(item => item.agentId).sort()).toEqual(['claude', 'codex']);
      expect(fixture.counts.sessions).toBe(240);
      expect(all.totals.eventCount).toBe(147_211);
      expect(outside.totals.eventCount).toBe(146_731);
      expect(fixture.quota).toHaveLength(3);
    }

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
    try { await server?.stop(); } finally {
      try { await postgres?.stop(); } finally { await rm(testDir, { recursive: true, force: true }); }
    }
  }
}, census ? 600_000 : 180_000);
