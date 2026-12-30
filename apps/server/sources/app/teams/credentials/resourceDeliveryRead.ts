import {
    TEAM_CREDENTIAL_ROUTES_V1,
    TeamCredentialAllowedRoutesV1Schema,
    TeamCredentialDeliveryConfigurationV1Schema,
    type TeamCredentialAllowedRoutesV1,
    type TeamCredentialDeliveryConfigurationV1,
    type TeamCredentialResourceReplacementV1,
} from '@happier-dev/protocol/teams/credentials/resourceV1';

type StoredRead<T> = Readonly<{ success: true; data: T }> | Readonly<{ success: false }>;

/** Retained disclosure ceilings remain readable; retired Team consent is unused. */
export function readTeamCredentialDeliveryConfiguration(value: string): StoredRead<TeamCredentialDeliveryConfigurationV1> {
    if (value === 'brokered_only' || value === 'direct_allowed') return { success: true, data: {
        policy: { preferredAllowedModes: value === 'brokered_only' ? ['brokered'] : ['brokered', 'direct'] },
    } };
    let decoded: unknown;
    try { decoded = JSON.parse(value); } catch { return { success: false }; }
    if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
        const { experimentalBindingConfirmations: _retiredTeamConsent, ...configuration } = decoded as Record<string, unknown>;
        decoded = configuration;
    }
    const parsed = TeamCredentialDeliveryConfigurationV1Schema.safeParse(decoded);
    return parsed.success ? { success: true, data: parsed.data } : { success: false };
}

/** Only persisted legacy grants accept the old pair-only spellings. */
export function readTeamCredentialAllowedRoutes(value: string): StoredRead<TeamCredentialAllowedRoutesV1> {
    const legacy = value === 'brokered' ? ['brokered'] : value === 'direct' ? ['direct']
        : value === 'both' ? ['brokered', 'direct'] : null;
    let decoded: unknown;
    try { decoded = legacy ?? JSON.parse(value); } catch { return { success: false }; }
    const parsed = TeamCredentialAllowedRoutesV1Schema.safeParse(decoded);
    return parsed.success ? { success: true, data: TEAM_CREDENTIAL_ROUTES_V1.filter(route => parsed.data.includes(route)) }
        : { success: false };
}

export function hasTeamCredentialNonBrokeredGrantRoute(deliveryMode: string | null): boolean {
    if (deliveryMode === null) return false;
    const routes = readTeamCredentialAllowedRoutes(deliveryMode);
    return routes.success && routes.data.some(route => route !== 'brokered');
}

/** Whether any stored grant can deliver outside the custodian's broker. Only
 * those routes read source credential material (and its revision) directly. */
export function hasTeamCredentialNonBrokeredRoute(resource: Readonly<{
    allMembersDeliveryMode: string | null;
    groupGrants: readonly Readonly<{ deliveryMode: string }>[];
    memberGrants: readonly Readonly<{ deliveryMode: string }>[];
    accountGrants?: readonly Readonly<{ deliveryMode: string }>[];
}>): boolean {
    return [resource.allMembersDeliveryMode, ...resource.groupGrants.map(grant => grant.deliveryMode),
        ...resource.memberGrants.map(grant => grant.deliveryMode),
        ...(resource.accountGrants ?? []).map(grant => grant.deliveryMode)].some(hasTeamCredentialNonBrokeredGrantRoute);
}

/** Audience ordering is meaningless; stable encoding preserves equal writes. */
export function serializeTeamCredentialAllowedRoutes(routes: TeamCredentialAllowedRoutesV1): string {
    const admitted = TeamCredentialAllowedRoutesV1Schema.parse(routes);
    return JSON.stringify(TEAM_CREDENTIAL_ROUTES_V1.filter(route => admitted.includes(route)));
}

export type TeamCredentialAudience = Pick<TeamCredentialResourceReplacementV1,
    'allMembersAllowedRoutes' | 'groupGrants' | 'memberGrants' | 'accountGrants'>;

function isDeliveryNarrowing(
    current: TeamCredentialAllowedRoutesV1 | null,
    next: Readonly<TeamCredentialAllowedRoutesV1> | null,
): boolean {
    return (next ?? []).every(route => current?.includes(route));
}

