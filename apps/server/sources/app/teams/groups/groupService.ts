import { withTeamSessionAccessEffectsInTx } from "../memberships/sessionAccessEffects";
import { createHash } from "node:crypto";

import type { PrivateLabelStoredV1 } from "@happier-dev/protocol/crypto/privateLabelV1";

import type {
    TeamErrorCodeV1,
    TeamGroupMemberMutationResultV1,
    TeamGroupMemberV1,
    TeamGroupMembersPageV1,
    TeamGroupV1,
    TeamGroupsListBatchItemInputV1,
    TeamGroupsListBatchResultV1,
    TeamGroupsPageV1,
} from "@happier-dev/protocol/teams";
import {
    TEAM_GROUPS_PAGE_LIMIT_DEFAULT_V1,
    TEAM_GROUP_MEMBERS_PAGE_LIMIT_DEFAULT_V1,
    decodeTeamGroupMembersCursorV1,
    decodeTeamGroupsCursorV1,
    encodeTeamGroupMembersCursorV1,
    encodeTeamGroupsCursorV1,
    teamGroupMembersQueryKeyV1,
    teamGroupsQueryKeyV1,
    teamMemberGroupsQueryKeyV1,
} from "@happier-dev/protocol/teams";
import { resolveGrantableTeamGroupsForActorInTx } from "./grantableGroups";

import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql, storedDateTimestamp } from "@/storage/storageSql";
import { acquireTeamMutationAccountAdmissionInTx } from "../memberships/sessionAccessEffects";
import type { SessionHistoryAccess } from "@/storage/enums.generated";
import { readTransactionDatabaseTime } from "@/storage/transactionDatabaseTime";
import { defaultRepeatKeyExpiresAt, fetchRepeatKey, saveRepeatKey } from "@/storage/queue/repeatKey";
import {
    acquireTeamMutationLockInTx,
    qualifyTeamOperationAuthenticationInTx,
    qualifyTeamOperationAuthenticationsInTx,
    resolveTeamActorContextInTx,
    resolveTeamActorContextsInTx,
    type TeamActorContext,
    type TeamOperationAuthenticationContext,
} from "../actorContext";
import { publishTeamChangedInTx } from "../teamChanges";
import { applyTeamGroupContributionInTx } from "./groupContributions";
import { advanceBrokerJobRevisionsForGroupInTx } from '../credentials/brokerJobWithdrawal';
import { EFFECTIVE_TEAM_GROUP_MEMBERSHIP_WHERE } from "./effectiveGroupMembership";
import {
    projectTeamGroupMemberV1,
    projectTeamGroupV1,
    readTeamGroupBindingsInTx,
    readTeamGroupBindingsForPageInTx,
    TEAM_GROUP_MEMBERSHIP_ROW_SELECT,
    TEAM_GROUP_ROW_SELECT,
    resolveTeamGroupCapabilitiesV1,
    projectTeamGroupManagementV1,
    type TeamGroupRow,
} from "./project";
import { prepareTeamGroupLabelsForHumanWriteInTx } from "./privateLabels";

/**
 * The authorized flat-Group operations.
 *
 * A Group is a named targeting set inside exactly one Team, and this module is
 * its whole lifecycle: name, description, archive state, roster, and the native
 * half of the contribution union. There is no Group role,
 * no nesting, and no deny precedence, so every decision here is either "may this
 * actor manage Groups in this Team" or "does this Group currently exist".
 */

export type TeamGroupServiceError = Extract<TeamErrorCodeV1,
    | "team_not_found"
    | "team_forbidden"
    | "team_archived"
    | "team_authentication_required"
    | "team_authentication_unavailable"
    | "team_conflict"
    | "invalid_team_input"
    | "invalid_team_cursor"
    | "membership_not_found"
    | "group_not_found"
    | "group_archived"
    | "group_name_taken"
    | "managed_by_directory"
    | "not_team_member"
>;

export type TeamGroupServiceResult<T> =
    | Readonly<{ ok: true; value: T }>
    | Readonly<{ ok: false; error: TeamGroupServiceError }>;

type TeamViewerResult =
    | Readonly<{ ok: true; value: TeamActorContext }>
    | Readonly<{ ok: false; error: Extract<TeamGroupServiceError,
        "team_not_found" | "team_authentication_required" | "team_authentication_unavailable"> }>;

function denied<E extends TeamGroupServiceError>(error: E): Readonly<{ ok: false; error: E }> {
    return { ok: false, error };
}

function admitTeamViewerContext(
    context: TeamActorContext | null | undefined,
): TeamViewerResult {
    // The same read admission the roster uses: membership, or Home recovery of
    // an ownerless Team, which reaches Groups through the same overview.
    if (!context || !context.readsTeamForRecovery) return denied("team_not_found");
    return { ok: true, value: context };
}

function bypassesTeamViewerQualification(
    context: TeamActorContext,
    allowHomeRecovery?: boolean,
): boolean {
    return Boolean(allowHomeRecovery && context.ownerRequired && context.homeAuthority.manageAllTeams);
}

async function resolveTeamViewerContextInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; actorAccountId: string }>,
): Promise<TeamGroupServiceResult<TeamActorContext>> {
    return admitTeamViewerContext(await resolveTeamActorContextInTx(tx, input));
}

async function resolveTeamViewerContextsInTx(
    tx: Tx,
    input: Readonly<{ teamIds: readonly string[]; actorAccountId: string }>,
): Promise<Map<string, TeamViewerResult>> {
    const contexts = await resolveTeamActorContextsInTx(tx, input);
    const resolved = new Map<string, TeamViewerResult>();
    for (const teamId of input.teamIds) {
        if (!resolved.has(teamId)) {
            resolved.set(teamId, admitTeamViewerContext(contexts.get(teamId)));
        }
    }
    return resolved;
}

