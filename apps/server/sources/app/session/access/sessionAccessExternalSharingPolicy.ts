import { isSessionAccessGrantIncreaseV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import type { Tx } from "@/storage/inTx";
import { AccountStatus, TeamExternalSharingPolicy, TeamMembershipStatus } from "@/storage/prisma";
import { TEAM_PRINCIPAL_ROLES_V1, isTeamPrincipalRoleV1 } from '@happier-dev/protocol/teams';
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { resolveTeamActorContextInTx, resolveTeamActorContextsInTx, type TeamActorContext } from "@/app/teams/actorContext";
import { isEffectiveTeamMembership } from "@/app/teams/memberships/effectiveMembership";
import { isPublicSessionShareActive } from "@/app/share/publicSessionSharePublication";
import type { TeamAuthenticationQualificationV1 } from '@/app/auth/entry/qualifyTeamAuthentication';

import type { ShareSubject } from "@/app/teams/shareEligibility";
import { resolveSessionGrantedAccountIdsInTx } from "./sessionRecipients";
import {
    qualifySessionTeamAuthenticationInTx,
    qualifySessionTeamAuthenticationsInTx,
    type SessionAccessAuthentication,
} from "./sessionAccessAuthentication";

export type SessionExternalSharingPolicyError =
    | "session_access_external_sharing_requires_team_admin"
    | "session_access_external_sharing_disabled"
    | "session_access_authentication_required"
    | "session_access_authentication_unavailable";

type StoredGrantValue = Readonly<{
    accessLevel: "view" | "edit" | "admin";
    canApprovePermissions: boolean;
}>;
type GrantValue = StoredGrantValue;
type StoredPublicLinkValue = Readonly<{
    expiresAt: Date | null;
    maxUses: number | null;
    useCount: number;
}>;
type PublicLinkValue = Readonly<{
    expiresAt: Date | null;
    maxUses: number | null;
    rotatesToken: boolean;
}>;

/**
 * Public-link policy applies only when a mutation admits more external use.
 * Tightening or disabling an existing publication must remain available after
 * Team policy becomes more restrictive.
 */
export function isSessionPublicLinkExternalSharingIncrease(input: Readonly<{
    previous: StoredPublicLinkValue | null;
    next: PublicLinkValue;
    now?: Date;
}>): boolean {
    const now = input.now ?? new Date();
    if (!isPublicSessionShareActive(input.next, now)) return false;
    if (!isPublicSessionShareActive(input.previous, now)) return true;
    if (input.next.rotatesToken) return true;

    const previousExpiry = input.previous!.expiresAt;
    const nextExpiry = input.next.expiresAt;
    if (previousExpiry !== null && (nextExpiry === null || nextExpiry > previousExpiry)) return true;

    const previousRemainingUses = input.previous!.maxUses === null
        ? Number.POSITIVE_INFINITY
        : Math.max(0, input.previous!.maxUses - input.previous!.useCount);
    const nextRemainingUses = input.next.maxUses === null
        ? Number.POSITIVE_INFINITY
        : Math.max(0, input.next.maxUses - input.previous!.useCount);
    return nextRemainingUses > previousRemainingUses;
}

/** External to the primary Team: another Team or Group, or an Account without effective non-guest membership. */
export async function isSubjectExternalToTeamInTx(
    tx: Tx,
    input: Readonly<{ primaryTeamId: string; subject: ShareSubject }>,
): Promise<boolean> {
    return (await classifySubjectsExternalToTeamInTx(tx, { primaryTeamId: input.primaryTeamId, subjects: [input.subject] }))[0]!;
}

function teamAccountMembershipKey(teamId: string, accountId: string): string {
    return `${teamId}\u0000${accountId}`;
}

/** The same externality decision, batched for a directory page rather than one read per Account. */
export async function classifySubjectsExternalToTeamInTx(
    tx: Tx,
    input: Readonly<{ primaryTeamId: string; subjects: readonly ShareSubject[] }>,
): Promise<readonly boolean[]> {
    const memberships = await readInternalTeamMembershipsInTx(tx, { teamIds: [input.primaryTeamId],
        accountIds: input.subjects.flatMap(subject => subject.kind === 'account' ? [subject.accountId] : []) });
    return input.subjects.map((subject) => subject.kind === 'account'
        ? !memberships.has(teamAccountMembershipKey(input.primaryTeamId, subject.accountId)) : subject.teamId !== input.primaryTeamId);
}

/** One new audience is classified against all source Teams in the deciding transaction. */
export async function classifySubjectExternalToTeamsInTx(tx: Tx, input: Readonly<{
    primaryTeamIds: readonly string[]; subject: ShareSubject;
}>): Promise<ReadonlyMap<string, boolean>> {
    const memberships = await readInternalTeamMembershipsInTx(tx, { teamIds: input.primaryTeamIds,
        accountIds: input.subject.kind === 'account' ? [input.subject.accountId] : [] });
    return new Map(input.primaryTeamIds.map(teamId => [teamId, input.subject.kind === 'account'
        ? !memberships.has(teamAccountMembershipKey(teamId, input.subject.accountId)) : input.subject.teamId !== teamId]));
}

/** Many new audiences are classified against all source Teams in one chunked set query. */
export async function classifySubjectsExternalToTeamsInTx(tx: Tx, input: Readonly<{
    primaryTeamIds: readonly string[]; subjects: readonly ShareSubject[];
}>): Promise<ReadonlyMap<ShareSubject, ReadonlyMap<string, boolean>>> {
    const uniqueTeamIds = [...new Set(input.primaryTeamIds)];
    const memberships = await readInternalTeamMembershipsInTx(tx, {
        teamIds: uniqueTeamIds,
        accountIds: input.subjects.flatMap(subject => subject.kind === 'account' ? [subject.accountId] : []),
    });
    const results = new Map<ShareSubject, ReadonlyMap<string, boolean>>();
    for (const subject of input.subjects) {
        results.set(subject, new Map(uniqueTeamIds.map(teamId => [
            teamId,
            subject.kind === 'account'
                ? !memberships.has(teamAccountMembershipKey(teamId, subject.accountId))
                : subject.teamId !== teamId,
        ])));
    }
    return results;
}

async function readInternalTeamMembershipsInTx(tx: Tx, input: Readonly<{
    teamIds: readonly string[]; accountIds: readonly string[];
}>): Promise<ReadonlySet<string>> {
    const internal = new Set<string>();
    const accountIds = [...new Set(input.accountIds)];
    if (accountIds.length === 0) return internal;
    for (const teamIds of portableQueryChunks({ values: [...new Set(input.teamIds)], bindingsPerValue: 1, fixedBindings: 3 })) {
        for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: teamIds.length + 2 })) {
            const memberships = await tx.teamMembership.findMany({
                where: { teamId: { in: [...teamIds] }, accountId: { in: [...ids] } },
                select: { teamId: true, accountId: true, status: true, role: true,
                    account: { select: { status: true } }, team: { select: { archivedAt: true } } },
            });
            for (const membership of memberships) {
                if (isTeamPrincipalRoleV1(membership.role) && isEffectiveTeamMembership({ accountStatus: membership.account.status,
                    membershipStatus: membership.status, teamArchivedAt: membership.team.archivedAt })) {
                    internal.add(teamAccountMembershipKey(membership.teamId, membership.accountId));
                }
            }
        }
    }
    return internal;
}

