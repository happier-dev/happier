import type { Tx } from "@/storage/inTx";
import { TeamMembershipStatus } from "@/storage/enums.generated";
import { getDbProviderFromEnv, prismaRuntime } from "@/storage/prisma";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { readTransactionDatabaseTime } from "@/storage/transactionDatabaseTime";

import { activeTeamInvitationWhere } from "./invitations/invitationLifecycle";
import type { TeamSummaryCountFacts } from "./projections";

type TeamSummaryCountsRow = Readonly<{
    teamId: string;
    members: number | bigint;
    suspendedMembers: number | bigint;
    groups: number | bigint;
    archivedGroups: number | bigint;
    waitingInvitations: number | bigint;
}>;

/**
 * The Team Overview counts for a page of Teams.
 *
 * PostgreSQL computes all three grouped aggregates plus the database clock
 * comparison in one statement without grouping by raw `archivedAt` timestamps.
 * SQLite and MySQL keep the same exact predicates while avoiding the
 * per-archived-group `GROUP BY archivedAt` row explosion.
 */
export async function readTeamSummaryCountsInTx(
    tx: Tx,
    teamIds: readonly string[],
): Promise<ReadonlyMap<string, TeamSummaryCountFacts>> {
    const counts = new Map<string, TeamSummaryCountFacts>();
    if (teamIds.length === 0) return counts;
    const ids = [...new Set(teamIds)];
    const provider = getDbProviderFromEnv(process.env, "postgres");

    if (provider === "postgres") {
        const rows = await tx.$queryRaw<TeamSummaryCountsRow[]>(prismaRuntime.sql`
            WITH target_teams("teamId") AS (
                SELECT unnest(${ids}::text[])
            )
            SELECT
                t."teamId" AS "teamId",
                COALESCE(m.members, 0)::int AS "members",
                COALESCE(m."suspendedMembers", 0)::int AS "suspendedMembers",
                COALESCE(g.groups, 0)::int AS "groups",
                COALESCE(g."archivedGroups", 0)::int AS "archivedGroups",
                COALESCE(i."waitingInvitations", 0)::int AS "waitingInvitations"
            FROM target_teams t
            LEFT JOIN (
                SELECT
                    "teamId",
                    COUNT(*) AS members,
                    COUNT(*) FILTER (WHERE "status" = ${TeamMembershipStatus.suspended}) AS "suspendedMembers"
                FROM "TeamMembership"
                WHERE "teamId" = ANY(${ids}::text[])
                GROUP BY "teamId"
            ) m ON m."teamId" = t."teamId"
            LEFT JOIN (
                SELECT
                    "teamId",
                    COUNT(*) FILTER (WHERE "archivedAt" IS NULL) AS groups,
                    COUNT(*) FILTER (WHERE "archivedAt" IS NOT NULL) AS "archivedGroups"
                FROM "TeamGroup"
                WHERE "teamId" = ANY(${ids}::text[])
                GROUP BY "teamId"
            ) g ON g."teamId" = t."teamId"
            LEFT JOIN (
                SELECT
                    "teamId",
                    COUNT(*) AS "waitingInvitations"
                FROM "TeamInvitation"
                WHERE "teamId" = ANY(${ids}::text[])
                  AND "acceptedAt" IS NULL
                  AND "revokedAt" IS NULL
                  AND "expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
                GROUP BY "teamId"
            ) i ON i."teamId" = t."teamId"
        `);
        for (const row of rows) {
            counts.set(row.teamId, Object.freeze({
                members: Number(row.members),
                suspendedMembers: Number(row.suspendedMembers),
                groups: Number(row.groups),
                archivedGroups: Number(row.archivedGroups),
                waitingInvitations: Number(row.waitingInvitations),
            }));
        }
        return counts;
    }

    const now = await readTransactionDatabaseTime(tx);
    const quote = provider === "mysql" ? "`" : '"';
    const id = (name: string) => prismaRuntime.raw(`${quote}${name}${quote}`);
    const [memberships, groups, invitations] = await Promise.all([
        (async () => {
            const rows: Array<{ teamId: string; status: string; _count: { _all: number } }> = [];
            for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 2 })) {
                rows.push(...await tx.teamMembership.groupBy({
                    by: ["teamId", "status"],
                    where: { teamId: { in: [...chunk] } },
                    _count: { _all: true },
                }));
            }
            return rows;
        })(),
        (async () => {
            const rows: Array<{ teamId: string; activeGroups: number | bigint; archivedGroups: number | bigint }> = [];
            for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 2 })) {
                rows.push(...await tx.$queryRaw<Array<{ teamId: string; activeGroups: number | bigint; archivedGroups: number | bigint }>>(prismaRuntime.sql`
                    SELECT
                        ${id("teamId")} AS ${id("teamId")},
                        SUM(CASE WHEN ${id("archivedAt")} IS NULL THEN 1 ELSE 0 END) AS ${id("activeGroups")},
                        SUM(CASE WHEN ${id("archivedAt")} IS NOT NULL THEN 1 ELSE 0 END) AS ${id("archivedGroups")}
                    FROM ${id("TeamGroup")}
                    WHERE ${id("teamId")} IN (${prismaRuntime.join([...chunk])})
                    GROUP BY ${id("teamId")}
                `));
            }
            return rows;
        })(),
        (async () => {
            const rows: Array<{ teamId: string; _count: { _all: number } }> = [];
            for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 4 })) {
                rows.push(...await tx.teamInvitation.groupBy({
                    by: ["teamId"],
                    where: { teamId: { in: [...chunk] }, ...activeTeamInvitationWhere(now) },
                    _count: { _all: true },
                }));
            }
            return rows;
        })(),
    ]);
    const mutable = new Map(ids.map((teamId) => [teamId, { members: 0, suspendedMembers: 0, groups: 0, archivedGroups: 0, waitingInvitations: 0 }]));
    for (const row of memberships) {
        const entry = mutable.get(row.teamId);
        if (!entry) continue;
        entry.members += row._count._all;
        if (row.status === TeamMembershipStatus.suspended) entry.suspendedMembers += row._count._all;
    }
    for (const row of groups) {
        const entry = mutable.get(row.teamId);
        if (!entry) continue;
        entry.groups = Number(row.activeGroups);
        entry.archivedGroups = Number(row.archivedGroups);
    }
    for (const row of invitations) {
        const entry = mutable.get(row.teamId);
        if (entry) entry.waitingInvitations = row._count._all;
    }
    for (const [teamId, entry] of mutable) counts.set(teamId, Object.freeze(entry));
    return counts;
}
