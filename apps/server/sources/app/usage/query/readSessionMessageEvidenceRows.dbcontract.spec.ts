import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    projectSessionUsageWorkEvidence, USAGE_COLLABORATION_TOOL_LEAF_KEYS,
} from '@happier-dev/protocol/usage/usageWorkEvidence';
import { db, getDbProviderFromEnv, initDbMysql, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { readUsageSessionMessageProjection } from './messageEvidenceProjection';
import { readSessionMessageEvidenceRowsInTx } from './readSessionMessageEvidenceRows';

const provider = getDbProviderFromEnv(process.env, 'postgres');
describe.skipIf(provider !== 'postgres' && provider !== 'mysql')('plaintext Usage message evidence across database engines', () => {
    beforeAll(async () => {
        const disposableUrl = provider === 'mysql' ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
        if (!disposableUrl || process.env.DATABASE_URL !== disposableUrl) throw new Error('Requires the disposable DB-contract owner');
        if (provider === 'mysql') await initDbMysql();
        else initDbPostgres();
        await db.$connect();
    });
    afterAll(shutdownDbClient);

    it('projects executed calls and results while excluding permission transcript records', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        try {
            const session = await db.session.create({ data: {
                accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
            } });
            await db.sessionMessage.createMany({ data: [
                { recordType: 'acp', data: { type: 'tool-call', callId: 'pending', name: 'Task',
                    permission: { id: 'pending', status: 'pending' } } },
                { recordType: 'codex', data: { type: 'tool-call', callId: 'denied', name: 'Task',
                    permission: { id: 'denied', status: 'denied' } } },
                { recordType: 'acp', data: { type: 'tool-call', callId: 'task', name: 'Task' } },
                { recordType: 'acp', data: { type: 'tool-result', callId: 'task', output: {} } },
            ].map(({ recordType, data }, index) => ({ sessionId: session.id, seq: index + 1,
                content: { t: 'plain', v: { role: 'agent', content: { type: recordType, agentId: 'claude', data } } },
            })) });
            const rows = await inReadSnapshot(tx => readSessionMessageEvidenceRowsInTx(tx,
                [{ id: session.id, maximumSeq: null }], USAGE_COLLABORATION_TOOL_LEAF_KEYS));
            const tools = rows.flatMap(row => {
                const projection = readUsageSessionMessageProjection({ ...row, createdAt: Number(row.createdAt) });
                if (!projection) throw new Error('Expected valid plaintext evidence');
                return projection.tools.map(({ kind, id }) => [kind, id]);
            });
            expect(tools).toEqual([['result', 'task'], ['call', 'task']]);
        } finally {
            await db.sessionMessage.deleteMany({ where: { session: { accountId: account.id } } });
            await db.session.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it('preserves long plaintext transcript evidence while eliminating inert projection rows', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        try {
            const makeSession = () => db.session.create({ data: {
                accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
            } });
            const long = await makeSession();
            const inert = await makeSession();
            const empty = await makeSession();
            const uncertain = await makeSession();
            const ordinaryCount = 32_768;
            const epoch = Date.UTC(2026, 9, 1);
            const plain = (role: string, content: Prisma.InputJsonObject): PrismaJson.SessionMessageContent => ({ t: 'plain', v: { role, content } });
            const ordinaryText = { type: 'text', text: 'Worked through the current build and checked the results. '.repeat(16) };
            const text = plain('agent', ordinaryText);
            const tool = plain('agent', { type: 'codex', data: { type: 'tool-call', callId: 'old-read', name: 'Read' } });
            const compaction = plain('agent', { type: 'event', id: 'compact', data: {
                type: 'context-compaction', phase: 'completed', source: 'runtime',
            } });
            const at = (seq: number) => new Date(epoch + seq * 1000);
            const createRow = (sessionId: string, seq: number, content: PrismaJson.SessionMessageContent): Prisma.SessionMessageCreateManyInput =>
                ({ id: randomUUID(), sessionId, seq, createdAt: at(seq), content });
            await db.sessionMessage.createMany({ data: [
                createRow(long.id, 1, tool),
                createRow(long.id, 2, compaction),
                { ...createRow(long.id, 3, plain('user', ordinaryText)), localId: 'input', deliveryResolution: {
                    v: 1, kind: 'provider_accepted', content: { t: 'plain', v: {
                        v: 1, acceptedAtMs: at(3).getTime(), delivery: { kind: 'newTurn', turnId: 'turn' },
                    } },
                } },
                createRow(long.id, ordinaryCount + 4, tool),
                createRow(inert.id, 1, text),
                createRow(inert.id, 2, text),
                createRow(uncertain.id, 1, { t: 'encrypted', c: 'opaque' }),
            ] });
            for (let offset = 0; offset < ordinaryCount; offset += 512) {
                await db.sessionMessage.createMany({ data: Array.from({ length: 512 }, (_, index) =>
                    createRow(long.id, offset + index + 4, text)) });
            }
            const sessions = [long, inert, empty, uncertain];
            const startedAt = performance.now();
            const rows = await inReadSnapshot(tx => readSessionMessageEvidenceRowsInTx(tx,
                sessions.map(({ id }) => ({ id, maximumSeq: ordinaryCount + 3 })), USAGE_COLLABORATION_TOOL_LEAF_KEYS));
            console.log(JSON.stringify({ boundary: 'plaintext-message-evidence', provider,
                eligibleRows: ordinaryCount + 6, projectedRows: rows.length, readMs: performance.now() - startedAt }));
            const reference = await inReadSnapshot(tx => readSessionMessageEvidenceRowsInTx(tx,
                [{ id: long.id, maximumSeq: 3 }], USAGE_COLLABORATION_TOOL_LEAF_KEYS));
            const evidence = (sessionId: string, captured = rows) => projectSessionUsageWorkEvidence({ id: sessionId, metadata: null, agentState: null },
                undefined, { messagesComplete: true, messageProjections: captured.filter(row => row.sessionId === sessionId).map(row => {
                    expect(row.envelopeType).toBe('plain');
                    const projection = readUsageSessionMessageProjection({ ...row, createdAt: Number(row.createdAt) });
                    if (!projection) throw new Error('Expected valid plaintext evidence');
                    return projection;
                }) });
            expect(evidence(long.id)).toEqual(evidence(long.id, reference));
            expect(evidence(long.id)).toMatchObject({
                phaseEvents: [expect.objectContaining({ evidenceId: 'old-read', observedAtMs: at(1).getTime() })],
                coach: { detail: { compactions: [expect.objectContaining({ observedAtMs: at(2).getTime() })] } },
                acceptedInputs: [expect.objectContaining({ inputId: 'input', turnId: 'turn' })],
            });
            expect(evidence(inert.id).acceptedInputs).toBeUndefined();
            expect(evidence(empty.id).acceptedInputs).toEqual([]);
            expect(rows.filter(row => row.sessionId === uncertain.id)).toMatchObject([{ envelopeType: 'encrypted' }]);
            expect(rows).toHaveLength(6);
        } finally {
            await db.sessionMessage.deleteMany({ where: { session: { accountId: account.id } } });
            await db.session.deleteMany({ where: { accountId: account.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    }, 120_000);
});