async function qualifyTeamViewerInTx(
    tx: Tx,
    input: Readonly<{
        context: TeamActorContext;
        authentication?: TeamOperationAuthenticationContext;
        allowHomeRecovery?: boolean;
    }>,
): Promise<TeamGroupServiceResult<TeamActorContext>> {
    if (bypassesTeamViewerQualification(input.context, input.allowHomeRecovery)) {
        return { ok: true, value: input.context };
    }
    const qualified = await qualifyTeamOperationAuthenticationInTx(tx, {
        context: input.context,
        ...input.authentication,
    });
    return qualified.ok
        ? { ok: true, value: input.context }
        : denied(qualified.error);
}

async function qualifyTeamViewersInTx(
    tx: Tx,
    input: Readonly<{
        contexts: readonly TeamActorContext[];
        authentication?: TeamOperationAuthenticationContext;
        allowHomeRecovery?: boolean;
    }>,
): Promise<Map<string, TeamViewerResult>> {
    const results = new Map<string, TeamViewerResult>();
    const toQualify: TeamActorContext[] = [];
    for (const context of input.contexts) {
        if (results.has(context.team.id)) continue;
        if (bypassesTeamViewerQualification(context, input.allowHomeRecovery)) {
            results.set(context.team.id, { ok: true, value: context });
        } else {
            toQualify.push(context);
        }
    }
    if (toQualify.length > 0) {
        const qualifications = await qualifyTeamOperationAuthenticationsInTx(tx, {
            contexts: toQualify,
            ...input.authentication,
        });
        for (const context of toQualify) {
            const qualified = qualifications.get(context.team.id);
            results.set(
                context.team.id,
                qualified?.ok
                    ? { ok: true, value: context }
                    : denied(qualified?.error ?? "team_authentication_unavailable"),
            );
        }
    }
    return results;
}

/**
 * A Group reached through a Team that does not own it reads as absent: a Group
 * id must not become a probe for another Team's structure.
 */
async function readGroupRowInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; groupId: string }>,
): Promise<TeamGroupRow | null> {
    const row = await tx.teamGroup.findUnique({
        where: { id: input.groupId },
        select: TEAM_GROUP_ROW_SELECT,
    });
    return row && row.teamId === input.teamId ? row : null;
}

/** Managed defaults use Group management, independently of directory-owned metadata. */
export async function authorizeTeamGroupDefaultsInTx(
    tx: Tx,
    input: Readonly<{ context: TeamActorContext; teamGroupId: string }>,
): Promise<"group_not_found" | "team_archived" | "team_forbidden" | "group_archived" | null> {
    const row = await readGroupRowInTx(tx, { teamId: input.context.team.id, groupId: input.teamGroupId });
    if (!row) return "group_not_found";
    if (input.context.team.archivedAt !== null) return "team_archived";
    if (!input.context.teamCapabilities.manageGroups) return "team_forbidden";
    if (row.archivedAt !== null) return "group_archived";
    const bindings = await readTeamGroupBindingsInTx(tx, { teamGroupId: row.id });
    const capabilities = resolveTeamGroupCapabilitiesV1({
        manageGroups: input.context.teamCapabilities.manageGroups,
        teamArchivedAt: input.context.team.archivedAt,
        group: row,
        management: projectTeamGroupManagementV1(bindings),
    });
    return capabilities.manageNativeMembers ? null : "team_forbidden";
}

/** Commit-time Group grantability through the canonical member Team directory. */
export async function resolveGrantableTeamGroupForActorInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; teamId: string; groupId: string }>,
): Promise<Readonly<{ teamId: string; groupId: string }> | null> {
    const groups = await resolveGrantableTeamGroupsForActorInTx(tx, {
        actorAccountId: input.actorAccountId, groups: [input],
    });
    const group = groups.get(input.groupId);
    return group?.teamId === input.teamId ? { teamId: group.teamId, groupId: group.groupId } : null;
}

async function projectGroupInTx(
    tx: Tx,
    input: Readonly<{ context: TeamActorContext; row: TeamGroupRow }>,
): Promise<TeamGroupV1> {
    const memberCount = await tx.teamGroupMembership.count({
        where: {
            teamGroupId: input.row.id,
            ...EFFECTIVE_TEAM_GROUP_MEMBERSHIP_WHERE,
        },
    });
    const bindings = await readTeamGroupBindingsInTx(tx, { teamGroupId: input.row.id });
    return projectTeamGroupV1({
        row: input.row,
        recipientAccountId: input.context.actorAccountId,
        memberCount,
        manageGroups: input.context.teamCapabilities.manageGroups,
        teamArchivedAt: input.context.team.archivedAt,
        bindings,
    });
}

async function readTeamGroupMemberCountsInTx(
    tx: Tx,
    groupIds: readonly string[],
): Promise<Map<string, number>> {
    const countByGroup = new Map<string, number>();
    const uniqueGroupIds = [...new Set(groupIds)];
    if (uniqueGroupIds.length === 0) return countByGroup;
    for (const chunk of portableQueryChunks({ values: uniqueGroupIds, bindingsPerValue: 1, fixedBindings: 50 })) {
        const counts = await tx.teamGroupMembership.groupBy({
            by: ["teamGroupId"],
            where: {
                teamGroupId: { in: [...chunk] },
                ...EFFECTIVE_TEAM_GROUP_MEMBERSHIP_WHERE,
            },
            _count: { _all: true },
        });
        for (const count of counts) {
            countByGroup.set(count.teamGroupId, count._count._all);
        }
    }
    return countByGroup;
}

