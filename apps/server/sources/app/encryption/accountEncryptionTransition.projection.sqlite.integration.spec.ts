import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { kvMutate } from "@/app/kv/kvMutate";
import { db } from "@/storage/db";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

const settings = "s".repeat(128 * 1024);

describe("Account encryption transition fence projection (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-account-fence-projection-" });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    it("reads currentness without selecting Account settings columns", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain", settings, settingsVersion: 7 },
            select: { id: true },
        });
        const queries: string[] = [];
        const client = await createDbMaintenanceClient("sqlite", harness.envBase.DATABASE_URL, {
            log: [{ emit: "event", level: "query" }],
        });
        onDbClientQuery(client, ({ query }) => { queries.push(query); });
        const readAccountSelects = () => queries.filter(query => /^\s*SELECT\b[\s\S]*\bFROM\s+[^\s,]*["`]Account["`]/i.test(query));
        const settingsColumn = /["`]settings["`]/;
        const settingsVersionColumn = /["`]settingsVersion["`]/;
        try {
            const fence = await client.$transaction(tx =>
                acquireAccountEncryptionTransitionFenceInTx(tx, account.id, "content"));
            expect(fence).toMatchObject({ status: "ready", account: { currentness: { encryptionMode: "plain" } } });
            const accountReads = readAccountSelects();
            expect(accountReads, queries.join("\n")).toHaveLength(1);
            expect(accountReads[0]).not.toMatch(settingsColumn);
            expect(accountReads[0]).not.toMatch(settingsVersionColumn);

            queries.length = 0;
            const withSettings = await client.$transaction(tx =>
                acquireAccountEncryptionTransitionFenceInTx(tx, account.id, "content", { includeSettings: true }));
            expect(withSettings).toMatchObject({ status: "ready", account: { settings, settingsVersion: 7 } });
            expect(readAccountSelects(), queries.join("\n")).toHaveLength(1);
            expect(readAccountSelects()[0]).toMatch(settingsColumn);
            expect(readAccountSelects()[0]).toMatch(settingsVersionColumn);
        } finally {
            await client.$disconnect();
        }
    });

    it("publishes a Todo index update without reading Account settings bytes", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain", settings, settingsVersion: 7 },
            select: { id: true },
        });
        const value = Buffer.from(JSON.stringify({ t: "plain", v: { undoneOrder: [], completedOrder: [] } })).toString("base64");
        let settingsBytes = 0;
        const stop = observeSqliteRequests({
            after(request, result) {
                if (request.model === "Account" && result && typeof result === "object"
                    && "settings" in result && typeof result.settings === "string") {
                    settingsBytes += Buffer.byteLength(result.settings);
                }
            },
        });
        try {
            expect(await kvMutate({ uid: account.id }, [{ key: "todo.index", value, version: -1 }],
                { supportsCurrentProtocol: true })).toMatchObject({ success: true });
        } finally {
            stop();
        }
        const change = await db.accountChange.findFirstOrThrow({ where: { accountId: account.id, kind: "kv" } });
        expect(change.hint).toEqual({ keys: ["todo.index"] });
        expect(settingsBytes).toBe(0);
    });
});
