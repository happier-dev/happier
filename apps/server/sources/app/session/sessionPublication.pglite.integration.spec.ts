import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { applyPostgresMigrations } from "../../../scripts/prismaMigrations";
import { db, initDbPglite, shutdownDbPglite } from "@/storage/db";
import { inTx, transactionResult } from "@/storage/inTx";
import { applyEnvValues, restoreEnv, snapshotEnv } from "@/testkit/env";
import { createPresentUserSessionAccessAuthentication } from "./access/sessionAccessAuthentication.testkit";
import { deleteSessionAccessGrantInTx } from "./access/sessionAccessGrantService";
import { mutateSessionBoard } from "./board/service";
import {
    initializeSessionSystemRecordsProtocolV1Activation,
    resetSessionSystemRecordsProtocolV1ActivationForTests,
} from "./systemRecords/sessionSystemRecordProtocolContract";
import { applySessionTurnMutation, updateSessionMetadata } from "./sessionWriteService";
import { applyPendingSessionStateChange } from "./pending/applyPendingSessionStateChange";
import { isSessionSystemRecordUnchangedHintV1 } from "@happier-dev/protocol/sessions/board/changeHint";
import { UpdateContainerSchema } from "@happier-dev/protocol/updates";
import { eventRouter } from "@/app/events/eventRouter";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { changesRoutes } from "@/app/api/routes/changes/changesRoutes";
import { markAccountChanged, markAccountsChanged, markSessionAccountsChanged } from "@/app/changes/markAccountChanged";
import { acquireSessionAccountCursorLocksInTx } from "./changeTracking/acquireSessionAccountCursorLocksInTx";

