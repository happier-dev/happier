import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { UsageAnalyticsQueryRequestSchema, UsageEventIngestRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { deleteErasedAccountRows } from '@/app/account/erasure/deleteErasedAccountRows';
import { deleteRetiredAccountSessionTreesInTx } from '@/app/session/delete/deleteSessionTree';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { createUsageEventRetentionRule } from '@/app/retention/rules/usageEventRetentionRule';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { db } from '@/storage/db';
import { storageSql } from '@/storage/storageSql';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests, pauseSqliteRequest } from '@/testkit/observeSqliteRequests';
import { queryUsageAnalytics } from '../usageQueryService';
import { deleteNativeUsageHistory, recordNativeUsageEventBatch, recordUsageEvent } from '../usageWriteService';
import { countUsageConversation, readUsageCountState, settleUsageCount, startUsageCounter, usageCountWaitingSql } from './usageCount';
import { discoverFirstUsageCountPage, initializeUsageCount, usageCountVersion } from './usageCountProgress';
import { noteUsageWritten } from './noteUsageWritten';
import { usageCountNativeIdsSql } from './loadUsageConversation';

it('uses SQLite indexes for native subject and legacy string metadata lookup beside an invalid JSON value', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const target = 'f'.repeat(64);
    const accounting = { usageAccounting: { path: 'runtime', nativeSessionKey: target } };
    const base = { accountId, agentId: 'codex', source: 'runtime', scope: 'turn_delta', observedAt: new Date(500), totalTokens: 7 };
    await db.usageEvent.createMany({ data: [
        { ...base, id: 'key-index-native', metadata: accounting },
        { ...base, id: 'key-index-legacy', metadata: JSON.stringify(accounting) },
        { ...base, id: 'key-index-other', metadata: { unrelated: true } },
    ] });
    const { sql } = storageSql();
    await db.$executeRaw`UPDATE "UsageEvent" SET "metadata" = '{not json' WHERE id = 'key-index-other'`;
    const query = usageCountNativeIdsSql(accountId, ['native-stream', target]);
    const plan = await db.$queryRaw<{ detail: string }[]>(sql.sql`EXPLAIN QUERY PLAN ${query}`);
    const details = plan.map(row => row.detail);
    expect(details).toContainEqual(expect.stringMatching(/SEARCH .*UsageEvent_account_producer_key_idx/));
    expect(details).toContainEqual(expect.stringMatching(/SEARCH .*UsageEvent_account_string_metadata_idx/));
    const waiting = await db.$queryRaw<{ detail: string }[]>(sql.sql`EXPLAIN QUERY PLAN ${usageCountWaitingSql()}`);
    expect(waiting.map(row => row.detail)).toEqual([expect.stringContaining('UsageCountedConversation_waiting_idx')]);
    expect((await db.$queryRaw<{ id: string }[]>(query)).map(row => row.id).sort()).toEqual(['key-index-legacy', 'key-index-native']);
    await db.account.delete({ where: { id: accountId } });
});

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-counted-usage-', initAuth: false });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('settles only requested Sessions on an upgraded Home before discovery starts', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const sessions = await Promise.all(['requested', 'sibling'].map(tag => db.session.create({
        data: { accountId, tag, encryptionMode: 'plain', metadata: '{}' },
    })));
    await db.usageEvent.createMany({ data: sessions.map(({ id }, index) => ({
        accountId, sessionId: id, observedAt: new Date(500), source: 'runtime', agentId: 'codex',
        scope: 'turn_delta', totalTokens: index === 0 ? 17 : 29,
    })) });
    await db.usageReport.create({ data: { accountId, sessionId: sessions[0].id, key: 'claude',
        createdAt: new Date(100), updatedAt: new Date(100),
        data: { tokens: { input: 2, output: 3, total: 5 }, cost: { total: 0 } } } });
    expect(await db.usageCountProgress.count()).toBe(0);
    await settleUsageCount(accountId, [sessions[0].id]);
    expect(await db.usageCounted.findMany({
        where: { accountId, description: { source: 'runtime' }, contributionId: { not: null } },
    })).toMatchObject([{ sessionId: sessions[0].id, totalTokens: 17 }]);
    expect(await db.usageCounted.findMany({
        where: { accountId, description: { source: 'legacy_usage_report' }, contributionId: { not: null } },
    })).toMatchObject([{ sessionId: sessions[0].id, totalTokens: 5 }]);
    expect(await db.usageCountedConversation.count({ where: { accountId } })).toBe(2);
    expect(await readUsageCountState(accountId)).toEqual({ complete: false });
    await db.usageReport.deleteMany({ where: { accountId } });
});

