import type { LinkedIdentityManagementV1 } from '@happier-dev/protocol/account/profile';

import {
    buildAccountLoginViabilityFactsAfterProviderRemoval,
    checkAccountRetainsLoginRouteForDecisions,
} from "@/app/auth/methods/effectiveAccountLoginMethods";
import {
    isAccountIdentityEligibleForGenericPresentation,
    resolveAuthMethodIdForAccountIdentityProvider,
} from "@/app/auth/methods/registry";
import { captureHomeAuthenticationAvailabilityForWithdrawalInTx } from "@/app/auth/methods/effectiveHomeAuthMethods";
import { captureAccountTeamSignInRemovalInTx } from "@/app/auth/entry/accountTeamSignInRemoval";
import type { HomeGovernancePolicyRecord } from "@/app/home/governance/governancePolicy";
import { listProviderDescriptorsInTx } from "@/app/auth/providers/identityProviderCatalog";
import {
    readIdentityProviderInstancePresentationsByIdsInTx,
    type IdentityProviderInstanceView,
} from "@/app/auth/providers/managed/identityProviderInstanceLifecycle";
import type { Tx } from "@/storage/inTx";

function normalizeProviderId(value: string): string {
    return value.trim().toLowerCase();
}

function managedIconHint(instance: IdentityProviderInstanceView): string | null {
    if (instance.kind === "oidc" && instance.config.kind === "oidc") return instance.config.ui.iconHint;
    return instance.kind === "github_app_identity" ? "github" : null;
}

export type PreloadedLinkedIdentityAccountRow = Readonly<{
    status: string;
    publicKey: string | null;
    encryptionMode: string;
    AccountPasswordCredential?: Readonly<{ accountId: string }> | null;
    AccountIdentity: readonly Readonly<{
        provider: string;
        eligibilityStatus: "unknown" | "eligible" | "ineligible";
        /** Judge a certificate link's own evidence. Never published. */
        providerUserId: string;
        profile: unknown;
    }>[];
}>;

/**
 * Builds the current, viewer-authorized management sibling for Account linked identities.
 * Every policy and login decision is read in the caller's transaction; this projection is also
 * recomputed by mutations and is never treated as a reusable authorization result.
 */
export async function buildLinkedIdentityManagementProjectionInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        env: NodeJS.ProcessEnv;
        /** Already loaded in the caller's snapshot, avoiding duplicate Account/AccountIdentity reads. */
        preloadedAccount?: PreloadedLinkedIdentityAccountRow;
        homeGovernancePolicy?: HomeGovernancePolicyRecord;
    }>,
): Promise<readonly LinkedIdentityManagementV1[]> {
    const account = input.preloadedAccount ?? await tx.account.findUnique({
        where: { id: input.accountId },
        select: {
            status: true,
            publicKey: true,
            encryptionMode: true,
            AccountPasswordCredential: { select: { accountId: true } },
            AccountIdentity: {
                orderBy: { provider: "asc" },
                select: { provider: true, eligibilityStatus: true, providerUserId: true, profile: true },
            },
        },
    });
    if (!account) return [];

    const allIdentities = account.AccountIdentity.map((identity) => ({
        ...identity,
        provider: normalizeProviderId(identity.provider),
    })).filter((identity) => identity.provider.length > 0);
    const identities = allIdentities.filter((identity) =>
        isAccountIdentityEligibleForGenericPresentation(input.env, identity.provider));
    if (identities.length === 0) return [];

    const hasPasswordCredential = account.AccountPasswordCredential !== undefined
        ? account.AccountPasswordCredential !== null
        : (await tx.accountPasswordCredential.findUnique({
            where: { accountId: input.accountId },
            select: { accountId: true },
        })) !== null;

    const managed = await readIdentityProviderInstancePresentationsByIdsInTx(tx, {
        ids: identities.map(({ provider }) => provider),
    });
    const homeAvailability = await captureHomeAuthenticationAvailabilityForWithdrawalInTx(tx, {
        env: input.env,
        ...(input.homeGovernancePolicy ? { homeGovernancePolicy: input.homeGovernancePolicy } : {}),
    });
    const effectiveHome = homeAvailability.effectiveHome;
    const descriptors = effectiveHome.status === "ready" ? homeAvailability.providerDescriptors
        : await listProviderDescriptorsInTx(tx, input.env, undefined, input.homeGovernancePolicy);
    const descriptorById = new Map(descriptors.map((entry) => [normalizeProviderId(entry.reference.id), entry]));
    const effectiveDecisions = effectiveHome.status === "ready" ? effectiveHome.decisions : null;
    const authMethodIdByIdentityProvider = new Map(allIdentities.map(({ provider }) => [
        provider,
        resolveAuthMethodIdForAccountIdentityProvider(input.env, provider) ?? provider,
    ]));
    const accountFactSource = {
        status: account.status,
        publicKey: account.publicKey,
        encryptionMode: account.encryptionMode,
        hasPasswordCredential,
        identities: allIdentities,
    };
    const { teamPresentations, evaluateRemoval } = await captureAccountTeamSignInRemovalInTx(tx, {
        accountId: input.accountId,
        env: input.env,
        homeAvailability,
        account: accountFactSource,
        preloadedInstances: managed,
    });

    return identities.map((identity): LinkedIdentityManagementV1 => {
        const managedRead = managed.get(identity.provider);
        const instance = managedRead?.status === "ready" ? managedRead.instance : null;
        const descriptor = descriptorById.get(identity.provider);
        const authMethodId = authMethodIdByIdentityProvider.get(identity.provider) ?? identity.provider;
        const nativeAuthMethodId = resolveAuthMethodIdForAccountIdentityProvider(input.env, identity.provider);
        const nativeDecision = nativeAuthMethodId === null
            ? null
            : effectiveDecisions?.find((decision) => decision.id === nativeAuthMethodId) ?? null;
        const managementUnreadable = managedRead?.status === "unreadable";
        const { requiredByTeams, unavailable: teamPolicyUnreadable } = evaluateRemoval(identity.provider);

        const currentProvidesLogin = effectiveDecisions?.some((decision) =>
            normalizeProviderId(decision.id) === authMethodId
            && decision.actions.some((action) => action.id === "login" && action.enabled)) === true
            && identity.eligibilityStatus !== "ineligible";
        let disconnectReason: LinkedIdentityManagementV1["disconnectReason"] = null;
        if (managementUnreadable || teamPolicyUnreadable || homeAvailability.loginDecisions === null) {
            disconnectReason = "management_unavailable";
        } else if (requiredByTeams.length > 0) {
            disconnectReason = "required_by_team";
        } else if (currentProvidesLogin) {
            const verdict = checkAccountRetainsLoginRouteForDecisions(homeAvailability.loginDecisions, {
                ...buildAccountLoginViabilityFactsAfterProviderRemoval(accountFactSource, {
                    env: input.env,
                    excludedProviderId: identity.provider,
                    identityEligibility: "current",
                }),
                isLastHomeAdministrator: false,
            });
            if (!verdict.ok) disconnectReason = "last_login_method";
        }

        const source = instance
            ? "managed"
            : descriptor?.reference.source ?? (nativeAuthMethodId === null ? "unavailable" : "built_in");
        const managedBy = !instance ? null
            : instance.owner.kind === "home" ? { kind: "home" as const }
                : teamPresentations.has(instance.owner.teamId)
                    ? { kind: "team" as const, team: teamPresentations.get(instance.owner.teamId)! }
                    : null;
        const publicationReason = managementUnreadable || identity.provider === "mtls" ? "management_unavailable" as const : null;
        return {
            v: 1,
            providerId: identity.provider,
            descriptor: {
                displayName: instance?.displayName
                    ?? descriptor?.descriptor.ui?.displayName
                    ?? nativeDecision?.ui?.displayName
                    ?? null,
                iconHint: instance
                    ? managedIconHint(instance)
                    : descriptor?.descriptor.ui?.iconHint ?? nativeDecision?.ui?.iconHint ?? null,
                source,
            },
            managedBy,
            requiredByTeams,
            canDisconnect: disconnectReason === null,
            disconnectReason,
            canPublishProfile: publicationReason === null,
            publishProfileReason: publicationReason,
        };
    });
}