async function readInitialTeamGroupPagesInTx(
    tx: Tx,
    input: Readonly<{
        teamIds: readonly string[];
        archived: "active" | "archived";
        maxTake: number;
    }>,
): Promise<Map<string, TeamGroupRow[]>> {
    const byTeam = new Map<string, TeamGroupRow[]>();
    const uniqueTeamIds = [...new Set(input.teamIds)];
    if (uniqueTeamIds.length === 0) return byTeam;
    const { sql, identifier: id } = storageSql();
    const archivedPredicate = input.archived === "archived"
        ? sql.sql`g.${id("archivedAt")} IS NOT NULL`
        : sql.sql`g.${id("archivedAt")} IS NULL`;
    for (const chunk of portableQueryChunks({ values: uniqueTeamIds, bindingsPerValue: 1, fixedBindings: 50 })) {
        const rows = await tx.$queryRaw<Array<{
            id: string;
            teamId: string;
            name: string;
            description: string | null;
            archivedAt: Date | bigint | number | string | null;
        }>>(sql.sql`
            SELECT ranked.${id("id")}, ranked.${id("teamId")}, ranked.${id("name")},
                ranked.${id("description")}, ranked.${id("archivedAt")}
            FROM (
                SELECT g.${id("id")}, g.${id("teamId")}, g.${id("name")},
                    g.${id("description")}, g.${id("archivedAt")},
                    ROW_NUMBER() OVER (PARTITION BY g.${id("teamId")} ORDER BY g.${id("id")} ASC) AS ${id("rn")}
                FROM ${id("TeamGroup")} g
                WHERE g.${id("teamId")} IN (${sql.join(chunk)})
                  AND ${archivedPredicate}
            ) ranked
            WHERE ranked.${id("rn")} <= ${input.maxTake}
            ORDER BY ranked.${id("teamId")} ASC, ranked.${id("id")} ASC
        `);
        for (const row of rows) {
            const projected: TeamGroupRow = {
                id: row.id,
                teamId: row.teamId,
                name: row.name,
                description: row.description,
                archivedAt: row.archivedAt === null ? null : new Date(storedDateTimestamp(row.archivedAt)),
            };
            const list = byTeam.get(row.teamId);
            if (list) list.push(projected);
            else byTeam.set(row.teamId, [projected]);
        }
    }
    return byTeam;
}

async function readCursorTeamGroupPagesInTx(
    tx: Tx,
    input: Readonly<{
        entries: readonly Readonly<{ teamId: string; afterId: string }>[];
        archived: "active" | "archived";
        maxTake: number;
    }>,
): Promise<Map<string, TeamGroupRow[]>> {
    const byTeam = new Map<string, TeamGroupRow[]>();
    if (input.entries.length === 0) return byTeam;
    const { sql, identifier: id } = storageSql();
    const archivedPredicate = input.archived === "archived"
        ? sql.sql`g.${id("archivedAt")} IS NOT NULL`
        : sql.sql`g.${id("archivedAt")} IS NULL`;
    for (const chunk of portableQueryChunks({ values: input.entries, bindingsPerValue: 2, fixedBindings: 50 })) {
        const predicates = sql.join(
            chunk.map((entry) => sql.sql`(g.${id("teamId")} = ${entry.teamId} AND g.${id("id")} > ${entry.afterId})`),
            " OR ",
        );
        const rows = await tx.$queryRaw<Array<{
            id: string;
            teamId: string;
            name: string;
            description: string | null;
            archivedAt: Date | bigint | number | string | null;
        }>>(sql.sql`
            SELECT ranked.${id("id")}, ranked.${id("teamId")}, ranked.${id("name")},
                ranked.${id("description")}, ranked.${id("archivedAt")}
            FROM (
                SELECT g.${id("id")}, g.${id("teamId")}, g.${id("name")},
                    g.${id("description")}, g.${id("archivedAt")},
                    ROW_NUMBER() OVER (PARTITION BY g.${id("teamId")} ORDER BY g.${id("id")} ASC) AS ${id("rn")}
                FROM ${id("TeamGroup")} g
                WHERE (${predicates})
                  AND ${archivedPredicate}
            ) ranked
            WHERE ranked.${id("rn")} <= ${input.maxTake}
            ORDER BY ranked.${id("teamId")} ASC, ranked.${id("id")} ASC
        `);
        for (const row of rows) {
            const projected: TeamGroupRow = {
                id: row.id,
                teamId: row.teamId,
                name: row.name,
                description: row.description,
                archivedAt: row.archivedAt === null ? null : new Date(storedDateTimestamp(row.archivedAt)),
            };
            const list = byTeam.get(row.teamId);
            if (list) list.push(projected);
            else byTeam.set(row.teamId, [projected]);
        }
    }
    return byTeam;
}

async function projectGroupPageInTx(
    tx: Tx,
    input: Readonly<{ context: TeamActorContext; rows: readonly TeamGroupRow[] }>,
): Promise<TeamGroupV1[]> {
    const groupIds = input.rows.map((row) => row.id);
    if (groupIds.length === 0) return [];
    const countByGroup = await readTeamGroupMemberCountsInTx(tx, groupIds);
    const bindingsByGroup = await readTeamGroupBindingsForPageInTx(tx, { teamGroupIds: groupIds });
    return input.rows.map((row) => projectTeamGroupV1({
        row,
        recipientAccountId: input.context.actorAccountId,
        memberCount: countByGroup.get(row.id) ?? 0,
        manageGroups: input.context.teamCapabilities.manageGroups,
        teamArchivedAt: input.context.team.archivedAt,
        bindings: bindingsByGroup.get(row.id) ?? [],
    }));
}

