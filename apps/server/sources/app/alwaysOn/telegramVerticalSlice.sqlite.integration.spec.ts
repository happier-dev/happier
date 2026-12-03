import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";
import {
    MACHINE_PLAIN_DATA_KEY_MARKER,
    decodeBase64,
    encodePlainMachineStoredContent,
} from "@happier-dev/protocol";
import { SavedSecretResourceStoredContentV1Schema } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { restoreEnv, snapshotEnv } from "@/testkit/env";
import { encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import {
    bindPresetAcquiredMachineToAutomationRunInTx,
    readManagedWakeTargets,
} from "@/app/machines/managed/managedWake";

import { admitTelegramWebhookUpdate } from "./telegramWebhookIngress";
import { createTelegramReplyHandoffDispatcher } from "./telegramReplyDispatcher";

function encodePlainSecret(resourceId: string, name: string, value: string, allowHostedWorkerUse = true): string {
    return encodeSensitiveContentForAtRestStorage({
        contentMode: "plain",
        keyPath: ["storage", "saved_secret_resource", resourceId, "v1"],
        content: {
            t: "plain",
            v: {
                v: 1,
                name,
                kind: "token",
                value,
                allowHostedWorkerUse,
            },
        },
        contentSchema: SavedSecretResourceStoredContentV1Schema,
    });
}

function createPresetWorkflowTemplate(params: Readonly<{
    homeId: string;
    presetId: string;
    controllerMachineId: string;
}>): string {
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: 2,
        triggerEvidence: null,
        workflow: {
            t: "plain",
            v: {
                workspace: { directory: "/repo" },
                executionTarget: { kind: "session" },
                inlineDefinition: {
                    version: 1,
                    blocks: [{
                        kind: "action",
                        id: "reply",
                        actionId: "notifications.notify_me",
                        input: { message: { kind: "literal", value: "Telegram always-on reply" } },
                    }],
                },
            },
        },
        presetTarget: {
            homeId: params.homeId,
            presetId: params.presetId,
            controllerMachineId: params.controllerMachineId,
        },
    });
    if (serialized.kind !== "available") {
        throw new Error("Failed to serialize preset workflow recipe fixture");
    }
    return serialized.serialized;
}

