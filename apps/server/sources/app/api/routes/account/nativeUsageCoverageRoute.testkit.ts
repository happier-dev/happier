import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
    UsageAnalyticsQueryResponseSchema,
    UsageNativeEventIngestBatchResponseSchema,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { UsageNativeImportCoverageResultSchema } from '@happier-dev/protocol/usage/usageNativeImportCoverage';
import { inTx } from '@/storage/inTx';
import { revokeMachineInTx } from '@/app/machines/machineMutations';
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { readUsageStreak } from '@happier-dev/protocol/usage/usageActivitySummary';
import { evaluateUsageCoach } from '@happier-dev/protocol/usage/coach/evaluateUsageCoach';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { noteUsageWritten } from '@/app/usage/counted/noteUsageWritten';
import { settleUsageCount } from '@/app/usage/counted/usageCount';
import { finishUsageCountDiscovery } from '@/app/usage/counted/usageCount.testkit';
import { usageCountEventIdentitySelect } from '@/app/usage/counted/usageCountedSubject';
import { db } from '@/storage/db';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerAccountUsageRoutes } from './registerAccountUsageRoutes';

export function registerNativeUsageCoverageRouteTests() {
    const day = Date.UTC(2026, 11, 1);
    const nextDay = day + 86_400_000;

    const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
    const sourceRootKey = 'coverage-fixture-ø-"\\-📁';
    type Fact = { sequence: number; status: 'partial' | 'complete'; sourceRootKey?: string };

    async function withSource(run: (fixture: {
        send(events: readonly ReturnType<typeof event>[], coverage?: Fact, eventRoot?: string): Promise<ReturnType<typeof UsageNativeEventIngestBatchResponseSchema.parse>>;
        readImportCoverage(): Promise<ReturnType<typeof UsageNativeImportCoverageResultSchema.parse>>;
        machineId: string;
        revoke(): Promise<void>;
        accountId: string;
        read(sessionIds?: string[]): Promise<ReturnType<typeof UsageAnalyticsQueryResponseSchema.parse>>;
        removeRange(startMs: number, endMs: number): Promise<number>;
    }) => Promise<void>) {
        await finishUsageCountDiscovery();
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machineId = randomUUID();
        try {
            await db.machine.create({ data: {
                id: machineId,
                accountId: account.id,
                metadata: encodePlainMachineStoredContent({ host: 'coverage fixture' }),
                dataEncryptionKey: Uint8Array.from(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            } });
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                const post = (url: string, payload: object) => app.inject({ method: 'POST', url,
                    headers: { 'x-test-user-id': account.id }, payload });
                await run({
                    accountId: account.id,
                    machineId,
                    async readImportCoverage() {
                        const reply = await post('/v2/usage/sources/import-coverage', { machines: [machineId] });
                        expect(reply.statusCode, reply.body).toBe(200);
                        return UsageNativeImportCoverageResultSchema.parse(reply.json());
                    },
                    async send(events, coverage, eventRoot = sourceRootKey) {
                        const reply = await post('/v2/usage-events/batch', { events: events.map(row => ({
                            ...row, subject: { kind: 'native', machineId, agent, sourceRootKey: eventRoot,
                                nativeSessionKey: eventRoot === sourceRootKey ? 'fixture-thread' : `fixture-thread-${eventRoot}` },
                        })), ...(coverage ? { sourceCoverage: { machineId, agent, sourceRootKey, ...coverage } } : {}) });
                        expect(reply.statusCode, reply.body).toBe(200);
                        return UsageNativeEventIngestBatchResponseSchema.parse(reply.json());
                    },
                    async revoke() {
                        expect(await inTx(tx => revokeMachineInTx(tx, { accountId: account.id, machineId }))).toMatchObject({ ok: true });
                    },
                    async read(sessionIds) {
                        await settleUsageCount(account.id);
                        const reply = await post('/v2/usage/query', { dateRange: { startMs: day, endMs: nextDay - 1 },
                            granularity: 'day', includeSeries: true, includeInsights: true, ...(sessionIds ? { filters: { sessionIds } } : {}) });
                        expect(reply.statusCode, reply.body).toBe(200);
                        return UsageAnalyticsQueryResponseSchema.parse(reply.json());
                    },
                    async removeRange(startMs, endMs) {
                        const reply = await post('/v2/usage-events/delete-native-history', {
                            machineId, sourceRootKey, dateRange: { startMs, endMs },
                        });
                        expect(reply.statusCode, reply.body).toBe(200);
                        return reply.json().deletedEventCount;
                    },
                });
            });
        } finally {
            await db.machine.deleteMany({ where: { id: machineId, accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    }

    function event(externalKey: string, observedAt: number, asOfMs: number, historyComplete: boolean, count = 10) {
        return {
            externalKey, observedAt, agentId: 'codex', modelId: 'gpt-5.4', source: 'codex-native', scope: 'turn_delta', isCumulative: false,
            tokens: { input: count, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: count },
            cost: { reportedUsd: 1, estimatedUsd: null, currency: 'USD' },
            accounting: { status: historyComplete ? 'available' : 'partial', historyComplete, asOfMs },
        };
    }

    it('reports the original times of summed observations and the most recent receipt across batches', async () => {
        await withSource(async ({ accountId, machineId, send, readImportCoverage }) => {
            const oldest = day + 60_001;
            const newest = day + 120_002;
            const reply = (key: string, at: number, count = 10) => {
                const observation = event(key, at, at, false, count);
                return { ...observation, accounting: { ...observation.accounting, nativeSessionKey: 'a'.repeat(64), inferenceKey: randomUUID() } };
            };
            const total = { ...reply('running-total', newest, 40), scope: 'session_cumulative', isCumulative: true };
            const raw = { ...event('single', day + 90_003, day + 90_003, false), turnId: 'native-single' };
            expect(await send([reply('early', oldest), reply('next', oldest + 1), total, reply('same-time', newest), raw]))
                .toEqual({ acknowledgedCount: 5 });
            const rows = await db.usageEvent.findMany({ where: { accountId } });
            expect(rows).toHaveLength(4);
            const shifted = rows.find(row => row.observedAt.getTime() === newest + 1);
            expect(shifted).toBeDefined();
            // Move fixture receipts apart without waiting for the clock. A later update to a raw row isn't an import receipt.
            await db.usageEvent.updateMany({ where: { accountId }, data: { createdAt: new Date(day + 100), updatedAt: new Date(day + 100) } });
            await db.usageEvent.updateMany({ where: { accountId, externalKey: raw.externalKey },
                data: { createdAt: new Date(day + 200), updatedAt: new Date('2099-01-01T00:00:00Z') } });
            expect.soft(await readImportCoverage()).toEqual({ imports: [{
                machineId, agentId: 'codex', recordCount: 5, firstObservedAtMs: oldest, lastObservedAtMs: newest, lastReceivedAtMs: day + 200,
            }] });

            const later = reply('later-batch', newest);
            expect(await send([later])).toEqual({ acknowledgedCount: 1 });
            const updated = await db.usageEvent.findUniqueOrThrow({ where: { id: shifted!.id } });
            expect(updated.updatedAt.getTime()).toBeGreaterThan(day + 200);
            const expected = { imports: [{
                machineId, agentId: 'codex', recordCount: 6, firstObservedAtMs: oldest, lastObservedAtMs: newest,
                lastReceivedAtMs: updated.updatedAt.getTime(),
            }] };
            expect.soft(await readImportCoverage()).toEqual(expected);
            expect(await send([later])).toEqual({ acknowledgedCount: 1 });
            expect(await readImportCoverage()).toEqual(expected);
        });
    });

    it('combines only the newest durable native source fact with history across date windows', async () => {
        await withSource(async ({ send, read, removeRange, revoke }) => {
            const first = { ...event('first-page', day + 10, day + 10, false), turnId: 'first-page-turn' };
            const terminal = event('terminal-page', nextDay + 10, nextDay + 10, true);
            const gap = event('later-gap', day + 20, nextDay + 10, false);
            const late = event('refused-on-page-one', day + 5, day + 10, false);
            const incomplete = async () => (await read()).coverage?.reasons.includes('incomplete_history');

            // An old daemon may have sent a complete-marked event without a source fact.
            expect(await send([{ ...first, accounting: terminal.accounting }])).toEqual({ acknowledgedCount: 1 });
            expect.soft(await incomplete(), 'a missing fact must keep retained native history partial').toBe(true);
            expect(await send([first, { ...late, scope: 'invalid_fixture_scope' }], { sequence: 1, status: 'partial' }))
                .toMatchObject({ acknowledgedCount: 1, failure: { status: 400 } });
            expect(await incomplete()).toBe(true);
            const partial = await read();
            expect(readUsageStreak(partial.insights?.longestStreakDays, partial.coverage)).toMatchObject({ days: 1, bound: 'at_least' });
            const contextGrowth = (accounting: typeof partial) => evaluateUsageCoach({
                queryKey: 'coverage-fixture', period: { startMs: day, endMs: nextDay },
                asOfMs: nextDay, currentness: 'current', accounting,
            }, bundledUsageModelPriceCatalog).evaluations.find(row => row.detectorId === 'context_bloat')?.status;
            expect(contextGrowth(partial)).toBe('insufficient_evidence');
            expect(await send([terminal], { sequence: 2, status: 'partial' })).toEqual({ acknowledgedCount: 1 });
            expect(await incomplete()).toBe(true);
            expect(await send([], { sequence: 3, status: 'complete' })).toEqual({ acknowledgedCount: 0 });
            expect(await incomplete()).toBe(false);
            const complete = await read();
            expect(complete.totals.tokens.total).toBe(10);
            expect(readUsageStreak(complete.insights?.longestStreakDays, complete.coverage)).toMatchObject({ days: 1, bound: 'exact' });
            // Source coverage is complete, but these tokens have no Session to judge.
            expect(contextGrowth(complete)).toBe('insufficient_evidence');

            expect(await removeRange(day + 11, day + 11)).toBe(0);
            expect(await incomplete(), 'a date range that removed no events must preserve source completion').toBe(false);

            expect(await send([late], { sequence: 1, status: 'partial' })).toEqual({ acknowledgedCount: 1 });
            expect(await incomplete(), 'older arrivals cannot replace producer-ordered completion').toBe(false);
            expect((await read()).totals.tokens.total).toBe(20);

            expect(await send([gap], { sequence: 4, status: 'partial' })).toEqual({ acknowledgedCount: 1 });
            expect(await incomplete(), 'later valid backdated row carries real-gap evidence with the same high-water').toBe(true);
            expect(await send([], { sequence: 3, status: 'complete' })).toEqual({ acknowledgedCount: 0 });
            expect(await incomplete()).toBe(true);
            expect(await removeRange(terminal.observedAt, terminal.observedAt)).toBe(1);
            expect(await send([], { sequence: 3, status: 'complete' })).toEqual({ acknowledgedCount: 0 });
            expect(await incomplete(), 'retained newer rows reject old completion even after the fact was dropped').toBe(true);
            expect(await send([], { sequence: 4, status: 'complete' })).toEqual({ acknowledgedCount: 0 });
            expect(await incomplete(), 'a completion that was under way during the delete cannot settle the rows kept').toBe(true);
            expect(await removeRange(gap.observedAt, gap.observedAt)).toBe(1);
            expect(await incomplete(), 'history deletion drops the fact').toBe(true);

            expect(await send([], { sequence: 5, status: 'complete' })).toEqual({ acknowledgedCount: 0 });
            expect(await incomplete()).toBe(false);
            expect(await send([event('legacy-after-fact', day + 25, nextDay + 10, true)])).toEqual({ acknowledgedCount: 1 });
            expect(await incomplete(), 'unsequenced newer rows invalidate completion').toBe(true);
            expect(await send([], { sequence: 5, status: 'complete' })).toEqual({ acknowledgedCount: 0 });
            expect(await incomplete(), 'an old replay cannot settle a newer legacy row').toBe(true);
            expect(await send([], { sequence: 6, status: 'complete' })).toEqual({ acknowledgedCount: 0 });
            expect(await incomplete()).toBe(false);

            await revoke();
            expect(await incomplete(), 'Machine removal preserves the completeness of its counted history').toBe(false);
            expect((await read()).totals.tokens.total).toBe(30);
            await expect(removeRange(0, nextDay + 10)).resolves.toBe(3);
            expect((await read()).coverage?.sources).toEqual([]);
        });
    });

    it('keeps an acknowledged prefix partial when the rest of the terminal batch is refused', async () => {
        await withSource(async ({ send, read }) => {
            const highWater = day + 30;
            const completePrefix = event('terminal-prefix', day + 10, highWater, true);
            const refusedTail = { ...event('terminal-tail', highWater, highWater, true), scope: 'invalid_fixture_scope' };
            expect(await send([completePrefix, refusedTail], { sequence: 1, status: 'complete' })).toMatchObject({
                acknowledgedCount: 1, failure: { status: 400 },
            });
            const result = await read();
            expect(result.totals.tokens.total).toBe(10);
            expect(result.coverage?.sources).toContainEqual(expect.objectContaining({
                status: 'partial', historyComplete: false, asOfMs: highWater,
            }));
            const repaired = event('terminal-tail', highWater, highWater, true, 7);
            expect(await send([repaired], { sequence: 1, status: 'complete' })).toEqual({ acknowledgedCount: 1 });
            expect((await read()).coverage?.range.complete).toBe(true);
            expect(await send([], { sequence: 1, status: 'partial' })).toEqual({ acknowledgedCount: 0 });
            expect((await read()).coverage?.range.complete).toBe(true);
        });
    });

    it('reads current facts only for represented sources even when complete inventory grows', async () => {
        await withSource(async ({ accountId, send, read }) => {
            const session = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: 'fixture' } });
            const emptySession = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: 'fixture' } });
            const first = event('session-coverage', day + 10, day + 10, false);
            await send([first], { sequence: 1, status: 'partial' });
            await send([event('later-page', nextDay + 10, nextDay + 10, true)], { sequence: 2, status: 'complete' });
            // The test varies captured Session membership, not link admission.
            await inTx(async tx => {
                const previous = await tx.usageEvent.findFirstOrThrow({
                    where: { accountId, externalKey: first.externalKey }, select: usageCountEventIdentitySelect,
                });
                const updated = await tx.usageEvent.update({
                    where: { id: previous.id }, data: { sessionId: session.id }, select: usageCountEventIdentitySelect,
                });
                await noteUsageWritten(tx, accountId, [previous, updated]);
            });

            const readMeasuringFacts = async (sessionId: string) => {
                let facts = 0;
                const stop = observePrismaRequests(db, { after(request, rows) {
                    if (!Array.isArray(rows)) return;
                    if (request.model === 'UsageAccountingProjection' && request.action === 'findMany') facts += rows.length;
                    if (request.action === 'queryRaw') for (const row of rows) {
                        if (row && typeof row === 'object' && Object.hasOwn(row, 'nativeComplete')) facts++;
                    }
                } });
                try { return { result: await read([sessionId]), facts }; } finally { stop(); }
            };

            try {
                const baseline = await readMeasuringFacts(session.id);
                expect(baseline.result.totals.tokens.total).toBe(10);
                expect(baseline.result.coverage?.reasons).not.toContain('incomplete_history');
                expect(baseline.facts).toBe(1);
                for (let index = 0; index < 12; index++) {
                    const unrelatedRoot = `unrelated-${index}`;
                    expect(await send([event(unrelatedRoot, day + 20, day + 20, true)],
                        { sequence: 1, status: 'complete', sourceRootKey: unrelatedRoot }, unrelatedRoot)).toEqual({ acknowledgedCount: 1 });
                }
                const padded = await readMeasuringFacts(session.id);
                expect(padded.result.totals.tokens.total).toBe(10);
                expect(padded.result.coverage?.reasons).not.toContain('incomplete_history');
                expect.soft(padded.facts, 'unrelated complete facts fetched for a fixed Session').toBe(1);
                const empty = await readMeasuringFacts(emptySession.id);
                expect(empty.result.totals.tokens.total).toBe(0);
                expect.soft(empty.facts, 'complete facts fetched without native evidence').toBe(0);
            } finally {
                await db.session.deleteMany({ where: { accountId, id: { in: [session.id, emptySession.id] } } });
            }
        });
    });

    it('takes the first fact of a source without reading the usage already stored', async () => {
        await withSource(async ({ send }) => {
            await send([event('earlier-usage', day + 10, day + 10, false)]);
            let usageReads = 0;
            const stop = observePrismaRequests(db, { after(request) {
                if (request.model === 'UsageEvent' || (request.action === 'queryRaw' && JSON.stringify(request.args).includes('UsageEvent'))) usageReads++;
            } });
            try {
                expect(await send([], { sequence: 1, status: 'partial', sourceRootKey: 'first-seen' })).toEqual({ acknowledgedCount: 0 });
            } finally { stop(); }
            expect(usageReads).toBe(0);
        });
    });

    it('refuses observations attached to another root’s coverage fact', async () => {
        await withSource(async ({ send, read }) => {
            const observation = event('other-root', day + 10, day + 10, true);
            expect(await send([observation], { sequence: 1, status: 'partial' }, 'other-root'))
                .toMatchObject({ acknowledgedCount: 0, failure: { status: 400 } });
            expect((await read()).totals.tokens.total).toBe(0);
        });
    });
}