it.each([1_000, 10_000])('keeps one evidence-bearing row for %i replies in one quarter', async number => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: sessionId } = await db.session.create({
        data: { accountId, tag: 'counted-replies', encryptionMode: 'plain', metadata: '{}' },
    });
    const first = Date.UTC(2026, 1, 1);
    for (let start = 0; start < number; start += 100) {
        await db.usageEvent.createMany({ data: Array.from({ length: 100 }, (_, index) => ({
            accountId, sessionId, observedAt: new Date(first + start + index), source: 'runtime',
            agentId: 'codex', scope: 'turn_delta', totalTokens: 7,
            metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true, asOfMs: first + start + index } },
        })) });
    }
    const { noteUsageWritten } = await import('./noteUsageWritten');
    await inTx(tx => noteUsageWritten(tx, accountId, [{ id: 'fixture', sessionId, agentId: 'codex', source: 'runtime' }]));
    await settleUsageCount(accountId);
    expect(await db.usageCounted.findMany({ where: { accountId } })).toMatchObject([{
        totalTokens: number * 7, events: number, records: number,
        observedAt: new Date(first), asOfMs: BigInt(first + number - 1),
    }]);
});

it('gives a native-first reply the first stored Session, without matching another reply by amount', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const [first, second] = await Promise.all(['first-live-replay', 'second-live-replay'].map(id => db.session.create({
        data: { id, tag: id, accountId, encryptionMode: 'plain', metadata: '{}' },
    })));
    const rows = [
        { id: 'native-reply', source: 'history', sessionId: null, turnId: null, observed: 1, created: 1, inferenceId: 'reply' },
        { id: 'native-unrelated', source: 'history', sessionId: null, turnId: null, observed: 2, created: 2, inferenceId: 'other-reply' },
        { id: 'late-live-replay', source: 'runtime', sessionId: second.id, turnId: 'earlier-observation', observed: 3, created: 5, inferenceId: 'reply' },
        { id: 'first-live-replay', source: 'runtime', sessionId: first.id, turnId: 'first-stored-turn', observed: 4, created: 4, inferenceId: 'reply' },
    ].map(({ observed, created, inferenceId, ...row }) => ({
        ...row, accountId, agentId: 'codex', scope: 'turn_delta', totalTokens: 7,
        observedAt: new Date(observed), createdAt: new Date(created),
        projectKey: row.sessionId === first.id ? 'first-project' : null,
        workspaceId: row.sessionId === first.id ? 'first-workspace' : null,
        metadata: { usageAccounting: { path: row.sessionId ? 'runtime' as const : 'native' as const,
            nativeSessionKey: 'a'.repeat(64), inferenceId } },
    }));
    await inTx(async tx => {
        await tx.usageEvent.createMany({ data: rows });
        await noteUsageWritten(tx, accountId, rows);
    });
    await settleUsageCount(accountId, [first.id]);
    expect(await db.usageCounted.findMany({ where: { accountId, totalTokens: { gt: 0 } },
        orderBy: { observedAt: 'asc' }, select: { sessionId: true, turnId: true, totalTokens: true,
            description: { select: { source: true, projectKey: true, workspaceId: true } } },
    })).toEqual([
        { sessionId: first.id, turnId: 'first-stored-turn', totalTokens: 7,
            description: { source: 'history', projectKey: 'first-project', workspaceId: 'first-workspace' } },
        { sessionId: null, turnId: null, totalTokens: 7,
            description: { source: 'history', projectKey: null, workspaceId: null } },
    ]);
});

it('records a waiting conversation when a usage event commits', async () => {
    const { id: accountId, seq } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: sessionId } = await db.session.create({
        data: { accountId, tag: 'counted-usage', encryptionMode: 'plain', metadata: '{}' },
    });
    const event = UsageEventIngestRequestSchema.parse({
        sessionId, observedAt: 100, source: 'runtime', agentId: 'codex', scope: 'turn_delta',
        isCumulative: false, turnId: 'turn', externalKey: 'counted-reply',
        tokens: { input: 5, output: 2, reasoning: null, cacheRead: 0, cacheWrite: null, total: 7 },
        cost: { reportedUsd: 0, estimatedUsd: null, currency: 'USD' },
    });
    expect(await recordUsageEvent(accountId, event)).toMatchObject({ ok: true });
    expect(await db.usageEvent.count({ where: { accountId } })).toBe(1);
    expect(await db.account.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({ seq });
    const read = () => queryUsageAnalytics(accountId, UsageAnalyticsQueryRequestSchema.parse({
        includeSeries: false,
    }));
    expect((await read()).totals.tokens.total).toBe(0);
    const tables = await db.$queryRaw<{ name: string }[]>`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'UsageCountedConversation'`;
    expect(tables.map(table => table.name)).toEqual(['UsageCountedConversation']);
    expect(await db.$queryRaw<{ written: number; counted: number }[]>`
        SELECT written, counted FROM "UsageCountedConversation" WHERE "accountId" = ${accountId}
    `).toEqual([{ written: 1, counted: 0 }]);
    const head = await db.usageCountedConversation.findFirstOrThrow({ where: { accountId } });
    expect(await Promise.all([countUsageConversation(head.id), countUsageConversation(head.id)])).toEqual([true, true]);
    const contribution = { totalTokens: 7, events: 1, turnId: 'turn', sessionId };
    expect(await db.usageCounted.findMany({ where: { accountId, contributionId: { not: null } } }))
        .toMatchObject([contribution]);
    expect(await db.usageCountedConversation.findUnique({ where: { id: head.id } }))
        .toMatchObject({ counted: 1, written: 1 });
    expect((await read()).totals.tokens.total).toBe(7);
    expect(await db.account.findUniqueOrThrow({ where: { id: accountId } })).toMatchObject({ seq: seq + 1 });

    const next = { ...event, observedAt: 200, externalKey: 'second-reply' };
    expect(await recordUsageEvent(accountId, next)).toMatchObject({ ok: true });
    await settleUsageCount(accountId, [sessionId]);
    expect(await db.usageCounted.findMany({ where: { accountId, contributionId: { not: null } } }))
        .toMatchObject([{ ...contribution, totalTokens: 14, events: 2 }]);
});

