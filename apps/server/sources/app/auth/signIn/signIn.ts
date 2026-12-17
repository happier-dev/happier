import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";

/** The sign-in a token stands for. Both facts are signed into the token, so a client can't change them. */
export interface SignIn {
    accountId: string;
    /** `Account.signInEpoch` when the token was issued. Tokens from before that column count as 0. */
    epoch: number;
    /** The pairing this token came from; null for a sign-in made without pairing. */
    terminalSignInId: string | null;
}

export function readSignIn(verified: Readonly<{ userId: string; extras?: any }>): SignIn {
    const { tokenEpoch, session } = verified.extras ?? {};
    return {
        accountId: verified.userId,
        epoch: Number.isSafeInteger(tokenEpoch) ? tokenEpoch : 0,
        terminalSignInId: typeof session === "string" && session ? session : null,
    };
}

/** `session` and `tokenEpoch` are also the names 0.3 reads, so a token issued here keeps its meaning after an upgrade. */
export async function createSignInToken(signIn: SignIn): Promise<string> {
    const extras = {
        ...(signIn.terminalSignInId ? { session: signIn.terminalSignInId } : {}),
        ...(signIn.epoch > 0 ? { tokenEpoch: signIn.epoch } : {}),
    };
    return await auth.createToken(signIn.accountId, Object.keys(extras).length > 0 ? extras : undefined);
}

/** For a sign-in the person has just proved themselves, by recovery secret or login provider. */
export async function issueSignInToken(accountId: string): Promise<string> {
    const account = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { signInEpoch: true } });
    return await createSignInToken({ accountId, epoch: account.signInEpoch, terminalSignInId: null });
}

/**
 * For a sign-in someone else approved earlier. Cancelling an approval deletes it in the transaction that raises the
 * epoch, so the approval is checked after the epoch is read: whichever came first, a cancelled one gets no token.
 */
export async function issueApprovedSignInToken(params: Readonly<{
    accountId: string;
    terminalSignInId: string | null;
    isStillApproved: () => Promise<boolean>;
}>): Promise<string | null> {
    const { accountId, terminalSignInId, isStillApproved } = params;
    const account = await db.account.findUnique({ where: { id: accountId }, select: { signInEpoch: true } });
    if (!account || !(await isStillApproved())) return null;
    return await createSignInToken({ accountId, epoch: account.signInEpoch, terminalSignInId });
}

export async function isTerminalSignInEnded(client: Tx | typeof db, signIn: SignIn): Promise<boolean> {
    if (!signIn.terminalSignInId) return false;
    const ended = await client.terminalSignInMachine.findFirst({
        where: { accountId: signIn.accountId, terminalSignInId: signIn.terminalSignInId, endedAt: { not: null } },
        select: { machineId: true },
    });
    return ended !== null;
}

/** A valid signature says who a token was issued to. This says whether that sign-in still counts. */
export async function isSignInCurrent(client: Tx | typeof db, signIn: SignIn): Promise<boolean> {
    const account = await client.account.findUnique({
        where: { id: signIn.accountId },
        select: { signInEpoch: true },
    });
    return account !== null
        && account.signInEpoch === signIn.epoch
        && !(await isTerminalSignInEnded(client, signIn));
}
