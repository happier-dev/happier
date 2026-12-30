import { z } from 'zod/mini';
import type { PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { backupVaultLapseKeyNamespace } from '@/app/backupVault/lapseWindow';
import { resumeParkedHomeMonitorsInTx } from '@/app/workers/homeMonitorWake';
import {
    BACKUP_VAULT_TIER_IDS, resolveBackupVaultTierByProductId, type BackupVaultConfig,
} from './backupVaultConfig';

type AddOns = NonNullable<PlansConfigV1['alwaysOn']>;

const VerifiedSubscriptionSchema = z.object({
    productId: z.string(),
    units: z.int().check(z.minimum(1)),
});

const AddOnReadbackSchema = z.object({
    managedServers: z.nullable(VerifiedSubscriptionSchema),
    serverMonitors: z.nullable(VerifiedSubscriptionSchema),
});
export type AccountAddOnReadback = z.infer<typeof AddOnReadbackSchema>;

const EMPTY_READBACK: AccountAddOnReadback = Object.freeze({ managedServers: null, serverMonitors: null });
const addOnCacheNamespace = 'billing.polar-monthly-add-ons.v';
const cacheKey = (accountId: string) => `${addOnCacheNamespace}1:${accountId}`;

/** Serialize usage and purchased-unit changes independently of publication audiences. */
const EMPTY_READBACK_JSON = JSON.stringify(EMPTY_READBACK);

export async function lockAlwaysOnCapacityInTx(tx: Tx, accountIds: readonly string[]): Promise<void> {
    const sortedAccountIds = [...new Set(accountIds)].sort();
    if (sortedAccountIds.length === 0) return;
    const { sql, identifier, mysql } = storageSql();
    const table = identifier('SimpleCache');
    const key = identifier('key');
    const valueCol = identifier('value');
    const updatedAtCol = identifier('updatedAt');
    const onConflict = mysql ? sql.sql`ON DUPLICATE KEY UPDATE ${key} = ${key}`
        : sql.sql`ON CONFLICT (${key}) DO UPDATE SET ${key} = EXCLUDED.${key}`;
    for (const chunk of portableQueryChunks({ values: sortedAccountIds, bindingsPerValue: 2, fixedBindings: 0 })) {
        const values = sql.join(
            chunk.map((accountId) => sql.sql`(${cacheKey(accountId)}, ${EMPTY_READBACK_JSON}, CURRENT_TIMESTAMP)`),
            ', ',
        );
        await tx.$executeRaw(sql.sql`INSERT INTO ${table} (${key}, ${valueCol}, ${updatedAtCol}) VALUES ${values} ${onConflict}`);
    }
}

export async function clearAccountPlanAddOnsInTx(tx: Tx, accountId: string): Promise<boolean> {
    return (await tx.simpleCache.deleteMany({
        where: { key: { in: [cacheKey(accountId), backupVaultCacheKey(accountId)] } },
    })).count > 0;
}

/** Local, rebuildable projection of verified Polar readback. A changed product ID starts at zero. */
export async function readAccountPlanAddOnsInTx(tx: Tx, accountId: string, config: AddOns | undefined): Promise<AccountAddOnReadback> {
    if (!config) return EMPTY_READBACK;
    const stored = await tx.simpleCache.findUnique({ where: { key: cacheKey(accountId) }, select: { value: true } });
    return decodeAccountPlanAddOns(stored?.value, config);
}

function decodeAccountPlanAddOns(value: string | undefined, config: AddOns): AccountAddOnReadback {
    if (!value) return EMPTY_READBACK;
    const readback = AddOnReadbackSchema.parse(JSON.parse(value));
    return {
        managedServers: readback.managedServers?.productId === config.managedServers.polarProductId ? readback.managedServers : null,
        serverMonitors: readback.serverMonitors?.productId === config.serverMonitors.polarProductId ? readback.serverMonitors : null,
    };
}

/** Batch form of the same verified add-on projection for a Plans impact page. */
export async function readAccountPlanAddOnsBatchInTx(tx: Tx, accountIds: readonly string[], config: AddOns | undefined): Promise<ReadonlyMap<string, AccountAddOnReadback>> {
    if (!config || accountIds.length === 0) return new Map();
    const keys = [...new Set(accountIds.map(cacheKey))];
    const values = new Map<string, string>();
    for (const chunk of portableQueryChunks({ values: keys, bindingsPerValue: 1 })) {
        const rows = await tx.simpleCache.findMany({ where: { key: { in: [...chunk] } }, select: { key: true, value: true } });
        for (const row of rows) values.set(row.key, row.value);
    }
    return new Map(accountIds.map(accountId => [accountId, decodeAccountPlanAddOns(values.get(cacheKey(accountId)), config)]));
}

export async function writeVerifiedAccountPlanAddOnsInTx(tx: Tx, accountId: string, readback: Readonly<{
    [Key in keyof AccountAddOnReadback]: AccountAddOnReadback[Key] | undefined;
}>): Promise<boolean> {
    const key = cacheKey(accountId);
    const value = JSON.stringify(AddOnReadbackSchema.parse({
        managedServers: readback.managedServers ?? null,
        serverMonitors: readback.serverMonitors ?? null,
    }));
    const previous = await tx.simpleCache.findUnique({ where: { key }, select: { value: true } });
    if (previous?.value === value) return false;
    await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
    await resumeParkedHomeMonitorsInTx(tx, [accountId]);
    return true;
}

const VerifiedBackupVaultSchema = z.object({
    productId: z.string(),
    subscriptionId: z.optional(z.string()),
    tierId: z.enum(BACKUP_VAULT_TIER_IDS),
    storageBytes: z.int().check(z.positive()),
    nextStorageLimitBytes: z.optional(z.int().check(z.positive())),
    renews: z.optional(z.boolean()),
    endsAt: z.optional(z.nullable(z.int())),
});
export type AccountBackupVaultReadback = z.infer<typeof VerifiedBackupVaultSchema>;

const backupVaultCacheNamespace = 'billing.polar-backup-vault.v';
const backupVaultCachePrefix = `${backupVaultCacheNamespace}1:`;
export const backupVaultCacheKey = (accountId: string) => `${backupVaultCachePrefix}${accountId}`;

export async function hasVerifiedBackupVaultInTx(tx: Tx, accountId: string): Promise<boolean> {
    return await tx.simpleCache.findUnique({ where: { key: backupVaultCacheKey(accountId) }, select: { key: true } }) !== null;
}

type ReadbackReader = Pick<Tx, 'account' | 'simpleCache'>;

export async function* readKnownBackupVaultAccountIds(db: ReadbackReader, pageSize: number): AsyncGenerator<string> {
    yield* readReadbackAccountIds(db, backupVaultCacheNamespace, pageSize);
    // Lapse records belong to attached Vaults and survive removal of the verified readback.
    yield* readReadbackAccountIds(db, backupVaultLapseKeyNamespace, pageSize);
}

/** People who pay for Always-On extras. Nothing at Polar says when the plan or Team seat that carries them ends. */
export function readKnownAlwaysOnAddOnAccountIds(db: ReadbackReader, pageSize: number): AsyncGenerator<string> {
    return readReadbackAccountIds(db, addOnCacheNamespace, pageSize, { value: { not: EMPTY_READBACK_JSON } });
}

async function* readReadbackAccountIds(
    db: ReadbackReader, namespace: string, pageSize: number, where: Readonly<{ value?: { not: string } }> = {},
): AsyncGenerator<string> {
    const prefix = `${namespace}1:`;
    let afterKey: string | undefined;
    do {
        const rows: { key: string }[] = await db.simpleCache.findMany({
            where: { ...where, key: { startsWith: prefix, gte: prefix,
                lt: `${namespace}2:`, ...(afterKey ? { gt: afterKey } : {}) } },
            orderBy: { key: 'asc' },
            select: { key: true },
            take: pageSize,
        });
        if (rows.length === 0) return;
        // A cache record may outlive Account erasure. Only reconcile Accounts that still exist.
        const candidateAccountIds = [...new Set(rows.map(({ key }) => key.slice(prefix.length)))];
        for (const chunk of portableQueryChunks({ values: candidateAccountIds, bindingsPerValue: 1 })) {
            const accounts = await db.account.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true },
            });
            for (const { id } of accounts) yield id;
        }
        afterKey = rows.length === pageSize ? rows.at(-1)?.key : undefined;
    } while (afterKey);
}