it('counts model changes within a conversation, including changes inside one folded row', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const [main, parallel] = await Promise.all(['model-change-main', 'model-change-parallel'].map(tag => db.session.create({
        data: { accountId, tag, encryptionMode: 'plain', metadata: '{}' },
    })));
    const rows = [
        [main.id, 'claude-haiku-4-5-20251001'],
        [parallel.id, 'claude-sonnet-4-5'],
        [main.id, 'claude-haiku-4-5'],
        [main.id, null],
        [main.id, 'claude-haiku-5-5'],
        [parallel.id, 'claude-sonnet-4-5'],
        [main.id, 'claude-haiku-4-5'],
    ].map(([sessionId, modelId], index) => ({
        id: `switch-${index}`, accountId, sessionId, modelId, agentId: 'claude',
        source: 'runtime', scope: 'turn_delta', observedAt: new Date(index + 1), totalTokens: 7,
    }));
    try {
        await inTx(async tx => {
            await tx.usageEvent.createMany({ data: rows });
            await noteUsageWritten(tx, accountId, rows);
        });
        await settleUsageCount(accountId);
        const facts = await db.usageCounted.findMany({ where: { accountId, contributionId: { not: null } } });
        expect(facts.reduce((sum, fact) => sum + (fact.totalTokens ?? 0), 0)).toBe(49);
        // Parallel timelines used to count as switches. Snapshot aliases and unknown models do not count.
        expect(facts.filter(fact => fact.sessionId === main.id).map(fact => fact.modelChanges ?? 0).sort())
            .toEqual([0, 0, 1, 1]);
        expect(facts.filter(fact => fact.sessionId === parallel.id)).toMatchObject([{ modelChanges: 0 }]);
    } finally {
        await db.session.deleteMany({ where: { accountId } });
        await db.account.delete({ where: { id: accountId } });
    }
});

