import { inReadSnapshot, inTx } from '@/storage/inTx';
import { backupVaultPrefix, openBackupVaultB2, readBackupVaultB2Config } from './b2';

const markerKey = (accountId: string) => `backup-vault.b2-attached.v1:${accountId}`;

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
    const key = markerKey(accountId);
    const attached = await inReadSnapshot(tx => tx.simpleCache.findUnique({ where: { key }, select: { key: true } }),
        { singleStatementRead: true });
    if (!attached) return true;
    const config = readBackupVaultB2Config(env);
    if (!config) return false;
    try {
        const b2 = await openBackupVaultB2(config, fetchImpl);
        await b2.erasePrefix(backupVaultPrefix(accountId));
        await inTx(async tx => { await tx.simpleCache.deleteMany({ where: { key } }); });
        return true;
    } catch { return false; }
}