/** Local projection of a previously verified Polar Vault subscription. Catalog edits do not revoke it. */
export async function readAccountBackupVaultInTx(
    tx: Tx,
    accountId: string,
    config: BackupVaultConfig | null | undefined,
): Promise<AccountBackupVaultReadback | null> {
    if (!config) return null;
    const stored = await tx.simpleCache.findUnique({ where: { key: backupVaultCacheKey(accountId) }, select: { value: true } });
    return projectStoredAccountBackupVault(stored?.value, config);
}

export function projectStoredAccountBackupVault(
    value: string | undefined, config: BackupVaultConfig,
): AccountBackupVaultReadback | null {
    if (value === undefined) return null;
    const parsed = VerifiedBackupVaultSchema.safeParse(JSON.parse(value));
    if (!parsed.success) return null;
    const tier = resolveBackupVaultTierByProductId(config, parsed.data.productId);
    if (tier && tier.id !== parsed.data.tierId) return null;
    return tier ? { ...parsed.data, storageBytes: tier.storageBytes } : parsed.data;
}

export async function writeVerifiedAccountBackupVaultInTx(
    tx: Tx,
    accountId: string,
    vault: AccountBackupVaultReadback | null,
    previousValue?: string,
): Promise<boolean> {
    const key = backupVaultCacheKey(accountId);
    if (!vault) {
        return (await tx.simpleCache.deleteMany({ where: { key } })).count > 0;
    }
    const value = JSON.stringify(VerifiedBackupVaultSchema.parse(vault));
    const previous = previousValue ?? (await tx.simpleCache.findUnique({ where: { key }, select: { value: true } }))?.value;
    if (previous === value) return false;
    await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
    return true;
}