describe("Always-On Telegram vertical slice (signed ingress + update_id dedup → Automation admission → U6 preset wake → reply handoff → Telegram reply)", () => {
    let harness: LightSqliteHarness | undefined;
    const homeId = `srv_${"e".repeat(32)}`;
    const initialEnv = snapshotEnv();

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-tg-vertical-",
            initAuth: true,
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

    it("verifies signed webhook, deduplicates update_id, wakes U6 preset acquisition, binds sandbox, and delivers Telegram reply via connection_worker", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const controllerKeys = tweetnacl.sign.keyPair();
        const controller = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                installationId: randomUUID(),
                active: true,
                installationPublicKey: new Uint8Array(controllerKeys.publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: "tg-controller",
                    platform: "linux",
                    happyCliVersion: "test",
                    homeDir: "/home/controller",
                    happyHomeDir: "/home/controller/.happier",
                }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: {
                    externalActionExecutionAuthorization: { protocolVersions: [1] },
                    projectFiniteExecution: { protocolVersions: [1] },
                    requesterExecutionIsolation: { protocolVersions: [1] },
                },
            },
        });

        const presetId = `preset_${randomUUID()}`;
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "Telegram Always-On Automation",
                enabled: true,
                templateVersion: 2,
                templateCiphertext: createPresetWorkflowTemplate({
                    homeId,
                    presetId,
                    controllerMachineId: controller.id,
                }),
            },
        });

        const webhookSecretId = `sec-tg-hook-${randomUUID().slice(0, 8)}`;
        const botTokenSecretId = `sec-tg-bot-${randomUUID().slice(0, 8)}`;
        const webhookSecretValue = "tg-webhook-secret-token-xyz";
        const botTokenValue = "987654:AAH-test-bot-token";

        await db.savedSecretResource.createMany({
            data: [
                {
                    id: webhookSecretId,
                    ownerAccountId: account.id,
                    displayName: "Telegram Webhook Secret",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent: encodePlainSecret(webhookSecretId, "Telegram Webhook Secret", webhookSecretValue, true),
                },
                {
                    id: botTokenSecretId,
                    ownerAccountId: account.id,
                    displayName: "Telegram Bot Token",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent: encodePlainSecret(botTokenSecretId, "Telegram Bot Token", botTokenValue, true),
                },
            ],
        });

        const bindingId = `tg-binding-${randomUUID().slice(0, 8)}`;
        const rawUpdate = {
            update_id: 900100,
            message: {
                message_id: 42,
                date: Math.floor(Date.now() / 1000),
                chat: { id: -100123456, type: "supergroup" },
                message_thread_id: 7,
                text: "Check deploy status",
            },
        };

        // 1. Wrong webhook secret token is rejected fail-closed with 401.
        const rejected = await admitTelegramWebhookUpdate({
            requesterAccountId: account.id,
            automationId: automation.id,
            bindingId,
            webhookSecretRef: { resourceId: webhookSecretId, expectedRevision: 1 },
            botTokenSecretRef: { resourceId: botTokenSecretId, expectedRevision: 1 },
            headers: { "x-telegram-bot-api-secret-token": "wrong-token" },
            payload: rawUpdate,
        });
        expect(rejected).toEqual({ kind: "rejected", statusCode: 401, code: "unauthorized" });

        // 2. Valid signed webhook admits AutomationRun + publishes U6 preset acquisition wake.
        const admitted = await admitTelegramWebhookUpdate({
            requesterAccountId: account.id,
            automationId: automation.id,
            bindingId,
            webhookSecretRef: { resourceId: webhookSecretId, expectedRevision: 1 },
            botTokenSecretRef: { resourceId: botTokenSecretId, expectedRevision: 1 },
            headers: { "x-telegram-bot-api-secret-token": webhookSecretValue },
            payload: rawUpdate,
        });
        expect(admitted.kind).toBe("accepted");
        if (admitted.kind !== "accepted") throw new Error("Expected accepted");
        expect(admitted.duplicate).toBe(false);

        // 3. Duplicate Telegram delivery with the same update_id rejoins the exact same runId.
        const duplicate = await admitTelegramWebhookUpdate({
            requesterAccountId: account.id,
            automationId: automation.id,
            bindingId,
            webhookSecretRef: { resourceId: webhookSecretId, expectedRevision: 1 },
            botTokenSecretRef: { resourceId: botTokenSecretId, expectedRevision: 1 },
            headers: { "x-telegram-bot-api-secret-token": webhookSecretValue },
            payload: rawUpdate,
        });
        expect(duplicate).toEqual({
            kind: "accepted",
            runId: admitted.runId,
            duplicate: true,
        });

        // 4. Lane 2 U6 controller census sees the exact preset acquisition wake.
        const wakeTargets = await readManagedWakeTargets({
            actorAccountId: account.id,
            request: {
                homeId,
                controller: { machineId: controller.id, installationId: controller.installationId! },
            },
        });
        expect(wakeTargets.presetAcquisitions).toHaveLength(1);
        expect(wakeTargets.presetAcquisitions?.[0]?.runId).toBe(admitted.runId);
        expect(wakeTargets.presetAcquisitions?.[0]?.presetId).toBe(presetId);

        // 5. Controller enrolls sandbox and binds it via Lane 2 U6 bindPresetAcquiredMachineToAutomationRunInTx.
        const guestKeys = tweetnacl.sign.keyPair();
        const guest = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                installationId: randomUUID(),
                active: true,
                installationPublicKey: new Uint8Array(guestKeys.publicKey),
                metadata: encodePlainMachineStoredContent({
                    host: "tg-sandbox",
                    platform: "linux",
                    happyCliVersion: "test",
                    homeDir: "/home/sandbox",
                    happyHomeDir: "/home/sandbox/.happier",
                }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
            },
        });
        const managed = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: account.id,
                controllerMachineId: controller.id,
                controllerInstallationId: controller.installationId,
                enrolledMachineId: guest.id,
                admittedActionRequestId: admitted.runId,
                presetId,
                allocation: "bound",
                creationState: "active",
                desired: "start",
                admittedInput: { enrollmentAccountId: account.id },
                launch: {
                    kind: "preset",
                    homeId,
                    presetId,
                    presetRevision: 1,
                    controller: { machineId: controller.id, installationId: controller.installationId },
                },
                resource: { contributionRef: { pluginId: "fixture.compute", localId: "vm" }, schemaVersion: 1, value: {} },
                retention: { kind: "unused", afterMs: 60_000, effect: "delete" },
                wakeOnAcceptedMessage: true,
            },
        });
        const bound = await inTx((tx) =>
            bindPresetAcquiredMachineToAutomationRunInTx(tx, {
                custodianAccountId: account.id,
                homeId,
                controller: { machineId: controller.id, installationId: controller.installationId! },
                runId: admitted.runId,
                managedId: managed.id,
                enrolledMachineId: guest.id,
            }),
        );
        expect(bound).toEqual({ bound: true });

        // 6. Reply handoff dispatcher sends Telegram reply via connection_worker + Lane 4 secret read.
        const fetchCalls: Array<{ url: string; body: unknown }> = [];
        const mockFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
            fetchCalls.push({
                url: String(url),
                body: init?.body ? JSON.parse(String(init.body)) : null,
            });
            return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
                status: 200,
                headers: { "content-type": "application/json" },
            });
        });

        const dispatchTelegramReply = createTelegramReplyHandoffDispatcher({ fetchImpl: mockFetch });
        const dispatchResult = await dispatchTelegramReply({
            requesterAccountId: account.id,
            handoffId: `${admitted.runId}#1`,
            bindingId,
            botTokenSecretRef: { resourceId: botTokenSecretId, expectedRevision: 1 },
            chatId: "-100123456",
            replyToMessageId: "42",
            messageThreadId: "7",
            text: "Deploy is green @team",
        });

        expect(dispatchResult).toEqual({ kind: "delivered", providerMessageId: "99" });
        expect(fetchCalls).toHaveLength(1);
        expect(fetchCalls[0]?.url).toBe(`https://api.telegram.org/bot${botTokenValue}/sendMessage`);
        expect(fetchCalls[0]?.body).toEqual({
            chat_id: "-100123456",
            text: "Deploy is green ＠team",
            reply_to_message_id: 42,
            message_thread_id: 7,
        });
    });
});
