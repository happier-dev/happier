import type {
    TeamAdmissibleRoleV1,
    TeamErrorCodeV1,
    TeamMemberManagementTargetV1,
    TeamMemberRemoveResultV1,
    TeamMembersListFilterV1,
    TeamMembersPageV1,
    TeamMembershipAdmissionV1,
    TeamMembershipV1,
} from "@happier-dev/protocol/teams";
import {
    TEAM_MEMBERS_PAGE_LIMIT_DEFAULT_V1,
    decodeTeamMembersCursorV1,
    encodeTeamMembersCursorV1,
    teamMembersQueryKeyV1,
} from "@happier-dev/protocol/teams";

import { buildAccountPersonSearchFilter } from "@/app/account/accountTextPrefixFilter";
import { readTeamArtifactCustodyLossInTx, readTeamArtifactCustodyRefusalInTx, type TeamArtifactKeyHandoffRefusal } from "@/app/artifacts/artifactTeamCustody";
import type { TeamArtifactCustodyLossV1 } from "@happier-dev/protocol/artifacts/artifactOwnerV1";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { inTx, type Tx } from "@/storage/inTx";
import type { Prisma } from "@prisma/client";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { endTeamPlanForMemberInTx } from "@/app/plans/accountPlanEntitlement";
import { withTeamSessionAccessEffectsInTx } from "./sessionAccessEffects";
import {
    TeamMembershipStatus,
    TeamRole,
    type SessionHistoryAccess,
} from "@/storage/enums.generated";
import { publishTeamChangedInTx } from "../teamChanges";
import {
    acquireTeamMutationLockInTx,
    composeTeamActorContext,
    countActiveTeamOwnersInTx,
    qualifyTeamOperationAuthenticationInTx,
    resolveTeamActorContextInTx,
    resolveTeamActorContextsInTx,
    type TeamActorContext,
    type TeamOperationAuthenticationContext,
} from "../actorContext";
import {
    admitsNewTeamOwner,
    isHomeOwnerRecoveryPromotion,
    isStructurallyActiveOwner,
    resolveTeamLeaveDecision,
    type TeamMemberActorFacts,
} from "./capabilities";
import { resolveTeamMembershipCapabilitiesV1 } from "../capabilities";
import { readHomeGovernanceAccountInTx, resolveHomeGovernanceAuthority } from "@/app/home/governance/homeCapabilities";
import { acquireTeamMembershipAccountAdmissionInTx, admitTeamMemberInTx, hasPendingTeamSeatRequestInTx, queueTeamSeatRequestInTx, setTeamMembershipStatusInTx, withdrawWaitingTeamSeatRequestInTx, writeTeamMembershipRolesInTx, type TeamMemberSeatPending } from "./membershipService";
import { assertTeamCanGrowInTx, assertTeamCanReactivateMemberInTx, hasActiveTeamPlan, type TeamGrowthRefusal } from "./teamGrowth";
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE, isSeatedTeamRole } from "./effectiveMembership";
import { sessionHistoryAccessOf } from "./sessionHistory";
import { readTransactionDatabaseTime } from "@/storage/transactionDatabaseTime";
import { isServerFeatureEnabledForHome, readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { scheduleReleasedTeamSeatInTx, scheduleTeamSeatSyncInTx } from "@/app/billing/teamSeats";
import { withdrawIneligibleDirectoryGroupContributionsInTx } from "./externalFacts";
import {
    isExternallyManagedMembership,
    projectTeamMembershipV1,
    TEAM_MEMBERSHIP_ROW_SELECT,
    type TeamMembershipRow,
} from "./project";
import { revokeTeamCredentialExternalApiKeysForMembershipInTx } from "../credentials/externalApiKey";
import { revokeTeamCredentialAudienceForMembershipInTx } from "../credentials/resourceAudience";
import { recordHomeAdministrationEventInTx } from "@/app/home/audit/homeAdministrationEvents";

/**
 * The authorized Team-member administration operations.
 *
 * Every entry point re-resolves the actor's current authority and the target's
 * current facts inside the caller's transaction, so a stale roster, a demotion
 * between render and submit, or an owner removed mid-flight cannot admit a
 * mutation. Routes map these typed results to HTTP and hold no rule of their own.
 *
 * The membership *primitive* — minting a lifetime and its horizon — lives in
 * `membershipService.ts` and is shared with Team creation, invitation
 * acceptance, and the external-fact adapters. This module is the actor-facing
 * half: it decides who may act, then calls that one primitive. Splitting them
 * this way is what lets an unattended directory reconciler reach the same
 * canonical write without inheriting a human capability check it cannot satisfy.
 */

export type TeamMemberServiceError = Extract<TeamErrorCodeV1,
    | "teams_unavailable"
    | "team_not_found"
    | "team_forbidden"
    | "team_archived"
    | "team_authentication_required"
    | "team_authentication_unavailable"
    | "invalid_team_cursor"
    | "membership_not_found"
    | "managed_by_directory"
    | "management_conflict"
    | "team_owner_transfer_required"
    | "artifact_key_handoff_required"
    | "account_not_found"
    | "account_ineligible"
    | "team_seat_request_conflict"
>;

export type TeamMemberServiceResult<T> =
    | Readonly<{ ok: true; value: T }>
    | Readonly<{ ok: false; error: TeamMemberServiceError; details?: Readonly<{ items: TeamArtifactCustodyLossV1[] }> }>;

function approvesTeamSeat(context: TeamActorContext, input: { approveSeat?: boolean }): boolean {
    return input.approveSeat === true && context.teamCapabilities.manageOwners;
}

function denied(error: TeamMemberServiceError): Readonly<{ ok: false; error: TeamMemberServiceError }> {
    return { ok: false, error };
}

function handoffRequired(refusal: TeamArtifactKeyHandoffRefusal) {
    return { ok: false, error: refusal.error, details: { items: refusal.items } } as const;
}

function actorFacts(context: TeamActorContext): TeamMemberActorFacts {
    return {
        accountId: context.actorAccountId,
        manageMembers: context.teamCapabilities.manageMembers,
        manageOwners: context.teamCapabilities.manageOwners,
        homeManagesAllTeams: context.homeAuthority.manageAllTeams,
    };
}

/**
 * A Team the actor may not even see is indistinguishable from one that does not
 * exist, so a Team id cannot be probed. The gate is the context's read
 * admission: membership `viewTeam` — an archived Team stays visible to its
 * retained members, which is what makes the archived roster and restoration
 * reachable — plus the Home administrator recovering an ownerless Team, who
 * must reach the roster to appoint an owner.
 */
async function resolveTeamViewerContextInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
    }>,
): Promise<TeamMemberServiceResult<TeamActorContext>> {
    const context = await resolveTeamActorContextInTx(tx, input);
    if (!context || !context.readsTeamForRecovery) return denied("team_not_found");
    return { ok: true, value: context };
}