describe("Session and Account publication on PGlite", () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let initialized = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), "happier-session-publication-pglite-"));
        const databaseDir = join(root, "pglite");
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), "prisma/migrations") });
        } finally {
            await database.close();
        }
        applyEnvValues({
            HAPPIER_FEATURE_SESSIONS_BOARD__ENABLED: "1",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_DB_PROVIDER: "pglite",
            HAPPY_DB_PROVIDER: "pglite",
            HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir,
            HAPPY_SERVER_LIGHT_DB_DIR: databaseDir,
        });
        await initDbPglite();
        initialized = true;
        await db.$connect();
        await expect(initializeSessionSystemRecordsProtocolV1Activation(db)).resolves.toBe(true);
    }, 120_000);

    afterAll(async () => {
        resetSessionSystemRecordsProtocolV1ActivationForTests();
        try {
            if (initialized) await shutdownDbPglite();
        } finally {
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    it("commits a Turn, receipt and Session cursor, then replays without republishing", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}",
        } });
        const params = {
            actorUserId: account.id,
            authentication: createPresentUserSessionAccessAuthentication(),
            mutation: { v: 1, sessionId: session.id, mutationId: randomUUID(), turnId: randomUUID(),
                action: "begin", observedAt: 100 },
        } as const;
        expect(await applySessionTurnMutation(params)).toMatchObject({
            ok: true, didApply: true, latestTurnStatus: "in_progress", recipientCursors: [{ accountId: account.id, cursor: 1 }],
        });
        expect(await db.sessionTurn.findUniqueOrThrow({ where: { sessionId_turnId: {
            sessionId: session.id, turnId: params.mutation.turnId,
        } } })).toMatchObject({ status: "in_progress", startedAt: 100n });
        expect(await db.sessionTurnMutationReceipt.findUniqueOrThrow({ where: { sessionId_mutationId: {
            sessionId: session.id, mutationId: params.mutation.mutationId,
        } } })).toMatchObject({ decision: "applied", observedAt: 100n });
        expect(await db.accountChange.findMany({ where: { accountId: account.id },
            select: { kind: true, entityId: true, sessionId: true, cursor: true } }))
            .toEqual([{ kind: "session", entityId: session.id, sessionId: session.id, cursor: 1 }]);
        expect(await applySessionTurnMutation(params)).toMatchObject({ ok: true, didApply: false });
        expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).toEqual({ seq: 1 });
    });

    it("publishes batch and hinted point changes with PostgreSQL coalescing semantics", async () => {
        const accounts = await Promise.all([0, 1].map(() => db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
        })));
        const accountIds = accounts.map(account => account.id).sort();
        const session = await db.session.create({ data: {
            accountId: accountIds[0], tag: randomUUID(), encryptionMode: "plain", metadata: "{}",
        } });
        const cursors = await inTx(async tx => {
            const batch = await markAccountsChanged(tx, { accountIds, entityId: "settings" });
            const sessions = await markSessionAccountsChanged(tx, new Map([[session.id, accountIds]]));
            const point = await markAccountChanged(tx, {
                accountId: accountIds[0], kind: "account", entityId: "hinted", hint: { keys: ["theme"] },
            });
            return transactionResult(() => [...batch, ...sessions, point].map(row => ({
                accountId: row.accountId, cursor: row.resolveCursor(),
            })));
        });
        expect(cursors).toEqual([
            ...accountIds.map(accountId => ({ accountId, cursor: 1 })),
            ...accountIds.map(accountId => ({ accountId, cursor: 2 })),
            { accountId: accountIds[0], cursor: 3 },
        ]);
        expect(await db.accountChange.findMany({ where: { accountId: accountIds[0] }, orderBy: { cursor: "asc" },
            select: { kind: true, entityId: true, cursor: true, hint: true, sessionId: true } }))
            .toEqual([
                { kind: "account", entityId: "settings", cursor: 1, hint: null, sessionId: null },
                { kind: "session", entityId: session.id, cursor: 2, sessionId: session.id,
                    // The first row of a Session states what no later row has changed since.
                    hint: { followReceiverAvailabilityChanged: false, workflowOriginUnchangedSinceCursor: 1 } },
                { kind: "account", entityId: "hinted", cursor: 3, hint: { keys: ["theme"] }, sessionId: null },
            ]);
    });

    it("preserves the first eligible Pending work cursor through coalescing", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}",
        } });
        const mark = (hint?: Record<string, unknown>) => inTx(tx => markAccountChanged(tx, {
            accountId: account.id, kind: 'session', entityId: session.id, hint,
        }));
        await mark({ pendingActivationRequestId: 'original', pendingVersion: 4, pendingCount: 1 });
        await mark();
        await mark({ metadataVersion: 5 });
        let change = await db.accountChange.findFirstOrThrow({ where: { accountId: account.id, entityId: session.id } });
        expect(change.hint).toMatchObject({
            metadataVersion: 5,
            pendingActivationHint: { requestId: 'original', pendingVersion: 4, afterCursor: 1 },
        });
        expect(change.cursor).toBe(3);
        await mark({ pendingActivationRequestId: 'newer', pendingVersion: 6, pendingCount: 1 });
        change = await db.accountChange.findFirstOrThrow({ where: { accountId: account.id, entityId: session.id } });
        expect(change.hint).toMatchObject({
            pendingActivationHint: { requestId: 'newer', pendingVersion: 6, afterCursor: change.cursor },
        });
    });

    it("invalidates Board records for edits and access loss during a turn, with no invalidation for ordinary Session row writes", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}",
        } });
        const editor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        await db.sessionGrant.create({ data: {
            principalKind: "account", sessionId: session.id, createdByAccountId: account.id, accountId: editor.id, accessLevel: "edit",
        } });
        const updates: unknown[] = [];
        // Socket.IO and HTTP authentication are the external boundaries; writes, cursors,
        // publication policy, changes serialization and hint admission remain real.
        eventRouter.setIo({ to: () => ({ emit: (_event: string, payload: unknown) => { updates.push(payload); }, disconnectSockets: () => {} }) });
        const app = createAuthenticatedTestApp();
        changesRoutes(app);
        try {
            const operations = [
                () => updateSessionMetadata({ actorUserId: account.id, sessionId: session.id,
                    authentication: createPresentUserSessionAccessAuthentication(), expectedVersion: 0,
                    metadataCiphertext: '{"label":"changed"}' }),
                () => applySessionTurnMutation({ actorUserId: account.id,
                    authentication: createPresentUserSessionAccessAuthentication(), mutation: {
                        v: 1, sessionId: session.id, mutationId: randomUUID(), turnId: randomUUID(), action: "begin", observedAt: 100,
                    } }),
                async () => {
                    const pending = await inTx(tx => applyPendingSessionStateChange({
                        tx, sessionId: session.id, pendingCountDelta: 1,
                        meaningfulActivityAt: new Date(200),
                        activationTarget: { accountId: account.id, requestId: "pending-request" },
                    }));
                    expect(pending).toMatchObject({ pendingVersion: 1, pendingCount: 1 });
                    return { ok: true };
                },
            ];
            for (const operation of operations) {
                updates.length = 0;
                expect(await operation()).toMatchObject({ ok: true });
                const wakes = updates.map(update => UpdateContainerSchema.parse(update).body)
                    .filter(body => body.t === "account-change");
                expect(wakes.length).toBeGreaterThan(0);
                for (const wake of wakes) expect(wake.sessionSystemRecords).toEqual([]);
                const change = await db.accountChange.findFirstOrThrow({ where: { accountId: account.id, kind: "session", entityId: session.id } });
                expect(isSessionSystemRecordUnchangedHintV1(change.hint)).toBe(true);
                const response = await app.inject({ method: "GET", url: `/v2/changes?after=0&sessionId=${session.id}`,
                    headers: { "x-test-user-id": account.id } });
                expect(response.statusCode).toBe(200);
                const body = response.json();
                expect(body.changes).toHaveLength(1);
                expect(body.changes[0].hint.pendingExecutionRunIds).toEqual([]);
                expect(isSessionSystemRecordUnchangedHintV1(body.changes[0].hint)).toBe(true);
            }

            updates.length = 0;
            const edited = await mutateSessionBoard({
                actorUserId: editor.id, sessionId: session.id,
                authentication: createPresentUserSessionAccessAuthentication(),
                mutation: {
                    operation: "update_layout", expectedLayoutRevision: null,
                    layoutContent: { t: "plain", v: { v: 1, tabs: [] } },
                },
            });
            expect(edited.ok, JSON.stringify(edited)).toBe(true);
            expect(updates.map(update => UpdateContainerSchema.parse(update).body)).toContainEqual(expect.objectContaining({
                t: "account-change", sessionSystemRecords: [{
                    sessionId: session.id, address: { owner: "host", namespace: "surface", kind: "layout.v1", localId: "layout" },
                }],
            }));

            updates.length = 0;
            expect(await inTx(tx => deleteSessionAccessGrantInTx(tx, {
                actorAccountId: account.id, sessionId: session.id, subject: { kind: "account", accountId: editor.id },
                authentication: createPresentUserSessionAccessAuthentication(),
            }))).toMatchObject({ ok: true, changed: true });
            const accessWakes = updates.map(update => UpdateContainerSchema.parse(update).body)
                .filter(body => body.t === "account-change");
            expect(accessWakes).toContainEqual(expect.objectContaining({
                sessionSystemRecords: [{ sessionId: session.id }],
            }));
        } finally {
            eventRouter.clearIo();
            await app.close();
        }
    });

    it("executes the Session resource fence on the PostgreSQL-compatible engine", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}",
        } });
        const fencedSessions: unknown[] = [];
        await inTx(async tx => {
            // Observe the real SQL-driver boundary: PGlite has one connection,
            // so a competing connection cannot independently probe row locks.
            const observed = new Proxy(tx, {
                get(target, property, receiver) {
                    if (property !== "$queryRawUnsafe") return Reflect.get(target, property, receiver);
                    return async (query: string, ...values: unknown[]) => {
                        const rows = await target.$queryRawUnsafe(query, ...values);
                        if (query.includes('FROM "Session"') && query.includes("FOR NO KEY UPDATE")) fencedSessions.push(rows);
                        return rows;
                    };
                },
            });
            expect(await acquireSessionAccountCursorLocksInTx(observed, [session.id])).toEqual([account.id]);
        });
        expect(fencedSessions).toMatchObject([[{ projectionSessionIds: [session.id], lockedSessionCount: 1, presentAccountIds: [account.id] }]]);
    });
});
