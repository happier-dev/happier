import type { LinkedIdentityManagementV1 } from '@happier-dev/protocol/account/profile';

import {
    buildAccountLoginViabilityFactsAfterProviderRemoval,
    checkAccountRetainsLoginRouteForDecisions,
    resolveAvailableAccountAuthenticationMethodIdsForDecisions,
} from "@/app/auth/methods/effectiveAccountLoginMethods";
import {
    isAccountIdentityEligibleForGenericPresentation,
    resolveAuthMethodIdForAccountIdentityProvider,
} from "@/app/auth/methods/registry";
import { captureHomeAuthenticationAvailabilityForWithdrawalInTx } from "@/app/auth/methods/effectiveHomeAuthMethods";
import {
    captureTeamAuthenticationPolicyFactsBatchInTx,
    evaluateCapturedTeamAuthenticationPolicy,
} from "@/app/auth/entry/resolveTeamAuthenticationPolicy";
import type { HomeGovernancePolicyRecord } from "@/app/home/governance/governancePolicy";
import { listProviderDescriptorsInTx } from "@/app/auth/providers/identityProviderCatalog";
import {
    readIdentityProviderInstancePresentationsByIdsInTx,
    type IdentityProviderInstanceView,
} from "@/app/auth/providers/managed/identityProviderInstanceLifecycle";
import type { Tx } from "@/storage/inTx";
import { listTeamIdentityConnectionsForTeamsInTx } from "@/app/teams/identity/teamIdentityConnectionLifecycle";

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
    AccountIdentity: readonly Readonly<{ provider: string; eligibilityStatus: "unknown" | "eligible" | "ineligible" }>[];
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
                select: { provider: true, eligibilityStatus: true },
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

    const currentMemberships = await tx.teamMembership.findMany({
        where: { accountId: input.accountId },
        select: {
            status: true,
            team: { select: { id: true, name: true, authenticationPolicy: true, admissionMode: true } },
        },
        orderBy: { teamId: "asc" },
    });
    const memberships = currentMemberships.filter(({ status }) => status === "active");
    // A Team that admits people as they sign in keeps a suspended person's company sign-in on their
    // Account: released, it would bring the same person back as a new, active member.
    const suspendedTeams = currentMemberships
        .filter(({ status, team }) => status === "suspended" && team.admissionMode === "jit")
        .map(({ team }) => team);
    const teamPresentations = new Map([...memberships, ...suspendedTeams.map(team => ({ team }))].map(({ team }) => [team.id, { id: team.id, name: team.name }]));
    const managed = await readIdentityProviderInstancePresentationsByIdsInTx(tx, {
        ids: identities.map(({ provider }) => provider),
    });
    const homeAvailability = await captureHomeAuthenticationAvailabilityForWithdrawalInTx(tx, {
        env: input.env,
        ...(input.homeGovernancePolicy ? { homeGovernancePolicy: input.homeGovernancePolicy } : {}),
    });
    const connectionsByTeam = await listTeamIdentityConnectionsForTeamsInTx(tx, {
        teamIds: [...teamPresentations.keys()],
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
    const accountAuthenticationFactsWithout = (excludedProviderId: string | null) =>
        buildAccountLoginViabilityFactsAfterProviderRemoval(accountFactSource, {
            env: input.env,
            excludedProviderId,
            // Team policy asks whether the retained identity can establish future evidence.
            // Upstream eligibility may recover without creating a new identity lifetime.
            identityEligibility: "identity_presence",
        });
    const currentAuthenticationMethodIds = effectiveDecisions === null
        ? null
        : new Set(resolveAvailableAccountAuthenticationMethodIdsForDecisions(
            effectiveDecisions,
            accountAuthenticationFactsWithout(null),
        ));
    const teamContexts = memberships.map(({ team }) => ({
        team,
        connections: connectionsByTeam.get(team.id) ?? [],
    }));
    const usableConnectionIdsWithout = (
        connections: (typeof teamContexts)[number]["connections"],
        excludedProviderId: string | null,
    ) => connections
        .filter((connection) => allIdentities.some(({ provider }) =>
            provider !== excludedProviderId && provider === connection.providerInstanceId))
        .map((connection) => connection.id);
    // Capture every active Team's DB-backed policy facts in one O(1) batched set read
    // across all restricted Teams instead of O(teams) or O(identities x teams) queries.
    const capturedTeamPolicies = currentAuthenticationMethodIds === null
        ? null
        : await captureTeamAuthenticationPolicyFactsBatchInTx(tx, {
            env: input.env,
            teams: teamContexts.map(({ team }) => ({
                teamId: team.id,
                policy: team.authenticationPolicy,
            })),
            homeAvailability,
            preloadedInstances: managed,
            ...(input.homeGovernancePolicy ? { homeGovernancePolicy: input.homeGovernancePolicy } : {}),
        });
    const currentTeamPolicies = capturedTeamPolicies === null || currentAuthenticationMethodIds === null
        ? null
        : capturedTeamPolicies.map((captured, index) =>
            evaluateCapturedTeamAuthenticationPolicy(captured, {
                usableHomeMethodIds: [...currentAuthenticationMethodIds],
                usableTeamConnectionIds: usableConnectionIdsWithout(teamContexts[index]!.connections, null),
            }));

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
        let teamPolicyUnreadable = false;
        const postRemovalAuthenticationMethodIds = effectiveDecisions === null
            ? null
            : new Set(resolveAvailableAccountAuthenticationMethodIdsForDecisions(
                effectiveDecisions,
                accountAuthenticationFactsWithout(identity.provider),
            ));
        const requiredByTeams = teamContexts.flatMap(({ team, connections }, index) => {
            const current = currentTeamPolicies?.[index]?.resolution;
            const captured = capturedTeamPolicies?.[index];
            if (!current || !captured || postRemovalAuthenticationMethodIds === null) return [];
            const afterRemoval = evaluateCapturedTeamAuthenticationPolicy(captured, {
                usableHomeMethodIds: [...postRemovalAuthenticationMethodIds],
                usableTeamConnectionIds: usableConnectionIdsWithout(connections, identity.provider),
            }).resolution;
            if (current.status === "unavailable" || afterRemoval.status === "unavailable") {
                teamPolicyUnreadable = true;
                return [];
            }
            if (current.status !== "restricted" || afterRemoval.status !== "restricted") return [];
            const currentlyUsable = current.choices.some((choice) => choice.availability === "usable");
            const usableAfterRemoval = afterRemoval.choices.some((choice) => choice.availability === "usable");
            const presentation = teamPresentations.get(team.id);
            return currentlyUsable && !usableAfterRemoval && presentation ? [presentation] : [];
        });
        const suspendedIn = suspendedTeams.filter(team => connectionsByTeam.get(team.id)
            ?.some(connection => connection.providerInstanceId === identity.provider))
            .map(team => ({ id: team.id, name: team.name }));
        const uniqueRequiredTeams = [...new Map([...requiredByTeams, ...suspendedIn].map((team) => [team.id, team])).values()]
            .sort((left, right) => left.id.localeCompare(right.id));

        const currentProvidesLogin = effectiveDecisions?.some((decision) =>
            normalizeProviderId(decision.id) === authMethodId
            && decision.actions.some((action) => action.id === "login" && action.enabled)) === true
            && identity.eligibilityStatus !== "ineligible";
        let disconnectReason: LinkedIdentityManagementV1["disconnectReason"] = null;
        if (managementUnreadable || teamPolicyUnreadable || homeAvailability.loginDecisions === null) {
            disconnectReason = "management_unavailable";
        } else if (uniqueRequiredTeams.length > 0) {
            disconnectReason = "required_by_team";
        } else if (currentProvidesLogin) {
            const verdict = checkAccountRetainsLoginRouteForDecisions(homeAvailability.loginDecisions, {
                encryptionMode: account.encryptionMode === "plain" ? "plain" : "e2ee",
                accountActive: account.status === "active",
                hasPasswordCredential,
                hasNativeEmailIdentity: allIdentities.some(({ provider }) =>
                    provider !== identity.provider
                    && authMethodIdByIdentityProvider.get(provider) === "email_password"),
                providerIdentities: allIdentities
                    .filter(({ provider }) =>
                        provider !== identity.provider
                        && authMethodIdByIdentityProvider.get(provider) !== "email_password")
                    .map(({ provider, eligibilityStatus }) => ({
                        providerId: authMethodIdByIdentityProvider.get(provider) ?? provider,
                        blocked: eligibilityStatus === "ineligible",
                    })),
                hasKeyChallengeCapableCredential: account.publicKey !== null,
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
            requiredByTeams: uniqueRequiredTeams,
            canDisconnect: disconnectReason === null,
            disconnectReason,
            canPublishProfile: publicationReason === null,
            publishProfileReason: publicationReason,
        };
    });
}
