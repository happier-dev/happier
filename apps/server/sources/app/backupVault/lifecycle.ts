import { randomUUID } from 'node:crypto';
import { z } from 'zod/mini';
import { db } from '@/storage/db';
import { afterTx, inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { acquireGlobalLock, MIN_GLOBAL_LOCK_TTL_MS, startGlobalLockLeaseMaintenance } from '@/storage/globalLock';
import { createPolarClient, readPolarConfig, type PolarClient, type PolarSubscription } from '@/app/billing/polarClient';
import { isMonthlySubscription, isPossibleActiveBackupVaultSubscription } from '@/app/billing/polarProductFacts';
import { markAccountChangedForPlanInTx } from '@/app/plans/accountPlanState';
import { backupVaultCacheKey, hasVerifiedBackupVaultInTx, projectStoredAccountBackupVault, readAccountBackupVaultInTx,
    writeVerifiedAccountBackupVaultInTx, type AccountBackupVaultReadback } from '@/app/plans/accountPlanAddOns';
import { readBackupVaultConfig, type BackupVaultConfig } from '@/app/plans/backupVaultConfig';
import { warn } from '@/utils/logging/log';
import { backupVaultPrefix, openBackupVaultB2, readBackupVaultB2Config } from './b2';
import { deliverDueBackupVaultLapseNotices, readBackupVaultDeletionDeadlineInTx } from './lapseNotices';
import { lapsePurchaseKey, parseBackupVaultLapsePurchase, type BackupVaultLapsePurchase } from './lapsePurchase';
import { backupVaultReadAccessDeadline, backupVaultLapseKey as lapseKey, backupVaultLapseKeyPrefix } from './lapseWindow';

const markerPrefix = 'backup-vault.b2-attached.v1:';
const markerKey = (accountId: string) => `${markerPrefix}${accountId}`;
const generationKey = (accountId: string) => `backup-vault.generation.v1:${accountId}`;
const retiredPrefix = 'backup-vault.retired.v1:';
const retiredAccountPrefix = (accountId: string) => `${retiredPrefix}${accountId}:`;
const GenerationSchema = z.object({ id: z.uuid(), retiredAt: z.iso.datetime() });

async function readGenerationInTx(tx: Tx, accountId: string) {
    const row = await tx.simpleCache.findUnique({ where: { key: generationKey(accountId) }, select: { value: true } });
    return row ? GenerationSchema.parse(JSON.parse(row.value)) : null;
}

export async function readBackupVaultPrefixInTx(tx: Tx, accountId: string): Promise<string> {
    return backupVaultPrefix(accountId, (await readGenerationInTx(tx, accountId))?.id);
}

export async function readBackupVaultGenerationStartInTx(tx: Tx, accountId: string): Promise<string | null> {
    return (await readGenerationInTx(tx, accountId))?.retiredAt ?? null;
}

export async function readBackupVaultReplacementInTx(
    tx: Tx, accountId: string, config: BackupVaultConfig, generationStart: string | null,
) {
    if (!generationStart) return undefined;
    const renewed = await readAccountBackupVaultInTx(tx, accountId, config) !== null;
    if (!renewed && await tx.simpleCache.findUnique({ where: { key: lapseKey(accountId) }, select: { key: true } })) return undefined;
    return { previousDeletedAt: generationStart, renewed };
}

function attachedVaultPrefix(accountId: string, value: string): string {
    return backupVaultPrefix(accountId, value === '1' ? undefined : z.uuid().parse(value));
}

export async function readAttachedBackupVaultPrefixInTx(tx: Tx, accountId: string): Promise<string | null> {
    const marker = await tx.simpleCache.findUnique({ where: { key: markerKey(accountId) }, select: { value: true } });
    return marker ? attachedVaultPrefix(accountId, marker.value) : null;
}

export async function readAttachedBackupVaultPrefixesInTx(tx: Tx, accountIds?: readonly string[]): Promise<Map<string, string>> {
    if (accountIds?.length === 0) return new Map();
    const markers = await tx.simpleCache.findMany({
        where: { key: accountIds === undefined ? { startsWith: markerPrefix } : { in: accountIds.map(markerKey) } },
        select: { key: true, value: true },
    });
    return new Map(markers.map(({ key, value }) => {
        const accountId = key.slice(markerPrefix.length);
        return [accountId, attachedVaultPrefix(accountId, value)];
    }));
}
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
    if (ids.length === 0) return new Map();
    const byKey = new Map<string, string>();
    for (const idChunk of portableQueryChunks({ values: ids, bindingsPerValue: 1 })) {
        const rows = await tx.simpleCache.findMany({
            where: { key: { in: idChunk.map(lapseKey) } },
            select: { key: true, value: true },
        });
        for (const row of rows) byKey.set(row.key, row.value);
    }
    return new Map(ids.map(accountId => [accountId, projectBackupVaultLapse(byKey.get(lapseKey(accountId)))]));
}

