import type { DbProvider } from '@/config/databaseProvider';
import { readDatabaseTransactionConfigFromEnv } from '@/config/databaseTransactions';
import { createDbMaintenanceClient } from '@/storage/prismaClientConstruction';

/** One explicit repair command; each Account shares the normal writer's transaction fence. */
export async function runPluginCollectionUsageBackfill(input: Readonly<{
    provider: DbProvider; databaseUrl?: string; env?: NodeJS.ProcessEnv;
}>): Promise<{ accounts: number }> {
    const client = await createDbMaintenanceClient(input.provider, input.databaseUrl);
    const config = readDatabaseTransactionConfigFromEnv(input.env ?? process.env, input.provider);
    try {
        await client.$connect();
        let account = await client.account.findFirst({
            where: {},
            orderBy: { id: 'asc' },
            select: { id: true },
        });
        if (!account) return { accounts: 0 };

        const [{ acquireAccountSessionOwnerMetadataFenceInTx }, { backfillPluginCollectionUsageTotalsInTx }] =
            await Promise.all([
                import('@/app/encryption/accountSessionOwnerMetadataFence'),
                import('./usageTotals'),
            ]);
        let accounts = 0;
        while (account) {
            const accountId: string = account.id;
            await client.$transaction(async tx => {
                await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, 'serializing', input.provider);
                await backfillPluginCollectionUsageTotalsInTx({ tx, accountId });
            }, { timeout: config.timeoutMs, maxWait: config.maxWaitMs });
            accounts += 1;
            account = await client.account.findFirst({
                where: { id: { gt: accountId } },
                orderBy: { id: 'asc' },
                select: { id: true },
            });
        }
        return { accounts };
    } finally {
        await client.$disconnect();
    }
}