export async function listTeamGroupsForActorInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        archived: "active" | "archived";
        cursor?: string | null;
        limit?: number;
        authentication?: TeamOperationAuthenticationContext;
    }>,
): Promise<TeamGroupServiceResult<TeamGroupsPageV1>> {
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const qualified = await qualifyTeamViewerInTx(tx, {
        context: authorized.value,
        authentication: input.authentication,
        allowHomeRecovery: true,
    });
    if (!qualified.ok) return qualified;
    const context = qualified.value;

    const queryKey = teamGroupsQueryKeyV1({
        v: 1,
        teamId: input.teamId,
        archived: input.archived,
    });
    let after: Readonly<{ id: string }> | null = null;
    if (input.cursor) {
        const decoded = decodeTeamGroupsCursorV1(input.cursor, queryKey);
        if (decoded.status !== "ok") return denied("invalid_team_cursor");
        after = decoded.cursor;
    }

    const limit = input.limit ?? TEAM_GROUPS_PAGE_LIMIT_DEFAULT_V1;
    const rows = await tx.teamGroup.findMany({
        where: {
            teamId: input.teamId,
            archivedAt: input.archived === "archived" ? { not: null } : null,
            ...(after ? { id: { gt: after.id } } : {}),
        },
        orderBy: { id: "asc" },
        take: limit + 1,
        select: TEAM_GROUP_ROW_SELECT,
    });

    const page = rows.slice(0, limit);
    const items = await projectGroupPageInTx(tx, { context, rows: page });
    const last = rows.length > limit ? page[page.length - 1] : undefined;

    return {
        ok: true,
        value: {
            items,
            nextCursor: last
                ? encodeTeamGroupsCursorV1({ queryKey, id: last.id })
                : null,
        },
    };
}

export async function listTeamGroupsBatchForActorInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        archived: "active" | "archived";
        items: readonly TeamGroupsListBatchItemInputV1[];
        authentication?: TeamOperationAuthenticationContext;
    }>,
): Promise<TeamGroupsListBatchResultV1["results"]> {
    if (input.items.length === 0) return [];
    const viewerContexts = await resolveTeamViewerContextsInTx(tx, {
        teamIds: input.items.map((item) => item.teamId),
        actorAccountId: input.actorAccountId,
    });
    const admittedContexts: TeamActorContext[] = [];
    for (const resolved of viewerContexts.values()) {
        if (resolved.ok) admittedContexts.push(resolved.value);
    }
    const qualifiedContexts = await qualifyTeamViewersInTx(tx, {
        contexts: admittedContexts,
        authentication: input.authentication,
        allowHomeRecovery: true,
    });

    type ReadyItem = Readonly<{
        index: number;
        teamId: string;
        context: TeamActorContext;
        queryKey: string;
        limit: number;
        after: Readonly<{ id: string }> | null;
    }>;
    const results = new Array<TeamGroupsListBatchResultV1["results"][number]>(input.items.length);
    const ready: ReadyItem[] = [];
    for (const [index, item] of input.items.entries()) {
        const authorized = viewerContexts.get(item.teamId);
        if (!authorized || !authorized.ok) {
            results[index] = { teamId: item.teamId, ok: false, error: authorized?.error ?? "team_not_found" };
            continue;
        }
        const qualified = qualifiedContexts.get(item.teamId);
        if (!qualified || !qualified.ok) {
            results[index] = { teamId: item.teamId, ok: false, error: qualified?.error ?? "team_authentication_unavailable" };
            continue;
        }
        const context = qualified.value;
        const queryKey = teamGroupsQueryKeyV1({
            v: 1,
            teamId: item.teamId,
            archived: input.archived,
        });
        let after: Readonly<{ id: string }> | null = null;
        if (item.cursor) {
            const decoded = decodeTeamGroupsCursorV1(item.cursor, queryKey);
            if (decoded.status !== "ok") {
                results[index] = { teamId: item.teamId, ok: false, error: "invalid_team_cursor" };
                continue;
            }
            after = decoded.cursor;
        }
        ready.push({
            index,
            teamId: item.teamId,
            context,
            queryKey,
            limit: item.limit ?? TEAM_GROUPS_PAGE_LIMIT_DEFAULT_V1,
            after,
        });
    }
    if (ready.length === 0) return results;

    const initialEntries = ready.filter((entry) => entry.after === null);
    const initialByTeam = initialEntries.length > 1
        ? await readInitialTeamGroupPagesInTx(tx, {
            teamIds: initialEntries.map((entry) => entry.teamId),
            archived: input.archived,
            maxTake: Math.max(...initialEntries.map((entry) => entry.limit)) + 1,
        })
        : null;

    const cursorTeamCounts = new Map<string, number>();
    for (const entry of ready) {
        if (entry.after !== null) {
            cursorTeamCounts.set(entry.teamId, (cursorTeamCounts.get(entry.teamId) ?? 0) + 1);
        }
    }
    const batchableCursorEntries = ready.filter(
        (entry): entry is ReadyItem & Readonly<{ after: Readonly<{ id: string }> }> =>
            entry.after !== null && cursorTeamCounts.get(entry.teamId) === 1,
    );
    const cursorByTeam = batchableCursorEntries.length > 1
        ? await readCursorTeamGroupPagesInTx(tx, {
            entries: batchableCursorEntries.map((entry) => ({ teamId: entry.teamId, afterId: entry.after.id })),
            archived: input.archived,
            maxTake: Math.max(...batchableCursorEntries.map((entry) => entry.limit)) + 1,
        })
        : null;

    const fetched: Array<{ entry: ReadyItem; page: TeamGroupRow[]; nextCursor: string | null }> = [];
    for (const entry of ready) {
        const rows = entry.after === null && initialByTeam !== null
            ? (initialByTeam.get(entry.teamId) ?? []).slice(0, entry.limit + 1)
            : entry.after !== null && cursorByTeam !== null && cursorTeamCounts.get(entry.teamId) === 1
                ? (cursorByTeam.get(entry.teamId) ?? []).slice(0, entry.limit + 1)
                : await tx.teamGroup.findMany({
                    where: {
                        teamId: entry.teamId,
                        archivedAt: input.archived === "archived" ? { not: null } : null,
                        ...(entry.after ? { id: { gt: entry.after.id } } : {}),
                    },
                    orderBy: { id: "asc" },
                    take: entry.limit + 1,
                    select: TEAM_GROUP_ROW_SELECT,
                });
        const page = rows.slice(0, entry.limit);
        const last = rows.length > entry.limit ? page[page.length - 1] : undefined;
        fetched.push({ entry, page, nextCursor: last ? encodeTeamGroupsCursorV1({ queryKey: entry.queryKey, id: last.id }) : null });
    }

    const allGroupIds = [...new Set(fetched.flatMap((entry) => entry.page.map((row) => row.id)))];
    const countByGroup = allGroupIds.length > 0
        ? await readTeamGroupMemberCountsInTx(tx, allGroupIds)
        : new Map<string, number>();
    const bindingsByGroup = allGroupIds.length > 0
        ? await readTeamGroupBindingsForPageInTx(tx, { teamGroupIds: allGroupIds })
        : new Map<string, readonly never[]>();

    for (const { entry, page, nextCursor } of fetched) {
        results[entry.index] = {
            teamId: entry.teamId,
            ok: true,
            items: page.map((row) => projectTeamGroupV1({
                row,
                recipientAccountId: entry.context.actorAccountId,
                memberCount: countByGroup.get(row.id) ?? 0,
                manageGroups: entry.context.teamCapabilities.manageGroups,
                teamArchivedAt: entry.context.team.archivedAt,
                bindings: bindingsByGroup.get(row.id) ?? [],
            })),
            nextCursor,
        };
    }
    return results;
}

