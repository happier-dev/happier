import { refreshIdentity } from "../accountIdentityLifecycle";
import { resolveProviderSignInTokenStorage } from "../providerSignInTokenStorage";
import { decryptString } from "@/modules/encrypt";
import { db } from "@/storage/db";
import { log } from "@/utils/logging/log";
import type { AuthPolicy } from "@/app/auth/authPolicy";
import type { LoginEligibilityResult } from "@/app/auth/loginEligibilityResult";
import { isGithubOrgMemberViaApp, isGithubOrgMemberViaUserToken } from "./orgMembership";
import { resolveGitHubAuthRestrictionsFromEnv } from "./restrictions";
import { resolveGitHubHttpTimeoutMs } from "./httpTimeout";

export async function enforceGitHubLoginEligibility(params: {
    accountId: string;
    env: NodeJS.ProcessEnv;
    policy: AuthPolicy;
    now?: Date;
}): Promise<LoginEligibilityResult> {
    const accountId = params.accountId.toString().trim();
    if (!accountId) return { ok: false, statusCode: 401, error: "invalid-token" };

    const policy = params.policy;
    const restrictions = resolveGitHubAuthRestrictionsFromEnv(params.env);

    const identity = await db.accountIdentity.findFirst({
        where: { accountId, provider: "github" },
        select: {
            id: true,
            providerLogin: true,
            token: true,
            eligibilityStatus: true,
            eligibilityCheckedAt: true,
            eligibilityNextCheckAt: true,
        },
    });
    if (!identity) return { ok: false, statusCode: 403, error: "provider-required", provider: "github" };

    const login = identity.providerLogin?.toString().trim().toLowerCase() || null;

    if (restrictions.allowedUsers.length > 0) {
        if (!login || !restrictions.allowedUsers.includes(login)) {
            return { ok: false, statusCode: 403, error: "not-eligible" };
        }
    }

    if (restrictions.allowedOrgs.length === 0) {
        return { ok: true };
    }

    if (!login) {
        return { ok: false, statusCode: 403, error: "not-eligible" };
    }

    const now = params.now ?? new Date();
    // "unknown" means GitHub hasn't answered yet: ask again instead of waiting for the next scheduled check.
    const shouldCheck = identity.eligibilityStatus === "unknown" || (policy.offboarding.enabled
        ? !identity.eligibilityNextCheckAt || identity.eligibilityNextCheckAt.getTime() <= now.getTime()
        : !identity.eligibilityCheckedAt);

    if (!shouldCheck) {
        if (identity.eligibilityStatus === "ineligible") {
            return { ok: false, statusCode: 403, error: "not-eligible" };
        }
        return { ok: true };
    }

    // A refusal still owed a check: every reader sees the refusal, and the next request asks again.
    const owesCheck = identity.eligibilityStatus === "ineligible" && !identity.eligibilityCheckedAt && !identity.eligibilityNextCheckAt;
    let memberFlags: (boolean | null)[] = [];
    try {
        const timeoutMs = resolveGitHubHttpTimeoutMs(params.env);
        if (restrictions.orgMembershipSource === "oauth_user_token") {
            if (resolveProviderSignInTokenStorage() !== "home") {
                return { ok: false, statusCode: 403, error: "not-eligible" };
            }
            const tokenBytes = identity.token;
            if (!tokenBytes) {
                memberFlags = restrictions.allowedOrgs.map(() => false);
            } else {
                const accessToken = decryptString(["user", accountId, "github", "token"], tokenBytes);
                memberFlags = await Promise.all(
                    restrictions.allowedOrgs.map((org) =>
                        isGithubOrgMemberViaUserToken({ org, username: login, accessToken, timeoutMs }),
                    ),
                );
            }
        } else {
            memberFlags = await Promise.all(
                restrictions.allowedOrgs.map((org) =>
                    isGithubOrgMemberViaApp({ org, username: login, env: params.env }),
                ),
            );
        }
    } catch (error) {
        log({ module: "auth-policy", level: "warn" }, "GitHub org membership check failed", error);

        const nextCheckAt = policy.offboarding.enabled
            ? new Date(now.getTime() + policy.offboarding.intervalSeconds * 1000)
            : null;

        if (policy.offboarding.strict) {
            await refreshIdentity({
                accountId, provider: "github", identityId: identity.id,
                data: {
                    eligibilityStatus: "unknown",
                    eligibilityReason: "eligibility-check-upstream-error",
                    eligibilityCheckedAt: now,
                    eligibilityNextCheckAt: nextCheckAt,
                },
            });
            return { ok: false, statusCode: 403, error: "not-eligible" };
        }

        if (identity.eligibilityStatus === "eligible") {
            await refreshIdentity({
                accountId, provider: "github", identityId: identity.id,
                data: {
                    eligibilityStatus: "eligible",
                    eligibilityReason: "eligibility-check-upstream-error",
                    eligibilityCheckedAt: now,
                    eligibilityNextCheckAt: nextCheckAt,
                },
            });
            return { ok: true };
        }

        if (!owesCheck) await refreshIdentity({
            accountId, provider: "github", identityId: identity.id,
            data: {
                eligibilityCheckedAt: now,
                eligibilityNextCheckAt: nextCheckAt,
            },
        });

        if (identity.eligibilityStatus === "ineligible") {
            return { ok: false, statusCode: 403, error: "not-eligible" };
        }

        return { ok: false, statusCode: 503, error: "upstream_error" };
    }

    const orgEligible = restrictions.orgMatch === "all" ? memberFlags.every(Boolean) : memberFlags.some(Boolean);

    // The App couldn't be asked about an organization that could still decide: its credentials wait for a restart.
    if (!orgEligible && memberFlags.includes(null) && !(restrictions.orgMatch === "all" && memberFlags.includes(false))) {
        if (!owesCheck) await refreshIdentity({
            accountId, provider: "github", identityId: identity.id,
            data: { eligibilityStatus: "ineligible", eligibilityReason: "org-not-allowed", eligibilityCheckedAt: null, eligibilityNextCheckAt: null },
        });
        return { ok: false, statusCode: 403, error: "not-eligible" };
    }

    await refreshIdentity({
        accountId, provider: "github", identityId: identity.id,
        data: {
            eligibilityStatus: orgEligible ? "eligible" : "ineligible",
            eligibilityReason: orgEligible ? null : "org-not-allowed",
            eligibilityCheckedAt: now,
            eligibilityNextCheckAt: policy.offboarding.enabled
                ? new Date(now.getTime() + policy.offboarding.intervalSeconds * 1000)
                : null,
        },
    });

    if (!orgEligible) {
        return { ok: false, statusCode: 403, error: "not-eligible" };
    }

    return { ok: true };
}
