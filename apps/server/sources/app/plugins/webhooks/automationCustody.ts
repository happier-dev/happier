import type { PluginWebhookConversationOriginV1 } from "@happier-dev/protocol/plugins/webhooks/deliveryV1";

import { workerLeaseActiveWhere } from "@/app/workers/workerLeaseContract";
import { inTx, type Tx } from "@/storage/inTx";

import { markPluginWebhookAccountChangedInTxV1 } from "./accountChange";

export type PluginWebhookAutomationOrigin = Readonly<{ deliveryId: string; pluginId: string }>;

/** A retained Telegram observation can outlive successful settlement of its claim. */
export async function readPluginWebhookConversationOriginInTx(tx: Tx, input: Readonly<{
    accountId: string;
    machineId: string;
    machineInstallationId: string;
    origin: PluginWebhookConversationOriginV1;
}>): Promise<PluginWebhookAutomationOrigin | null> {
    const delivery = await tx.pluginWebhookDelivery.findFirst({
        where: {
            id: input.origin.deliveryId,
            endpointId: input.origin.endpointId,
            accountId: input.accountId,
            verifierKind: "telegram_secret_token_v1",
            targetMachineId: input.machineId,
            targetMachineInstallationId: input.machineInstallationId,
            OR: [
                { state: "succeeded", terminalDisposition: "accepted" },
                {
                    state: "claimed",
                    executionStartedAt: { not: null },
                    leaseExpiresAt: workerLeaseActiveWhere(new Date()),
                    claimedByMachineId: input.machineId,
                    claimedByMachineInstallationId: input.machineInstallationId,
                },
            ],
        },
        select: { id: true, targetPluginId: true },
    });
    return delivery ? { deliveryId: delivery.id, pluginId: delivery.targetPluginId } : null;
}

/** Link the first new final-result Run admitted from the exact webhook delivery. */
export async function linkPluginWebhookAutomationRunInTx(tx: Tx, input: Readonly<{
    accountId: string;
    deliveryId: string;
    pluginId: string;
    runId: string;
}>): Promise<void> {
    const linked = await tx.pluginWebhookDelivery.updateMany({
        where: { id: input.deliveryId, accountId: input.accountId, automationRunId: null },
        data: { automationRunId: input.runId },
    });
    if (linked.count === 1) await markPluginWebhookAccountChangedInTxV1(tx, input);
}

/**
 * An enrolled daemon reports confirmed external delivery of this exact
 * handoff. The Account, Run and frozen reply installation select the row
 * admitted by webhook custody. An unrelated final result has no row to update.
 */
export async function recordPluginWebhookAutomationReply(input: Readonly<{
    accountId: string;
    machineId: string;
    machineInstallationId: string;
    runId: string;
    handoffId: string;
    now?: Date;
}>): Promise<void> {
    await inTx(async (tx) => {
        const delivery = await tx.pluginWebhookDelivery.findFirst({
            where: { accountId: input.accountId, automationRunId: input.runId, repliedAt: null },
            select: { id: true, targetPluginId: true },
        });
        if (!delivery) return;
        const run = await tx.automationRun.findFirst({
            where: {
                id: input.runId,
                accountId: input.accountId,
                state: "succeeded",
                OR: [
                    {
                        causeKind: "conversation",
                        replyHandoffId: input.handoffId,
                        replyHandoffTargetMachineId: input.machineId,
                        replyHandoffTargetMachineInstallationId: input.machineInstallationId,
                    },
                    {
                        causeKind: "trigger",
                        causeTriggerKind: "pluginEvent",
                        replyHandoffId: input.handoffId,
                        replyHandoffTargetMachineId: input.machineId,
                        replyHandoffTargetMachineInstallationId: input.machineInstallationId,
                    },
                    {
                        causeKind: "trigger",
                        causeTriggerKind: "pluginEvent",
                        replyHandoffId: null,
                        claimedByMachineId: input.machineId,
                    },
                ],
            },
            select: { id: true },
        });
        if (!run) return;
        const recorded = await tx.pluginWebhookDelivery.updateMany({
            where: { id: delivery.id, accountId: input.accountId, automationRunId: run.id, repliedAt: null },
            data: { repliedAt: input.now ?? new Date() },
        });
        if (recorded.count === 1) {
            await markPluginWebhookAccountChangedInTxV1(tx, {
                accountId: input.accountId,
                pluginId: delivery.targetPluginId,
            });
        }
    }, { transactionClass: "plugin-webhook-automation-reply" });
}