it('resumes first-count discovery and settles a retained conversation once', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    await db.usageEvent.createMany({
        data: [
            { id: 'pre-count-newest', observedAt: new Date(Date.UTC(2027, 0, 1)), totalTokens: 13 },
            { id: 'pre-count-oldest', observedAt: new Date(0), totalTokens: 17 },
        ].map(row => ({ ...row, accountId, source: 'runtime', agentId: 'codex', scope: 'turn_delta' })),
    });
    const { id: fillerSessionId } = await db.session.create({
        data: { accountId, tag: 'first-count-page', encryptionMode: 'plain', metadata: '{}' },
    });
    const discoveryPageSize = portableQueryMaxChunkSize({ bindingsPerValue: 5 });
    await db.usageEvent.createMany({
        data: Array.from({ length: discoveryPageSize }, (_, index) => ({
            accountId, sessionId: fillerSessionId, id: `first-count-page-${index}`,
            observedAt: new Date(Date.UTC(2026, 11, 28)), source: 'runtime', agentId: 'codex',
            scope: 'turn_delta', totalTokens: 1,
        })),
    });
    const markerHeads = () => db.usageCountedConversation.findMany({
        where: { accountId, subject: { in: [
            JSON.stringify(['unidentified', 'pre-count-newest']), JSON.stringify(['unidentified', 'pre-count-oldest']),
        ] } }, select: { written: true, counted: true },
    });
    const pause = pauseSqliteRequest(({ model, action, args }) => {
        const { where } = (args ?? {}) as { where?: { phase?: unknown } };
        return model === 'UsageCountProgress' && action === 'updateMany' && where?.phase === 0;
    }, 'after');
    const interrupted = startUsageCounter();
    try {
        await pause.reached;
        const stopped = interrupted.stop();
        pause.release();
        await stopped;
    } finally {
        pause.restore();
        await interrupted.stop();
    }
    expect(await readUsageCountState(accountId)).toEqual({ complete: false });
    expect(await db.usageCountProgress.findUnique({ where: { id: 1 } }))
        .toMatchObject({ phase: 0, cursorId: expect.any(String) });
    expect(await markerHeads()).toEqual([{ written: 1, counted: 0 }]);
    const resumed = startUsageCounter();
    try {
        await vi.waitFor(async () => expect(await readUsageCountState(accountId)).toEqual({ complete: true }),
            { timeout: 5000 });
    } finally {
        await resumed.stop();
    }
    expect(await db.usageCounted.findMany({ where: { accountId, sessionId: null, contributionId: { not: null } },
        orderBy: { observedAt: 'asc' }, select: { totalTokens: true } }))
        .toEqual([{ totalTokens: 17 }, { totalTokens: 13 }]);
    expect(await markerHeads()).toEqual([{ written: 1, counted: 1 }, { written: 1, counted: 1 }]);

    const read = async () => (await db.usageCounted.findMany({ where: { accountId },
        orderBy: [{ observedAt: 'asc' }, { contributionId: 'asc' }, { evidenceOrderId: 'asc' }],
        include: { description: true },
    })).map(({ id: _id, sourceId: _sourceId, description: { id: _descriptionId, ...description }, ...row }) => ({ ...row, description }));
    const previous = await read();
    await db.usageCountedConversation.deleteMany({ where: { accountId } });
    await db.usageCountProgress.deleteMany();
    await initializeUsageCount();
    while (await discoverFirstUsageCountPage()) { /* Rebuild from the retained raw rows. */ }
    await settleUsageCount(accountId);
    expect(await read()).toEqual(previous);
    await db.session.delete({ where: { id: fillerSessionId } });
    await db.account.delete({ where: { id: accountId } });
    expect(await read()).toEqual([]);
    expect(await db.usageCountedConversation.count({ where: { accountId } })).toBe(0);
});

it('keeps new writes waiting after the in-flight snapshot commits and counts the whole burst once', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: sessionId } = await db.session.create({
        data: { accountId, tag: 'counted-concurrent-writes', encryptionMode: 'plain', metadata: '{}' },
    });
    const write = (index: number) => recordUsageEvent(accountId, UsageEventIngestRequestSchema.parse({
        sessionId, observedAt: Date.UTC(2026, 1, 1) + index, source: 'runtime', agentId: 'codex',
        scope: 'turn_delta', isCumulative: false, turnId: 'turn', externalKey: `concurrent-${index}`,
        tokens: { input: 5, output: 2, reasoning: null, cacheRead: 0, cacheWrite: null, total: 7 },
        cost: { reportedUsd: 0, estimatedUsd: null, currency: 'USD' },
    }));
    expect(await write(0)).toMatchObject({ ok: true });
    const head = await db.usageCountedConversation.findFirstOrThrow({ where: { accountId } });
    let replacements = 0;
    const stop = observeSqliteRequests({ after(request) {
        const args = request.args as { data?: { counted?: number } } | undefined;
        if (request.model === 'UsageCountedConversation' && request.action === 'updateMany' && args?.data?.counted !== undefined) {
            replacements++;
        }
    } });
    try {
        const pause = pauseSqliteRequest(({ model, action }) => model === 'UsageEvent' && action === 'findMany', 'after');
        const counting = Promise.all([countUsageConversation(head.id), countUsageConversation(head.id)]);
        try {
            await pause.reached;
            for (let index = 1; index <= 5; index++) expect(await write(index)).toMatchObject({ ok: true });
        } finally {
            pause.restore();
            await counting;
        }
        expect(await db.usageCountedConversation.findUnique({ where: { id: head.id } })).toMatchObject({ counted: 1, written: 6 });
        expect(await db.usageCounted.findMany({ where: { accountId, contributionId: { not: null } } }))
            .toMatchObject([{ totalTokens: 7, events: 1 }]);
        await settleUsageCount(accountId);
    } finally { stop(); }
    expect(replacements).toBe(2);
    expect(await db.usageCounted.findMany({ where: { accountId, contributionId: { not: null } } }))
        .toMatchObject([{ totalTokens: 42, events: 6 }]);
});