async function qualifyTeamViewerInTx(
    tx: Tx,
    input: Readonly<{
        context: TeamActorContext;
        authentication?: TeamOperationAuthenticationContext;
        allowHomeRecovery?: boolean;
    }>,
): Promise<TeamMemberServiceResult<TeamActorContext>> {
    if (input.allowHomeRecovery
        && input.context.ownerRequired
        && input.context.homeAuthority.manageAllTeams) {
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

/**
 * Roster read admission.
 *
 * A reader's Team membership is Team-derived authority, so a restricted Team
 * requires the Team credential for it. The Home administrator's owner-required
 * recovery is not Team-derived: it is independent of whether that administrator
 * also happens to be a member. So an unqualified member who holds it still
 * reaches the roster — through exactly the recovery projection (its Team
 * capabilities withheld), never the Team authority it did not qualify for. An
 * outsider holds no Team-derived authority to qualify at all.
 */
async function qualifyTeamRosterReaderInTx(
    tx: Tx,
    input: Readonly<{ context: TeamActorContext; authentication?: TeamOperationAuthenticationContext }>,
): Promise<TeamMemberServiceResult<TeamActorContext>> {
    const { context } = input;
    const recovers = context.ownerRequired && context.homeAuthority.manageAllTeams;
    if (context.teamCapabilities.viewTeam) {
        const qualified = await qualifyTeamOperationAuthenticationInTx(tx, { context, ...input.authentication });
        if (qualified.ok) return { ok: true, value: context };
        if (!recovers) return denied(qualified.error);
    } else if (!recovers) {
        return denied("team_not_found");
    }
    return {
        ok: true,
        value: {
            ...context,
            teamCapabilities: resolveTeamMembershipCapabilitiesV1({
                accountStatus: context.accountStatus,
                membership: null,
                teamArchivedAt: context.team.archivedAt,
            }),
        },
    };
}

async function resolveTeamRosterReaderInTx(tx: Tx, input: Readonly<{
    teamId: string; actorAccountId: string; authentication?: TeamOperationAuthenticationContext;
}>) {
    const visible = await resolveTeamViewerContextInTx(tx, input);
    return visible.ok ? qualifyTeamRosterReaderInTx(tx, { context: visible.value, authentication: input.authentication }) : visible;
}

/** Current memberships an already admitted caller may learn through the Team roster. */
export async function readCurrentTeamRosterMembershipsInTx(tx: Tx, input: Readonly<{
    teamIds: readonly string[]; actorAccountId: string; authentication?: TeamOperationAuthenticationContext; accountIds: readonly string[];
}>): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const membersByTeam = new Map<string, Set<string>>();
    if (!input.accountIds.length) return membersByTeam;
    const contexts = await resolveTeamActorContextsInTx(tx, input);
    const readableTeams = await Promise.all([...contexts].map(async ([id, context]) =>
        context.readsTeamForRecovery
        && (await qualifyTeamRosterReaderInTx(tx, { context, authentication: input.authentication })).ok ? [id] : []));
    for (const teamIds of portableQueryChunks({ values: readableTeams.flat(), bindingsPerValue: 2, fixedBindings: 3 })) {
        for (const accountIds of portableQueryChunks({ values: input.accountIds, bindingsPerValue: 1, fixedBindings: teamIds.length + 3 })) {
            const members = await tx.teamMembership.findMany({
                where: { ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE, teamId: { in: [...teamIds] }, accountId: { in: [...accountIds] } },
                select: { teamId: true, accountId: true },
            });
            for (const { teamId, accountId } of members) {
                const team = membersByTeam.get(teamId) ?? new Set<string>();
                team.add(accountId);
                membersByTeam.set(teamId, team);
            }
        }
    }
    return membersByTeam;
}

async function readMembershipRowInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; membershipId: string }>,
): Promise<TeamMembershipRow | null> {
    const row = await tx.teamMembership.findUnique({
        where: { id: input.membershipId },
        select: TEAM_MEMBERSHIP_ROW_SELECT,
    });
    // A membership that belongs to another Team reads as absent: holding an id
    // must not reveal that it exists somewhere the caller cannot see.
    return row && row.teamId === input.teamId ? row : null;
}

/**
 * Whether the actor may administer this member's lifecycle at all.
 *
 * This is one question with one answer, asked before the per-operation state
 * checks: it is what separates "you may not" from "there is nothing to do",
 * which is why a repeated suspend can return `unchanged` without ever skipping
 * an authorization check.
 */
type MemberAdministrationAuthority = Readonly<{
    permitted: boolean;
    denial: TeamMemberServiceError;
}>;

function resolveMemberAdministrationAuthority(input: Readonly<{
    context: TeamActorContext;
    target: TeamMembershipRow;
    requiresNativeLifecycle: boolean;
}>): MemberAdministrationAuthority {
    if (input.context.team.archivedAt !== null) return { permitted: false, denial: "team_archived" };
    if (!input.context.teamCapabilities.manageMembers) {
        return { permitted: false, denial: "team_forbidden" };
    }
    if (input.target.role === TeamRole.owner && !input.context.teamCapabilities.manageOwners) {
        return { permitted: false, denial: "team_forbidden" };
    }
    if (input.requiresNativeLifecycle && isExternallyManagedMembership(input.target)) {
        return { permitted: false, denial: "managed_by_directory" };
    }
    return { permitted: true, denial: "team_forbidden" };
}

