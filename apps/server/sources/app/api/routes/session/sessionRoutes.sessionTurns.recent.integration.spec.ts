import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSessionTurnMutationRoute } from './registerSessionTurnMutationRoute';
import { SessionTurnsProjectionV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

describe('recent committed Session turns (HTTP storage contract)', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'recent-turns-', initAuth: false });
    });
    afterAll(async () => { await harness?.close(); });

    it('returns two recent committed rows, independent of history, retaining anchors and denial', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        try {
            await db.sessionTurn.createMany({ data: Array.from({ length: 300 }, (_, i) => ({
                sessionId: session.id, turnId: `turn-${i}`, status: i === 299 ? 'in_progress' : 'completed',
                initiator: 'workflow', startedAt: BigInt(i), updatedAt: BigInt(600 - i),
                transcriptAnchorsJson: JSON.stringify({ startSeqInclusive: i + 1, endSeqInclusive: i + 1 }),
            })) });
            let turnReads = 0;
            let turnRows = 0;
            const stop = observePrismaRequests(db, { after: (request, result) => {
                if (request.model === 'SessionTurn' && request.action === 'findMany') {
                    turnReads++;
                    if (Array.isArray(result)) turnRows += result.length;
                }
            } });
            try {
            await withAuthenticatedTestApp(app => registerSessionTurnMutationRoute(app), async app => {
                const response = await app.inject({ method: 'GET', url: `/v1/sessions/${session.id}/turns?recentCommittedTurns=2`,
                    headers: { 'x-test-user-id': account.id } });
                expect(response.statusCode).toBe(200);
                const projection = SessionTurnsProjectionV1Schema.parse(response.json());
                expect(projection.turns.map(turn => turn.turnId)).toEqual(['turn-297', 'turn-298']);
                expect(projection.turns[0]?.transcriptAnchors).toEqual({ startSeqInclusive: 298, endSeqInclusive: 298 });
                expect({ turnReads, turnRows }).toEqual({ turnReads: 1, turnRows: 2 });
                turnReads = 0;
                turnRows = 0;
                const exact = await app.inject({ method: 'GET', url: `/v1/sessions/${session.id}/turns?turnIds=turn-0&turnIds=turn-299`,
                    headers: { 'x-test-user-id': account.id } });
                expect(exact.statusCode).toBe(200);
                expect(SessionTurnsProjectionV1Schema.parse(exact.json()).turns.map(turn => turn.turnId).sort())
                    .toEqual(['turn-0', 'turn-299']);
                expect({ turnReads, turnRows }).toEqual({ turnReads: 1, turnRows: 2 });
                const denied = await app.inject({ method: 'GET', url: `/v1/sessions/${session.id}/turns?recentCommittedTurns=2`,
                    headers: { 'x-test-user-id': outsider.id } });
                expect(denied.statusCode).toBe(404);
                const full = await app.inject({ method: 'GET', url: `/v1/sessions/${session.id}/turns`, headers: { 'x-test-user-id': account.id } });
                expect(SessionTurnsProjectionV1Schema.parse(full.json()).turns).toHaveLength(300);
                await db.session.update({ where: { id: session.id }, data: { currentStorageState: 'materializing' } });
                turnReads = 0;
                turnRows = 0;
                const unpublished = await app.inject({ method: 'GET', url: `/v1/sessions/${session.id}/turns?recentCommittedTurns=2`,
                    headers: { 'x-test-user-id': account.id } });
                expect(SessionTurnsProjectionV1Schema.parse(unpublished.json()).turns).toEqual([]);
                expect({ turnReads, turnRows }).toEqual({ turnReads: 0, turnRows: 0 });
            });
            } finally { stop(); }
        } finally {
            await db.sessionTurn.deleteMany({ where: { sessionId: session.id } });
            await db.session.delete({ where: { id: session.id } });
            await db.account.deleteMany({ where: { id: { in: [account.id, outsider.id] } } });
        }
    });

    it('tells the owner how each turn of a Session kept outside the Home ended, and nobody else', async () => {
        const [owner, reader] = await Promise.all([0, 1].map(() => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })));
        const session = await db.session.create({ data: { accountId: owner!.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
            currentStorageState: 'machine_only', latestTurnId: 'stopped', latestTurnStatus: 'cancelled' } });
        try {
            // Its messages never reach the Home, so its turns name no message number.
            await db.sessionTurn.create({ data: { sessionId: session.id, turnId: 'stopped', status: 'cancelled',
                startedAt: 1_000n, updatedAt: 19_000n, terminalAt: 19_000n } });
            await withAuthenticatedTestApp(app => registerSessionTurnMutationRoute(app), async app => {
                const read = (userId: string, recent = false) => app.inject({
                    method: 'GET', url: `/v1/sessions/${session.id}/turns${recent ? '?recentCommittedTurns=1' : ''}`,
                    headers: { 'x-test-user-id': userId },
                });
                const own = await read(owner!.id);
                const ownProjection = SessionTurnsProjectionV1Schema.parse(own.json());
                expect(ownProjection).toMatchObject({ latestTurnId: 'stopped',
                    turns: [{ turnId: 'stopped', status: 'cancelled', startedAt: 1_000, terminalAt: 19_000 }] });
                expect(ownProjection.turns[0]?.transcriptAnchors).toBeUndefined();
                expect((await read(reader!.id)).statusCode).toBe(404);
                await db.sessionGrant.create({ data: { sessionId: session.id, principalKind: 'account', accountId: reader!.id, createdByAccountId: owner!.id, accessLevel: 'admin' } });
                expect((await read(reader!.id)).statusCode).toBe(404);
                expect((await read(reader!.id, true)).statusCode).toBe(404);
                const recent = await read(owner!.id, true);
                expect(recent.statusCode).toBe(200);
                expect(SessionTurnsProjectionV1Schema.parse(recent.json())).toEqual(ownProjection);
                // A private copy of an outside conversation still shows no turn it hasn't published.
                await db.session.update({ where: { id: session.id }, data: { currentStorageState: 'server_partial' } });
                expect(SessionTurnsProjectionV1Schema.parse((await read(owner!.id)).json()).turns).toEqual([]);
            });
        } finally {
            await db.sessionTurn.deleteMany({ where: { sessionId: session.id } });
            await db.session.delete({ where: { id: session.id } });
            await db.account.deleteMany({ where: { id: { in: [owner!.id, reader!.id] } } });
        }
    });
});
