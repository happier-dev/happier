import { resolveDbSqlDialect } from '@/config/databaseProvider';
import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';

/** Read the product state after preceding mutations commit. Account publication admission comes first. */
export async function lockAutomationForMutationInTx(tx: Tx, input: Readonly<{ automationId: string; accountId: string }>): Promise<void> {
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    if (dialect === 'postgres') {
        await tx.$queryRawUnsafe(
            'SELECT "id" FROM "Automation" WHERE "id" = $1 AND "accountId" = $2 FOR NO KEY UPDATE',
            input.automationId, input.accountId,
        );
    } else if (dialect === 'mysql') {
        await tx.$queryRawUnsafe(
            'SELECT `id` FROM `Automation` WHERE `id` = ? AND `accountId` = ? FOR UPDATE',
            input.automationId, input.accountId,
        );
    }
    // SQLite's Account admission already reserves its single writer.
}
