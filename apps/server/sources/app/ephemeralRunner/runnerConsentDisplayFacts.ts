import {
    RunnerConsentDisplayFactsV1Schema,
    type RunnerConsentDisplayFactsV1,
} from "@happier-dev/protocol/ephemeralRunner/review";

import {
    ACCOUNT_DISPLAY_PROFILE_SELECT,
    projectAccountDisplayProfileV1,
    resolveAccountDisplayLabelV1,
} from "@/app/account/profile/accountDisplayProfile";
import { resolveAuthPolicyFromEnv } from "@/app/auth/authPolicy";
import { readHomeConfigEnvInTx } from "@/app/home/settings/homeSettings";
import { resolveJoinScreenHomeDisplayName } from "@/app/teams/invitations/joinScreenHome";
import type { Tx } from "@/storage/inTx";

/** The signed review takes one line of at most 512 characters. */
function consentLabel(name: string | null, fallback: string): string {
    const singleLine = (name ?? "").replace(/\p{Bidi_Control}/gu, "").replace(/[\p{Cc}\s]+/gu, " ").trim();
    const visible = Array.from(singleLine).slice(0, 512).join("").trim();
    return visible || fallback;
}

/**
 * Reads the three canonical presentation owners inside the caller's existing
 * Account/currentness transaction. These values are display-only: routing and
 * authorization continue to use the exact activation and Team-resource ids.
 */
export async function readRunnerConsentDisplayFactsInTx(input: Readonly<{
    tx: Tx;
    homeServerIdentityId: string;
    creatorAccountId: string;
    selection: Readonly<{ resourceId: string; teamId: string | null }>;
}>): Promise<RunnerConsentDisplayFactsV1 | null> {
    const [account, resource] = await Promise.all([
        input.tx.account.findUnique({
            where: { id: input.creatorAccountId },
            select: ACCOUNT_DISPLAY_PROFILE_SELECT,
        }),
        input.tx.teamCredentialResource.findUnique({
            where: { id: input.selection.resourceId },
            select: {
                teamId: true,
                team: { select: { name: true } },
                custodianAccount: { select: ACCOUNT_DISPLAY_PROFILE_SELECT },
            },
        }),
    ]);
    if (!account || !resource || resource.teamId !== input.selection.teamId) return null;

    let credentialScope: RunnerConsentDisplayFactsV1["credentialScope"];
    if (resource.teamId === null) {
        const profile = projectAccountDisplayProfileV1(resource.custodianAccount, false);
        credentialScope = {
            kind: "personal",
            accountId: resource.custodianAccount.id,
            displayName: consentLabel(resolveAccountDisplayLabelV1(profile), "Happier member"),
        };
    } else {
        if (!resource.team) return null;
        credentialScope = {
            kind: "team",
            teamId: resource.teamId,
            teamName: consentLabel(resource.team.name, resource.teamId),
        };
    }

    const profile = projectAccountDisplayProfileV1(account, false);
    const requesterName = consentLabel(resolveAccountDisplayLabelV1(profile), "Happier member");
    const homeEnv = await readHomeConfigEnvInTx(input.tx);
    const homeName = consentLabel(
        resolveAuthPolicyFromEnv(homeEnv).accountServicePresentation?.displayName ?? resolveJoinScreenHomeDisplayName(homeEnv),
        "Happier Home",
    );

    const parsed = RunnerConsentDisplayFactsV1Schema.safeParse({
        v: 1,
        homeId: input.homeServerIdentityId,
        homeName,
        requesterId: input.creatorAccountId,
        requesterName,
        credentialScope,
    });
    return parsed.success ? parsed.data : null;
}
