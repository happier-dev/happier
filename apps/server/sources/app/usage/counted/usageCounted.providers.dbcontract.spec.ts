import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { db, initDbMysql, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';
import { usageCountNativeIdsSql } from './loadUsageConversation';
import { countUsageConversation, settleUsageCount, usageCountWaitingSql } from './usageCount';
import { usageCountHead } from './usageCountedSubject';
import { noteUsageWritten } from './noteUsageWritten';

const provider = process.env.HAPPIER_DB_PROVIDER;
const mysql = provider === 'mysql';

beforeAll(async () => {
    const disposableUrl = mysql ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
    if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID || !disposableUrl || process.env.DATABASE_URL !== disposableUrl) {
        throw new Error('Requires the disposable DB-contract container');
    }
    if (mysql) await initDbMysql();
    else initDbPostgres();
    await db.$connect();
});
afterAll(async () => { await shutdownDbClient(); });

it('counts one indexed native conversation, including its legacy string metadata', async () => {
    const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    try {
        const base = { accountId, sessionId: null, agentId: 'codex', source: 'runtime', scope: 'turn_delta', totalTokens: 7 };
        const key = (n: number) => n.toString(16).padStart(64, '0');
        const accounting = (nativeSessionKey: string) => ({ usageAccounting: { path: 'runtime', nativeSessionKey } });
        const rows = Array.from({ length: 256 }, (_, n) =>
            ({ ...base, id: randomUUID(), observedAt: new Date(n), metadata: accounting(key(n + 1)) }));
        await db.usageEvent.createMany({ data: rows });
        const target = key(0);
        const match = [accounting(target), JSON.stringify(accounting(target))].map((metadata, n) =>
            ({ ...base, metadata, id: randomUUID(), observedAt: new Date(500 + n) }));
        await db.$transaction(async tx => {
            await tx.usageEvent.createMany({ data: match });
            await noteUsageWritten(tx, accountId, match);
        });
        const { sql, identifier } = storageSql();
        await db.$queryRaw(mysql ? sql.sql`ANALYZE TABLE ${identifier('UsageEvent')}` : sql.sql`ANALYZE ${identifier('UsageEvent')}`);
        const subject = ['native-stream', target] as const;
        const query = usageCountNativeIdsSql(accountId, subject);
        const plan = await inReadSnapshot(async tx => {
            if (!mysql) await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
            const pending = usageCountWaitingSql();
            const waitingPlan = JSON.stringify(await tx.$queryRaw(
                mysql ? sql.sql`EXPLAIN FORMAT=JSON ${pending}` : sql.sql`EXPLAIN ${pending}`));
            expect(waitingPlan).toContain('UsageCountedConversation_waiting_idx');
            expect(waitingPlan).not.toMatch(/filesort.*true|Sort Key/);
            const inspect = await tx.$queryRaw(mysql ? sql.sql`EXPLAIN FORMAT=JSON ${query}` : sql.sql`EXPLAIN ${query}`);
            expect((await tx.$queryRaw<{ id: string }[]>(query)).map(row => row.id).sort()).toEqual(match.map(row => row.id).sort());
            return inspect;
        });
        const explain = JSON.stringify(plan);
        console.log('Counted usage subject plan', explain);
        if (mysql) {
            const used = explain.match(/\\?"key\\?": \\?"[^"\\]+/g) ?? [];
            expect(used.join(',')).toContain('UsageEvent_account_producer_key_idx');
        } else {
            expect(explain).toContain('Index Scan using \\"UsageEvent_account_producer_key_idx');
            expect(explain).toContain('Index Scan using \\"UsageEvent_account_string_metadata_idx');
        }
        const { id } = usageCountHead(accountId, subject);
        expect(await countUsageConversation(id)).toBe(true);
        expect(await db.usageCounted.findMany({ where: { accountId, contributionId: { not: null } } }))
            .toMatchObject([{ totalTokens: 14, events: 2 }]);
    } finally {
        await db.account.delete({ where: { id: accountId } });
    }
});

