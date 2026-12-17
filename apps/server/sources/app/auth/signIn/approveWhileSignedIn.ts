import { isSignInCurrent, type SignIn } from "@/app/auth/signIn/signIn";
import { inTx, type Tx } from "@/storage/inTx";

/**
 * Approving creates a sign-in for another device, so it commits only while the approver is still signed in. Without
 * this, an approval already on its way when the approver is signed out would survive the cancellation.
 */
export type ApprovalResult = "approved" | "signed-out" | "refused";

/** `approve` returns false, before writing anything, when this approver may not approve the request. */
export async function approveWhileSignedIn(signIn: SignIn, approve: (tx: Tx) => Promise<boolean>): Promise<ApprovalResult> {
    return await inTx(async (tx) => {
        if (!(await isSignInCurrent(tx, signIn))) return "signed-out";
        return (await approve(tx)) ? "approved" : "refused";
    });
}
