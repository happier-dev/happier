import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PersistedPersonalFollowOnceV1Schema } from "@happier-dev/protocol/sessions/follow/accountFollow";
import { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } from "@happier-dev/protocol/sessions/follow/changes";
import { SESSION_FOLLOW_ZERO_FRONTIER_V1 } from "@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { observePrismaRequests, selectsField } from "@/testkit/observeSqliteRequests";
import { applyViewerMarkReadBatch, applyViewerMarkReadBatchInTx } from "./readState";

describe("Viewer mark-read batches", () => {
    let database: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let statements: string[] | undefined;
    const observe = (sql: string) => statements?.push(sql.trimStart());
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        database = await createDatabaseIntegrationHarness({
            tempDirPrefix: "viewer-mark-read-", initAuth: false,
            onSqliteStatementAttempt: observe, onPostgresStatement: ({ query }) => { observe(query); },
        });
    }, 180_000);
    afterAll(async () => { await database?.close(); });

    const fulfilled = (turnId: string) => JSON.stringify(PersistedPersonalFollowOnceV1Schema.parse({
        v: 1, state: "fulfilled", once: { kind: "turn_finished", sourceTurnId: turnId },
        baseline: SESSION_FOLLOW_ZERO_FRONTIER_V1, occurrence: { event: "ready", agentStateVersion: 1, turnId },
    }));
    const armed = JSON.stringify(PersistedPersonalFollowOnceV1Schema.parse({
        v: 1, state: "armed", once: { kind: "turn_finished", sourceTurnId: "next" }, baseline: SESSION_FOLLOW_ZERO_FRONTIER_V1,
    }));

    async function seedSessions(accountId: string, count: number, lastViewedSessionSeq: number) {
        const sessionIds = Array.from({ length: count }, () => randomUUID());
        await db.session.createMany({ data: sessionIds.map(id => ({
            id, accountId, tag: id, metadata: "{}", seq: 5, currentStorageState: "hosted", active: true,
        })) });
        await db.accountSessionReadState.createMany({ data: sessionIds.map(sessionId => ({ accountId, sessionId, lastViewedSessionSeq })) });
        return sessionIds;
    }

    it("clears fulfilled requests by storage chunk and publishes one Account change", async () => {
        const measurements = [];
        for (const count of [2, 20, 1001]) {
            const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
            const sessionIds = await seedSessions(accountId, count, 5);
            await db.accountSessionFollow.createMany({ data: sessionIds.map(sessionId => ({ accountId, sessionId, notifyOnce: fulfilled(sessionId) })) });

            const sql: string[] = [];
            statements = sql;
            let results;
            try {
                results = await inTx(tx => applyViewerMarkReadBatchInTx(tx, { accountId, sessionIds, authentication }));
            } finally { statements = undefined; }
            expect([...results.values()]).toEqual(sessionIds.map(() => ({ ok: true })));
            expect(await db.accountSessionFollow.count({ where: { accountId, notifyOnce: null } })).toBe(count);
            const change = await db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
                accountId, kind: "account", entityId: ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID,
            } }, select: { cursor: true } });
            measurements.push({
                count, total: sql.length, follow: sql.filter(query => /\bAccountSessionFollow\b/.test(query)).length,
                // PostgreSQL folds the statement budget into BEGIN after reading its setting the first time.
                operation: sql.filter(query => !/^(?:SHOW|SET LOCAL) statement_timeout\b/i.test(query)).length,
                cursor: change.cursor,
            });
        }
        expect(measurements.map(({ cursor }) => cursor)).toEqual([1, 1, 1]);
        // The harness reports the statements of SQLite and PostgreSQL only.
        if (process.env.HAPPIER_DB_PROVIDER === "mysql") return;
        console.info("Viewer mark-read statement counts", measurements);
        expect(measurements.map(({ count, follow }) => ({ count, follow }))).toEqual([
            { count: 2, follow: 2 },
            { count: 20, follow: 2 },
            { count: 1001, follow: 5 },
        ]);
        expect(measurements[1]?.operation).toBe(measurements[0]?.operation);
    });

    it("clears only Sessions caught up to the newest answer and creates a first read row", async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
        const sessionIds = await seedSessions(accountId, 3, 0);
        const cleared = sessionIds[0]!;
        const stillUnread = sessionIds[1]!;
        const firstRead = sessionIds[2]!;
        const unreadSince = new Date("2026-01-01T00:00:00Z");
        await db.accountSessionReadState.updateMany({
            where: { accountId, sessionId: { in: [cleared, stillUnread] } }, data: { unreadSince },
        });
        await db.accountSessionReadState.delete({
            where: { accountId_sessionId: { accountId, sessionId: firstRead } },
        });

        const results = await applyViewerMarkReadBatch({
            accountId, sessionIds, authentication,
            shownSessionSeqs: new Map([[cleared, 5], [stillUnread, 3], [firstRead, 2]]),
        });
        expect([...results.values()].map(result => result.ok)).toEqual([true, true, true]);
        const rows = await db.accountSessionReadState.findMany({
            where: { accountId }, select: { sessionId: true, lastViewedSessionSeq: true, unreadSince: true },
        });
        expect(new Map(rows.map(row => [row.sessionId, row]))).toEqual(new Map([
            [cleared, { sessionId: cleared, lastViewedSessionSeq: 5, unreadSince: null }],
            [stillUnread, { sessionId: stillUnread, lastViewedSessionSeq: 3, unreadSince }],
            [firstRead, { sessionId: firstRead, lastViewedSessionSeq: 2, unreadSince: expect.any(Date) }],
        ]));
    });

    it("keeps a replaced request and a newer cursor while applying the other marks", async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
        const foreign = await db.account.create({ data: { encryptionMode: "plain" } });
        const [replaced, cleared, pending] = await seedSessions(accountId, 3, 0);
        const [refused] = await seedSessions(foreign.id, 1, 0);
        const replacement = fulfilled(cleared!);
        await db.accountSessionFollow.createMany({ data: [
            { accountId, sessionId: replaced!, notifyOnce: fulfilled(replaced!) },
            { accountId, sessionId: cleared!, notifyOnce: replacement },
            { accountId, sessionId: pending!, notifyOnce: armed },
            { accountId, sessionId: refused!, notifyOnce: fulfilled(refused!) },
        ] });
        const sessionIds = [replaced!, cleared!, pending!, refused!, randomUUID()];
        const results = await inTx(async tx => {
            let replacedOnce = false;
            let movedCursor = false;
            // Put writes at the storage boundary after the old values have been read.
            const stop = observePrismaRequests(db, { async after(request) {
                if (request.model !== "Session" || request.action !== "findMany") return;
                if (selectsField(request, "accountFollows") && !replacedOnce) {
                    replacedOnce = true;
                    await tx.accountSessionFollow.updateMany({
                        where: { accountId, sessionId: replaced! }, data: { notifyOnce: replacement },
                    });
                }
                if (selectsField(request, "accountReadStates") && !movedCursor) {
                    movedCursor = true;
                    await tx.accountSessionReadState.updateMany({
                        where: { accountId, sessionId: replaced! }, data: { lastViewedSessionSeq: 6 },
                    });
                }
            } });
            try { return await applyViewerMarkReadBatchInTx(tx, { accountId, sessionIds, authentication }); }
            finally { stop(); }
        });
        expect([...results.entries()].sort()).toEqual(sessionIds.map((id, i) =>
            [id, i < 3 ? { ok: true } : { ok: false, error: "forbidden" }]).sort());
        const follows = await db.accountSessionFollow.findMany({ where: { accountId } });
        expect(new Map(follows.map(row => [row.sessionId, row.notifyOnce]))).toEqual(new Map([
            [replaced, replacement], [cleared, null], [pending, armed], [refused, fulfilled(refused!)],
        ]));
        const cursors = await db.accountSessionReadState.findMany({ where: { accountId } });
        expect(new Map(cursors.map(row => [row.sessionId, row.lastViewedSessionSeq]))).toEqual(new Map([
            [replaced, 6], [cleared, 5], [pending, 5],
        ]));

        const sql: string[] = [];
        statements = sql;
        try {
            await inTx(tx => applyViewerMarkReadBatchInTx(tx, { accountId, sessionIds: [cleared!, pending!, refused!], authentication }));
        } finally { statements = undefined; }
        expect(sql.filter(query => /^(?:UPDATE|INSERT|DELETE)\b/i.test(query))).toEqual([]);
    });
});