function grantsBySubject<T extends string>(
    grants: readonly Readonly<{ allowedRoutes: TeamCredentialAllowedRoutesV1 } & Record<T, string>>[],
    subject: T,
): ReadonlyMap<string, TeamCredentialAllowedRoutesV1> {
    return new Map(grants.map(grant => [grant[subject], grant.allowedRoutes]));
}

/** A withdrawal may retain or drop a route from the same grant subject. */
export function isTeamCredentialAudienceNarrowing(
    current: TeamCredentialAudience,
    next: { readonly [Key in keyof TeamCredentialAudience]: Readonly<TeamCredentialAudience[Key]> },
): boolean {
    const currentGroups = grantsBySubject(current.groupGrants, 'teamGroupId');
    const currentMembers = grantsBySubject(current.memberGrants, 'teamMembershipId');
    const currentAccounts = grantsBySubject(current.accountGrants ?? [], 'accountId');
    return isDeliveryNarrowing(current.allMembersAllowedRoutes, next.allMembersAllowedRoutes)
        && next.groupGrants.every(grant => isDeliveryNarrowing(
            currentGroups.get(grant.teamGroupId) ?? null,
            grant.allowedRoutes,
        ))
        && next.memberGrants.every(grant => isDeliveryNarrowing(
            currentMembers.get(grant.teamMembershipId) ?? null,
            grant.allowedRoutes,
        ))
        && (next.accountGrants ?? []).every(grant => isDeliveryNarrowing(
            currentAccounts.get(grant.accountId) ?? null, grant.allowedRoutes,
        ));
}

/** The single persisted-audience boundary, shared by administration and mutation. */
export function readTeamCredentialAudience(value: Readonly<{
    allMembersDeliveryMode: string | null;
    groupGrants: readonly Readonly<{ teamGroupId: string; deliveryMode: string }>[];
    memberGrants: readonly Readonly<{ teamMembershipId: string; deliveryMode: string }>[];
    accountGrants?: readonly Readonly<{ accountId: string; deliveryMode: string }>[];
}>): StoredRead<TeamCredentialAudience> {
    const all = value.allMembersDeliveryMode === null ? { success: true as const, data: null }
        : readTeamCredentialAllowedRoutes(value.allMembersDeliveryMode);
    if (!all.success) return { success: false };
    const groupGrants: TeamCredentialAudience['groupGrants'] = [];
    const memberGrants: TeamCredentialAudience['memberGrants'] = [];
    for (const grant of value.groupGrants) {
        const routes = readTeamCredentialAllowedRoutes(grant.deliveryMode);
        if (!routes.success) return { success: false };
        groupGrants.push({ teamGroupId: grant.teamGroupId, allowedRoutes: routes.data });
    }
    for (const grant of value.memberGrants) {
        const routes = readTeamCredentialAllowedRoutes(grant.deliveryMode);
        if (!routes.success) return { success: false };
        memberGrants.push({ teamMembershipId: grant.teamMembershipId, allowedRoutes: routes.data });
    }
    const accountGrants: NonNullable<TeamCredentialAudience['accountGrants']> = [];
    for (const grant of value.accountGrants ?? []) {
        const routes = readTeamCredentialAllowedRoutes(grant.deliveryMode);
        if (!routes.success) return { success: false };
        accountGrants.push({ accountId: grant.accountId, allowedRoutes: routes.data });
    }
    return { success: true, data: { allMembersAllowedRoutes: all.data, groupGrants, memberGrants,
        ...(value.accountGrants === undefined ? {} : { accountGrants }) } };
}

export function serializeTeamCredentialAudience(value: TeamCredentialAudience) {
    return {
        accountGrants: (value.accountGrants ?? []).map(grant => ({ accountId: grant.accountId,
            deliveryMode: serializeTeamCredentialAllowedRoutes(grant.allowedRoutes) })),
        allMembersDeliveryMode: value.allMembersAllowedRoutes === null ? null : serializeTeamCredentialAllowedRoutes(value.allMembersAllowedRoutes),
        groupGrants: value.groupGrants.map(grant => ({ teamGroupId: grant.teamGroupId, deliveryMode: serializeTeamCredentialAllowedRoutes(grant.allowedRoutes) })),
        memberGrants: value.memberGrants.map(grant => ({ teamMembershipId: grant.teamMembershipId, deliveryMode: serializeTeamCredentialAllowedRoutes(grant.allowedRoutes) })),
    };
}

