import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
} from '@happier-dev/protocol';
import { SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSessionReadBatchRoute } from './registerSessionReadBatchRoute';

describe('POST /v2/sessions/read-batch windowed and targeted turns', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-read-batch-windowed-turns-',
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it('windows initialTranscript=main turns to the loaded messages plus unfinished/latest and supports targeted turnIds', async () => {
        const app = createAuthenticatedTestApp();
        registerSessionReadBatchRoute(app);
        await app.ready();

        const account = await db.account.create({
            data: { publicKey: `wt-${randomUUID()}`, encryptionMode: 'plain' },
        });
        const sessionId = randomUUID();
        const totalTurns = 300;
        const now = Date.now();
        await db.session.create({
            data: {
                id: sessionId,
                accountId: account.id,
                tag: `wt-${randomUUID()}`,
                encryptionMode: 'plain',
                metadata: JSON.stringify({ t: 'plain', v: { path: '/work/repo', host: 'dev', flavor: 'claude' } }),
                seq: totalTurns * 2,
                active: true,
                lastActiveAt: new Date(now),
                latestTurnId: `turn-${totalTurns - 1}`,
                latestTurnStatus: 'in_progress',
            },
        });

        // Seed messages 1..600 (initialTranscript=main loads the newest page of 150 messages: seq 451..600).
        const msgRows = Array.from({ length: totalTurns * 2 }, (_, idx) => {
            const seq = idx + 1;
            return {
                id: randomUUID(),
                sessionId,
                seq,
                content: { t: 'plain' as const, v: { role: seq % 2 === 1 ? 'user' : 'agent', content: { type: 'text', text: `m-${seq}` } } },
            };
        });
        for (let i = 0; i < msgRows.length; i += 200) {
            await db.sessionMessage.createMany({ data: msgRows.slice(i, i + 200) });
        }

        // Seed 300 turns: turn-0..turn-299, turn-5 is a distant completed result turn, turn-299 is active in_progress.
        const turnRows = Array.from({ length: totalTurns }, (_, i) => {
            const startSeq = i * 2 + 1;
            const endSeq = i * 2 + 2;
            const startedAt = BigInt((i + 1) * 1_000);
            const updatedAt = BigInt((i + 1) * 1_000 + 500);
            const isActive = i === totalTurns - 1;
            const isWaiting = i === 10; // an unfinished waiting turn far outside the loaded tail!
            const anchors: Record<string, unknown> = {
                startUserMessageSeq: startSeq,
                finalAssistantMessageSeq: endSeq,
                ...(isActive
                    ? { admittedAuthorityInput: { turnId: `turn-${i}`, localId: 'local-active', observedAt: Number(updatedAt) } }
                    : {}),
            };
            return {
                id: randomUUID(),
                sessionId,
                turnId: `turn-${i}`,
                status: isActive ? 'in_progress' : isWaiting ? 'waiting' : 'completed',
                startedAt,
                updatedAt,
                terminalAt: isActive || isWaiting ? null : updatedAt,
                transcriptAnchorsJson: JSON.stringify(anchors),
                transcriptAnchorProjectionVersion: 1,
                transcriptAnchorMinSeq: startSeq,
                transcriptAnchorMaxSeq: endSeq,
                rollbackState: i === 200 || i === 295 ? 'eligible' : null,
                rollbackUpdatedAt: i === 200 || i === 295 ? updatedAt : null,
            };
        });
        for (let i = 0; i < turnRows.length; i += 150) {
            await db.sessionTurn.createMany({ data: turnRows.slice(i, i + 150) });
        }

        const headers = {
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            'x-test-user-id': account.id,
        };

        try {
            // 1. Cold open with initialTranscript=main: returns only turns overlapping loaded messages + unfinished + latest.
            let turnFindManyRows = 0;
            const stopObs = observeSqliteRequests({
                after: (req, res) => {
                    if (req.model === 'SessionTurn' && req.action === 'findMany' && Array.isArray(res)) {
                        turnFindManyRows += res.length;
                    }
                },
            });
            const openRes = await app.inject({
                method: 'POST',
                url: '/v2/sessions/read-batch?initialTranscript=main',
                headers,
                payload: { sessionIds: [sessionId], includeSnapshot: true, includeTurns: true, includeMessages: false },
            });
            stopObs();

            expect(openRes.statusCode).toBe(200);
            const openParsed = SessionReadBatchResponseV1Schema.parse(openRes.json());
            const openRow = openParsed.results[0]!;
            expect(openRow.messages?.status).toBe(200);
            expect(openRow.turns?.status).toBe(200);
            const loadedMsgs = openRow.messages?.status === 200 ? openRow.messages.body.messages : [];
            expect(loadedMsgs.length).toBeGreaterThan(0);
            const minLoadedSeq = Math.min(...loadedMsgs.map(m => m.seq));
            const maxLoadedSeq = Math.max(...loadedMsgs.map(m => m.seq));
            const openTurns = openRow.turns?.status === 200 ? openRow.turns.body.turns : [];

            // Must NOT return all 300 turns!
            expect(openTurns.length).toBeLessThan(totalTurns);
            expect(turnFindManyRows).toBeLessThan(totalTurns);
            // Must include the far-older unfinished waiting turn (turn-10) with exact turnNumber 11!
            expect(openTurns.find(t => t.turnId === 'turn-10')?.turnNumber).toBe(11);
            // Must include active turn-299 with exact turnNumber 300 and latestTurnAuthorityInput!
            expect(openTurns.find(t => t.turnId === 'turn-299')?.turnNumber).toBe(300);
            expect(openRow.turns?.status === 200 ? openRow.turns.body.latestTurnAuthorityInput : undefined).toEqual({
                turnId: 'turn-299',
                localId: 'local-active',
                observedAt: 300_500,
            });
            // Every turn overlapping [minLoadedSeq, maxLoadedSeq] must be present.
            const expectedFirstLoadedTurn = Math.floor((minLoadedSeq - 1) / 2);
            const expectedLastLoadedTurn = Math.floor((maxLoadedSeq - 1) / 2);
            expect(openTurns.find(t => t.turnId === `turn-${expectedFirstLoadedTurn}`)?.turnNumber).toBe(expectedFirstLoadedTurn + 1);
            expect(openTurns.find(t => t.turnId === `turn-${expectedLastLoadedTurn}`)?.turnNumber).toBe(expectedLastLoadedTurn + 1);
            // Server detail rollbackEligibleTurnStarts still includes turn-200 (seq 401) even though outside loaded messages!
            expect(openRow.detail?.status === 200 ? openRow.detail.body.session.rollbackEligibleTurnStarts : []).toEqual(
                expect.arrayContaining([401, 591]),
            );

            // 2. Cold OfficeFileAnswer targeted turnIds read (no transcript loaded, no full history read).
            turnFindManyRows = 0;
            const stopObs2 = observeSqliteRequests({
                after: (req, res) => {
                    if (req.model === 'SessionTurn' && req.action === 'findMany' && Array.isArray(res)) {
                        turnFindManyRows += res.length;
                    }
                },
            });
            const targetedRes = await app.inject({
                method: 'POST',
                url: '/v2/sessions/read-batch',
                headers,
                payload: {
                    sessionIds: [sessionId],
                    includeSnapshot: true,
                    includeTurns: true,
                    includeMessages: false,
                    turnIds: ['turn-5'],
                },
            });
            stopObs2();

            expect(targetedRes.statusCode).toBe(200);
            const targetedParsed = SessionReadBatchResponseV1Schema.parse(targetedRes.json());
            const targetedRow = targetedParsed.results[0]!;
            expect(targetedRow.messages).toBeUndefined();
            expect(targetedRow.turns?.status).toBe(200);
            const targetedTurns = targetedRow.turns?.status === 200 ? targetedRow.turns.body.turns : [];
            expect(targetedTurns.map(t => ({ id: t.turnId, n: t.turnNumber }))).toEqual([
                { id: 'turn-5', n: 6 },
                { id: 'turn-299', n: 300 },
            ]);
            expect(targetedRow.turns?.status === 200 ? targetedRow.turns.body.latestTurnAuthorityInput : undefined).toEqual({
                turnId: 'turn-299',
                localId: 'local-active',
                observedAt: 300_500,
            });
            expect(turnFindManyRows).toBe(2);

            // 3. Plain full read without initialTranscript or turnIds still returns all 300 turns with exact turnNumber.
            const fullRes = await app.inject({
                method: 'POST',
                url: '/v2/sessions/read-batch',
                headers,
                payload: { sessionIds: [sessionId], includeSnapshot: true, includeTurns: true, includeMessages: false },
            });
            expect(fullRes.statusCode).toBe(200);
            const fullParsed = SessionReadBatchResponseV1Schema.parse(fullRes.json());
            const fullTurns = fullParsed.results[0]?.turns?.status === 200 ? fullParsed.results[0].turns.body.turns : [];
            expect(fullTurns).toHaveLength(totalTurns);
            expect(fullTurns[0]?.turnNumber).toBe(1);
            expect(fullTurns[totalTurns - 1]?.turnNumber).toBe(totalTurns);
        } finally {
            await app.close();
        }
    }, 60_000);

    it('batches sparse explicit turnIds ordinals (2 vs 20, ties and no-ties, and >999 bind crossing) with Q(20) - Q(2) = 0', async () => {
        const app = createAuthenticatedTestApp();
        registerSessionReadBatchRoute(app);
        await app.ready();

        const account = await db.account.create({
            data: { publicKey: `wt-sparse-${randomUUID()}`, encryptionMode: 'plain' },
        });
        const sessionId = randomUUID();
        const totalTurns = 1_050;
        const now = Date.now();
        await db.session.create({
            data: {
                id: sessionId,
                accountId: account.id,
                tag: `wt-sparse-${randomUUID()}`,
                encryptionMode: 'plain',
                metadata: JSON.stringify({ t: 'plain', v: { path: '/work/repo', host: 'dev', flavor: 'claude' } }),
                seq: totalTurns * 2,
                active: true,
                lastActiveAt: new Date(now),
                latestTurnId: `turn-1049`,
                latestTurnStatus: 'completed',
            },
        });

        // Seed 1,050 turns including tied startedAt clusters (e.g. indices 40..43 and 400..403 share startedAt with mixed-case/digit turnIds).
        const tieIdForOffset = (base: number, offset: number): string => {
            const labels = ['B', 'a', '10', '2'];
            return `turn-${String(base).padStart(4, '0')}-tie-${labels[offset]!}`;
        };
        const turnRows = Array.from({ length: totalTurns }, (_, i) => {
            const inTieA = i >= 40 && i < 44;
            const inTieB = i >= 400 && i < 404;
            const startedAt = inTieA
                ? BigInt(41 * 1_000)
                : inTieB
                    ? BigInt(401 * 1_000)
                    : BigInt((i + 1) * 1_000);
            const turnId = inTieA
                ? tieIdForOffset(40, i - 40)
                : inTieB
                    ? tieIdForOffset(400, i - 400)
                    : `turn-${i}`;
            const updatedAt = startedAt + 500n;
            return {
                id: randomUUID(),
                sessionId,
                turnId,
                status: 'completed',
                startedAt,
                updatedAt,
                terminalAt: updatedAt,
                transcriptAnchorsJson: JSON.stringify({ startUserMessageSeq: i * 2 + 1, finalAssistantMessageSeq: i * 2 + 2 }),
                transcriptAnchorProjectionVersion: 1,
                transcriptAnchorMinSeq: i * 2 + 1,
                transcriptAnchorMaxSeq: i * 2 + 2,
            };
        });
        for (let i = 0; i < turnRows.length; i += 150) {
            await db.sessionTurn.createMany({ data: turnRows.slice(i, i + 150) });
        }

        const headers = {
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            'x-test-user-id': account.id,
        };

        try {
            // Reference full unwindowed numbering from the canonical full-read path.
            const fullRes = await app.inject({
                method: 'POST',
                url: '/v2/sessions/read-batch',
                headers,
                payload: { sessionIds: [sessionId], includeSnapshot: true, includeTurns: true, includeMessages: false },
            });
            expect(fullRes.statusCode).toBe(200);
            const fullParsed = SessionReadBatchResponseV1Schema.parse(fullRes.json());
            const fullTurns = fullParsed.results[0]?.turns?.status === 200 ? fullParsed.results[0].turns.body.turns : [];
            expect(fullTurns).toHaveLength(totalTurns);
            const expectedNumberById = new Map(fullTurns.map(t => [t.turnId, t.turnNumber] as const));

            const runSparse = async (turnIds: readonly string[]) => {
                let totalSql = 0;
                let turnOrdinalSql = 0;
                const stopObs = observeSqliteRequests({
                    after: (req) => {
                        totalSql += 1;
                        if (
                            (req.model === 'SessionTurn' && (req.action === 'count' || req.action === 'groupBy'))
                            || (req.rawSql && req.rawSql.includes('"SessionTurn"'))
                        ) {
                            turnOrdinalSql += 1;
                        }
                    },
                });
                const res = await app.inject({
                    method: 'POST',
                    url: '/v2/sessions/read-batch',
                    headers,
                    payload: {
                        sessionIds: [sessionId],
                        includeSnapshot: true,
                        includeTurns: true,
                        includeMessages: false,
                        turnIds: [...turnIds],
                    },
                });
                stopObs();
                expect(res.statusCode).toBe(200);
                const parsed = SessionReadBatchResponseV1Schema.parse(res.json());
                const turns = parsed.results[0]?.turns?.status === 200 ? parsed.results[0].turns.body.turns : [];
                for (const turn of turns) {
                    expect(turn.turnNumber).toBe(expectedNumberById.get(turn.turnId));
                }
                return { turns, totalSql, turnOrdinalSql };
            };

            // 1. Paired 2 vs 20 sparse non-tied turnIds: Q(20) - Q(2) = 0!
            const noTie2Ids = ['turn-5', 'turn-800'];
            const noTie20Ids = Array.from({ length: 20 }, (_, i) => `turn-${10 + i * 50}`);
            const noTie2 = await runSparse(noTie2Ids);
            const noTie20 = await runSparse(noTie20Ids);
            expect(noTie2.turns.length).toBeGreaterThanOrEqual(2);
            expect(noTie20.turns.length).toBeGreaterThanOrEqual(20);
            expect({ q2: noTie2.totalSql, q20: noTie20.totalSql, delta: noTie20.totalSql - noTie2.totalSql }).toEqual({
                q2: noTie2.totalSql,
                q20: noTie2.totalSql,
                delta: 0,
            });
            expect(noTie20.turnOrdinalSql).toBe(1);

            // 2. Paired 2 vs 20 sparse turnIds including tied startedAt clusters: Q(20) - Q(2) = 0 and exact tie order!
            const tie2Ids = [tieIdForOffset(40, 1), tieIdForOffset(400, 3)];
            const tie20Ids = [
                tieIdForOffset(40, 0), tieIdForOffset(40, 1), tieIdForOffset(40, 2), tieIdForOffset(40, 3),
                tieIdForOffset(400, 0), tieIdForOffset(400, 1), tieIdForOffset(400, 2), tieIdForOffset(400, 3),
                ...Array.from({ length: 12 }, (_, i) => `turn-${100 + i * 50}`),
            ];
            const tie2 = await runSparse(tie2Ids);
            const tie20 = await runSparse(tie20Ids);
            expect({ q2: tie2.totalSql, q20: tie20.totalSql, delta: tie20.totalSql - tie2.totalSql }).toEqual({
                q2: tie2.totalSql,
                q20: tie2.totalSql,
                delta: 0,
            });
            expect(tie20.turnOrdinalSql).toBe(1);

            // 3. Cross the SQLite 999 bind limit (>999 sparse explicit turnIds) with exact turnNumber parity!
            const crossIds = turnRows.slice(0, 1_005).map(r => r.turnId);
            const cross = await runSparse(crossIds);
            expect(cross.turns.length).toBeGreaterThanOrEqual(1_005);
            expect(cross.turnOrdinalSql).toBe(2);
        } finally {
            await app.close();
        }
    }, 60_000);
});
