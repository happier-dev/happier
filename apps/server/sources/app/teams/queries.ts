import { readScopedTeamProjectSourcePresenceInTx } from '@/app/projects/sources/projectSourceQuery';
import { normalizeTeamNameV1, NO_TEAM_CAPABILITIES_V1 } from '@happier-dev/protocol/teams';
import { TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1, decodeTeamDirectoryCursorV1, encodeTeamDirectoryCursorV1, teamDirectoryQueryKeyV1, type TeamsListInputV1, type TeamsPageV1 } from '@happier-dev/protocol/teams/projections';

import { readHomeGovernanceAccountInTx, resolveHomeGovernanceAuthority } from "@/app/home/governance/homeCapabilities";
import { readHomeGovernancePolicyInTx } from "@/app/home/governance/governancePolicy";
import type { Tx } from "@/storage/inTx";
import { storageSql } from "@/storage/storageSql";
import { SQLITE_UNICODE_LOWER_FUNCTION } from "@/storage/sqliteDriverAdapter";
import { AccountStatus, TeamMembershipStatus, TeamRole } from "@/storage/enums.generated";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import {
    composeTeamActorContext,
    qualifyTeamProjectionReadAuthenticationsInTx,
    type TeamActorContext,
    type TeamOperationAuthenticationContext,
} from "./actorContext";
import { resolveTeamCapabilitiesV1 } from "./capabilities";
import { isEffectiveTeamMembership } from "./memberships/effectiveMembership";
import { TEAM_PROJECTION_SELECT, projectTeamSummaryV1 } from "./projections";
import { readTeamSummaryCountsInTx } from "./teamSummaryCounts";
import { toTeamViewer } from "./viewer";
import { resolveEffectiveTeamGroupIdsForAccountInTeamsInTx } from "./groups/effectiveGroupMembership";

/**
 * The Home-local Team directory.
 *
 * Visibility and archive predicates are applied by the query itself, before the
 * cursor narrows it. That ordering is what makes the opaque cursor a position
 * rather than an authority: a forged or replayed cursor can only move within a
 * result set the viewer was already entitled to.
 */

/**
 * The directory refuses the whole read only for facts about the reader: a
 * forged cursor, an inactive Account, or an administrative scope they do not
 * hold. A Team's own authentication policy is a per-row fact and is projected
 * on the row instead, so it can no longer fail the page.
 */
export type TeamDirectoryError =
    | "invalid_team_cursor"
    | "team_forbidden";

export type TeamDirectoryResult =
    | Readonly<{ ok: true; page: TeamsPageV1 }>
    | Readonly<{ ok: false; error: TeamDirectoryError }>;

/**
 * Commit-time Team grantability for content-sharing consumers. This is the
 * narrow single-subject form of the member directory: only an effective
 * membership — decided by the canonical `isEffectiveTeamMembership` predicate,
 * never restated here — is grantable. Home administration is intentionally not
 * a substitute for membership.
 */
export async function resolveGrantableTeamForActorInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; teamId: string }>,
): Promise<Readonly<{ teamId: string }> | null> {
    const teams = await resolveGrantableTeamsForActorInTx(tx, { actorAccountId: input.actorAccountId, teamIds: [input.teamId] });
    return teams.has(input.teamId) ? { teamId: input.teamId } : null;
}