/**
 * Page the effective Groups attached to one immutable membership lifetime.
 *
 * This deliberately projects through the same Group owner as the Team-wide
 * list. Member detail therefore gets identical metadata, source navigation and
 * capabilities instead of growing a second, thinner Group representation.
 */
export async function listTeamMemberGroupsForActorInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        membershipId: string;
        cursor?: string | null;
        limit?: number;
        authentication?: TeamOperationAuthenticationContext;
    }>,
): Promise<TeamGroupServiceResult<TeamGroupsPageV1>> {
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const qualified = await qualifyTeamViewerInTx(tx, {
        context: authorized.value,
        authentication: input.authentication,
        allowHomeRecovery: true,
    });
    if (!qualified.ok) return qualified;
    const context = qualified.value;

    const membership = await tx.teamMembership.findUnique({
        where: { id: input.membershipId },
        select: { teamId: true },
    });
    if (!membership || membership.teamId !== input.teamId) return denied("membership_not_found");

    const queryKey = teamMemberGroupsQueryKeyV1({
        teamId: input.teamId,
        membershipId: input.membershipId,
    });
    let after: Readonly<{ id: string }> | null = null;
    if (input.cursor) {
        const decoded = decodeTeamGroupsCursorV1(input.cursor, queryKey);
        if (decoded.status !== "ok") return denied("invalid_team_cursor");
        after = decoded.cursor;
    }

    const limit = input.limit ?? TEAM_GROUPS_PAGE_LIMIT_DEFAULT_V1;
    const rows = await tx.teamGroup.findMany({
        where: {
            teamId: input.teamId,
            // Effective Groups only: an archived Group keeps its rows for restore, but its roster
            // and count leave them out, so member detail does too.
            memberships: { some: { teamMembershipId: input.membershipId, ...EFFECTIVE_TEAM_GROUP_MEMBERSHIP_WHERE } },
            ...(after ? { id: { gt: after.id } } : {}),
        },
        orderBy: { id: "asc" },
        take: limit + 1,
        select: TEAM_GROUP_ROW_SELECT,
    });

    const page = rows.slice(0, limit);
    const items = await projectGroupPageInTx(tx, { context, rows: page });
    const last = rows.length > limit ? page[page.length - 1] : undefined;
    return {
        ok: true,
        value: {
            items,
            nextCursor: last
                ? encodeTeamGroupsCursorV1({ queryKey, id: last.id })
                : null,
        },
    };
}

export async function getTeamGroupForActorInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; actorAccountId: string; groupId: string; authentication?: TeamOperationAuthenticationContext }>,
): Promise<TeamGroupServiceResult<TeamGroupV1>> {
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const qualified = await qualifyTeamViewerInTx(tx, {
        context: authorized.value,
        authentication: input.authentication,
        allowHomeRecovery: true,
    });
    if (!qualified.ok) return qualified;

    const row = await readGroupRowInTx(tx, input);
    if (!row) return denied("group_not_found");
    return { ok: true, value: await projectGroupInTx(tx, { context: qualified.value, row }) };
}

function groupCreateRequestKey(actorAccountId: string, teamId: string, requestKey: string): string {
    return `teams.groups.create:${actorAccountId}:${teamId}:${requestKey}`;
}

function groupCreatePayloadDigest(input: Readonly<{
    groupId: string;
    name: PrivateLabelStoredV1;
    description: PrivateLabelStoredV1 | null;
}>): string {
    return createHash("sha256")
        .update(JSON.stringify([input.groupId, input.name, input.description]))
        .digest("base64url");
}

/**
 * Create one flat Group.
 *
 * The retry identity is the caller's own request key bound to the exact payload,
 * reusing the existing repeat-key facility scoped to this operation. Without it
 * a lost response would either create a second Group or — worse — come back as
 * `group_name_taken` against the Group the caller had already created.
 */