type StoredAutomationScope = Readonly<{ deliveryMode: string; allowTeamAutomations: boolean }>;

function retainsAutomationScope(
    previous: StoredAutomationScope | undefined,
    next: TeamCredentialAllowedRoutesV1 | null,
): boolean {
    if (!previous?.allowTeamAutomations || next === null) return false;
    const previousRoutes = readTeamCredentialAllowedRoutes(previous.deliveryMode);
    return previousRoutes.success && next.every(route => previousRoutes.data.includes(route));
}

/** Keep assent on a retained grant only within its previously authorized routes. */
export function serializeTeamCredentialAudienceWithAutomationScopes(value: TeamCredentialAudience, previous: Readonly<{
    allMembersDeliveryMode: string | null;
    allMembersAllowTeamAutomations: boolean;
    groupGrants: readonly (StoredAutomationScope & { teamGroupId: string })[];
    memberGrants: readonly (StoredAutomationScope & { teamMembershipId: string })[];
}>) {
    const groupGrants = new Map(previous.groupGrants.map(grant => [grant.teamGroupId, grant]));
    const memberGrants = new Map(previous.memberGrants.map(grant => [grant.teamMembershipId, grant]));
    const allMembers = previous.allMembersDeliveryMode === null ? undefined : {
        deliveryMode: previous.allMembersDeliveryMode,
        allowTeamAutomations: previous.allMembersAllowTeamAutomations,
    };
    return {
        accountGrants: (value.accountGrants ?? []).map(grant => ({ accountId: grant.accountId,
            deliveryMode: serializeTeamCredentialAllowedRoutes(grant.allowedRoutes) })),
        allMembersDeliveryMode: value.allMembersAllowedRoutes === null ? null : serializeTeamCredentialAllowedRoutes(value.allMembersAllowedRoutes),
        allMembersAllowTeamAutomations: retainsAutomationScope(allMembers, value.allMembersAllowedRoutes),
        groupGrants: value.groupGrants.map(grant => ({
            teamGroupId: grant.teamGroupId,
            deliveryMode: serializeTeamCredentialAllowedRoutes(grant.allowedRoutes),
            allowTeamAutomations: retainsAutomationScope(groupGrants.get(grant.teamGroupId), grant.allowedRoutes),
        })),
        memberGrants: value.memberGrants.map(grant => ({
            teamMembershipId: grant.teamMembershipId,
            deliveryMode: serializeTeamCredentialAllowedRoutes(grant.allowedRoutes),
            allowTeamAutomations: retainsAutomationScope(memberGrants.get(grant.teamMembershipId), grant.allowedRoutes),
        })),
    };
}

/** Narrowing withdraws only removed routes, never grants another route. */
export function narrowTeamCredentialAudience(value: TeamCredentialAudience, allowed: readonly string[]): TeamCredentialAudience {
    const narrow = (routes: TeamCredentialAllowedRoutesV1) => routes.filter(route => allowed.includes(route));
    const all = value.allMembersAllowedRoutes === null ? [] : narrow(value.allMembersAllowedRoutes);
    return { allMembersAllowedRoutes: all.length ? all : null,
        groupGrants: value.groupGrants.flatMap(grant => {
            const allowedRoutes = narrow(grant.allowedRoutes);
            return allowedRoutes.length ? [{ ...grant, allowedRoutes }] : [];
        }),
        memberGrants: value.memberGrants.flatMap(grant => {
            const allowedRoutes = narrow(grant.allowedRoutes);
            return allowedRoutes.length ? [{ ...grant, allowedRoutes }] : [];
        }),
        ...(value.accountGrants === undefined ? {} : { accountGrants: value.accountGrants.flatMap(grant => {
            const allowedRoutes = narrow(grant.allowedRoutes);
            return allowedRoutes.length ? [{ ...grant, allowedRoutes }] : [];
        }) }) };
}
