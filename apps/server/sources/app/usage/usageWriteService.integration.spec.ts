import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventRouter } from "@/app/events/eventRouter";
import { register } from "@/app/monitoring/metrics/registry";
import { db } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import type { Prisma } from "@prisma/client";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { recordLegacyUsageReport, recordUsageEvent } from "./usageWriteService";
import { UsageEventIngestRequestSchema, UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol';
import type { UsageAnalyticsQueryRequest } from '@happier-dev/protocol';
import { EphemeralUpdateSchema } from '@happier-dev/protocol/updates';
import { noteUsageWritten } from './counted/noteUsageWritten';
import { usageCountEventIdentitySelect } from './counted/usageCountedSubject';
import { finishUsageCountDiscovery, querySettledUsage, seedCountedUsageEvents, seedCountedUsageReport } from './counted/usageCount.testkit';
import { createUsageEventRetentionRule } from '@/app/retention/rules/usageEventRetentionRule';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';

// Only process-external event delivery is stubbed; payload builders remain real.
vi.mock("@/app/events/eventRouter", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/events/eventRouter")>();
    vi.spyOn(actual.eventRouter, "emitEphemeral").mockImplementation(() => {});
    return actual;
});
vi.mock("@/utils/logging/log", () => ({ log: vi.fn() }));

type MetricSample = {
    labels: Record<string, string>;
    value: number;
};

async function readMetricSamples(name: string): Promise<MetricSample[]> {
    const metrics = await register.getMetricsAsJSON();
    const metric = metrics.find((entry) => entry.name === name);
    if (!metric) return [];
    return metric.values.map((value) => ({
        labels: Object.fromEntries(
            Object.entries(value.labels ?? {}).map(([key, labelValue]) => [key, String(labelValue)]),
        ),
        value: Number(value.value),
    }));
}

