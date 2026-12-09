import { acquireGlobalLock, isGlobalLockHeldInTx, MIN_GLOBAL_LOCK_TTL_MS, startGlobalLockLeaseMaintenance } from '@/storage/globalLock';
import { afterTx, inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { createPolarClient, readPolarConfig, type PolarClient } from '@/app/billing/polarClient';
import { isPossibleActiveBackupVaultSubscription } from '@/app/billing/polarProductFacts';
import { readBackupVaultConfig } from '@/app/plans/backupVaultConfig';
import { warn } from '@/utils/logging/log';
import { backupVaultPrefix, openBackupVaultB2, readBackupVaultB2Config } from './b2';
import { deliverDueBackupVaultLapseNotices, readBackupVaultNoticesEraseFloorInTx } from './lapseNotices';
import { lapsePurchaseKey, parseBackupVaultLapsePurchase, type BackupVaultLapsePurchase } from './lapsePurchase';
import { BACKUP_VAULT_GRACE_MS, backupVaultLapseKey as lapseKey, backupVaultLapseKeyPrefix } from './lapseWindow';

const markerKey = (accountId: string) => `backup-vault.b2-attached.v1:${accountId}`;
const deletingKey = (accountId: string) => `backup-vault.deleting.v1:${accountId}`;

type BackupVaultLapse = Readonly<{
    state: 'none' | 'lapsed' | 'unknown';
    lapsedAt: string | null;
}>;

export function projectBackupVaultLapse(raw: string | null | undefined): BackupVaultLapse {
    if (raw == null) return { state: 'none', lapsedAt: null };
    const parsed = new Date(raw);
    return Number.isFinite(parsed.getTime())
        ? { state: 'lapsed', lapsedAt: parsed.toISOString() }
        : { state: 'unknown', lapsedAt: null };
}

/** Batch projection of the existing Vault lapse marker for owner Billing views. */
export async function readBackupVaultLapsesInTx(tx: Tx, accountIds: readonly string[]): Promise<Map<string, BackupVaultLapse>> {
    const ids = [...new Set(accountIds)];
    const rows = await tx.simpleCache.findMany({ where: { key: { in: ids.map(lapseKey) } }, select: { key: true, value: true } });
    const byKey = new Map(rows.map(row => [row.key, row.value]));
    return new Map(ids.map(accountId => [accountId, projectBackupVaultLapse(byKey.get(lapseKey(accountId)))]));
}

export async function markBackupVaultLapsedInTx(tx: Tx, accountId: string, now: Date,
    lastVerified?: BackupVaultLapsePurchase): Promise<boolean> {
    const attached = await tx.simpleCache.findUnique({ where: { key: markerKey(accountId) }, select: { key: true } });
    if (!attached) return false;
    const key = lapseKey(accountId);
    const alreadyLapsed = await tx.simpleCache.findUnique({ where: { key }, select: { key: true } });
    await tx.simpleCache.upsert({ where: { key }, create: { key, value: now.toISOString() }, update: {} });
    if (lastVerified) {
        const purchaseKey = lapsePurchaseKey(accountId);
        const value = JSON.stringify({ productId: lastVerified.productId,
            ...(lastVerified.subscriptionId ? { subscriptionId: lastVerified.subscriptionId } : {}) });
        await tx.simpleCache.upsert({ where: { key: purchaseKey }, create: { key: purchaseKey, value }, update: { value } });
    }
    if (!alreadyLapsed) afterTx(tx, () => {
        void deliverDueBackupVaultLapseNotices({ lapses: [{ accountId, lapsedAt: now.toISOString() }], now, env: process.env })
            .catch(() => warn({ module: 'backup-vault', reason: 'lapse_notice_delivery_failed' }, 'Vault notice delivery pending'));
    });
    return true;
}

export async function clearBackupVaultLapseInTx(tx: Tx, accountId: string): Promise<void> {
    if (await isGlobalLockHeldInTx(tx, deletingKey(accountId))) throw new Error('backup_vault_cleanup_in_progress');
    await clearLapseRecordsInTx(tx, accountId);
}

async function clearLapseRecordsInTx(tx: Tx, accountId: string): Promise<void> {
    // Pre-lease workers could leave this legacy marker indefinitely after exiting.
    await tx.simpleCache.deleteMany({ where: { key: deletingKey(accountId) } });
    await tx.simpleCache.deleteMany({ where: { key: lapseKey(accountId) } });
    await tx.simpleCache.deleteMany({ where: { key: lapsePurchaseKey(accountId) } });
    await tx.simpleCache.deleteMany({ where: { key: { startsWith: `backup-vault.notice.v1:${accountId}:` } } });
}

export async function isBackupVaultInReadGraceInTx(tx: Tx, accountId: string, now: Date): Promise<boolean> {
    const lapse = await tx.simpleCache.findUnique({ where: { key: lapseKey(accountId) }, select: { value: true } });
    if (!lapse) return false;
    const lapsedAt = new Date(lapse.value).getTime();
    return Number.isFinite(lapsedAt) && now.getTime() < lapsedAt + BACKUP_VAULT_GRACE_MS;
}

export async function readExpiredBackupVaultLapseInTx(tx: Tx, accountId: string, now: Date): Promise<string | null> {
    const lapse = await tx.simpleCache.findUnique({ where: { key: lapseKey(accountId) }, select: { value: true } });
    if (!lapse) return null;
    const lapsedAt = new Date(lapse.value).getTime();
    return Number.isFinite(lapsedAt) && now.getTime() >= lapsedAt + BACKUP_VAULT_GRACE_MS ? lapse.value : null;
}

/** Durable cleanup custody before an external key can be minted. */
export async function markBackupVaultAttached(accountId: string): Promise<void> {
    await inTx(async tx => {
        const key = markerKey(accountId);
        await tx.simpleCache.upsert({ where: { key }, create: { key, value: '1' }, update: { value: '1' } });
    });
}

/** Idempotent cancellation/erasure cleanup. A failed B2 call retains custody for the next retry. */
export async function eraseBackupVaultForAccount(accountId: string, env: NodeJS.ProcessEnv,
    fetchImpl: typeof fetch = fetch): Promise<boolean> {
    return eraseAttachedBackupVault(accountId, env, fetchImpl, tx => clearLapseRecordsInTx(tx, accountId));
}

async function eraseAttachedBackupVault(accountId: string, env: NodeJS.ProcessEnv, fetchImpl: typeof fetch,
    finalize: (tx: Tx) => Promise<void>, signal?: AbortSignal): Promise<boolean> {
    const key = markerKey(accountId);
    const attached = await inReadSnapshot(tx => tx.simpleCache.findUnique({ where: { key }, select: { key: true } }),
        { singleStatementRead: true });
    try {
        if (attached) {
            const config = readBackupVaultB2Config(env);
            if (!config) return false;
            const b2 = await openBackupVaultB2(config, fetchImpl, signal);
            await b2.erasePrefix(backupVaultPrefix(accountId));
        }
        await inTx(async tx => {
            signal?.throwIfAborted();
            await finalize(tx);
            if (attached) await tx.simpleCache.deleteMany({ where: { key } });
        }, { isolationLevel: 'Serializable', signal });
        return true;
    } catch { return false; }
}

/** Claim destructive cleanup before contacting B2; a renewal must wait until it finishes. */
export async function eraseExpiredBackupVaultForAccount(accountId: string, env: NodeJS.ProcessEnv,
    now = new Date(), polar?: Pick<PolarClient, 'listSubscriptionsForRef'>): Promise<boolean | null> {
    const claimed = await inTx(async tx => {
        const [lapse, active, purchase] = await Promise.all([
            tx.simpleCache.findUnique({ where: { key: lapseKey(accountId) }, select: { value: true } }),
            tx.simpleCache.findUnique({ where: { key: `billing.polar-backup-vault.v1:${accountId}` }, select: { key: true } }),
            tx.simpleCache.findUnique({ where: { key: lapsePurchaseKey(accountId) }, select: { value: true } }),
        ]);
        if (!lapse || active) return null;
        const lapsedAt = new Date(lapse.value).getTime();
        if (!Number.isFinite(lapsedAt) || now.getTime() < lapsedAt + BACKUP_VAULT_GRACE_MS) return null;
        const noticeFloor = await readBackupVaultNoticesEraseFloorInTx(tx, accountId, lapse.value);
        if (noticeFloor === null || now.getTime() < noticeFloor) return null;
        const lease = await acquireGlobalLock({ key: deletingKey(accountId), ttlMs: MIN_GLOBAL_LOCK_TTL_MS }, tx);
        return lease ? { lease, purchase: parseBackupVaultLapsePurchase(purchase?.value) } : null;
    }, { isolationLevel: 'Serializable' });
    if (!claimed) return null;
    const maintenance = startGlobalLockLeaseMaintenance(claimed.lease);
    try {
        const catalog = readBackupVaultConfig(env);
        const polarConfig = readPolarConfig(env);
        const provider = polar ?? (polarConfig ? createPolarClient(polarConfig) : null);
        if (!catalog.ok || !catalog.config || !provider) return false;
        const vaultConfig = catalog.config;
        try {
            const subscriptions = await provider.listSubscriptionsForRef(accountId);
            if (subscriptions.some(subscription => isPossibleActiveBackupVaultSubscription(subscription, vaultConfig, claimed.purchase ?? undefined))) return null;
        } catch {
            warn({ module: 'backup-vault', reason: 'polar_cleanup_proof_unavailable' }, 'Vault cleanup deferred');
            return false;
        }
        return await eraseAttachedBackupVault(accountId, env, fetch, async tx => {
            if (!await claimed.lease.isHeldInTx(tx)) throw new Error('backup_vault_cleanup_lease_lost');
            await clearLapseRecordsInTx(tx, accountId);
        }, maintenance.signal);
    } finally {
        maintenance.abort();
        await claimed.lease.release().catch(() => {
            warn({ module: 'backup-vault', reason: 'cleanup_lease_release_failed' }, 'Vault cleanup lease will expire');
        });
    }
}

/** Withdraw previously issued write credentials when a paid Vault lapses. */
export async function revokeBackupVaultKeysForAccount(accountId: string, env: NodeJS.ProcessEnv,
    fetchImpl: typeof fetch = fetch): Promise<boolean> {
    const config = readBackupVaultB2Config(env);
    if (!config) return false;
    try {
        const b2 = await openBackupVaultB2(config, fetchImpl);
        await b2.revokeScopedKeys(backupVaultPrefix(accountId), true);
        return true;
    } catch { return false; }
}

/** Reuse the retention worker's existing sweep cadence for expired Vault custody. */
export async function eraseExpiredBackupVaults(env: NodeJS.ProcessEnv, now = new Date(),
    polar?: Pick<PolarClient, 'listSubscriptionsForRef' | 'listOrdersForRef'>): Promise<number> {
    if (!readBackupVaultB2Config(env)) return 0;
    const lapses = await inReadSnapshot(tx => tx.simpleCache.findMany({
        where: { key: { startsWith: backupVaultLapseKeyPrefix }, value: { lte: now.toISOString() } },
        select: { key: true, value: true },
    }));
    const dueNotices: { accountId: string; lapsedAt: string }[] = [];
    const expired: string[] = [];
    for (const lapse of lapses) {
        const accountId = lapse.key.slice(backupVaultLapseKeyPrefix.length);
        const lapsedAt = new Date(lapse.value).getTime();
        if (!Number.isFinite(lapsedAt)) continue;
        if (now.getTime() >= lapsedAt + BACKUP_VAULT_GRACE_MS) expired.push(accountId);
        dueNotices.push({ accountId, lapsedAt: lapse.value });
    }
    try {
        await deliverDueBackupVaultLapseNotices({ lapses: dueNotices, now, env, polar });
    } catch {
        warn({ module: 'backup-vault', reason: 'lapse_notice_delivery_failed' }, 'Vault notice delivery pending');
    }
    let erased = 0;
    for (const accountId of expired) {
        if (await eraseExpiredBackupVaultForAccount(accountId, env, now, polar) === true) erased++;
    }
    return erased;
}
