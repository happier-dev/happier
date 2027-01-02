import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { SessionTranscriptMessagePageResponseSchema } from './sessionMessagePageProjection';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SessionReadBatchResponseV1Schema, type SessionReadBatchRequestV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';
import { sessionPendingRoutes } from './pendingRoutes';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { registerSessionReadBatchRoute } from './registerSessionReadBatchRoute';
import { registerSessionTurnMutationRoute } from './registerSessionTurnMutationRoute';
import { portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { SESSION_BATCH_MESSAGE_ROLES, SESSION_MESSAGE_PAGE_DEFAULT_LIMIT } from './sessionMessagePageProjection';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')(
    'PostgreSQL Session read-batch and message-page cost',
    () => {
        let captureMessageReads: DriverStatement[] | undefined;

        beforeAll(async () => {
            if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
                throw new Error('Run with the disposable PostgreSQL DB-contract harness');
            }
            vi.stubEnv('HAPPIER_FEATURE_SHARING_SESSION__ENABLED', '1');
            vi.stubEnv('HAPPIER_FEATURE_TEAMS__ENABLED', '1');
            vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
            vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
            vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
            vi.stubEnv('HAPPIER_FEATURE_SESSIONS__CONVERSATIONS_ENABLED', '1');
            initDbPostgres({ onDriverStatement: statement => {
                if (statement.query.includes('"SessionMessage"')) captureMessageReads?.push(statement);
            } });
            await db.$connect();
        });

        afterAll(async () => {
            await shutdownDbClient();
            vi.unstubAllEnvs();
        });

        it('reads only a page and its lookahead when opening a long Session', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const size = 200_000;
            const limit = 100;
            const session = await db.session.create({ data: {
                accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: size,
            } });
            const client = new Client({ connectionString: process.env.DATABASE_URL });
            try {
                await client.connect();
                await client.query(`
                    INSERT INTO "SessionMessage" ("id", "sessionId", "seq", "messageRole", "content", "updatedAt")
                    SELECT $1 || ':' || seq, $1, seq, 'user', $3::jsonb, now()
                    FROM generate_series(1, $2::integer) AS seq`,
                [session.id, size, JSON.stringify({
                    t: 'plain', v: { role: 'user', content: { type: 'text', text: 'message' } },
                })]);
                await client.query('ANALYZE "SessionMessage"');
                await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
                    const reads: DriverStatement[] = [];
                    captureMessageReads = reads;
                    const response = await app.inject({
                        method: 'GET', url: `/v1/sessions/${session.id}/messages?scope=main&limit=${limit}`,
                        headers: { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' },
                    });
                    captureMessageReads = undefined;
                    expect(response.statusCode, response.body).toBe(200);
                    const page = SessionTranscriptMessagePageResponseSchema.parse(response.json());
                    expect(page.messages.map(message => message.seq)).toEqual(Array.from({ length: limit }, (_, index) => size - index));
                    expect(page.hasMore).toBe(true);
                    let visited = 0;
                    for (const { query, params } of reads) {
                        const { rows } = await client.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
                            `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`, [...params],
                        );
                        visited += countMessageRowsVisited(rows[0]!['QUERY PLAN'][0].Plan);
                    }
                    expect(visited).toBe(limit + 1);
                });
            } finally {
                captureMessageReads = undefined;
                await client.end();
                await db.sessionMessage.deleteMany({ where: { sessionId: session.id } });
                await db.session.delete({ where: { id: session.id } });
                await db.account.delete({ where: { id: owner.id } });
            }
        });

        it('serves the returned transcript reactions in the PostgreSQL message-page statement', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            try {
                const session = await db.session.create({
                    data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 1 },
                });
                const message = await db.sessionMessage.create({ data: {
                    sessionId: session.id, seq: 1, messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'message' } } },
                } });
                const identity = { targetKind: 'session_message' as const, targetId: message.id, actorId: owner.id };
                const body = { kind: 'unicode' as const, emoji: '👍' };
                const fact = { ...identity, equalityToken: deriveMessageReactionEqualityTokenV1(identity, body, null),
                    encryptedPayload: { t: 'plain' as const, v: body } };
                await db.messageReaction.create({ data: fact });
                await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
                    const { result, summary } = await captureSqlTelemetry(() => app.inject({
                        method: 'GET', url: `/v1/sessions/${session.id}/messages?scope=main`,
                        headers: { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' },
                    }));
                    expect(result.statusCode, result.body).toBe(200);
                    expect(result.json().messages).toEqual([expect.objectContaining({ id: message.id, reactions: [fact] })]);
                    expect(summary?.sqlCount).toBe(1);
                    expect(summary?.txCount).toBe(0);
                });
            } finally {
                await db.sessionMessage.deleteMany({ where: { session: { accountId: owner.id } } });
                await db.session.deleteMany({ where: { accountId: owner.id } });
                await db.account.delete({ where: { id: owner.id } });
            }
        });

        it('defers Team and Group payloads until qualification on both pages', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const viewer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const team = await db.team.create({ data: { name: randomUUID() } });
            try {
                const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
                const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Readers') } });
                await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id } });
                await withAuthenticatedTestApp(app => {
                    registerSessionMessageRoutes(app);
                    sessionPendingRoutes(app);
                }, async app => {
                    for (const grant of [
                        { principalKind: 'team' as const, teamId: team.id },
                        { principalKind: 'group' as const, teamGroupId: group.id },
                    ]) {
                        const session = await db.session.create({ data: {
                            accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 1,
                        } });
                        await db.sessionGrant.create({ data: { ...grant, sessionId: session.id, accessLevel: 'view', effectiveAt: new Date() } });
                        const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'page payload' } } };
                        const message = await db.sessionMessage.create({ data: {
                            sessionId: session.id, seq: 1, messageRole: 'user', content, authorAccountId: owner.id,
                        } });
                        const pending = await db.sessionPendingMessage.create({ data: {
                            sessionId: session.id, localId: randomUUID(), position: 1, content, status: 'queued',
                            requestedAction: { v: 1, kind: 'enqueue' }, authorAccountId: owner.id,
                        } });
                        for (const page of [
                            { url: `/v1/sessions/${session.id}/messages?scope=main`, idColumn: 'msg_id', id: message.id, bodyKey: 'messages' },
                            { url: `/v2/sessions/${session.id}/pending`, idColumn: 'pm_localId', id: pending.localId, bodyKey: 'pending' },
                        ]) {
                            const read = async (accountId: string) => {
                                const firstStatementRows: Record<string, unknown>[][] = [];
                                const stop = observePrismaRequests(db, { after: (request, rows) => {
                                    if (request.rawSql?.startsWith('WITH session_access AS (')) {
                                        expect(Array.isArray(rows)).toBe(true);
                                        firstStatementRows.push(rows as Record<string, unknown>[]);
                                    }
                                } });
                                try {
                                    const { result, summary } = await captureSqlTelemetry(() => app.inject({
                                        method: 'GET', url: page.url,
                                        headers: { 'x-test-user-id': accountId, 'x-happier-account-stored-content-protocol': '4' },
                                    }));
                                    expect(result.statusCode, result.body).toBe(200);
                                    expect(firstStatementRows).toHaveLength(1);
                                    return { body: result.json()[page.bodyKey], firstRows: firstStatementRows[0]!, sql: summary?.sqlCount };
                                } finally { stop(); }
                            };
                            const ownerPage = await read(owner.id);
                            const viewerPage = await read(viewer.id);
                            expect(ownerPage.sql).toBe(1);
                            expect(ownerPage.firstRows).toMatchObject([{ [page.idColumn]: page.id, authorProfiles: [expect.any(Object)] }]);
                            expect(ownerPage.body).toHaveLength(1);
                            expect(viewerPage.body).toEqual(ownerPage.body);
                            expect.soft(viewerPage.firstRows).toMatchObject([{ [page.idColumn]: null, authorProfiles: [] }]);
                        }
                    }
                });
            } finally {
                await db.sessionMessage.deleteMany({ where: { session: { accountId: owner.id } } });
                await db.sessionPendingMessage.deleteMany({ where: { session: { accountId: owner.id } } });
                await db.session.deleteMany({ where: { accountId: owner.id } });
                await db.team.delete({ where: { id: team.id } });
                await db.account.deleteMany({ where: { id: { in: [owner.id, viewer.id] } } });
            }
        });

        it('reads reactions once on both sides of the PostgreSQL page chunk boundary', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            try {
                const chunkSize = portableQueryMaxChunkSize({ bindingsPerValue: SESSION_BATCH_MESSAGE_ROLES.length + 3 });
                const allowed = Array.from({ length: chunkSize + 1 }, () => randomUUID());
                const [first, last, denied] = [allowed[0]!, allowed.at(-1)!, randomUUID()];
                const limit = SESSION_MESSAGE_PAGE_DEFAULT_LIMIT;
                await db.session.createMany({ data: [...allowed, denied].map(id => ({
                    id, accountId: id === denied ? other.id : owner.id, tag: id, metadata: '{}',
                    encryptionMode: 'plain', seq: id === first ? limit + 1 : 1,
                })) });
                const rows = [...Array.from({ length: limit + 1 }, (_, index) => ({
                    id: randomUUID(), sessionId: first, seq: index + 1,
                })), { id: randomUUID(), sessionId: last, seq: 1 }, { id: randomUUID(), sessionId: denied, seq: 1 }];
                await db.sessionMessage.createMany({ data: rows.map(row => ({ ...row, messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'message' } } },
                })) });
                const reaction = { kind: 'unicode' as const, emoji: '👍' };
                const facts = [rows[limit]!, rows[limit + 1]!, rows[0]!, rows[limit + 2]!].map(row => {
                    const identity = { targetKind: 'session_message' as const, targetId: row.id,
                        actorId: row.sessionId === denied ? other.id : owner.id };
                    return { ...identity, equalityToken: deriveMessageReactionEqualityTokenV1(identity, reaction, null),
                        encryptedPayload: { t: 'plain' as const, v: reaction } };
                });
                await db.messageReaction.createMany({ data: facts });
                await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
                    const read = async (sessionIds: string[], options: Partial<SessionReadBatchRequestV1> = {}) => {
                        let reactionReads = 0;
                        const stop = observePrismaRequests(db, { before: request => {
                            if (request.model === 'MessageReaction' && request.action === 'findMany') reactionReads++;
                        } });
                        const response = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch',
                            headers: { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' },
                            payload: { sessionIds, includeSnapshot: false, includeMessages: true, ...options },
                        }).finally(stop);
                        expect(response.statusCode, response.body).toBe(200);
                        const { results } = SessionReadBatchResponseV1Schema.parse(response.json());
                        const projectedFacts = results.flatMap(result => result.messages?.status === 200
                            ? result.messages.body.messages.flatMap(message => message.reactions ?? []) : []);
                        return { results, reactionReads, projectedFacts };
                    };
                    const single = await read(allowed.slice(0, chunkSize));
                    expect(single).toMatchObject({ reactionReads: 1, projectedFacts: [facts[0]] });
                    const requested = [first, denied, ...allowed.slice(1)];
                    const split = await read(requested);
                    expect(split.results.map(result => result.messages?.status)).toEqual([200, 404, ...allowed.slice(1).map(() => 200)]);
                    expect(split).toMatchObject({ reactionReads: 1, projectedFacts: facts.slice(0, 2) });
                    expect(await read([first, last], { latestMessageOnly: true })).toMatchObject({ reactionReads: 0, projectedFacts: [] });
                    expect(await read([first, last], { messageAfterSeqs: [1, 0] })).toMatchObject({ reactionReads: 1, projectedFacts: facts.slice(0, 2) });
                });
            } finally {
                const accountId = { in: [owner.id, other.id] };
                await db.messageReaction.deleteMany({ where: { actorId: accountId } });
                await db.sessionMessage.deleteMany({ where: { session: { accountId } } });
                await db.session.deleteMany({ where: { accountId } });
                await db.account.deleteMany({ where: { id: accountId } });
            }
        });

        it('returns the steered active Turn input in both Session read routes', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            try {
                const session = await db.session.create({
                    data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
                });
                await withAuthenticatedTestApp(app => {
                    registerSessionReadBatchRoute(app);
                    registerSessionTurnMutationRoute(app);
                }, async app => {
                    const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' };
                    const url = `/v1/sessions/${session.id}/turns`;
                    const startingInputId = randomUUID();
                    const steeredInputId = randomUUID();
                    const base = { v: 1, sessionId: session.id, turnId: 'steered-turn' };
                    for (const mutation of [
                        { action: 'begin', mutationId: 'starting-turn', observedAt: 100, startingInputId, currentAuthorityInputId: startingInputId },
                        { action: 'touch_active', mutationId: 'steering-turn', observedAt: 150, currentAuthorityInputId: steeredInputId },
                    ]) {
                        const reply = await app.inject({ method: 'POST', url: `${url}/mutations`, headers, payload: { ...base, ...mutation } });
                        expect(reply.statusCode, reply.body).toBe(200);
                        expect(reply.json()).toMatchObject({ applied: true });
                    }
                    const standalone = await app.inject({ method: 'GET', url, headers });
                    expect(standalone.statusCode, standalone.body).toBe(200);
                    expect(standalone.json()).toMatchObject({
                        latestTurnAuthorityInput: { turnId: base.turnId, localId: steeredInputId, observedAt: 150 },
                    });
                    const batch = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers, payload: { sessionIds: [session.id] } });
                    expect(batch.statusCode, batch.body).toBe(200);
                    expect(SessionReadBatchResponseV1Schema.parse(batch.json()).results[0]?.turns).toEqual({
                        status: 200, body: standalone.json(),
                    });
                });
            } finally {
                await db.session.deleteMany({ where: { accountId: owner.id } });
                await db.account.delete({ where: { id: owner.id } });
            }
        });

        it('uses the PostgreSQL detail reader for ordinary snapshots and initial main transcripts', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            try {
                const session = await db.session.create({
                    data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 1 },
                });
                const message = await db.sessionMessage.create({ data: {
                    sessionId: session.id, seq: 1, messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'message' } } },
                } });
                await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
                    const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' };
                    const payload = { sessionIds: [session.id] };
                    const { result: ordinary, summary: ordinarySql } = await captureSqlTelemetry(() => app.inject({
                        method: 'POST', url: '/v2/sessions/read-batch', payload, headers,
                    }));
                    expect(ordinary.statusCode, ordinary.body).toBe(200);
                    expect(SessionReadBatchResponseV1Schema.parse(ordinary.json()).results[0]).toMatchObject({
                        detail: { status: 200, body: { session: { id: session.id } } }, turns: { status: 200 },
                    });
                    let sessionFindMany = 0;
                    const stop = observePrismaRequests(db, { before: request => {
                        if (request.model === 'Session' && request.action === 'findMany') sessionFindMany++;
                    } });
                    try {
                        const response = await app.inject({
                            method: 'POST', url: '/v2/sessions/read-batch?initialTranscript=main',
                            payload, headers,
                        });
                        expect(response.statusCode, response.body).toBe(200);
                        const [result] = SessionReadBatchResponseV1Schema.parse(response.json()).results;
                        expect(result).toMatchObject({
                            detail: { status: 200, body: { session: { id: session.id } } },
                            messages: { status: 200, body: { messages: [{ id: message.id }] } },
                        });
                        expect.soft(sessionFindMany).toBe(0);
                    } finally { stop(); }
                    expect.soft(ordinarySql?.txCount).toBe(0);
                    expect(ordinarySql?.sqlCount).toBe(1);
                });
            } finally {
                await db.sessionMessage.deleteMany({ where: { session: { accountId: owner.id } } });
                await db.session.deleteMany({ where: { accountId: owner.id } });
                await db.account.delete({ where: { id: owner.id } });
            }
        });

        it('batches sparse explicit turnIds ordinals (2 vs 20, ties and no-ties) on PostgreSQL with Q(20) - Q(2) = 0', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const totalTurns = 300;
            try {
                const session = await db.session.create({
                    data: {
                        accountId: owner.id,
                        tag: randomUUID(),
                        metadata: '{}',
                        encryptionMode: 'plain',
                        seq: totalTurns * 2,
                        latestTurnId: `turn-${totalTurns - 1}`,
                        latestTurnStatus: 'completed',
                    },
                });
                const tieIdForOffset = (base: number, offset: number): string => {
                    const labels = ['B', 'a', '10', '2'];
                    return `turn-${String(base).padStart(4, '0')}-tie-${labels[offset]!}`;
                };
                const turnRows = Array.from({ length: totalTurns }, (_, i) => {
                    const inTieA = i >= 40 && i < 44;
                    const inTieB = i >= 200 && i < 204;
                    const startedAt = inTieA
                        ? BigInt(41 * 1_000)
                        : inTieB
                            ? BigInt(201 * 1_000)
                            : BigInt((i + 1) * 1_000);
                    const turnId = inTieA
                        ? tieIdForOffset(40, i - 40)
                        : inTieB
                            ? tieIdForOffset(200, i - 200)
                            : `turn-${i}`;
                    const updatedAt = startedAt + 500n;
                    return {
                        id: randomUUID(),
                        sessionId: session.id,
                        turnId,
                        status: 'completed',
                        startedAt,
                        updatedAt,
                        terminalAt: updatedAt,
                    };
                });
                await db.sessionTurn.createMany({ data: turnRows });

                await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
                    const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' };
                    const fullRes = await app.inject({
                        method: 'POST',
                        url: '/v2/sessions/read-batch',
                        headers,
                        payload: { sessionIds: [session.id], includeSnapshot: true, includeTurns: true, includeMessages: false },
                    });
                    expect(fullRes.statusCode, fullRes.body).toBe(200);
                    const fullTurns = SessionReadBatchResponseV1Schema.parse(fullRes.json()).results[0]?.turns;
                    expect(fullTurns?.status).toBe(200);
                    const expectedNumberById = new Map(
                        (fullTurns?.status === 200 ? fullTurns.body.turns : []).map(t => [t.turnId, t.turnNumber] as const),
                    );
                    expect(expectedNumberById.size).toBe(totalTurns);

                    const runSparse = async (turnIds: readonly string[]) => {
                        const { result, summary } = await captureSqlTelemetry(() => app.inject({
                            method: 'POST',
                            url: '/v2/sessions/read-batch',
                            headers,
                            payload: {
                                sessionIds: [session.id],
                                includeSnapshot: true,
                                includeTurns: true,
                                includeMessages: false,
                                turnIds: [...turnIds],
                            },
                        }));
                        expect(result.statusCode, result.body).toBe(200);
                        const parsed = SessionReadBatchResponseV1Schema.parse(result.json());
                        const turns = parsed.results[0]?.turns?.status === 200 ? parsed.results[0].turns.body.turns : [];
                        for (const turn of turns) {
                            expect(turn.turnNumber).toBe(expectedNumberById.get(turn.turnId));
                        }
                        return { turns, sqlCount: summary?.sqlCount ?? -1 };
                    };

                    const noTie2 = await runSparse(['turn-5', 'turn-250']);
                    const noTie20 = await runSparse(Array.from({ length: 20 }, (_, i) => `turn-${10 + i * 12}`));
                    expect(noTie2.sqlCount).toBeGreaterThan(0);
                    expect(noTie20.sqlCount - noTie2.sqlCount).toBe(0);

                    const tie2 = await runSparse([tieIdForOffset(40, 1), tieIdForOffset(200, 3)]);
                    const tie20 = await runSparse([
                        tieIdForOffset(40, 0), tieIdForOffset(40, 1), tieIdForOffset(40, 2), tieIdForOffset(40, 3),
                        tieIdForOffset(200, 0), tieIdForOffset(200, 1), tieIdForOffset(200, 2), tieIdForOffset(200, 3),
                        ...Array.from({ length: 12 }, (_, i) => `turn-${50 + i * 10}`),
                    ]);
                    expect(tie20.sqlCount - tie2.sqlCount).toBe(0);
                    expect(tie20.sqlCount).toBe(noTie20.sqlCount);
                });
            } finally {
                await db.sessionTurn.deleteMany({ where: { session: { accountId: owner.id } } });
                await db.session.deleteMany({ where: { accountId: owner.id } });
                await db.account.delete({ where: { id: owner.id } });
            }
        });

    },
);

type PlanNode = Readonly<{
    'Relation Name'?: string;
    'Actual Rows': number;
    'Actual Loops': number;
    'Rows Removed by Filter'?: number;
    'Rows Removed by Index Recheck'?: number;
    Plans?: PlanNode[];
}>;

function countMessageRowsVisited(node: PlanNode): number {
    const visited = node['Relation Name'] === 'SessionMessage'
        ? (node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0)
            + (node['Rows Removed by Index Recheck'] ?? 0)) * node['Actual Loops']
        : 0;
    return (node.Plans ?? []).reduce((total, child) => total + countMessageRowsVisited(child), visited);
}
