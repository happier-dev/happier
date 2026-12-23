import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { enqueuePendingMessage } from "./pendingMessageService";

/**
 * W80 (P03 18:11Z ruling `1a`): Enqueueing a pending message must fold
 * `pendingQueueSeq` reservation + `pendingVersion`/`pendingCount` state update
 * into ONE `UPDATE "Session"` statement per enqueue (RED: 2 UPDATEs before
 * fold -> GREEN: 1 UPDATE after fold), preserving monotonic `pendingQueueSeq`
 * and `position`.
 */
describe("enqueuePendingMessage single Session UPDATE contract (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-pending-enqueue-single-update-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.sessionPendingMessage.deleteMany(),
            () => db.session.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("executes at most one UPDATE Session per enqueue while advancing pendingQueueSeq monotonically", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: `tag-${randomUUID()}`,
                metadata: "{}",
                encryptionMode: "plain",
                currentStorageState: "hosted",
            },
        });
        const authentication = createPresentUserSessionAccessAuthentication();

        const countSessionUpdates = (fingerprints: readonly Readonly<{ verb: string; table: string | null; count: number }>[] | undefined) =>
            (fingerprints ?? [])
                .filter((fp) => fp.verb.toUpperCase() === "UPDATE" && fp.table === "Session")
                .reduce((sum, fp) => sum + fp.count, 0);

        const firstRun = await captureSqlTelemetry(() => enqueuePendingMessage({
            actorUserId: account.id,
            sessionId: session.id,
            localId: `l1-${randomUUID()}`,
            content: { t: "plain", v: { role: "user", content: { type: "text", text: "one" } } },
            requestedAction: { v: 1, kind: "enqueue" },
            authentication,
        }));

        expect(firstRun.result).toMatchObject({ ok: true, didWrite: true, pendingCount: 1, pendingVersion: 1 });
        if (!firstRun.result.ok || !firstRun.result.didWrite || !("pending" in firstRun.result)) {
            throw new Error("expected enqueued pending row");
        }
        expect(firstRun.result.pending.position).toBe(1);
        // RED before fold: 2 UPDATE "Session" statements (T#11 reserveNextPendingQueuePosition + T#10 applyPendingSessionStateChange).
        // GREEN after fold: 1 UPDATE "Session" statement.
        expect(countSessionUpdates(firstRun.summary?.sqlFingerprints)).toBe(1);

        const secondRun = await captureSqlTelemetry(() => enqueuePendingMessage({
            actorUserId: account.id,
            sessionId: session.id,
            localId: `l2-${randomUUID()}`,
            content: { t: "plain", v: { role: "user", content: { type: "text", text: "two" } } },
            requestedAction: { v: 1, kind: "enqueue" },
            authentication,
        }));

        expect(secondRun.result).toMatchObject({ ok: true, didWrite: true, pendingCount: 2, pendingVersion: 2 });
        if (!secondRun.result.ok || !secondRun.result.didWrite || !("pending" in secondRun.result)) {
            throw new Error("expected enqueued pending row");
        }
        expect(secondRun.result.pending.position).toBe(2);
        expect(countSessionUpdates(secondRun.summary?.sqlFingerprints)).toBe(1);

        const persisted = await db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { pendingQueueSeq: true, pendingCount: true, pendingVersion: true },
        });
        expect(persisted).toEqual({ pendingQueueSeq: 2, pendingCount: 2, pendingVersion: 2 });
    });
});
