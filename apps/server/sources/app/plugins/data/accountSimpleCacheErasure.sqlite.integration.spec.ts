import { randomUUID } from "node:crypto";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { reconcileMachineRecoveryNoticeRequestsInTx } from "@/app/activity/remoteAlerts/submitMachineRemoteAlerts";
import type { PolarClient } from "@/app/billing/polarClient";
import { reconcileBillingForRef } from "@/app/billing/reconcileBilling";
import { recordConsumedMaintenanceOccurrenceInTx } from "@/app/machines/machineMaintenancePolicy";
import { revokeMachineInTx } from "@/app/machines/machineMutations";
import { setManagedServerEnrollmentInTx } from "@/app/plans/accountPlanEntitlement";
import { deleteAccountForErasure } from "@/app/plugins/data/accountDataErase";
import { recordDeliveredSessionRetentionNotice } from "@/app/retention/sessionRetentionNoticeDelivery";
import { SERVER_IDENTITY_CACHE_KEY } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

describe("SimpleCache entity erasure correctness (SQLite integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-simplecache-erasure-" });
    }, 120_000);

    beforeEach(async () => {
        harness.resetEnv();
        await db.simpleCache.deleteMany({
            where: { key: { not: SERVER_IDENTITY_CACHE_KEY } },
        });
    });

    afterAll(async () => {
        await harness?.close();
    });

    async function seedAccountWithSimpleCacheKeys(input: Readonly<{
        accountId: string;
        machineId: string;
        now: Date;
    }>) {
        const { accountId, machineId, now } = input;
        await db.account.create({
            data: { id: accountId, publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        await db.machine.create({
            data: {
                id: machineId,
                accountId,
                kind: "persistent",
                active: false,
                metadata: "{}",
            },
            select: { id: true },
        });

        await inTx(async (tx) => {
            await reconcileMachineRecoveryNoticeRequestsInTx({
                tx,
                accountId,
                previousPolicy: null,
                nextPolicy: {
                    machineOffline: { enabled: true, machineIds: [machineId] },
                    attention: { enabled: false },
                } as any,
            });
            await setManagedServerEnrollmentInTx(tx, accountId, { machineIds: [machineId], enabled: true });
            await recordConsumedMaintenanceOccurrenceInTx(tx, {
                accountId,
                machineId,
                occurrenceStartDate: "2026-12-11",
            });
        });

        await recordDeliveredSessionRetentionNotice(
            { mode: "delete_inactive", startsAt: now.getTime() - 86_400_000, noticeDays: 30, retentionDays: 60 },
            accountId,
            now,
        );

        const polar: PolarClient = {
            listSubscriptionsForRef: async () => [],
            listOrdersForRef: async () => [],
        };
        await reconcileBillingForRef(accountId, {
            env: { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) },
            polar,
            now: () => now,
        });

        return {
            recoveryKey: `machine-remote-alert:recovery:${JSON.stringify(accountId)}:${JSON.stringify(machineId)}`,
            reconcileEpochKey: `billing.reconcile-epoch.v1:${accountId}`,
            providerPlanKey: `billing.provider-plan-candidates.v1:${accountId}`,
            retentionNoticeKey: `retention.session-notice.v1:${accountId}`,
            managedServerEnrollmentKey: `deployment.managed-server-enrollment.v1:${accountId}:${machineId}`,
            maintenanceConsumedKey: `machine.maintenance.consumed.v1:${accountId}:${machineId}`,
        };
    }

    it("deletes all Account-scoped SimpleCache rows (including recovery alerts and billing reconcile epoch) on Account erasure without touching sibling Accounts or global keys", async () => {
        const now = new Date("2026-12-11T10:00:00Z");
        const targetAccountId = "c000000000000000000000001";
        const siblingAccountId = "c0000000000000000000000010";

        const targetKeys = await seedAccountWithSimpleCacheKeys({
            accountId: targetAccountId,
            machineId: "erase-sc-machine-1",
            now,
        });
        const siblingKeys = await seedAccountWithSimpleCacheKeys({
            accountId: siblingAccountId,
            machineId: "erase-sc-machine-2",
            now,
        });

        await db.simpleCache.upsert({
            where: { key: SERVER_IDENTITY_CACHE_KEY },
            create: { key: SERVER_IDENTITY_CACHE_KEY, value: "srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
            update: {},
        });

        for (const key of [...Object.values(targetKeys), ...Object.values(siblingKeys)]) {
            expect(await db.simpleCache.findUnique({ where: { key } }), `precondition key=${key}`).not.toBeNull();
        }

        await expect(deleteAccountForErasure({ accountId: targetAccountId })).resolves.toEqual({ status: "deleted", unconfirmedExternalSteps: [] });

        for (const key of Object.values(targetKeys)) {
            expect(await db.simpleCache.findUnique({ where: { key } }), `erased key=${key}`).toBeNull();
        }
        for (const key of Object.values(siblingKeys)) {
            expect(await db.simpleCache.findUnique({ where: { key } }), `preserved sibling key=${key}`).not.toBeNull();
        }
        expect(await db.simpleCache.findUnique({ where: { key: SERVER_IDENTITY_CACHE_KEY } })).not.toBeNull();
    });

    it("deletes Machine-scoped SimpleCache rows when a Machine is permanently revoked without touching sibling Machines or other Accounts", async () => {
        const accountA = "revoke-sc-acct-a";
        const accountB = "revoke-sc-acct-b";
        const revokedMachineId = "revoke-sc-m1";
        const keptMachineId = "revoke-sc-m2";
        const otherMachineId = "revoke-sc-m3";

        await db.account.createMany({
            data: [
                { id: accountA, publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
                { id: accountB, publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
            ],
        });
        await db.machine.createMany({
            data: [
                { id: revokedMachineId, accountId: accountA, kind: "persistent", active: false, metadata: "{}" },
                { id: keptMachineId, accountId: accountA, kind: "persistent", active: false, metadata: "{}" },
                { id: otherMachineId, accountId: accountB, kind: "persistent", active: false, metadata: "{}" },
            ],
        });

        await inTx(async (tx) => {
            await reconcileMachineRecoveryNoticeRequestsInTx({
                tx,
                accountId: accountA,
                previousPolicy: null,
                nextPolicy: {
                    machineOffline: { enabled: true, machineIds: [revokedMachineId, keptMachineId] },
                    attention: { enabled: false },
                } as any,
            });
            await reconcileMachineRecoveryNoticeRequestsInTx({
                tx,
                accountId: accountB,
                previousPolicy: null,
                nextPolicy: {
                    machineOffline: { enabled: true, machineIds: [otherMachineId] },
                    attention: { enabled: false },
                } as any,
            });
            await setManagedServerEnrollmentInTx(tx, accountA, { machineIds: [revokedMachineId, keptMachineId], enabled: true });
            await setManagedServerEnrollmentInTx(tx, accountB, { machineIds: [otherMachineId], enabled: true });
            await recordConsumedMaintenanceOccurrenceInTx(tx, {
                accountId: accountA,
                machineId: revokedMachineId,
                occurrenceStartDate: "2026-12-11",
            });
            await recordConsumedMaintenanceOccurrenceInTx(tx, {
                accountId: accountA,
                machineId: keptMachineId,
                occurrenceStartDate: "2026-12-11",
            });
            await recordConsumedMaintenanceOccurrenceInTx(tx, {
                accountId: accountB,
                machineId: otherMachineId,
                occurrenceStartDate: "2026-12-11",
            });
        });

        const keysFor = (accountId: string, machineId: string) => [
            `machine-remote-alert:recovery:${JSON.stringify(accountId)}:${JSON.stringify(machineId)}`,
            `deployment.managed-server-enrollment.v1:${accountId}:${machineId}`,
            `machine.maintenance.consumed.v1:${accountId}:${machineId}`,
        ];

        for (const key of [...keysFor(accountA, revokedMachineId), ...keysFor(accountA, keptMachineId), ...keysFor(accountB, otherMachineId)]) {
            expect(await db.simpleCache.findUnique({ where: { key } }), `precondition key=${key}`).not.toBeNull();
        }

        const revoked = await inTx((tx) => revokeMachineInTx(tx, { accountId: accountA, machineId: revokedMachineId }));
        expect(revoked.ok).toBe(true);

        for (const key of keysFor(accountA, revokedMachineId)) {
            expect(await db.simpleCache.findUnique({ where: { key } }), `revoked machine key=${key}`).toBeNull();
        }
        for (const key of [...keysFor(accountA, keptMachineId), ...keysFor(accountB, otherMachineId)]) {
            expect(await db.simpleCache.findUnique({ where: { key } }), `preserved sibling key=${key}`).not.toBeNull();
        }
    });
});
