import { cancelApprovedSignInsInTx } from "@/app/auth/signIn/cancelApprovedSignIns";
import { createSignInToken, isSignInCurrent, type SignIn } from "@/app/auth/signIn/signIn";
import { getAccountRooms } from "@/app/api/socketRooms";
import { eventRouter } from "@/app/events/eventRouter";
import { afterTx, inTx } from "@/storage/inTx";

/**
 * Ends every sign-in of the Account and returns a new token for the device that asked, so the person isn't locked out.
 * Returns null when the asking sign-in has itself ended.
 */
export async function signOutEverywhere(signIn: SignIn): Promise<string | null> {
    const { accountId } = signIn;
    const epoch = await inTx(async (tx) => {
        if (!(await isSignInCurrent(tx, signIn))) return null;
        const account = await tx.account.update({
            where: { id: accountId },
            data: { signInEpoch: { increment: 1 } },
            select: { signInEpoch: true },
        });
        await cancelApprovedSignInsInTx(tx, accountId);
        // A signed-out phone must stop showing alerts. The device that asked registers again when it reconnects.
        await tx.accountPushToken.deleteMany({ where: { accountId } });
        afterTx(tx, () => eventRouter.disconnectSockets(getAccountRooms(accountId)));
        return account.signInEpoch;
    });
    return epoch === null ? null : await createSignInToken({ accountId, epoch, terminalSignInId: null });
}
