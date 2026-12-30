import { withPreparedIdentityConnection } from "@/app/auth/providers/accountIdentityLifecycle";
import { Context } from "@/context";
import { prepareExternalIdentityConnection } from "@/app/auth/providers/identity";
import { acquireTeamOAuthAdmissionAccountsInTx } from "@/app/teams/memberships/teamOAuthAdmission";
import { inTx } from "@/storage/inTx";
import { requireCurrentOAuthPendingRuntimeInTx } from "./oauthSecurityBinding";

/**
 * A sign-in for an Account that must continue with its own key ends here, without a token.
 * The provider has still just stated who the person is, so take over that statement, its
 * token and the Groups mapped from it, exactly as a sign-in that needs no key does.
 */
export async function refreshLinkedTeamIdentity(input: Readonly<{
    accountId: string;
    bindingInput: Parameters<typeof requireCurrentOAuthPendingRuntimeInTx>[1];
    profile: unknown;
    accessToken: string;
    refreshToken?: string;
}>): Promise<"refreshed" | "not-eligible"> {
    const { accountId, bindingInput } = input;
    const { binding } = bindingInput;
    try {
        const prepared = await prepareExternalIdentityConnection({
            providerId: bindingInput.providerId,
            reference: binding?.provider,
            ctx: Context.create(accountId),
            profile: input.profile,
            accessToken: input.accessToken,
            refreshToken: input.refreshToken,
            usernamePolicyEnv: bindingInput.env,
        });
        await withPreparedIdentityConnection(prepared, () => inTx(async (tx) => {
            await acquireTeamOAuthAdmissionAccountsInTx(tx, {
                accountIds: [accountId], provider: binding?.provider,
                connection: binding?.connection, admission: binding?.admission, intent: "exclusive",
            });
            await requireCurrentOAuthPendingRuntimeInTx(tx, bindingInput);
            await prepared.connectInTx(tx);
        }, { isolationLevel: "Serializable" /* The identity and its mapped Groups follow one current connection. */ }));
        return "refreshed";
    } catch (error) {
        if (error instanceof Error && error.message === "not-eligible") {
            // Outside a Team the caller's own answer stands: the identity wasn't changed.
            return binding?.purpose === "team_admission" && binding.connection ? "not-eligible" : "refreshed";
        }
        throw error;
    }
}