/**
 * The Session-scoped verdict: whether this actor may admit any external audience
 * under the primary Team's policy. It depends only on actor and Team, so a caller
 * evaluating many subjects resolves it once and pairs it with per-subject externality.
 */
export async function enforceTeamExternalSharingPolicyInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        primaryTeamId: string;
        authentication: SessionAccessAuthentication;
        /** This actor qualified for this Team earlier in the deciding transaction. */
        qualifiedTeamId?: string;
    }>,
): Promise<SessionExternalSharingPolicyError | null> {
    const context = await resolveTeamActorContextInTx(tx, {
        teamId: input.primaryTeamId,
        actorAccountId: input.actorAccountId,
    });
    const decision = teamExternalSharingDecision(context, input.qualifiedTeamId === input.primaryTeamId);
    if (decision !== 'qualify') return decision;
    const qualification = await qualifySessionTeamAuthenticationInTx(tx, {
        accountId: input.actorAccountId, team: context!.team, authentication: input.authentication,
    });
    return externalSharingQualificationError(qualification);
}

/** Same policy decision as the scalar owner, using one set of Team/credential facts. */
export async function enforceTeamsExternalSharingPolicyInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; primaryTeamIds: readonly string[]; authentication: SessionAccessAuthentication;
}>): Promise<ReadonlyMap<string, SessionExternalSharingPolicyError | null>> {
    const contexts = await resolveTeamActorContextsInTx(tx, { actorAccountId: input.actorAccountId, teamIds: input.primaryTeamIds });
    const results = new Map<string, SessionExternalSharingPolicyError | null>();
    const restricted: TeamActorContext['team'][] = [];
    for (const teamId of input.primaryTeamIds) {
        const context = contexts.get(teamId) ?? null;
        const decision = teamExternalSharingDecision(context, false);
        if (decision === 'qualify') restricted.push(context!.team);
        else results.set(teamId, decision);
    }
    if (restricted.length > 0) {
        const qualifications = await qualifySessionTeamAuthenticationsInTx(tx, { accountId: input.actorAccountId,
            teams: restricted, authentication: input.authentication });
        for (const team of restricted) {
            results.set(team.id, externalSharingQualificationError(qualifications.get(team.id)));
        }
    }
    return results;
}

