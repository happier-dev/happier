import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, getDbProviderFromEnv, initDbMysql, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { readActiveTeamMembershipsInTx } from "./actorContext";

describe("Team membership batch database contract", () => {
    let sqlite: LightSqliteHarness | undefined;
    let connected = false;

    beforeAll(async () => {
        const provider = getDbProviderFromEnv(process.env, "postgres");
        if (provider === "sqlite") {
            sqlite = await createLightSqliteHarness({ tempDirPrefix: "happier-membership-batch-", initAuth: false });
            return;
        }
        if (provider !== "postgres" && provider !== "mysql") throw new Error(`Unsupported contract provider: ${provider}`);
        const testUrl = provider === "postgres"
            ? process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            : process.env.HAPPIER_TEST_MYSQL_DATABASE_URL;
        if (!process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID || !testUrl || process.env.DATABASE_URL !== testUrl) {
            throw new Error("Run with a disposable DB-contract container");
        }
        if (provider === "mysql") await initDbMysql();
        else initDbPostgres();
        connected = true;
        await db.$connect();
    }, 180_000);

    afterAll(async () => {
        if (sqlite) await sqlite.close();
        else if (connected) await shutdownDbClient();
    });

    it.each([497, 498, 1_000])("returns exactly the requested active pairs from a batch of %i", async (size) => {
        const first = await db.team.create({ data: { name: "First Team" } });
        const last = await db.team.create({ data: { name: "Last Team" } });
        const alice = await db.account.create({ data: { encryptionMode: "plain" } });
        const bob = await db.account.create({ data: { encryptionMode: "plain" } });
        const suspended = await db.account.create({ data: { encryptionMode: "plain", status: "suspended" } });
        await db.teamMembership.createMany({ data: [
            { teamId: first.id, accountId: alice.id, role: "member" },
            { teamId: first.id, accountId: bob.id, role: "member", status: "suspended" },
            { teamId: first.id, accountId: suspended.id, role: "member" },
            { teamId: last.id, accountId: alice.id, role: "member" },
            { teamId: last.id, accountId: bob.id, role: "member" },
        ] });
        const prefix = randomUUID();
        const memberships = [
            { teamId: first.id, accountId: alice.id },
            { teamId: first.id, accountId: bob.id },
            { teamId: first.id, accountId: suspended.id },
            ...Array.from({ length: size - 4 }, (_, index) => ({
                teamId: `${prefix}-team-${index}`,
                accountId: `${prefix}-account-${index}`,
            })),
            { teamId: last.id, accountId: bob.id },
        ];

        const active = await inReadSnapshot(tx => readActiveTeamMembershipsInTx(tx, { memberships }));

        expect(active).toEqual(new Map([[first.id, new Set([alice.id])], [last.id, new Set([bob.id])]]));
    });
});
