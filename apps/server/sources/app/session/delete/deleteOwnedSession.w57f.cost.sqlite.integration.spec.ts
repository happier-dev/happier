import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { deleteOwnedSession } from "./deleteOwnedSession";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("W57-F Seam D: Owned-session deletion cost contract", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w57f-seamd-",
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 300_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    afterEach(async () => {
        await db.sessionFollowEdge.deleteMany();
        await db.accessKey.deleteMany();
        await db.usageReport.deleteMany();
        await db.sessionMessage.deleteMany();
        await db.session.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    it("eliminates duplicate follow-edge, recipient, cursor-lock, and runner-activation queries in deleteOwnedSession", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: `w57f-del-${randomUUID()}`, metadata: "{}", active: false },
        });
        await db.sessionMessage.create({
            data: {
                sessionId: session.id,
                seq: 1,
                content: { t: "plain", v: { role: "user", content: { type: "text", text: "hi" } } },
            },
        });
        await db.usageReport.create({
            data: { key: `ur-${randomUUID()}`, accountId: owner.id, sessionId: session.id, data: { tokens: { total: 0 }, cost: { total: 0 } } },
        });

        const del = await captureSqlTelemetry(() =>
            deleteOwnedSession({
                sessionId: session.id,
                ownerAccountId: owner.id,
                reason: "user_request",
            }),
        );
        expect(del.result).toEqual({ ok: true });
        expect(await db.session.findUnique({ where: { id: session.id } })).toBeNull();

        const delMetrics = {
            sql: del.summary!.sqlCount,
            orm: del.summary!.ormCount,
            followEdgeSelects: countTableVerb(del.summary!, "SELECT", "SessionFollowEdge"),
            runnerSelects: countTableVerb(del.summary!, "SELECT", "EphemeralRunnerActivation"),
            sessionShareSelects: countTableVerb(del.summary!, "SELECT", "SessionShare"),
            sessionSelects: countTableVerb(del.summary!, "SELECT", "Session"),
        };
        console.log("[W57F-METRIC] SeamD deleteOwnedSession:", JSON.stringify(delMetrics));

        expect(delMetrics.followEdgeSelects).toBeLessThanOrEqual(2);
        expect(delMetrics.runnerSelects).toBe(1);
        expect(delMetrics.sessionShareSelects).toBeLessThanOrEqual(2);
    });
});