export async function createTeamGroupForActorInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        groupId: string;
        name: PrivateLabelStoredV1;
        description?: PrivateLabelStoredV1 | null;
        requestKey: string;
        authentication?: TeamOperationAuthenticationContext;
    }>,
): Promise<TeamGroupServiceResult<TeamGroupV1>> {
    const recheckAdmission = await acquireTeamMutationAccountAdmissionInTx(tx, { teamId: input.teamId, accountIds: [input.actorAccountId] });
    await acquireTeamMutationLockInTx(tx, input.teamId);
    await recheckAdmission();
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const context = authorized.value;
    if (context.team.archivedAt !== null) return denied("team_archived");
    if (!context.teamCapabilities.manageGroups) return denied("team_forbidden");
    const qualified = await qualifyTeamViewerInTx(tx, { context, authentication: input.authentication });
    if (!qualified.ok) return qualified;

    const dedupeKey = groupCreateRequestKey(context.actorAccountId, input.teamId, input.requestKey);
    const digest = groupCreatePayloadDigest({
        groupId: input.groupId,
        name: input.name,
        description: input.description ?? null,
    });
    const now = await readTransactionDatabaseTime(tx);
    const recorded = await fetchRepeatKey(tx, dedupeKey, now);
    if (recorded !== null) {
        const [recordedDigest, recordedGroupId] = recorded.split(":");
        if (recordedDigest !== digest || !recordedGroupId) return denied("team_conflict");
        const replayed = await readGroupRowInTx(tx, { teamId: input.teamId, groupId: recordedGroupId });
        if (!replayed) return denied("team_conflict");
        return { ok: true, value: await projectGroupInTx(tx, { context, row: replayed }) };
    }

    const labels = await prepareTeamGroupLabelsForHumanWriteInTx({
        tx,
        authorAccountId: input.actorAccountId,
        teamId: input.teamId,
        labels: { name: input.name, ...(input.description === undefined ? {} : { description: input.description }) },
    });
    if (labels.kind !== "ready") return denied("invalid_team_input");
    // The client minted this id before sealing, so it is the exact cipher
    // binding. An improbable reused id is a visible retry conflict, not a
    // label-derived uniqueness decision.
    const existing = await tx.teamGroup.findUnique({
        where: { id: input.groupId },
        select: { id: true },
    });
    if (existing) return denied("team_conflict");
    const created = await tx.teamGroup.create({
        data: {
            id: input.groupId,
            teamId: input.teamId,
            name: labels.serialized.name!,
            ...(labels.serialized.description === undefined ? {} : { description: labels.serialized.description }),
        },
        select: TEAM_GROUP_ROW_SELECT,
    });

    await saveRepeatKey(tx, dedupeKey, `${digest}:${created.id}`, defaultRepeatKeyExpiresAt(now));
    await publishTeamChangedInTx(tx, { teamId: input.teamId });
    return { ok: true, value: await projectGroupInTx(tx, { context, row: created }) };
}

/**
 * Whether this actor may change the Group's metadata lifecycle right now, and
 * the precise reason when they may not. Roster editing is a different question
 * with a different answer, which is why the two never share a check.
 */
async function authorizeGroupMetadataInTx(
    tx: Tx,
    input: Readonly<{ context: TeamActorContext; row: TeamGroupRow; operation: "update" | "archive" | "restore" }>,
): Promise<TeamGroupServiceError | null> {
    if (input.context.team.archivedAt !== null) return "team_archived";
    if (!input.context.teamCapabilities.manageGroups) return "team_forbidden";
    const bindings = await readTeamGroupBindingsInTx(tx, { teamGroupId: input.row.id });
    const management = projectTeamGroupManagementV1(bindings);
    const capabilities = resolveTeamGroupCapabilitiesV1({
        manageGroups: true,
        teamArchivedAt: input.context.team.archivedAt,
        group: input.row,
        management,
    });
    if (input.operation === "update" && capabilities.updateMetadata) return null;
    if (input.operation === "archive" && capabilities.archive) return null;
    if (input.operation === "restore" && capabilities.restore) return null;
    // A directory created this Group and owns its metadata lifecycle; archive
    // and retirement happen at that source, which the UI links to.
    if (management.kind === "directory_created") return "managed_by_directory";
    // An exact retry is allowed only after the same canonical authority and
    // management-source checks as a state-changing request. Keeping the
    // same-state decision here prevents the lifecycle caller from growing a
    // second, subtly different authorization/error-order path.
    if (input.operation === "archive" && input.row.archivedAt !== null) return null;
    if (input.operation === "restore" && input.row.archivedAt === null) return null;
    return input.row.archivedAt !== null ? "group_archived" : "team_forbidden";
}

export async function updateTeamGroupForActorInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        groupId: string;
        name?: PrivateLabelStoredV1;
        description?: PrivateLabelStoredV1 | null;
        authentication?: TeamOperationAuthenticationContext;
    }>,
): Promise<TeamGroupServiceResult<TeamGroupV1>> {
    await acquireTeamMutationAccountAdmissionInTx(tx, { teamId: input.teamId, accountIds: [input.actorAccountId] });
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const context = authorized.value;

    const row = await readGroupRowInTx(tx, input);
    if (!row) return denied("group_not_found");
    const rejection = await authorizeGroupMetadataInTx(tx, { context, row, operation: "update" });
    if (rejection) return denied(rejection);
    const qualified = await qualifyTeamViewerInTx(tx, { context, authentication: input.authentication });
    if (!qualified.ok) return qualified;

    const labels = await prepareTeamGroupLabelsForHumanWriteInTx({
        tx, authorAccountId: input.actorAccountId, teamId: input.teamId,
        labels: { ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.description === undefined ? {} : { description: input.description }) },
    });
    if (labels.kind !== 'ready') return denied('invalid_team_input');

    const { name, description } = labels.serialized;
    const changed = (name !== undefined && name !== row.name)
        || (description !== undefined && description !== row.description);
    let updated = row;
    if (changed) {
        updated = await tx.teamGroup.update({
            where: { id: row.id },
            data: labels.serialized,
            select: TEAM_GROUP_ROW_SELECT,
        });
        await publishTeamChangedInTx(tx, { teamId: input.teamId });
    }
    return { ok: true, value: await projectGroupInTx(tx, { context, row: updated }) };
}

