import { AccountNoticePushDataV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { normalizeVerifiedEmail } from '@happier-dev/protocol/auth/verifiedEmail';

import { sendAccountExpoPushMessages } from '@/app/activity/accountPushTransport';
import { writeAccountNotice } from '@/app/activity/writeAccountNotice';
import { readAccountVerifiedMailboxInTx } from '@/app/auth/verifiedMailboxEvidence';
import type { AuthEmailDelivery } from '@/app/auth/email/authEmailDelivery';
import { createHomeAuthEmailDelivery } from '@/app/auth/email/homeAuthEmailDelivery';
import { createPolarClient, readPolarConfig, type PolarClient } from '@/app/billing/polarClient';
import { isIdentifiedBackupVaultOrder } from '@/app/billing/polarProductFacts';
import { readBackupVaultConfig } from '@/app/plans/backupVaultConfig';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';
import { lapsePurchaseKey, parseBackupVaultLapsePurchase } from './lapsePurchase';

const DAY_MS = 86_400_000;
const logModule = 'backup-vault-notices';
const source = { kind: 'host', topic: 'backup_vault' } as const;
type Phase = 'read_only' | 'deletion_warning';
type Channel = 'in_app' | 'push' | 'email';

const noticeKey = (accountId: string, lapsedAt: string, phase: Phase, channel: Channel) =>
    `backup-vault.notice.v1:${accountId}:${lapsedAt}:${phase}:${channel}`;

async function readSent(key: string): Promise<string | null> {
    return (await inReadSnapshot(tx => tx.simpleCache.findUnique({ where: { key }, select: { value: true } }),
        { singleStatementRead: true }))?.value ?? null;
}

async function rememberSent(key: string, value: string): Promise<void> {
    await inTx(tx => tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: {} }));
}

async function readMailRecipient(accountId: string, env: NodeJS.ProcessEnv,
    polar?: Pick<PolarClient, 'listOrdersForRef'>): Promise<ReturnType<typeof normalizeVerifiedEmail>> {
    const verified = await inReadSnapshot(tx => readAccountVerifiedMailboxInTx(tx, accountId));
    if (verified) return verified;
    const purchaseRow = await inReadSnapshot(tx => tx.simpleCache.findUnique({
        where: { key: lapsePurchaseKey(accountId) }, select: { value: true },
    }), { singleStatementRead: true });
    const purchase = parseBackupVaultLapsePurchase(purchaseRow?.value);
    if (purchaseRow && !purchase) return null;
    const catalog = purchase ? null : readBackupVaultConfig(env);
    if (catalog && !catalog.ok) return null;
    const polarConfig = readPolarConfig(env);
    const provider = polar ?? (polarConfig ? createPolarClient(polarConfig) : null);
    if (!provider) return null;
    const orders = await provider.listOrdersForRef(accountId);
    const receipt = orders.filter(order => (order.paid === true || order.status === 'paid' || order.status === 'partially_refunded')
        && order.email && (purchase
            ? order.product_id === purchase.productId
                && (!purchase.subscriptionId || order.subscription_id === purchase.subscriptionId)
            : isIdentifiedBackupVaultOrder(order, catalog?.config ?? null)))
        .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    return receipt?.email ? normalizeVerifiedEmail(receipt.email) : null;
}

/** Deliver each due channel once it accepts the notice; failed channels retry on the next sweep. */
export async function deliverBackupVaultLapseNotices(input: Readonly<{
    accountId: string;
    lapsedAt: string;
    now: Date;
    env: NodeJS.ProcessEnv;
    polar?: Pick<PolarClient, 'listOrdersForRef'>;
    mailDelivery?: AuthEmailDelivery;
}>): Promise<void> {
    const lapsedMs = new Date(input.lapsedAt).getTime();
    if (!Number.isFinite(lapsedMs) || input.now.getTime() < lapsedMs) return;
    const current = await inReadSnapshot(tx => tx.simpleCache.findUnique({
        where: { key: `backup-vault.lapsed-at.v1:${input.accountId}` }, select: { value: true },
    }), { singleStatementRead: true });
    if (current?.value !== input.lapsedAt) return;
    const phases: Phase[] = ['read_only', ...(input.now.getTime() >= lapsedMs + 23 * DAY_MS ? ['deletion_warning' as const] : [])];
    const deletionAt = new Date(lapsedMs + 30 * DAY_MS);
    for (const phase of phases) {
        const title = phase === 'read_only' ? 'Your Backup Vault is now read-only' : 'Your Backup Vault backups are scheduled for deletion';
        const body = phase === 'read_only'
            ? `Your Vault subscription has lapsed. Backups are read-only and scheduled for deletion on ${deletionAt.toISOString()}.`
            : `Your Vault subscription is still inactive. Backups are scheduled for deletion on ${deletionAt.toISOString()}.`;
        const artifactKey = noticeKey(input.accountId, input.lapsedAt, phase, 'in_app');
        let artifactId = await readSent(artifactKey);
        if (!artifactId) {
            try {
                artifactId = await writeAccountNotice({ accountId: input.accountId, title,
                    body: { v: 1, source, type: 'update', resolved: false, body }, logModule });
                if (artifactId) await rememberSent(artifactKey, artifactId);
            } catch {
                log({ module: logModule, level: 'warn', reason: 'notice_write_failed' }, 'Vault Inbox notice pending');
            }
        }
        const pushKey = noticeKey(input.accountId, input.lapsedAt, phase, 'push');
        if (!await readSent(pushKey)) {
            try {
                const phones = await db.accountPushToken.findMany({ where: { accountId: input.accountId },
                    select: { token: true, clientServerUrl: true } });
                const serverId = artifactId && phones.length ? await getOrCreateServerIdentityId() : null;
                const result = await sendAccountExpoPushMessages(phones.map(phone => ({
                    accountId: input.accountId, token: phone.token,
                    message: { to: phone.token, title, body,
                        ...(artifactId && serverId ? { data: AccountNoticePushDataV1Schema.parse({
                            v: 1, topic: 'account_notice', accountId: input.accountId, artifactId, source, serverId,
                            ...(phone.clientServerUrl ? { serverUrl: phone.clientServerUrl } : {}),
                        }) } : {}),
                    },
                })), logModule);
                if (result.failedCount === 0) await rememberSent(pushKey, 'sent');
            } catch {
                log({ module: logModule, level: 'warn', reason: 'push_delivery_failed' }, 'Vault push notice pending');
            }
        }
        const emailKey = noticeKey(input.accountId, input.lapsedAt, phase, 'email');
        if (!await readSent(emailKey)) {
            try {
                const recipient = await readMailRecipient(input.accountId, input.env, input.polar);
                if (!recipient) {
                    log({ module: logModule, level: 'warn', reason: 'email_recipient_unavailable' }, 'Vault notice email pending');
                    continue;
                }
                const result = await (input.mailDelivery ?? createHomeAuthEmailDelivery()).deliver({
                    kind: 'backup_vault_lapse_notice', to: recipient, phase, deletionAt,
                });
                if (result.status === 'sent') await rememberSent(emailKey, 'sent');
                else log({ module: logModule, level: 'warn', reason: result.reason }, 'Vault notice email pending');
            } catch {
                log({ module: logModule, level: 'warn', reason: 'email_delivery_failed' }, 'Vault notice email pending');
            }
        }
    }
}
