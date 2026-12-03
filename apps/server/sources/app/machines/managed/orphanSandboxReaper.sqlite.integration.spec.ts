import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import tweetnacl from "tweetnacl";
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent } from "@happier-dev/protocol";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { restoreEnv, snapshotEnv } from "@/testkit/env";

import { reapOrphanManagedSandboxesPass } from "./orphanSandboxReaper";

describe("reapOrphanManagedSandboxesPass (crash-independent orphan reaping)", () => {
    let harness: LightSqliteHarness | undefined;
    const homeId = `srv_${"d".repeat(32)}`;
    const initialEnv = snapshotEnv();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-orphan-reaper-",
            initAuth: false,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
    }, 120_000);

    afterAll(async () => {
        try {
            if (harness) await harness.close();
        } finally {
            restoreEnv(initialEnv);
        }
    });

    async function seedController(accountId: string) {
        const keys = tweetnacl.sign.keyPair();
        return await db.machine.create({
            data: {
                id: randomUUID(),
                accountId,
                installationId: randomUUID(),
                active: true,
                installationPublicKey: new Uint8Array(keys.publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: "reaper-controller",
                    platform: "linux",
                    happyCliVersion: "test",
                    homeDir: "/home/controller",
                    happyHomeDir: "/home/controller/.happier",
                }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
            },
        });
    }

    it("reaps terminal-run sandboxes and stale abandoned creations without needing the creating process, while preserving active sandboxes", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const controller = await seedController(account.id);
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "Preset Orphan Test",
                enabled: true,
                templateVersion: 2,
                templateCiphertext: "{}",
            },
        });

        const baseNow = new Date("2026-12-03T12:00:00.000Z");
        const staleTime = new Date(baseNow.getTime() - 20 * 60_000); // 20m ago
        const freshTime = new Date(baseNow.getTime() - 10_000); // 10s ago

        // 1. Orphaned bound sandbox whose AutomationRun already failed 20m ago.
        const orphanedBound = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: account.id,
                controllerMachineId: controller.id,
                controllerInstallationId: controller.installationId,
                admittedActionRequestId: `req-orphan-bound-${randomUUID()}`,
                admittedInput: { enrollmentAccountId: account.id },
                presetId: "preset-1",
                launch: {},
                retention: {},
                allocation: "bound",
                creationState: "active",
                desired: "start",
                wakeOnAcceptedMessage: true,
                createdAt: staleTime,
                updatedAt: staleTime,
            },
        });
        await db.automationRun.create({
            data: {
                automationId: automation.id,
                accountId: account.id,
                originKind: "automation",
                causeKind: "manual",
                causeOccurredAt: staleTime,
                state: "failed",
                scheduledAt: staleTime,
                dueAt: staleTime,
                finishedAt: staleTime,
                managedCreationId: orphanedBound.id,
            },
        });

        // 2. Stale unsubmitted/submitted creation whose creator process crashed 20m ago.
        const staleCreating = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: account.id,
                controllerMachineId: controller.id,
                controllerInstallationId: controller.installationId,
                admittedActionRequestId: `req-stale-creating-${randomUUID()}`,
                admittedInput: { enrollmentAccountId: account.id },
                presetId: "preset-1",
                launch: {},
                retention: {},
                allocation: "submitted",
                creationState: "active",
                desired: "start",
                wakeOnAcceptedMessage: true,
                createdAt: staleTime,
                updatedAt: staleTime,
            },
        });

        // 3. Active bound sandbox whose AutomationRun is still running (MUST NOT be reaped).
        const activeBound = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: account.id,
                controllerMachineId: controller.id,
                controllerInstallationId: controller.installationId,
                admittedActionRequestId: `req-active-bound-${randomUUID()}`,
                admittedInput: { enrollmentAccountId: account.id },
                presetId: "preset-1",
                launch: {},
                retention: {},
                allocation: "bound",
                creationState: "active",
                desired: "start",
                wakeOnAcceptedMessage: true,
                createdAt: staleTime,
                updatedAt: staleTime,
            },
        });
        await db.automationRun.create({
            data: {
                automationId: automation.id,
                accountId: account.id,
                originKind: "automation",
                causeKind: "manual",
                causeOccurredAt: staleTime,
                state: "queued",
                scheduledAt: staleTime,
                dueAt: staleTime,
                managedCreationId: activeBound.id,
            },
        });

        // 4. Recently finished sandbox still inside grace window (MUST NOT be reaped yet).
        const withinGrace = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: account.id,
                controllerMachineId: controller.id,
                controllerInstallationId: controller.installationId,
                admittedActionRequestId: `req-within-grace-${randomUUID()}`,
                admittedInput: { enrollmentAccountId: account.id },
                presetId: "preset-1",
                launch: {},
                retention: {},
                allocation: "bound",
                creationState: "active",
                desired: "start",
                wakeOnAcceptedMessage: true,
                createdAt: freshTime,
                updatedAt: freshTime,
            },
        });
        await db.automationRun.create({
            data: {
                automationId: automation.id,
                accountId: account.id,
                originKind: "automation",
                causeKind: "manual",
                causeOccurredAt: freshTime,
                state: "succeeded",
                scheduledAt: freshTime,
                dueAt: freshTime,
                finishedAt: freshTime,
                managedCreationId: withinGrace.id,
            },
        });

        const firstPass = await reapOrphanManagedSandboxesPass({
            homeId,
            now: baseNow,
            staleCreationLeaseMs: 10 * 60_000,
            terminalRunGraceMs: 5 * 60_000,
        });

        expect(firstPass.reapedTerminalRunIds).toEqual([orphanedBound.id]);
        expect(firstPass.reapedStaleCreationIds).toEqual([staleCreating.id]);

        const [afterOrphanBound, afterStaleCreating, afterActiveBound, afterWithinGrace] = await Promise.all([
            db.managedMachine.findUniqueOrThrow({ where: { id: orphanedBound.id } }),
            db.managedMachine.findUniqueOrThrow({ where: { id: staleCreating.id } }),
            db.managedMachine.findUniqueOrThrow({ where: { id: activeBound.id } }),
            db.managedMachine.findUniqueOrThrow({ where: { id: withinGrace.id } }),
        ]);

        expect(afterOrphanBound.desired).toBe("delete");
        expect(afterOrphanBound.intentRevision).toBe(1);

        expect(afterStaleCreating.creationState).toBe("canceled");
        expect(afterStaleCreating.desired).toBe("delete");
        expect(afterStaleCreating.intentRevision).toBe(1);

        expect(afterActiveBound.desired).toBe("start");
        expect(afterActiveBound.intentRevision).toBe(0);

        expect(afterWithinGrace.desired).toBe("start");
        expect(afterWithinGrace.intentRevision).toBe(0);

        // Idempotent second pass reaps nothing.
        const secondPass = await reapOrphanManagedSandboxesPass({
            homeId,
            now: baseNow,
            staleCreationLeaseMs: 10 * 60_000,
            terminalRunGraceMs: 5 * 60_000,
        });
        expect(secondPass.reapedTerminalRunIds).toEqual([]);
        expect(secondPass.reapedStaleCreationIds).toEqual([]);
    });
});
