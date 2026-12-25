import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { readUsageOldestAccountingObservation } from '@happier-dev/protocol/usage/projectUsageQueryDelivery';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { createUsageEventRetentionRule } from '@/app/retention/rules/usageEventRetentionRule';
import { admitTeamCredentialUsageInTx } from '@/app/teams/credentials/teamCredentialUsageAdmission';
import { loadUsageAccountingRowsForQuery } from './loadUsageAccountingRowsForQuery';
import { usageEventSelect, usageReportSelect } from './loadUsageEventsForQuery';
import { legacyUsageReportAgentId } from '../legacyUsageReportSchema';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';
import { recordLegacyUsageReport, recordNativeUsageEventBatch } from '../usageWriteService';
import { captureUsageAnalyticsBatch, projectUsageAnalyticsBatch } from './readUsageAnalyticsBatch';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Usage accounting result materialization on PostgreSQL', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL)
            throw new Error('Requires the disposable PostgreSQL DB-contract owner');
        initDbPostgres();
        await db.$connect();
    });
    afterAll(shutdownDbClient);

    it('retains historical session, native, producer and report closure across overlapping windows and exact boundaries', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sessionIds = Array.from({ length: 4 }, () => randomUUID());
        const prefix = randomUUID();
        try {
            await db.session.createMany({ data: sessionIds.map(id => ({ id, accountId: account.id, tag: id, metadata: '{}' })) });
            const native = { accountingSubject: { sourceRootKey: 'root', nativeSessionKey: 'native' } };
            const producer = { usageAccounting: { nativeSessionId: 'producer-one' } };
            const events = [
                { externalKey: 'start', observedAt: 100, sessionId: sessionIds[0] },
                { externalKey: 'session-history', observedAt: 50, sessionId: sessionIds[0] },
                { externalKey: 'session-gap', observedAt: 250, sessionId: sessionIds[0] },
                { externalKey: 'wrong-agent', observedAt: 50, sessionId: sessionIds[0], agentId: 'claude' },
                { externalKey: 'native-window', observedAt: 150, metadata: native, machineId: 'first' },
                { externalKey: 'native-history', observedAt: 50, metadata: JSON.stringify(native), machineId: 'other', agentId: 'claude' },
                { externalKey: 'producer-window', observedAt: 160, metadata: producer },
                { externalKey: 'producer-history', observedAt: 50, metadata: JSON.stringify({ usageAccounting: { nativeSessionId: 'producer_one' } }) },
                { externalKey: 'producer-wrong-agent', observedAt: 50, metadata: producer, agentId: 'claude' },
                { externalKey: 'report-history', observedAt: 50, sessionId: sessionIds[1], agentId: legacyUsageReportAgentId },
                { externalKey: 'outside-report-history', observedAt: 50, sessionId: sessionIds[2], agentId: legacyUsageReportAgentId },
                { externalKey: 'first-end', observedAt: 200 },
                { externalKey: 'second-start', observedAt: 300 },
                { externalKey: 'last-end', observedAt: 400 },
                { externalKey: 'unrelated-history', observedAt: 50, metadata: '{malformed' },
            ];
            await db.usageEvent.createMany({ data: events.map(event => ({
                ...event, id: `${prefix}-${event.externalKey}`, accountId: account.id, observedAt: new Date(event.observedAt),
                agentId: event.agentId ?? 'codex', source: 'runtime', scope: 'turn_delta', totalTokens: 9,
            })) });
            await db.usageReport.createMany({ data: [
                { accountId: account.id, sessionId: sessionIds[1], key: 'inside', data: { tokens: { total: 0 }, cost: { total: 0 } }, updatedAt: new Date(120) },
                { accountId: account.id, sessionId: sessionIds[2], key: 'gap', data: { tokens: { total: 0 }, cost: { total: 0 } }, updatedAt: new Date(250) },
            ] });
            const queries = [
                { dateRange: { startMs: 100, endMs: 200 }, filters: { machineIds: ['first'] } },
                { dateRange: { startMs: 140, endMs: 180 }, filters: { machineIds: ['other'] } },
                { dateRange: { startMs: 300, endMs: 400 } },
            ].map(query => UsageAnalyticsQueryRequestSchema.parse(query));
            const rows = await inReadSnapshot(tx => loadUsageAccountingRowsForQuery(tx, account.id, queries));
            expect(rows.filter(row => row.captureKind === 'body').map(row => row.id.slice(prefix.length + 1)).sort()).toEqual([
                'native-history', 'native-window', 'producer-history', 'producer-window', 'report-history',
                'second-start', 'session-gap', 'session-history', 'start',
            ]);
            expect(rows.filter(row => row.captureKind === 'report').map(row => row.reportKey)).toEqual(['gap', 'inside']);
            expect(rows.some(row => row.id === `${prefix}-last-end`)).toBe(false);
        } finally {
            await db.usageReport.deleteMany({ where: { accountId: account.id } });
            await db.session.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('transfers one accounting payload and native timestamps per row without losing bodies or ordered reports', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const prefix = randomUUID();
        try {
            const metadata = { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true },
                opaque: { unicode: '日本語', escaped: '"\\\n', number: 1.23456789012345 } };
            const event = await db.usageEvent.create({ data: {
                accountId: account.id, observedAt: new Date(150), createdAt: new Date(151),
                agentId: 'codex', modelId: 'model', backendMode: 'native', projectKey: 'project',
                workspaceId: 'workspace', machineId: 'machine', source: 'runtime', scope: 'turn_delta',
                turnId: 'turn', externalKey: 'external', metadata, requestCount: 2,
                inputTokens: 7, outputTokens: 3, reasoningTokens: 1, cacheReadTokens: 2,
                cacheWriteTokens: 4, totalTokens: 17, reportedCostUsd: 0.000000123456789,
                estimatedCostUsd: 1.23456789012345, invoiceCostUsd: 2.34,
                billingContext: 'subscription', costSource: 'provider', currency: 'EUR',
                costBreakdown: '{"opaque":true}', contextUsedTokens: 19, contextWindowTokens: 200,
            }, select: usageEventSelect });
            const malformed = await db.usageEvent.create({ data: { accountId: account.id,
                observedAt: new Date(160), agentId: 'codex', source: 'runtime', scope: 'turn_delta', metadata: '{malformed' } });
            const historical = await db.usageEvent.create({ data: { accountId: account.id,
                observedAt: new Date(50), agentId: 'codex', source: 'historical', scope: 'turn_delta', totalTokens: 99 } });
            const reports = await Promise.all(['a', 'b'].map(suffix => db.usageReport.create({ data: {
                id: `${prefix}-${suffix}`, accountId: account.id, key: `report-${suffix}`,
                data: { tokens: { total: 4 }, cost: { total: 0.1 }, opaque: ['日本語', null] },
                createdAt: new Date(140), updatedAt: new Date(170),
            } })));
            let nativeCells = 0;
            const packedCells: Array<[unknown, number]> = [];
            let statements = 0;
            const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 } });
            const rows = await inReadSnapshot(tx => loadUsageAccountingRowsForQuery(new Proxy(tx, {
                get(target, property, receiver) {
                    if (property !== '$queryRaw') return Reflect.get(target, property, receiver);
                    // Observe the real database result; the production decoder stays real.
                    return async (...args: unknown[]) => {
                        const rows: unknown = await Reflect.apply(target.$queryRaw, target, args);
                        statements++;
                        if (!Array.isArray(rows)) throw new Error('Expected a database row set');
                        for (const row of rows) {
                            nativeCells += Object.keys(row).length;
                            const payload: unknown[] = JSON.parse(Reflect.get(row, 'payload'));
                            packedCells.push([payload[0], payload.length]);
                        }
                        return rows;
                    };
                },
            }) as Tx, account.id, [request]));
            const captured = rows.find(row => row.id === event.id);
            expect(captured).toEqual({ ...event, metadata, captureKind: 'body' });
            expect(rows.find(row => row.id === malformed.id)).toMatchObject({ captureKind: 'body', metadata: '{malformed' });
            expect(rows.some(row => row.id === historical.id)).toBe(false);
            expect(rows.filter(row => row.captureKind === 'report').map(row => ({ id: row.id,
                createdAt: row.createdAt, updatedAt: row.reportUpdatedAt, key: row.reportKey, data: row.reportData })))
                .toEqual(reports.reverse().map(row => ({ id: row.id, createdAt: row.createdAt,
                    updatedAt: row.updatedAt, key: row.key, data: row.data })));
            const bodyCells = Object.keys(usageEventSelect).length - 1;
            const reportCells = Object.keys(usageReportSelect).length - 1;
            expect(packedCells).toEqual([
                ['body', bodyCells], ['body', bodyCells],
                ['report', reportCells], ['report', reportCells],
            ]);
            expect(statements, 'one statement retains the coherent event/report snapshot').toBe(1);
            // Three timestamp columns preserve native Date/null decoding. All accounting
            // fields share one text payload instead of native engine cells per field.
            expect(nativeCells, 'native result allocations scale with payloads, not accounting field count')
                .toBe(rows.length * (3 + 1));
            const all = await inReadSnapshot(tx => loadUsageAccountingRowsForQuery(tx, account.id,
                [UsageAnalyticsQueryRequestSchema.parse({})]));
            expect(all.find(row => row.id === historical.id)).toMatchObject({ captureKind: 'body', totalTokens: 99 });
        } finally {
            await db.usageReport.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('keeps keyed native completion while excluding history from unrelated native subjects', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const machineId = randomUUID();
        try {
            await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: '{}' } });
            const thread = (nativeSessionKey: string) => ({
                kind: 'native' as const, machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
                sourceRootKey: 'fixture-root', nativeSessionKey,
            });
            const event = (index: number, asOfMs: number, current = false) => ({
                subject: thread(current ? 'today-thread' : 'historical-thread'),
                accounting: { status: 'available', historyComplete: true, asOfMs,
                    inferenceKey: index.toString(16).padStart(64, '0'),
                    nativeSessionKey: (current ? '1' : '2').repeat(64),
                    responseKey: (index + 100).toString(16).padStart(64, '0') },
                observedAt: current ? 140 : 10 + index,
                agentId: 'codex', source: 'codex-native', scope: 'turn_delta', isCumulative: false,
                externalKey: `history-${index}`, tokens: { input: 7, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 7 },
                cost: { reportedUsd: 0, estimatedUsd: null, currency: 'USD' },
            } satisfies Parameters<typeof recordNativeUsageEventBatch>[1][number]);
            const historicalCount = 64;
            const observations = [...Array.from({ length: historicalCount }, (_, index) => event(index, 20 + index)), event(64, 145, true)];
            const coverage = { machineId, agent: thread('today-thread').agent, sourceRootKey: 'fixture-root' };
            expect(await recordNativeUsageEventBatch(account.id, observations, () => false, observations.length, { ...coverage, sequence: 1, status: 'partial' }))
                .toMatchObject({ acknowledgedCount: historicalCount + 1 });
            await recordNativeUsageEventBatch(account.id, [], () => false, 0, { ...coverage, sequence: 2, status: 'complete' });
            await db.usageEvent.create({ data: {
                accountId: account.id, machineId, observedAt: new Date(90), agentId: 'codex',
                source: 'codex-native', scope: 'turn_delta', totalTokens: 7,
                metadata: { accountingSubject: thread('malformed-thread'), usageAccounting: {
                    path: 'native', status: 'available', historyComplete: true, asOfMs: 95,
                    inferenceId: 'a'.repeat(64), responseKey: 'invalid-hex',
                } },
            } });
            const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 } });

            const read = async () => {
                const snapshot = await captureUsageAnalyticsBatch(account.id, [request]);
                const bodies = [...snapshot.snapshots.values()][0]?.rows.length;
                const batch = await projectUsageAnalyticsBatch(snapshot, [request], false);
                const result = batch.results[0];
                if (!result || !('value' in result)) throw new Error('Expected the Today query to settle');
                return { bodies, total: result.value.totals.tokens.total, coverage: result.value.coverage };
            };

            const initial = await read();
            expect(initial.total).toBe(7);
            expect(initial.bodies).toBe(1);
            const native = { source: 'codex-native', path: 'native', status: 'available', historyComplete: true, eventCount: 1, asOfMs: 145 };
            expect(initial.coverage?.sources).toEqual([expect.objectContaining(native)]);
            expect(initial.coverage?.reasons).not.toContain('unknown_source');

            const advanced = { ...event(historicalCount + 1, 180), observedAt: 85 };
            expect(await recordNativeUsageEventBatch(account.id, [advanced], () => false, 1, { ...coverage, sequence: 3, status: 'partial' }))
                .toMatchObject({ acknowledgedCount: 1 });
            await recordNativeUsageEventBatch(account.id, [], () => false, 0, { ...coverage, sequence: 4, status: 'complete' });
            expect(await read()).toEqual(initial);
        } finally {
            await db.machine.delete({ where: { id: machineId } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('uses the first actual equal-time witness for bounded source coverage', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        try {
            const session = await db.session.create({ data: { accountId: account.id, tag: 'coverage-witness-tie', metadata: '{}' } });
            const event = (id: string, source: string, time: number) => ({
                id: `${session.id}-${id}`, source, accountId: account.id, sessionId: session.id, agentId: 'codex',
                observedAt: new Date(time), createdAt: new Date(time), scope: 'turn_delta', totalTokens: 1,
                metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true, asOfMs: 155 } },
            });
            await db.usageEvent.createMany({ data: [event('c', 'other', 150), event('b', 'preferred', 150), event('a', 'other', 160),
                { ...event('d', 'unrelated', 50), sessionId: null }] });
            const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs: 100, endMs: 200 } });
            const capture = await captureUsageAnalyticsBatch(account.id, [request]);
            const { results: [result] } = await projectUsageAnalyticsBatch(capture, [request], false);
            if (!result || !('value' in result)) throw new Error('Expected bounded source coverage');
            expect(result.value.coverage?.sources.map(({ source, eventCount }) => ({ source, eventCount }))).toEqual([
                { source: 'preferred', eventCount: 1 }, { source: 'other', eventCount: 2 },
            ]);
            expect(readUsageOldestAccountingObservation(result.value)).toEqual({ source: 'preferred', asOfMs: 155 });
        } finally {
            await db.session.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('reports the same totals, breakdowns and coverage for mixed bounded Today capture', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const machineIds = [randomUUID(), randomUUID()];
        const sessionId = randomUUID();
        const hour = 3_600_000;
        const today = Date.now() - 2 * hour;
        const team = await db.team.create({ data: { name: 'Mixed capture' } });
        try {
            await db.machine.createMany({ data: machineIds.map(id => ({ id, accountId: account.id, metadata: '{}' })) });
            await db.session.create({ data: { id: sessionId, accountId: account.id, tag: sessionId, metadata: '{}' } });
            // Settle retention before writing the historical bodies that the mixed queries still need.
            const retainedSubject = {
                kind: 'native' as const, machineId: machineIds[0]!, sourceRootKey: 'retained-root',
                nativeSessionKey: 'a'.repeat(64), agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            };
            const retainedEvents = [3, 26].map(offset => ({
                subject: retainedSubject, observedAt: today + offset * hour, agentId: 'codex', source: 'codex-native',
                scope: 'turn_delta' as const, isCumulative: false as const, externalKey: `retained-${offset}`,
                accounting: { nativeSessionKey: retainedSubject.nativeSessionKey, status: 'available' as const },
                tokens: { input: 11, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 11 },
                cost: { reportedUsd: 0.1, estimatedUsd: null, currency: 'USD' as const },
            }));
            await expect(recordNativeUsageEventBatch(account.id, retainedEvents, () => false, retainedEvents.length))
                .resolves.toEqual({ acknowledgedCount: retainedEvents.length });
            const retentionPolicy = readRetentionPolicyFromEnv({});
            await createUsageEventRetentionRule().run({
                policy: { ...retentionPolicy, enabled: true,
                    domains: { ...retentionPolicy.domains, usageEvents: { mode: 'delete_older_than', days: 1 } } },
                now: new Date(today + 51 * hour), batchSize: retainedEvents.length,
                maxDeletesPerRulePerRun: retainedEvents.length, dryRun: false,
            });
            const retention = await db.usageEvent.findFirstOrThrow({ where: {
                accountId: account.id, observedAt: new Date(today + 26 * hour), scope: usageRetentionBoundaryScope,
            } });
            for (const [group, machineId] of machineIds.entries()) {
                const agentId = group === 0 ? 'codex' : 'claude';
                const modelId = group === 0 ? 'gpt-5.4' : 'claude-sonnet-4-5';
                const source = `${agentId}-native`;
                const sourceRootKey = `fixture-root-${group}`;
                const agent = { pluginId: `happier.agent.${agentId}`, localId: agentId };
                const events = Array.from({ length: 32 }, (_, index) => {
                    // One old-only thread should stay out of coverage. A second crosses the window and needs its older bodies.
                    const nativeSessionKey = (index < 16 ? group + 1 : group + 3).toString(16).repeat(64);
                    const observedAt = today + (index < 24 ? index - 48 : index - 23) * hour + group;
                    return {
                        subject: { kind: 'native', machineId, agent, sourceRootKey, nativeSessionKey },
                        accounting: { nativeSessionKey, inferenceKey: (1 + index).toString(16).padStart(64, '0'),
                            responseKey: (40 + index).toString(16).padStart(64, '0'), asOfMs: observedAt + 17,
                            status: 'available', historyComplete: true },
                        observedAt, agentId, modelId, projectKey: `fixture-project-${group}`,
                        source, scope: 'turn_delta', isCumulative: false, externalKey: `${group}-${index}`,
                        tokens: { input: 20 + group, output: 4, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 24 + group },
                        cost: { reportedUsd: 0.02 + group * 0.01, estimatedUsd: null, currency: 'USD' },
                    } satisfies Parameters<typeof recordNativeUsageEventBatch>[1][number];
                });
                const sourceCoverage = { machineId, agent, sourceRootKey };
                expect(await recordNativeUsageEventBatch(account.id, events, () => false, events.length,
                    { ...sourceCoverage, sequence: 1, status: 'partial' })).toMatchObject({ acknowledgedCount: events.length });
                if (group === 0) {
                    await recordNativeUsageEventBatch(account.id, [], () => false, 0,
                        { ...sourceCoverage, sequence: 2, status: 'complete' });
                }
            }
            const legacy = await recordLegacyUsageReport({ accountId: account.id, sessionId, key: 'retained-report',
                tokens: { total: 4 }, cost: { total: 0.1 } });
            if (!legacy.ok || !legacy.usageEventId) throw new Error('Expected the legacy report bridge to write a delta');
            const resource = await db.teamCredentialResource.create({ data: {
                teamId: team.id, custodianAccountId: account.id, displayName: 'Mixed capture resource', sourceBindingJson: '{}',
                disclosureCeiling: 'brokered_only', sessionUsePolicy: 'team_context_required', allMembersDeliveryMode: 'brokered',
            } });
            const admission = await inTx(tx => admitTeamCredentialUsageInTx(tx, {
                storageAccountId: account.id, sessionId, turnId: 'team-turn', observedAt: new Date(today + hour),
                requestId: randomUUID(), modelId: 'gpt-5.4', usageRoute: 'agent_runtime_session_turn',
                authority: { kind: 'teamCredentialAdmission', requestingAccountId: account.id, resourceId: resource.id,
                    externalApiKeyId: null, sourceCredentialId: null, workerMachineId: null, brokerMachineId: 'broker',
                    deliveryMode: 'brokered', executionRunId: null },
            }));
            if (!admission.ok) throw new Error('Expected the Team credential request to be admitted');
            const malformed = await db.usageEvent.create({ data: { accountId: account.id, observedAt: new Date(today - 2 * hour),
                    agentId: 'codex', source: 'codex-native', scope: 'turn_delta', totalTokens: 250,
                    metadata: { usageAccounting: { path: 'native', status: 'available', historyComplete: true,
                        responseKey: 'invalid-hex' } } } });
            const queries = [
                { dateRange: { startMs: today, endMs: today + 24 * hour } },
                { dateRange: { startMs: today + hour, endMs: today + 6 * hour }, filters: { modelIds: ['gpt-5.4'] } },
                { dateRange: { startMs: today + 3 * hour, endMs: today + 24 * hour }, filters: { machineIds: [machineIds[1]] } },
            ].map(query => UsageAnalyticsQueryRequestSchema.parse({ ...query, breakdowns: ['model', 'source'] }));
            const capture = await captureUsageAnalyticsBatch(account.id, queries);
            const snapshot = [...capture.snapshots.values()][0];
            const ids = [...(snapshot?.rows ?? []), ...(snapshot?.rawEvidenceRows ?? [])].map(row => row.id);
            expect(ids).toEqual(expect.arrayContaining([retention.id, legacy.usageEventId]));
            expect(ids).not.toContain(malformed.id);
            expect(ids).not.toContain(admission.usageEventId);
            const batch = await projectUsageAnalyticsBatch(capture, queries, false);
            const values = batch.results.map(result => {
                if (!('value' in result) || !result.value.coverage) throw new Error('Expected bounded totals and coverage');
                return { ...result.value, coverage: result.value.coverage };
            });
            expect(values.map(value => value.totals.tokens.total)).toEqual([396, 120, 150]);
            expect(values[0]?.coverage.reasons).toContain('incomplete_history');
            expect(values[0]?.coverage.reasons).not.toContain('unknown_source');
            expect(values[0]?.coverage.sources).toEqual([
                expect.objectContaining({ source: 'codex-native', historyComplete: true, eventCount: 16 }),
                expect.objectContaining({ source: 'claude-native', historyComplete: false, eventCount: 16 }),
                expect.objectContaining({ source: 'legacy_usage_report', eventCount: 1 }),
            ]);
            const totalsBy = (dimension: 'model' | 'source') => values.map(value =>
                Object.fromEntries((value.breakdowns?.[dimension] ?? []).map(row => [row.key, row.tokens.total])));
            expect(totalsBy('source')).toEqual([
                { 'codex-native': 192, 'claude-native': 200, legacy_usage_report: 4 },
                { 'codex-native': 120 },
                { 'claude-native': 150 },
            ]);
            expect(totalsBy('model')).toEqual([
                { 'gpt-5.4': 192, 'claude-sonnet-4-5': 200, unknown: 4 },
                { 'gpt-5.4': 120 },
                { 'claude-sonnet-4-5': 150 },
            ]);
        } finally {
            await db.usageEvent.deleteMany({ where: { accountId: account.id } });
            await db.teamCredentialResource.deleteMany({ where: { teamId: team.id } });
            await db.team.delete({ where: { id: team.id } });
            await db.usageReport.deleteMany({ where: { accountId: account.id } });
            await db.session.deleteMany({ where: { accountId: account.id } });
            await db.machine.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('scopes sessionIds-only queries to the requested sessions plus unkeyed native overlap without scanning unrelated sessions', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const targetSessionId = randomUUID();
        const otherSessionIds = Array.from({ length: 12 }, () => randomUUID());
        try {
            await db.session.createMany({
                data: [targetSessionId, ...otherSessionIds].map(id => ({ id, accountId: account.id, tag: id, metadata: '{}' })),
            });
            const sharedNative = { accountingSubject: { sourceRootKey: 'root-target', nativeSessionKey: 'native-target' } };
            await db.usageEvent.createMany({
                data: [
                    { accountId: account.id, sessionId: targetSessionId, observedAt: new Date(100), agentId: 'claude', source: 'runtime', scope: 'turn_delta', totalTokens: 11, metadata: sharedNative },
                    { accountId: account.id, sessionId: null, observedAt: new Date(90), agentId: 'claude', source: 'native', scope: 'turn_delta', totalTokens: 11, metadata: sharedNative },
                    ...otherSessionIds.flatMap((sid, idx) => Array.from({ length: 10 }, (_, j) => ({
                        accountId: account.id, sessionId: sid, observedAt: new Date(100 + idx * 10 + j),
                        agentId: 'claude', source: 'runtime', scope: 'turn_delta', totalTokens: 5,
                    }))),
                ],
            });
            const request = UsageAnalyticsQueryRequestSchema.parse({ filters: { sessionIds: [targetSessionId] } });
            const rows = await inReadSnapshot(tx => loadUsageAccountingRowsForQuery(tx, account.id, [request]));
            const bodies = rows.filter(row => row.captureKind === 'body');
            expect(bodies).toHaveLength(2);
            expect(bodies.map(row => row.sessionId).sort()).toEqual([targetSessionId, null].sort());
        } finally {
            await db.session.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });
});
