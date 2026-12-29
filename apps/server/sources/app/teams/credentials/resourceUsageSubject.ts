import type { TeamCredentialUsageQueryInputV1 } from '@happier-dev/protocol/teams';
import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';
import type { Tx } from '@/storage/inTx';
import { AccountStatus } from '@/storage/enums.generated';
import { readHomeGovernanceAccountInTx, resolveHomeGovernanceAuthority } from '@/app/home/governance/homeCapabilities';
import { resolveTeamActorContextInTx, type TeamOperationAuthenticationContext } from '../actorContext';
import { isEffectiveTeamMembership } from '../memberships/effectiveMembership';
import { resolveTeamCredentialCapabilities } from '../capabilities';
import { admitTeamCredentialResourceReaderInTx, qualifyTeamCredentialOperationInTx } from './resourceRead';
import { requiresTeamCredentialSeat } from './resourceAccess';
import { hasTeamCredentialNonBrokeredRoute, readTeamCredentialAllowedRoutes } from './resourceDeliveryRead';
import {
    hasTeamCredentialDirectDeliveryActivityInTx,
    hasTeamCredentialResourceDirectDeliveryActivityInTx,
    readRetainedTeamCredentialResourceIdsInTx,
} from './resourceActivity';

const BROKERED_ONLY_DELIVERY_MODES = ['brokered', '["brokered"]'] as const;

async function hasHomeNonBrokeredTeamCredentialRouteInTx(tx: Tx): Promise<boolean> {
    const resourceCandidate = await tx.teamCredentialResource.findFirst({
        where: { enabled: true, allMembersDeliveryMode: { not: null, notIn: [...BROKERED_ONLY_DELIVERY_MODES] } },
        select: { allMembersDeliveryMode: true },
    });
    if (resourceCandidate?.allMembersDeliveryMode) {
        const parsed = readTeamCredentialAllowedRoutes(resourceCandidate.allMembersDeliveryMode);
        if (parsed.success && parsed.data.some(route => route !== 'brokered')) return true;
        // Corrupt stored mode cannot mask a later valid non-brokered row; check only non-brokered candidates.
        const candidates = await tx.teamCredentialResource.findMany({
            where: { enabled: true, allMembersDeliveryMode: { not: null, notIn: [...BROKERED_ONLY_DELIVERY_MODES] } },
            select: { allMembersDeliveryMode: true },
        });
        if (candidates.some(row => {
            const routes = row.allMembersDeliveryMode ? readTeamCredentialAllowedRoutes(row.allMembersDeliveryMode) : null;
            return routes?.success === true && routes.data.some(route => route !== 'brokered');
        })) return true;
    }
    const groupCandidate = await tx.teamCredentialGroupGrant.findFirst({
        where: { resource: { enabled: true }, deliveryMode: { notIn: [...BROKERED_ONLY_DELIVERY_MODES] } },
        select: { deliveryMode: true },
    });
    if (groupCandidate) {
        const parsed = readTeamCredentialAllowedRoutes(groupCandidate.deliveryMode);
        if (parsed.success && parsed.data.some(route => route !== 'brokered')) return true;
        const candidates = await tx.teamCredentialGroupGrant.findMany({
            where: { resource: { enabled: true }, deliveryMode: { notIn: [...BROKERED_ONLY_DELIVERY_MODES] } },
            select: { deliveryMode: true },
        });
        if (candidates.some(row => {
            const routes = readTeamCredentialAllowedRoutes(row.deliveryMode);
            return routes.success && routes.data.some(route => route !== 'brokered');
        })) return true;
    }
    const memberCandidate = await tx.teamCredentialMemberGrant.findFirst({
        where: { resource: { enabled: true }, deliveryMode: { notIn: [...BROKERED_ONLY_DELIVERY_MODES] } },
        select: { deliveryMode: true },
    });
    if (memberCandidate) {
        const parsed = readTeamCredentialAllowedRoutes(memberCandidate.deliveryMode);
        if (parsed.success && parsed.data.some(route => route !== 'brokered')) return true;
        const candidates = await tx.teamCredentialMemberGrant.findMany({
            where: { resource: { enabled: true }, deliveryMode: { notIn: [...BROKERED_ONLY_DELIVERY_MODES] } },
            select: { deliveryMode: true },
        });
        if (candidates.some(row => {
            const routes = readTeamCredentialAllowedRoutes(row.deliveryMode);
            return routes.success && routes.data.some(route => route !== 'brokered');
        })) return true;
    }
    return hasAccountGrantNonBrokeredRouteInTx(tx);
}

async function hasAccountGrantNonBrokeredRouteInTx(tx: Tx, resourceId?: string): Promise<boolean> {
    const accountCandidateWhere = {
        ...(resourceId === undefined ? { resource: { enabled: true } } : { resourceId }),
        deliveryMode: { notIn: [...BROKERED_ONLY_DELIVERY_MODES] },
    };
    const accountCandidate = await tx.teamCredentialAccountGrant.findFirst({
        where: accountCandidateWhere,
        select: { deliveryMode: true },
    });
    if (!accountCandidate) return false;
    const routes = readTeamCredentialAllowedRoutes(accountCandidate.deliveryMode);
    if (routes.success && routes.data.some(route => route !== 'brokered')) return true;
    const candidates = await tx.teamCredentialAccountGrant.findMany({
        where: accountCandidateWhere,
        select: { deliveryMode: true },
    });
    return candidates.some(row => {
        const routes = readTeamCredentialAllowedRoutes(row.deliveryMode);
        return routes.success && routes.data.some(route => route !== 'brokered');
    });
}

