import { buildTeamCredentialUsageChangedEphemeral, eventRouter } from "@/app/events/eventRouter";
import { readHomeGovernanceChangeAccountIdsInTx } from "@/app/home/governance/governanceChanges";
import { resolveTeamMembershipCapabilities, resolveTeamMembershipCredentialCapabilities } from "@/app/teams/memberships/capabilities";
import { TeamRole } from "@/storage/enums.generated";
import { afterTx, type Tx } from "@/storage/inTx";

/**
 * Whether a viewer reads a Team credential resource's whole usage, rather than
 * only their own. The resource usage query and the usage wake audience share
 * this one rule.
 */
export function readsWholeTeamCredentialUsage(input: Readonly<{
    viewerAccountId: string;
    custodianAccountId: string;
    manageCredentials: boolean;
}>): boolean {
    return input.viewerAccountId === input.custodianAccountId || input.manageCredentials;
}

/**
 * Wakes the mounted readers of one resource's usage after a new immutable usage
 * fact commits (L10/07 L10.07-C step 5).
 *
 * Personal share usage wakes only the custodian and exact Account grantees.
 * Team share usage wakes the actor, eligible Team credential managers and
 * custodians, and Home administrators who read aggregate usage.
 *
 * The wake is an ephemeral to app connections only. It carries only the
 * resource id and any Team id, persists nothing and allocates no cursor on the admission
 * path; every reader re-authorizes through the usage query, and a reader that was not
 * mounted reads current usage when it opens.
 */
export async function publishTeamCredentialUsageChangedInTx(
    tx: Tx,
    input: Readonly<{ resourceId: string; actorAccountId: string }>,
): Promise<void> {
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: {
            teamId: true,
            custodianAccountId: true,
            team: {
                select: {
                    archivedAt: true,
                    memberships: {
                        where: { OR: [
                            { role: { in: [TeamRole.owner, TeamRole.admin] } },
                            { account: { custodiedTeamCredentialResources: { some: { id: input.resourceId } } } },
                        ] },
                        select: { accountId: true, role: true, status: true, account: { select: { status: true } } },
                    },
                },
            },
        },
    });
    if (!resource) return;
    const { team, teamId, custodianAccountId } = resource;
    const audience = new Set<string>(teamId === null ? [custodianAccountId] : [input.actorAccountId]);
    if (teamId === null) {
        const accountGrants = await tx.teamCredentialAccountGrant.findMany({
            where: { resourceId: input.resourceId },
            select: { accountId: true },
        });
        for (const grant of accountGrants) audience.add(grant.accountId);
    } else if (team) {
        for (const membership of team.memberships) {
            const facts = {
                role: membership.role,
                membershipStatus: membership.status,
                accountStatus: membership.account.status,
                teamArchivedAt: team.archivedAt,
            };
            const { manageCredentials } = resolveTeamMembershipCredentialCapabilities(facts);
            if (resolveTeamMembershipCapabilities(facts).viewTeam && readsWholeTeamCredentialUsage({
                viewerAccountId: membership.accountId,
                custodianAccountId,
                manageCredentials,
            })) {
                audience.add(membership.accountId);
            }
        }
        for (const accountId of await readHomeGovernanceChangeAccountIdsInTx(tx)) audience.add(accountId);
    }
    const payload = buildTeamCredentialUsageChangedEphemeral(input.resourceId, resource.teamId);
    afterTx(tx, () => {
        for (const accountId of audience) {
            eventRouter.emitEphemeral({ userId: accountId, payload, recipientFilter: { type: "user-scoped-only" } });
        }
    });
}
