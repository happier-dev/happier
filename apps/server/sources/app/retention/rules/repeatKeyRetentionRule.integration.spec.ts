import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { RetentionPolicy } from "@/app/retention/config/retentionPolicyTypes";
import { readRetentionPolicyFromEnv } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { runRetentionSweep } from "@/app/retention/runtime/runRetentionSweep";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createRepeatKeyRetentionRule } from "./repeatKeyRetentionRule";

const now = new Date("2026-08-29T12:00:00.000Z");
const expired = new Date(now.getTime() - 1);
const live = new Date(now.getTime() + 60_000);

function createPolicy(input: Readonly<{
    enabled: boolean;
    repeatKeys: RetentionPolicy["domains"]["repeatKeys"];
    dryRun?: boolean;
}>): RetentionPolicy {
    const keepForever = { mode: "keep_forever" as const };
    return {
        enabled: input.enabled,
        intervalMs: 60_000,
        batchSize: 100,
        dryRun: input.dryRun ?? false,
        maxDeletesPerRulePerRun: 100,
        domains: {
            sessions: keepForever,
            sessionSidechainMessages: keepForever,
            toolOutputs: keepForever,
            accountChanges: keepForever,
            usageEvents: keepForever,
            providerAccountUsageHistory: { mode: 'keep_forever' },
            voiceSessionLeases: keepForever,
            userFeedItems: keepForever,
            publicShareAccessLogs: keepForever,
            terminalAuthRequests: keepForever,
            accountAuthRequests: keepForever,
            authPairingSessions: keepForever,
            repeatKeys: input.repeatKeys,
            globalLocks: keepForever,
            automationRuns: keepForever,
            automationRunEvents: keepForever,
            homeAdministrationEvents: keepForever,
            reviews: keepForever,
        },
    };
}

async function createRows(prefix: string): Promise<void> {
    await db.repeatKey.createMany({
        data: [
            { key: `${prefix}-expired`, value: "expired", expiresAt: expired },
            { key: `${prefix}-boundary`, value: "boundary", expiresAt: now },
            { key: `${prefix}-live`, value: "live", expiresAt: live },
        ],
    });
}

async function runRule(params: Readonly<{
    policy: RetentionPolicy;
    batchSize?: number;
    dryRun?: boolean;
}>) {
    return await createRepeatKeyRetentionRule().run({
        policy: params.policy,
        batchSize: params.batchSize ?? 100,
        dryRun: params.dryRun ?? false,
        maxDeletesPerRulePerRun: params.batchSize ?? 100,
        now,
    });
}

