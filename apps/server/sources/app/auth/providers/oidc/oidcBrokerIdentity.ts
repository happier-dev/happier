import { BrokerSignInOutcomeV1Schema } from "@happier-dev/protocol/broker/brokerOAuthV1";

import type { NormalizedOidcIdentityClaims } from "./normalizeOidcIdentityClaims";
import { evaluateOidcEligibility } from "./oidcEligibility";
import type { OidcAuthProviderInstanceConfig } from "./oidcProviderConfig";

export function readOidcBrokerIdentity(profile: unknown): Readonly<{
    membership: "allowed" | "denied";
    claims: NormalizedOidcIdentityClaims;
}> {
    const { identity, membership } = BrokerSignInOutcomeV1Schema.parse(profile);
    const groups = "groups" in identity ? identity.groups : undefined;
    const complete = "groupsIncomplete" in identity && identity.groupsIncomplete === false
        && (groups === null || (Array.isArray(groups) && groups.every(value => typeof value === "string")));
    return {
        membership,
        claims: {
            subject: identity.subject,
            name: identity.displayName,
            login: identity.login ?? null,
            email: identity.email ?? null,
            emailVerified: identity.emailVerified === true,
            groups: complete ? groups : null,
            groupsIncomplete: !complete,
        },
    };
}

export function evaluateOidcBrokerIdentityEligibility(
    answer: ReturnType<typeof readOidcBrokerIdentity>,
    additionalAllow?: OidcAuthProviderInstanceConfig["allow"],
) {
    if (answer.membership === "denied") return { status: "ineligible" as const, rules: [] };
    return additionalAllow
        ? evaluateOidcEligibility(additionalAllow, answer.claims)
        : { status: "eligible" as const, rules: [] };
}