export async function markBackupVaultLapsedInTx(tx: Tx, accountId: string, now: Date,
    lastVerified?: BackupVaultLapsePurchase): Promise<boolean> {
    const attached = await tx.simpleCache.findUnique({ where: { key: markerKey(accountId) }, select: { key: true } });
    if (!attached) return false;
    const alreadyLapsed = await tx.simpleCache.findUnique({ where: { key: lapseKey(accountId) }, select: { key: true } });
    await recordBackupVaultLapseInTx(tx, accountId, now, alreadyLapsed !== null, lastVerified);
    return true;
}

async function recordBackupVaultLapseInTx(tx: Tx, accountId: string, now: Date, alreadyLapsed: boolean,
    lastVerified?: BackupVaultLapsePurchase): Promise<void> {
    const key = lapseKey(accountId);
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
}

export async function clearBackupVaultLapseInTx(tx: Tx, accountId: string): Promise<void> {
    await clearLapseRecordsInTx(tx, accountId);
}

async function clearLapseRecordsInTx(tx: Tx, accountId: string): Promise<void> {
    await tx.simpleCache.deleteMany({
        where: { key: { in: [lapseKey(accountId), lapsePurchaseKey(accountId)] } },
    });
    await tx.simpleCache.deleteMany({ where: { key: { startsWith: `backup-vault.notice.v1:${accountId}:` } } });
}

export async function isBackupVaultInReadGraceInTx(tx: Tx, accountId: string, now: Date): Promise<boolean> {
    const lapse = await tx.simpleCache.findUnique({ where: { key: lapseKey(accountId) }, select: { value: true } });
    if (!lapse) return false;
    const lapsedAt = new Date(lapse.value).getTime();
    return Number.isFinite(lapsedAt) && now.getTime() < backupVaultReadAccessDeadline(lapsedAt);
}

export async function readExpiredBackupVaultLapseInTx(tx: Tx, accountId: string, now: Date): Promise<string | null> {
    const lapse = await tx.simpleCache.findUnique({ where: { key: lapseKey(accountId) }, select: { value: true } });
    return expiredBackupVaultLapse(lapse?.value, now);
}

function expiredBackupVaultLapse(value: string | undefined, now: Date): string | null {
    if (value === undefined) return null;
    const lapsedAt = new Date(value).getTime();
    return Number.isFinite(lapsedAt) && now.getTime() >= backupVaultReadAccessDeadline(lapsedAt) ? value : null;
}

export async function reconcileVerifiedBackupVaultInTx(tx: Tx, input: Readonly<{
    accountId: string;
    config: BackupVaultConfig;
    verified: AccountBackupVaultReadback | null;
    subscriptions: readonly PolarSubscription[];
    now: Date;
}>): Promise<{ changed: boolean; attachedAndLapsed: boolean; expiredLapse: string | null }> {
    const { accountId, config, verified, subscriptions, now } = input;
    if (verified) {
        const changed = await writeVerifiedAccountBackupVaultInTx(tx, accountId, verified);
        await clearBackupVaultLapseInTx(tx, accountId);
        return { changed, attachedAndLapsed: false, expiredLapse: null };
    }

    const readbackKey = backupVaultCacheKey(accountId);
    const attachedKey = markerKey(accountId);
    const lapsedKey = lapseKey(accountId);
    const rows = await tx.simpleCache.findMany({
        where: { key: { in: [readbackKey, attachedKey, lapsedKey] } },
        select: { key: true, value: true },
    });
    const byKey = new Map(rows.map(({ key, value }) => [key, value]));
    const stored = byKey.get(readbackKey);
    const previous = projectStoredAccountBackupVault(stored, config);
    if (previous && subscriptions.some(subscription => isMonthlySubscription(subscription)
        && isPossibleActiveBackupVaultSubscription(subscription, config, previous))) {
        // The current grant can survive an unmapped product, while its old schedule has no provider confirmation.
        const changed = await writeVerifiedAccountBackupVaultInTx(tx, accountId, { ...previous, nextStorageLimitBytes: undefined }, stored);
        await clearBackupVaultLapseInTx(tx, accountId);
        return { changed, attachedAndLapsed: false, expiredLapse: null };
    }

    const changed = stored !== undefined && await writeVerifiedAccountBackupVaultInTx(tx, accountId, null);
    const attachedAndLapsed = byKey.has(attachedKey);
    const lapsed = byKey.get(lapsedKey);
    if (attachedAndLapsed) await recordBackupVaultLapseInTx(tx, accountId, now, lapsed !== undefined, previous ?? undefined);
    return { changed, attachedAndLapsed, expiredLapse: expiredBackupVaultLapse(lapsed, now) };
}

