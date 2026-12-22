import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
    readAutomationMachineAssignmentRemovalPublicationAudienceInTx,
    readAutomationMachinesAssignmentRemovalPublicationAudienceInTx,
} from "@/app/automations/automationMachineAssignmentRemoval";
import { readMachineAccessGrantsForAccountErasureInTx } from "@/app/machines/machineAccessEffects";
import { issueHostedPresetControllerJobCapabilityInTx } from "@/app/machines/managed/hostedPresetController";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

async function measureMaxConcurrentTxOps<T>(run: () => Promise<T>): Promise<{ result: T; maxConcurrentTxOps: number }> {
    const inFlightByTx = new Map<string, number>();
    let maxConcurrentTxOps = 0;
    const stop = observeSqliteRequests({
        before: (req) => {
            if (req.transactionId !== undefined) {
                const next = (inFlightByTx.get(req.transactionId) ?? 0) + 1;
                inFlightByTx.set(req.transactionId, next);
                if (next > maxConcurrentTxOps) maxConcurrentTxOps = next;
            }
        },
        after: (req) => {
            if (req.transactionId !== undefined) {
                inFlightByTx.set(
                    req.transactionId,
                    Math.max(0, (inFlightByTx.get(req.transactionId) ?? 1) - 1),
                );
            }
        },
    });
    try {
        const result = await run();
        return { result, maxConcurrentTxOps };
    } finally {
        stop();
    }
}

describe("Wave-20 automations & managed machines interactive-tx query serialization (SQLite)", () => {
    let harness: LightSqliteHarness;
    const homeId = `srv_${"m".repeat(32)}`;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w20-auto-managed-tx-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: homeId,
            },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.machineGrant.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("serializes all interactive-tx queries across removal publication audience, erasure grants, and hosted preset job capability", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const m1 = `machine-${randomUUID()}`;
        const m2 = `machine-${randomUUID()}`;
        await db.machine.createMany({
            data: [
                { id: m1, accountId: account.id, metadata: "{}" },
                { id: m2, accountId: account.id, metadata: "{}" },
            ],
        });

        const singleRemoval = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readAutomationMachineAssignmentRemovalPublicationAudienceInTx(tx, {
                accountId: account.id,
                machineId: m1,
            }),
        ));
        expect(singleRemoval.result.accountIds).toContain(account.id);
        expect(singleRemoval.maxConcurrentTxOps).toBe(1);

        const batchRemoval = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readAutomationMachinesAssignmentRemovalPublicationAudienceInTx(tx, [
                { accountId: account.id, machineId: m1 },
                { accountId: account.id, machineId: m2 },
            ]),
        ));
        expect(batchRemoval.result.accountIds).toContain(account.id);
        expect(batchRemoval.maxConcurrentTxOps).toBe(1);

        const erasureGrants = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            readMachineAccessGrantsForAccountErasureInTx(tx, account.id),
        ));
        expect(erasureGrants.result.sort()).toEqual([m1, m2].sort());
        expect(erasureGrants.maxConcurrentTxOps).toBe(1);

        // Hosted preset capability reads account + managedMachinePreset inside tx
        // sequentially (RED: concurrent=2; GREEN: concurrent=1) and returns a valid capability.
        const presetCap = await measureMaxConcurrentTxOps(() => inTx((tx) =>
            issueHostedPresetControllerJobCapabilityInTx(tx, {
                homeId,
                requesterAccountId: account.id,
                requestId: randomUUID(),
                presetId: "missing-preset",
            }),
        ));
        expect(presetCap.result).toBeDefined();
        expect(presetCap.maxConcurrentTxOps).toBe(1);
    });
});