const usageResourceSelect = {
    id: true, teamId: true, custodianAccountId: true, enabled: true, allMembersDeliveryMode: true,
    groupGrants: { select: { deliveryMode: true } },
    memberGrants: { select: { deliveryMode: true } },
} as const;

function hasEnabledNonBrokeredRoute(
    resource: Parameters<typeof hasTeamCredentialNonBrokeredRoute>[0] & Readonly<{ enabled: boolean }>,
): boolean {
    return resource.enabled && hasTeamCredentialNonBrokeredRoute(resource);
}

async function authorizeResourceUsageInTx(tx: Tx, accountId: string, resourceId: string,
    authentication: TeamOperationAuthenticationContext) {
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: resourceId },
        select: { ...usageResourceSelect, displayName: true },
    });
    if (!resource) return { ok: false as const, error: 'not_found_or_not_visible' as const };
    const admitted = await admitTeamCredentialResourceReaderInTx(tx, { resource, actorAccountId: accountId, authentication });
    if (!admitted.ok) return admitted;
    const { actor, manager } = admitted;
    if (manager) {
        if (actor?.membership && isEffectiveTeamMembership({ accountStatus: actor.accountStatus,
            membershipStatus: actor.membership.status, teamArchivedAt: actor.team.archivedAt })
            && requiresTeamCredentialSeat(actor.team, actor.membership.role)) {
            return { ok: false as const, error: 'team_seat_required' as const };
        }
        return { ok: true as const, resource, manager,
            directUsePossible: (resource.teamId === null
                ? resource.enabled && await hasAccountGrantNonBrokeredRouteInTx(tx, resourceId)
                : hasEnabledNonBrokeredRoute(resource))
                || await hasTeamCredentialResourceDirectDeliveryActivityInTx(tx, { resourceId }) };
    }
    return { ok: true as const, resource, manager,
        directUsePossible: admitted.allowedRoutes.some(route => route !== 'brokered')
            || await hasTeamCredentialDirectDeliveryActivityInTx(tx, { resourceId, recipientAccountId: accountId }) };
}

/**
 * Admit one subject of the existing credential-usage query. Team aggregates
 * require credential management and Team authentication; Home aggregates use
 * Home administration alone. Chunked reads consume this result without another
 * authority decision. Resource reads retain custodian/manager or own-use scope.
 */
export async function authorizeTeamCredentialUsageSubjectInTx(tx: Tx, accountId: string,
    input: TeamCredentialUsageQueryInputV1, authentication: TeamOperationAuthenticationContext) {
    if (input.resourceId !== undefined) {
        const admitted = await authorizeResourceUsageInTx(tx, accountId, input.resourceId, authentication);
        return admitted.ok ? { ...admitted, resourceIds: [admitted.resource.id] } : admitted;
    }
    // The ingress schema already requires exactly one resource or subject.
    const subject = input.subject!;
    if (subject.kind === 'home') {
        const account = await readHomeGovernanceAccountInTx(tx, accountId);
        const authority = resolveHomeGovernanceAuthority(account);
        if (!authority.viewAdministration) return {
            ok: false as const,
            error: account && isActiveHomeAccountStatus(account.status)
                ? 'forbidden' as const : 'not_found_or_not_visible' as const,
        };
    } else {
        const actor = await resolveTeamActorContextInTx(tx, { teamId: subject.teamId, actorAccountId: accountId });
        if (!actor || actor.accountStatus !== AccountStatus.active
            || !resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt }).manageCredentials) {
            return { ok: false as const, error: 'not_found_or_not_visible' as const };
        }
        const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, authentication);
        if (!qualification.ok) return qualification;
    }
    if (subject.kind === 'home') {
        const directUsePossible = await hasHomeNonBrokeredTeamCredentialRouteInTx(tx)
            || await hasTeamCredentialResourceDirectDeliveryActivityInTx(tx, { kind: 'home' });
        return { ok: true as const, resource: null, manager: true as const, resourceIds: null, directUsePossible };
    }
    const resources = await tx.teamCredentialResource.findMany({
        where: { teamId: subject.teamId }, select: usageResourceSelect,
    });
    const retained = await readRetainedTeamCredentialResourceIdsInTx(tx, { teamId: subject.teamId });
    return { ok: true as const, resource: null, manager: true as const,
        resourceIds: [...new Set([
            ...resources.map(resource => resource.id), ...retained,
        ])],
        directUsePossible: resources.some(hasEnabledNonBrokeredRoute)
            || await hasTeamCredentialResourceDirectDeliveryActivityInTx(tx, { teamId: subject.teamId }),
    };
}
