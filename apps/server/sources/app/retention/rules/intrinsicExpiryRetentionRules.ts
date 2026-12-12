import { pruneExpiredKeyChallengesV2 } from '@/app/auth/keyChallengeV2';
import { cleanupExpiredAccountEncryptionTransitions } from '@/app/encryption/accountEncryptionTransitionCoordinator';
import { pruneExpiredTerminalHostedSandboxLeases } from '@/app/sandboxes/sandboxLedger';
import { pruneExpiredSessionSubagentCustodyReceipts } from '@/app/session/subagents/sessionSubagentCustodyService';
import {
    ageOverduePluginWebhookDeliveriesV1,
    recoverExpiredPluginWebhookClaimsV1,
} from '@/app/plugins/webhooks/claimStore';
import { retireExpiredPluginWebhookCredentialsV1 } from '@/app/plugins/webhooks/credentialStore';
import { purgeExpiredPluginWebhookDeliveriesV1 } from '@/app/plugins/webhooks/retention';
import {
    renewSep3415WebhookSubscriptionOverHttpV1,
    sweepSep3415WebhookSubscriptionRenewalsV1,
} from '@/app/plugins/webhooks/sep3415WebhookIngress';
import type { RetentionRule, RetentionRuleResult } from '@/app/retention/runtime/retentionRuleRegistry';
import { log } from '@/utils/logging/log';

// Scheduled ticks run under the retention lock. Resume a scan if a tick uses up its budget.
let afterSep3415EndpointId: string | undefined;

/** The webhook stores accept at most this many rows per pass. */
const MAX_WEBHOOK_BATCH_SIZE = 500;

function webhookBatchSize(batchSize: number): number {
    return Math.max(1, Math.min(batchSize, MAX_WEBHOOK_BATCH_SIZE));
}

function intrinsicRule(
    id: string,
    pass: (batchSize: number, now: Date) => Promise<Readonly<{ changed: number; full: boolean; examined?: number }>>,
    scheduledMaintenance?: true,
): RetentionRule {
    return {
        id,
        ...(scheduledMaintenance ? { scheduledMaintenance } : {}),
        run: async ({ batchSize, dryRun, now }): Promise<RetentionRuleResult> => {
            if (dryRun) return { id, deleted: 0, hasMore: false };
            try {
                const result = await pass(webhookBatchSize(batchSize), now);
                return {
                    id,
                    deleted: scheduledMaintenance ? 0 : result.changed,
                    candidatesExamined: result.examined,
                    hasMore: result.full,
                };
            } catch {
                // These passes touch ciphertext metadata only. Keep the diagnostic to the
                // pass id so a database error cannot copy query parameters into logs, and
                // let the sweep's other rules run; the next sweep retries.
                log(
                    { module: 'retention', level: 'warn', errorCode: 'intrinsic_expiry_pass_failed', rule: id },
                    'Intrinsic expiry pass failed',
                );
                return { id, deleted: 0, hasMore: false };
            }
        },
    };
}

/**
 * Expiry that each record carries itself (lease, acceptance window, payload/metadata
 * deadlines, transition expiry). Applying the sweep runs these passes regardless of
 * the operator's age-retention switch. Every deadline stays authoritative where it is read
 * (claim selection, credential verification, status reads, transition admission);
 * these passes only persist what those readers already treat as expired.
 */
export function createIntrinsicExpiryRetentionRules(): readonly RetentionRule[] {
    return [
        intrinsicRule('pluginWebhookClaimRecovery', async (batchSize, now) => {
            const result = await recoverExpiredPluginWebhookClaimsV1({ batchSize, now });
            const changed = result.requeued + result.deadLettered;
            return { changed, full: changed >= batchSize };
        }),
        intrinsicRule('pluginWebhookDeliveryAging', async (batchSize, now) => {
            const result = await ageOverduePluginWebhookDeliveriesV1({ batchSize, now });
            return { changed: result.deadLettered, full: result.deadLettered >= batchSize };
        }),
        intrinsicRule('pluginWebhookCredentialRetirement', async (batchSize) => {
            const result = await retireExpiredPluginWebhookCredentialsV1({ batchSize });
            return { changed: result.retired, full: result.retired >= batchSize };
        }),
        intrinsicRule('pluginWebhookDeliveryPurge', async (batchSize) => {
            const result = await purgeExpiredPluginWebhookDeliveriesV1({ batchSize });
            const changed = result.payloadsPurged + result.metadataDeleted + result.tombstonesDeleted;
            return { changed, full: changed >= batchSize };
        }),
        intrinsicRule('sep3415WebhookSubscriptionRenewal', async (batchSize, now) => {
            const result = await sweepSep3415WebhookSubscriptionRenewalsV1({
                batchSize,
                ...(afterSep3415EndpointId === undefined ? {} : { afterEndpointId: afterSep3415EndpointId }),
                now,
                renewSubscription: renewSep3415WebhookSubscriptionOverHttpV1,
            });
            afterSep3415EndpointId = result.nextEndpointId;
            return {
                changed: result.renewed + result.warned,
                full: result.nextEndpointId !== undefined,
                examined: result.examined,
            };
        }, true),
        intrinsicRule('accountEncryptionTransitionExpiry', async () => {
            // One bounded chunk of the earliest expired transition per call; the sweep
            // calls again while a chunk made progress.
            const result = await cleanupExpiredAccountEncryptionTransitions();
            const changed = result.expiredTransitionCount + result.removedStageCount;
            return { changed, full: changed > 0 };
        }),
        intrinsicRule('sessionSubagentCustodyReceiptExpiry', async (batchSize, now) => {
            const result = await pruneExpiredSessionSubagentCustodyReceipts({ batchSize, now });
            return { changed: result.deleted, full: result.hasMore };
        }),
        intrinsicRule('keyChallengeV2Expiry', async (batchSize, now) => {
            const result = await pruneExpiredKeyChallengesV2({ batchSize, now });
            return { changed: result.deleted, full: result.hasMore };
        }),
        intrinsicRule('hostedSandboxLeaseExpiry', async (batchSize, now) => {
            const result = await pruneExpiredTerminalHostedSandboxLeases({ batchSize, now });
            return { changed: result.deleted, full: result.hasMore };
        }),
    ];
}
