import { AccountNoticePushDataV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { normalizeVerifiedEmail } from '@happier-dev/protocol/auth/verifiedEmail';

import { sendAccountExpoPushMessages } from '@/app/activity/accountPushTransport';
import { writeAccountNotice } from '@/app/activity/writeAccountNotice';
import { readAccountsWithVerifiedMailboxesInTx, readAccountVerifiedMailboxInTx } from '@/app/auth/verifiedMailboxEvidence';
import type { AuthEmailDelivery } from '@/app/auth/email/authEmailDelivery';
import { createHomeAuthEmailDelivery } from '@/app/auth/email/homeAuthEmailDelivery';
import { createPolarClient, readPolarConfig, type PolarClient } from '@/app/billing/polarClient';
import { isIdentifiedBackupVaultOrder } from '@/app/billing/polarProductFacts';
import { readBackupVaultConfig } from '@/app/plans/backupVaultConfig';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { log } from '@/utils/logging/log';
import { lapsePurchaseKey, parseBackupVaultLapsePurchase } from './lapsePurchase';
import { BACKUP_VAULT_WARNING_MS, backupVaultReadAccessDeadline, backupVaultDeletionDeadline, backupVaultLapseKey } from './lapseWindow';

const logModule = 'backup-vault-notices';
const source = { kind: 'host', topic: 'backup_vault' } as const;
type Phase = 'read_only' | 'deletion_warning';
type Channel = 'in_app' | 'push' | 'email';
type Lapse = Readonly<{ accountId: string; lapsedAt: string }>;
type NoticeDelivery = Readonly<{
    now: Date;
    env: NodeJS.ProcessEnv;
    polar?: Pick<PolarClient, 'listOrdersForRef'>;
    mailDelivery?: AuthEmailDelivery;
}>;

const noticeKey = (accountId: string, lapsedAt: string, phase: Phase, channel: Channel) =>
    `backup-vault.notice.v1:${accountId}:${lapsedAt}:${phase}:${channel}`;

const noAddress = 'no_address';
type NoticeReceipt = Readonly<{ value: string; createdAt: Date }>;

function readWarningSentAt(inbox?: NoticeReceipt, email?: NoticeReceipt): number | undefined {
    if (!inbox || !email) return undefined;
    const inboxAt = inbox.createdAt.getTime();
    return email.value === noAddress ? inboxAt : Math.max(inboxAt, email.createdAt.getTime());
}

async function rememberSent(key: string, value: string): Promise<void> {
    await inTx(tx => tx.simpleCache.upsert({ where: { key }, create: { key, value, createdAt: new Date() }, update: {} }));
}

/** Use the existing per-channel receipts, including notices already sent before the erase guard. */
export async function readBackupVaultDeletionDeadlineInTx(tx: Tx, accountId: string, lapsedAt: string): Promise<number | null> {
    const startInbox = noticeKey(accountId, lapsedAt, 'read_only', 'in_app');
    const startEmail = noticeKey(accountId, lapsedAt, 'read_only', 'email');
    const warningInbox = noticeKey(accountId, lapsedAt, 'deletion_warning', 'in_app');
    const warningEmail = noticeKey(accountId, lapsedAt, 'deletion_warning', 'email');
    const receipts = await tx.simpleCache.findMany({
        where: { key: { in: [startInbox, startEmail, warningInbox, warningEmail] } },
        select: { key: true, value: true, createdAt: true },
    });
    const byKey = new Map(receipts.map(row => [row.key, row]));
    const startEmailReceipt = byKey.get(startEmail);
    const warningEmailReceipt = byKey.get(warningEmail);
    const warningAt = readWarningSentAt(byKey.get(warningInbox), warningEmailReceipt);
    if (!byKey.has(startInbox) || !startEmailReceipt || warningAt === undefined) return null;
    // A verified mailbox reopens email delivery even when the delivery sweep could not read it.
    if ((startEmailReceipt.value === noAddress || warningEmailReceipt?.value === noAddress)
        && await readAccountVerifiedMailboxInTx(tx, accountId)) return null;
    return backupVaultDeletionDeadline(Date.parse(lapsedAt), warningAt);
}

async function readPolarMailRecipient(accountId: string, env: NodeJS.ProcessEnv,
    polar?: Pick<PolarClient, 'listOrdersForRef'>): Promise<ReturnType<typeof normalizeVerifiedEmail>> {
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

/** Select unfinished channels across the sweep in one read, including late notices. */
export async function deliverDueBackupVaultLapseNotices(input: NoticeDelivery & Readonly<{ lapses: readonly Lapse[] }>): Promise<void> {
    const now = input.now.getTime();
    const candidates = input.lapses.flatMap(lapse => {
        const lapsedMs = Date.parse(lapse.lapsedAt);
        if (!Number.isFinite(lapsedMs) || now < lapsedMs) return [];
        const phases: Phase[] = now >= lapsedMs + BACKUP_VAULT_WARNING_MS
            ? ['read_only', 'deletion_warning'] : ['read_only'];
        return [{ ...lapse, lapsedMs, phases: phases.map(phase => ({
            phase,
            artifactKey: noticeKey(lapse.accountId, lapse.lapsedAt, phase, 'in_app'),
            pushKey: noticeKey(lapse.accountId, lapse.lapsedAt, phase, 'push'),
            emailKey: noticeKey(lapse.accountId, lapse.lapsedAt, phase, 'email'),
        })) }];
    });
    const keys = candidates.flatMap(candidate => candidate.phases.flatMap(({ artifactKey, pushKey, emailKey }) =>
        [artifactKey, pushKey, emailKey]));
    if (keys.length === 0) return;
    const receipts: Array<{ key: string; value: string; createdAt: Date }> = [];
    for (const keyChunk of portableQueryChunks({ values: keys, bindingsPerValue: 1 })) {
        receipts.push(...await db.simpleCache.findMany({
            where: { key: { in: [...keyChunk] } }, select: { key: true, value: true, createdAt: true },
        }));
    }
    const sent = new Map(receipts.map(row => [row.key, row]));
    const pending = candidates.flatMap(candidate => {
        const phases = candidate.phases.filter(({ artifactKey, pushKey, emailKey }) =>
            !sent.has(artifactKey) || !sent.has(pushKey) || sent.get(emailKey)?.value !== 'sent');
        if (phases.length === 0) return [];
        // Erasure can follow this sweep after grace. Keep the point-in-time delivery check there.
        const mailboxOnly = now < backupVaultReadAccessDeadline(candidate.lapsedMs)
            && phases.every(({ artifactKey, pushKey, emailKey }) =>
                sent.has(artifactKey) && sent.has(pushKey) && sent.get(emailKey)?.value === noAddress);
        return [{ ...candidate, phases, mailboxOnly }];
    });
    const accountsToCheck = pending.filter(candidate => candidate.mailboxOnly).map(candidate => candidate.accountId);
    const withMailboxes = accountsToCheck.length > 0
        ? await inReadSnapshot(tx => readAccountsWithVerifiedMailboxesInTx(tx, accountsToCheck)).catch(() => null)
        : null;
    for (const candidate of pending) {
        if (candidate.mailboxOnly && withMailboxes && !withMailboxes.has(candidate.accountId)) continue;
        await deliverPendingNotices(input, candidate, sent);
    }
}

type PendingPhase = Readonly<{ phase: Phase; artifactKey: string; pushKey: string; emailKey: string }>;

async function deliverPendingNotices(
    input: NoticeDelivery,
    lapse: Lapse & Readonly<{ lapsedMs: number; phases: readonly PendingPhase[] }>,
    sent: ReadonlyMap<string, NoticeReceipt>,
): Promise<void> {
    const { accountId, lapsedAt, lapsedMs } = lapse;
    const current = await inReadSnapshot(tx => tx.simpleCache.findUnique({
        where: { key: backupVaultLapseKey(accountId) }, select: { value: true },
    }), { singleStatementRead: true });
    if (current?.value !== lapse.lapsedAt) return;
    let verifiedRead: ReturnType<typeof readAccountVerifiedMailboxInTx> | undefined;
    const readVerified = () => verifiedRead ??= inReadSnapshot(
        tx => readAccountVerifiedMailboxInTx(tx, accountId), { singleStatementRead: true },
    );
    const warningInbox = sent.get(noticeKey(accountId, lapsedAt, 'deletion_warning', 'in_app'));
    const warningEmail = sent.get(noticeKey(accountId, lapsedAt, 'deletion_warning', 'email'));
    const warningNeedsEmail = warningEmail?.value === noAddress && await readVerified().catch(() => null);
    const warningAt = warningNeedsEmail ? undefined : readWarningSentAt(warningInbox, warningEmail);
    const readAccessEndsAt = new Date(backupVaultReadAccessDeadline(lapsedMs));
    const deletionAt = new Date(backupVaultDeletionDeadline(lapsedMs, warningAt ?? input.now.getTime()));
    let polarRead: ReturnType<typeof readPolarMailRecipient> | undefined;
    let phonesRead: Promise<Array<{ token: string; clientServerUrl: string | null }>> | undefined;
    let serverIdRead: Promise<string> | undefined;
    for (const { phase, artifactKey, pushKey, emailKey } of lapse.phases) {
        const title = phase === 'read_only' ? 'Your Backup Vault subscription has lapsed' : 'Your Backup Vault backups are scheduled for deletion';
        const body = `Read access during the lapse ends at ${readAccessEndsAt.toISOString()}. Backups will be deleted no sooner than ${deletionAt.toISOString()}.`;
        let artifactId = sent.get(artifactKey)?.value ?? null;
        if (!artifactId) {
            try {
                artifactId = await writeAccountNotice({ accountId, title,
                    body: { v: 1, source, type: 'update', resolved: false, body }, logModule });
                if (artifactId) await rememberSent(artifactKey, artifactId);
            } catch {
                log({ module: logModule, level: 'warn', reason: 'notice_write_failed' }, 'Vault Inbox notice pending');
            }
        }
        if (!sent.has(pushKey)) {
            try {
                const phones = await (phonesRead ??= db.accountPushToken.findMany({ where: { accountId },
                    select: { token: true, clientServerUrl: true } }));
                const serverId = artifactId && phones.length ? await (serverIdRead ??= getOrCreateServerIdentityId()) : null;
                const result = await sendAccountExpoPushMessages(phones.map(phone => ({
                    accountId, token: phone.token,
                    message: { to: phone.token, title, body,
                        ...(artifactId && serverId ? { data: AccountNoticePushDataV1Schema.parse({
                            v: 1, topic: 'account_notice', accountId, artifactId, source, serverId,
                            ...(phone.clientServerUrl ? { serverUrl: phone.clientServerUrl } : {}),
                        }) } : {}),
                    },
                })), logModule);
                if (result.failedCount === result.retiredCount) await rememberSent(pushKey, 'sent');
            } catch {
                log({ module: logModule, level: 'warn', reason: 'push_delivery_failed' }, 'Vault push notice pending');
            }
        }
        const emailReceipt = sent.get(emailKey)?.value;
        if (emailReceipt !== 'sent') {
            try {
                const verified = await readVerified();
                // A missing receipt address settles Polar for this phase. A newly
                // verified Account mailbox can still reopen the email channel.
                const recipient = verified ?? (emailReceipt === noAddress
                    ? null
                    : await (polarRead ??= readPolarMailRecipient(accountId, input.env, input.polar)));
                if (!recipient) {
                    if (artifactId && emailReceipt !== noAddress) await rememberSent(emailKey, noAddress);
                    continue;
                }
                // Once email is possible, cleanup must wait for provider acceptance.
                if (emailReceipt === noAddress) {
                    await inTx(tx => tx.simpleCache.deleteMany({ where: { key: emailKey, value: noAddress } }));
                }
                const result = await (input.mailDelivery ?? createHomeAuthEmailDelivery()).deliver({
                    kind: 'backup_vault_lapse_notice', to: recipient, phase, readAccessEndsAt, deletionAt,
                });
                if (result.status === 'sent') await rememberSent(emailKey, 'sent');
                else log({ module: logModule, level: 'warn', reason: result.reason }, 'Vault notice email pending');
            } catch {
                log({ module: logModule, level: 'warn', reason: 'email_delivery_failed' }, 'Vault notice email pending');
            }
        }
    }
}
