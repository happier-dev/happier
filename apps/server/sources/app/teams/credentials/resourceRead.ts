import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { computeTeamCredentialSourceMemberKeyV1, matchesTeamCredentialSourceVersionBasisV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { TeamCredentialDeliveryModeV1Schema, TeamCredentialDisclosureCeilingV1Schema, TeamCredentialResourceCatalogEntryV1Schema, TeamCredentialResourceAudienceGrantV1Schema, TeamCredentialResourceMemberGrantV1Schema, TeamCredentialResourceSummaryV1Schema, TeamCredentialSessionUsePolicyV1Schema, decodeTeamCredentialResourcesCursorV1, encodeTeamCredentialResourcesCursorV1, teamCredentialResourcesQueryKeyV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamCredentialSourceBindingV1Schema, type TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { readTeamCredentialPoolMemberService, readTeamCredentialSourceBinding } from './sourceBindingRead';
import { readSelectedTeamCredentialResourceIdentitiesInTx, readTeamCredentialResourceCandidatesInTx, teamCredentialAudienceDeliveryWhere } from './resourceCandidateRead';
import { readTeamCredentialAllowedRoutes, readTeamCredentialDeliveryConfiguration } from './resourceDeliveryRead';
import { readManagedNativeCredentialTargetInTx } from '@/app/machines/managed/credentialDeliveryAdmission';
import { TeamCredentialSourceResourceAdministrationV1Schema, teamCredentialSourceLocatorKeyV1, teamCredentialSourceLocatorV1, type TeamCredentialSourceLocatorV1 } from '@happier-dev/protocol/teams';
import type { ProviderBrokerApplicationBindingV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import type { MachinePoolPrivateLabelProjectionV1 } from '@happier-dev/protocol/machines/pools/v1';

import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type { TeamCredentialAutomationScopeV1, TeamCredentialErrorCodeV1, TeamCredentialRequestPolicyV1, TeamCredentialRequestProtocolKindV1, TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { resolveAccountDisplayLabelV1 } from "@/app/account/profile/accountDisplayProfile";
import {
    qualifyTeamOperationAuthenticationInTx,
    qualifyTeamOperationAuthenticationsInTx,
    resolveTeamActorContextInTx,
    resolveTeamActorContextsInTx,
    type TeamOperationAuthenticationContext,
    type TeamActorContext,
} from "../actorContext";
import { resolveTeamCredentialCapabilities } from "../capabilities";
import { readTeamCredentialBrokerPlacement } from "./brokerPlacementResolver";
import {
    projectTeamCredentialEntitlement,
    isTeamCredentialEntitlementCatalogVisible,
    type TeamCredentialEntitlementDecision,
    teamCredentialRecipientCatalogSql,
} from "./resourceAccess";
import { isEffectiveTeamMembership, type TeamMembershipLifetimeContext } from "../memberships/effectiveMembership";
import { isEffectiveTeamGroupMembership, type TeamGroupMembershipLifetimeContext } from "../groups/effectiveGroupMembership";
import { sessionHistoryAccessOf } from "../memberships/sessionHistory";
import {
    listTeamCredentialDirectSourceMembersInTx,
    parsePublishedTeamCredentialSourceVersions,
    projectTeamCredentialDirectSourceCurrentnesses,
    resolveTeamCredentialSourceMemberCurrentnessInTx,
    resolveTeamCredentialResourceSourceInTx,
    resolveTeamCredentialResourceSourcesInTx,
    type TeamCredentialResourceSourceResolution,
} from "./resourceSourceResolver";
import { projectSourceAuthenticationReadiness, sourceRequiresReconnect } from './sourceReadiness';
import {
    matchesTeamCredentialRecipientBinding,
    readTeamCredentialRecipientBindingsInTx,
    type TeamDirectRecipientBindings,
} from "./recipientMaterialCurrentness";
import { hasTeamCredentialDirectDeliveryActivityInTx } from "./resourceActivity";
import { resolveCurrentTeamCredentialUsageCapabilitiesForResource } from './usageCapabilities';
import { classifyTeamCredentialBrokerMachineEligibility, TEAM_CREDENTIAL_BROKER_MACHINE_SELECT } from './brokerMachineEligibility';
import { projectMachinePoolPrivateLabelForRecipient } from '@/app/machines/pools/privateLabels';
import { projectTeamCredentialResourceAdministrationCapabilities } from './resourceAdministrationCapabilities';
import { projectTeamCredentialResourceDisplayNameForRecipient } from './privateLabels';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { resourceTeamShareScopeV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { resolveTeamResourceGrantMatchedContributionsFromFacts } from '../resourceGrantAccess';
import {
    evaluateTeamCredentialUsageAdmissionLimitsForResourcesInTx,
    type TeamCredentialUsageAdmissionLimitEvaluation,
} from './teamCredentialUsageLimits';

type ResourceAudience = Readonly<{
    groupGrants: readonly { teamGroupId: string; deliveryMode: string; allowTeamAutomations?: boolean }[];
    memberGrants: readonly { teamMembershipId: string; deliveryMode: string; allowTeamAutomations?: boolean }[];
}>;

const NO_AUDIENCE: ResourceAudience = { groupGrants: [], memberGrants: [] };

/**
 * The candidate window the external-API listing walks, in rows.
 *
 * This is the maximum `limit` the administration-list contract already accepts
 * (`TeamCredentialResourceListInputV1Schema.limit`, `packages/protocol/src/teams/credentials/resourceV1.ts`),
 * reused so a candidate window is never smaller than a page this endpoint may
 * be asked to serve. It bounds nothing new: a single request may already ask
 * for this many resources, and the walk still stops on the Team's own keyset.
 */
const EXTERNAL_API_CANDIDATE_WINDOW = 100;

async function readAudiencesInTx(
    tx: Tx, resourceIds: readonly string[], includeAutomationScopes = false,
): Promise<Map<string, ResourceAudience>> {
    const audiences = new Map<string, {
        groupGrants: ResourceAudience['groupGrants'][number][];
        memberGrants: ResourceAudience['memberGrants'][number][];
    }>();
    if (resourceIds.length === 0) return audiences;
    for (const id of resourceIds) audiences.set(id, { groupGrants: [], memberGrants: [] });
    const [groups, members] = await Promise.all([
        tx.teamCredentialGroupGrant.findMany({
            where: { resourceId: { in: [...resourceIds] } },
            select: { resourceId: true, teamGroupId: true, deliveryMode: true, allowTeamAutomations: includeAutomationScopes },
            orderBy: { teamGroupId: "asc" },
        }),
        tx.teamCredentialMemberGrant.findMany({
            where: { resourceId: { in: [...resourceIds] } },
            select: { resourceId: true, teamMembershipId: true, deliveryMode: true, allowTeamAutomations: includeAutomationScopes },
            orderBy: { teamMembershipId: "asc" },
        }),
    ]);
    for (const grant of groups) audiences.get(grant.resourceId)?.groupGrants.push({
        teamGroupId: grant.teamGroupId,
        deliveryMode: grant.deliveryMode,
        ...(includeAutomationScopes ? { allowTeamAutomations: grant.allowTeamAutomations } : {}),
    });
    for (const grant of members) audiences.get(grant.resourceId)?.memberGrants.push({
        teamMembershipId: grant.teamMembershipId,
        deliveryMode: grant.deliveryMode,
        ...(includeAutomationScopes ? { allowTeamAutomations: grant.allowTeamAutomations } : {}),
    });
    return audiences;
}

type ResourceRow = Readonly<{
    id: string;
    teamId: string;
    custodianAccountId: string;
    displayName: string;
    enabled: boolean;
    revision: number;
    quotaVisible: boolean;
    disclosureCeiling: string;
    sessionUsePolicy: string;
    sourceBindingJson: string;
    directSourceVersionsJson: string | null;
    requestPolicyJson: string | null;
    brokerMachineId: string | null;
    brokerPoolId: string | null;
    allMembersDeliveryMode: string | null;
    createdAt: Date;
    updatedAt: Date;
}>;

type ExternalKeyMembershipRow = Readonly<{
    id: string;
    teamId: string;
    accountId: string;
    role: TeamMembershipLifetimeContext["role"];
    status: TeamMembershipLifetimeContext["status"];
    sessionAccessStartsAt: Date | null;
    account: Readonly<{ status: Parameters<typeof isEffectiveTeamMembership>[0]["accountStatus"] }>;
    team: Readonly<{ archivedAt: Date | null }>;
    groupMemberships: readonly Readonly<{
        teamGroupId: string;
        nativeContribution: boolean;
        sessionAccessStartsAt: Date | null;
        group: Readonly<{ teamId: string; archivedAt: Date | null }>;
    }>[];
}>;

function projectExternalKeyMembership(row: ExternalKeyMembershipRow): TeamMembershipLifetimeContext {
    return {
        teamMembershipId: row.id,
        teamId: row.teamId,
        accountId: row.accountId,
        role: row.role,
        status: row.status,
        sessionAccessStartsAt: row.sessionAccessStartsAt,
        historyAccess: sessionHistoryAccessOf(row.sessionAccessStartsAt),
        effective: isEffectiveTeamMembership({
            accountStatus: row.account.status,
            membershipStatus: row.status,
            teamArchivedAt: row.team.archivedAt,
        }),
    };
}

function projectExternalKeyGroupMemberships(row: ExternalKeyMembershipRow): readonly TeamGroupMembershipLifetimeContext[] {
    return row.groupMemberships.map((membership) => ({
        teamId: membership.group.teamId,
        teamGroupId: membership.teamGroupId,
        teamMembershipId: row.id,
        accountId: row.accountId,
        nativeContribution: membership.nativeContribution,
        sessionAccessStartsAt: membership.sessionAccessStartsAt,
        historyAccess: sessionHistoryAccessOf(membership.sessionAccessStartsAt),
        effective: isEffectiveTeamGroupMembership({
            accountStatus: row.account.status,
            membershipStatus: row.status,
            teamArchivedAt: row.team.archivedAt,
            groupArchivedAt: membership.group.archivedAt,
        }),
    }));
}

async function retainResourcesWithCurrentExternalApiKeyInTx(
    tx: Tx,
    rows: readonly ResourceRow[],
    now: Date,
): Promise<Readonly<{ rows: readonly ResourceRow[]; audiences: Map<string, ResourceAudience> }>> {
    const resourceIds = rows.map((row) => row.id);
    if (resourceIds.length === 0) return { rows: [], audiences: new Map() };
    const custodianPairs = [...new Map(rows.map((row) => [
        `${row.teamId}\u0000${row.custodianAccountId}`,
        { teamId: row.teamId, accountId: row.custodianAccountId },
    ])).values()];
    const membershipSelect = {
        id: true,
        teamId: true,
        accountId: true,
        role: true,
        status: true,
        sessionAccessStartsAt: true,
        account: { select: { status: true } },
        team: { select: { archivedAt: true } },
        groupMemberships: {
            select: {
                teamGroupId: true,
                nativeContribution: true,
                sessionAccessStartsAt: true,
                group: { select: { teamId: true, archivedAt: true } },
            },
        },
    } as const;
    const [audiences, keys, custodianMembershipRows, teams] = await Promise.all([
        readAudiencesInTx(tx, resourceIds),
        tx.teamCredentialExternalApiKey.findMany({
            where: {
                resourceId: { in: resourceIds },
                OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            },
            select: { resourceId: true, membership: { select: membershipSelect } },
        }),
        tx.teamMembership.findMany({
            where: { OR: custodianPairs },
            select: membershipSelect,
        }),
        tx.team.findMany({ where: { id: { in: [...new Set(rows.map(row => row.teamId))] } },
            select: { id: true, paidSeats: true, planEndsAt: true } }),
    ]);
    const teamPlans = new Map(teams.map(team => [team.id, team]));
    const custodianMemberships = new Map(custodianMembershipRows.map((row) => [
        `${row.teamId}\u0000${row.accountId}`,
        projectExternalKeyMembership(row),
    ]));
    const membershipsByResource = new Map<string, Map<string, ExternalKeyMembershipRow>>();
    for (const key of keys) {
        const memberships = membershipsByResource.get(key.resourceId) ?? new Map<string, ExternalKeyMembershipRow>();
        memberships.set(key.membership.id, key.membership);
        membershipsByResource.set(key.resourceId, memberships);
    }
    return {
        rows: rows.filter((row) => {
            if (!row.enabled || row.sessionUsePolicy !== "personal_allowed") return false;
            const audience = audiences.get(row.id) ?? NO_AUDIENCE;
            const custodianMembership = custodianMemberships.get(`${row.teamId}\u0000${row.custodianAccountId}`) ?? null;
            return [...(membershipsByResource.get(row.id)?.values() ?? [])].some((membershipRow) => {
                const entitlement = projectTeamCredentialEntitlement({
                    resource: {
                        ...row,
                        team: teamPlans.get(row.teamId)!,
                        groupGrants: audience.groupGrants,
                        memberGrants: audience.memberGrants,
                    },
                    membership: projectExternalKeyMembership(membershipRow),
                    custodianMembership,
                    groupMemberships: projectExternalKeyGroupMemberships(membershipRow),
                });
                return entitlement.ok && entitlement.mayBroker;
            });
        }),
        audiences,
    };
}

type BrokerPresentationChoices = Readonly<{
    eligibleTargets: readonly Readonly<{
        machineId: string;
        displayName: null;
        availability: "not_verified" | "update_required";
        reason?: "broker_presence_not_checked";
    }>[];
    eligiblePools: readonly Readonly<{
        poolId: string;
        displayName: MachinePoolPrivateLabelProjectionV1 | null;
        availability: "not_verified";
        reason: "source_eligibility_not_checked";
        availableMachineCount: null;
    }>[];
}>;

export async function projectTeamCredentialBrokerPresentationInTx(tx: Tx, accountId: string) {
    const presentations = await projectTeamCredentialBrokerPresentationsInTx(tx, [accountId]);
    return presentations.get(accountId) ?? { eligibleTargets: [], eligiblePools: [] };
}

async function projectTeamCredentialBrokerPresentationsInTx(tx: Tx, accountIds: readonly string[]) {
    const uniqueAccountIds = [...new Set(accountIds)];
    if (uniqueAccountIds.length === 0) {
        return new Map<string, BrokerPresentationChoices>();
    }
    const [machines, pools] = await Promise.all([
        tx.machine.findMany({
            where: { accountId: { in: uniqueAccountIds }, revokedAt: null, replacedByMachineId: null },
            select: { id: true, accountId: true, ...TEAM_CREDENTIAL_BROKER_MACHINE_SELECT },
            orderBy: [{ accountId: "asc" }, { id: "asc" }],
        }),
        tx.machinePool.findMany({
            where: { accountId: { in: uniqueAccountIds } },
            select: { id: true, accountId: true, name: true },
            orderBy: [{ accountId: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        }),
    ]);
    const result = new Map<string, {
        eligibleTargets: BrokerPresentationChoices["eligibleTargets"][number][];
        eligiblePools: BrokerPresentationChoices["eligiblePools"][number][];
    }>();
    for (const accountId of uniqueAccountIds) {
        result.set(accountId, { eligibleTargets: [], eligiblePools: [] });
    }
    for (const machine of machines) {
        const presentation = result.get(machine.accountId);
        if (!presentation) continue;
        const projected = (() => {
            const eligibility = classifyTeamCredentialBrokerMachineEligibility(machine);
            return eligibility === 'ineligible' ? null : {
                machineId: machine.id,
                displayName: null,
                ...(eligibility === 'eligible'
                    ? { availability: 'not_verified' as const, reason: 'broker_presence_not_checked' as const }
                    : { availability: 'update_required' as const }),
            };
        })();
        if (projected) presentation.eligibleTargets.push(projected);
    }
    for (const pool of pools) {
        result.get(pool.accountId)?.eligiblePools.push({
            poolId: pool.id,
            displayName: projectMachinePoolPrivateLabelForRecipient({
                serialized: pool.name,
                recipientAccountId: pool.accountId,
            }),
            availability: 'not_verified',
            reason: 'source_eligibility_not_checked',
            availableMachineCount: null,
        });
    }
    return result;
}

async function resolveProjectionStatusInTx(
    tx: Tx,
    row: ResourceRow,
    source: ReturnType<typeof TeamCredentialSourceBindingV1Schema.parse> | null,
    brokerPresentation?: BrokerPresentationChoices,
    sourceResolution?: TeamCredentialResourceSourceResolution | null,
) {
    if (source === null) return { readiness: { kind: "resource_corrupt" } as const, recoveryAction: "source_owner_action" as const };
    if (!row.enabled) return { readiness: { kind: "resource_unavailable" } as const, recoveryAction: "choose_another_resource" as const };
    const resolved = sourceResolution ?? await resolveTeamCredentialResourceSourceInTx(tx, {
        custodianAccountId: row.custodianAccountId,
        source,
    });
    if (resolved.status !== "current") {
        return { readiness: { kind: "source_unavailable" } as const, recoveryAction: "source_owner_action" as const };
    }
    const authenticationReadiness = projectSourceAuthenticationReadiness(resolved);
    if (authenticationReadiness) return { readiness: authenticationReadiness, recoveryAction: "source_owner_action" as const };
    if (source.kind === "provider_connection") {
        return { readiness: { kind: "resource_unavailable" } as const, recoveryAction: "choose_another_resource" as const };
    }
    const delivery = readTeamCredentialDeliveryConfiguration(row.disclosureCeiling);
    if (delivery.success && delivery.data.policy.preferredAllowedModes.some(route => route !== 'brokered')) {
        return { readiness: { kind: "available" } as const, recoveryAction: null };
    }
    const placement = readTeamCredentialBrokerPlacement(row);
    if (!placement.ok) {
        return { readiness: { kind: "resource_corrupt" } as const, recoveryAction: "source_owner_action" as const };
    }
    if (placement.placement === null) {
        return { readiness: { kind: "broker_unavailable" } as const, recoveryAction: "select_broker" as const };
    }
    if (placement.placement.kind === "machine_pool") {
        if (brokerPresentation) {
            return brokerPresentation.eligiblePools.some(pool => pool.poolId === row.brokerPoolId)
                ? { readiness: { kind: "broker_unavailable", reason: "projection_unavailable" } as const, recoveryAction: "retry" as const }
                : { readiness: { kind: "broker_unavailable" } as const, recoveryAction: "select_broker" as const };
        }
        const pool = await tx.machinePool.findFirst({
            where: { id: placement.placement.poolId, accountId: row.custodianAccountId }, select: { id: true },
        });
        return pool
            ? { readiness: { kind: "broker_unavailable", reason: "projection_unavailable" } as const, recoveryAction: "retry" as const }
            : { readiness: { kind: "broker_unavailable" } as const, recoveryAction: "select_broker" as const };
    }
    if (!row.brokerMachineId) {
        return { readiness: { kind: "broker_unavailable" } as const, recoveryAction: "select_broker" as const };
    }
    if (brokerPresentation) {
        const selected = brokerPresentation.eligibleTargets.find(target => target.machineId === row.brokerMachineId);
        if (!selected) return { readiness: { kind: "broker_unavailable" } as const, recoveryAction: "select_broker" as const };
        if (selected.availability === "update_required") {
            return { readiness: { kind: "update_required" } as const, recoveryAction: "update_required" as const };
        }
        return { readiness: { kind: "broker_unavailable", reason: "projection_unavailable" } as const, recoveryAction: "retry" as const };
    }
    const selected = await tx.machine.findFirst({
        where: { id: row.brokerMachineId, accountId: row.custodianAccountId, revokedAt: null, replacedByMachineId: null },
        select: TEAM_CREDENTIAL_BROKER_MACHINE_SELECT,
    });
    const eligibility = classifyTeamCredentialBrokerMachineEligibility(selected);
    if (eligibility === "ineligible") return { readiness: { kind: "broker_unavailable" } as const, recoveryAction: "select_broker" as const };
    if (eligibility === "update_required") {
        return { readiness: { kind: "update_required" } as const, recoveryAction: "update_required" as const };
    }
    return { readiness: { kind: "broker_unavailable", reason: "projection_unavailable" } as const, recoveryAction: "retry" as const };
}

type ResourceAdministrationAuthority = Readonly<{
    isQualifiedTeamManager: boolean;
    isQualifiedTeamMember: boolean;
}>;

type ResourceListFacts = Readonly<{
    sourceOwnerDisplayName?: string | null;
    activeUsageLimitCount?: number;
    brokerPresentation?: BrokerPresentationChoices;
    sourceResolution?: TeamCredentialResourceSourceResolution | null;
}>;

async function projectSummary(
    tx: Tx,
    row: ResourceRow,
    audience: ResourceAudience,
    viewerAccountId: string,
    authority: ResourceAdministrationAuthority,
    listFacts: ResourceListFacts = {},
) {
    const displayName = projectTeamCredentialResourceDisplayNameForRecipient({
        serialized: row.displayName,
        recipientAccountId: viewerAccountId,
    });
    // A malformed/unreadable current label has no safe summary carrier. Do not
    // reinterpret its stored String as a display value.
    if (displayName === null) return { ok: false as const, issues: [] };
    const sourceOwnerDisplayName = listFacts.sourceOwnerDisplayName !== undefined
        ? listFacts.sourceOwnerDisplayName
        : await tx.account.findUnique({
            where: { id: row.custodianAccountId },
            select: { name: true, username: true },
        }).then(account => account ? resolveAccountDisplayLabelV1(account) : null);
    const parsedSource = readTeamCredentialSourceBinding(row.sourceBindingJson);
    let source = parsedSource.success ? parsedSource.data : null;
    let requestPolicyValue: unknown = null;
    let corrupt = false;
    try {
        if (parsedSource.success || parsedSource.reason !== 'invalid_json') {
            requestPolicyValue = row.requestPolicyJson === null ? null : JSON.parse(row.requestPolicyJson);
        }
    } catch {
        corrupt = true;
        source = null;
        requestPolicyValue = null;
    }
    const parsedRequestPolicy = TeamCredentialResourceSummaryV1Schema.shape.requestPolicy.safeParse(requestPolicyValue);
    const parsedCeiling = readTeamCredentialDeliveryConfiguration(row.disclosureCeiling);
    const parsedSessionPolicy = TeamCredentialSessionUsePolicyV1Schema.safeParse(row.sessionUsePolicy);
    const parsedAllMembersMode = row.allMembersDeliveryMode === null
        ? { success: true as const, data: null }
        : readTeamCredentialAllowedRoutes(row.allMembersDeliveryMode);
    const groupGrants = audience.groupGrants.flatMap((grant) => {
        const routes = readTeamCredentialAllowedRoutes(grant.deliveryMode);
        const parsed = TeamCredentialResourceAudienceGrantV1Schema.safeParse({ teamGroupId: grant.teamGroupId,
            allowedRoutes: routes.success ? routes.data : null });
        if (!parsed.success) {
            corrupt = true;
            return [];
        }
        return [parsed.data];
    });
    const memberGrants = audience.memberGrants.flatMap((grant) => {
        const routes = readTeamCredentialAllowedRoutes(grant.deliveryMode);
        const parsed = TeamCredentialResourceMemberGrantV1Schema.safeParse({ teamMembershipId: grant.teamMembershipId,
            allowedRoutes: routes.success ? routes.data : null });
        if (!parsed.success) {
            corrupt = true;
            return [];
        }
        return [parsed.data];
    });
    corrupt ||= !parsedSource.success
        || !parsedRequestPolicy.success
        || !parsedCeiling.success
        || !parsedSessionPolicy.success
        || !parsedAllMembersMode.success;
    // The strict administration wire shape predates row-corruption projection.
    // Its closed policy fields therefore need conservative carrier values for a
    // corrupt row. `readiness: resource_corrupt` is the deciding fact: none of
    // these carrier values may authorize, enable, or default the stored row.
    const sourceResolution = source === null
        ? null
        : listFacts.sourceResolution ?? await resolveTeamCredentialResourceSourceInTx(tx, {
            custodianAccountId: row.custodianAccountId,
            source,
        });
    const status = corrupt
        ? { readiness: { kind: "resource_corrupt" } as const, recoveryAction: "source_owner_action" as const }
        : await resolveProjectionStatusInTx(tx, row, source, listFacts.brokerPresentation, sourceResolution);
    const sourceOwnerView = viewerAccountId === row.custodianAccountId;
    const directExportSupport = sourceResolution === null
        ? "unsupported" as const
        : sourceResolution.status === "current"
            ? sourceResolution.directExportSupport
            : "unsupported" as const;
    const placementRead = readTeamCredentialBrokerPlacement(row);
    const placement = placementRead.ok ? placementRead.placement : null;
    const brokerChoices = sourceOwnerView
        ? listFacts.brokerPresentation ?? await projectTeamCredentialBrokerPresentationInTx(tx, row.custodianAccountId)
        : { eligibleTargets: [], eligiblePools: [] };
    const selectedPool = !sourceOwnerView || row.brokerPoolId === null ? null
        : listFacts.brokerPresentation
            ? listFacts.brokerPresentation.eligiblePools.find(pool => pool.poolId === row.brokerPoolId) ?? null
            : await tx.machinePool.findFirst({
                where: { id: row.brokerPoolId, accountId: row.custodianAccountId },
                select: { id: true, name: true },
            }).then(pool => pool ? {
                poolId: pool.id,
                displayName: projectMachinePoolPrivateLabelForRecipient({
                    serialized: pool.name,
                    recipientAccountId: row.custodianAccountId,
                }),
                availability: 'not_verified' as const,
                reason: 'source_eligibility_not_checked' as const,
                availableMachineCount: null,
            } : null);
    const result = TeamCredentialResourceSummaryV1Schema.safeParse({
        id: row.id,
        teamId: row.teamId,
        custodianAccountId: row.custodianAccountId,
        sourceOwnerDisplayName,
        displayName,
        enabled: row.enabled,
        revision: row.revision,
        ...(sourceOwnerView ? { quotaVisible: row.quotaVisible } : {}),
        deliveryPolicy: parsedCeiling.success ? parsedCeiling.data.policy : { preferredAllowedModes: ['brokered'] },
        sessionUsePolicy: authority.isQualifiedTeamManager && parsedSessionPolicy.success
            ? parsedSessionPolicy.data
            : "personal_allowed",
        source: sourceOwnerView ? source : null,
        sourcePresentation: source === null || source.kind === "provider_connection"
            ? null
            : {
                kind: "connected_service",
                service: source.kind === "connected_account" ? source.target.account.service : source.target.service,
            },
        directExportSupport,
        ...(sourceOwnerView && sourceResolution?.status === 'current' && sourceResolution.directExportFailure
            ? { directExportFailure: sourceResolution.directExportFailure } : {}),
        requestPolicy: authority.isQualifiedTeamManager && parsedRequestPolicy.success
            ? parsedRequestPolicy.data
            : null,
        brokerPlacement: sourceOwnerView ? placement : null,
        allMembersAllowedRoutes: authority.isQualifiedTeamManager && parsedAllMembersMode.success
            ? parsedAllMembersMode.data
            : null,
        groupGrants: authority.isQualifiedTeamManager ? groupGrants : [],
        memberGrants: authority.isQualifiedTeamManager ? memberGrants : [],
        usageCapabilities: resolveCurrentTeamCredentialUsageCapabilitiesForResource({
            allMembersDeliveryMode: row.allMembersDeliveryMode,
            groupGrants: audience.groupGrants,
            memberGrants: audience.memberGrants,
            sessionUsePolicy: row.sessionUsePolicy,
        }),
        activeUsageLimitCount: listFacts.activeUsageLimitCount ?? 0,
        readiness: status.readiness,
        recoveryAction: status.recoveryAction,
        brokerPresentation: {
            selectedTarget: brokerChoices.eligibleTargets.find(target => target.machineId === row.brokerMachineId) ?? null,
            eligibleTargets: brokerChoices.eligibleTargets,
            selectedPool,
            eligiblePools: brokerChoices.eligiblePools,
        },
        capabilities: projectTeamCredentialResourceAdministrationCapabilities({
            resource: {
                enabled: row.enabled,
                deliveryPolicy: parsedCeiling.success ? parsedCeiling.data.policy : { preferredAllowedModes: ['brokered'] },
            },
            isSourceCustodian: sourceOwnerView,
            isQualifiedTeamManager: authority.isQualifiedTeamManager,
            isQualifiedTeamMember: authority.isQualifiedTeamMember,
        }),
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    });
    return result.success ? { ok: true as const, resource: result.data } : { ok: false as const, issues: result.error.issues };
}

export async function projectTeamCredentialResourceSummaryInTx(
    tx: Tx, resourceId: string, viewerAccountId: string, sourceOwnerDisplayName?: string | null,
) {
    const row = await tx.teamCredentialResource.findUnique({ where: { id: resourceId } });
    if (!row) return { ok: false as const, error: "resource_not_found" as const };
    const audience = (await readAudiencesInTx(tx, [resourceId])).get(resourceId) ?? NO_AUDIENCE;
    const actor = await resolveTeamActorContextInTx(tx, { teamId: row.teamId, actorAccountId: viewerAccountId });
    const projected = await projectSummary(tx, row, audience, viewerAccountId, {
        isQualifiedTeamManager: actor !== null
            && resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt }).manageCredentials,
        isQualifiedTeamMember: actor?.capabilities.viewTeam === true,
    }, { sourceOwnerDisplayName });
    return projected.ok
        ? projected
        : { ok: false as const, error: "resource_corrupt" as const, issues: projected.issues };
}

export type TeamCredentialCatalogProjectionRequest = Readonly<{
    resourceId: string;
    teamId: string;
    resourceRevision: number;
    custodianAccountId: string;
    brokerMachineId: string | null;
    brokerPoolId: string | null;
    source: ReturnType<typeof TeamCredentialSourceBindingV1Schema.parse>;
    allowedModelIds: readonly string[] | null;
    allowedProtocolKinds?: readonly TeamCredentialRequestProtocolKindV1[] | null;
    reasoningEffort?: TeamCredentialRequestPolicyV1['reasoningEffort'];
    deliveryMode: 'brokered' | 'direct' | 'vendor-native';
    nativeTarget?: NonNullable<Awaited<ReturnType<typeof readManagedNativeCredentialTargetInTx>>>;
    directMaterialReferences: readonly Readonly<{ sourceMemberKey: string; sourceVersion: string }>[];
}>;

async function readCurrentDirectMaterialReferencesInTx(
    tx: Tx,
    row: ResourceRow,
    actorAccountId: string,
    source: ReturnType<typeof TeamCredentialSourceBindingV1Schema.parse> | null,
) {
    const [materials, recipient, sourceMembers] = await Promise.all([
        tx.teamCredentialRecipientMaterial.findMany({
            where: { resourceId: row.id, recipientAccountId: actorAccountId },
            select: {
                sourceMemberKey: true,
                sourceVersion: true,
                recipientMode: true,
                recipientContentPublicKeyFingerprint: true,
            },
        }),
        tx.account.findUnique({
            where: { id: actorAccountId },
            select: { id: true, publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true,
                pqRecoveryRotationProofV1: true },
        }),
        source === null ? Promise.resolve(null) : listTeamCredentialDirectSourceMembersInTx(tx, {
            custodianAccountId: row.custodianAccountId,
            source,
        }),
    ]);
    const recipientBinding = recipient === null ? undefined
        : (await readTeamCredentialRecipientBindingsInTx(tx, [recipient])).get(recipient.id);
    const published = parsePublishedTeamCredentialSourceVersions(row.directSourceVersionsJson);
    const currentMembersByKey = new Map((sourceMembers ?? []).map((member) => [
        computeTeamCredentialSourceMemberKeyV1(member),
        member,
    ]));
    const currentSourceVersions = new Map<string, string | null>();
    if (source !== null) {
        for (const memberKey of currentMembersByKey.keys()) {
            const currentness = await resolveTeamCredentialSourceMemberCurrentnessInTx(tx, {
                deliveryMode: 'direct',
                custodianAccountId: row.custodianAccountId,
                source,
                sourceMemberKey: memberKey,
            });
            if (currentness.status === "current") {
                currentSourceVersions.set(memberKey, currentness.sourceVersion);
            }
        }
    }
    // The custodian publishes a source version per member the moment direct
    // delivery is configured, so a published set with no envelope for this
    // recipient yet is "preparing", not "never delivered".
    const publishedForDirect = published !== null && Object.keys(published).length > 0;
    if (!recipientBinding || published === null) {
        return { current: [], materialCount: materials.length, publishedForDirect };
    }
    const current = materials.filter((material) => (
        currentMembersByKey.has(material.sourceMemberKey)
        && published[material.sourceMemberKey] === material.sourceVersion
        && currentSourceVersions.has(material.sourceMemberKey)
        && (currentSourceVersions.get(material.sourceMemberKey) === null
            || matchesTeamCredentialSourceVersionBasisV1(material.sourceVersion,
                currentSourceVersions.get(material.sourceMemberKey)!))
        && recipientBinding.read.some(binding => matchesTeamCredentialRecipientBinding(material, binding))
    )).flatMap(({ sourceMemberKey, sourceVersion }) => {
        const member = currentMembersByKey.get(sourceMemberKey);
        return member?.kind === "connected_account"
            ? [{
                sourceMemberKey,
                sourceVersion,
                disclosedMember: {
                    service: member.service,
                    accountId: member.connectedAccountId,
                },
            }]
            : member
                ? [{ sourceMemberKey, sourceVersion }]
                : [];
    });
    return { current, materialCount: materials.length, publishedForDirect };
}

function projectCurrentDirectMaterialReferences(input: Readonly<{
    row: ResourceRow;
    source: ReturnType<typeof TeamCredentialSourceBindingV1Schema.parse> | null;
    sourceResolution: TeamCredentialResourceSourceResolution | null;
    materials: readonly Readonly<{ sourceMemberKey: string; sourceVersion: string; recipientMode: string; recipientContentPublicKeyFingerprint: string | null }>[];
    recipientBinding: TeamDirectRecipientBindings | undefined;
}>) {
    const published = parsePublishedTeamCredentialSourceVersions(input.row.directSourceVersionsJson);
    const publishedForDirect = published !== null && Object.keys(published).length > 0;
    const recipientBinding = input.recipientBinding;
    if (!recipientBinding || published === null || input.source === null) {
        return { current: [], materialCount: input.materials.length, publishedForDirect };
    }
    const currentByKey = new Map(projectTeamCredentialDirectSourceCurrentnesses(input.source, input.sourceResolution).map(current => [
        computeTeamCredentialSourceMemberKeyV1(current.sourceMember), current,
    ]));
    return {
        current: input.materials.flatMap(material => {
            const current = currentByKey.get(material.sourceMemberKey);
            if (!current || published[material.sourceMemberKey] !== material.sourceVersion
                || (current.sourceVersion !== null && !matchesTeamCredentialSourceVersionBasisV1(material.sourceVersion, current.sourceVersion))
                || !recipientBinding.read.some(binding => matchesTeamCredentialRecipientBinding(material, binding))) return [];
            return [{ sourceMemberKey: material.sourceMemberKey, sourceVersion: material.sourceVersion,
                ...(current.sourceMember.kind === 'connected_account' ? { disclosedMember: {
                    service: current.sourceMember.service, accountId: current.sourceMember.connectedAccountId,
                } } : {}) }];
        }),
        materialCount: input.materials.length,
        publishedForDirect,
    };
}

async function projectCatalogEntryInTx(
    tx: Tx,
    row: ResourceRow,
    source: TeamCredentialSourceBindingV1 | null,
    audience: ResourceAudience,
    actorAccountId: string,
    prefetchedSourceResolution: TeamCredentialResourceSourceResolution | null | undefined,
    entitlement: TeamCredentialEntitlementDecision,
    captureProjectionFacts?: (facts: Readonly<{
        entitlement: Extract<TeamCredentialEntitlementDecision, { ok: true }>;
        source: ReturnType<typeof TeamCredentialSourceBindingV1Schema.parse> | null;
        sessionUsePolicyValid: boolean;
        sourceIsCurrent: boolean;
        directMaterialReferences: readonly Readonly<{ sourceMemberKey: string; sourceVersion: string }>[];
    }>) => void,
    prefetchedUsageEvaluation?: TeamCredentialUsageAdmissionLimitEvaluation | null,
    prefetchedDirectMaterial?: ReturnType<typeof projectCurrentDirectMaterialReferences>,
    prefetchedWasDirectlyDelivered?: boolean,
) {
    const displayName = projectTeamCredentialResourceDisplayNameForRecipient({
        serialized: row.displayName,
        recipientAccountId: actorAccountId,
    });
    const usageCapabilities = resolveCurrentTeamCredentialUsageCapabilitiesForResource({
        allMembersDeliveryMode: row.allMembersDeliveryMode,
        groupGrants: audience.groupGrants,
        memberGrants: audience.memberGrants,
        sessionUsePolicy: row.sessionUsePolicy,
    });

    const projectCorruptCatalogEntry = () => TeamCredentialResourceCatalogEntryV1Schema.parse({
        id: row.id,
        teamId: row.teamId,
        displayName,
        resourceRevision: row.revision,
        readiness: { kind: "resource_corrupt" },
        recoveryAction: "source_owner_action",
        mayBroker: false,
        mayReceiveDirect: false,
        directMaterialState: "revoked",
        sessionUsePolicy: null,
        providerModels: [],
        connectedServiceSelections: [],
        sourcePresentation: null,
        usageCapabilities,
    });

    if (!isTeamCredentialEntitlementCatalogVisible(entitlement)) return null;
    // A malformed opaque label cannot hide an otherwise admitted resource.
    if (displayName === null) return projectCorruptCatalogEntry();
    if (!entitlement.ok) {
        // These failures are returned only after the shared owner matched an
        // audience grant; unavailable source/delivery facts do not erase it.
        const policy = TeamCredentialResourceCatalogEntryV1Schema.shape.sessionUsePolicy.safeParse(row.sessionUsePolicy);
        const projected = TeamCredentialResourceCatalogEntryV1Schema.safeParse({
            id: row.id,
            teamId: row.teamId,
            displayName,
            resourceRevision: row.revision,
            readiness: entitlement.reason === "resource_corrupt"
                ? { kind: "resource_corrupt" }
                : { kind: "source_unavailable" },
            recoveryAction: "source_owner_action",
            mayBroker: false,
            mayReceiveDirect: false,
            directMaterialState: "revoked",
            sessionUsePolicy: policy.success ? policy.data : null,
            providerModels: [],
            sourcePresentation: entitlement.reason === "resource_corrupt" || source === null
                ? null
                : source.kind === "provider_connection"
                    ? null
                    : {
                        kind: "connected_service",
                        service: source.kind === "connected_account" ? source.target.account.service : source.target.service,
                    },
            usageCapabilities,
        });
        return projected.success ? projected.data : projectCorruptCatalogEntry();
    }

    const policy = TeamCredentialResourceCatalogEntryV1Schema.shape.sessionUsePolicy.safeParse(row.sessionUsePolicy);
    const usageEvaluation = entitlement.mayBroker ? prefetchedUsageEvaluation ?? null : null;
    const usageLimit = usageEvaluation && !usageEvaluation.ok && 'denied' in usageEvaluation
        ? {
            metric: usageEvaluation.denied.metric,
            remaining: '0' as const,
            resetsAtUtc: usageEvaluation.denied.resetsAt.toISOString(),
        }
        : null;
    const sourceResolution = source === null ? null : prefetchedSourceResolution ?? await resolveTeamCredentialResourceSourceInTx(tx, {
        custodianAccountId: row.custodianAccountId,
        source,
    });
    let directMaterialState: "revoked" | "never_delivered" | "preparing" | "current" | "stale" = "revoked";
    // Retained first-disclosure history, kept apart from readiness: a
    // custodian prepares a tuple before the recipient ever opens it, so
    // `current` alone says nothing about what was already disclosed.
    let directDeliveryRecorded = false;
    let currentDirectReferences: readonly Readonly<{
        sourceMemberKey: string;
        sourceVersion: string;
        disclosedMember?: Readonly<{
            service: Readonly<{ pluginId: string; localId: string }>;
            accountId: string;
        }>;
    }>[] = [];
    if (entitlement.mayReceiveDirect) {
        const [material, wasDirectlyDelivered] = prefetchedDirectMaterial ? [
            prefetchedDirectMaterial, prefetchedWasDirectlyDelivered ?? false,
        ] : await Promise.all([
            readCurrentDirectMaterialReferencesInTx(tx, row, actorAccountId, source),
            hasTeamCredentialDirectDeliveryActivityInTx(tx, {
                resourceId: row.id,
                recipientAccountId: actorAccountId,
            }),
        ]);
        currentDirectReferences = material.current;
        directDeliveryRecorded = wasDirectlyDelivered;
        directMaterialState = material.current.length > 0
            ? "current"
            : material.materialCount > 0 || wasDirectlyDelivered
                ? "stale"
                // The custodian has published this resource's direct source
                // versions, so envelopes for this recipient are owed and on the
                // way: "preparing", not "never delivered".
                : material.publishedForDirect
                    ? "preparing"
                    : "never_delivered";
    }
    // A reached allowance is the recipient-visible readiness for this route, not
    // a silent `available`: the limit owner already resolved the exact metric and
    // reset, and the picker renders both. It stays behind the structural reasons
    // above, which no retry can clear.
    const readiness = source === null || !policy.success
        || (sourceResolution?.status === "unavailable" && sourceResolution.reason === "invalid_source_binding")
        ? { kind: "resource_corrupt" as const }
        : sourceResolution?.status === "unavailable"
            ? { kind: "source_unavailable" as const }
            : projectSourceAuthenticationReadiness(sourceResolution) ?? (source?.kind === 'provider_connection'
                && (entitlement.mayBroker || directMaterialState !== "current")
                // A broker still needs its live decision. A Direct-only share with
                // current material already has what this unqualified read needs.
                ? row.brokerMachineId !== null || row.brokerPoolId !== null
                    ? { kind: "broker_unavailable" as const, reason: "projection_unavailable" as const }
                    : { kind: "broker_unavailable" as const }
                : usageLimit
                    ? {
                        kind: "limit_reached" as const,
                        metric: usageLimit.metric,
                        resetsAtUtc: usageLimit.resetsAtUtc,
                    }
                    : { kind: "available" as const });
    const recoveryAction = readiness.kind === "available" ? null
        : readiness.kind === "source_unavailable" ? "source_owner_action" as const
            : readiness.kind === "resource_corrupt" ? "source_owner_action" as const
                : readiness.kind === "limit_reached" ? "retry" as const
                : readiness.kind === "broker_unavailable"
                    ? readiness.reason === undefined ? "source_owner_action" as const : "retry" as const
                    : "choose_another_resource" as const;
    const placementRead = readTeamCredentialBrokerPlacement(row);
    const hasBrokerPlacement = placementRead.ok && placementRead.placement !== null;
    captureProjectionFacts?.({ entitlement, source, sourceIsCurrent: sourceResolution?.status === 'current',
        sessionUsePolicyValid: policy.success, directMaterialReferences: currentDirectReferences });
    const projected = TeamCredentialResourceCatalogEntryV1Schema.safeParse({
        id: row.id,
        teamId: row.teamId,
        displayName,
        resourceRevision: row.revision,
        readiness,
        recoveryAction,
        // Entitlement rights remain independent of route readiness. The
        // route-specific rows below decide whether either path is currently
        // selectable; a stale direct route must not erase broker authority,
        // and an unavailable broker must not erase direct authority.
        mayBroker: entitlement.mayBroker,
        mayReceiveDirect: entitlement.mayReceiveDirect,
        ...(entitlement.mayBroker && readTeamCredentialPoolMemberService(source) ? { poolMemberEligible: true } : {}),
        deliveryPolicy: entitlement.deliveryPolicy,
        allowedRoutes: entitlement.allowedRoutes,
        directMaterialState,
        ...(directDeliveryRecorded ? { directDeliveryRecorded: true } : {}),
        sessionUsePolicy: policy.success ? policy.data : null,
        providerModels: [],
        // A reached allowance does not unselect the route: the recipient keeps the
        // row, sees when it resets, and the next request is refused by the one
        // admission owner rather than by a hidden catalog.
        connectedServiceSelections: readiness.kind === "available" || readiness.kind === "limit_reached"
            ? [
                ...(entitlement.mayBroker && hasBrokerPlacement ? [{
                    source: "team_resource" as const,
                    resourceId: row.id,
                    deliveryMode: "brokered" as const,
                }] : []),
                ...currentDirectReferences.flatMap((reference) => reference.disclosedMember ? [{
                    source: "team_resource" as const,
                    resourceId: row.id,
                    deliveryMode: "direct" as const,
                    disclosedMember: reference.disclosedMember,
                }] : []),
            ]
            : [],
        sourcePresentation: source === null ? null : source.kind === "provider_connection"
            ? readiness.kind === "available" ? { kind: "provider", provider: null } : null
            : {
                kind: "connected_service",
                service: source.kind === "connected_account" ? source.target.account.service : source.target.service,
        },
        usageCapabilities,
        ...(usageLimit ? { usageLimit } : {}),
    });
    return projected.success ? projected.data : projectCorruptCatalogEntry();
}

function credentialQualificationError(error: "team_authentication_required" | "team_authentication_unavailable") {
    return error === "team_authentication_required"
        ? "team_authentication_required" as const
        : "team_authentication_policy_unavailable" as const;
}

export async function qualifyTeamCredentialOperationInTx(
    tx: Tx,
    actor: NonNullable<Awaited<ReturnType<typeof resolveTeamActorContextInTx>>>,
    authentication: TeamOperationAuthenticationContext,
) {
    const result = await qualifyTeamOperationAuthenticationInTx(tx, { context: actor, ...authentication });
    return result.ok ? result : { ok: false as const, error: credentialQualificationError(result.error) };
}

async function qualifyTeamCredentialOperationsInTx(
    tx: Tx,
    actors: readonly NonNullable<Awaited<ReturnType<typeof resolveTeamActorContextInTx>>>[],
    authentication: TeamOperationAuthenticationContext,
) {
    const results = await qualifyTeamOperationAuthenticationsInTx(tx, {
        contexts: actors,
        ...authentication,
    });
    return new Map([...results].map(([teamId, result]) => [
        teamId,
        result.ok ? result : { ok: false as const, error: credentialQualificationError(result.error) },
    ]));
}

type CredentialReadInput = Readonly<{
    teamId: string;
    resourceId?: string;
    actorAccountId: string;
    authentication: TeamOperationAuthenticationContext;
    application?: ProviderBrokerApplicationBindingV1;
    executionMachineId?: string;
    /** The read of one exact resource whose Provider connection the sharer's computer is asked about. */
    observeSource?: true;
    cursor?: string;
    limit?: number;
    filter?: 'all' | 'needs_attention' | 'brokered' | 'direct' | 'external_api';
}>;

/** Recipient metadata counts share the catalog's admitted candidate owner. */
export async function countTeamCredentialResourcesInTx(tx: Tx, input: CredentialReadInput & Readonly<{ admittedTeamActor?: TeamActorContext }>) {
    if (!await isServerFeatureEnabledForHome('teams.credentialResources', { tx, env: input.authentication.env })) {
        return { ok: false as const, error: 'feature_disabled' as const };
    }
    const actor = input.admittedTeamActor ?? await resolveTeamActorContextInTx(tx, input);
    if (!actor?.capabilities.viewTeam) return { ok: false as const, error: 'not_found_or_not_visible' as const };
    const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
    if (!qualification.ok) return qualification;
    const sql = prismaRuntime.sql;
    const resourceTable = prismaRuntime.raw(getDbProviderFromEnv(process.env, 'postgres') === 'mysql'
        ? '`TeamCredentialResource`' : '"TeamCredentialResource"');
    const predicate = teamCredentialRecipientCatalogSql({ accountId: input.actorAccountId,
        teamIds: [input.teamId], resourceId: input.resourceId });
    const [row] = await tx.$queryRaw<{ count: bigint | number }[]>(sql`
        SELECT COUNT(*) AS count FROM ${resourceTable} a WHERE ${predicate}
    `);
    const count = Number(row?.count ?? 0);
    return { ok: true as const, count };
}

export async function readTeamCredentialCatalogInTx(tx: Tx, input: CredentialReadInput) {
    const actor = await resolveTeamActorContextInTx(tx, input);
    if (!actor?.capabilities.viewTeam) return { ok: false as const, error: "not_found_or_not_visible" as const };
    const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
    if (!qualification.ok) return qualification;
    const queryKey = `v1:credential-recipient:${input.teamId}:${input.application ? JSON.stringify(input.application) : ''}${input.resourceId ? `:resource:${JSON.stringify(input.resourceId)}` : ''}`;
    return readAdmittedTeamCredentialCatalogInTx(tx, { ...input, teamIds: [input.teamId], queryKey, selectedTeamScope: true });
}

/** Qualify the requested Teams once for the shared recipient candidate window. */
export async function readTeamCredentialDiscoveryInTx(tx: Tx, input: Omit<CredentialReadInput, 'teamId'> & Readonly<{
    teamIds: readonly string[];
    resourceIds?: readonly string[];
    applications?: readonly ProviderBrokerApplicationBindingV1[];
}>) {
    const requestedTeams = new Set(input.teamIds);
    const selectedResources = input.resourceIds === undefined ? undefined
        : await readSelectedTeamCredentialResourceIdentitiesInTx(tx, input.resourceIds);
    const teamIds = requestedTeams.size > 0 || selectedResources === undefined ? [...requestedTeams]
        : [...new Set(selectedResources.map(row => row.teamId))];
    const teamKey = JSON.stringify([...requestedTeams].sort());
    const legacyApplicationKey = input.application ? JSON.stringify(input.application) : '';
    const queryKey = `v1:credential-discovery:${teamKey}:${legacyApplicationKey}`
        + (input.applications ? `:applications:${JSON.stringify(input.applications)}` : '')
        + (input.resourceIds ? `:resources:${JSON.stringify([...new Set(input.resourceIds)].sort())}` : '');
    // For inferred Teams, audience eligibility must precede qualification
    // failures so a guessed resource ID doesn't expose an unrelated Team.
    let selectedWindow: Awaited<ReturnType<typeof readTeamCredentialResourceCandidatesInTx>> | undefined;
    if (selectedResources !== undefined) {
        const decoded = input.cursor ? decodeTeamCredentialResourcesCursorV1(input.cursor, queryKey) : null;
        if (decoded?.status === 'invalid') return { ok: false as const, error: 'invalid_resource_input' as const };
        selectedWindow = await readTeamCredentialResourceCandidatesInTx(tx, {
            selection: { kind: 'recipient', accountId: input.actorAccountId, teamIds, selectedResources },
            after: decoded?.status === 'ok' ? decoded.cursor : null,
            limit: input.limit ?? 50,
        });
    }
    const qualificationTeamIds = [...new Set([
        ...requestedTeams,
        ...(selectedWindow?.slice(0, input.limit ?? 50).map(row => row.teamId) ?? []),
    ])];
    const actors = await resolveTeamActorContextsInTx(tx, { teamIds: qualificationTeamIds, actorAccountId: input.actorAccountId });
    const visible = qualificationTeamIds.flatMap(teamId => {
        const actor = actors.get(teamId);
        return actor?.capabilities.viewTeam ? [actor] : [];
    });
    const qualifications = await qualifyTeamCredentialOperationsInTx(tx, visible, input.authentication);
    const admittedTeamIds: string[] = [];
    const failures: Array<{ teamId: string; error: TeamCredentialErrorCodeV1 }> = [];
    for (const teamId of qualificationTeamIds) {
        const actor = actors.get(teamId);
        if (!actor?.capabilities.viewTeam) {
            if (requestedTeams.has(teamId)) failures.push({ teamId, error: 'not_found_or_not_visible' });
            continue;
        }
        const qualification = qualifications.get(teamId);
        if (!qualification?.ok) {
            failures.push({ teamId, error: qualification?.error ?? 'team_authentication_policy_unavailable' });
            continue;
        }
        admittedTeamIds.push(teamId);
    }
    const result = await readAdmittedTeamCredentialCatalogInTx(tx, {
        ...input, teamIds: admittedTeamIds, queryKey, selectedWindow,
        includeApplicationProjection: input.applications !== undefined,
    });
    return result.ok ? { ...result, page: { ...result.page, failures } } : result;
}

/** Both recipient operations share the same current entitlement/material/source projection. */
async function readAdmittedTeamCredentialCatalogInTx(tx: Tx, input: Omit<CredentialReadInput, 'teamId'> & Readonly<{
    teamIds: readonly string[];
    queryKey: string;
    selectedTeamScope?: true;
    selectedWindow?: Awaited<ReturnType<typeof readTeamCredentialResourceCandidatesInTx>>;
    includeApplicationProjection?: boolean;
}>) {
    const limit = input.limit ?? 50;
    const queryKey = input.queryKey;
    const decoded = input.cursor ? decodeTeamCredentialResourcesCursorV1(input.cursor, queryKey) : null;
    if (decoded?.status === 'invalid') return { ok: false as const, error: 'invalid_resource_input' as const };
    const after = decoded?.status === 'ok' ? decoded.cursor : null;
    const projected: Array<{ row: ResourceRow; resource: NonNullable<Awaited<ReturnType<typeof projectCatalogEntryInTx>>> }> = [];
    const projectionFactsByResourceId = new Map<string, Parameters<NonNullable<Parameters<typeof projectCatalogEntryInTx>[7]>>[0]>();
    const candidateWindow = input.selectedWindow ?? await readTeamCredentialResourceCandidatesInTx(tx, {
        selection: { kind: 'recipient', accountId: input.actorAccountId, teamIds: input.teamIds, resourceId: input.resourceId }, after, limit,
    });
    const hasMoreCandidates = candidateWindow.length > limit;
    const candidatePage = candidateWindow.slice(0, limit);
    const candidates = input.selectedWindow ? (() => {
        const admittedTeams = new Set(input.teamIds);
        return candidatePage.filter(row => admittedTeams.has(row.teamId));
    })() : candidatePage;
    if (candidates.length > 0) {
        const audiences = await readAudiencesInTx(tx, candidates.map(row => row.id));
        const candidateSources = candidates.map(row => {
            const parsed = readTeamCredentialSourceBinding(row.sourceBindingJson);
            return parsed.success ? parsed.data : null;
        });
        const sourceResolutions = await resolveTeamCredentialResourceSourcesInTx(tx, candidates.map((row, index) => ({
            custodianAccountId: row.custodianAccountId, source: candidateSources[index],
        })));
        const membershipAccountsByTeam = new Map<string, Set<string>>();
        for (const row of candidates) {
            const accounts = membershipAccountsByTeam.get(row.teamId) ?? new Set([input.actorAccountId]);
            accounts.add(row.custodianAccountId);
            membershipAccountsByTeam.set(row.teamId, accounts);
        }
        const [membershipRows, materialRows, recipientRow, deliveryActivityRows, teams] = await Promise.all([tx.teamMembership.findMany({
            // At most one Team and actor bind per candidate, plus its custodian:
            // the existing 100-candidate page keeps this below the portable ceiling.
            where: { OR: [...membershipAccountsByTeam].map(([teamId, accountIds]) => ({
                teamId, accountId: { in: [...accountIds] },
            })) },
            select: {
                id: true, teamId: true, accountId: true, role: true, status: true, sessionAccessStartsAt: true,
                account: { select: { status: true, name: true, username: true } }, team: { select: { archivedAt: true } },
                groupMemberships: { select: {
                    teamGroupId: true, nativeContribution: true, sessionAccessStartsAt: true,
                    group: { select: { teamId: true, archivedAt: true } },
                } },
            },
        }), tx.teamCredentialRecipientMaterial.findMany({
            where: { resourceId: { in: candidates.map(row => row.id) }, recipientAccountId: input.actorAccountId },
            select: { resourceId: true, sourceMemberKey: true, sourceVersion: true, recipientMode: true, recipientContentPublicKeyFingerprint: true },
        }), tx.account.findUnique({
            where: { id: input.actorAccountId },
            select: { id: true, publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true,
                pqRecoveryRotationProofV1: true },
        }), tx.teamCredentialActivityEvent.findMany({
            where: { resourceId: { in: candidates.map(row => row.id) }, actorAccountId: input.actorAccountId, kind: 'direct_delivered' },
            select: { resourceId: true },
        }), tx.team.findMany({
            where: { id: { in: [...new Set(candidates.map(row => row.teamId))] } },
            select: { id: true, paidSeats: true, planEndsAt: true },
        })]);
        const teamPlans = new Map(teams.map(team => [team.id, team]));
        const membershipByTeamAndAccount = new Map(membershipRows.map(row => [JSON.stringify([row.teamId, row.accountId]), row]));
        const recipientBinding = recipientRow === null ? undefined
            : (await readTeamCredentialRecipientBindingsInTx(tx, [recipientRow])).get(recipientRow.id);
        const deliveredResourceIds = new Set(deliveryActivityRows.map(row => row.resourceId));
        const materialsByResource = new Map<string, typeof materialRows>();
        for (const material of materialRows) {
            const current = materialsByResource.get(material.resourceId) ?? [];
            current.push(material);
            materialsByResource.set(material.resourceId, current);
        }
        const candidateProjectionInputs = candidates.map((row, index) => {
            const audience = audiences.get(row.id) ?? NO_AUDIENCE;
            const actorMembershipRow = membershipByTeamAndAccount.get(JSON.stringify([row.teamId, input.actorAccountId]));
            const actorMembership = actorMembershipRow ? projectExternalKeyMembership(actorMembershipRow) : null;
            const actorGroups = actorMembershipRow ? projectExternalKeyGroupMemberships(actorMembershipRow) : [];
            const custodianRow = membershipByTeamAndAccount.get(JSON.stringify([row.teamId, row.custodianAccountId]));
            const entitlement = projectTeamCredentialEntitlement({
                resource: { ...row, team: teamPlans.get(row.teamId)!,
                    groupGrants: audience.groupGrants, memberGrants: audience.memberGrants },
                membership: actorMembership,
                custodianMembership: custodianRow ? projectExternalKeyMembership(custodianRow) : null,
                groupMemberships: actorGroups,
            });
            const scopeContributions = input.selectedTeamScope ? resolveTeamResourceGrantMatchedContributionsFromFacts({
                teamId: row.teamId, membership: actorMembership, groupMemberships: actorGroups,
                grants: [
                    ...(row.allMembersDeliveryMode === null ? [] : [{ principal: { kind: 'team' as const }, contribution: 'team' as const }]),
                    ...audience.groupGrants.map(grant => ({ principal: { kind: 'team_group' as const, teamGroupId: grant.teamGroupId }, contribution: 'group' as const })),
                    ...audience.memberGrants.map(grant => ({ principal: { kind: 'team_member' as const, teamMembershipId: grant.teamMembershipId }, contribution: 'team' as const })),
                ],
            }) : [];
            const sharedWithTeamScope = input.selectedTeamScope ? resourceTeamShareScopeV1({
                team: scopeContributions.includes('team'), group: scopeContributions.includes('group'),
            }) : undefined;
            return { row, index, audience, entitlement, sharedWithTeamScope,
                sourceOwnerDisplayName: custodianRow ? resolveAccountDisplayLabelV1(custodianRow.account) : null };
        });
        const usageEvaluations = await evaluateTeamCredentialUsageAdmissionLimitsForResourcesInTx(tx, {
            resourceIds: candidateProjectionInputs.flatMap(({ row, entitlement }) => (
                entitlement.ok && entitlement.mayBroker ? [row.id] : []
            )),
            actorAccountId: input.actorAccountId,
        });
        const page = await Promise.all(candidateProjectionInputs.map(async ({ row, index, audience, entitlement, sourceOwnerDisplayName, sharedWithTeamScope }) => ({
            row,
            sourceOwnerDisplayName,
            sharedWithTeamScope,
            resource: await projectCatalogEntryInTx(
                tx,
                row,
                candidateSources[index] ?? null,
                audience,
                input.actorAccountId,
                sourceResolutions[index],
                entitlement,
                facts => projectionFactsByResourceId.set(row.id, facts),
                usageEvaluations.get(row.id) ?? null,
                projectCurrentDirectMaterialReferences({
                    row,
                    source: candidateSources[index] ?? null,
                    sourceResolution: sourceResolutions[index] ?? null,
                    materials: materialsByResource.get(row.id) ?? [],
                    recipientBinding,
                }),
                deliveredResourceIds.has(row.id),
            ),
        })));
        projected.push(...page.flatMap(value => value.resource ? [{ row: value.row, resource: {
            ...value.resource, sourceOwnerDisplayName: value.sourceOwnerDisplayName,
            ...(value.sharedWithTeamScope === undefined ? {} : { sharedWithTeamScope: value.sharedWithTeamScope }),
        } }] : []));
    }
    const selected = projected.slice(0, limit);
    const resources = selected.map(value => value.resource);
    const lastProcessedRow = candidatePage.at(-1) ?? null;
    const projectionRequests: TeamCredentialCatalogProjectionRequest[] = [];
    const nativeTargetsByCustodian = new Map<string, ReturnType<typeof readManagedNativeCredentialTargetInTx>>();
    const unavailableNativeResourceIds = new Set<string>();
    if (input.application || input.includeApplicationProjection) {
        for (const { row, resource } of selected) {
            if (sourceRequiresReconnect(resource.readiness)) continue;
            const facts = projectionFactsByResourceId.get(row.id);
            if (!facts || facts.entitlement.allowedRoutes.length === 0) continue;
            const entitlement = facts.entitlement;
            const placementRead = readTeamCredentialBrokerPlacement(row);
            const hasBrokerPlacement = placementRead.ok && placementRead.placement !== null;
            const source = facts.source;
            if (source === null) continue;
            let policy: unknown;
            try {
                policy = row.requestPolicyJson === null ? null : JSON.parse(row.requestPolicyJson);
            } catch {
                continue;
            }
            if (!facts.sessionUsePolicyValid) continue;
            const requestPolicy = TeamCredentialResourceSummaryV1Schema.shape.requestPolicy.safeParse(policy);
            if (!requestPolicy.success) continue;
            const directMaterialReferences = entitlement.mayReceiveDirect ? facts.directMaterialReferences : [];
            const base = {
                resourceId: row.id,
                teamId: row.teamId,
                resourceRevision: row.revision,
                custodianAccountId: row.custodianAccountId,
                brokerMachineId: row.brokerMachineId,
                brokerPoolId: row.brokerPoolId,
                source,
                allowedModelIds: requestPolicy.data?.allowedModelIds ?? null,
            };
            if (entitlement.mayBroker && hasBrokerPlacement) {
                projectionRequests.push({ ...base, deliveryMode: "brokered",
                    ...(requestPolicy.data?.allowedProtocolKinds != null ? { allowedProtocolKinds: requestPolicy.data.allowedProtocolKinds } : {}),
                    reasoningEffort: requestPolicy.data?.reasoningEffort, directMaterialReferences: [] });
            }
            if (entitlement.mayReceiveDirect) {
                projectionRequests.push({ ...base, deliveryMode: "direct", directMaterialReferences });
            }
            if (entitlement.allowedRoutes.includes('vendor-native')) {
                let target = nativeTargetsByCustodian.get(row.custodianAccountId);
                if (!target && input.executionMachineId && source.kind === 'provider_connection') {
                    target = readManagedNativeCredentialTargetInTx(tx, { accountId: input.actorAccountId,
                        executionMachineId: input.executionMachineId, resourceCustodianAccountId: row.custodianAccountId });
                    nativeTargetsByCustodian.set(row.custodianAccountId, target);
                }
                const nativeTarget = target ? await target : null;
                if (nativeTarget) projectionRequests.push({ ...base, deliveryMode: 'vendor-native',
                    nativeTarget,
                    directMaterialReferences: [] });
                else if (input.application) {
                    resource.deliveryUnavailableReason = 'provider_credential_transport_unavailable';
                    resource.recoveryAction = 'choose_another_resource';
                } else {
                    unavailableNativeResourceIds.add(resource.id);
                }
            }
        }
    }
    return { ok: true as const, page: {
        resources,
        nextCursor: hasMoreCandidates && lastProcessedRow ? encodeTeamCredentialResourcesCursorV1({
            queryKey, id: lastProcessedRow.id,
        }) : null,
    }, projectionRequests, unavailableNativeResourceIds,
    // Private inputs for the route's live placement projection; never serialized
    // into the recipient DTO or used as a second entitlement decision.
    brokerReadinessRequests: selected.flatMap(({ row, resource }) => resource.mayBroker
        && !sourceRequiresReconnect(resource.readiness)
        && projectionFactsByResourceId.get(row.id)?.sourceIsCurrent
        && projectionFactsByResourceId.get(row.id)?.sessionUsePolicyValid ? [{
        resource: { id: row.id, custodianAccountId: row.custodianAccountId,
            brokerMachineId: row.brokerMachineId, brokerPoolId: row.brokerPoolId },
        hasCurrentDirectMaterial: resource.mayReceiveDirect && resource.directMaterialState === 'current',
        credentialSource: (() => {
            const source = projectionFactsByResourceId.get(row.id)?.source;
            return (source?.kind === 'connected_account' && !source.providerPurpose)
                || (source?.kind === 'provider_connection' && input.observeSource)
                ? { source, teamId: row.teamId, resourceRevision: row.revision }
                : null;
        })(),
    }] : []),
    };
}

export async function readTeamCredentialResourcePageInTx(tx: Tx, input: CredentialReadInput) {
    const actor = await resolveTeamActorContextInTx(tx, input);
    if (!actor?.capabilities.viewTeam) return { ok: false as const, error: "not_found_or_not_visible" as const };
    const viewer = resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt });
    const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
    if (!qualification.ok) return qualification;
    const qualifiedViewer = qualification.ok ? viewer : { manageCredentials: false, offerOwnCredential: false };
    const filter = input.filter ?? 'all';
    const limit = input.limit ?? 50;
    const queryKey = teamCredentialResourcesQueryKeyV1({
        teamId: input.teamId, filter,
    });
    const decoded = input.cursor ? decodeTeamCredentialResourcesCursorV1(input.cursor, queryKey) : null;
    if (decoded?.status === 'invalid') return { ok: false as const, error: 'invalid_resource_input' as const };
    const after = decoded?.status === 'ok' ? decoded.cursor : null;
    const deliveryMode = filter === 'brokered' || filter === 'direct' ? filter : null;
    const now = new Date();
    const readAdministrationCandidates = async (candidateAfter: typeof after, windowSize: number = limit) => await tx.teamCredentialResource.findMany({
        where: {
            teamId: input.teamId,
            ...(!qualifiedViewer.manageCredentials ? { custodianAccountId: input.actorAccountId } : {}),
            ...(deliveryMode ? { AND: [
                teamCredentialAudienceDeliveryWhere(deliveryMode),
                ...(candidateAfter ? [{ id: { gt: candidateAfter.id } }] : []),
            ] }
                : filter === 'external_api' ? {
                    enabled: true,
                    sessionUsePolicy: 'personal_allowed',
                    externalApiKeys: { some: {
                        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
                        membership: { status: 'active', account: { status: 'active' } },
                    } },
                }
                : {}),
            ...(!deliveryMode && candidateAfter ? { id: { gt: candidateAfter.id } } : {}),
        },
        orderBy: { id: 'asc' },
        take: windowSize + 1,
    });
    let externalApiAudiences: Map<string, ResourceAudience> | null = null;
    let administrationRowsWithLookahead: readonly ResourceRow[];
    let hasMore: boolean;
    let lastProcessedCandidate: ResourceRow | null;
    if (filter === 'external_api') {
        // A key's current assignment is not expressible in the keyset predicate,
        // so retained rows are sparser than the candidate window. Advance through
        // bounded candidate windows until the page fills or the keyset is
        // exhausted, so the first window never answers an empty page beside a
        // cursor that still points at matching rows.
        const retained: ResourceRow[] = [];
        const retainedAudiences = new Map<string, ResourceAudience>();
        let windowAfter = after;
        let moreCandidates = false;
        let lastCandidate: ResourceRow | null = null;
        // The keyset is the bound: the walk stops when the page fills or the
        // Team's own resources are exhausted, the same storage boundary the
        // unfiltered listing already scans. A local window budget would answer
        // an empty page beside a cursor that still points at matching rows.
        //
        // The candidate window is the largest page this contract can already be
        // asked for (`TeamCredentialResourceListInputV1Schema.limit`), not the
        // caller's chosen page size, so the number of candidate reads follows
        // the Team's own keyset instead of multiplying as the requested page
        // shrinks. It is not a new bound: one request may already ask for this
        // many rows.
        while (true) {
            const candidates = await readAdministrationCandidates(windowAfter, EXTERNAL_API_CANDIDATE_WINDOW);
            moreCandidates = candidates.length > EXTERNAL_API_CANDIDATE_WINDOW;
            const processed = candidates.slice(0, EXTERNAL_API_CANDIDATE_WINDOW);
            if (processed.length === 0) break;
            const current = await retainResourcesWithCurrentExternalApiKeyInTx(tx, processed, now);
            for (const [key, value] of current.audiences) retainedAudiences.set(key, value);
            const retainedIds = new Set(current.rows.map((row) => row.id));
            let consumed = 0;
            for (const candidate of processed) {
                consumed += 1;
                lastCandidate = candidate;
                if (retainedIds.has(candidate.id)) retained.push(candidate);
                if (retained.length === limit) break;
            }
            if (consumed < processed.length) {
                moreCandidates = true;
                break;
            }
            if (retained.length === limit || !moreCandidates || lastCandidate === null) break;
            windowAfter = { id: lastCandidate.id };
        }
        externalApiAudiences = retainedAudiences;
        administrationRowsWithLookahead = retained;
        hasMore = moreCandidates;
        lastProcessedCandidate = lastCandidate;
    } else {
        administrationRowsWithLookahead = await readAdministrationCandidates(after);
        hasMore = administrationRowsWithLookahead.length > limit;
        lastProcessedCandidate = administrationRowsWithLookahead.slice(0, limit).at(-1) ?? null;
    }
    const administrationRows = administrationRowsWithLookahead.slice(0, limit);
    const resourceIds = administrationRows.map(row => row.id);
    const custodianAccountIds = [...new Set(administrationRows.map(row => row.custodianAccountId))];
    const [audiences, sourceOwners, activeLimits] = await Promise.all([
        externalApiAudiences ?? readAudiencesInTx(tx, resourceIds),
        tx.account.findMany({
            where: { id: { in: custodianAccountIds } },
            select: { id: true, name: true, username: true },
        }),
        tx.teamCredentialUsageLimit.findMany({
            where: { resourceId: { in: resourceIds }, enabled: true },
            select: { resourceId: true },
        }),
    ]);
    const brokerPresentations = await projectTeamCredentialBrokerPresentationsInTx(
        tx,
        administrationRows.map(row => row.custodianAccountId),
    );
    // Resolve the page through the canonical source repositories in bounded
    // batches. Several resources can intentionally offer the same source with
    // different Team audiences/policies; currentness must not become one
    // database round-trip per presentation row.
    const parsedSources = new Map<string, ReturnType<typeof TeamCredentialSourceBindingV1Schema.parse> | null>();
    const sourceResolutionRequests: Array<Readonly<{
        resourceId: string;
        custodianAccountId: string;
        source: ReturnType<typeof TeamCredentialSourceBindingV1Schema.parse>;
    }>> = [];
    for (const row of administrationRows) {
        const parsed = readTeamCredentialSourceBinding(row.sourceBindingJson);
        const source = parsed.success ? parsed.data : null;
        parsedSources.set(row.id, source);
        if (source === null) continue;
        sourceResolutionRequests.push({
            resourceId: row.id,
            custodianAccountId: row.custodianAccountId,
            source,
        });
    }
    const resolvedSources = await resolveTeamCredentialResourceSourcesInTx(
        tx,
        sourceResolutionRequests.map(({ custodianAccountId, source }) => ({
            custodianAccountId,
            source,
        })),
    );
    const sourceResolutionByResourceId = new Map<string, TeamCredentialResourceSourceResolution>(
        sourceResolutionRequests.map((request, index) => [
            request.resourceId,
            resolvedSources[index]!,
        ]),
    );
    const sourceOwnerNames = new Map(sourceOwners.map((account) => [
        account.id,
        resolveAccountDisplayLabelV1(account),
    ]));
    const activeLimitCounts = new Map<string, number>();
    for (const limitRow of activeLimits) {
        activeLimitCounts.set(limitRow.resourceId, (activeLimitCounts.get(limitRow.resourceId) ?? 0) + 1);
    }
    const projections = await Promise.all(administrationRows
        .map(row => projectSummary(tx, row, audiences.get(row.id) ?? NO_AUDIENCE, input.actorAccountId, {
            isQualifiedTeamManager: qualifiedViewer.manageCredentials,
            isQualifiedTeamMember: qualification.ok && actor.capabilities.viewTeam,
        }, {
            sourceOwnerDisplayName: sourceOwnerNames.get(row.custodianAccountId) ?? null,
            activeUsageLimitCount: activeLimitCounts.get(row.id) ?? 0,
            brokerPresentation: brokerPresentations.get(row.custodianAccountId),
            sourceResolution: sourceResolutionByResourceId.get(row.id) ?? null,
        })));
    const resources = projections
        .filter((projection): projection is Extract<typeof projection, { ok: true }> => projection.ok)
        .map(projection => projection.resource);
    const lastRow = lastProcessedCandidate;
    const resourceById = new Map(resources.map(resource => [resource.id, resource]));
    const readinessResources = administrationRows.flatMap(row => {
        const visible = resourceById.get(row.id);
        return visible ? [projectPrivateBrokerReadinessResource(row, visible, parsedSources.get(row.id) ?? null,
            brokerPresentations.get(row.custodianAccountId) ?? { eligibleTargets: [], eligiblePools: [] })] : [];
    });
    return { ok: true as const, readinessResources, page: {
        resources,
        nextCursor: hasMore && lastRow ? encodeTeamCredentialResourcesCursorV1({
            queryKey, id: lastRow.id,
        }) : null,
        viewer: {
            manageCredentials: qualifiedViewer.manageCredentials,
            offerOwnCredential: qualifiedViewer.offerOwnCredential,
        },
    } };
}

/** Internal broker inputs are never serialized to a non-custodian manager. */
function projectPrivateBrokerReadinessResource(
    row: ResourceRow,
    visible: TeamCredentialResourceSummaryV1,
    source: TeamCredentialSourceBindingV1 | null,
    brokerPresentation: Awaited<ReturnType<typeof projectTeamCredentialBrokerPresentationInTx>>,
): TeamCredentialResourceSummaryV1 {
    const placement = readTeamCredentialBrokerPlacement(row);
    return {
        ...visible,
        source,
        brokerPlacement: placement.ok ? placement.placement : null,
        brokerPresentation: {
            selectedTarget: brokerPresentation.eligibleTargets.find(target => target.machineId === row.brokerMachineId) ?? null,
            eligibleTargets: [...brokerPresentation.eligibleTargets],
            selectedPool: brokerPresentation.eligiblePools.find(pool => pool.poolId === row.brokerPoolId) ?? null,
            eligiblePools: [...brokerPresentation.eligiblePools],
        },
    };
}

export async function readTeamCredentialResourceAdministrationInTx(tx: Tx, input: Readonly<{
    resourceId: string;
    actorAccountId: string;
    authentication: TeamOperationAuthenticationContext;
    includeAutomationScopes?: true;
}>) {
    const row = await tx.teamCredentialResource.findUnique({ where: { id: input.resourceId } });
    if (!row) return { ok: false as const, error: "not_found_or_not_visible" as const };
    const account = await tx.account.findUnique({
        where: { id: input.actorAccountId },
        select: { status: true },
    });
    if (account?.status !== "active") return { ok: false as const, error: "not_found_or_not_visible" as const };
    const actor = await resolveTeamActorContextInTx(tx, {
        teamId: row.teamId,
        actorAccountId: input.actorAccountId,
    });
    if (!actor?.capabilities.viewTeam) {
        return { ok: false as const, error: "not_found_or_not_visible" as const };
    }
    const viewer = resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt });
    const isSourceCustodian = row.custodianAccountId === input.actorAccountId;
    if (!viewer.manageCredentials && !isSourceCustodian) {
        return { ok: false as const, error: "not_found_or_not_visible" as const };
    }
    const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
    if (!qualification.ok) return qualification;
    const [audiences, brokerPresentation] = await Promise.all([
        readAudiencesInTx(tx, [row.id], input.includeAutomationScopes),
        projectTeamCredentialBrokerPresentationInTx(tx, row.custodianAccountId),
    ]);
    const audience = audiences.get(row.id) ?? NO_AUDIENCE;
    const projected = await projectSummary(tx, row, audience, input.actorAccountId, {
        isQualifiedTeamManager: viewer.manageCredentials,
        isQualifiedTeamMember: true,
    }, { brokerPresentation });
    if (!projected.ok) return { ok: false as const, error: "resource_corrupt" as const };
    const source = readTeamCredentialSourceBinding(row.sourceBindingJson);
    const resource = projected.resource;
    if (input.includeAutomationScopes) {
        const automationScopes: TeamCredentialAutomationScopeV1[] = [];
        const allMembers = row.allMembersDeliveryMode === null ? null : readTeamCredentialAllowedRoutes(row.allMembersDeliveryMode);
        if (allMembers?.success && allMembers.data.includes('brokered')) {
            automationScopes.push({ grant: { kind: 'team' }, allowed: row.allMembersAllowTeamAutomations });
        }
        for (const grant of audience.groupGrants) {
            const routes = readTeamCredentialAllowedRoutes(grant.deliveryMode);
            if (routes.success && routes.data.includes('brokered')) automationScopes.push({
                grant: { kind: 'team_group', teamGroupId: grant.teamGroupId }, allowed: grant.allowTeamAutomations === true,
            });
        }
        for (const grant of audience.memberGrants) {
            const routes = readTeamCredentialAllowedRoutes(grant.deliveryMode);
            if (routes.success && routes.data.includes('brokered')) automationScopes.push({
                grant: { kind: 'team_member', teamMembershipId: grant.teamMembershipId }, allowed: grant.allowTeamAutomations === true,
            });
        }
        return { ...projected, resource: { ...resource, automationScopes },
            readinessResource: projectPrivateBrokerReadinessResource(row, resource, source.success ? source.data : null, brokerPresentation) };
    }
    return { ...projected, readinessResource: projectPrivateBrokerReadinessResource(row, resource,
        source.success ? source.data : null, brokerPresentation) };
}

/**
 * Shared source-detail and direct-reconciler read within the authenticated
 * custodian's rows. Source detail selects an exact stable logical identity;
 * reconciliation selects that custodian's qualified, active direct sources.
 *
 * `custodianAccountId` is always constrained before stored JSON is inspected.
 * The locator is therefore only a selector within the caller's own rows, never
 * a claim that the caller owns an Account, Pool, or Provider connection. Source
 * revision fields are intentionally excluded so stale/replaced sources remain
 * withdrawable.
 */
export async function readTeamCredentialSourceResourceAdministrationInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    authentication: TeamOperationAuthenticationContext;
    cursor?: string;
    limit?: number;
}> & Readonly<{ source: TeamCredentialSourceLocatorV1; scope?: never } | { scope: 'custodian'; source?: never; projection?: 'sources' }>) {
    const account = await tx.account.findUnique({
        where: { id: input.actorAccountId },
        select: { status: true, name: true, username: true },
    });
    if (account?.status !== "active") {
        return { ok: false as const, error: "not_found_or_not_visible" as const };
    }
    const locatorKey = input.source ? teamCredentialSourceLocatorKeyV1(input.source) : null;
    const limit = input.limit ?? 50;
    const queryKey = input.scope === 'custodian' ? `v1:credential-direct-custodian:${input.actorAccountId}`
        : `v1:credential-source-resources:${input.actorAccountId}:${locatorKey}`;
    const decoded = input.cursor ? decodeTeamCredentialResourcesCursorV1(input.cursor, queryKey) : null;
    if (decoded?.status === 'invalid') return { ok: false as const, error: 'invalid_resource_input' as const };
    const after = decoded?.status === 'ok' ? decoded.cursor : null;
    const matchesSource = (row: ResourceRow) => {
        if (input.scope === 'custodian') return true;
        const source = readTeamCredentialSourceBinding(row.sourceBindingJson);
        return source.success
            && teamCredentialSourceLocatorKeyV1(teamCredentialSourceLocatorV1(source.data)) === locatorKey;
    };
    const candidateWindow = await readTeamCredentialResourceCandidatesInTx(tx, {
        selection: { kind: 'custodian', accountId: input.actorAccountId, source: input.source,
            ...(input.scope === 'custodian' ? { directOnly: true as const } : {}) }, after, limit,
    });
    const processedCandidates = candidateWindow.slice(0, limit);
    const pageRows = processedCandidates.filter(matchesSource);
    const lastProcessedCandidate = processedCandidates.at(-1) ?? null;
    const actorContexts = await resolveTeamActorContextsInTx(tx, {
        teamIds: pageRows.map(row => row.teamId), actorAccountId: input.actorAccountId,
    });
    const viewableActors = [...new Set(pageRows.map(row => row.teamId))].flatMap((teamId) => {
        const actor = actorContexts.get(teamId) ?? null;
        return actor?.capabilities.viewTeam ? [actor] : [];
    });
    const qualifications = await qualifyTeamCredentialOperationsInTx(tx, viewableActors, input.authentication);
    const actors = new Map([...new Set(pageRows.map(row => row.teamId))].map((teamId) => {
        const actor = actorContexts.get(teamId) ?? null;
        return [teamId, {
            actor,
            qualification: qualifications.get(teamId) ?? { ok: false as const },
        }] as const;
    }));
    const nextCursor = candidateWindow.length > limit && lastProcessedCandidate ? encodeTeamCredentialResourcesCursorV1({
        queryKey, id: lastProcessedCandidate.id,
    }) : null;
    if (input.scope === 'custodian' && input.projection === 'sources') {
        const directSources = pageRows.flatMap(row => {
            if (!actors.get(row.teamId)?.qualification.ok) return [];
            const source = readTeamCredentialSourceBinding(row.sourceBindingJson);
            const delivery = readTeamCredentialDeliveryConfiguration(row.disclosureCeiling);
            return source.success && delivery.success && delivery.data.policy.preferredAllowedModes.includes('direct')
                ? [{ id: row.id, teamId: row.teamId, source: source.data }] : [];
        });
        // Source eligibility/currentness is checked on preparation and publication.
        return { ok: true as const, readinessResources: [], page: { resources: [], nextCursor }, directSources };
    }
    const parsedSources = pageRows.map(row => {
        const parsed = readTeamCredentialSourceBinding(row.sourceBindingJson);
        return parsed.success ? parsed.data : null;
    });
    const sourceResolutions = await resolveTeamCredentialResourceSourcesInTx(tx, pageRows.map((row, index) => ({
        custodianAccountId: row.custodianAccountId, source: parsedSources[index],
    })));
    const brokerPresentations = await projectTeamCredentialBrokerPresentationsInTx(tx, [input.actorAccountId]);
    const projected = await Promise.all(pageRows.map(async (row, index) => {
        const context = actors.get(row.teamId);
        const actor = context?.actor ?? null;
        const qualification = context?.qualification ?? { ok: false as const };
        const isQualifiedTeamMember = qualification.ok && actor?.capabilities.viewTeam === true;
        if (input.scope === 'custodian' && !isQualifiedTeamMember) return null;
        const isQualifiedTeamManager = qualification.ok && actor !== null
            && resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt }).manageCredentials;
        const summary = await projectSummary(tx, row, NO_AUDIENCE, input.actorAccountId, {
            isQualifiedTeamManager,
            isQualifiedTeamMember,
        }, {
            sourceOwnerDisplayName: resolveAccountDisplayLabelV1(account),
            brokerPresentation: brokerPresentations.get(input.actorAccountId),
            sourceResolution: sourceResolutions[index] ?? null,
        });
        if (!summary.ok) return null;
        const resource = summary.resource;
        if (input.scope === 'custodian' && (!resource.enabled || resource.source === null
            || !resource.deliveryPolicy.preferredAllowedModes.includes('direct'))) return null;
        return {
            resource: TeamCredentialSourceResourceAdministrationV1Schema.parse({
                id: resource.id,
                team: isQualifiedTeamMember && actor !== null ? { id: row.teamId, name: actor.team.name } : null,
                displayName: resource.displayName,
                enabled: resource.enabled,
                revision: resource.revision,
                deliveryPolicy: resource.deliveryPolicy,
                ...(resource.directExportFailure ? { directExportFailure: resource.directExportFailure } : {}),
                brokerPlacement: resource.brokerPlacement,
                brokerPresentation: resource.brokerPresentation,
                readiness: resource.readiness,
                recoveryAction: resource.recoveryAction,
                capabilities: resource.capabilities,
                createdAt: resource.createdAt,
                updatedAt: resource.updatedAt,
            }),
            readinessResource: resource,
        };
    }));
    const visible = projected.filter((row): row is NonNullable<typeof row> => row !== null);
    const resources = visible;
    return {
        ok: true as const,
        readinessResources: resources.map(row => row.readinessResource),
        page: {
            resources: resources.map(row => row.resource),
            nextCursor,
        },
    };
}
