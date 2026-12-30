import { createHmac, randomUUID } from "node:crypto";
import {
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
} from "@happier-dev/protocol";
import type { AutomationEventFilterV1 } from "@happier-dev/protocol/automations/automationEventFilterV1";
import type { AutomationOverlapPolicyV1 } from "@happier-dev/protocol/automations/automationTriggerDefinition";
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import { buildSep3415EventSourceInstanceIdV1 } from "@happier-dev/protocol/mcp/protocol2026V1";
import { db } from "@/storage/db";

const SIGNING_KEY_BYTES = Buffer.from("sep3415-test-signing-key-32bytes", "utf8");
export const SIGNING_SECRET = `whsec_${SIGNING_KEY_BYTES.toString("base64")}`;

export function signStandardWebhook(params: Readonly<{
    keyBytes?: Buffer;
    webhookId: string;
    webhookTimestamp: string;
    rawBody: Uint8Array;
}>): string {
    const key = params.keyBytes ?? SIGNING_KEY_BYTES;
    const digest = createHmac("sha256", key)
        .update(`${params.webhookId}.${params.webhookTimestamp}.`)
        .update(params.rawBody)
        .digest("base64");
    return `v1,${digest}`;
}

export async function seedOfflineAutomationTriggerFixture(
    filter: AutomationEventFilterV1 | null = null,
    existingAccount?: Readonly<{ id: string; encryptionMode?: string }>,
    source?: Readonly<{ serverId: string; eventName: string; delivery: "webhook" }>,
    overlapPolicy?: AutomationOverlapPolicyV1,
) {
    const account = existingAccount ?? await db.account.create({
        data: { publicKey: randomUUID(), encryptionMode: "plain" },
    });
    const encrypted = account.encryptionMode === "e2ee";
    const machineId = randomUUID();
    // Machine is explicitly offline (`active: false`) to prove devices-off Always-On admission.
    await db.machine.create({
        data: {
            id: machineId,
            accountId: account.id,
            metadata: "{}",
            active: false,
            lastActiveAt: new Date("2026-12-01T00:00:00.000Z"),
        },
    });
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: 1,
        triggerEvidence: null,
        workflow: encrypted ? { t: "encrypted", c: "opaque-workflow-recipe" } : {
            t: "plain",
            v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } },
        },
    });
    if (recipe.kind !== "available") throw new Error("workflow_recipe_invalid");
    const automation = await db.automation.create({
        data: {
            accountId: account.id,
            name: "SEP-3415 Always-On Workflow",
            enabled: true,
            templateCiphertext: recipe.serialized,
            templateVersion: 1,
            workflowDefinitionId: "builtin:keep-going",
        },
    });
    await db.automationAssignment.create({
        data: { automationId: automation.id, machineId, enabled: true },
    });
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
    const eventRef = { pluginId: "happier.mcp.events", localId: "mcp-event" };
    await db.automationTrigger.create({
        data: {
            id: triggerId,
            automationId: automation.id,
            kind: "pluginEvent",
            enabled: true,
            revision: 1,
            eventPluginId: eventRef.pluginId,
            eventLocalId: eventRef.localId,
            sourceSelectorId,
            sourceContractVersion: 1,
            observationTransport: "durablePush",
            webhookEndpointId: `wh_ep_${randomUUID()}`,
            observationStartsAt: new Date("2026-12-01T00:00:00.000Z"),
            definitionEnvelope: JSON.stringify(
                encrypted ? { t: "encrypted", c: "opaque-trigger-definition" } : sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: "plain",
                    binding: {
                        v: 1,
                        automationId: automation.id,
                        triggerId,
                        triggerRevision: 1,
                        triggerKind: "pluginEvent",
                        eventRef,
                        sourceSelectorId,
                    },
                    definition: {
                        v: 1,
                        sourceInstanceId: source ? buildSep3415EventSourceInstanceIdV1(source) : "mcp:linear-server:issues.opened",
                        sourceConfig: source ?? { serverId: "linear-server", event: "issues.opened" },
                        displayLabel: "MCP event",
                        filter,
                        ...(overlapPolicy ? { overlapPolicy } : {}),
                        maximumObservationAgeMs: null,
                    },
                }),
            ),
        },
    });
    return { account, machineId, automation, triggerId, sourceSelectorId, eventRef };
}