/** Durable cleanup custody before an external key can be minted. */
export async function markBackupVaultAttachedInTx(tx: Tx, accountId: string): Promise<void> {
    const key = markerKey(accountId);
    const value = (await readGenerationInTx(tx, accountId))?.id ?? '1';
    await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export async function markBackupVaultAttached(accountId: string): Promise<void> {
    await inTx(tx => markBackupVaultAttachedInTx(tx, accountId));
}

/** Idempotent Account erasure covers the current and all previously retired prefixes. */
export async function eraseBackupVaultForAccount(accountId: string, env: NodeJS.ProcessEnv,
    fetchImpl: typeof fetch = fetch): Promise<boolean> {
    try {
        const { current, retired } = await inReadSnapshot(async tx => {
            return { current: await readAttachedBackupVaultPrefixInTx(tx, accountId),
                retired: await readRetiredBackupVaultsInTx(tx, accountId) };
        });
        if (current || retired.length) {
            const config = readBackupVaultB2Config(env);
            if (!config) return false;
            const b2 = await openBackupVaultB2(config, fetchImpl);
            if (current) await b2.erasePrefix(current);
            for (const { value } of retired) await b2.erasePrefix(value);
        }
        await inTx(async tx => {
            await clearLapseRecordsInTx(tx, accountId);
            const keysToDelete = [markerKey(accountId), generationKey(accountId), ...retired.map(row => row.key)];
            for (const keyChunk of portableQueryChunks({ values: keysToDelete, bindingsPerValue: 1 })) {
                await tx.simpleCache.deleteMany({ where: { key: { in: [...keyChunk] } } });
            }
        }, { isolationLevel: 'Serializable' });
        return true;
    } catch { return false; }
}

function readRetiredBackupVaultsInTx(tx: Tx, accountId: string) {
    return tx.simpleCache.findMany({ where: { key: { startsWith: retiredAccountPrefix(accountId) } }, select: { key: true, value: true } });
}

/** Serialize destructive work for the Account, including continuations on retired prefixes. */
export async function eraseExpiredBackupVaultForAccount(accountId: string, env: NodeJS.ProcessEnv,
    now = new Date(), polar?: Pick<PolarClient, 'listSubscriptionsForRef'>): Promise<boolean | null> {
    const claimed = await inTx(async tx => {
        const retired = await readRetiredBackupVaultsInTx(tx, accountId);
        if (retired.length > 0) {
            const lease = await acquireGlobalLock({ key: deletingKey(accountId), ttlMs: MIN_GLOBAL_LOCK_TTL_MS }, tx);
            return lease ? { lease, retired } : null;
        }
        const lapse = await readExpiredBackupVaultLapseInTx(tx, accountId, now);
        if (!lapse || await hasVerifiedBackupVaultInTx(tx, accountId)) return null;
        const deadline = await readBackupVaultDeletionDeadlineInTx(tx, accountId, lapse);
        if (deadline === null || now.getTime() < deadline) return null;
        const purchase = await tx.simpleCache.findUnique({ where: { key: lapsePurchaseKey(accountId) }, select: { value: true } });
        const current = await readAttachedBackupVaultPrefixInTx(tx, accountId);
        const lease = await acquireGlobalLock({ key: deletingKey(accountId), ttlMs: MIN_GLOBAL_LOCK_TTL_MS }, tx);
        return lease ? { lease, lapse, current, purchase: parseBackupVaultLapsePurchase(purchase?.value) } : null;
    }, { isolationLevel: 'Serializable' });
    if (!claimed) return null;
    const maintenance = startGlobalLockLeaseMaintenance(claimed.lease);
    try {
        const config = readBackupVaultB2Config(env);
        if (!config) return false;
        if (claimed.retired) {
            const b2 = await openBackupVaultB2(config, fetch, maintenance.signal);
            for (const { key, value } of claimed.retired) {
                await b2.erasePrefix(value);
                await inTx(async tx => {
                    if (!await claimed.lease.isHeldInTx(tx)) throw new Error('backup_vault_cleanup_lease_lost');
                    await tx.simpleCache.deleteMany({ where: { key } });
                }, { signal: maintenance.signal });
            }
            return true;
        }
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
        const { current } = claimed;
        const stillEligible = async (tx: Tx) => {
            if (!await claimed.lease.isHeldInTx(tx)) throw new Error('backup_vault_cleanup_lease_lost');
            return await readExpiredBackupVaultLapseInTx(tx, accountId, now) === claimed.lapse
                && !await hasVerifiedBackupVaultInTx(tx, accountId);
        };
        let retiredKey: string | null = null;
        if (current) {
            const b2 = await openBackupVaultB2(config, fetch, maintenance.signal);
            const erased = await b2.erasePrefix(current, {
                beforeRevoke: () => inReadSnapshot(stillEligible),
                async beforeDelete() {
                    retiredKey = await inTx(async tx => {
                        if (!await stillEligible(tx)) return null;
                        // Commit the handoff before the first object deletion. The B2
                        // request can outlive our lease, so this prefix can never be reused.
                        const id = randomUUID();
                        const key = `${retiredAccountPrefix(accountId)}${id}`;
                        const activeKey = generationKey(accountId);
                        const value = JSON.stringify({ id, retiredAt: now.toISOString() });
                        await tx.simpleCache.create({ data: { key, value: current } });
                        await tx.simpleCache.upsert({ where: { key: activeKey }, create: { key: activeKey, value }, update: { value } });
                        await tx.simpleCache.deleteMany({ where: { key: markerKey(accountId) } });
                        await clearLapseRecordsInTx(tx, accountId);
                        await markAccountChangedForPlanInTx(tx, accountId);
                        return key;
                    }, { isolationLevel: 'Serializable', signal: maintenance.signal });
                    return retiredKey !== null;
                },
            });
            if (!erased) return null;
        }
        return await inTx(async tx => {
            if (!await claimed.lease.isHeldInTx(tx)) throw new Error('backup_vault_cleanup_lease_lost');
            if (retiredKey) {
                await tx.simpleCache.deleteMany({ where: { key: retiredKey } });
            } else {
                if (!await stillEligible(tx)) return null;
                await clearLapseRecordsInTx(tx, accountId);
                await tx.simpleCache.deleteMany({ where: { key: markerKey(accountId) } });
            }
            return true;
        }, { isolationLevel: 'Serializable', signal: maintenance.signal });
    } catch {
        return false;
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
        const prefix = await readBackupVaultPrefixInTx(db, accountId);
        const b2 = await openBackupVaultB2(config, fetchImpl);
        await b2.revokeScopedKeys(prefix, true);
        return true;
    } catch { return false; }
}

/** Reuse the retention worker's existing sweep cadence for expired Vault custody. */
export async function eraseExpiredBackupVaults(env: NodeJS.ProcessEnv, now = new Date(),
    polar?: Pick<PolarClient, 'listSubscriptionsForRef' | 'listOrdersForRef'>): Promise<number> {
    if (!readBackupVaultB2Config(env)) return 0;
    const { lapses, retired } = await inReadSnapshot(async tx => ({
        lapses: await tx.simpleCache.findMany({
            where: { key: { startsWith: backupVaultLapseKeyPrefix }, value: { lte: now.toISOString() } },
            select: { key: true, value: true },
        }),
        retired: await tx.simpleCache.findMany({ where: { key: { startsWith: retiredPrefix } }, select: { key: true } }),
    }));
    const dueNotices: { accountId: string; lapsedAt: string }[] = [];
    const expired = new Set(retired.map(({ key }) => key.slice(retiredPrefix.length, key.lastIndexOf(':'))));
    for (const lapse of lapses) {
        const accountId = lapse.key.slice(backupVaultLapseKeyPrefix.length);
        const lapsedAt = new Date(lapse.value).getTime();
        if (!Number.isFinite(lapsedAt)) continue;
        if (now.getTime() >= backupVaultReadAccessDeadline(lapsedAt)) expired.add(accountId);
        dueNotices.push({ accountId, lapsedAt: lapse.value });
    }
    try {
        await deliverDueBackupVaultLapseNotices({ lapses: dueNotices, now, env, polar });
    } catch {
        warn({ module: 'backup-vault', reason: 'lapse_notice_delivery_failed' }, 'Vault notice delivery pending');
    }
    let erased = 0;
    for (const accountId of expired) {
        try {
            if (await eraseExpiredBackupVaultForAccount(accountId, env, now, polar) === true) erased++;
        } catch {
            warn({ module: 'backup-vault', reason: 'cleanup_claim_failed' }, 'Expired Vault cleanup pending');
        }
    }
    return erased;
}