/**
 * Whether removing this exact lifetime from the active-owner set would leave the
 * Team with none. Counting the survivors rather than the target's own role is
 * what makes a two-owner Team's ordinary demotion succeed and the last one fail.
 */
const EMPTY_TRANSFER_TARGETS: ReadonlySet<string> = new Set();

function recomposeContextAfterMemberChange(
    context: TeamActorContext,
    target: TeamMembershipRow,
    next: Readonly<{ role: TeamRole; status: TeamMembershipStatus }>,
): TeamActorContext {
    const wasActiveOwner = isStructurallyActiveOwner({
        role: target.role,
        status: target.status,
        accountStatus: target.account.status,
    });
    const isNowActiveOwner = isStructurallyActiveOwner({
        role: next.role,
        status: next.status,
        accountStatus: target.account.status,
    });
    const activeOwnerCount = Math.max(0, context.activeOwnerCount + (isNowActiveOwner ? 1 : 0) - (wasActiveOwner ? 1 : 0));
    const membership = context.membership?.id === target.id
        ? { ...context.membership, role: next.role, status: next.status }
        : context.membership;
    return composeTeamActorContext({
        team: context.team,
        actorAccountId: context.actorAccountId,
        accountStatus: context.accountStatus,
        membership,
        homeAuthority: context.homeAuthority,
        ownerRequired: activeOwnerCount === 0,
        activeOwnerCount,
    });
}

async function wouldStrandTeamInTx(
    tx: Tx,
    input: Readonly<{ target: TeamMembershipRow; activeOwnerCount?: number }>,
): Promise<boolean> {
    if (!isStructurallyActiveOwner({
        role: input.target.role,
        status: input.target.status,
        accountStatus: input.target.account.status,
    })) return false;
    if (input.activeOwnerCount !== undefined) {
        return input.activeOwnerCount <= 1;
    }
    const survivors = await countActiveTeamOwnersInTx(tx, {
        teamId: input.target.teamId,
        excludeMembershipIds: [input.target.id],
    });
    return survivors === 0;
}

/** The directory people a membership can be handed over to; the directory would end the membership of a deleted one. */
const MANAGEMENT_TRANSFER_IDENTITY_WHERE = {
    teamMembershipId: null,
    state: { not: "deleted" },
} satisfies Prisma.TeamProvisionedIdentityWhereInput;

/**
 * Which of these Accounts a directory source of this Team could actually take
 * over: exactly the ones holding an unbound provisioned identity in one.
 *
 * This is the fact that makes the projected `setManagement` capability
 * executable rather than aspirational, and it is one query for a whole page
 * rather than a probe per row.
 */
async function readManagementTransferTargetsInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; accountIds: readonly string[] }>,
): Promise<ReadonlySet<string>> {
    const uniqueAccountIds = [...new Set(input.accountIds)];
    if (uniqueAccountIds.length === 0) return new Set();
    const targets = new Set<string>();
    for (const chunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const identities = await tx.teamProvisionedIdentity.findMany({
            where: {
                ...MANAGEMENT_TRANSFER_IDENTITY_WHERE,
                boundAccountId: { in: [...chunk] },
                source: {
                    teamId: input.teamId,
                    state: "active",
                    activeReconcileRunId: null,
                },
            },
            distinct: ["boundAccountId"],
            select: { boundAccountId: true },
        });
        for (const identity of identities) {
            if (identity.boundAccountId !== null) targets.add(identity.boundAccountId);
        }
    }
    return targets;
}

async function projectMemberInTx(
    tx: Tx,
    input: Readonly<{ context: TeamActorContext; membershipId: string; row?: TeamMembershipRow; supporterEnabled?: boolean }>,
): Promise<TeamMembershipV1 | null> {
    const row = input.row ?? await readMembershipRowInTx(tx, {
        teamId: input.context.team.id,
        membershipId: input.membershipId,
    });
    if (!row) return null;
    const actor = actorFacts(input.context);
    const needsTransferTarget = input.context.team.archivedAt === null
        && actor.manageMembers
        && !isExternallyManagedMembership(row);
    return projectTeamMembershipV1({
        row,
        actor,
        teamArchivedAt: input.context.team.archivedAt,
        activeOwnerCount: input.context.activeOwnerCount,
        supporterEnabled: input.supporterEnabled ?? (row.account.supporterRing === true && await isServerFeatureEnabledForHome("supporter", { tx })),
        managementTransferTargets: needsTransferTarget
            ? await readManagementTransferTargetsInTx(tx, {
                teamId: input.context.team.id,
                accountIds: [row.accountId],
            })
            : EMPTY_TRANSFER_TARGETS,
    });
}

/**
 * The roster lookup, matched against exactly what a roster row already shows:
 * the Account id it falls back to, and the name and username the display label
 * is derived from. It composes the one person search the Home's
 * other person searches use, so a Home never matches a person two ways.
 */
function memberSearchPredicate(query: string) {
    return {
        OR: [
            { accountId: query },
            { account: buildAccountPersonSearchFilter(query, getDbProviderFromEnv(process.env, "postgres")) },
        ],
    };
}

/** One Team membership of one Account, as Home administration may see it. */
export type HomeAdministeredTeamMembership = Readonly<{
    teamId: string;
    name: string;
    role: TeamRole;
    status: TeamMembershipStatus;
    archived: boolean;
}>;

/**
 * The Teams one Account belongs to, for the Home administrator's People detail.
 *
 * Authorized by the caller's Home `manageAccounts` authority, reread in this transaction: the
 * answer is a Home-governance fact about a person, not a Team read, so it needs no Team role and
 * is refused to everyone without account administration. It carries each Team's name and the
 * membership's role and status only — never Groups, Session access, provisioning or management
 * facts (`docs/teams.md`: Team administration authorizes governance only). Suspended memberships
 * and archived Teams are included and flagged.
 */
export async function listTeamMembershipsForAccountInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; accountId: string }>,
): Promise<TeamMemberServiceResult<readonly HomeAdministeredTeamMembership[]>> {
    const actor = await readHomeGovernanceAccountInTx(tx, input.actorAccountId);
    if (!resolveHomeGovernanceAuthority(actor).manageAccounts) return denied("team_forbidden");
    const rows = await tx.teamMembership.findMany({
        where: { accountId: input.accountId },
        select: { role: true, status: true, team: { select: { id: true, name: true, archivedAt: true } } },
        orderBy: [{ team: { name: "asc" } }, { teamId: "asc" }],
    });
    return {
        ok: true,
        value: rows.map((row) => Object.freeze({
            teamId: row.team.id,
            name: row.team.name,
            role: row.role,
            status: row.status,
            archived: row.team.archivedAt !== null,
        })),
    };
}

const MEMBER_FILTER_PREDICATES: Readonly<Record<TeamMembersListFilterV1, object>> = {
    all: {},
    owners_admins: { role: { in: [TeamRole.owner, TeamRole.admin] } },
    members: { role: TeamRole.member },
    guests: { role: TeamRole.guest },
    suspended: { status: TeamMembershipStatus.suspended },
};

/**
 * The Team roster, ordered by immutable creation time then lifetime id.
 *
 * Neither ordering component changes under a role edit, a suspension, a rename,
 * or a provider Account replacement, so a page sequence cannot shuffle beneath a
 * reader. An unusable cursor is reported rather than silently restarting at page
 * one, which would surface to the reader as duplicated rows.
 */
export async function listTeamMembersForActorInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        filter: TeamMembersListFilterV1;
        /** Bounded roster lookup; an empty or blank value is no lookup at all. */
        query?: string;
        cursor?: string | null;
        limit?: number;
        authentication?: TeamOperationAuthenticationContext;
        supporterEnabled?: boolean;
    }>,
): Promise<TeamMemberServiceResult<TeamMembersPageV1>> {
    const authorized = await resolveTeamRosterReaderInTx(tx, input);
    if (!authorized.ok) return authorized;
    const context = authorized.value;

    const query = input.query?.trim() ?? "";
    const queryKey = teamMembersQueryKeyV1({
        v: 1,
        teamId: input.teamId,
        filter: input.filter,
        ...(query === "" ? {} : { query }),
    });
    let after: Readonly<{ createdAt: number; id: string }> | null = null;
    if (input.cursor) {
        const decoded = decodeTeamMembersCursorV1(input.cursor, queryKey);
        if (decoded.status !== "ok") return denied("invalid_team_cursor");
        after = decoded.cursor;
    }

    const limit = input.limit ?? TEAM_MEMBERS_PAGE_LIMIT_DEFAULT_V1;
    const rows = await tx.teamMembership.findMany({
        where: {
            teamId: input.teamId,
            ...MEMBER_FILTER_PREDICATES[input.filter],
            // The lookup is a separate conjunct: the cursor clause below owns
            // `OR` for the keyset position.
            ...(query === "" ? {} : { AND: memberSearchPredicate(query) }),
            ...(after
                ? {
                    OR: [
                        { createdAt: { gt: new Date(after.createdAt) } },
                        { createdAt: new Date(after.createdAt), id: { gt: after.id } },
                    ],
                }
                : {}),
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: limit + 1,
        select: TEAM_MEMBERSHIP_ROW_SELECT,
    });

    const page = rows.slice(0, limit);
    const actor = actorFacts(context);
    const managementTransferTargets = context.team.archivedAt === null && actor.manageMembers
        ? await readManagementTransferTargetsInTx(tx, {
            teamId: input.teamId,
            accountIds: page.map((row) => row.accountId),
        })
        : EMPTY_TRANSFER_TARGETS;
    const last = rows.length > limit ? page[page.length - 1] : undefined;

    const supporterEnabled = input.supporterEnabled ?? (page.some((row) => row.account.supporterRing === true)
        && await isServerFeatureEnabledForHome("supporter", { tx }));
    return {
        ok: true,
        value: {
            items: page.map((row) => projectTeamMembershipV1({
                row,
                actor,
                teamArchivedAt: context.team.archivedAt,
                activeOwnerCount: context.activeOwnerCount,
                managementTransferTargets,
                supporterEnabled,
            })),
            nextCursor: last
                ? encodeTeamMembersCursorV1({
                    queryKey,
                    createdAt: last.createdAt.getTime(),
                    id: last.id,
                })
                : null,
        },
    };
}

export async function getTeamMemberForActorInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; actorAccountId: string; membershipId: string; includeOffboardingImpact?: true; authentication?: TeamOperationAuthenticationContext; supporterEnabled?: boolean }>,
): Promise<TeamMemberServiceResult<TeamMembershipV1>> {
    const authorized = await resolveTeamRosterReaderInTx(tx, input);
    if (!authorized.ok) return authorized;

    const member = await projectMemberInTx(tx, {
        context: authorized.value,
        membershipId: input.membershipId,
        supporterEnabled: input.supporterEnabled,
    });
    if (!member) return denied("membership_not_found");
    return { ok: true, value: input.includeOffboardingImpact && authorized.value.teamCapabilities.manageMembers
        ? { ...member, teamArtifactCustodyLoss: await readTeamArtifactCustodyLossInTx(tx, { teamId: input.teamId, accountId: member.accountId }) } : member };
}

/**
 * Direct add of an already existing Account.
 *
 * Authorization, eligibility, and the horizon each stay with their own owner:
 * this function decides only whether the actor may admit anyone, then hands the
 * exact admission to the one minting primitive.
 */
