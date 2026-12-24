import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Prisma } from "@prisma/client";
import { automationSubjectKeyV1 } from "@happier-dev/protocol/automations/automationSubjectV1";
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { retainMachinePresenceTransitionInTx } from "./machinePresenceTransitions";

const SERVER_ID = "srv_presenceBatch";

describe("Machine presence recipient batches", () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({
            tempDirPrefix: "happier-machine-presence-batch-",
            initAuth: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: SERVER_ID, HAPPIER_FEATURE_WORKFLOWS__ENABLED: "1" },
        });
    }, 180_000);

    afterAll(async () => {
        await sqlite?.close();
    });

    async function seedPresenceTriggerAccounts(params: {
        machineId: string;
        ownerId: string;
        totalRecipients: number;
        triggeredCount: number;
    }) {
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2,
            templateVersion: 1,
            triggerEvidence: null,
            workflow: { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } },
        });
        if (recipe.kind !== "available") throw new Error("workflow_recipe_invalid");

        const recipientIds: string[] = [params.ownerId];
        const extraAccounts: Array<{ id: string; publicKey: string; encryptionMode: string }> = [];
        for (let i = 1; i < params.totalRecipients; i += 1) {
            const id = `pres-rec-${String(i).padStart(4, "0")}`;
            recipientIds.push(id);
            extraAccounts.push({ id, publicKey: `pk-${id}`, encryptionMode: "plain" });
        }
        if (extraAccounts.length > 0) {
            await db.account.createMany({ data: extraAccounts });
        }

        const executorMachines: Array<{ id: string; accountId: string; metadata: string }> = [];
        const automations: Prisma.AutomationCreateManyInput[] = [];
        const triggers: Prisma.AutomationTriggerCreateManyInput[] = [];
        const subjectKey = automationSubjectKeyV1({ kind: "machine", serverId: SERVER_ID, machineId: params.machineId });

        for (let i = 0; i < params.triggeredCount; i += 1) {
            const accountId = recipientIds[i === 0 ? 0 : recipientIds.length - 1]!;
            const execId = `exec-${i}-${randomUUID()}`;
            const autoId = `auto-${i}-${randomUUID()}`;
            const trigId = `trig-${String(i).padStart(4, "0")}`;
            executorMachines.push({ id: execId, accountId, metadata: "{}" });
            automations.push({
                id: autoId,
                accountId,
                name: `Presence ${i}`,
                enabled: true,
                templateCiphertext: recipe.serialized,
                templateVersion: 1,
                workflowDefinitionId: "builtin:keep-going",
            });
            triggers.push({
                id: trigId,
                automationId: autoId,
                kind: "pluginEvent",
                enabled: true,
                revision: 1,
                eventPluginId: "happier.machine.services",
                eventLocalId: "machine-offline",
                sourceSelectorId: randomUUID(),
                sourceContractVersion: 1,
                observationTransport: "checkpointedPull",
                watcherMachineId: execId,
                watcherMachineInstallationId: `inst-${i}`,
                watcherPluginId: "happier.machine.services",
                watcherMaterializationId: `mat-${i}`,
                definitionEnvelope: "opaque",
                subjectKind: "machine",
                subjectKey,
            });
        }
        if (executorMachines.length > 0) await db.machine.createMany({ data: executorMachines });
        if (automations.length > 0) await db.automation.createMany({ data: automations });
        if (triggers.length > 0) await db.automationTrigger.createMany({ data: triggers });
        return recipientIds;
    }

    it("publishes the transition to each recipient in a large batch", async () => {
        const ownerId = "pres-rec-0000";
        const machineId = `mach-${randomUUID()}`;
        await db.account.create({ data: { id: ownerId, publicKey: "pk-owner", encryptionMode: "plain" } });
        await db.machine.create({ data: { id: machineId, accountId: ownerId, metadata: "{}", active: true } });
        const recipientIds = await seedPresenceTriggerAccounts({
            machineId,
            ownerId,
            totalRecipients: 1050,
            triggeredCount: 2,
        });

        // The computer has a key on its way when it goes offline.
        for (const accountId of [ownerId, recipientIds.at(-1)!]) await inTx(async tx => { await markAccountChanged(tx, {
            accountId, kind: "machine", entityId: machineId, hint: { contentRootUpgradePhase: "delivered" } }); });

        const occurredAt = Date.now();
        await inTx(tx => retainMachinePresenceTransitionInTx(tx, {
            machineId,
            active: false,
            occurredAt,
            recipientAccountIds: recipientIds,
        }));

        expect(await db.accountChange.count({ where: { kind: "machine", entityId: machineId } })).toBe(1050);
        const triggered = await db.accountChange.findUniqueOrThrow({
            where: { accountId_kind_entityId: { accountId: recipientIds.at(-1)!, kind: "machine", entityId: machineId } },
            select: { hint: true },
        });
        expect(triggered.hint).toMatchObject({ contentRootUpgradePhase: "delivered", machinePresence: { transition: "offline", revision: 1 } });
    });
});
