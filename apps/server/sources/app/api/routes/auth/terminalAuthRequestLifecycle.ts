import { MANAGED_PAIRING_SIGN_IN_METHOD } from "@/app/auth/accountSignIns";
import type { Tx } from "@/storage/inTx";
import { clearHostedForegroundPairingInTx } from "@/app/machines/managed/hostedForegroundPairing";

/** A request consumed without an available response has been declined or replaced. */
export function isTerminalAuthRequestDeclined(request: Readonly<{
    response: string | null; responseAccountId: string | null; claimedAt: Date | null;
}>): boolean {
    return request.claimedAt !== null && request.response === null && request.responseAccountId === null;
}

/** Claim and Retry compete for the same unclaimed row. Replacement discards the original response. */
export async function consumeUnclaimedTerminalAuthRequestInTx(
    tx: Tx, id: string, purpose: "claim" | "replace",
): Promise<boolean> {
    const consumed = await tx.terminalAuthRequest.updateMany({
        where: { id, claimedAt: null },
        data: {
            claimedAt: new Date(),
            ...(purpose === "replace" ? { response: null, responseAccountId: null } : {}),
        },
    });
    return consumed.count === 1;
}

/** Drop expired requests and end only managed sign-ins that could never have minted a credential. */
export async function removeExpiredTerminalAuthRequestsInTx(tx: Tx, ids: readonly string[]): Promise<void> {
    const unclaimedIds: string[] = [];
    for (const id of ids) {
        await clearHostedForegroundPairingInTx(tx, id);
        const removed = await tx.terminalAuthRequest.deleteMany({ where: { id, claimedAt: null } });
        if (removed.count === 1) unclaimedIds.push(id);
    }
    if (unclaimedIds.length > 0) {
        await tx.accountSignIn.deleteMany({ where: { id: { in: unclaimedIds }, method: MANAGED_PAIRING_SIGN_IN_METHOD } });
    }
    if (unclaimedIds.length !== ids.length) {
        await tx.terminalAuthRequest.deleteMany({ where: { id: { in: [...ids] }, claimedAt: { not: null } } });
    }
}
