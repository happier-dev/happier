import type { Tx } from '@/storage/inTx';

/** Erases legacy Home-held repair credentials retained in pre-cutover databases. */
export async function eraseManagedServerRepairCredentialsInTx(tx: Tx, accountId: string): Promise<number> {
    const deleted = await tx.machineRepairCredential.deleteMany({ where: { machine: { accountId } } });
    return deleted.count;
}