async function setTeamGroupArchivedInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        groupId: string;
        operation: "archive" | "restore";
        authentication?: TeamOperationAuthenticationContext;
    }>,
): Promise<TeamGroupServiceResult<TeamGroupV1>> {
    await acquireTeamMutationAccountAdmissionInTx(tx, { teamId: input.teamId, accountIds: [input.actorAccountId], membershipChange: { kind: "teamGroupMembership", teamId: input.teamId, teamGroupIds: [input.groupId] } });
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const context = authorized.value;

    const row = await readGroupRowInTx(tx, input);
    if (!row) return denied("group_not_found");

    const rejection = await authorizeGroupMetadataInTx(tx, { context, row, operation: input.operation });
    if (rejection) return denied(rejection);
    const qualified = await qualifyTeamViewerInTx(tx, { context, authentication: input.authentication });
    if (!qualified.ok) return qualified;

    const alreadyInState = input.operation === "archive"
        ? row.archivedAt !== null
        : row.archivedAt === null;
    if (alreadyInState) {
        return { ok: true, value: await projectGroupInTx(tx, { context, row }) };
    }

    // Archive retains every membership row and horizon. Restoration re-enables
    // exactly the retained grants that are still valid — nothing is rebuilt.
    const archivedAt = input.operation === "archive" ? await readTransactionDatabaseTime(tx) : null;
    return withTeamSessionAccessEffectsInTx(tx, { teamId: input.teamId, teamGroupId: row.id }, async () => {
        const updated = await tx.teamGroup.update({
            where: { id: row.id },
            data: { archivedAt },
            select: TEAM_GROUP_ROW_SELECT,
        });
        if (input.operation === 'archive') {
            await advanceBrokerJobRevisionsForGroupInTx(tx, { teamId: input.teamId, teamGroupId: row.id });
        }
        await publishTeamChangedInTx(tx, { teamId: input.teamId });
        return { ok: true, value: await projectGroupInTx(tx, { context, row: updated }) };
    });
}

export function archiveTeamGroupForActorInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; actorAccountId: string; groupId: string; authentication?: TeamOperationAuthenticationContext }>,
): Promise<TeamGroupServiceResult<TeamGroupV1>> {
    return setTeamGroupArchivedInTx(tx, { ...input, operation: "archive" });
}

export function restoreTeamGroupForActorInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; actorAccountId: string; groupId: string; authentication?: TeamOperationAuthenticationContext }>,
): Promise<TeamGroupServiceResult<TeamGroupV1>> {
    return setTeamGroupArchivedInTx(tx, { ...input, operation: "restore" });
}

export async function listTeamGroupMembersForActorInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        groupId: string;
        cursor?: string | null;
        limit?: number;
        authentication?: TeamOperationAuthenticationContext;
    }>,
): Promise<TeamGroupServiceResult<TeamGroupMembersPageV1>> {
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const qualified = await qualifyTeamViewerInTx(tx, {
        context: authorized.value,
        authentication: input.authentication,
        allowHomeRecovery: true,
    });
    if (!qualified.ok) return qualified;

    const row = await readGroupRowInTx(tx, input);
    if (!row) return denied("group_not_found");

    const queryKey = teamGroupMembersQueryKeyV1({ teamId: input.teamId, groupId: input.groupId });
    let after: Readonly<{ createdAt: number; teamMembershipId: string }> | null = null;
    if (input.cursor) {
        const decoded = decodeTeamGroupMembersCursorV1(input.cursor, queryKey);
        if (decoded.status !== "ok") return denied("invalid_team_cursor");
        after = decoded.cursor;
    }

    const limit = input.limit ?? TEAM_GROUP_MEMBERS_PAGE_LIMIT_DEFAULT_V1;
    // The page is over effective rows, so a member contributed by native plus
    // two directories appears exactly once — the count and the page agree.
    const rows = await tx.teamGroupMembership.findMany({
        where: {
            teamGroupId: row.id,
            ...EFFECTIVE_TEAM_GROUP_MEMBERSHIP_WHERE,
            ...(after
                ? {
                    OR: [
                        { createdAt: { gt: new Date(after.createdAt) } },
                        {
                            createdAt: new Date(after.createdAt),
                            teamMembershipId: { gt: after.teamMembershipId },
                        },
                    ],
                }
                : {}),
        },
        orderBy: [{ createdAt: "asc" }, { teamMembershipId: "asc" }],
        take: limit + 1,
        select: TEAM_GROUP_MEMBERSHIP_ROW_SELECT,
    });

    const page = rows.slice(0, limit);
    const bindings = await readTeamGroupBindingsInTx(tx, { teamGroupId: row.id });
    const last = rows.length > limit ? page[page.length - 1] : undefined;
    const supporterEnabled = page.some((member) => member.teamMembership.account.supporterRing === true)
        && await isServerFeatureEnabledForHome("supporter", { tx });

    return {
        ok: true,
        value: {
            items: page.map((member) => projectTeamGroupMemberV1({ row: member, bindings, supporterEnabled })),
            nextCursor: last
                ? encodeTeamGroupMembersCursorV1({
                    queryKey,
                    createdAt: last.createdAt.getTime(),
                    teamMembershipId: last.teamMembershipId,
                })
                : null,
        },
    };
}

/**
 * Whether the actor may edit this Group's native roster, and why not otherwise.
 * A directory-created Group is still natively editable here; only its metadata
 * lifecycle belongs to the source.
 */
function authorizeGroupRosterInTx(input: Readonly<{
    context: TeamActorContext;
    row: TeamGroupRow;
}>): TeamGroupServiceError | null {
    if (input.context.team.archivedAt !== null) return "team_archived";
    if (!input.context.teamCapabilities.manageGroups) return "team_forbidden";
    if (input.row.archivedAt !== null) return "group_archived";
    return null;
}

