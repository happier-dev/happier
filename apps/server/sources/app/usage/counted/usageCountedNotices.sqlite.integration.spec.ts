import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { eventRouter } from '@/app/events/eventRouter';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests, pauseSqliteRequest } from '@/testkit/observeSqliteRequests';
import { noteUsageWritten, writeUsageCountHeads } from './noteUsageWritten';
import { settleUsageCount, startUsageCounter } from './usageCount';
import { initializeUsageCount, readUsageCountState } from './usageCountProgress';
import { usageCountHead } from './usageCountedSubject';

// The background counter processes every Account. Use an isolated database so
// previous rebuild tests cannot leave first-count work that delays this notice.
let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-counted-notices-', initAuth: false });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('notifies an already-counted Account when discovery finishes on another Account', async () => {
    await db.usageCountProgress.deleteMany();
    const first = await db.account.create({ data: { encryptionMode: 'plain' } });
    const second = await db.account.create({ data: { encryptionMode: 'plain' } });
    await db.usageEvent.create({ data: {
        accountId: first.id, agentId: 'claude', source: 'runtime', scope: 'turn_delta',
        observedAt: new Date(200), totalTokens: 7,
    } });
    const session = await db.session.create({ data: {
        accountId: second.id, tag: 'usage-discovery', encryptionMode: 'plain', metadata: '{}',
    } });
    await db.usageEvent.createMany({ data: Array.from({ length: portableQueryMaxChunkSize({ bindingsPerValue: 5 }) }, () => ({
        accountId: second.id, sessionId: session.id, agentId: 'claude', source: 'runtime', scope: 'turn_delta',
        observedAt: new Date(100), totalTokens: 1,
    })) });
    await db.usageReport.create({ data: {
        accountId: second.id, key: 'claude', createdAt: new Date(100), updatedAt: new Date(100),
        data: { tokens: { input: 2, output: 3, total: 5 }, cost: { total: 0 } },
    } });
    const pause = pauseSqliteRequest(({ model, action, args }) => {
        const select = (args as { select?: { updatedAt?: boolean; data?: boolean } }).select;
        return model === 'UsageReport' && action === 'findMany' && select?.updatedAt === true && !select.data;
    });
    const deliveries: number[] = [];
    const unsubscribe = eventRouter.onAccountChangeDelivery(first.id, delivery => { deliveries.push(delivery.toCursor); });
    const counter = startUsageCounter();
    try {
        await pause.reached;
        expect(deliveries).toEqual([1]);
        expect(await readUsageCountState(first.id)).toEqual({ complete: false });
        pause.release();
        await vi.waitFor(async () => expect(await readUsageCountState(second.id)).toEqual({ complete: true }), { timeout: 5000 });
        expect(await readUsageCountState(first.id)).toEqual({ complete: true });
        await vi.waitFor(async () => {
            expect(deliveries).toEqual([1, 2]);
        }, { timeout: 1000 });
    } finally {
        pause.restore();
        unsubscribe();
        await counter.stop();
        await db.usageReport.deleteMany({ where: { accountId: second.id } });
        await db.session.delete({ where: { id: session.id } });
        await db.account.deleteMany({ where: { id: { in: [first.id, second.id] } } });
    }
});

it('counts waiting live work ahead of first-count heads and batches their unchanged-Account notices', async () => {
    await initializeUsageCount();
    await db.usageCountProgress.update({ where: { id: 1 }, data: { phase: 2 } });
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const rows = Array.from({ length: 5 }, (_, i) => ({
        id: `priority-${i}`, accountId, agentId: 'claude', source: 'runtime', scope: 'turn_delta',
        observedAt: new Date(i + 100), totalTokens: 7,
    }));
    const byId = new Map(rows.map(row => {
        const head = usageCountHead(accountId, ['unidentified', row.id]);
        return [head.id, head];
    }));
    const heads = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
    const live = heads.pop()!;
    await inTx(async tx => {
        await tx.usageEvent.createMany({ data: rows });
        await writeUsageCountHeads(tx, heads, true);
        await writeUsageCountHeads(tx, [live], false);
    });
    const observed: string[] = [];
    const restore = observeSqliteRequests({ before: request => {
        if (request.model !== 'UsageCountedConversation' || request.action !== 'findUnique') return;
        const id = (request.args as { where: { id: string } }).where.id;
        if (byId.has(id)) observed.push(id);
    } });
    const counter = startUsageCounter();
    try {
        await vi.waitFor(async () => {
            expect(await db.usageCounted.count({ where: { accountId } })).toBe(rows.length);
            expect(await db.account.findUnique({ where: { id: accountId } })).toMatchObject({ seq: 2 });
        }, { timeout: 5000 });
        expect(observed[0]).toBe(live.id);
        const liveRow = rows.find(row => usageCountHead(accountId, ['unidentified', row.id]).id === live.id)!;
        await inTx(tx => noteUsageWritten(tx, accountId, [liveRow]));
        await settleUsageCount(accountId);
        expect(await db.account.findUnique({ where: { id: accountId } })).toMatchObject({ seq: 2 });
    } finally {
        await counter.stop();
        restore();
        await db.account.delete({ where: { id: accountId } });
    }
});