function externalSharingQualificationError(qualification: TeamAuthenticationQualificationV1 | undefined): SessionExternalSharingPolicyError | null {
    return qualification?.status === 'satisfied' ? null : qualification?.status === 'authentication_required'
        ? 'session_access_authentication_required' : 'session_access_authentication_unavailable';
}

function teamExternalSharingDecision(context: TeamActorContext | null, qualified: boolean): SessionExternalSharingPolicyError | null | 'qualify' {
    if (!context || context.team.archivedAt !== null) {
        return "session_access_external_sharing_disabled";
    }
    switch (context.team.externalSharingPolicy) {
        case TeamExternalSharingPolicy.allowed:
            return null;
        case TeamExternalSharingPolicy.disabled:
            return "session_access_external_sharing_disabled";
        case TeamExternalSharingPolicy.team_admins_only: {
            if (!context.capabilities.managePolicy) {
                return "session_access_external_sharing_requires_team_admin";
            }
            return qualified ? null : 'qualify';
        }
    }
}

/** Enforce an external grant increase against the Session's current primary Team. */
export async function enforceSessionGrantExternalSharingPolicyInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        primaryTeamId: string | null;
        subject: ShareSubject;
        previous: StoredGrantValue | null;
        next: GrantValue;
        authentication: SessionAccessAuthentication;
        qualifiedTeamId?: string;
    }>,
): Promise<SessionExternalSharingPolicyError | null> {
    if (!isSessionAccessGrantIncreaseV1(input.previous, input.next)) return null;
    return enforceSessionGrantIncreasesExternalSharingPolicyInTx(tx, { ...input, subjects: [input.subject] });
}

/** Admit grant increases against one primary Team, with one classification pass across the audiences. */
export async function enforceSessionGrantIncreasesExternalSharingPolicyInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        primaryTeamId: string | null;
        subjects: readonly ShareSubject[];
        authentication: SessionAccessAuthentication;
        qualifiedTeamId?: string;
    }>,
): Promise<SessionExternalSharingPolicyError | null> {
    const { primaryTeamId, subjects } = input;
    if (!primaryTeamId || subjects.length === 0) return null;
    const external = await classifySubjectsExternalToTeamInTx(tx, { primaryTeamId, subjects });
    if (!external.includes(true)) return null;
    return enforceTeamExternalSharingPolicyInTx(tx, { ...input, primaryTeamId });
}

