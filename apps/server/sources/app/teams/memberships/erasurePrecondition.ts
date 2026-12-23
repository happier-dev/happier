import type { Tx } from "@/storage/inTx";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { getDbProviderFromEnv, prismaRuntime } from "@/storage/prisma";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

/**
 * The one Team-ownership question Account erasure must ask.
 *
 * Erasure is not a Team mutation and must not become a second Team-membership
 * workflow: this child supplies the ownership decision, and the existing
 * erasure owner composes it before destructive blob work and at final deletion.
 */
export type TeamOwnershipErasureDecision =
    | Readonly<{ status: "ok"; soleOwnerTeams?: readonly Readonly<{ id: string; paidSeats: number }>[] }>
    | Readonly<{ status: "rejected"; code: "team_owner_transfer_required"; teamIds: readonly string[] }>;

/**
 * Evaluates the Team-ownership erasure precondition for a bounded Account set.
 * The People projection uses this batch form so a page does not issue one
 * ownership query family per row; the single-Account erasure guard below
 * delegates to the same result and therefore cannot drift from presentation.
 */
export async function readTeamOwnershipErasureDecisionsInTx(
    tx: Tx,
    input: Readonly<{ accountIds: readonly string[]; includeSoleOwnerTeams?: true }>,
): Promise<ReadonlyMap<string, TeamOwnershipErasureDecision>> {
    const accountIds = [...new Set(input.accountIds)];
    const allowed = (): TeamOwnershipErasureDecision => ({ status: "ok" });
    const decisions = new Map<string, TeamOwnershipErasureDecision>(
        accountIds.map((accountId): [string, TeamOwnershipErasureDecision] => [accountId, allowed()]),
    );
    if (accountIds.length === 0) return decisions;

    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    // Identifiers are fixed here; only the requested Account ids are bound data.
    const identifier = (name: string) => prismaRuntime.raw(dialect === "mysql" ? `\`${name}\`` : `"${name}"`);
    // Ownership survives retirement/suspension for erasure retries. The joined
    // members are only *other* current members, never the target's lifecycle.
    const blocksErasure = prismaRuntime.sql`ownedTeam.${identifier("archivedAt")} IS NULL
        AND COUNT(otherAccount.${identifier("id")}) > 0`;
    // The People projection needs only blocked identities. Erasure also asks
    // for the Teams losing their last owner so it can retire billing atomically.
    const soleOwnerships: Array<{ accountId: string; teamId: string; paidSeats: number; blocked: number | bigint }> = [];
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1 })) {
        soleOwnerships.push(...await tx.$queryRaw<Array<{ accountId: string; teamId: string; paidSeats: number; blocked: number | bigint }>>(prismaRuntime.sql`
            SELECT ownership.${identifier("accountId")} AS ${identifier("accountId")},
                ownership.${identifier("teamId")} AS ${identifier("teamId")},
                ownedTeam.${identifier("paidSeats")} AS ${identifier("paidSeats")},
                CASE WHEN ${blocksErasure} THEN 1 ELSE 0 END AS ${identifier("blocked")}
            FROM ${identifier("TeamMembership")} AS ownership
            JOIN ${identifier("Team")} AS ownedTeam ON ownedTeam.${identifier("id")} = ownership.${identifier("teamId")}
            LEFT JOIN ${identifier("TeamMembership")} AS otherMembership
                ON otherMembership.${identifier("teamId")} = ownership.${identifier("teamId")}
                AND otherMembership.${identifier("accountId")} <> ownership.${identifier("accountId")}
                AND otherMembership.${identifier("status")} = 'active'
            LEFT JOIN ${identifier("Account")} AS otherAccount
                ON otherAccount.${identifier("id")} = otherMembership.${identifier("accountId")}
                AND otherAccount.${identifier("status")} = 'active'
            WHERE ownership.${identifier("accountId")} IN (${prismaRuntime.join([...ids])})
                AND ownership.${identifier("role")} = 'owner'
            GROUP BY ownership.${identifier("accountId")}, ownership.${identifier("teamId")},
                ownedTeam.${identifier("paidSeats")}, ownedTeam.${identifier("archivedAt")}
            HAVING COUNT(CASE WHEN otherAccount.${identifier("id")} IS NOT NULL
                AND otherMembership.${identifier("role")} = 'owner' THEN 1 END) = 0
                ${input.includeSoleOwnerTeams ? prismaRuntime.empty : prismaRuntime.sql`AND (${blocksErasure})`}
        `));
    }
    const blockedByAccountId = new Map<string, string[]>();
    const endingByAccountId = new Map<string, { id: string; paidSeats: number }[]>();
    for (const { accountId, teamId, paidSeats, blocked } of soleOwnerships) {
        if (blocked) {
            const teams = blockedByAccountId.get(accountId) ?? [];
            teams.push(teamId);
            blockedByAccountId.set(accountId, teams);
        } else {
            const teams = endingByAccountId.get(accountId) ?? [];
            teams.push({ id: teamId, paidSeats });
            endingByAccountId.set(accountId, teams);
        }
    }

    for (const [accountId, soleOwnerTeams] of endingByAccountId) decisions.set(accountId, { status: "ok", soleOwnerTeams });
    for (const [accountId, teamIds] of blockedByAccountId) {
        decisions.set(accountId, {
            status: "rejected",
            code: "team_owner_transfer_required",
            teamIds,
        });
    }
    return decisions;
}

/**
 * May this Account be erased without stranding a Team it owns?
 *
 * The evaluation is per retained owner membership, and it is deliberately
 * insensitive to the target's own lifecycle state. An erasure retry arrives
 * with the Account already terminally Retired and its membership possibly
 * suspended; if the check read "is this an active owner" it would pass on the
 * retry and quietly finish an erasure the first attempt refused.
 *
 * With another structurally active owner present, removal is fine. Without one:
 *
 * - an archived Team may go ownerless — its rows are retained and its derived
 *   recovery state is exactly how it comes back;
 * - a Team with no other structurally active member may also go ownerless,
 *   because there is nobody left to strand;
 * - otherwise a live, staffed Team would lose its last owner, so erasure is
 *   refused and an explicit ownership transfer is required first.
 *
 * "Structurally active" means an active Account and an active membership.
 * Guests count as members here: a Team with a guest still has someone whose
 * access an ownerless Team would leave unadministered. Neither authentication
 * freshness nor envelope readiness is owner continuity, so neither appears.
 */
export async function assertTeamOwnershipAllowsAccountErasureInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; includeSoleOwnerTeams?: true }>,
): Promise<TeamOwnershipErasureDecision> {
    const decisions = await readTeamOwnershipErasureDecisionsInTx(tx, {
        accountIds: [input.accountId], includeSoleOwnerTeams: input.includeSoleOwnerTeams,
    });
    return decisions.get(input.accountId) ?? { status: "ok" };
}
