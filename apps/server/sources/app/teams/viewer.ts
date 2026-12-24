import type { TeamCapabilitiesV1 } from "@happier-dev/protocol/teams";

import type { Tx } from "@/storage/inTx";
import { AccountStatus, TeamMembershipStatus, type TeamRole } from "@/storage/enums.generated";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { resolveHomeGovernanceAuthority, type HomeGovernanceAccountFacts } from "@/app/home/governance/homeCapabilities";

import { composeTeamActorContext, countActiveTeamOwnersInTx, resolveTeamActorContextInTx, type TeamActorContext } from "./actorContext";
import { TEAM_PROJECTION_SELECT, type TeamRecord } from "./projections";

/**
 * One viewer's current relationship to one Team.
 *
 * This is the read-oriented view of the canonical Team actor context: the same
 * single lookup and the same capability decision, narrowed to what a route that
 * may serve Team summaries (including one that only says "suspended") needs. It carries
 * no denied context, because its whole contract is that an unreadable Team is indistinct
 * from an absent one.
 *
 * The summary of a suspended member does not confer `viewTeam`: every protected read and
 * mutation must still check its own capability.
 */
export type TeamViewer = Readonly<{
    team: TeamRecord;
    /** The viewer's own Team role, or `null` for a Home administrator who is not a member. */
    viewerRole: TeamRole | null;
    capabilities: TeamCapabilitiesV1;
    /** The Team condition the governance notice renders; see {@link TeamActorContext}. */
    ownerRequired: boolean;
}>;

/** They still find the Team, so that its page can say their access is paused. A directory withdraws it instead. */
function isSuspendedMember({ accountStatus, membership }: TeamActorContext): boolean {
    return accountStatus === AccountStatus.active
        && membership?.status === TeamMembershipStatus.suspended
        && !membership.managedExternally;
}

/**
 * Collapse a resolved actor context to a viewer.
 *
 * Absent and unreadable deliberately produce the same `null`. A caller that
 * could distinguish them would let anyone probe whether a Team ID exists on this
 * Home, which the error contract exists to prevent. This is the one place that
 * translation happens, so a service that needs the richer denied context —
 * distinguishing "archived" from "forbidden", or finding the Home administrator
 * who may perform owner recovery without being a member — simply consumes the
 * context directly instead of re-deriving the collapse.
 */
export function toTeamViewer(context: TeamActorContext | null): TeamViewer | null {
    if (!context || (!context.capabilities.viewTeam && !isSuspendedMember(context))) return null;
    return {
        team: context.team,
        viewerRole: context.membership?.role ?? null,
        capabilities: context.capabilities,
        ownerRequired: context.ownerRequired,
    };
}

/**
 * Resolves the viewer, or `null` when the Team does not exist or the viewer may
 * not see it.
 */
export async function resolveTeamViewerInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; actorAccountId: string }>,
): Promise<TeamViewer | null> {
    return toTeamViewer(await resolveTeamActorContextInTx(tx, input));
}

/**
 * Resolve which Accounts in a bounded recipient set can currently view one Team
 * (`viewTeam`), using the same canonical actor-context and viewer decision.
 */
export async function resolveTeamViewableAccountIdsInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; accountIds: readonly string[] }>,
): Promise<ReadonlySet<string>> {
    const accountIds = [...new Set(input.accountIds)];
    if (accountIds.length === 0) return new Set();
    const team = await tx.team.findUnique({
        where: { id: input.teamId },
        select: TEAM_PROJECTION_SELECT,
    });
    if (!team) return new Set();
    const accountsById = new Map<string, HomeGovernanceAccountFacts>();
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1 })) {
        const rows = await tx.account.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, homeRole: true, status: true },
        });
        for (const row of rows) {
            accountsById.set(row.id, { accountId: row.id, homeRole: row.homeRole, status: row.status });
        }
    }
    const membershipByAccountId = new Map<string, NonNullable<TeamActorContext["membership"]>>();
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const memberships = await tx.teamMembership.findMany({
            where: { teamId: team.id, accountId: { in: [...ids] } },
            select: {
                id: true, accountId: true, role: true, status: true, createdAt: true,
                provisionedIdentity: { select: { id: true } },
            },
        });
        for (const { accountId, createdAt, provisionedIdentity, ...membership } of memberships) {
            membershipByAccountId.set(accountId, {
                ...membership,
                joinedAt: createdAt.getTime(),
                managedExternally: provisionedIdentity !== null,
            });
        }
    }
    const activeOwnerCount = await countActiveTeamOwnersInTx(tx, { teamId: team.id });
    const viewable = new Set<string>();
    for (const accountId of accountIds) {
        const account = accountsById.get(accountId) ?? null;
        const context = composeTeamActorContext({
            team,
            actorAccountId: accountId,
            accountStatus: account?.status ?? AccountStatus.disabled,
            membership: membershipByAccountId.get(accountId) ?? null,
            homeAuthority: resolveHomeGovernanceAuthority(account),
            ownerRequired: activeOwnerCount === 0,
            activeOwnerCount,
        });
        if (toTeamViewer(context)?.capabilities.viewTeam) viewable.add(accountId);
    }
    return viewable;
}