export async function addTeamMemberForActorInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        accountId: string;
        role: TeamAdmissibleRoleV1;
        historyAccess: SessionHistoryAccess;
        /** The actor agrees to the seat's charge; it counts only from someone who may decide the Team's seats. */
        approveSeat?: boolean;
        authentication?: TeamOperationAuthenticationContext;
        supporterEnabled?: boolean;
    }>,
): Promise<TeamMemberServiceResult<TeamMembershipAdmissionV1> | TeamGrowthRefusal | TeamMemberSeatPending> {
    await acquireTeamMembershipAccountAdmissionInTx(tx, { teamId: input.teamId, accountIds: [input.actorAccountId, input.accountId], membershipIds: [], membershipChange: { kind: "teamMembership", teamId: input.teamId }, intent: "exclusive" });
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const context = authorized.value;

    if (context.team.archivedAt !== null) return denied("team_archived");
    if (!context.teamCapabilities.manageMembers) return denied("team_forbidden");
    const qualified = await qualifyTeamViewerInTx(tx, { context, authentication: input.authentication });
    if (!qualified.ok) return qualified;

    const admitted = await admitTeamMemberInTx(tx, {
        teamId: input.teamId,
        accountId: input.accountId,
        role: input.role,
        historyAccess: input.historyAccess,
        seatApproved: approvesTeamSeat(context, input),
    });
    if (!admitted.ok || admitted.outcome === "seat_pending") return admitted;

    if (admitted.outcome === "added") {
        await publishTeamChangedInTx(tx, {
            teamId: input.teamId,
            additionalAccountIds: [input.accountId],
        });
    }
    const member = await projectMemberInTx(tx, {
        context,
        membershipId: admitted.membership.teamMembershipId,
        supporterEnabled: input.supporterEnabled,
    });
    if (!member) return denied("membership_not_found");
    return {
        ok: true,
        value: admitted.outcome === "added" ? { ...member, createdByRequest: true } : member,
    };
}

/**
 * Change one member's role, preserving the lifetime and its history horizon.
 *
 * Two authorities can reach this operation and they are not the same:
 *
 * - ordinary Team administration, which needs `manageMembers`, additionally
 *   needs `manageOwners` whenever the current or resulting role is `owner`, and
 *   may never demote the final active owner;
 * - the narrow Home owner-required recovery, which applies only while the Team
 *   has no active owner, may only promote an existing active non-guest member to
 *   owner, and may never select the caller.
 *
 * Neither path touches `sessionAccessStartsAt`: a role change is not a new
 * admission, and rewriting the horizon would silently widen or narrow history.
 */
export async function setTeamMemberRoleForActorInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        membershipId: string;
        role: TeamRole;
        approveSeat?: boolean;
        authentication?: TeamOperationAuthenticationContext;
        supporterEnabled?: boolean;
    }>,
): Promise<TeamMemberServiceResult<TeamMembershipV1> | TeamMemberSeatPending | TeamGrowthRefusal> {
    const recheckAdmission = await acquireTeamMembershipAccountAdmissionInTx(tx, { teamId: input.teamId, accountIds: [input.actorAccountId], membershipIds: [input.membershipId], membershipChange: { kind: "teamRole", teamId: input.teamId } });
    await acquireTeamMutationLockInTx(tx, input.teamId);
    await recheckAdmission();
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const context = authorized.value;

    const target = await readMembershipRowInTx(tx, input);
    if (!target) return denied("membership_not_found");
    if (context.team.archivedAt !== null) return denied("team_archived");

    const activeOwnerCount = context.activeOwnerCount;
    // The two authorities compose. A Home owner who is also a Team admin holds
    // the same owner-required recovery as a Home owner who is a plain member of
    // the ownerless Team; ordinary administration's `manageOwners` rule cannot
    // cancel it, because the Home authority never came from the membership.
    const recovering = input.role === TeamRole.owner && isHomeOwnerRecoveryPromotion({
        actor: {
            accountId: context.actorAccountId,
            homeManagesAllTeams: context.homeAuthority.manageAllTeams,
        },
        target: {
            accountId: target.accountId,
            role: target.role,
            status: target.status,
            accountStatus: target.account.status,
        },
        activeOwnerCount,
    });

    let usesHomeRecovery = false;
    if (!context.teamCapabilities.manageMembers) {
        if (!recovering) return denied("team_forbidden");
        usesHomeRecovery = true;
    } else {
        const touchesOwner = target.role === TeamRole.owner || input.role === TeamRole.owner;
        if (touchesOwner && !context.teamCapabilities.manageOwners) {
            if (!recovering) return denied("team_forbidden");
            usesHomeRecovery = true;
        }
        if (input.role !== TeamRole.owner && await wouldStrandTeamInTx(tx, { target, activeOwnerCount })) {
            return denied("team_owner_transfer_required");
        }
    }
    const qualified = await qualifyTeamViewerInTx(tx, {
        context,
        authentication: input.authentication,
        allowHomeRecovery: usesHomeRecovery,
    });
    if (!qualified.ok) return qualified;
    // A retry that leaves an existing owner an owner is not a new assignment.
    if (input.role === TeamRole.owner && target.role !== TeamRole.owner
        && !admitsNewTeamOwner({ accountStatus: target.account.status })) {
        return denied("account_ineligible");
    }

    if (input.role === TeamRole.guest && (target.role === TeamRole.guest || target.status === TeamMembershipStatus.suspended)) {
        const conflict = await withdrawWaitingTeamSeatRequestInTx(tx, { teamId: input.teamId, accountId: target.accountId });
        if (conflict) return conflict;
    }
    if (target.role !== input.role) {
        const custodyRefusal = target.accountId === context.actorAccountId ? await readTeamArtifactCustodyRefusalInTx(tx, {
            teamId: input.teamId, accountId: target.accountId, nextRole: input.role,
        }) : null;
        if (custodyRefusal) return handoffRequired(custodyRefusal);
        if (target.role === TeamRole.guest && target.status === TeamMembershipStatus.active
            && isSeatedTeamRole(input.role)
            && hasActiveTeamPlan(context.team, await readTransactionDatabaseTime(tx))) {
            return await queueTeamSeatRequestInTx(tx, {
                teamId: input.teamId, accountId: target.accountId, requestedRole: input.role,
                historyAccess: sessionHistoryAccessOf(target.sessionAccessStartsAt),
                team: context.team,
                seatApproved: approvesTeamSeat(context, input),
            });
        }
        if (target.status === TeamMembershipStatus.active && isSeatedTeamRole(target.role)
            && input.role === TeamRole.guest) {
            const now = await readTransactionDatabaseTime(tx);
            const refusal = hasActiveTeamPlan(context.team, now) && await assertTeamCanGrowInTx(tx, {
                teamId: input.teamId, env: await readHomeEffectiveEnv({ tx }),
                now, countPending: false,
                role: TeamRole.guest, teamPlan: context.team,
                checkRetainedLimit: false, seatDelta: -1,
            });
            if (refusal) return refusal;
        }
        // A suspended person can be waiting for a seat to come back with; that request follows the new role.
        if (target.status === TeamMembershipStatus.suspended && isSeatedTeamRole(input.role)
            && await hasPendingTeamSeatRequestInTx(tx, { teamId: input.teamId, accountId: target.accountId })) {
            const followed = await queueTeamSeatRequestInTx(tx, {
                teamId: input.teamId, accountId: target.accountId, requestedRole: input.role,
                historyAccess: sessionHistoryAccessOf(target.sessionAccessStartsAt),
                team: context.team,
            });
            if (!followed.ok) return followed;
        }
        await writeTeamMembershipRolesInTx(tx, { teamId: input.teamId, members: [target], role: input.role });
        if (target.status === TeamMembershipStatus.active
            && isSeatedTeamRole(target.role) !== isSeatedTeamRole(input.role)) {
            scheduleTeamSeatSyncInTx(tx, input.teamId);
        }
        await publishTeamChangedInTx(tx, { teamId: input.teamId });
    }

    const projectionContext = target.role === input.role
        ? context
        : recomposeContextAfterMemberChange(context, target, { role: input.role, status: target.status });
    const projectedRow = target.role === input.role ? target : { ...target, role: input.role };
    const member = await projectMemberInTx(tx, {
        context: projectionContext, membershipId: target.id, row: projectedRow, supporterEnabled: input.supporterEnabled,
    });
    return member ? { ok: true, value: member } : denied("membership_not_found");
}

function setTeamMemberStatusForActorInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; actorAccountId: string; membershipId: string;
        status: typeof TeamMembershipStatus.suspended; authentication?: TeamOperationAuthenticationContext; supporterEnabled?: boolean }>,
): Promise<TeamMemberServiceResult<TeamMembershipV1>>;
function setTeamMemberStatusForActorInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; actorAccountId: string; membershipId: string;
        status: typeof TeamMembershipStatus.active; approveSeat?: boolean; authentication?: TeamOperationAuthenticationContext; supporterEnabled?: boolean }>,
): Promise<TeamMemberServiceResult<TeamMembershipV1> | TeamMemberSeatPending | TeamGrowthRefusal>;
async function setTeamMemberStatusForActorInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        membershipId: string;
        status: TeamMembershipStatus;
        approveSeat?: boolean;
        authentication?: TeamOperationAuthenticationContext;
        supporterEnabled?: boolean;
    }>,
): Promise<TeamMemberServiceResult<TeamMembershipV1> | TeamMemberSeatPending | TeamGrowthRefusal> {
    const recheckAdmission = await acquireTeamMembershipAccountAdmissionInTx(tx, { teamId: input.teamId, accountIds: [input.actorAccountId], membershipIds: [input.membershipId], membershipChange: { kind: "teamMembership", teamId: input.teamId } });
    await acquireTeamMutationLockInTx(tx, input.teamId);
    await recheckAdmission();
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const context = authorized.value;

    const target = await readMembershipRowInTx(tx, input);
    if (!target) return denied("membership_not_found");

    const authority = resolveMemberAdministrationAuthority({
        context,
        target,
        requiresNativeLifecycle: true,
    });
    if (!authority.permitted) return denied(authority.denial);
    const qualified = await qualifyTeamViewerInTx(tx, { context, authentication: input.authentication });
    if (!qualified.ok) return qualified;

    if (target.status !== input.status) {
        if (input.status === TeamMembershipStatus.active) {
            const now = await readTransactionDatabaseTime(tx);
            const paid = hasActiveTeamPlan(context.team, now);
            if (paid) {
                if (isSeatedTeamRole(target.role)) {
                    return await queueTeamSeatRequestInTx(tx, {
                        teamId: input.teamId, accountId: target.accountId, requestedRole: target.role,
                        historyAccess: sessionHistoryAccessOf(target.sessionAccessStartsAt),
                        team: context.team,
                        seatApproved: approvesTeamSeat(context, input),
                    });
                }
            }
            const refusal = await assertTeamCanReactivateMemberInTx(tx, {
                teamId: input.teamId, now, role: target.role, teamPlan: context.team,
            });
            if (refusal) return refusal;
        }
        // Ordinary administration may not revoke the final owner's access. This
        // is the routine path only: security offboarding revokes through the
        // Account lifecycle owner and deliberately leaves `ownerRequired` behind
        // rather than retaining unsafe access.
        if (input.status === TeamMembershipStatus.suspended
            && await wouldStrandTeamInTx(tx, { target, activeOwnerCount: context.activeOwnerCount })) {
            return denied("team_owner_transfer_required");
        }
        if (input.status === TeamMembershipStatus.suspended) {
            const custodyRefusal = target.accountId === context.actorAccountId ? await readTeamArtifactCustodyRefusalInTx(tx, {
                teamId: input.teamId, accountId: target.accountId,
            }) : null;
            if (custodyRefusal) return handoffRequired(custodyRefusal);
        }
        await setTeamMembershipStatusInTx(tx, {
            teamId: input.teamId,
            membershipId: target.id,
            accountId: target.accountId,
            status: input.status,
        });
        await publishTeamChangedInTx(tx, { teamId: input.teamId });
    }

    const projectionContext = target.status === input.status
        ? context
        : recomposeContextAfterMemberChange(context, target, { role: target.role, status: input.status });
    const projectedRow = target.status === input.status ? target : { ...target, status: input.status };
    const member = await projectMemberInTx(tx, {
        context: projectionContext, membershipId: target.id, row: projectedRow, supporterEnabled: input.supporterEnabled,
    });
    return member ? { ok: true, value: member } : denied("membership_not_found");
}

