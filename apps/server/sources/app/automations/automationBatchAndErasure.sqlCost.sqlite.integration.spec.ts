import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AutomationTriggerIdSchema } from "@happier-dev/protocol";
import { buildAutomationRunSummaryChangeEntityIdV1 } from "@happier-dev/protocol/changes";
import { AUTOMATION_REPLY_HANDOFF_BLOCKED_EVENT_TYPE } from "@happier-dev/protocol/automations/event";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

import { withdrawHostedEscrowArmsInTx } from "./automationArmingGrant";
import { reassignDeploymentEnvironmentAutomationsInTx } from "./automationDeploymentController";
import {
    clearErasedAccountDeploymentEnvironmentReferencesInTx,
    disableDeploymentEnvironmentAutomationsInTx,
} from "./automationDeploymentEnvironment";
import { removeAutomationMachineAssignmentsTx } from "./automationMachineAssignmentRemoval";

describe("Automations DB batching & erasure SQL cost contracts (sqlite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auto-batch-erasure-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: "srv_auto_batch_erasure",
            },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationEventCatalogState.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRunAssignment.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.deploymentEnvironment.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function createDeploymentEnvironmentFixture(ownerId: string) {
        const artifact = await db.artifact.create({
            data: {
                id: `art-${randomUUID()}`,
                accountId: ownerId,
                header: new Uint8Array([1]),
                body: new Uint8Array([2]),
                dataEncryptionKey: new Uint8Array([3]),
            },
        });
        const source = await db.projectSource.create({
            data: {
                createdByAccountId: ownerId,
                owner: { kind: "account", accountId: ownerId },
                name: `repo-${randomUUID()}`,
                audience: {},
                attachments: [],
            },
        });
        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.id,
                createdByAccountId: ownerId,
                protection: "standard",
                purpose: "standard",
                deployerMode: "owner",
                contentArtifactId: artifact.id,
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
            },
        });
        return { artifact, source, environment };
    }

    it("pushes deploymentSavedCheckEnvironmentId filtering into SQLite jsonPathEquals on account erasure and scrubs only target hints", async () => {
        const { DbNull } = getActivePrismaRuntime();
        const erasedAccount = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const survivingOwner = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });
        const survivingAccounts = [];
        for (let i = 0; i < 12; i += 1) {
            survivingAccounts.push(
                await db.account.create({
                    data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
                }),
            );
        }

        const erasedEnv1 = (await createDeploymentEnvironmentFixture(erasedAccount.id)).environment;
        const erasedEnv2 = (await createDeploymentEnvironmentFixture(erasedAccount.id)).environment;
        const retainedEnv = (await createDeploymentEnvironmentFixture(survivingOwner.id)).environment;

        // Automations referencing erasedEnv1: own + foreign deleted must clear; foreign active must remain intact.
        const ownAutomation = await db.automation.create({
            data: {
                accountId: erasedAccount.id,
                name: "Own erased env automation",
                enabled: false,
                deploymentEnvironmentId: erasedEnv1.id,
                templateCiphertext: "{}",
            },
        });
        const foreignDeletedAutomation = await db.automation.create({
            data: {
                accountId: survivingAccounts[0]!.id,
                name: "Foreign deleted automation",
                enabled: false,
                deletedAt: new Date("2026-12-17T00:00:00.000Z"),
                deploymentEnvironmentId: erasedEnv1.id,
                templateCiphertext: "{}",
            },
        });
        const foreignActiveAutomation = await db.automation.create({
            data: {
                accountId: survivingAccounts[0]!.id,
                name: "Foreign active automation",
                enabled: true,
                deploymentEnvironmentId: erasedEnv1.id,
                templateCiphertext: "{}",
            },
        });

        // Seed 36 unrelated non-null cross-tenant hints + 12 null hints across 12 surviving accounts.
        for (let i = 0; i < survivingAccounts.length; i += 1) {
            const accountId = survivingAccounts[i]!.id;
            await db.accountChange.createMany({
                data: [
                    {
                        accountId,
                        kind: "automation",
                        entityId: `auto-retained-a-${i}`,
                        cursor: 10,
                        hint: { deploymentSavedCheckEnvironmentId: retainedEnv.id },
                    },
                    {
                        accountId,
                        kind: "automation",
                        entityId: `auto-retained-b-${i}`,
                        cursor: 11,
                        hint: { deploymentSavedCheckEnvironmentId: retainedEnv.id },
                    },
                    {
                        accountId,
                        kind: "automation",
                        entityId: `auto-other-hint-${i}`,
                        cursor: 12,
                        hint: { otherMarker: "keep-me" },
                    },
                    {
                        accountId,
                        kind: "automation",
                        entityId: `auto-null-hint-${i}`,
                        cursor: 13,
                        hint: DbNull,
                    },
                ],
            });
        }

        // Seed 2 target definition change hints (erasedEnv1 + erasedEnv2) and 1 non-definition run-summary hint.
        await db.accountChange.createMany({
            data: [
                {
                    accountId: survivingAccounts[0]!.id,
                    kind: "automation",
                    entityId: "auto-target-1",
                    cursor: 101,
                    hint: { deploymentSavedCheckEnvironmentId: erasedEnv1.id },
                },
                {
                    accountId: survivingAccounts[1]!.id,
                    kind: "automation",
                    entityId: "auto-target-2",
                    cursor: 202,
                    hint: { deploymentSavedCheckEnvironmentId: erasedEnv2.id },
                },
                {
                    accountId: survivingAccounts[2]!.id,
                    kind: "automation",
                    entityId: "automation-run-summary:auto-x:run-1",
                    cursor: 303,
                    hint: { deploymentSavedCheckEnvironmentId: erasedEnv1.id },
                },
            ],
        });

        let accountChangeFindManyCalls = 0;
        let accountChangeRowsScanned = 0;
        const stop = observeSqliteRequests({
            after: (request, result) => {
                if (request.model === "AccountChange" && request.action === "findMany") {
                    accountChangeFindManyCalls += 1;
                    if (Array.isArray(result)) {
                        accountChangeRowsScanned += result.length;
                    }
                }
            },
        });
        try {
            await inTx((tx) =>
                clearErasedAccountDeploymentEnvironmentReferencesInTx(tx, {
                    accountId: erasedAccount.id,
                    environmentIds: [erasedEnv1.id, erasedEnv2.id],
                }),
            );
        } finally {
            stop();
        }

        // Before optimization: full cross-tenant scan returns all 39 non-null AccountChange rows into Node.js.
        // After optimization: SQLite jsonPathEquals returns ONLY the 3 rows matching erasedEnv1/erasedEnv2.
        expect(accountChangeFindManyCalls).toBe(1);
        expect(accountChangeRowsScanned).toBe(3);

        // Verify persisted DB state parity: target definition hints scrubbed with cursors preserved.
        const target1After = await db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: survivingAccounts[0]!.id,
                    kind: "automation",
                    entityId: "auto-target-1",
                },
            },
            select: { cursor: true, hint: true },
        });
        expect(target1After).toEqual({ cursor: 101, hint: null });

        const target2After = await db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: survivingAccounts[1]!.id,
                    kind: "automation",
                    entityId: "auto-target-2",
                },
            },
            select: { cursor: true, hint: true },
        });
        expect(target2After).toEqual({ cursor: 202, hint: null });

        // Non-definition run-summary change must remain untouched.
        const runSummaryAfter = await db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: survivingAccounts[2]!.id,
                    kind: "automation",
                    entityId: "automation-run-summary:auto-x:run-1",
                },
            },
            select: { cursor: true, hint: true },
        });
        expect(runSummaryAfter).toEqual({
            cursor: 303,
            hint: { deploymentSavedCheckEnvironmentId: erasedEnv1.id },
        });

        // All 24 retained-env hints and 12 other-marker hints across surviving accounts must remain intact.
        const survivingRows = await db.accountChange.findMany({
            where: {
                kind: "automation",
                accountId: { in: survivingAccounts.map((a) => a.id) },
                entityId: { notIn: ["auto-target-1", "auto-target-2", "automation-run-summary:auto-x:run-1"] },
            },
            select: { entityId: true, hint: true },
        });
        const retainedMatches = survivingRows.filter(
            (r) => (r.hint as { deploymentSavedCheckEnvironmentId?: string } | null)?.deploymentSavedCheckEnvironmentId === retainedEnv.id,
        );
        const otherMarkerMatches = survivingRows.filter(
            (r) => (r.hint as { otherMarker?: string } | null)?.otherMarker === "keep-me",
        );
        expect(retainedMatches).toHaveLength(24);
        expect(otherMarkerMatches).toHaveLength(12);

        // Verify Automation deploymentEnvironmentId clearance parity.
        expect(
            (await db.automation.findUniqueOrThrow({ where: { id: ownAutomation.id }, select: { deploymentEnvironmentId: true } }))
                .deploymentEnvironmentId,
        ).toBeNull();
        expect(
            (await db.automation.findUniqueOrThrow({ where: { id: foreignDeletedAutomation.id }, select: { deploymentEnvironmentId: true } }))
                .deploymentEnvironmentId,
        ).toBeNull();
        expect(await db.automation.findUniqueOrThrow({
            where: { id: foreignActiveAutomation.id },
            select: { deploymentEnvironmentId: true, enabled: true },
        })).toEqual({ deploymentEnvironmentId: null, enabled: false });
    });

    it("batches AutomationEventCatalogState revision increments in disableDeploymentEnvironmentAutomationsInTx (cold-start mix) and reassignDeploymentEnvironmentAutomationsInTx (steady state)", async () => {
        const accounts = [];
        for (let i = 0; i < 10; i += 1) {
            accounts.push(
                await db.account.create({
                    data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
                }),
            );
        }
        const owner = accounts[0]!;
        const { environment } = await createDeploymentEnvironmentFixture(owner.id);

        const oldControllerMachineId = `machine-old-${randomUUID()}`;
        const newControllerMachineId = `machine-new-${randomUUID()}`;
        await db.machine.create({
            data: { id: oldControllerMachineId, accountId: owner.id, metadata: "{}" },
        });
        await db.machine.create({
            data: { id: newControllerMachineId, accountId: owner.id, installationId: randomUUID(), metadata: "{}" },
        });

        // Pre-seed catalog state for accounts[0..5] only (6 existing + 4 missing = cold-start mix).
        await db.automationEventCatalogState.createMany({
            data: accounts.slice(0, 6).map((account) => ({
                accountId: account.id,
                eventSourceDefinitionsRevision: 3n,
            })),
        });

        const observationTemplate = JSON.stringify({ kind: "observationOnly", templateVersion: 1 });
        const triggerIds: string[] = [];
        for (let i = 0; i < accounts.length; i += 1) {
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            triggerIds.push(triggerId);
            await db.automation.create({
                data: {
                    accountId: accounts[i]!.id,
                    deploymentEnvironmentId: environment.id,
                    name: `Env observation ${i}`,
                    enabled: true,
                    templateVersion: 1,
                    templateCiphertext: observationTemplate,
                    triggers: {
                        create: [
                            {
                                id: triggerId,
                                kind: "pluginEvent",
                                enabled: true,
                                revision: 1,
                                eventPluginId: "happier.github",
                                eventLocalId: "pullRequestUpdated",
                                sourceSelectorId: `sel-${i}`,
                                sourceContractVersion: 1,
                                observationTransport: "checkpointedPull",
                                definitionEnvelope: JSON.stringify({ t: "plain", v: { selector: `sel-${i}` } }),
                                watcherMachineId: oldControllerMachineId,
                                watcherMachineInstallationId: "install-old",
                                watcherPluginId: "happier.github",
                                watcherMaterializationId: "mat-old",
                            },
                        ],
                    },
                },
            });
        }

        // Part A: Cold-start mix in disableDeploymentEnvironmentAutomationsInTx (6 existing + 4 missing).
        const disableCatalogOps = { upsert: 0, updateMany: 0, findMany: 0, createMany: 0, total: 0 };
        const stopDisable = observeSqliteRequests({
            before: (request) => {
                if (request.model !== "AutomationEventCatalogState") return;
                disableCatalogOps.total += 1;
                if (request.action === "upsertOne" || request.action === "upsert") disableCatalogOps.upsert += 1;
                else if (request.action === "updateMany") disableCatalogOps.updateMany += 1;
                else if (request.action === "findMany") disableCatalogOps.findMany += 1;
                else if (request.action === "createMany") disableCatalogOps.createMany += 1;
            },
        });
        try {
            await inTx((tx) => disableDeploymentEnvironmentAutomationsInTx(tx, environment.id));
        } finally {
            stopDisable();
        }

        // Before optimization: 10 per-account upserts.
        // After optimization: 0 upserts, 1 updateMany, 1 findMany, 1 createMany (3 total ops).
        expect(disableCatalogOps.upsert).toBe(0);
        expect(disableCatalogOps.updateMany).toBe(1);
        expect(disableCatalogOps.findMany).toBe(1);
        expect(disableCatalogOps.createMany).toBe(1);
        expect(disableCatalogOps.total).toBe(3);

        // Persisted DB parity after disable.
        expect(
            await db.automation.count({ where: { deploymentEnvironmentId: environment.id, enabled: true } }),
        ).toBe(0);
        const catalogsAfterDisable = await db.automationEventCatalogState.findMany({
            where: { accountId: { in: accounts.map((a) => a.id) } },
            select: { accountId: true, eventSourceDefinitionsRevision: true },
        });
        const revAfterDisable = new Map(catalogsAfterDisable.map((c) => [c.accountId, c.eventSourceDefinitionsRevision]));
        expect(catalogsAfterDisable).toHaveLength(10);
        for (const account of accounts.slice(0, 6)) {
            expect(revAfterDisable.get(account.id)).toBe(4n);
        }
        for (const account of accounts.slice(6)) {
            expect(revAfterDisable.get(account.id)).toBe(1n);
        }

        // Part B: Steady state in reassignDeploymentEnvironmentAutomationsInTx (all 10 accounts now exist).
        const reassignCatalogOps = { upsert: 0, updateMany: 0, findMany: 0, createMany: 0, total: 0 };
        const stopReassign = observeSqliteRequests({
            before: (request) => {
                if (request.model !== "AutomationEventCatalogState") return;
                reassignCatalogOps.total += 1;
                if (request.action === "upsertOne" || request.action === "upsert") reassignCatalogOps.upsert += 1;
                else if (request.action === "updateMany") reassignCatalogOps.updateMany += 1;
                else if (request.action === "findMany") reassignCatalogOps.findMany += 1;
                else if (request.action === "createMany") reassignCatalogOps.createMany += 1;
            },
        });
        try {
            await inTx((tx) =>
                reassignDeploymentEnvironmentAutomationsInTx(tx, owner.id, environment.id, newControllerMachineId),
            );
        } finally {
            stopReassign();
        }

        // Before optimization: 10 per-account upserts.
        // After optimization: 1 updateMany, 0 upserts/findMany/createMany.
        expect(reassignCatalogOps.upsert).toBe(0);
        expect(reassignCatalogOps.updateMany).toBe(1);
        expect(reassignCatalogOps.findMany).toBe(0);
        expect(reassignCatalogOps.createMany).toBe(0);
        expect(reassignCatalogOps.total).toBe(1);

        // Persisted DB parity after reassign.
        const catalogsAfterReassign = await db.automationEventCatalogState.findMany({
            where: { accountId: { in: accounts.map((a) => a.id) } },
            select: { accountId: true, eventSourceDefinitionsRevision: true },
        });
        const revAfterReassign = new Map(catalogsAfterReassign.map((c) => [c.accountId, c.eventSourceDefinitionsRevision]));
        for (const account of accounts.slice(0, 6)) {
            expect(revAfterReassign.get(account.id)).toBe(5n);
        }
        for (const account of accounts.slice(6)) {
            expect(revAfterReassign.get(account.id)).toBe(2n);
        }
        const triggersWithStaleWatcher = await db.automationTrigger.count({
            where: { id: { in: triggerIds }, watcherMachineId: { not: null } },
        });
        expect(triggersWithStaleWatcher).toBe(0);
    });

    it("batches catalog revisions, stranded run-summary publications, and revoked-machine reply handoffs across accounts in removeAutomationMachineAssignmentsTx", async () => {
        const now = new Date("2026-12-18T00:00:00.000Z");
        const accounts = [];
        for (let i = 0; i < 8; i += 1) {
            accounts.push(
                await db.account.create({
                    data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
                }),
            );
        }
        const machineOwner = accounts[0]!;
        const machineId = `machine-shared-revoke-${randomUUID()}`;
        await db.machine.create({
            data: { id: machineId, accountId: machineOwner.id, metadata: "{}" },
        });

        // Pre-seed catalog state for accounts[0..4] (5 existing + 3 missing).
        await db.automationEventCatalogState.createMany({
            data: accounts.slice(0, 5).map((account) => ({
                accountId: account.id,
                eventSourceDefinitionsRevision: 2n,
            })),
        });

        const automationIds: string[] = [];
        const strandedRunIds: Array<{ accountId: string; automationId: string; runId: string }> = [];
        const suppressHandoffRuns: Array<{ accountId: string; automationId: string; runId: string }> = [];
        const blockHandoffRuns: Array<{ accountId: string; automationId: string; runId: string }> = [];

        for (let i = 0; i < accounts.length; i += 1) {
            const accountId = accounts[i]!.id;
            const automationId = `auto-shared-${i}-${randomUUID()}`;
            automationIds.push(automationId);
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());

            await db.automation.create({
                data: {
                    id: automationId,
                    accountId,
                    name: `Shared machine automation ${i}`,
                    enabled: true,
                    targetType: "new_session",
                    templateVersion: 1,
                    templateCiphertext: "{}",
                    assignments: {
                        create: [{ machineId, enabled: true, priority: 0 }],
                    },
                    triggers: {
                        create: [
                            {
                                id: triggerId,
                                kind: "pluginEvent",
                                enabled: true,
                                revision: 1,
                                eventPluginId: "happier.github",
                                eventLocalId: "push",
                                sourceSelectorId: `sel-${i}`,
                                sourceContractVersion: 1,
                                observationTransport: "checkpointedPull",
                                definitionEnvelope: JSON.stringify({ t: "plain", v: { selector: `sel-${i}` } }),
                            },
                        ],
                    },
                },
            });

            // 1 stranded queued run per account.
            const strandedRunId = `run-stranded-${i}-${randomUUID()}`;
            await db.automationRun.create({
                data: {
                    id: strandedRunId,
                    accountId,
                    automationId,
                    originKind: "automation",
                    causeKind: "manual",
                    causeOccurredAt: now,
                    state: "queued",
                    scheduledAt: now,
                    dueAt: now,
                    attempt: 0,
                    revision: 1,
                    assignments: {
                        create: [{ machineId, priority: 0 }],
                    },
                },
            });
            strandedRunIds.push({ accountId, automationId, runId: strandedRunId });

            // 4 accounts (0..3) have ready-attempt-0 reply handoffs (-> suppressed);
            // 2 accounts (4..5) have handingOff-attempt-1 reply handoffs (-> blocked + event);
            // 2 accounts (6..7) have no reply handoffs.
            if (i < 4) {
                const handoffRunId = `run-handoff-suppress-${i}-${randomUUID()}`;
                await db.automationRun.create({
                    data: {
                        id: handoffRunId,
                        accountId,
                        automationId,
                        originKind: "automation",
                        causeKind: "conversation",
                        causeOccurredAt: now,
                        occurrenceKey: `occ-suppress-${i}-${randomUUID()}`,
                        triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: { seq: i } }),
                        state: "succeeded",
                        replyContextEnvelope: JSON.stringify({ t: "plain", v: { threadId: `thread-suppress-${i}` } }),
                        replyHandoffActionPluginId: "happier.channel.telegram",
                        replyHandoffActionLocalId: "reply",
                        replyHandoffTargetMachineId: machineId,
                        replyHandoffTargetMachineInstallationId: `install-suppress-${i}`,
                        replyHandoffTargetMaterializationId: `mat-suppress-${i}`,
                        replyHandoffId: `handoff-suppress-${i}-${randomUUID()}`,
                        replyHandoffState: "ready",
                        replyHandoffAttempt: 0, replyHandoffDueAt: now,
                        scheduledAt: now,
                        dueAt: now,
                        startedAt: now,
                        finishedAt: now,
                        revision: 1,
                    },
                });
                suppressHandoffRuns.push({ accountId, automationId, runId: handoffRunId });
            } else if (i < 6) {
                const handoffRunId = `run-handoff-block-${i}-${randomUUID()}`;
                await db.automationRun.create({
                    data: {
                        id: handoffRunId,
                        accountId,
                        automationId,
                        originKind: "automation",
                        causeKind: "conversation",
                        causeOccurredAt: now,
                        occurrenceKey: `occ-block-${i}-${randomUUID()}`,
                        triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: { seq: i } }),
                        state: "succeeded",
                        replyContextEnvelope: JSON.stringify({ t: "plain", v: { threadId: `thread-block-${i}` } }),
                        replyHandoffActionPluginId: "happier.channel.telegram",
                        replyHandoffActionLocalId: "reply",
                        replyHandoffTargetMachineId: machineId,
                        replyHandoffTargetMachineInstallationId: `install-block-${i}`,
                        replyHandoffTargetMaterializationId: `mat-block-${i}`,
                        replyHandoffId: `handoff-block-${i}-${randomUUID()}`,
                        replyHandoffState: "handingOff",
                        replyHandoffAttempt: 1,
                        scheduledAt: now,
                        dueAt: now,
                        startedAt: now,
                        finishedAt: now,
                        revision: 1,
                    },
                });
                blockHandoffRuns.push({ accountId, automationId, runId: handoffRunId });
            }
        }

        const catalogOps = { upsert: 0, updateMany: 0, findMany: 0, createMany: 0 };
        let replyHandoffDiscoveryReads = 0;
        let runSummaryAccountChangeCreateManys = 0;
        let runSummaryAccountChangeRowsWritten = 0;

        const stop = observeSqliteRequests({
            before: (request) => {
                if (request.model === "AutomationEventCatalogState") {
                    if (request.action === "upsertOne" || request.action === "upsert") catalogOps.upsert += 1;
                    else if (request.action === "updateMany") catalogOps.updateMany += 1;
                    else if (request.action === "findMany") catalogOps.findMany += 1;
                    else if (request.action === "createMany") catalogOps.createMany += 1;
                }
                if (request.model === "AutomationRun" && request.action === "findMany") {
                    const where = (request.args as { where?: Record<string, unknown> } | undefined)?.where;
                    if (where?.causeKind === "conversation") {
                        replyHandoffDiscoveryReads += 1;
                    }
                }
                if (request.model === "AccountChange" && request.action === "createMany") {
                    const data = (request.args as { data?: Array<{ entityId?: string }> } | undefined)?.data;
                    if (Array.isArray(data)) {
                        const summaryRows = data.filter(
                            (row) => typeof row.entityId === "string" && row.entityId.startsWith("automation-run-summary:"),
                        );
                        if (summaryRows.length > 0) {
                            runSummaryAccountChangeCreateManys += 1;
                            runSummaryAccountChangeRowsWritten += summaryRows.length;
                        }
                    }
                }
            },
        });

        let removalResult: Awaited<ReturnType<typeof removeAutomationMachineAssignmentsTx>>;
        try {
            removalResult = await inTx((tx) =>
                removeAutomationMachineAssignmentsTx({
                    tx,
                    accountId: machineOwner.id,
                    machineId,
                    markMachineUnavailableTx: async (innerTx) => {
                        await innerTx.machine.update({
                            where: { id: machineId },
                            data: { revokedAt: now },
                        });
                    },
                }),
            );
        } finally {
            stop();
        }

        // 1) Catalog revisions: 0 upserts + 1 updateMany + 1 findMany + 1 createMany (was 8 per-account upserts).
        expect(catalogOps.upsert).toBe(0);
        expect(catalogOps.updateMany).toBe(1);
        expect(catalogOps.findMany).toBe(1);
        expect(catalogOps.createMany).toBe(1);

        // 2) Revoked-machine reply handoff discovery: 1 batched findMany across all 8 accounts (was 8).
        expect(replyHandoffDiscoveryReads).toBe(1);

        // 3) Multi-account run summary AccountChange publications: coalesced into 1 batched write (all 14 summary rows) instead of 14 per-account writes.
        expect(runSummaryAccountChangeCreateManys).toBe(1);
        expect(runSummaryAccountChangeRowsWritten).toBe(14);

        // Verify exact persisted DB state parity.
        expect(removalResult.affectedAutomationIds).toHaveLength(8);
        expect(removalResult.disabledAutomationIds).toHaveLength(8);
        expect(await db.automation.count({ where: { id: { in: automationIds }, enabled: true } })).toBe(0);
        expect(await db.automationAssignment.count({ where: { machineId } })).toBe(0);

        const catalogs = await db.automationEventCatalogState.findMany({
            where: { accountId: { in: accounts.map((a) => a.id) } },
            select: { accountId: true, eventSourceDefinitionsRevision: true },
        });
        const revByAccount = new Map(catalogs.map((c) => [c.accountId, c.eventSourceDefinitionsRevision]));
        expect(catalogs).toHaveLength(8);
        for (const account of accounts.slice(0, 5)) {
            expect(revByAccount.get(account.id)).toBe(3n);
        }
        for (const account of accounts.slice(5)) {
            expect(revByAccount.get(account.id)).toBe(1n);
        }

        // All 8 stranded runs settled to cancelled with run_cancelled event + summary AccountChange row.
        const strandedAfter = await db.automationRun.findMany({
            where: { id: { in: strandedRunIds.map((r) => r.runId) } },
            select: { id: true, state: true },
        });
        expect(strandedAfter).toHaveLength(8);
        for (const row of strandedAfter) {
            expect(row.state).toBe("cancelled");
        }
        expect(
            await db.automationRunEvent.count({
                where: { runId: { in: strandedRunIds.map((r) => r.runId) }, type: "run_cancelled" },
            }),
        ).toBe(8);

        // All 4 ready-attempt-0 reply handoffs suppressed; all 2 handingOff-attempt-1 reply handoffs blocked + event.
        const suppressedAfter = await db.automationRun.findMany({
            where: { id: { in: suppressHandoffRuns.map((r) => r.runId) } },
            select: { id: true, replyHandoffState: true },
        });
        expect(suppressedAfter).toHaveLength(4);
        for (const row of suppressedAfter) {
            expect(row.replyHandoffState).toBe("suppressed");
        }

        const blockedAfter = await db.automationRun.findMany({
            where: { id: { in: blockHandoffRuns.map((r) => r.runId) } },
            select: { id: true, replyHandoffState: true },
        });
        expect(blockedAfter).toHaveLength(2);
        for (const row of blockedAfter) {
            expect(row.replyHandoffState).toBe("blocked");
        }
        const blockedEvents = await db.automationRunEvent.findMany({
            where: {
                runId: { in: blockHandoffRuns.map((r) => r.runId) },
                type: AUTOMATION_REPLY_HANDOFF_BLOCKED_EVENT_TYPE,
            },
            select: { runId: true, payload: true },
        });
        expect(blockedEvents).toHaveLength(2);
        for (const ev of blockedEvents) {
            expect(ev.payload).toEqual({ errorCode: "targetUnavailable" });
        }

        // Every single settled run (8 stranded + 4 suppressed + 2 blocked = 14) must have its AccountChange summary row.
        const allSettledRuns = [...strandedRunIds, ...suppressHandoffRuns, ...blockHandoffRuns];
        for (const item of allSettledRuns) {
            const summaryChange = await db.accountChange.findUnique({
                where: {
                    accountId_kind_entityId: {
                        accountId: item.accountId,
                        kind: "automation",
                        entityId: buildAutomationRunSummaryChangeEntityIdV1(item.automationId, item.runId),
                    },
                },
                select: { cursor: true },
            });
            expect(summaryChange?.cursor).toBeGreaterThan(0);
        }
    });

    it("batches queued armed workflow run discovery across hosted-escrow and private-provision-broker arms in withdrawHostedEscrowArmsInTx", async () => {
        const now = new Date("2026-12-18T00:00:00.000Z");
        const account = await db.account.create({
            data: { publicKey: `pk-${randomUUID()}`, encryptionMode: "plain" },
        });

        const hostedArmIds: string[] = [];
        for (let i = 0; i < 10; i += 1) {
            const auto = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: `Hosted arm ${i}`,
                    enabled: true,
                    templateCiphertext: "{}",
                    armedWorkflowGrant: { issuerMode: "hosted_escrow", v: 1 },
                },
                select: { id: true },
            });
            hostedArmIds.push(auto.id);
        }
        const brokerArmIds: string[] = [];
        for (let i = 0; i < 2; i += 1) {
            const auto = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: `Broker arm ${i}`,
                    enabled: true,
                    templateCiphertext: "{}",
                    armedWorkflowGrant: { issuerMode: "private_provision_broker", v: 1 },
                },
                select: { id: true },
            });
            brokerArmIds.push(auto.id);
        }
        const deviceArm = await db.automation.create({
            data: {
                accountId: account.id,
                name: "Device arm (retained)",
                enabled: true,
                templateCiphertext: "{}",
                armedWorkflowGrant: { issuerMode: "device", v: 1 },
            },
            select: { id: true },
        });
        await db.automation.create({
            data: {
                accountId: account.id,
                name: "Unarmed automation",
                enabled: true,
                templateCiphertext: "{}",
            },
            select: { id: true },
        });

        // Queued unstarted pending-custody runs on hostedArm[2] and brokerArm[1] -> must fail with automation_rearm_required.
        const hostedQueuedRun = await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: hostedArmIds[2]!,
                originKind: "automation",
                causeKind: "manual",
                causeOccurredAt: now,
                state: "queued",
                attempt: 0,
                workflowCustodyState: "pending",
                scheduledAt: now,
                dueAt: now,
                revision: 1,
            },
            select: { id: true },
        });
        const brokerQueuedRun = await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: brokerArmIds[1]!,
                originKind: "automation",
                causeKind: "manual",
                causeOccurredAt: now,
                state: "queued",
                attempt: 0,
                workflowCustodyState: "pending",
                scheduledAt: now,
                dueAt: now,
                revision: 1,
            },
            select: { id: true },
        });
        // Queued run on device arm -> must remain queued.
        const deviceQueuedRun = await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: deviceArm.id,
                originKind: "automation",
                causeKind: "manual",
                causeOccurredAt: now,
                state: "queued",
                attempt: 0,
                workflowCustodyState: "pending",
                scheduledAt: now,
                dueAt: now,
                revision: 1,
            },
            select: { id: true },
        });
        // Already-running run on hostedArm[4] -> must remain running.
        const hostedRunningRun = await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: hostedArmIds[4]!,
                originKind: "automation",
                causeKind: "manual",
                causeOccurredAt: now,
                state: "running",
                attempt: 1,
                startedAt: now,
                workflowCustodyState: "pending",
                executionInputEnvelope: JSON.stringify({ t: "plain", v: {} }),
                scheduledAt: now,
                dueAt: now,
                revision: 2,
            },
            select: { id: true },
        });

        let automationRunFindManyCalls = 0;
        const stop = observeSqliteRequests({
            before: (request) => {
                if (request.model === "AutomationRun" && request.action === "findMany") {
                    automationRunFindManyCalls += 1;
                }
            },
        });
        try {
            await inTx((tx) => withdrawHostedEscrowArmsInTx(tx, account.id, now, 'hosted_escrow'));
        } finally {
            stop();
        }

        // Before optimization: 12 sequential AutomationRun.findMany calls (1 per hosted/broker arm).
        // After optimization: 1 chunked AutomationRun.findMany with automationId: { in: [...] }.
        expect(automationRunFindManyCalls).toBe(1);

        // Verify exact persisted DB state parity.
        const withdrawnArmsAfter = await db.automation.findMany({
            where: { id: { in: [...hostedArmIds, ...brokerArmIds] } },
            select: { id: true, armedWorkflowGrant: true },
        });
        expect(withdrawnArmsAfter).toHaveLength(12);
        for (const arm of withdrawnArmsAfter) {
            expect(arm.armedWorkflowGrant).toBeNull();
        }
        const deviceArmAfter = await db.automation.findUniqueOrThrow({
            where: { id: deviceArm.id },
            select: { armedWorkflowGrant: true },
        });
        expect(deviceArmAfter.armedWorkflowGrant).toEqual({ issuerMode: "device", v: 1 });

        const hostedQueuedAfter = await db.automationRun.findUniqueOrThrow({
            where: { id: hostedQueuedRun.id },
            select: { state: true, errorCode: true, workflowCustodyState: true, finishedAt: true },
        });
        expect(hostedQueuedAfter.state).toBe("failed");
        expect(hostedQueuedAfter.errorCode).toBe("automation_rearm_required");
        expect(hostedQueuedAfter.workflowCustodyState).toBe("settled");
        expect(hostedQueuedAfter.finishedAt).not.toBeNull();

        const brokerQueuedAfter = await db.automationRun.findUniqueOrThrow({
            where: { id: brokerQueuedRun.id },
            select: { state: true, errorCode: true, workflowCustodyState: true, finishedAt: true },
        });
        expect(brokerQueuedAfter.state).toBe("failed");
        expect(brokerQueuedAfter.errorCode).toBe("automation_rearm_required");
        expect(brokerQueuedAfter.workflowCustodyState).toBe("settled");
        expect(brokerQueuedAfter.finishedAt).not.toBeNull();

        const deviceQueuedAfter = await db.automationRun.findUniqueOrThrow({
            where: { id: deviceQueuedRun.id },
            select: { state: true, errorCode: true, workflowCustodyState: true },
        });
        expect(deviceQueuedAfter).toEqual({
            state: "queued",
            errorCode: null,
            workflowCustodyState: "pending",
        });

        const hostedRunningAfter = await db.automationRun.findUniqueOrThrow({
            where: { id: hostedRunningRun.id },
            select: { state: true, errorCode: true, workflowCustodyState: true },
        });
        expect(hostedRunningAfter).toEqual({
            state: "running",
            errorCode: null,
            workflowCustodyState: "pending",
        });
    });
});
