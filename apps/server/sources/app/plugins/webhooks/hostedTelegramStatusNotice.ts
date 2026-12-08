import type { TelegramHostedStatusNotice } from '@happier-dev/plugins-channel-telegram/hosted';
import {
    PluginWebhookRoutingPolicyV1Schema,
    PluginWebhookTelegramStatusNoticeBindingV1Schema,
    type PluginWebhookTelegramStatusNoticeBindingV1,
} from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { PluginWebhookHostedStatusNoticeOutcomeV1Schema } from '@happier-dev/protocol/plugins/webhooks/statusV1';
import { ExecutionTargetV1Schema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import type { ManagedPresetAcquisitionFailureV1 } from '@happier-dev/protocol/machines/managed/managedPolicyV1';

import { runHostedTelegramStatusNotice } from '@/app/workers/hostedWorkerExecution';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

import { markPluginWebhookAccountChangedInTxV1 } from './accountChange';

export type PluginWebhookHostedStatusNoticeJob = Readonly<{
    deliveryId: string;
    accountId: string;
    pluginId: string;
    bindingId: string;
    binding: PluginWebhookTelegramStatusNoticeBindingV1;
}>;

type NoticeBudget = Readonly<{ expiresAt: Date; signal?: AbortSignal }>;
type WakeFailureStatus = Extract<TelegramHostedStatusNotice, { notice: 'wakeFailed' }>;
type PresetWakeFailure = Pick<ManagedPresetAcquisitionFailureV1, 'homeId' | 'presetId' | 'controller'> & { accountId: string };

/** Execute once for a newly committed, consented delivery. Only the receipt survives this call. */
export async function publishHostedTelegramStatusNotice(
    job: PluginWebhookHostedStatusNoticeJob,
    chatId: string,
    budget: NoticeBudget,
): Promise<void> {
    try {
        if (budget.signal?.aborted) return;
        await sendAndRecordHostedNotice(job, { chatId }, { notice: 'wakingMachine' }, budget);
    } catch {
        logNoticeFailure(job.deliveryId);
    }
}

/** Use the delivery's original endpoint revision and verified route; no message content is opened. */
export async function publishHostedTelegramWakeFailure(input: Readonly<{
    deliveryId: string;
    endpointId: string;
    status: WakeFailureStatus;
} & ({ machineId: string } | { preset: PresetWakeFailure })>): Promise<void> {
    try {
        const preset = 'preset' in input ? input.preset : null;
        const delivery = await inReadSnapshot(tx => tx.pluginWebhookDelivery.findFirst({
            where: { id: input.deliveryId, endpointId: input.endpointId, targetMachineId: 'machineId' in input ? input.machineId : null,
                ...(preset ? { accountId: preset.accountId } : {}), state: 'queued',
                metadataDeleteAt: { gt: new Date() }, endpoint: { enabled: true, revokedAt: null, releasedAt: null } },
            select: {
                accountId: true, targetPluginId: true, endpointRevision: true, metadataDeleteAt: true, statusNoticeOutcome: true, executionTarget: true,
                endpoint: { select: { revision: true, routingPolicy: true, telegramStatusNoticeBinding: true } },
            },
        }));
        if (!delivery || delivery.endpoint.revision !== delivery.endpointRevision
            || delivery.statusNoticeOutcome?.startsWith('wakeFailed:')) return;
        if (preset) {
            const target = ExecutionTargetV1Schema.safeParse(delivery.executionTarget);
            if (!target.success || target.data.kind !== 'managedPreset' || target.data.homeId !== preset.homeId
                || target.data.presetId !== preset.presetId || target.data.controllerMachineId !== preset.controller.machineId) return;
        }
        const binding = PluginWebhookTelegramStatusNoticeBindingV1Schema.safeParse(delivery.endpoint.telegramStatusNoticeBinding);
        const policy = PluginWebhookRoutingPolicyV1Schema.safeParse(delivery.endpoint.routingPolicy);
        if (!binding.success || !policy.success || policy.data.kind !== 'telegramSenderAllowListV1') return;
        await sendAndRecordHostedNotice({
            deliveryId: input.deliveryId, accountId: delivery.accountId, pluginId: delivery.targetPluginId,
            bindingId: input.endpointId, binding: binding.data,
        }, { chatId: policy.data.chatId, messageThreadId: policy.data.messageThreadId ?? undefined },
        input.status, { expiresAt: delivery.metadataDeleteAt });
    } catch {
        logNoticeFailure(input.deliveryId);
    }
}

/** Legacy receipts are bare outcomes from the initial waking notice. */
export function readHostedTelegramNoticeReceipt(stored: string | null) {
    const [kind, outcome, providerError] = stored?.split(':') ?? [];
    const parsed = PluginWebhookHostedStatusNoticeOutcomeV1Schema.safeParse(kind === 'wakeFailed' ? outcome : kind);
    if (!parsed.success) return null;
    const status: TelegramHostedStatusNotice = kind === 'wakeFailed'
        ? { notice: kind, ...(providerError === '5xx' ? { providerError } : {}) }
        : { notice: 'wakingMachine' };
    return { outcome: parsed.data, status };
}

async function sendAndRecordHostedNotice(
    job: PluginWebhookHostedStatusNoticeJob,
    address: Readonly<{ chatId: string; messageThreadId?: string }>,
    status: TelegramHostedStatusNotice,
    budget: NoticeBudget,
): Promise<void> {
    const result = await runHostedTelegramStatusNotice({
        requesterAccountId: job.accountId, jobId: job.deliveryId, bindingId: job.bindingId,
        binding: job.binding, ...address, status, ...budget,
    });
    const receipt = status.notice === 'wakeFailed'
        ? `wakeFailed:${result.kind}:${status.providerError ?? ''}` : result.kind;
    await inTx(async tx => {
        const updated = await tx.pluginWebhookDelivery.updateMany({
            where: { id: job.deliveryId, accountId: job.accountId,
                ...(status.notice === 'wakingMachine' ? { statusNoticeOutcome: null } : {
                    OR: [{ statusNoticeOutcome: null }, { statusNoticeOutcome: { not: { startsWith: 'wakeFailed:' } } }],
                }) },
            data: { statusNoticeOutcome: receipt, ...(result.kind === 'delivered' ? { statusNoticeSentAt: new Date() } : {}) },
        });
        if (updated.count) await markPluginWebhookAccountChangedInTxV1(tx, job);
    });
}

function logNoticeFailure(deliveryId: string): void {
    // Notice transport and receipt failures must never replace webhook or managed wake custody.
    warn({ module: 'telegram-status-notice', deliveryId }, 'Could not settle hosted status notice');
}