/** Enforce public-link creation or expansion against the Session's primary Team. */
export async function enforceSessionPublicLinkExternalSharingPolicyInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        primaryTeamId: string | null;
        previous: StoredPublicLinkValue | null;
        next: PublicLinkValue;
        now?: Date;
        authentication: SessionAccessAuthentication;
    }>,
): Promise<SessionExternalSharingPolicyError | null> {
    return input.primaryTeamId && isSessionPublicLinkExternalSharingIncrease(input) ? await enforceTeamExternalSharingPolicyInTx(tx, {
        actorAccountId: input.actorAccountId,
        primaryTeamId: input.primaryTeamId,
        authentication: input.authentication,
    }) : null;
}

/**
 * Re-evaluate the current audience as it would be classified by a proposed Team
 * context. Context itself grants nothing; this only prevents moving an already
 * externally shared Session under a policy that forbids that audience.
 */
export async function enforceSessionContextExternalSharingPolicyInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        sessionId: string;
        primaryTeamId: string | null;
        authentication: SessionAccessAuthentication;
        qualifiedTeamId: string | undefined;
    }>,
): Promise<SessionExternalSharingPolicyError | null> {
    if (!input.primaryTeamId) return null;
    const primaryTeamId = input.primaryTeamId;
    const [audienceAccountIds, publicLink, externalTeamGrant, externalGroupGrant] = await Promise.all([
        // Consume the current access owner rather than interpreting stored grant
        // rows here. Archived Teams/Groups, inactive Accounts, and expired
        // membership horizons therefore cannot become a second audience answer.
        resolveSessionGrantedAccountIdsInTx(tx, { sessionId: input.sessionId }),
        tx.publicSessionShare.findUnique({
            where: { sessionId: input.sessionId },
            select: { expiresAt: true },
        }),
        tx.sessionGrant.findFirst({
            where: { principalKind: 'team',
                sessionId: input.sessionId,
                teamId: { not: primaryTeamId },
                team: { archivedAt: null },
            },
            select: { teamId: true },
        }),
        tx.sessionGrant.findFirst({
            where: { principalKind: 'group',
                sessionId: input.sessionId,
                teamGroup: {
                    teamId: { not: primaryTeamId },
                    archivedAt: null,
                    team: { archivedAt: null },
                },
            },
            select: { teamGroupId: true },
        }),
    ]);
    const internalAccountIds = new Set<string>();
    const uniqueAudienceAccountIds = [...new Set(audienceAccountIds)];
    for (const chunk of portableQueryChunks({
        values: uniqueAudienceAccountIds,
        bindingsPerValue: 1,
        fixedBindings: 4 + TEAM_PRINCIPAL_ROLES_V1.length,
    })) {
        const memberships = await tx.teamMembership.findMany({
            where: {
                teamId: primaryTeamId,
                accountId: { in: [...chunk] },
                status: TeamMembershipStatus.active,
                role: { in: [...TEAM_PRINCIPAL_ROLES_V1] },
                account: { status: AccountStatus.active },
                team: { archivedAt: null },
            },
            select: { accountId: true },
        });
        for (const membership of memberships) {
            internalAccountIds.add(membership.accountId);
        }
    }
    // Collective grants retain their owning Team boundary even when every
    // current member happens to overlap with the proposed primary Team. Member
    // expansion alone cannot preserve that fact, so keep this policy-specific
    // classification alongside the canonical effective-account audience.
    const hasExternalAudience = externalTeamGrant !== null
        || externalGroupGrant !== null
        || isPublicSessionShareActive(publicLink)
        || audienceAccountIds.some((accountId) => !internalAccountIds.has(accountId));
    return hasExternalAudience
        ? await enforceTeamExternalSharingPolicyInTx(tx, {
            actorAccountId: input.actorAccountId,
            primaryTeamId,
            authentication: input.authentication,
            qualifiedTeamId: input.qualifiedTeamId,
        })
        : null;
}
