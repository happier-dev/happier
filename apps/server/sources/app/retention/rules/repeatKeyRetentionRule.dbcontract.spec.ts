import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { readRetentionPolicyFromEnv } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { runRetentionSweep } from "@/app/retention/runtime/runRetentionSweep";
import { db, initDbMysql, initDbPostgres } from "@/storage/db";

function resolveContractProvider(): "postgres" | "mysql" {
    const raw = (process.env.HAPPIER_DB_PROVIDER ?? process.env.HAPPY_DB_PROVIDER ?? "postgres")
        .toString()
        .trim()
        .toLowerCase();
    if (raw === "postgres" || raw === "postgresql") return "postgres";
    if (raw === "mysql") return "mysql";
    throw new Error(`Unsupported contract provider: ${raw}`);
}

describe("RepeatKey intrinsic-expiry provider contract", () => {
    const provider = resolveContractProvider();
    const prefixes = new Set<string>();
    let connected = false;

    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL");
        if (provider === "mysql") await initDbMysql();
        else initDbPostgres();
        await db.$connect();
        connected = true;
    });

    afterEach(async () => {
        if (!connected) return;
        for (const prefix of prefixes) {
            await db.repeatKey.deleteMany({
                where: { key: { startsWith: prefix } },
            });
        }
        prefixes.clear();
    });

    afterAll(async () => {
        if (connected) await db.$disconnect();
    });

    it("reclaims each expired row once across concurrent sweep instances and preserves live rows", async () => {
        const now = new Date("2026-08-29T12:00:00.000Z");
        const prefix = `repeat-retention-${provider}-${randomUUID()}`;
        prefixes.add(prefix);
        await db.repeatKey.createMany({
            data: [
                ...Array.from({ length: 10 }, (_, index) => ({
                    key: `${prefix}-expired-${index}`,
                    value: "expired",
                    expiresAt: new Date(now.getTime() - index - 1),
                })),
                { key: `${prefix}-boundary`, value: "boundary", expiresAt: now },
                { key: `${prefix}-live`, value: "live", expiresAt: new Date(now.getTime() + 60_000) },
            ],
        });
        const env = {};
        const policy = readRetentionPolicyFromEnv(env);
        const run = () => runRetentionSweep({ policy, env, now, scheduled: true });

        const results = await Promise.all([run(), run()]);

        expect(results.reduce((sum, result) => sum + (result.details.repeatKeys?.removed ?? 0), 0)).toBe(11);
        const exhausted = await run();
        expect(exhausted.details.repeatKeys).toMatchObject({ removed: 0, moreRemain: false });
        expect(await db.repeatKey.findMany({
            where: { key: { startsWith: prefix } },
            select: { key: true },
        })).toEqual([{ key: `${prefix}-live` }]);
    });
});