it('discards an old snapshot when the same conversation is recreated with fresh versions', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: sessionId } = await db.session.create({
        data: { accountId, tag: 'counted-recreated-identity', encryptionMode: 'plain', metadata: '{}' },
    });
    const write = (total: number) => recordUsageEvent(accountId, UsageEventIngestRequestSchema.parse({
        sessionId, observedAt: 500, source: 'runtime', agentId: 'codex', scope: 'turn_delta',
        isCumulative: false, externalKey: `recreated-${total}`,
        tokens: { input: total, output: 0, reasoning: null, cacheRead: 0, cacheWrite: null, total },
        cost: { reportedUsd: 0, estimatedUsd: null, currency: 'USD' },
    }));
    expect(await write(7)).toMatchObject({ ok: true });
    const head = await db.usageCountedConversation.findFirstOrThrow({ where: { accountId } });
    const pause = pauseSqliteRequest(({ model, action }) => model === 'UsageEvent' && action === 'findMany', 'after');
    const pending = countUsageConversation(head.id);
    try {
        await pause.reached;
        // Apply the empty head's committed state from a second counter.
        await inTx(async tx => {
            await tx.usageEvent.deleteMany({ where: { accountId } });
            await tx.usageCountedConversation.delete({ where: { id: head.id } });
        });
        expect(await write(17)).toMatchObject({ ok: true });
    } finally { pause.restore(); }
    expect(await pending).toBe(false);
    await settleUsageCount(accountId);
    expect(await db.usageCounted.findMany({ where: { accountId } })).toMatchObject([{ totalTokens: 17 }]);
});

it.each(['session', 'retention'] as const)('recounts usage after %s deletion', async mutation => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: sessionId } = await db.session.create({
        data: { accountId, tag: 'counted-deletion', encryptionMode: 'plain', metadata: '{}' },
    });
    const observedAt = Date.UTC(2026, 0, 1);
    const event = UsageEventIngestRequestSchema.parse({
        sessionId, observedAt, source: 'runtime', agentId: 'codex', scope: 'turn_delta',
        isCumulative: false, turnId: 'turn', externalKey: 'counted-deletion-reply',
        tokens: { input: 5, output: 2, reasoning: null, cacheRead: 0, cacheWrite: null, total: 7 },
        cost: { reportedUsd: 0, estimatedUsd: null, currency: 'USD' },
    });
    expect(await recordUsageEvent(accountId, event)).toMatchObject({ ok: true });
    const read = () => db.usageCounted.findMany({ where: { accountId, contributionId: { not: null } } });
    await settleUsageCount(accountId);
    expect(await read()).toMatchObject([{ sessionId, totalTokens: 7 }]);

    if (mutation === 'session') {
        await inTx(tx => deleteRetiredAccountSessionTreesInTx(tx, accountId, [sessionId]));
        expect(await db.usageEvent.findMany({ where: { accountId } })).toMatchObject([{ sessionId: null }]);
        await settleUsageCount(accountId);
        expect(await read()).toMatchObject([{ sessionId: null, totalTokens: 7 }]);
    } else {
        const policy = readRetentionPolicyFromEnv({});
        await createUsageEventRetentionRule().run({
            policy: { ...policy, enabled: true, domains: { ...policy.domains, usageEvents: { mode: 'delete_older_than', days: 1 } } },
            dryRun: false, batchSize: 100, maxDeletesPerRulePerRun: 100, now: new Date(Date.UTC(2026, 0, 3)),
        });
        expect(await db.usageEvent.count({ where: { accountId } })).toBe(0);
        await settleUsageCount(accountId);
        expect(await read()).toEqual([]);
        expect(await db.usageCountedConversation.count({ where: { accountId } })).toBe(0);
        const { sql, identifier } = storageSql();
        expect(await db.$queryRaw(sql.sql`SELECT id FROM ${identifier('UsageCountedSource')}
            WHERE ${identifier('accountId')} = ${accountId}`)).toEqual([]);
    }
});

it('recounts a dated native deletion to the same rows as a fresh build', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: machineId } = await db.machine.create({ data: { id: 'counted-native-delete-machine', accountId, metadata: '{}' } });
    const subject = { kind: 'native' as const, machineId, sourceRootKey: 'dated-root', nativeSessionKey: 'dated-thread',
        agent: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const first = Date.UTC(2026, 1, 1);
    const events = [10, 7].map((total, index) => ({
        subject, source: 'codex-native', agentId: 'codex', scope: 'turn_delta' as const,
        isCumulative: false, observedAt: first + index * 100, externalKey: `dated-${index}`,
        tokens: { input: total, output: 0, reasoning: null, cacheRead: 0, cacheWrite: null, total },
        cost: { reportedUsd: 0, estimatedUsd: null, currency: 'USD' },
    }));
    const read = async () => (await db.usageCounted.findMany({ where: { accountId },
        orderBy: [{ observedAt: 'asc' }, { contributionId: 'asc' }, { evidenceOrderId: 'asc' }],
        include: { description: true },
    })).map(({ id: _id, sourceId: _sourceId, description: { id: _descriptionId, ...description }, ...row }) => ({ ...row, description }));
    expect(await recordNativeUsageEventBatch(accountId, events, () => false, events.length)).toMatchObject({ acknowledgedCount: 2 });
    await settleUsageCount(accountId);
    expect(await read()).toMatchObject([{ totalTokens: 17, events: 2, records: 2 }]);

    expect(await deleteNativeUsageHistory(accountId, { machineId, sourceRootKey: subject.sourceRootKey,
        dateRange: { startMs: first, endMs: first + 50 } })).toEqual({ ok: true, deletedEventCount: 1 });
    await settleUsageCount(accountId);
    const afterDelete = await read();
    expect(afterDelete).toMatchObject([{ totalTokens: 7, events: 1, records: 1 }]);

    await db.usageCountedConversation.deleteMany({ where: { accountId } });
    await db.usageCountProgress.deleteMany();
    await initializeUsageCount();
    while (await discoverFirstUsageCountPage()) { /* Rebuild from the retained raw rows. */ }
    await settleUsageCount(accountId);
    expect(await read()).toEqual(afterDelete);
});


