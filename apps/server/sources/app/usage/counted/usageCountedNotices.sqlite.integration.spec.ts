import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { noteUsageWritten, writeUsageCountHeads } from './noteUsageWritten';
import { settleUsageCount, startUsageCounter } from './usageCount';
import { initializeUsageCount } from './usageCountProgress';
import { usageCountHead } from './usageCountedSubject';

// The background counter processes every Account. Use an isolated database so
// previous rebuild tests cannot leave first-count work that delays this notice.
let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-counted-notices-', initAuth: false });
}, 120_000);
afterAll(async () => { await harness?.close(); });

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
