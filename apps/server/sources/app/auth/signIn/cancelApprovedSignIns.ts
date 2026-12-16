import type { Tx } from "@/storage/inTx";

/**
 * An approved pairing or device link stays collectable for a while, and collecting it makes a new sign-in. Whoever is
 * being signed out may have approved one, so drop them all; someone pairing at this moment starts again.
 */
export async function cancelApprovedSignInsInTx(tx: Tx, accountId: string): Promise<void> {
    await tx.terminalAuthRequest.deleteMany({ where: { responseAccountId: accountId } });
    await tx.accountAuthRequest.deleteMany({ where: { responseAccountId: accountId } });
}