/**
 * Suspension changes exactly one column. It removes effective Team and Group
 * access immediately while preserving the lifetime id, role, Group rows, history
 * horizons, and member-targeted grants, so reactivation restores only the access
 * those retained facts still imply.
 */
export function suspendTeamMemberForActorInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; actorAccountId: string; membershipId: string; authentication?: TeamOperationAuthenticationContext; supporterEnabled?: boolean }>,
): Promise<TeamMemberServiceResult<TeamMembershipV1>> {
    return setTeamMemberStatusForActorInTx(tx, { ...input, status: TeamMembershipStatus.suspended });
}

export function reactivateTeamMemberForActorInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; actorAccountId: string; membershipId: string; approveSeat?: boolean; authentication?: TeamOperationAuthenticationContext; supporterEnabled?: boolean }>,
): Promise<TeamMemberServiceResult<TeamMembershipV1> | TeamMemberSeatPending | TeamGrowthRefusal> {
    return setTeamMemberStatusForActorInTx(tx, { ...input, status: TeamMembershipStatus.active });
}

/**
 * Removal ends the membership lifetime.
 *
 * Group memberships, their external contributions, and membership-lifetime
 * grants cascade from the deleted row, which is why rejoining mints a genuinely
 * new lifetime and cannot resurrect old member-specific access. Session
 * authorship and other immutable history are untouched.
 *
 * An already-absent lifetime answers `unchanged` for an authorized manager, so a
 * retried confirmation reads as success rather than a failure; the authorization
 * check still runs first, so the answer discloses nothing.
 */
type TeamMemberRemovalInput = Readonly<{
    teamId: string; actorAccountId: string; membershipId?: string; authentication?: TeamOperationAuthenticationContext;
}>;

export async function removeTeamMemberForActor(input: TeamMemberRemovalInput): Promise<TeamMemberServiceResult<TeamMemberRemoveResultV1>> {
    return await inTx(tx => removeTeamMemberForActorInTx(tx, input), { isolationLevel: "ReadCommitted" });
}

export async function removeTeamMemberForActorInTx(
    tx: Tx,
    input: TeamMemberRemovalInput,
): Promise<TeamMemberServiceResult<TeamMemberRemoveResultV1>> {
    const recheckAdmission = await acquireTeamMembershipAccountAdmissionInTx(tx, { teamId: input.teamId, accountIds: [input.actorAccountId], membershipIds: input.membershipId ? [input.membershipId] : [], membershipChange: { kind: "teamMembership", teamId: input.teamId } });
    await acquireTeamMutationLockInTx(tx, input.teamId);
    await recheckAdmission();
    const context = await resolveTeamActorContextInTx(tx, input);
    if (!context) return denied("team_not_found");
    const selfRemoval = input.membershipId === undefined || input.membershipId === context.membership?.id;
    if (!selfRemoval && !context.readsTeamForRecovery) return denied("team_not_found");

    const membershipId = input.membershipId ?? context.membership?.id;
    if (!membershipId) return denied("team_not_found");
    const target = await readMembershipRowInTx(tx, { teamId: input.teamId, membershipId });
    if (!target) {
        if (context.team.archivedAt !== null) return denied("team_archived");
        if (!context.teamCapabilities.manageMembers) return denied("team_forbidden");
        const qualified = await qualifyTeamViewerInTx(tx, { context, authentication: input.authentication });
        if (!qualified.ok) return qualified;
        return { ok: true, value: { status: "unchanged" } };
    }

    if (selfRemoval) {
        const decision = resolveTeamLeaveDecision({
            accountStatus: context.accountStatus,
            membership: { role: target.role, status: target.status, managedExternally: isExternallyManagedMembership(target) },
            activeOwnerCount: context.activeOwnerCount,
            teamArchivedAt: context.team.archivedAt,
        });
        if (!decision.permitted) return denied(decision.error);
    } else {
        const authority = resolveMemberAdministrationAuthority({ context, target, requiresNativeLifecycle: true });
        if (!authority.permitted) return denied(authority.denial);
    }
    const qualified = await qualifyTeamViewerInTx(tx, { context, authentication: input.authentication });
    if (!qualified.ok) return qualified;
    if (!selfRemoval && await wouldStrandTeamInTx(tx, { target, activeOwnerCount: context.activeOwnerCount })) return denied("team_owner_transfer_required");
    // Someone's own step waits for a key handoff. A manager's step always proceeds: the items stay locked until the person is back.
    const custodyRefusal = selfRemoval ? await readTeamArtifactCustodyRefusalInTx(tx, {
        teamId: input.teamId, accountId: target.accountId,
    }) : null;
    if (custodyRefusal) return handoffRequired(custodyRefusal);

    await withTeamSessionAccessEffectsInTx(tx, {
        teamId: input.teamId, accountIds: [target.accountId],
        change: { kind: "teamMembership", teamId: input.teamId },
    }, async () => {
        await revokeTeamCredentialExternalApiKeysForMembershipInTx(tx, {
            teamId: input.teamId,
            membershipId: target.id,
            actor: { kind: "account", accountId: input.actorAccountId },
        });
        await revokeTeamCredentialAudienceForMembershipInTx(tx, {
            teamId: input.teamId,
            teamMembershipId: target.id,
            accountId: target.accountId,
            actor: { kind: "account", accountId: input.actorAccountId },
        });
        const confirmingSeats = await tx.teamSeatRequest.updateMany({
            where: { teamId: input.teamId, accountId: target.accountId, status: "pending_confirmation" },
            data: { status: "cancelled" },
        });
        if (confirmingSeats.count === 0) {
            await tx.teamSeatRequest.updateMany({
                where: { teamId: input.teamId, accountId: target.accountId, status: "pending_approval" },
                data: { status: "cancelled" },
            });
        }
        await endTeamPlanForMemberInTx(tx, target.accountId, input.teamId);
        await tx.teamMembership.delete({ where: { id: target.id } });
        if (confirmingSeats.count > 0) {
            await scheduleReleasedTeamSeatInTx(tx, input.teamId);
        } else if (target.status === "active" && isSeatedTeamRole(target.role)) {
            scheduleTeamSeatSyncInTx(tx, input.teamId);
        }
        await recordHomeAdministrationEventInTx(tx, {
            actor: { kind: "account", accountId: input.actorAccountId },
            target: { kind: "account", id: target.accountId },
            detail: { action: "teams.members.remove", summary: { teamId: input.teamId, membershipId: target.id, teamName: context.team.name } },
        });
    });
    await publishTeamChangedInTx(tx, {
        teamId: input.teamId,
        additionalAccountIds: [target.accountId],
    });
    return { ok: true, value: { status: "removed", membershipId: target.id } };
}