it('removes the counts with the raw usage before Account erasure removes the Account', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: sessionId } = await db.session.create({
        data: { accountId, tag: 'counted-before-erasure', encryptionMode: 'plain', metadata: '{}' },
    });
    const event = UsageEventIngestRequestSchema.parse({
        sessionId, observedAt: Date.UTC(2026, 0, 1), source: 'runtime', agentId: 'codex', scope: 'turn_delta',
        isCumulative: false, externalKey: 'before-erasure',
        tokens: { input: 5, output: 2, reasoning: null, cacheRead: 0, cacheWrite: null, total: 7 },
        cost: { reportedUsd: 0, estimatedUsd: null, currency: 'USD' },
    });
    expect(await recordUsageEvent(accountId, event)).toMatchObject({ ok: true });
    await settleUsageCount(accountId);
    expect(await db.usageCounted.count({ where: { accountId } })).toBe(1);

    expect(await deleteErasedAccountRows({
        accountId,
        admit: async (_tx, audience) => ({ status: 'admitted', scope: audience
            ? { ownedSessionIds: [], scopedLifecycleSessionIds: [], machineAccountIds: [] } : null }),
    })).toEqual({ status: 'finished' });
    expect(await db.usageEvent.count({ where: { accountId } })).toBe(0);
    expect(await db.usageCountedConversation.count({ where: { accountId } })).toBe(0);
    expect(await db.usageCounted.count({ where: { accountId } })).toBe(0);
    expect(await db.usageCountedSource.count({ where: { accountId } })).toBe(0);
});

it('keeps the most recent runtime context when replies landed in reverse order at the same instant', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: sessionId } = await db.session.create({
        data: { accountId, tag: 'reverse-context', encryptionMode: 'plain', metadata: '{}' },
    });
    const observedAt = new Date(Date.UTC(2026, 1, 1));
    await db.usageEvent.createMany({ data: [2, 1].map((sequence, index) => ({
        accountId, sessionId, observedAt, createdAt: new Date(observedAt.getTime() + index),
        source: 'runtime', agentId: 'codex', scope: 'turn_delta', totalTokens: 7,
        contextUsedTokens: sequence * 100, contextWindowTokens: 1000,
        metadata: { usageAccounting: { path: 'runtime', inferenceId: `context-${sequence}`,
            runtimeEventOrder: { runtimeIncarnationId: 'same-runtime', sequence } } },
    })) });
    await db.usageCountProgress.deleteMany();
    await settleUsageCount(accountId, [sessionId]);
    expect(await db.usageCounted.findMany({ where: { accountId, contributionId: { not: null } } }))
        .toMatchObject([{ totalTokens: 14, contextUsedTokens: 200, contextWindowTokens: 1000 }]);
});