async function projectGroupMemberInTx(
    tx: Tx,
    input: Readonly<{ teamGroupId: string; teamMembershipId: string }>,
): Promise<TeamGroupMemberV1 | null> {
    const row = await tx.teamGroupMembership.findUnique({
        where: {
            teamGroupId_teamMembershipId: {
                teamGroupId: input.teamGroupId,
                teamMembershipId: input.teamMembershipId,
            },
        },
        select: TEAM_GROUP_MEMBERSHIP_ROW_SELECT,
    });
    if (!row) return null;
    const bindings = await readTeamGroupBindingsInTx(tx, { teamGroupId: input.teamGroupId });
    const supporterEnabled = row.teamMembership.account.supporterRing === true
        && await isServerFeatureEnabledForHome("supporter", { tx });
    return projectTeamGroupMemberV1({ row, bindings, supporterEnabled });
}

/**
 * Add the native contribution for one Account.
 *
 * The Account must already be a Team member: Group membership hangs on the Team
 * membership lifetime, and the composite foreign key would reject an orphan
 * anyway. Adding a native contribution to somebody a directory already supplied
 * preserves the existing horizon rather than replaying the history selector as a
 * policy rewrite.
 */
export async function addTeamGroupMemberForActorInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        groupId: string;
        accountId: string;
        historyAccess: SessionHistoryAccess;
        authentication?: TeamOperationAuthenticationContext;
    }>,
): Promise<TeamGroupServiceResult<TeamGroupMemberMutationResultV1>> {
    const recheckAdmission = await acquireTeamMutationAccountAdmissionInTx(tx, { teamId: input.teamId, accountIds: [input.actorAccountId, input.accountId], affectedAccountIds: [input.accountId], membershipChange: { kind: "teamGroupMembership", teamId: input.teamId, teamGroupIds: [input.groupId] } });
    await acquireTeamMutationLockInTx(tx, input.teamId);
    await recheckAdmission();
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const context = authorized.value;

    const row = await readGroupRowInTx(tx, input);
    if (!row) return denied("group_not_found");
    const rejection = authorizeGroupRosterInTx({ context, row });
    if (rejection) return denied(rejection);
    const qualified = await qualifyTeamViewerInTx(tx, { context, authentication: input.authentication });
    if (!qualified.ok) return qualified;

    const membership = await tx.teamMembership.findUnique({
        where: { teamId_accountId: { teamId: input.teamId, accountId: input.accountId } },
        select: { id: true },
    });
    if (!membership) return denied("not_team_member");

    const applied = await applyTeamGroupContributionInTx(tx, {
        teamId: input.teamId,
        teamGroupId: row.id,
        teamMembershipId: membership.id,
        contribution: { kind: "native" },
        desired: "present",
        historyAccess: input.historyAccess,
    });

    const member = await projectGroupMemberInTx(tx, {
        teamGroupId: row.id,
        teamMembershipId: membership.id,
    });
    if (!member) return denied("group_not_found");
    if (applied.outcome !== "unchanged") {
        await publishTeamChangedInTx(tx, { teamId: input.teamId });
    }

    switch (applied.outcome) {
        case "added":
            return { ok: true, value: { status: "added", member } };
        case "contribution_added":
            return { ok: true, value: { status: "contribution_added", member } };
        default:
            return { ok: true, value: { status: "unchanged", member } };
    }
}

/**
 * Clear only the native contribution.
 *
 * If a directory still contributes, the person keeps Group access and the result
 * says so: an external-only row cannot be removed by pretending to clear a
 * native contribution, and the roster must not report a removal that did not
 * happen.
 */
export async function removeTeamGroupMemberForActorInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        groupId: string;
        accountId: string;
        authentication?: TeamOperationAuthenticationContext;
    }>,
): Promise<TeamGroupServiceResult<TeamGroupMemberMutationResultV1>> {
    const recheckAdmission = await acquireTeamMutationAccountAdmissionInTx(tx, { teamId: input.teamId, accountIds: [input.actorAccountId, input.accountId], affectedAccountIds: [input.accountId], membershipChange: { kind: "teamGroupMembership", teamId: input.teamId, teamGroupIds: [input.groupId] } });
    await acquireTeamMutationLockInTx(tx, input.teamId);
    await recheckAdmission();
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const context = authorized.value;

    const row = await readGroupRowInTx(tx, input);
    if (!row) return denied("group_not_found");
    const rejection = authorizeGroupRosterInTx({ context, row });
    if (rejection) return denied(rejection);
    const qualified = await qualifyTeamViewerInTx(tx, { context, authentication: input.authentication });
    if (!qualified.ok) return qualified;

    const membership = await tx.teamMembership.findUnique({
        where: { teamId_accountId: { teamId: input.teamId, accountId: input.accountId } },
        select: { id: true },
    });
    if (!membership) return denied("not_team_member");

    const applied = await applyTeamGroupContributionInTx(tx, {
        teamId: input.teamId,
        teamGroupId: row.id,
        teamMembershipId: membership.id,
        contribution: { kind: "native" },
        desired: "absent",
        // Removal never mints; the value is unreachable and carries no meaning.
        historyAccess: "from_membership",
    });
    if (applied.outcome !== "unchanged") {
        await publishTeamChangedInTx(tx, { teamId: input.teamId });
    }
    if (!applied.membershipRetained) {
        return {
            ok: true,
            value: applied.outcome === "unchanged"
                ? { status: "unchanged" }
                : { status: "removed" },
        };
    }

    const member = await projectGroupMemberInTx(tx, {
        teamGroupId: row.id,
        teamMembershipId: membership.id,
    });
    if (!member) return { ok: true, value: { status: "removed" } };
    return {
        ok: true,
        value: applied.outcome === "contribution_removed"
            ? { status: "contribution_removed", member }
            : { status: "unchanged", member },
    };
}