/**
 * The explicit management-source conversion.
 *
 * Binding is deliberate in both directions: a reconciler never seizes a native
 * membership, and a source never loses one silently. The lifetime, role, status,
 * and horizon are preserved throughout — only which owner may change them moves.
 *
 * The Lane 03 identity check is the real gate for binding: an exact provisioned
 * identity in that source must already resolve to this Account, and it must not
 * already own a different membership. Without one there is nothing to manage
 * through, which is a conflict rather than a permission problem.
 */
export async function setTeamMemberManagementForActorInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        actorAccountId: string;
        membershipId: string;
        management: TeamMemberManagementTargetV1;
        authentication?: TeamOperationAuthenticationContext;
        supporterEnabled?: boolean;
    }>,
): Promise<TeamMemberServiceResult<TeamMembershipV1>> {
    const recheckAdmission = await acquireTeamMembershipAccountAdmissionInTx(tx, { teamId: input.teamId, accountIds: [input.actorAccountId], membershipIds: [input.membershipId], membershipChange: { kind: "teamMembership", teamId: input.teamId } });
    await acquireTeamMutationLockInTx(tx, input.teamId);
    await recheckAdmission();
    const authorized = await resolveTeamViewerContextInTx(tx, input);
    if (!authorized.ok) return authorized;
    const context = authorized.value;

    const target = await readMembershipRowInTx(tx, input);
    if (!target) return denied("membership_not_found");

    const authority = resolveMemberAdministrationAuthority({
        context,
        target,
        requiresNativeLifecycle: false,
    });
    if (!authority.permitted) return denied(authority.denial);
    const qualified = await qualifyTeamViewerInTx(tx, { context, authentication: input.authentication });
    if (!qualified.ok) return qualified;

    const current = await tx.teamProvisionedIdentity.findUnique({
        where: { teamMembershipId: target.id },
        select: { id: true, directorySourceId: true, state: true },
    });
    const currentIdentityConnectionManagement = await tx.teamMembershipIdentityConnectionManagement.findUnique({
        where: { teamMembershipId: target.id },
        select: { teamMembershipId: true },
    });

    let nextIdentityId: string | null = null;
    let changesManagement = current !== null || currentIdentityConnectionManagement !== null;
    if (input.management.kind === "directory_source") {
        const { directorySourceId } = input.management;
        changesManagement = current?.directorySourceId !== directorySourceId;
        if (changesManagement) {
            const source = await tx.teamDirectorySource.findUnique({
                where: { id: directorySourceId },
                select: { id: true, teamId: true, state: true, activeReconcileRunId: true },
            });
            if (
                !source
                || source.teamId !== input.teamId
                || source.state !== "active"
                || source.activeReconcileRunId !== null
            ) return denied("management_conflict");

            const identity = await tx.teamProvisionedIdentity.findFirst({
                where: {
                    directorySourceId,
                    boundAccountId: target.accountId,
                    ...MANAGEMENT_TRANSFER_IDENTITY_WHERE,
                },
                select: { id: true },
            });
            if (!identity) return denied("management_conflict");
            nextIdentityId = identity.id;
        }
    }

    if (changesManagement) {
        await withTeamSessionAccessEffectsInTx(tx, {
            teamId: input.teamId,
            accountIds: [target.accountId],
        }, async (sessionAccessImpacts) => {
            if (current) {
                await tx.teamProvisionedIdentity.update({
                    where: { id: current.id },
                    data: { teamMembershipId: null, teamMembershipTeamId: null },
                    select: { id: true },
                });
            }
            if (currentIdentityConnectionManagement) {
                await tx.teamMembershipIdentityConnectionManagement.delete({
                    where: { teamMembershipId: target.id },
                    select: { teamMembershipId: true },
                });
            }
            if (nextIdentityId) {
                await tx.teamProvisionedIdentity.update({
                    where: { id: nextIdentityId },
                    data: { teamMembershipId: target.id, teamMembershipTeamId: input.teamId },
                    select: { id: true },
                });
            }
            if (current) {
                await withdrawIneligibleDirectoryGroupContributionsInTx(tx, {
                    teamId: input.teamId,
                    teamMembershipId: target.id,
                    accountId: target.accountId,
                    directorySourceId: current.directorySourceId,
                    releasedIdentityState: current.state,
                    sessionAccessImpacts,
                });
            }
            await publishTeamChangedInTx(tx, { teamId: input.teamId });
        });
    }

    const member = await projectMemberInTx(tx, { context, membershipId: target.id, supporterEnabled: input.supporterEnabled });
    return member ? { ok: true, value: member } : denied("membership_not_found");
}