/** The same structural grantability decision for explicitly selected Teams. */
export async function resolveGrantableTeamsForActorInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        teamIds: readonly string[];
        /** Already admitted in this operation's exact transaction; never retain across requests. */
        actorContexts?: ReadonlyMap<string, TeamActorContext>;
    }>,
): Promise<ReadonlySet<string>> {
    const grantableTeamIds = new Set<string>();
    const teamIds = [...new Set(input.teamIds)].filter(teamId => {
        const context = input.actorContexts?.get(teamId);
        if (!context || context.actorAccountId !== input.actorAccountId || context.team.id !== teamId) return true;
        if (context.membership && isEffectiveTeamMembership({
            accountStatus: context.accountStatus,
            membershipStatus: context.membership.status,
            teamArchivedAt: context.team.archivedAt,
        })) grantableTeamIds.add(teamId);
        return false;
    });
    if (teamIds.length === 0) return grantableTeamIds;
    const memberships = [];
    for (const ids of portableQueryChunks({ values: teamIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        memberships.push(...await tx.teamMembership.findMany({
            where: { accountId: input.actorAccountId, teamId: { in: [...ids] } },
            select: {
                status: true,
                account: { select: { status: true } },
                team: { select: { id: true, archivedAt: true } },
            },
        }));
    }
    for (const membership of memberships) {
        if (isEffectiveTeamMembership({
            accountStatus: membership.account.status,
            membershipStatus: membership.status,
            teamArchivedAt: membership.team.archivedAt,
        })) grantableTeamIds.add(membership.team.id);
    }
    return grantableTeamIds;
}

/** Find the bounded window on the same archive, membership and keyset as Browse. */
async function selectTeamDirectoryNameMatches(tx: Tx, input: Readonly<{
    archived: boolean;
    memberAccountId: string | null;
    after: Readonly<{ name: string; id: string }> | null;
    query: string;
    limit: number;
}>): Promise<string[]> {
    const { sql, identifier, dialect } = storageSql();
    const id = identifier("id");
    const name = identifier("name");
    // SQLite's built-in LOWER only folds ASCII. Use the same Unicode lowercase
    // conversion as the client fallback through the runtime's SQLite binding.
    const lower = sql.raw(dialect === "sqlite" ? SQLITE_UNICODE_LOWER_FUNCTION : "LOWER");
    // Both sides fold through the database function: the stored name and the bound pattern.
    const pattern = `%${input.query.replace(/[!%_]/g, character => `!${character}`)}%`;
    const filters = [
        input.archived ? sql.sql`t.${identifier("archivedAt")} IS NOT NULL` : sql.sql`t.${identifier("archivedAt")} IS NULL`,
        sql.sql`${lower}(t.${name}) LIKE ${lower}(${pattern}) ESCAPE '!'`,
    ];
    const from = input.memberAccountId === null
        ? sql.sql`${identifier("Team")} t`
        // Drive member search from TeamMembership(accountId) (1:1 via @@unique([teamId, accountId]))
        // so SQLite (CROSS JOIN) and PostgreSQL/MySQL (INNER JOIN) visit only the actor's Teams
        // instead of scanning every Team row in the Home via Team(name, id).
        : dialect === "sqlite"
            ? sql.sql`${identifier("TeamMembership")} m CROSS JOIN ${identifier("Team")} t ON t.${id} = m.${identifier("teamId")}`
            : sql.sql`${identifier("TeamMembership")} m INNER JOIN ${identifier("Team")} t ON t.${id} = m.${identifier("teamId")}`;
    if (input.memberAccountId !== null) {
        filters.unshift(sql.sql`m.${identifier("accountId")} = ${input.memberAccountId}`);
    }
    const after = input.after;
    if (after) {
        filters.push(sql.sql`(t.${name} > ${after.name} OR (t.${name} = ${after.name} AND t.${id} > ${after.id}))`);
    }
    const rows = await tx.$queryRaw<{ id: string }[]>(sql.sql`
        SELECT t.${id} FROM ${from}
        WHERE ${sql.join(filters, " AND ")}
        ORDER BY t.${name} ASC, t.${id} ASC LIMIT ${input.limit + 1}
    `);
    return rows.map(({ id }) => id);
}

export async function listTeamsForActorInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        authentication?: TeamOperationAuthenticationContext;
    } & TeamsListInputV1>,
): Promise<TeamDirectoryResult> {
    const account = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
    if (!account || account.status !== AccountStatus.active) return { ok: false, error: "team_forbidden" };
    const authority = resolveHomeGovernanceAuthority(account);

    // The administrative scope is an explicit request, not an implicit widening
    // of the member directory: an administrator's ordinary Teams list still shows
    // the Teams they actually belong to.
    if (input.scope === "administered" && !authority.manageAllTeams) {
        return { ok: false, error: "team_forbidden" };
    }

    const queryKey = teamDirectoryQueryKeyV1(input);
    let after: Readonly<{ name: string; id: string }> | null = null;
    if (input.cursor !== undefined && input.cursor !== null) {
        const decoded = decodeTeamDirectoryCursorV1(input.cursor, queryKey);
        if (decoded.status !== "ok") return { ok: false, error: "invalid_team_cursor" };
        after = decoded.cursor;
    }

    const limit = input.limit ?? TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1;
    const query = normalizeTeamNameV1(input.query ?? "");
    const archived = input.archived === "archived";
    const memberAccountId = input.scope === "member" ? input.actorAccountId : null;
    const matchedIds = query ? await selectTeamDirectoryNameMatches(tx, { archived, memberAccountId, after, query, limit }) : null;
    if (matchedIds?.length === 0) return { ok: true, page: { items: [], nextCursor: null } };
    const rows = await tx.team.findMany({
        where: matchedIds ? { id: { in: matchedIds } } : {
            archivedAt: archived ? { not: null } : null,
            ...(memberAccountId === null ? {} : { memberships: { some: { accountId: memberAccountId } } }),
            ...(after === null ? {} : { OR: [
                { name: { gt: after.name } },
                { name: after.name, id: { gt: after.id } },
            ] }),
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: limit + 1,
        select: {
            ...TEAM_PROJECTION_SELECT,
            memberships: {
                where: { accountId: input.actorAccountId },
                select: { id: true, role: true, status: true, createdAt: true,
                    provisionedIdentity: { select: { id: true } },
                    identityConnectionManagement: { select: { teamMembershipId: true } } },
            },
        },
    });

    const page = rows.slice(0, limit);
    if (page.length === 0) {
        return { ok: true, page: { items: [], nextCursor: null } };
    }
    // One active-owner count per Team supplies both ownerless recovery and the
    // shared leave decision, without a separate query for each directory row.
    const activeOwnerCounts = new Map((await tx.teamMembership.groupBy({
        where: {
            teamId: { in: page.map((row) => row.id) },
            role: TeamRole.owner,
            status: TeamMembershipStatus.active,
            account: { status: AccountStatus.active },
        },
        by: ["teamId"],
        _count: { _all: true },
    })).map((row) => [row.teamId, row._count._all]));

    const contexts = page.map((row) => {
        const membership = row.memberships[0] ?? null;
        return composeTeamActorContext({
            team: row,
            actorAccountId: input.actorAccountId,
            accountStatus: account.status,
            membership: membership
                ? { id: membership.id, role: membership.role, status: membership.status,
                    joinedAt: membership.createdAt.getTime(),
                    managedExternally: membership.provisionedIdentity !== null || membership.identityConnectionManagement !== null }
                : null,
            homeAuthority: authority,
            ownerRequired: (activeOwnerCounts.get(row.id) ?? 0) === 0,
            activeOwnerCount: activeOwnerCounts.get(row.id) ?? 0,
        });
    });
    // Either directory scope can include membership-derived authority. Qualify
    // that arm in one batch while preserving independent Home administration.
    // Suspension withdraws Team reads but preserves native self-leave.
    const visibleContexts = contexts.filter(context => toTeamViewer(context) !== null);
    const items: TeamsPageV1["items"] = [];
    if (visibleContexts.length > 0) {
        const qualifications = await qualifyTeamProjectionReadAuthenticationsInTx(tx, { contexts: visibleContexts, ...input.authentication });
        const counts = await readTeamSummaryCountsInTx(tx, visibleContexts.map(context => context.team.id));
        const sources = await readScopedTeamProjectSourcePresenceInTx(tx, {
            actorAccountId: input.actorAccountId, authentication: input.authentication, admittedTeamActors: visibleContexts,
        });
        const homePolicy = await readHomeGovernancePolicyInTx(tx);
        const homeDefaults = homePolicy.sessionDefaults ?? null;
        const managedDefaultsGroupIds = await resolveEffectiveTeamGroupIdsForAccountInTeamsInTx(tx, {
            accountId: input.actorAccountId,
            teamIds: visibleContexts.filter(context => context.team.managedDefaults != null
                && context.teamCapabilities.viewTeam && qualifications.get(context.team.id)?.ok).map(context => context.team.id),
        });

        for (const context of visibleContexts) {
            // Qualification is per Team because the authentication policy is per
            // Team. A Team whose accepted method this credential does not satisfy
            // keeps its row and loses its Team-derived capabilities; it must not
            // take down the Teams the viewer does satisfy, nor the keyset position
            // of the page they share. A row missing from the batch answer is
            // unqualified for the same reason it always was.
            //
            // Home authority is not Team-derived and is therefore not qualified,
            // so the withheld row is recomposed by the same capability owner with
            // the membership removed rather than re-decided here.
            const authenticationQualification = qualifications.get(context.team.id)
                ?? { ok: false as const, error: "team_authentication_unavailable" as const };
            const qualified = authenticationQualification.ok;
            const summary = projectTeamSummaryV1({
                counts: counts.get(context.team.id)!,
                managedDefaultsGroupIds: managedDefaultsGroupIds.get(context.team.id) ?? [],
                teamCapabilities: qualified ? context.teamCapabilities : NO_TEAM_CAPABILITIES_V1,
                team: context.team,
                viewerRole: context.membership?.role ?? null,
                viewerJoinedAt: context.membership?.joinedAt ?? null,
                hasSetup: sources.get(context.team.id) ?? null,
                capabilities: qualified
                    ? context.capabilities
                    : resolveTeamCapabilitiesV1({
                        accountStatus: context.accountStatus,
                        homeAuthority: context.homeAuthority,
                        membership: null,
                        teamArchivedAt: context.team.archivedAt,
                        ownerRequired: context.ownerRequired,
                    }),
                ownerRequired: context.ownerRequired,
                homeAuthority: context.homeAuthority,
                homeDefaults,
            });
            items.push({ ...summary, authenticationQualification });
        }
    }

    // Advance over scanned rows, including withheld summaries, so pagination
    // cannot revisit a suspended source-managed lifetime indefinitely.
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last
        ? encodeTeamDirectoryCursorV1({ queryKey, name: last.name, id: last.id })
        : null;

    return { ok: true, page: { items, nextCursor } };
}