it('notes all linked identities when writing into a Session with an old report', async () => {
    const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const { id: sessionId } = await db.session.create({
        data: { accountId, encryptionMode: 'plain', metadata: '{}', tag: 'retained-report' },
    });
    try {
        await db.usageReport.create({ data: { accountId, sessionId, key: 'claude',
            data: { tokens: { input: 2, output: 3, total: 5 }, cost: { total: 0 } } } });
        const base = { accountId, sessionId, agentId: 'claude', source: 'runtime', scope: 'turn_delta', totalTokens: 7 };
        const target = 'a'.repeat(64);
        const old = { ...base, observedAt: new Date(500), metadata: JSON.stringify({
            usageAccounting: { path: 'runtime', nativeSessionKey: target },
        }) };
        await db.usageEvent.create({ data: old });
        const current = { ...base, id: randomUUID(), observedAt: new Date(800) };
        await db.$transaction(async tx => {
            await tx.usageEvent.create({ data: current });
            await noteUsageWritten(tx, accountId, [current]);
        });
        expect(await db.usageCountedConversation.findMany({ where: { accountId }, select: { subject: true } }))
            .toEqual(expect.arrayContaining([
                { subject: JSON.stringify(['native-stream', target]) },
                { subject: JSON.stringify(['report', sessionId, 'claude']) },
            ]));
        await settleUsageCount(accountId);
        expect(await db.usageCounted.findMany({ where: { accountId }, select: { totalTokens: true } }))
            .toEqual(expect.arrayContaining([{ totalTokens: 7 }]));
    } finally {
        await db.usageReport.deleteMany({ where: { accountId } });
        await db.session.deleteMany({ where: { accountId } });
        await db.account.delete({ where: { id: accountId } });
    }
});

it('shares a new description across two concurrent counters and prunes it after its last fact', async () => {
    const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    try {
        const sessions = await Promise.all(['source-left', 'source-right', 'source-case'].map(tag => db.session.create({
            data: { accountId, tag, encryptionMode: 'plain', metadata: '{}' },
        })));
        const events = sessions.map(({ id: sessionId }, index) => ({
            id: randomUUID(), accountId, sessionId, agentId: 'codex', source: 'runtime', scope: 'turn_delta',
            projectKey: index === 2 ? 'project' : 'Project', totalTokens: 7, observedAt: new Date(index + 1),
            metadata: { usageAccounting: { path: 'runtime', status: 'available' } },
        }));
        await db.$transaction(async tx => {
            await tx.usageEvent.createMany({ data: events });
            await noteUsageWritten(tx, accountId, events);
        });
        const heads = sessions.map(({ id }) => usageCountHead(accountId, ['session', id, 'codex']).id);
        expect(await Promise.all(heads.slice(0, 2).map(id => countUsageConversation(id)))).toEqual([true, true]);
        expect(await countUsageConversation(heads[2]!)).toBe(true);
        const facts = await db.usageCounted.findMany({ where: { accountId, contributionId: { not: null } } });
        expect(facts).toHaveLength(3);
        expect(facts.every(fact => fact.totalTokens === 7)).toBe(true);
        const descriptions = () => db.usageCountedSource.findMany({ where: { accountId }, select: { projectKey: true } });
        expect((await descriptions()).map(row => row.projectKey).sort()).toEqual(['Project', 'project']);
        expect(new Set(facts.filter(fact => fact.sessionId !== sessions[2]!.id).map(fact => fact.sourceId)).size).toBe(1);

        for (const [index, event] of events.entries()) {
            await db.$transaction(async tx => {
                await tx.usageEvent.delete({ where: { id: event.id } });
                await noteUsageWritten(tx, accountId, [event]);
            });
            expect(await countUsageConversation(heads[index]!)).toBe(true);
            expect((await descriptions()).map(row => row.projectKey).sort())
                .toEqual([['Project', 'project'], ['project'], []][index]);
        }
    } finally {
        await db.session.deleteMany({ where: { accountId } });
        await db.account.delete({ where: { id: accountId } });
    }
});