it('waits after database failures and still counts another conversation before retrying the failed one', async () => {
    await initializeUsageCount();
    await db.usageCountProgress.update({ where: { id: 1 }, data: { phase: 2 } });
    const accounts = await Promise.all([db.account.create({ data: {} }), db.account.create({ data: {} })]);
    const heads: string[] = [];
    for (const { id: accountId } of accounts) {
        const row = await db.usageEvent.create({ data: {
            accountId, agentId: 'codex', source: 'runtime', scope: 'turn_delta', observedAt: new Date(500), totalTokens: 7,
        } });
        await inTx(tx => noteUsageWritten(tx, accountId, [row]));
        heads.push((await db.usageCountedConversation.findFirstOrThrow({ where: { accountId } })).id);
    }
    heads.sort();
    let failWaiting = true;
    let failConversation = true;
    const attempts: string[] = [];
    const attemptedAt: number[] = [];
    const restore = observeSqliteRequests({ before: async request => {
        if (failWaiting && request.rawSql?.includes('UsageCountedConversation') && request.rawSql.includes('ORDER BY')) {
            failWaiting = false;
            throw new Error('test disconnected while finding work');
        }
        if (request.model !== 'UsageCountedConversation' || request.action !== 'findUnique') return;
        const id = (request.args as { where: { id: string } }).where.id;
        if (!heads.includes(id)) return;
        attempts.push(id);
        attemptedAt.push(performance.now());
        if (id === heads[0] && failConversation) {
            failConversation = false;
            await wait(300);
            throw new Error('test failed to load conversation');
        }
    } });
    const worker = startUsageCounter();
    try {
        await vi.waitFor(async () => expect(await db.usageCounted.count({
            where: { conversationId: { in: heads } },
        })).toBe(2), { timeout: 8000, interval: 50 });
        expect(attempts).toEqual([heads[0], heads[1], heads[0]]);
        // A slow failure rests ten times its own duration, like a slow success.
        expect(attemptedAt[2] - attemptedAt[0]).toBeGreaterThan(3_000);
    } finally {
        await worker.stop();
        restore();
        await db.account.deleteMany({ where: { id: { in: accounts.map(account => account.id) } } });
    }
}, 12_000);

it('counts a conversation whose read outlasts the ordinary transaction limit', async () => {
    await initializeUsageCount();
    const { id: accountId } = await db.account.create({ data: {} });
    const row = await db.usageEvent.create({ data: {
        accountId, agentId: 'codex', source: 'runtime', scope: 'turn_delta', observedAt: new Date(500), totalTokens: 7,
    } });
    await inTx(tx => noteUsageWritten(tx, accountId, [row]));
    const { id } = await db.usageCountedConversation.findFirstOrThrow({ where: { accountId } });
    vi.stubEnv('HAPPIER_DB_TX_TIMEOUT_MS', '1000');
    const restore = observeSqliteRequests({ before: async request => {
        if (request.model === 'UsageCountedConversation' && request.action === 'findUnique') await wait(1_500);
    } });
    try {
        expect(await countUsageConversation(id)).toBe(true);
        expect(await db.usageCounted.count({ where: { conversationId: id } })).toBe(1);
    } finally {
        restore();
        vi.unstubAllEnvs();
        await db.account.delete({ where: { id: accountId } });
    }
});

it('lets other coherent reads through during a long conversation and stops between its pages', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const rows = Array.from({ length: 400 }, (_, index) => ({
        id: `long-${index}`, accountId, agentId: 'codex', source: 'runtime', scope: 'turn_delta',
        observedAt: new Date(500 + index), totalTokens: 1,
        metadata: { usageAccounting: { path: 'runtime', nativeSessionKey: 'e'.repeat(64) } },
    }));
    await db.usageEvent.createMany({ data: rows });
    await inTx(tx => noteUsageWritten(tx, accountId, rows));
    const { id } = await db.usageCountedConversation.findFirstOrThrow({ where: { accountId } });
    const isPage = (request: { model?: string; action: string }) => request.model === 'UsageEvent' && request.action === 'findMany';
    let pages = 0;
    const restore = observeSqliteRequests({ before: request => { if (isPage(request)) pages++; } });
    const pause = pauseSqliteRequest(isPage, 'after');
    const pageStatements: Array<{ sql: string; args: Parameters<ReturnType<DatabaseSync['prepare']>['all']> }> = [];
    const prepare = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
        const statement = prepare.call(this, sql);
        if (/^\s*SELECT\b/i.test(sql) && sql.includes('UsageEvent') && /\bIN\s*\(/i.test(sql)) {
            const all = statement.all;
            statement.all = function (...args) {
                pageStatements.push({ sql, args });
                return all.apply(this, args);
            };
        }
        return statement;
    });
    const stop = new AbortController();
    const counting = countUsageConversation(id, undefined, stop.signal);
    counting.catch(() => {});
    try {
        await pause.reached;
        const other = inReadSnapshot(tx => tx.account.count({ where: { id: accountId } }));
        expect(await Promise.race([other, wait(3_000, 'held back')])).toBe(1);
        stop.abort();
        pause.release();
        await expect(counting).rejects.toBe(stop.signal.reason);
        expect(pages).toBe(1);
        expect(await countUsageConversation(id)).toBe(true);
        expect(await db.usageCounted.findMany({ where: { conversationId: id, contributionId: { not: null } } }))
            .toMatchObject([{ totalTokens: 400, events: 400 }]);
        expect(pageStatements).toHaveLength(pages);
        for (const { sql, args } of pageStatements) {
            const plan = await db.$queryRawUnsafe<Array<{ detail: string }>>('EXPLAIN QUERY PLAN ' + sql, ...args);
            expect(plan.map(row => row.detail)).toEqual([
                expect.stringMatching(/SEARCH .*sqlite_autoindex_UsageEvent_1 \(id=\?\)/),
            ]);
        }
    } finally {
        spy.mockRestore();
        pause.restore();
        restore();
        await counting.catch(() => {});
        await db.account.delete({ where: { id: accountId } });
    }
}, 20_000);