describe("repeatKeyRetentionRule", () => {
    let harness: LightSqliteHarness | null = null;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-repeat-key-retention-",
        });
    }, 600_000);

    afterEach(async () => {
        await db.repeatKey.deleteMany();
        await db.authPairingSession.deleteMany();
        await db.globalLock.deleteMany();
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("reclaims expired authorizations in bounded scheduled sweeps with default retention settings", async () => {
        await createRows("disabled");
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        await db.authPairingSession.createMany({
            data: [
                { id: "pairing-expired", accountId: account.id, secretHash: "fixture", expiresAt: expired },
                { id: "pairing-live", accountId: account.id, secretHash: "fixture", expiresAt: live },
            ],
        });
        await db.globalLock.create({
            data: { key: "keep-forever", value: "fixture", expiresAt: new Date("2025-01-01T00:00:00.000Z") },
        });
        const env = {
            HAPPIER_SERVER_RETENTION__BATCH_SIZE: "1",
            HAPPIER_SERVER_RETENTION__MAX_DELETES_PER_RULE_PER_RUN: "1",
        };
        const policy = readRetentionPolicyFromEnv(env);
        expect(policy).toMatchObject({ enabled: false, dryRun: true });

        await runRetentionSweep({ policy, env, now });
        expect(await db.repeatKey.count()).toBe(3);
        expect(await db.authPairingSession.count()).toBe(2);

        const previewEnv = { ...env, HAPPIER_SERVER_RETENTION__DRY_RUN: "true" };
        await runRetentionSweep({ policy: readRetentionPolicyFromEnv(previewEnv), env: previewEnv, now, scheduled: true });
        expect(await db.repeatKey.count()).toBe(3);
        expect(await db.authPairingSession.count()).toBe(2);

        const first = await runRetentionSweep({ policy, env, now, scheduled: true });
        expect(await db.repeatKey.count()).toBe(2);
        expect(first.byRule).toMatchObject({ repeatKeys: 1, authPairingSessions: 1, globalLocks: 0 });
        expect(first.details.repeatKeys).toMatchObject({
            expiredRowsDeleted: 1, removed: 1, moreRemain: true, stopReason: "row_budget",
        });
        await runRetentionSweep({ policy, env, now, scheduled: true });
        const exhausted = await runRetentionSweep({ policy, env, now, scheduled: true });
        expect(exhausted.details.repeatKeys).toMatchObject({ removed: 0, moreRemain: false });
        expect(await db.repeatKey.findMany({
            orderBy: { key: "asc" },
            select: { key: true },
        })).toEqual([{ key: "disabled-live" }]);
        expect(await db.authPairingSession.findMany({ select: { id: true } })).toEqual([{ id: "pairing-live" }]);
        expect(await db.globalLock.findUnique({ where: { key: "keep-forever" } })).not.toBeNull();
    });

    it("preserves live rows under enabled keep-forever while enforcing intrinsic expiry", async () => {
        await createRows("keep");

        const result = await runRule({
            policy: createPolicy({
                enabled: true,
                repeatKeys: { mode: "keep_forever" },
            }),
        });

        expect(result.deleted).toBe(2);
        expect(await db.repeatKey.findMany({ select: { key: true } }))
            .toEqual([{ key: "keep-live" }]);
    });

    it("uses intrinsic expiry as the mandatory floor under delete-older-than", async () => {
        await createRows("finite");

        const result = await runRule({
            policy: createPolicy({
                enabled: true,
                repeatKeys: { mode: "delete_older_than", days: 30 },
            }),
        });

        expect(result.deleted).toBe(2);
        expect(await db.repeatKey.findMany({ select: { key: true } }))
            .toEqual([{ key: "finite-live" }]);
    });

    it("retains the indexed bounded scan and exact cutoff recheck across batches", async () => {
        await createRows("batched");
        const policy = createPolicy({
            enabled: false,
            repeatKeys: { mode: "keep_forever" },
        });

        const first = await runRule({ policy, batchSize: 1 });
        const second = await runRule({ policy, batchSize: 1 });
        const exhausted = await runRule({ policy, batchSize: 1 });

        expect(first).toMatchObject({ deleted: 1, candidatesExamined: 1, hasMore: true });
        expect(second).toMatchObject({ deleted: 1, candidatesExamined: 1, hasMore: true });
        expect(exhausted).toMatchObject({ deleted: 0, candidatesExamined: 0, hasMore: false });
        expect(await db.repeatKey.findMany({ select: { key: true } }))
            .toEqual([{ key: "batched-live" }]);
    });

    it("reports intrinsic expiry candidates without deleting them in dry-run mode", async () => {
        await createRows("dry");
        const policy = createPolicy({
            enabled: false,
            repeatKeys: { mode: "keep_forever" },
            dryRun: true,
        });

        const result = await runRule({ policy, dryRun: true });

        expect(result).toMatchObject({
            deleted: 2,
            candidatesExamined: 2,
            hasMore: false,
        });
        expect(await db.repeatKey.count()).toBe(3);
    });

    it("is idempotent under concurrent sweep instances", async () => {
        await createRows("concurrent");
        const policy = createPolicy({
            enabled: false,
            repeatKeys: { mode: "keep_forever" },
        });

        const results = await Promise.all([
            runRule({ policy }),
            runRule({ policy }),
        ]);

        expect(results.reduce((sum, result) => sum + result.deleted, 0)).toBe(2);
        expect(await db.repeatKey.findMany({ select: { key: true } }))
            .toEqual([{ key: "concurrent-live" }]);
    });
});
