import { z } from 'zod/mini';
import type { PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import type { Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';
import { resumeParkedHomeMonitorsInTx } from '@/app/workers/homeMonitorWake';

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
const cacheKey = (accountId: string) => `billing.polar-monthly-add-ons.v1:${accountId}`;

/** Serialize usage and purchased-unit changes independently of publication audiences. */
export async function lockAlwaysOnCapacityInTx(tx: Tx, accountIds: readonly string[]): Promise<void> {
    const { sql, identifier, mysql } = storageSql();
    const table = identifier('SimpleCache');
    const key = identifier('key');
    const onConflict = mysql ? sql.sql`ON DUPLICATE KEY UPDATE ${key} = ${key}`
        : sql.sql`ON CONFLICT (${key}) DO UPDATE SET ${key} = EXCLUDED.${key}`;
    for (const accountId of [...new Set(accountIds)].sort()) {
        await tx.$executeRaw(sql.sql`INSERT INTO ${table} (${key}, ${identifier('value')}, ${identifier('updatedAt')})
            VALUES (${cacheKey(accountId)}, ${JSON.stringify(EMPTY_READBACK)}, CURRENT_TIMESTAMP) ${onConflict}`);
    }
}

export async function clearAccountPlanAddOnsInTx(tx: Tx, accountId: string): Promise<boolean> {
    return (await tx.simpleCache.deleteMany({ where: { key: cacheKey(accountId) } })).count > 0;
}

/** Local, rebuildable projection of verified Polar readback. A changed product ID starts at zero. */
export async function readAccountPlanAddOnsInTx(tx: Tx, accountId: string, config: AddOns | undefined): Promise<AccountAddOnReadback> {
    if (!config) return EMPTY_READBACK;
    const stored = await tx.simpleCache.findUnique({ where: { key: cacheKey(accountId) }, select: { value: true } });
    if (!stored) return EMPTY_READBACK;
    const readback = AddOnReadbackSchema.parse(JSON.parse(stored.value));
    return {
        managedServers: readback.managedServers?.productId === config.managedServers.polarProductId ? readback.managedServers : null,
        serverMonitors: readback.serverMonitors?.productId === config.serverMonitors.polarProductId ? readback.serverMonitors : null,
    };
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