it('rebuilds stored rows when the counter starts with a higher rule version', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    try {
        await db.usageEvent.create({
            data: { id: 'before-rule-upgrade', accountId, source: 'runtime', agentId: 'codex',
                scope: 'turn_delta', observedAt: new Date(500), totalTokens: 13 },
        });
        await initializeUsageCount();
        await inTx(tx => noteUsageWritten(tx, accountId, [{ id: 'before-rule-upgrade', agentId: 'codex', source: 'runtime' }]));
        await settleUsageCount(accountId);
        await db.usageCounted.updateMany({ where: { accountId }, data: { totalTokens: 4 } });
        await db.usageCountProgress.update({ where: { id: 1 }, data: { version: usageCountVersion - 1, phase: 2 } });

        await initializeUsageCount();
        expect(await db.usageCounted.count({ where: { accountId } })).toBe(0);
        while (await discoverFirstUsageCountPage()) { /* Drain resumed discovery. */ }
        await settleUsageCount(accountId);
        expect(await db.usageCountProgress.findUniqueOrThrow({ where: { id: 1 } }))
            .toMatchObject({ version: usageCountVersion });
        expect(await db.usageCounted.findMany({ where: { accountId }, select: { totalTokens: true } }))
            .toEqual([{ totalTokens: 13 }]);
    } finally {
        await db.account.delete({ where: { id: accountId } });
    }
});

it('leaves newer counting rules in place and refuses exact settlement once', async () => {
    await initializeUsageCount();
    await db.usageCountProgress.update({ where: { id: 1 }, data: { version: usageCountVersion + 1 } });
    try {
        await expect(initializeUsageCount()).rejects.toMatchObject({ name: 'UsageCountVersionMismatchError' });
        await expect(settleUsageCount('upgraded-account', ['retained-session']))
            .rejects.toMatchObject({ name: 'UsageCountVersionMismatchError' });
        expect(await db.usageCountProgress.findUnique({ where: { id: 1 } }))
            .toMatchObject({ version: usageCountVersion + 1 });
    } finally {
        await db.usageCountProgress.update({ where: { id: 1 }, data: { version: usageCountVersion } });
    }
});

it('notes a report-linked 20,000-reply Session without transferring its raw history into a write', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const { id: sessionId } = await db.session.create({
        data: { accountId, tag: 'retained-report-write', encryptionMode: 'plain', metadata: '{}' },
    });
    try {
        await db.usageReport.create({ data: { accountId, sessionId, key: 'claude',
            data: { tokens: { input: 2, output: 3, total: 5 }, cost: { total: 0 } } } });
        for (let start = 0; start < 20_000; start += 250) {
            await db.usageEvent.createMany({ data: Array.from({ length: 250 }, (_, offset) => ({
                accountId, sessionId, agentId: 'claude', source: 'runtime', scope: 'turn_delta',
                observedAt: new Date(100 + start + offset), totalTokens: 7,
                metadata: { usageAccounting: { path: 'runtime', status: 'available', asOfMs: 100 + start + offset } },
            })) });
        }
        let rawRead = 0;
        const restore = observeSqliteRequests({ after: ({ model, action, rawSql }, result) => {
            const fullRead = model === 'UsageEvent' && action === 'findMany';
            const narrowRead = rawSql?.includes('SELECT DISTINCT') && rawSql.includes('UsageEvent');
            if ((fullRead || narrowRead) && Array.isArray(result)) rawRead += result.length;
        } });
        const startedAt = performance.now();
        try {
            expect(await recordUsageEvent(accountId, UsageEventIngestRequestSchema.parse({
                sessionId, observedAt: 30_000, source: 'runtime', agentId: 'claude', scope: 'turn_delta',
                isCumulative: false, externalKey: 'first-after-upgrade',
                tokens: { input: 5, output: 2, reasoning: null, cacheRead: 0, cacheWrite: null, total: 7 },
                cost: { reportedUsd: 0, estimatedUsd: null, currency: 'USD' },
            }))).toMatchObject({ ok: true });
        } finally {
            restore();
            console.log('20,000 linked replies, live write ms and rows read', performance.now() - startedAt, rawRead);
        }
        expect(rawRead).toBeLessThan(10);
        expect(await db.usageCountedConversation.count({ where: { accountId } })).toBe(2);
    } finally {
        await db.usageReport.deleteMany({ where: { accountId } });
        await db.usageEvent.deleteMany({ where: { accountId } });
        await db.session.delete({ where: { id: sessionId } });
        await db.account.delete({ where: { id: accountId } });
    }
}, 30_000);
