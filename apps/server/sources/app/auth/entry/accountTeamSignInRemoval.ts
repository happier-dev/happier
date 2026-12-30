import {
    buildAccountLoginViabilityFactsAfterProviderRemoval,
    resolveAvailableAccountAuthenticationMethodIdsForDecisions,
    type AccountLoginViabilitySourceFacts,
} from "@/app/auth/methods/effectiveAccountLoginMethods";
import type { HomeAuthenticationAvailabilityCapture, HomeLoginDecisions } from "@/app/auth/methods/effectiveHomeAuthMethods";
import type { IdentityProviderInstanceReadResult } from "@/app/auth/providers/managed/identityProviderInstanceLifecycle";
import { listTeamIdentityConnectionsForTeamsInTx } from "@/app/teams/identity/teamIdentityConnectionLifecycle";
import type { Tx } from "@/storage/inTx";

import {
    captureTeamAuthenticationPolicyFactsBatchInTx,
    evaluateCapturedTeamAuthenticationPolicy,
} from "./resolveTeamAuthenticationPolicy";

/** Captures the Team proof a person would give up by removing one of their sign-in methods. */
export async function captureAccountTeamSignInRemovalInTx(tx: Tx, input: Readonly<{
    accountId: string;
    account: AccountLoginViabilitySourceFacts;
    env: NodeJS.ProcessEnv;
    homeAvailability: HomeAuthenticationAvailabilityCapture & { loginDecisions: HomeLoginDecisions | null };
    preloadedInstances?: ReadonlyMap<string, IdentityProviderInstanceReadResult>;
}>) {
    const memberships = await tx.teamMembership.findMany({
        where: { accountId: input.accountId },
        select: {
            status: true,
            team: { select: { id: true, name: true, authenticationPolicy: true, admissionMode: true } },
        },
        orderBy: { teamId: "asc" },
    });
    const activeTeams = memberships.filter(({ status }) => status === "active").map(({ team }) => team);
    // Releasing a suspended JIT member's Team connection would let the same person rejoin.
    const suspendedTeams = memberships
        .filter(({ status, team }) => status === "suspended" && team.admissionMode === "jit")
        .map(({ team }) => team);
    const teamPresentations = new Map(
        [...activeTeams, ...suspendedTeams].map(({ id, name }) => [id, { id, name }]),
    );
    const providerIds = new Set(input.account.identities.map(({ provider }) => provider.trim().toLowerCase()));
    const connectionsByTeam = await listTeamIdentityConnectionsForTeamsInTx(tx, { teamIds: [...teamPresentations.keys()] });
    const linkedConnections = (teamId: string) => (connectionsByTeam.get(teamId) ?? [])
        .filter(({ providerInstanceId }) => providerIds.has(providerInstanceId));
    const teams = activeTeams.map(team => ({
        teamId: team.id,
        policy: team.authenticationPolicy,
        connections: linkedConnections(team.id),
    }));

    const { effectiveHome, loginDecisions } = input.homeAvailability;
    const views = effectiveHome.status === "ready" && loginDecisions !== null
        ? [
            input.homeAvailability,
            ...(loginDecisions.afterRestart === null ? [] : [{
                ...input.homeAvailability,
                effectiveHome: { ...effectiveHome, decisions: loginDecisions.afterRestart },
            }]),
        ]
        : [];
    const accountFactsWithout = (excludedProviderId: string | null) =>
        buildAccountLoginViabilityFactsAfterProviderRemoval(input.account, {
            env: input.env,
            excludedProviderId,
            // An enrolled identity may establish Team evidence again when upstream eligibility recovers.
            identityEligibility: "identity_presence",
        });
    const currentAccountFacts = accountFactsWithout(null);
    const captures: Array<Readonly<{
        decisions: HomeLoginDecisions["running"];
        policies: ReadonlyArray<Readonly<{
            team: (typeof teams)[number];
            policy: Awaited<ReturnType<typeof captureTeamAuthenticationPolicyFactsBatchInTx>>[number];
            before: ReturnType<typeof evaluateCapturedTeamAuthenticationPolicy>["resolution"];
        }>>;
    }>> = [];
    // Each Home view reads policy facts in batched sets. No reads run while evaluating a removal.
    for (const homeAvailability of views) {
        if (homeAvailability.effectiveHome.status !== "ready") continue;
        const { decisions } = homeAvailability.effectiveHome;
        const captured = await captureTeamAuthenticationPolicyFactsBatchInTx(tx, {
            env: input.env,
            teams,
            homeAvailability,
            ...(input.preloadedInstances ? { preloadedInstances: input.preloadedInstances } : {}),
        });
        const usableHomeMethodIds = resolveAvailableAccountAuthenticationMethodIdsForDecisions(decisions, currentAccountFacts);
        captures.push({
            decisions,
            policies: captured.map((policy, index) => {
                const team = teams[index]!;
                return {
                    team,
                    policy,
                    before: evaluateCapturedTeamAuthenticationPolicy(policy, {
                        usableHomeMethodIds,
                        usableTeamConnectionIds: team.connections.map(({ id }) => id),
                    }).resolution,
                };
            }),
        });
    }

    return {
        teamPresentations,
        evaluateRemoval(excludedProviderId: string) {
            const required = new Set<string>();
            let unavailable = false;
            const retainedAccountFacts = accountFactsWithout(excludedProviderId);
            for (const { decisions, policies } of captures) {
                const usableHomeMethodIds = resolveAvailableAccountAuthenticationMethodIdsForDecisions(decisions, retainedAccountFacts);
                for (const { team, policy, before } of policies) {
                    const after = evaluateCapturedTeamAuthenticationPolicy(policy, {
                        usableHomeMethodIds,
                        usableTeamConnectionIds: team.connections
                            .filter(({ providerInstanceId }) => providerInstanceId !== excludedProviderId)
                            .map(({ id }) => id),
                    }).resolution;
                    if (before.status === "unavailable" || after.status === "unavailable") {
                        unavailable = true;
                    } else if (before.status === "restricted" && after.status === "restricted"
                        && before.choices.some(({ availability }) => availability === "usable")
                        && !after.choices.some(({ availability }) => availability === "usable")) {
                        required.add(team.teamId);
                    }
                }
            }
            for (const team of suspendedTeams) {
                if (connectionsByTeam.get(team.id)?.some(({ providerInstanceId }) => providerInstanceId === excludedProviderId)) {
                    required.add(team.id);
                }
            }
            return {
                requiredByTeams: [...required].sort((left, right) => left.localeCompare(right))
                    .map(id => teamPresentations.get(id)!),
                unavailable,
            };
        },
    };
}
