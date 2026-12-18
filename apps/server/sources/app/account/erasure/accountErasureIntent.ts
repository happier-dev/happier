import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

export const pendingSelfErasurePrefix = 'account-erasure.self.v1:';
export const pendingAdminErasurePrefix = 'account-erasure.home_administration.v1:';

export function pendingAccountErasureKeys(accountId: string) {
    return [pendingSelfErasurePrefix + accountId, pendingAdminErasurePrefix + accountId];
}

export async function readErasingAccounts(tx: Pick<Tx, 'simpleCache'>, accountIds: readonly string[]): Promise<ReadonlySet<string>> {
    const accountByKey = new Map([...new Set(accountIds)].flatMap(accountId =>
        pendingAccountErasureKeys(accountId).map(key => [key, accountId] as const)));
    const erasing = new Set<string>();
    for (const chunk of portableQueryChunks({ values: [...accountByKey.keys()], bindingsPerValue: 1 })) {
        const markers = await tx.simpleCache.findMany({
            where: { key: { in: [...chunk] } },
            select: { key: true },
        });
        for (const { key } of markers) erasing.add(accountByKey.get(key)!);
    }
    return erasing;
}
