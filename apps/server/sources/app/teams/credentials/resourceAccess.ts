import { SEATED_TEAM_ROLE_WHERE, resolveTeamMembershipContextsInTx, type TeamMembershipLifetimeContext } from "../memberships/effectiveMembership";
import { requiresPaidTeamSeat } from '../memberships/teamGrowth';
import {
    resolveTeamGroupMembershipContextsInTx,
    resolveTeamGroupMembershipsForAccountsInTx,
    type TeamGroupMembershipLifetimeContext,
} from "../groups/effectiveGroupMembership";
import type { Tx } from "@/storage/inTx";
import type { AccountStatus, TeamRole } from '@/storage/enums.generated';
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { TEAM_CREDENTIAL_ROUTES_V1, type TeamCredentialRouteV1, type TeamCredentialDeliveryPolicyV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { readTeamCredentialAllowedRoutes, readTeamCredentialDeliveryConfiguration } from './resourceDeliveryRead';
import { resourceGrantMembershipSqlPredicate, resolveResourceGrantMatchedContributionsFromFacts, resolveTeamResourceGrantMatchedContributionsFromFacts, type ResourceGrantTeamPrincipal } from '../resourceGrantAccess';

export type TeamCredentialMatchedGrant = ResourceGrantTeamPrincipal | Readonly<{ kind: 'account'; accountId: string }>;

export async function admitAccountCredentialResourceCustodianInTx(tx: Tx, input: Readonly<{
    custodianAccountId: string | null;
    actorAccountId: string;
}>): Promise<boolean> {
    if (input.custodianAccountId !== input.actorAccountId) return false;
    return (await tx.account.findUnique({
        where: { id: input.actorAccountId },
        select: { status: true },
    }))?.status === 'active';
}

/** One credential-resource seat decision shared by audience and custodian reads. */
export function requiresTeamCredentialSeat(
    team: Readonly<{ paidSeats: number; planEndsAt: Date | null }>, role: TeamRole,
): boolean {
    return requiresPaidTeamSeat(team, role, new Date());
}

/**
 * A caller who is neither in the resource's Team nor its custodian cannot tell
 * the resource from a missing one, so its refusal is `resource_not_found`.
 * Team members and the custodian keep the precise refusal.
 */
export function isTeamCredentialResourceOutsider(input: Readonly<{
    actor: Readonly<{ membership: unknown }> | null;
    custodianAccountId: string | null;
    actorAccountId: string;
}>): boolean {
    return input.custodianAccountId !== input.actorAccountId && !input.actor?.membership;
}

type TeamCredentialUse = 'armed_automation';

export type TeamCredentialEntitlementInput = Readonly<{
    resource: Readonly<{
        id: string;
        teamId: string | null;
        custodianAccountId: string;
        revision: number;
        enabled: boolean;
        disclosureCeiling: string;
        allMembersDeliveryMode: string | null;
        allMembersAllowTeamAutomations?: boolean;
        groupGrants: readonly Readonly<{ teamGroupId: string; deliveryMode: string; allowTeamAutomations?: boolean }>[];
        memberGrants: readonly Readonly<{ teamMembershipId: string; deliveryMode: string; allowTeamAutomations?: boolean }>[];
        accountGrants?: readonly Readonly<{ accountId: string; deliveryMode: string; account: Readonly<{ status: AccountStatus }> }>[];
        custodianAccount?: Readonly<{ status: AccountStatus }>;
        team: Readonly<{ paidSeats: number; planEndsAt: Date | null }> | null;
    }>;
    accountId?: string;
    membership: TeamMembershipLifetimeContext | null;
    custodianMembership: TeamMembershipLifetimeContext | null;
    groupMemberships: readonly TeamGroupMembershipLifetimeContext[];
    purpose?: TeamCredentialUse;
}>;

export type TeamCredentialEntitlementDecision =
    | Readonly<{
        ok: true;
        resourceId: string;
        resourceRevision: number;
        matchedGrants: readonly TeamCredentialMatchedGrant[];
        deliveryPolicy: TeamCredentialDeliveryPolicyV1;
        allowedRoutes: readonly TeamCredentialRouteV1[];
        mayBroker: boolean;
        mayReceiveDirect: boolean;
    }>
    | Readonly<{ ok: false; reason: "access_removed" | "disabled" | "resource_corrupt" | "source_owner_required" | "team_seat_required" }>;

/** Matched audiences retain unavailable source/configuration rows in their catalog. */
export function isTeamCredentialEntitlementCatalogVisible(entitlement: TeamCredentialEntitlementDecision): boolean {
    return entitlement.ok || entitlement.reason === 'resource_corrupt' || entitlement.reason === 'source_owner_required';
}

/** External API keys reach the provider through the sharing computer, so only a brokered grant may use one. */
export function mayUseTeamCredentialExternalApiKey(entitlement: TeamCredentialEntitlementDecision): boolean {
    return entitlement.ok && entitlement.mayBroker;
}

/** One eligibility projection for recipient pages and scalar metadata counts.
 * Principal arms start at their existing indexes. Custodian withdrawal is tested
 * against the resource's own Team, retaining the same unavailable-source row as
 * projectTeamCredentialEntitlement without expanding one predicate per Team.
 * The caller supplies the resource table as alias `a`.
 */
export function teamCredentialRecipientCatalogSql(input: Readonly<{
    accountId: string; teamIds: readonly string[]; resourceId?: string; includeAccountShares?: true;
    includeOwnBrokeredTeamShares?: true;
}>): ReturnType<typeof prismaRuntime.sql> {
    const sql = prismaRuntime.sql;
    if (input.teamIds.length === 0 && !input.includeAccountShares) return sql`1 = 0`;
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const identifier = (name: string) => prismaRuntime.raw(provider === 'mysql'
        ? `\`${name.replaceAll('`', '``')}\`` : `"${name.replaceAll('"', '""')}"`);
    const column = (alias: string, name: string) => sql`${identifier(alias)}.${identifier(name)}`;
    const members = identifier('TeamMembership');
    const accounts = identifier('Account');
    const teams = identifier('Team');
    const resources = identifier('TeamCredentialResource');
    const otherCustodian = sql`${column('a', 'custodianAccountId')} <> ${input.accountId}`;
    // A custodian gets their own Team route only through a matching brokered grant.
    const recipientGrant = (alias: string, field: string) => {
        const mode = column(alias, field);
        return sql`(${otherCustodian}
            OR ${mode} IN (${'brokered'}, ${'both'}) OR ${mode} LIKE ${'%"brokered"%'})`;
    };
    const member = resourceGrantMembershipSqlPredicate({ actorAccountId: input.accountId,
        membershipAlias: 'm', accountAlias: 'c', teamAlias: 't', principal: 'member' });
    const teamMember = resourceGrantMembershipSqlPredicate({ actorAccountId: input.accountId,
        membershipAlias: 'm', accountAlias: 'c', teamAlias: 't', principal: 'team' });
    const custodian = resourceGrantMembershipSqlPredicate({ actorAccountId: column('a', 'custodianAccountId'),
        membershipAlias: 'cm', accountAlias: 'cc', teamAlias: 'ct', principal: 'member' });
    const now = new Date();
    const seatedOrFree = sql`(${column('t', 'paidSeats')} <= 0
        OR (${column('t', 'planEndsAt')} IS NOT NULL AND ${column('t', 'planEndsAt')} <= ${now})
        OR ${column('m', 'role')} <> ${SEATED_TEAM_ROLE_WHERE.role.not})`;
    const teamAudience = input.teamIds.length === 0 ? sql`1 = 0` : sql`${column('a', 'teamId')} IN (${prismaRuntime.join([...input.teamIds])})
        AND (${column('a', 'enabled')} = ${true} OR NOT EXISTS (
            SELECT 1 FROM ${members} cm
            JOIN ${accounts} cc ON ${column('cc', 'id')} = ${column('cm', 'accountId')}
            JOIN ${teams} ct ON ${column('ct', 'id')} = ${column('cm', 'teamId')}
            WHERE ${column('cm', 'teamId')} = ${column('a', 'teamId')} AND ${custodian}
        ))
        ${input.includeOwnBrokeredTeamShares ? sql`AND (${otherCustodian}
            OR ${column('a', 'sourceBindingJson')} LIKE ${'%"kind":"connected_account"%'}
            OR ${column('a', 'sourceBindingJson')} LIKE ${'%"kind":"connected_pool"%'})` : sql`AND ${otherCustodian}`}
        AND ${column('a', 'id')} IN (
            SELECT ${column('r', 'id')} FROM ${members} m
            JOIN ${accounts} c ON ${column('c', 'id')} = ${column('m', 'accountId')}
            JOIN ${teams} t ON ${column('t', 'id')} = ${column('m', 'teamId')}
            JOIN ${resources} r ON ${column('r', 'teamId')} = ${column('m', 'teamId')}
            WHERE ${teamMember} AND ${seatedOrFree} AND ${column('r', 'allMembersDeliveryMode')} IS NOT NULL
                ${input.includeOwnBrokeredTeamShares ? sql`AND ${recipientGrant('r', 'allMembersDeliveryMode')}` : sql``}
            UNION ALL
            SELECT ${column('g', 'resourceId')} FROM ${members} m
            JOIN ${accounts} c ON ${column('c', 'id')} = ${column('m', 'accountId')}
            JOIN ${teams} t ON ${column('t', 'id')} = ${column('m', 'teamId')}
            JOIN ${identifier('TeamGroupMembership')} gm ON ${column('gm', 'teamMembershipId')} = ${column('m', 'id')}
                AND ${column('gm', 'teamId')} = ${column('m', 'teamId')}
            JOIN ${identifier('TeamGroup')} gr ON ${column('gr', 'id')} = ${column('gm', 'teamGroupId')}
                AND ${column('gr', 'teamId')} = ${column('m', 'teamId')}
            JOIN ${identifier('TeamCredentialGroupGrant')} g ON ${column('g', 'teamGroupId')} = ${column('gr', 'id')}
            JOIN ${resources} r ON ${column('r', 'id')} = ${column('g', 'resourceId')}
                AND ${column('r', 'teamId')} = ${column('m', 'teamId')}
            WHERE ${member} AND ${seatedOrFree} AND ${column('gr', 'archivedAt')} IS NULL
                ${input.includeOwnBrokeredTeamShares ? sql`AND ${recipientGrant('g', 'deliveryMode')}` : sql``}
            UNION ALL
            SELECT ${column('g', 'resourceId')} FROM ${members} m
            JOIN ${accounts} c ON ${column('c', 'id')} = ${column('m', 'accountId')}
            JOIN ${teams} t ON ${column('t', 'id')} = ${column('m', 'teamId')}
            JOIN ${identifier('TeamCredentialMemberGrant')} g ON ${column('g', 'teamMembershipId')} = ${column('m', 'id')}
            JOIN ${resources} r ON ${column('r', 'id')} = ${column('g', 'resourceId')}
                AND ${column('r', 'teamId')} = ${column('m', 'teamId')}
            WHERE ${member} AND ${seatedOrFree} ${input.includeOwnBrokeredTeamShares ? sql`AND ${recipientGrant('g', 'deliveryMode')}` : sql``}
        )`;
    const accountAudience = input.includeAccountShares ? sql`OR (
        ${column('a', 'teamId')} IS NULL
        AND ${otherCustodian}
        AND (${column('a', 'enabled')} = ${true} OR NOT EXISTS (
            SELECT 1 FROM ${accounts} cc
            WHERE ${column('cc', 'id')} = ${column('a', 'custodianAccountId')} AND ${column('cc', 'status')} = ${'active'}
        ))
        AND ${column('a', 'id')} IN (
            SELECT ${column('g', 'resourceId')} FROM ${identifier('TeamCredentialAccountGrant')} g
            JOIN ${accounts} c ON ${column('c', 'id')} = ${column('g', 'accountId')}
            WHERE ${column('g', 'accountId')} = ${input.accountId} AND ${column('c', 'status')} = ${'active'}
        )
    )` : sql``;
    return sql`(${teamAudience} ${accountAudience})
        ${input.resourceId === undefined ? sql`` : sql`AND ${column('a', 'id')} = ${input.resourceId}`}`;
}

export const TEAM_CREDENTIAL_ACCOUNT_GRANT_ENTITLEMENT_SELECT = {
    accountId: true, deliveryMode: true, account: { select: { status: true } },
} as const;

export const TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT = {
    id: true, teamId: true, custodianAccountId: true, revision: true, enabled: true,
    disclosureCeiling: true, allMembersDeliveryMode: true, allMembersAllowTeamAutomations: true,
    team: { select: { paidSeats: true, planEndsAt: true } },
    accountGrants: { select: TEAM_CREDENTIAL_ACCOUNT_GRANT_ENTITLEMENT_SELECT },
    custodianAccount: { select: { status: true } },
    groupGrants: { select: { teamGroupId: true, deliveryMode: true, allowTeamAutomations: true } },
    memberGrants: { select: { teamMembershipId: true, deliveryMode: true, allowTeamAutomations: true } },
} as const;

/** Resolve current database authority using an already-loaded resource row in the same transaction. */
export async function resolveTeamCredentialEntitlementForResourceInTx(
    tx: Tx,
    input: Readonly<{ resource: TeamCredentialEntitlementInput['resource']; accountId: string; purpose?: TeamCredentialUse }>,
): Promise<TeamCredentialEntitlementDecision> {
    const entitlements = await resolveTeamCredentialEntitlementsForResourceInTx(tx, {
        resource: input.resource, accountIds: [input.accountId], purpose: input.purpose,
    });
    return entitlements.get(input.accountId)!;
}

/** One current resource and membership fact set, with the existing decision per recipient. */
export async function resolveTeamCredentialEntitlementsForResourceInTx(
    tx: Tx,
    input: Readonly<{ resource: TeamCredentialEntitlementInput['resource']; accountIds: readonly string[]; purpose?: TeamCredentialUse }>,
): Promise<Map<string, TeamCredentialEntitlementDecision>> {
    const accountIds = [...new Set(input.accountIds)];
    if (accountIds.length === 0) return new Map();
    const { resource } = input;
    if (resource.teamId === null) {
        return new Map(accountIds.map(accountId => [accountId, projectTeamCredentialEntitlement({
            resource, accountId, membership: null, custodianMembership: null, groupMemberships: [], purpose: input.purpose,
        })]));
    }
    const membershipsByAccount = new Map<string, TeamMembershipLifetimeContext>();
    for (const chunk of portableQueryChunks({
        values: [...new Set([...accountIds, resource.custodianAccountId])], bindingsPerValue: 1, fixedBindings: 2,
    })) {
        const memberships = await resolveTeamMembershipContextsInTx(tx, {
            where: { teamId: resource.teamId, accountId: { in: [...chunk] } },
        });
        for (const membership of memberships) membershipsByAccount.set(membership.accountId, membership);
    }
    const effectiveAccountIds = accountIds.filter(accountId => membershipsByAccount.get(accountId)?.effective);
    const groups = resource.groupGrants.length === 0 ? [] : await resolveTeamGroupMembershipsForAccountsInTx(tx, {
        teamId: resource.teamId, credentialResourceId: resource.id, accountIds: effectiveAccountIds,
    });
    const groupsByAccount = new Map<string, TeamGroupMembershipLifetimeContext[]>();
    for (const group of groups) {
        const memberships = groupsByAccount.get(group.accountId) ?? [];
        memberships.push(group);
        groupsByAccount.set(group.accountId, memberships);
    }
    return new Map(accountIds.map(accountId => [accountId, projectTeamCredentialEntitlement({
        resource,
        membership: membershipsByAccount.get(accountId) ?? null,
        custodianMembership: membershipsByAccount.get(resource.custodianAccountId) ?? null,
        groupMemberships: groupsByAccount.get(accountId) ?? [],
        purpose: input.purpose,
    })]));
}

/** Read the exact current audience of several requested resource uses in one transaction. */
export async function resolveTeamCredentialEntitlementsForResourcesInTx(
    tx: Tx,
    uses: readonly Readonly<{ resource: TeamCredentialEntitlementInput['resource']; accountId: string; purpose?: TeamCredentialUse }>[],
): Promise<readonly TeamCredentialEntitlementDecision[]> {
    const teamAccountKey = (teamId: string, accountId: string) => `${teamId}\u0000${accountId}`;
    const wantedMemberships = new Map<string, { teamId: string; accountId: string }>();
    for (const { resource, accountId } of uses) {
        if (resource.teamId === null) continue;
        for (const id of [accountId, resource.custodianAccountId]) {
            wantedMemberships.set(teamAccountKey(resource.teamId, id), { teamId: resource.teamId, accountId: id });
        }
    }
    const memberships = new Map<string, TeamMembershipLifetimeContext>();
    for (const chunk of portableQueryChunks({ values: [...wantedMemberships.values()], bindingsPerValue: 2, fixedBindings: 2 })) {
        const rows = await resolveTeamMembershipContextsInTx(tx, { where: { OR: [...chunk] } });
        for (const row of rows) memberships.set(teamAccountKey(row.teamId, row.accountId), row);
    }

    const wantedGroups = new Map<string, { teamMembershipId: string; teamGroupId: string }>();
    for (const { resource, accountId } of uses) {
        if (resource.teamId === null) continue;
        const membership = memberships.get(teamAccountKey(resource.teamId, accountId));
        if (!membership?.effective) continue;
        for (const { teamGroupId } of resource.groupGrants) {
            wantedGroups.set(`${membership.teamMembershipId}\u0000${teamGroupId}`, {
                teamMembershipId: membership.teamMembershipId, teamGroupId,
            });
        }
    }
    const groups = new Map<string, TeamGroupMembershipLifetimeContext[]>();
    for (const chunk of portableQueryChunks({ values: [...wantedGroups.values()], bindingsPerValue: 2, fixedBindings: 2 })) {
        const rows = await resolveTeamGroupMembershipContextsInTx(tx, { where: { OR: [...chunk] } });
        for (const row of rows) {
            const key = teamAccountKey(row.teamId, row.accountId);
            const matching = groups.get(key) ?? [];
            matching.push(row);
            groups.set(key, matching);
        }
    }

    return uses.map(({ resource, accountId, purpose }) => {
        if (resource.teamId === null) {
            return projectTeamCredentialEntitlement({
                resource, accountId, membership: null, custodianMembership: null, groupMemberships: [], purpose,
            });
        }
        const key = teamAccountKey(resource.teamId, accountId);
        return projectTeamCredentialEntitlement({
            resource,
            membership: memberships.get(key) ?? null,
            custodianMembership: memberships.get(teamAccountKey(resource.teamId, resource.custodianAccountId)) ?? null,
            groupMemberships: groups.get(key) ?? [],
            purpose,
        });
    });
}

/** Resolve current database authority in the transaction that admits resource use. */
export async function resolveTeamCredentialEntitlementInTx(
    tx: Tx,
    input: Readonly<{ resourceId: string; accountId: string; purpose?: TeamCredentialUse }>,
): Promise<TeamCredentialEntitlementDecision> {
    const entitlements = await resolveTeamCredentialEntitlementsInTx(tx, {
        resourceId: input.resourceId, accountIds: [input.accountId], purpose: input.purpose,
    });
    return entitlements.get(input.accountId)!;
}

/** One current resource and membership fact set, with the existing decision per recipient. */
export async function resolveTeamCredentialEntitlementsInTx(
    tx: Tx,
    input: Readonly<{ resourceId: string; accountIds: readonly string[]; purpose?: TeamCredentialUse }>,
): Promise<Map<string, TeamCredentialEntitlementDecision>> {
    const accountIds = [...new Set(input.accountIds)];
    if (accountIds.length === 0) return new Map();
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT,
    });
    if (!resource) return new Map(accountIds.map(accountId => [accountId, { ok: false, reason: "access_removed" }]));
    return resolveTeamCredentialEntitlementsForResourceInTx(tx, { resource, accountIds, purpose: input.purpose });
}

/** Current audience entitlement only; source readiness and Session policy remain required. */
export function projectTeamCredentialEntitlement(
    input: TeamCredentialEntitlementInput,
): TeamCredentialEntitlementDecision {
    const { resource, custodianMembership } = input;

    const teamCandidates = [
        ...(resource.allMembersDeliveryMode === null ? [] : [{
            source: { kind: "team" } as const,
            mode: resource.allMembersDeliveryMode,
            allowTeamAutomations: resource.allMembersAllowTeamAutomations,
        }]),
        ...resource.groupGrants.map(grant => ({
            source: { kind: "team_group", teamGroupId: grant.teamGroupId } as const,
            mode: grant.deliveryMode,
            allowTeamAutomations: grant.allowTeamAutomations,
        })),
        ...resource.memberGrants.map(grant => ({
            source: { kind: "team_member", teamMembershipId: grant.teamMembershipId } as const,
            mode: grant.deliveryMode,
            allowTeamAutomations: grant.allowTeamAutomations,
        })),
    ];
    const accountCandidates = (resource.accountGrants ?? []).map(grant => ({
        source: { kind: 'account', accountId: grant.accountId } as const,
        mode: grant.deliveryMode,
        active: grant.account.status === 'active',
    }));
    const candidates = resource.teamId === null ? accountCandidates : teamCandidates;
    const matched = new Set<(typeof candidates)[number]>(resource.teamId === null
        ? (input.accountId && input.purpose !== 'armed_automation'
            ? resolveResourceGrantMatchedContributionsFromFacts(accountCandidates.map(candidate => ({
                principal: { ...candidate.source, active: candidate.active }, contribution: candidate,
            })), input.accountId)
            : [])
        : resolveTeamResourceGrantMatchedContributionsFromFacts({
            teamId: resource.teamId, membership: input.membership, groupMemberships: input.groupMemberships,
            grants: teamCandidates
                .filter(candidate => input.purpose !== 'armed_automation' || candidate.allowTeamAutomations === true)
                .map(candidate => ({ principal: candidate.source, contribution: candidate })),
        }));
    // Source standing and configuration are visible only to a matching audience.
    if (matched.size === 0) return { ok: false, reason: 'access_removed' };
    if (resource.teamId === null) {
        if (resource.custodianAccount?.status !== 'active') return { ok: false, reason: 'source_owner_required' };
    } else {
        if (resource.team && input.membership?.effective && requiresTeamCredentialSeat(resource.team, input.membership.role)) {
            return { ok: false, reason: 'team_seat_required' };
        }
        if (!custodianMembership?.effective || custodianMembership.teamId !== resource.teamId
            || custodianMembership.accountId !== resource.custodianAccountId) {
            return { ok: false, reason: 'source_owner_required' };
        }
    }
    if (!resource.enabled) return { ok: false, reason: "disabled" };

    const configuration = readTeamCredentialDeliveryConfiguration(resource.disclosureCeiling);
    if (!configuration.success) return { ok: false, reason: "resource_corrupt" };
    const allowed = configuration.data.policy.preferredAllowedModes;

    const matchedGrants: TeamCredentialMatchedGrant[] = [];
    const entitledRoutes = new Set<TeamCredentialRouteV1>();
    for (const candidate of candidates) {
        const routes = readTeamCredentialAllowedRoutes(candidate.mode);
        if (!routes.success || routes.data.some(route => !allowed.includes(route))) {
            return { ok: false, reason: "resource_corrupt" };
        }
        if (!matched.has(candidate)) continue;
        matchedGrants.push(candidate.source);
        for (const route of routes.data) entitledRoutes.add(route);
    }
    return {
        ok: true,
        resourceId: resource.id,
        resourceRevision: resource.revision,
        matchedGrants,
        deliveryPolicy: configuration.data.policy,
        allowedRoutes: TEAM_CREDENTIAL_ROUTES_V1.filter(route => entitledRoutes.has(route)),
        mayBroker: entitledRoutes.has('brokered'),
        mayReceiveDirect: entitledRoutes.has('direct'),
    };
}