describe("usageWriteService", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-usage-write-", initAuth: false });
        await finishUsageCountDiscovery();
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        register.resetMetrics();
        harness.resetEnv();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.usageEvent.deleteMany(),
            () => db.usageReport.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('stores a child native identity with null measurements and retains measured zero separately', async () => {
        const account = await db.account.create({ data: { publicKey: 'unknown-native-measurements' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'unknown-native-measurements', encryptionMode: 'plain', metadata: '{}' } });
        const request = UsageEventIngestRequestSchema.parse({
            sessionId: session.id, observedAt: 100, agentId: 'muse', source: 'muse-native-accounting',
            scope: 'session_cumulative', externalKey: 'child-observation', isCumulative: true,
            tokens: { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null },
            cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD' },
            metadata: { usageAccounting: { path: 'runtime', status: 'partial', nativeSessionId: 'child-native' } },
        });
        expect(await recordUsageEvent(account.id, request)).toMatchObject({ ok: true });
        const unknown = await db.usageEvent.findFirstOrThrow({ where: { accountId: account.id, externalKey: 'child-observation' } });
        expect(unknown).toMatchObject({ inputTokens: null, outputTokens: null, reasoningTokens: null,
            cacheReadTokens: null, cacheWriteTokens: null, totalTokens: null, reportedCostUsd: null,
            estimatedCostUsd: null, invoiceCostUsd: null,
            metadata: { usageAccounting: { nativeSessionId: 'child-native', status: 'partial' } } });
        expect(unknown.turnId).toBeNull();
        expect(await recordUsageEvent(account.id, { ...request, externalKey: 'measured-zero',
            tokens: { ...request.tokens, total: 0 }, cost: { ...request.cost, reportedUsd: 0 } })).toMatchObject({ ok: true });
        const measured = await db.usageEvent.findFirstOrThrow({ where: { accountId: account.id, externalKey: 'measured-zero' } });
        expect(measured).toMatchObject({ totalTokens: 0, reportedCostUsd: 0, inputTokens: null,
            estimatedCostUsd: null, invoiceCostUsd: null });
    });

    it('pushes the captured Provider connection for a completed request without inferring the current Session selection', async () => {
        const account = await db.account.create({ data: { publicKey: 'provider-connection-usage-wake' } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: 'provider-connection-usage-wake', encryptionMode: 'plain',
            metadata: JSON.stringify({ providerConnectionId: 'connection-selected-later' }),
        } });
        await db.machine.create({ data: { id: 'provider-usage-machine', accountId: account.id, metadata: '{}' } });
        const request = UsageEventIngestRequestSchema.parse({
            sessionId: session.id, machineId: 'provider-usage-machine', turnId: 'turn-1', externalKey: 'request-1',
            observedAt: 100, agentId: 'codex', source: 'runtime', scope: 'turn_delta', isCumulative: false,
            attribution: { v: 1, turnId: 'turn-1', source: { kind: 'provider', providerId: null, providerConnectionId: 'connection-used' } },
            tokens: { input: 2, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 3 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
        });
        expect(await recordUsageEvent(account.id, request)).toMatchObject({ ok: true });
        const wake = vi.mocked(eventRouter.emitEphemeral).mock.calls.at(-1)?.[0];
        expect(wake).toMatchObject({ userId: account.id, recipientFilter: { type: 'user-scoped-only' } });
        expect(EphemeralUpdateSchema.parse(wake?.payload)).toMatchObject({
            type: 'usage', id: session.id, providerConnectionId: 'connection-used', machineId: 'provider-usage-machine',
            accountingChange: { sessionId: session.id, observedFromMs: 100 },
        });
        expect(await recordUsageEvent(account.id, request)).toMatchObject({ ok: true });
        expect(vi.mocked(eventRouter.emitEphemeral).mock.calls.filter(([event]) => event.payload.type === 'usage')).toHaveLength(1);

        const { attribution: _attribution, ...withoutAttribution } = request;
        expect(await recordUsageEvent(account.id, { ...withoutAttribution, externalKey: 'legacy-request' })).toMatchObject({ ok: true });
        const unattributedWake = vi.mocked(eventRouter.emitEphemeral).mock.calls.at(-1)?.[0];
        expect(unattributedWake?.payload).not.toHaveProperty('providerConnectionId');
    });

    it('retains the earliest matching runtime order on a delayed duplicate without upgrading stored attribution', async () => {
        const account = await db.account.create({ data: { publicKey: 'runtime-order' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'runtime-order', encryptionMode: 'plain', metadata: '{}' } });
        const request = (sequence: number, observedAt = 100, runtimeIncarnationId = 'runtime-A', total = 3) => UsageEventIngestRequestSchema.parse({
            sessionId: session.id, turnId: 'turn', externalKey: 'response-1', observedAt, agentId: 'codex',
            source: 'codex-app-server-response-usage', scope: 'turn_delta', isCumulative: false,
            tokens: { input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' }, metadata: { usageAccounting: {
                path: 'runtime', status: 'partial', asOfMs: observedAt, futureDiagnostic: { retain: true },
                runtimeEventOrder: { runtimeIncarnationId, sequence },
            } },
        });
        expect(await recordUsageEvent(account.id, request(4, 101))).toMatchObject({ ok: true });
        const earlier = request(2);
        expect(await recordUsageEvent(account.id, { ...earlier, attribution: { v: 1, turnId: 'turn', source: {
            kind: 'native', accountScope: 'personal', connectedAccount: null,
        } } })).toMatchObject({ ok: true });
        let stored = await db.usageEvent.findFirstOrThrow({ where: { accountId: account.id, externalKey: 'response-1' } });
        expect(stored.observedAt.getTime()).toBe(100);
        expect(stored.metadata).toMatchObject({ usageAccounting: { runtimeEventOrder: { runtimeIncarnationId: 'runtime-A', sequence: 2 } } });

        const concurrent = (sequence: number) => ({ ...request(sequence), externalKey: 'concurrent-response' });
        expect(await recordUsageEvent(account.id, concurrent(8))).toMatchObject({ ok: true });
        for (const result of await Promise.all([6, 5, 7].map(sequence => recordUsageEvent(account.id, concurrent(sequence))))) {
            expect(result).toMatchObject({ ok: true });
        }
        const concurrentRow = await db.usageEvent.findFirstOrThrow({ where: { accountId: account.id, externalKey: 'concurrent-response' } });
        expect(concurrentRow.metadata).toMatchObject({ usageAccounting: { runtimeEventOrder: { runtimeIncarnationId: 'runtime-A', sequence: 5 }, futureDiagnostic: { retain: true } } });
        expect(stored.metadata).not.toHaveProperty('usageAttribution');
        expect(stored.metadata).toMatchObject({ usageAccounting: { futureDiagnostic: { retain: true } } });
        await recordUsageEvent(account.id, request(5, 102));
        await recordUsageEvent(account.id, request(1, 99, 'runtime-B'));
        await recordUsageEvent(account.id, request(1, 99, 'runtime-A', 999));
        stored = await db.usageEvent.findFirstOrThrow({ where: { accountId: account.id, externalKey: 'response-1' } });
        expect(stored.totalTokens).toBe(3);
        expect(stored.observedAt.getTime()).toBe(100);
        expect(stored.metadata).toMatchObject({ usageAccounting: { runtimeEventOrder: { runtimeIncarnationId: 'runtime-A', sequence: 2 } } });
        const query = UsageAnalyticsQueryRequestSchema.parse({ filters: { sessionIds: [session.id] },
            includeSeries: true, includeActivity: true, includeInsights: true, includeModelTimeline: true, includePriceCatalog: true });
        const maintained = await querySettledUsage(account.id, query);
        expect(maintained.totals.tokens.total).toBe(6);
        expect(maintained.totals.eventCount).toBe(2);
    });

    it('removes retained usage from the persisted accounting result when the retention rule deletes its event', async () => {
        const account = await db.account.create({ data: { publicKey: 'usage-retention-projection' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'usage-retention-projection', encryptionMode: 'plain', metadata: '{}' } });
        const event = (externalKey: string, observedAt: number, total: number) => UsageEventIngestRequestSchema.parse({
            sessionId: session.id, externalKey, observedAt, agentId: 'codex', source: 'runtime', scope: 'turn_delta', isCumulative: false,
            tokens: { input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
        });
        expect(await recordUsageEvent(account.id, event('old', Date.parse('2025-01-01T00:00:00.000Z'), 3))).toMatchObject({ ok: true });
        expect(await recordUsageEvent(account.id, event('recent', Date.parse('2025-01-07T00:00:00.000Z'), 7))).toMatchObject({ ok: true });
        const request = UsageAnalyticsQueryRequestSchema.parse({ filters: { sessionIds: [session.id] } });
        expect((await querySettledUsage(account.id, request)).totals.tokens.total).toBe(10);

        const basePolicy = readRetentionPolicyFromEnv({});
        const result = await createUsageEventRetentionRule().run({
            policy: { ...basePolicy, enabled: true,
                domains: { ...basePolicy.domains, usageEvents: { mode: 'delete_older_than', days: 1 } } },
            batchSize: 10, maxDeletesPerRulePerRun: 10, dryRun: false,
            now: new Date('2025-01-08T00:00:00.000Z'),
        });
        expect(result.deleted).toBe(1);
        expect((await querySettledUsage(account.id, request)).totals.tokens.total).toBe(7);
        expect(await db.usageEvent.count({ where: { accountId: account.id } })).toBe(1);
    });

    it('retains large source diagnostics on raw writes without initializing a projection', async () => {
        const account = await db.account.create({ data: { publicKey: 'coverage-payload-diagnostics' } });
        const unrelated = await db.account.create({ data: { publicKey: 'coverage-payload-unrelated' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'coverage-payload-diagnostics', encryptionMode: 'plain', metadata: '{}' } });
        await db.machine.create({ data: { id: 'coverage-diagnostic-machine', accountId: account.id, metadata: '{}' } });
        const subject = { kind: 'native', machineId: 'coverage-diagnostic-machine',
            agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceRootKey: 'root',
            nativeSessionKey: 'session', linkedSessionId: session.id };
        const diagnosticMarker = 'unrelated-coverage-diagnostic-' + 'x'.repeat(128 * 1024);
        const initialMetadata = { accountingSubject: subject, usageAccounting: { path: 'runtime', status: 'partial',
            historyComplete: false, asOfMs: 100, inferenceId: 'inference',
            runtimeEventOrder: { runtimeIncarnationId: 'diagnostic-run', sequence: 2 } }, diagnosticMarker };
        const ingest = UsageEventIngestRequestSchema.parse({
            sessionId: session.id, turnId: 'turn', externalKey: 'large-diagnostic', observedAt: 100,
            agentId: 'codex', modelId: 'model', machineId: 'coverage-diagnostic-machine',
            projectKey: 'project', workspaceId: 'workspace', backendMode: 'remote',
            source: 'runtime', scope: 'turn_delta', isCumulative: false,
            tokens: { input: 5, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 7 },
            cost: { reportedUsd: 0.025, estimatedUsd: 0.02, currency: 'USD' },
            metadata: initialMetadata,
        });
        expect(await db.usageAccountingProjection.count({ where: { accountId: account.id } })).toBe(0);
        const first = await recordUsageEvent(account.id, ingest);
        expect(first).toMatchObject({ ok: true });
        expect(await db.usageAccountingProjection.count({ where: { accountId: account.id } })).toBe(0);
        expect(await db.usageAccountingProjection.count({ where: { accountId: unrelated.id } })).toBe(0);
        const raw = await db.usageEvent.findFirstOrThrow({ where: { accountId: account.id, externalKey: 'large-diagnostic' } });
        expect(raw.totalTokens).toBe(7);
        expect(raw.metadata).toMatchObject({ diagnosticMarker, accountingSubject: subject,
            usageAccounting: { path: 'runtime', status: 'partial' } });
    });

    it('admits a hosted member Session native subject on the Machine its Session is bound to', async () => {
        // MACH-PRINCIPAL-AUDIT-1116: a Can-use member's native Session runs on the
        // owner's Machine and publishes its usage as the member.
        const owner = await db.account.create({ data: { publicKey: 'hosted-usage-owner' } });
        const member = await db.account.create({ data: { publicKey: 'hosted-usage-member' } });
        await db.machine.create({ data: { id: 'hosted-usage-machine', accountId: owner.id, metadata: '{}' } });
        const hosted = await db.session.create({ data: { accountId: member.id, tag: 'hosted-usage', encryptionMode: 'plain', metadata: '{}' } });
        const unbound = await db.session.create({ data: { accountId: member.id, tag: 'unbound-usage', encryptionMode: 'plain', metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: member.id, machineId: 'hosted-usage-machine', sessionId: hosted.id, data: 'opaque' } });
        const ingest = (sessionId: string, externalKey: string) => UsageEventIngestRequestSchema.parse({
            sessionId, turnId: 'turn', externalKey, observedAt: 100, agentId: 'codex', modelId: 'model',
            source: 'runtime', scope: 'turn_delta', isCumulative: false,
            tokens: { input: 5, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 7 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            metadata: { accountingSubject: { kind: 'native', machineId: 'hosted-usage-machine',
                agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceRootKey: 'root', nativeSessionKey: externalKey },
            usageAccounting: { path: 'runtime', status: 'available' } },
        });
        expect(await recordUsageEvent(member.id, ingest(hosted.id, 'hosted'))).toMatchObject({ ok: true });
        expect(await recordUsageEvent(member.id, ingest(unbound.id, 'unbound'))).toEqual({ ok: false, error: 'machine-not-found' });
        expect(await db.usageEvent.count({ where: { accountId: owner.id } })).toBe(0);
    });

    it('retains request-bound switched account identity through ingest and query, ignoring metadata guesses', async () => {
        const account = await db.account.create({ data: { publicKey: 'request-attribution' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'attribution', encryptionMode: 'e2ee', metadata: 'ciphertext' } });
        const service = { pluginId: 'acme.accounts', localId: 'native' };
        for (const [turnId, accountId] of [['a', 'account-a'], ['b', 'account-b'], ['unknown', null]] as const) {
            expect(await recordUsageEvent(account.id, UsageEventIngestRequestSchema.parse({
                sessionId: session.id, turnId, externalKey: turnId, observedAt: 100, agentId: 'codex', modelId: 'same-model',
                source: 'runtime', scope: 'turn_delta', isCumulative: false,
                tokens: { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 2 }, cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
                ...(accountId ? { attribution: { v: 1, turnId, source: { kind: 'native', connectedAccount: { service, accountId } } } } : {}),
                metadata: { usageAccounting: { path: 'runtime', status: 'unknown' },
                    usageAttribution: { v: 1, turnId, source: { kind: 'native', connectedAccount: { service, accountId: 'forged' } } } },
            }))).toMatchObject({ ok: true });
        }
        const result = await querySettledUsage(account.id, UsageAnalyticsQueryRequestSchema.parse({ granularity: 'day', filters: { sessionIds: [session.id] } }));
        expect(result.contributions).toEqual(expect.arrayContaining([
            expect.objectContaining({ turnId: 'a', connectedAccount: { service, accountId: 'account-a' }, providerSource: 'native', providerAttribution: 'known' }),
            expect.objectContaining({ turnId: 'b', connectedAccount: { service, accountId: 'account-b' }, providerSource: 'native', providerAttribution: 'known' }),
            expect.objectContaining({ turnId: 'unknown', connectedAccount: null, providerSource: 'unknown', providerAttribution: 'unknown' }),
        ]));
        expect(JSON.stringify(result)).not.toContain('forged');
    });

    it('admits owned native subjects and isolates replay keys across native sessions and roots', async () => {
        const account = await db.account.create({ data: { publicKey: 'native-account' } });
        const other = await db.account.create({ data: { publicKey: 'native-other' } });
        await db.machine.create({ data: { id: 'native-machine', accountId: account.id, metadata: 'ciphertext' } });
        const input = {
            subject: { kind: 'native', machineId: 'native-machine', agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceRootKey: 'root-1', nativeSessionKey: 'native-1' },
            observedAt: 10, agentId: 'codex', source: 'codex-native', scope: 'turn_delta', externalKey: 'inference-1', isCumulative: false,
            tokens: { input: 12, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
            accounting: { status: 'partial', historyComplete: false, inferenceKey: 'shared-opaque-inference', inputIncludesCache: true, outputIncludesReasoning: true },
        };
        const request = UsageEventIngestRequestSchema.parse(input);
        const first = await recordUsageEvent(account.id, request);
        expect(first).toMatchObject({ ok: true });
        const wake = vi.mocked(eventRouter.emitEphemeral).mock.calls.at(-1)?.[0];
        expect(wake).toMatchObject({ userId: account.id, recipientFilter: { type: 'user-scoped-only' },
            payload: { type: 'usage', id: null, accountingChange: { sessionId: null } } });
        expect(EphemeralUpdateSchema.safeParse(wake?.payload).success).toBe(true);
        expect(await recordUsageEvent(account.id, request)).toEqual(first);
        expect(await recordUsageEvent(other.id, request)).toEqual({ ok: false, error: 'machine-not-found' });
        expect(await recordUsageEvent(account.id, UsageEventIngestRequestSchema.parse({ ...input, subject: { ...input.subject, nativeSessionKey: 'native-2' } }))).toMatchObject({ ok: true });
        expect(await recordUsageEvent(account.id, UsageEventIngestRequestSchema.parse({ ...input, subject: { ...input.subject, sourceRootKey: 'root-2' } }))).toMatchObject({ ok: true });
        const rows = await db.usageEvent.findMany({ where: { accountId: account.id } });
        expect(rows).toHaveLength(3);
        expect(rows.every((row) => row.sessionId === null && row.machineId === 'native-machine')).toBe(true);
        expect(rows[0]?.metadata).toMatchObject({ accountingSubject: input.subject, captureOrigin: 'native', usageAccounting: { path: 'native', status: 'partial', historyComplete: false, inferenceId: 'shared-opaque-inference', inputIncludesCache: true, outputIncludesReasoning: true } });
        const settled = await recordUsageEvent(account.id, UsageEventIngestRequestSchema.parse({
            ...input, tokens: { ...input.tokens, input: 20, total: 20 }, cost: { ...input.cost, reportedUsd: 0.5 },
            accounting: { ...input.accounting, status: 'available', longCacheWriteTokens: 7 },
        }));
        expect(settled).toEqual(first);
        expect((await db.usageEvent.findMany({ where: { accountId: account.id, totalTokens: 20 } })).map(row => row.metadata))
            .toMatchObject([{ usageAccounting: { longCacheWriteTokens: 7 } }]);
        expect(await db.usageEvent.count({ where: { accountId: account.id } })).toBe(3);
        expect(await db.usageEvent.findUnique({ where: { id: first.ok ? first.event.id : '' } })).toMatchObject({
            totalTokens: 20, reportedCostUsd: 0.5, metadata: { captureOrigin: 'native', usageAccounting: { status: 'available' } },
        });
        expect(await db.session.count()).toBe(0);
    });

    it('canonicalizes bundled native routing ids and refuses a bare id for an installed Agent', async () => {
        const account = await db.account.create({ data: { publicKey: 'native-agent-routing' } });
        const machine = await db.machine.create({ data: { id: 'native-agent-machine', accountId: account.id, metadata: '{}' } });
        const request = UsageEventIngestRequestSchema.parse({
            subject: { kind: 'native', machineId: machine.id, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                sourceRootKey: 'root', nativeSessionKey: 'native' },
            observedAt: 10, agentId: 'happier.agent.codex/codex', source: 'native', scope: 'turn_delta',
            externalKey: 'record', isCumulative: false,
            tokens: { input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
        });
        expect(await recordUsageEvent(account.id, request)).toMatchObject({ ok: true });
        const bundled = await db.usageEvent.findFirstOrThrow({ where: { accountId: account.id } });
        expect(bundled.agentId).toBe('codex');
        const installed = { ...request, subject: { ...request.subject!, agent: { pluginId: 'acme.agent', localId: 'codex' } } };
        expect(await recordUsageEvent(account.id, { ...installed, agentId: 'acme.agent/codex' })).toMatchObject({ ok: true });
        expect(await recordUsageEvent(account.id, { ...installed, agentId: 'codex' })).toEqual({ ok: false, error: 'invalid-params' });
        const query = (agentId: string) => querySettledUsage(account.id, UsageAnalyticsQueryRequestSchema.parse({
            filters: { agentIds: [agentId] },
        }));
        expect((await query('happier.agent.codex/codex')).contributions?.map(row => row.agentId)).toEqual(['codex']);
        await inTx(async tx => {
            const current = await tx.usageEvent.update({ where: { id: bundled.id },
                data: { agentId: 'happier.agent.codex/codex' }, select: usageCountEventIdentitySelect });
            await noteUsageWritten(tx, account.id, [bundled, current]);
        });
        expect((await query('codex')).contributions?.map(row => row.agentId)).toEqual(['codex']);
    });

    it('keeps native replay identity without inventing an inference witness', async () => {
        const account = await db.account.create({ data: { publicKey: 'native-replay-only-account' } });
        await db.machine.create({ data: { id: 'native-replay-only-machine', accountId: account.id, metadata: 'ciphertext' } });
        const request = UsageEventIngestRequestSchema.parse({
            subject: { kind: 'native', machineId: 'native-replay-only-machine', agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
                sourceRootKey: 'opaque-root', nativeSessionKey: 'opaque-native-session' },
            observedAt: 10, agentId: 'claude', source: 'claude-native', scope: 'turn_delta', externalKey: 'opaque-record-replay', isCumulative: false,
            tokens: { input: 10, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' }, accounting: { status: 'partial', historyComplete: false },
        });
        const first = await recordUsageEvent(account.id, request);
        expect(first).toMatchObject({ ok: true });
        expect(await recordUsageEvent(account.id, request)).toEqual(first);
        const rows = await db.usageEvent.findMany({ where: { accountId: account.id } });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ externalKey: 'opaque-record-replay', sessionId: null, totalTokens: 12,
            metadata: { accountingSubject: request.subject, captureOrigin: 'native', usageAccounting: { status: 'partial', historyComplete: false } } });
        const accounting = Reflect.get(rows[0].metadata ?? {}, 'usageAccounting');
        expect(accounting).not.toHaveProperty('inferenceId');
    });

    it.each(['native', 'runtime'] as const)('does not count replayed %s deltas or cumulative checkpoints twice', async (path) => {
        const account = await db.account.create({ data: { publicKey: 'usage-replay-counter-account' } });
        const machine = await db.machine.create({ data: { id: 'usage-replay-restart-machine', accountId: account.id, metadata: 'ciphertext' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'usage-replay-counter', encryptionMode: 'plain', metadata: '{}' } });
        const subject = { kind: 'native', machineId: machine.id,
            agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            sourceRootKey: 'configured-root', nativeSessionKey: 'native-counter' };
        const start = Date.parse('2026-07-01T10:00:00Z');
        const measure = (step: number, total: number, incarnation: string) => UsageEventIngestRequestSchema.parse({
            ...(path === 'native' ? {
                subject, accounting: { status: 'available', historyComplete: true, counterEpoch: 'stable-epoch',
                    ...(step === 0 ? { inferenceKey: 'first-inference' } : {}) },
            } : {
                sessionId: session.id, metadata: { accountingSubject: subject,
                    usageAccounting: { path: 'runtime', status: 'available', historyComplete: true, counterEpoch: 'stable-epoch',
                        runtimeEventOrder: { runtimeIncarnationId: incarnation, sequence: step + 1 },
                        ...(step === 0 ? { inferenceId: 'first-inference' } : {}) } },
            }),
            source: 'codex-native-accounting', agentId: 'codex', observedAt: start + step * 1_000,
            externalKey: `observation-${step}`, scope: step === 0 ? 'turn_delta' : 'session_cumulative', isCumulative: step !== 0,
            tokens: { input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total },
            cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD' },
        });
        const query = () => querySettledUsage(account.id, UsageAnalyticsQueryRequestSchema.parse({ granularity: 'day', includeSeries: true }));
        const counters = [8, 10, 16];
        const ingested = [];
        for (const [step, total] of counters.entries()) {
            const result = await recordUsageEvent(account.id, measure(step, total, 'first-runtime'));
            expect(result.ok).toBe(true);
            ingested.push(result);
        }
        expect((await query()).totals.tokens.total).toBe(16);
        for (const [step, total] of counters.entries()) {
            expect(await recordUsageEvent(account.id, measure(step, total, 'restarted-runtime'))).toEqual({ ...ingested[step], newSessionUsage: undefined });
        }
        expect(await db.usageEvent.count({ where: { accountId: account.id } })).toBe(3);
        expect((await query()).totals.tokens.total).toBe(16);

        expect((await recordUsageEvent(account.id, measure(3, 22, 'restarted-runtime'))).ok).toBe(true);
        expect(await db.usageEvent.count({ where: { accountId: account.id } })).toBe(4);
        expect((await query()).totals.tokens.total).toBe(22);
    });

    it('reconciles Session runtime and null-Session native replay before Account, Session and dimension filtering', async () => {
        const account = await db.account.create({ data: { publicKey: 'runtime-native-query-account' } });
        const otherAccount = await db.account.create({ data: { publicKey: 'runtime-native-other-account' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'runtime-native-query-session', encryptionMode: 'e2ee', metadata: 'ciphertext' } });
        await db.machine.createMany({ data: ['runtime-native-machine', 'runtime-native-other-machine'].map((id) => ({ id, accountId: account.id, metadata: 'ciphertext' })) });
        const subject = { kind: 'native', machineId: 'runtime-native-machine', agent: { pluginId: 'happier.agent.claude', localId: 'claude' }, sourceRootKey: 'opaque-root', nativeSessionKey: 'opaque-native-session' };
        const observation = {
            observedAt: Date.parse('2026-07-01T10:00:00Z'), agentId: 'claude', modelId: 'A', scope: 'turn_delta', isCumulative: false,
            tokens: { input: 30, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
            cost: { reportedUsd: 0, estimatedUsd: 0.3, currency: 'USD', costSource: 'pricing_estimate' },
        };
        const runtime = await recordUsageEvent(account.id, UsageEventIngestRequestSchema.parse({
            ...observation, sessionId: session.id, source: 'runtime', externalKey: 'runtime-one',
            metadata: { accountingSubject: subject, usageAccounting: { inferenceId: 'opaque-inference-one', path: 'runtime', status: 'available' } },
        }));
        const replay = UsageEventIngestRequestSchema.parse({ ...observation, subject, source: 'claude-native', externalKey: 'native-one', accounting: { inferenceKey: 'opaque-inference-one', status: 'available' } });
        const native = await recordUsageEvent(account.id, replay);
        expect(runtime.ok && native.ok).toBe(true);
        const rows = await db.usageEvent.findMany({ where: { accountId: account.id } });
        expect(rows.map((row) => row.sessionId).sort()).toEqual([null, session.id].sort());
        const query = (filters: UsageAnalyticsQueryRequest['filters'] = {}) => querySettledUsage(account.id, UsageAnalyticsQueryRequestSchema.parse({ filters, granularity: 'day', includeSeries: true, breakdowns: ['session', 'model', 'machine', 'source'] }));
        for (const filters of [{}, { sessionIds: [session.id] }, { sources: ['runtime'] }, { modelIds: ['A'] }]) {
            const result = await query(filters);
            expect(result.totals.tokens.total).toBe(30);
            expect(result.totals.cost.estimatedUsd).toBeCloseTo(0.3);
            expect(result.series?.map((bucket) => bucket.tokens.total)).toEqual([30]);
            expect(result.breakdowns?.session?.map((entry) => [entry.key, entry.tokens.total])).toEqual([[session.id, 30]]);
        }
        expect((await query({ sources: ['claude-native'] })).totals.tokens.total).toBe(0);
        expect((await querySettledUsage(otherAccount.id, UsageAnalyticsQueryRequestSchema.parse({}))).totals.tokens.total).toBe(0);

        for (const extra of [
            { subject: { ...subject, sourceRootKey: 'other-root' }, modelId: 'A', total: 40, inference: 'opaque-inference-one' },
            { subject: { ...subject, machineId: 'runtime-native-other-machine' }, modelId: 'A', total: 50, inference: 'opaque-inference-one' },
            { subject, modelId: 'B', total: 20, inference: 'opaque-inference-two' },
        ]) {
            expect(await recordUsageEvent(account.id, UsageEventIngestRequestSchema.parse({
                ...observation, subject: extra.subject, source: 'claude-native', externalKey: extra.inference, modelId: extra.modelId,
                tokens: { ...observation.tokens, input: extra.total, total: extra.total }, cost: { ...observation.cost, estimatedUsd: extra.total / 100 },
                accounting: { inferenceKey: extra.inference, status: 'available' },
            }))).toMatchObject({ ok: true });
        }
        expect((await query()).totals.tokens.total).toBe(140);
        expect((await query({ sources: ['claude-native'] })).totals.tokens.total).toBe(110);
        expect((await query({ modelIds: ['A'] })).totals.tokens.total).toBe(120);
        expect((await query({ modelIds: ['B'] })).totals.tokens.total).toBe(20);
        expect((await query({ machineIds: ['runtime-native-machine'] })).totals.tokens.total).toBe(90);
        expect((await query({ machineIds: ['runtime-native-other-machine'] })).totals.tokens.total).toBe(50);
        expect((await query({ sessionIds: [session.id] })).totals.tokens.total).toBe(30);
        expect((await query({ sessionIds: [session.id], sources: ['claude-native'] })).totals.tokens.total).toBe(0);

        // A replay disagreement must remain visible even on Session/model/source
        // reads; filtering the evidence first would silently hide it.
        expect(await recordUsageEvent(account.id, UsageEventIngestRequestSchema.parse({ ...replay, modelId: 'B', tokens: { ...observation.tokens, input: 35, total: 35 } }))).toEqual(native);
        for (const filters of [{}, { sessionIds: [session.id] }, { sessionIds: [session.id], sources: ['runtime'], modelIds: ['A'] }]) {
            const result = await query(filters);
            expect(result.coverage?.reasons).toContain('ambiguous_overlap');
            expect(result.breakdowns?.session?.find((entry) => entry.key === session.id)?.tokens.total).toBe(30);
        }
    });

    it("does not rewrite or re-emit unchanged session legacy usage reports", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-usage-service-unchanged" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: "usage-service-unchanged",
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                seq: 0,
                pendingVersion: 0,
                pendingCount: 0,
                active: true,
            },
            select: { id: true },
        });

        const first = await recordLegacyUsageReport({
            accountId: account.id,
            key: "legacy-unchanged",
            sessionId: session.id,
            tokens: { total: 12, input: 7, output: 5 },
            cost: { total: 0.12 },
        });
        const duplicate = await recordLegacyUsageReport({
            accountId: account.id,
            key: "legacy-unchanged",
            sessionId: session.id,
            tokens: { total: 12, input: 7, output: 5 },
            cost: { total: 0.12 },
        });

        expect(first).toMatchObject({ ok: true, changed: true, usageEventId: expect.any(String) });
        expect(duplicate).toMatchObject({
            ok: true,
            changed: false,
            usageEventId: null,
            report: first.ok ? first.report : expect.anything(),
        });

        expect(await db.usageReport.count({ where: { accountId: account.id } })).toBe(1);
        expect(await db.usageEvent.count({ where: { accountId: account.id } })).toBe(1);
        expect(eventRouter.emitEphemeral).toHaveBeenCalledTimes(1);
        const wake = vi.mocked(eventRouter.emitEphemeral).mock.calls[0]?.[0];
        expect(EphemeralUpdateSchema.parse(wake?.payload)).toMatchObject({ type: 'usage', id: session.id });

        expect(await readMetricSamples("usage_report_writes_total")).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    labels: { scope: "session", result: "created" },
                    value: 1,
                }),
                expect.objectContaining({
                    labels: { scope: "session", result: "unchanged" },
                    value: 1,
                }),
            ]),
        );
    });

    it.each([false, true])('limits transferred legacy bridge metadata (retained string: %s)', async stringMetadata => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const report = { accountId: account.id, sessionId: null, key: 'known-bridge',
            tokens: { total: 12, input: 12 }, cost: { total: 0.12 } };
        const created = await recordLegacyUsageReport(report);
        if (!created.ok || !created.usageEventId) throw new Error('Expected the real initial bridge');
        if (stringMetadata) {
            const row = await db.usageEvent.findUniqueOrThrow({ where: { id: created.usageEventId } });
            await inTx(async tx => {
                const current = await tx.usageEvent.update({ where: { id: row.id }, data: { metadata: JSON.stringify(row.metadata) },
                    select: usageCountEventIdentitySelect });
                await noteUsageWritten(tx, account.id, [row, current]);
            });
        }
        await seedCountedUsageEvents({ data: Array.from({ length: 20 }, (_, index) => ({
            accountId: account.id, observedAt: new Date(index + 1), agentId: 'legacy',
            source: 'legacy_usage_report', scope: 'unknown', metadata: { legacyKey: `other-${index}` },
        })) });

        let metadataRows = 0;
        const originalTransaction = db.$transaction;
        db.$transaction = new Proxy(originalTransaction, { apply(target, receiver, [run, ...options]) {
            if (typeof run !== 'function') return Reflect.apply(target, receiver, [run, ...options]);
            return Reflect.apply(target, receiver, [(tx: Tx) => run(new Proxy(tx, { get(transaction, property, txReceiver) {
                if (property !== 'usageEvent') return Reflect.get(transaction, property, txReceiver);
                return new Proxy(transaction.usageEvent, { get(events, method, eventsReceiver) {
                    if (method !== 'findMany') return Reflect.get(events, method, eventsReceiver);
                    return async (args: Prisma.UsageEventFindManyArgs) => {
                        const rows = await events.findMany(args);
                        if (args.select?.metadata && args.where?.source === 'legacy_usage_report') metadataRows += rows.length;
                        return rows;
                    };
                } });
            } })), ...options]);
        } });
        try {
            await expect(recordLegacyUsageReport({ ...report, tokens: { total: 15, input: 15 } }))
                .resolves.toMatchObject({ ok: true, changed: true, usageEventId: expect.any(String) });
        } finally {
            db.$transaction = originalTransaction;
        }
        const query = UsageAnalyticsQueryRequestSchema.parse({ granularity: 'day' });
        expect((await querySettledUsage(account.id, query)).totals.tokens.total).toBe(15);
        expect(await db.usageEvent.count({ where: { accountId: account.id, source: 'legacy_usage_report' } })).toBe(22);
        expect(metadataRows).toBe(stringMetadata ? 1 : 0);
    });

    it("writes sessionless legacy usage reports into the append-only ledger", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-usage-service-sessionless" },
            select: { id: true },
        });

        const result = await recordLegacyUsageReport({
            accountId: account.id,
            key: "legacy-sessionless",
            sessionId: null,
            tokens: { total: 7, input: 4, output: 3 },
            cost: { total: 0.07 },
        });

        expect(result).toMatchObject({
            ok: true,
            usageEventId: expect.any(String),
        });

        const stored = await db.usageEvent.findMany({
            where: { accountId: account.id },
            select: {
                sessionId: true,
                source: true,
                agentId: true,
                totalTokens: true,
                inputTokens: true,
                outputTokens: true,
                reportedCostUsd: true,
            },
        });
        expect(stored).toEqual([
            {
                sessionId: null,
                source: "legacy_usage_report",
                agentId: "legacy",
                totalTokens: 7,
                inputTokens: 4,
                outputTokens: 3,
                reportedCostUsd: 0.07,
            },
        ]);
    });

    it("preserves legacy evidence while the canonical resolver removes native overlap", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-usage-service-native-dedup" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: "usage-service-native-dedup",
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                active: true,
            },
            select: { id: true },
        });
        await seedCountedUsageEvents({
            data: {
                accountId: account.id,
                sessionId: session.id,
                observedAt: new Date(),
                agentId: "codex",
                source: "codex_app_server",
                scope: "turn_delta",
                isCumulative: false,
                totalTokens: 9,
            },
        });

        const result = await recordLegacyUsageReport({
            accountId: account.id,
            key: "legacy-native-dedup",
            sessionId: session.id,
            tokens: { total: 9 },
            cost: { total: 0.09 },
        });

        expect(result).toMatchObject({ ok: true, changed: true, usageEventId: expect.any(String) });
        expect((await querySettledUsage(account.id, UsageAnalyticsQueryRequestSchema.parse({
            filters: { sessionIds: [session.id] },
        }))).totals.tokens.total).toBe(9);
        // Removing the native witness must not reveal a hole in retained evidence.
        await inTx(async tx => {
            const where = { accountId: account.id, source: "codex_app_server" };
            const removed = await tx.usageEvent.findMany({ where, select: usageCountEventIdentitySelect });
            await tx.usageEvent.deleteMany({ where });
            await noteUsageWritten(tx, account.id, removed);
        });
        expect((await querySettledUsage(account.id, UsageAnalyticsQueryRequestSchema.parse({
            filters: { sessionIds: [session.id] },
        }))).totals.tokens.total).toBe(9);
    });

    it("canonicalizes duplicate account-level legacy usage reports before writing the next delta", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-usage-service-account-dedup" },
            select: { id: true },
        });
        await seedCountedUsageReport({
            data: {
                accountId: account.id,
                sessionId: null,
                key: "legacy-account-total",
                data: { tokens: { total: 1, input: 1 }, cost: { total: 0.01 } },
            },
        });
        await seedCountedUsageReport({
            data: {
                accountId: account.id,
                sessionId: null,
                key: "legacy-account-total",
                data: { tokens: { total: 2, input: 2 }, cost: { total: 0.02 } },
            },
        });

        const retained = await querySettledUsage(account.id, UsageAnalyticsQueryRequestSchema.parse({ granularity: 'day' }));
        expect(retained.totals.tokens.total).toBe(2);
        expect(retained.costFacts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'reported', amountUsd: expect.closeTo(0.02) })]));

        const result = await recordLegacyUsageReport({
            accountId: account.id,
            key: "legacy-account-total",
            sessionId: null,
            tokens: { total: 7, input: 7 },
            cost: { total: 0.07 },
        });

        expect(result).toMatchObject({ ok: true, changed: true, usageEventId: expect.any(String) });
        await expect(db.usageReport.findMany({
            where: {
                accountId: account.id,
                sessionId: null,
                key: "legacy-account-total",
            },
            select: { sessionId: true, data: true },
        })).resolves.toEqual([
            {
                sessionId: null,
                data: { tokens: { total: 7, input: 7 }, cost: { total: 0.07 } },
            },
        ]);
        const events = await db.usageEvent.findMany({
            where: { accountId: account.id, source: "legacy_usage_report" },
            select: { sessionId: true, totalTokens: true, inputTokens: true, reportedCostUsd: true },
        });
        expect(events).toHaveLength(2);
        expect(events).toEqual(expect.arrayContaining([
            {
                sessionId: null,
                totalTokens: 2,
                inputTokens: 2,
                reportedCostUsd: 0.02,
            },
            {
                sessionId: null,
                totalTokens: 5,
                inputTokens: 5,
                reportedCostUsd: 0.05,
            },
        ]));
        const query = await querySettledUsage(account.id, UsageAnalyticsQueryRequestSchema.parse({ granularity: 'day' }));
        expect(query.totals.tokens.total).toBe(7);
        expect(query.costFacts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'reported', amountUsd: expect.closeTo(0.07) })]));
    });

    it("deduplicates append-only usage events by session, source, and external key", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-usage-service-dedupe" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: "usage-service-dedupe",
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                seq: 0,
                pendingVersion: 0,
                pendingCount: 0,
                active: true,
            },
            select: { id: true },
        });

        const first = await recordUsageEvent(account.id, {
            sessionId: session.id,
            observedAt: 1_714_000_000_000,
            agentId: "claude",
            backendMode: "remote",
            modelId: "claude-sonnet",
            projectKey: null,
            workspaceId: null,
            machineId: null,
            source: "claude_sdk",
            scope: "turn_delta",
            externalKey: "vendor-turn-1",
            turnId: "turn-1",
            isCumulative: false,
            tokens: { input: 8, output: 4, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
            cost: { reportedUsd: 0.11, estimatedUsd: 0, currency: "USD" },
            context: { usedTokens: 12, windowTokens: 200000 },
        });
        const second = await recordUsageEvent(account.id, {
            sessionId: session.id,
            observedAt: 1_714_000_001_000,
            agentId: "claude",
            backendMode: "remote",
            modelId: "claude-sonnet",
            projectKey: null,
            workspaceId: null,
            machineId: null,
            source: "claude_sdk",
            scope: "turn_delta",
            externalKey: "vendor-turn-1",
            turnId: "turn-1",
            isCumulative: false,
            tokens: { input: 8, output: 4, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
            cost: { reportedUsd: 0.11, estimatedUsd: 0, currency: "USD" },
            context: { usedTokens: 12, windowTokens: 200000 },
        });

        expect(first).toMatchObject({ ok: true });
        expect(second).toMatchObject({ ok: true });
        if (!first.ok || !second.ok) {
            throw new Error("Expected usage events to be accepted");
        }

        expect(second.event.id).toBe(first.event.id);
        expect(await db.usageEvent.count({ where: { accountId: account.id } })).toBe(1);
        expect(await db.usageEvent.findUnique({ where: { id: first.event.id }, select: { observedAt: true } })).toEqual({
            observedAt: new Date(1_714_000_000_000),
        });
    });

    it("persists a bounded stable idempotency key for external-keyed usage events", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-usage-service-idempotency-key" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: "usage-service-idempotency-key",
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                seq: 0,
                pendingVersion: 0,
                pendingCount: 0,
                active: true,
            },
            select: { id: true },
        });

        const externalKey = `vendor-turn-2-${"x".repeat(512)}`;
        const result = await recordUsageEvent(account.id, {
            sessionId: session.id,
            observedAt: 1_714_000_010_000,
            agentId: "codex",
            backendMode: "appServer",
            modelId: "gpt-5-codex",
            projectKey: null,
            workspaceId: null,
            machineId: null,
            source: "token_count",
            scope: "session_cumulative",
            externalKey,
            turnId: "turn-2",
            isCumulative: true,
            tokens: { input: 10, output: 5, reasoning: 1, cacheRead: 0, cacheWrite: 0, total: 16 },
            cost: { reportedUsd: 0.11, estimatedUsd: 0.09, currency: "USD" },
            context: { usedTokens: 16, windowTokens: 200000 },
        });

        expect(result).toMatchObject({ ok: true });

        const rows = await db.$queryRaw<Array<{ idempotencyKey: string | null }>>`
            SELECT "idempotencyKey"
            FROM "UsageEvent"
            WHERE "accountId" = ${account.id}
              AND "sessionId" = ${session.id}
              AND "source" = ${"token_count"}
              AND "externalKey" = ${externalKey}
        `;

        expect(rows).toHaveLength(1);
        expect(rows[0]?.idempotencyKey).toBeTruthy();
        expect(rows[0]?.idempotencyKey?.length ?? 0).toBeLessThanOrEqual(191);
        expect(rows[0]?.idempotencyKey).not.toContain(externalKey);
    });

    it.each(['keyed', 'unkeyed'] as const)("notes a %s personal turn without Team credential counter work", async key => {
        const account = await db.account.create({
            data: { publicKey: "pk-usage-service-personal-turn-delta-cost" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: "usage-service-personal-turn-delta-cost",
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                seq: 0,
                pendingVersion: 0,
                pendingCount: 0,
                active: true,
            },
            select: { id: true },
        });

        const actions: string[] = [];
        const { observePrismaRequests } = await import("@/testkit/observeSqliteRequests");
        const stop = observePrismaRequests(db, {
            before(request) {
                if (request.model === "UsageEvent") actions.push(request.action);
            },
        });
        try {
            const created = await recordUsageEvent(account.id, {
                sessionId: session.id,
                observedAt: 1_714_000_021_000,
                agentId: "claude",
                backendMode: "remote",
                modelId: "claude-sonnet",
                projectKey: null,
                workspaceId: null,
                machineId: null,
                source: "claude_sdk",
                scope: "turn_delta",
                ...(key === "keyed" && { externalKey: "vendor-turn-cost-check" }),
                turnId: null,
                isCumulative: false,
                tokens: { input: 8, output: 4, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
                cost: { reportedUsd: 0.11, estimatedUsd: 0, currency: "USD" },
                context: { usedTokens: 12, windowTokens: 200000 },
            });
            expect(created).toMatchObject({ ok: true });
        } finally {
            stop();
        }
        expect(actions).not.toContain("groupBy");
        expect(actions).not.toContain("upsert");
        expect(actions).toEqual(key === "keyed" ? ["findUnique", "createOne"] : ["createOne"]);
        expect(await db.usageCountedConversation.findFirst({ where: { accountId: account.id } }))
            .toMatchObject({ written: 1, counted: 0 });
        const query = UsageAnalyticsQueryRequestSchema.parse({ filters: { sessionIds: [session.id] } });
        expect((await querySettledUsage(account.id, query)).totals.tokens.total).toBe(12);
    });

    it("persists invoice, billing context, and cost source on usage events", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-usage-service-cost-metadata" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: "usage-service-cost-metadata",
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                seq: 0,
                pendingVersion: 0,
                pendingCount: 0,
                active: true,
            },
            select: { id: true },
        });

        const result = await recordUsageEvent(account.id, {
            sessionId: session.id,
            observedAt: 1_714_000_000_000,
            agentId: "claude",
            backendMode: "remote",
            modelId: "claude-sonnet",
            projectKey: null,
            workspaceId: null,
            machineId: null,
            source: "claude-sdk-result",
            scope: "session_final",
            externalKey: "sdk-result-1",
            turnId: null,
            isCumulative: true,
            tokens: { input: 8, output: 4, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
            cost: {
                reportedUsd: 0.11,
                estimatedUsd: 0.09,
                invoiceUsd: 0.08,
                billingContext: "api_usage",
                costSource: "provider_reported",
                currency: "USD",
            },
            context: { usedTokens: 12, windowTokens: 200000 },
        });

        expect(result).toMatchObject({ ok: true });

        const stored = await db.usageEvent.findFirst({
            where: {
                accountId: account.id,
                sessionId: session.id,
                source: "claude-sdk-result",
                externalKey: "sdk-result-1",
            },
            select: {
                reportedCostUsd: true,
                estimatedCostUsd: true,
                invoiceCostUsd: true,
                billingContext: true,
                costSource: true,
            },
        });

        expect(stored).toEqual({
            reportedCostUsd: 0.11,
            estimatedCostUsd: 0.09,
            invoiceCostUsd: 0.08,
            billingContext: "api_usage",
            costSource: "provider_reported",
        });
    });
});
