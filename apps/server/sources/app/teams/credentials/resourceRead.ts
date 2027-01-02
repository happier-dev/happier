import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { computeTeamCredentialSourceMemberKeyV1, matchesTeamCredentialSourceVersionBasisV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { TeamCredentialDeliveryModeV1Schema, TeamCredentialDisclosureCeilingV1Schema, TeamCredentialResourceCatalogEntryV1Schema, TeamCredentialResourceAudienceGrantV1Schema, TeamCredentialResourceMemberGrantV1Schema, TeamCredentialResourceAccountGrantV1Schema, TeamCredentialResourceSummaryV1Schema, TeamCredentialSessionUsePolicyV1Schema, decodeTeamCredentialResourcesCursorV1, encodeTeamCredentialResourcesCursorV1, teamCredentialResourcesQueryKeyV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamCredentialSourceBindingV1Schema, type TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { readTeamCredentialPoolMemberService, readTeamCredentialSourceBinding } from './sourceBindingRead';
import { readSelectedTeamCredentialResourceIdentitiesInTx, readTeamCredentialResourceCandidatesInTx, teamCredentialAudienceDeliveryWhere } from './resourceCandidateRead';
import { readTeamCredentialAllowedRoutes, readTeamCredentialDeliveryConfiguration } from './resourceDeliveryRead';
import { readManagedNativeCredentialTargetInTx } from '@/app/machines/managed/credentialDeliveryAdmission';
import { TeamCredentialSourceResourceAdministrationV1Schema, teamCredentialSourceLocatorKeyV1, teamCredentialSourceLocatorV1, type TeamCredentialSourceLocatorV1 } from '@happier-dev/protocol/teams';
import type { TeamCredentialProviderApplicationQueryV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import type { MachinePoolPrivateLabelProjectionV1 } from '@happier-dev/protocol/machines/pools/v1';

import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type { PlannedSessionTeamCredentialContextV1, TeamCredentialAutomationScopeV1, TeamCredentialErrorCodeV1, TeamCredentialRequestPolicyV1, TeamCredentialRequestProtocolKindV1, TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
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
import { readsWholeTeamCredentialUsage } from '@/app/usage/teamCredentialUsageInvalidation';
import { readTeamCredentialBrokerPlacement } from "./brokerPlacementResolver";
import {
    admitAccountCredentialResourceCustodianInTx,
    projectTeamCredentialEntitlement,
    TEAM_CREDENTIAL_ACCOUNT_GRANT_ENTITLEMENT_SELECT,
    type TeamCredentialEntitlementInput,
    mayUseTeamCredentialExternalApiKey,
    resolveTeamCredentialEntitlementInTx,
    isTeamCredentialEntitlementCatalogVisible,
    type TeamCredentialEntitlementDecision,
    teamCredentialRecipientCatalogSql,
} from "./resourceAccess";
import { isEffectiveTeamMembership, type TeamMembershipLifetimeContext } from "../memberships/effectiveMembership";
import { isEffectiveTeamGroupMembership, type TeamGroupMembershipLifetimeContext } from "../groups/effectiveGroupMembership";
import { sessionHistoryAccessOf } from "../memberships/sessionHistory";
import {
    parsePublishedTeamCredentialSourceVersions,
    projectTeamCredentialDirectSourceCurrentnesses,
    resolveTeamCredentialResourceSourceInTx,
    resolveTeamCredentialResourceSourcesInTx,
    type TeamCredentialResourceSourceResolution,
} from "./resourceSourceResolver";
import { teamCredentialDirectRowSourceKey } from './recipientMaterialStorage';
import { projectTeamCredentialBrokerAccountSource, projectTeamCredentialBrokerPersonSource } from './sourceResolution';
import { brokerPermissionWithdrawalRowSelect, readTeamCredentialBrokerPermissionForSource, readTeamCredentialBrokerRecipientKey, teamCredentialBrokerRecipientKeySelect } from './privateBrokerRecipient';
import { projectSourceAuthenticationReadiness, sourceRequiresReconnect } from './sourceReadiness';
import {
    matchesTeamCredentialRecipientBinding,
    readTeamCredentialRecipientBindingsInTx,
    type TeamDirectRecipientBinding,
} from "./recipientMaterialCurrentness";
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
    accountGrants: NonNullable<TeamCredentialEntitlementInput['resource']['accountGrants']>;
}>;

const NO_AUDIENCE: ResourceAudience = { groupGrants: [], memberGrants: [], accountGrants: [] };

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
    tx: Tx, resources: readonly Pick<ResourceRow, 'id' | 'teamId'>[], includeAutomationScopes = false,
): Promise<Map<string, ResourceAudience>> {
    const audiences = new Map<string, {
        groupGrants: ResourceAudience['groupGrants'][number][];
        memberGrants: ResourceAudience['memberGrants'][number][];
        accountGrants: ResourceAudience['accountGrants'][number][];
    }>();
    if (resources.length === 0) return audiences;
    const resourceIds: string[] = [];
    const accountResourceIds: string[] = [];
    for (const { id, teamId } of resources) {
        audiences.set(id, { groupGrants: [], memberGrants: [], accountGrants: [] });
        (teamId === null ? accountResourceIds : resourceIds).push(id);
    }
    const [groups, members, accounts] = await Promise.all([
        resourceIds.length === 0 ? [] : tx.teamCredentialGroupGrant.findMany({
            where: { resourceId: { in: [...resourceIds] } },
            select: { resourceId: true, teamGroupId: true, deliveryMode: true, allowTeamAutomations: includeAutomationScopes },
            orderBy: { teamGroupId: "asc" },
        }),
        resourceIds.length === 0 ? [] : tx.teamCredentialMemberGrant.findMany({
            where: { resourceId: { in: [...resourceIds] } },
            select: { resourceId: true, teamMembershipId: true, deliveryMode: true, allowTeamAutomations: includeAutomationScopes },
            orderBy: { teamMembershipId: "asc" },
        }),
        accountResourceIds.length === 0 ? [] : tx.teamCredentialAccountGrant.findMany({
            where: { resourceId: { in: accountResourceIds } },
            select: { resourceId: true, ...TEAM_CREDENTIAL_ACCOUNT_GRANT_ENTITLEMENT_SELECT },
            orderBy: { accountId: 'asc' },
        }),
    ]);
    for (const { resourceId, ...grant } of accounts) audiences.get(resourceId)?.accountGrants.push(grant);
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
    teamId: string | null;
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
    rows: readonly (ResourceRow & { teamId: string })[],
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
        readAudiencesInTx(tx, rows),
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
        if (projectTeamCredentialBrokerPersonSource(resolved)) {
            return { readiness: { kind: "available" } as const, recoveryAction: null };
        }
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
    isAccountCustodian?: boolean;
    readsOwnExternalApiKeys?: boolean;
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
    const accountGrants = audience.accountGrants.flatMap(({ accountId, deliveryMode }) => {
        const routes = readTeamCredentialAllowedRoutes(deliveryMode);
        const parsed = TeamCredentialResourceAccountGrantV1Schema.safeParse({
            accountId, allowedRoutes: routes.success ? routes.data : null,
        });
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
        sessionUsePolicy: (authority.isQualifiedTeamManager || authority.isAccountCustodian) && parsedSessionPolicy.success
            ? parsedSessionPolicy.data
            : "personal_allowed",
        source: sourceOwnerView ? source : null,
        sourcePresentation: source === null || source.kind === "provider_connection"
            ? null
            : source.kind === "saved_secret"
                ? { kind: "saved_secret" }
                : {
                kind: "connected_service",
                service: source.kind === "connected_account" ? source.target.account.service : source.target.service,
            },
        directExportSupport,
        ...(sourceOwnerView && sourceResolution?.status === 'current' && sourceResolution.directExportFailure
            ? { directExportFailure: sourceResolution.directExportFailure } : {}),
        requestPolicy: (authority.isQualifiedTeamManager || authority.isAccountCustodian) && parsedRequestPolicy.success
            ? parsedRequestPolicy.data
            : null,
        brokerPlacement: sourceOwnerView ? placement : null,
        allMembersAllowedRoutes: authority.isQualifiedTeamManager && parsedAllMembersMode.success
            ? parsedAllMembersMode.data
            : null,
        groupGrants: authority.isQualifiedTeamManager ? groupGrants : [],
        memberGrants: authority.isQualifiedTeamManager ? memberGrants : [],
        ...(authority.isAccountCustodian ? { accountGrants } : {}),
        usageCapabilities: resolveCurrentTeamCredentialUsageCapabilitiesForResource({
            teamId: row.teamId,
            accountGrants: audience.accountGrants,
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
                ...(source ? { sourceKind: source.kind } : {}),
                deliveryPolicy: parsedCeiling.success ? parsedCeiling.data.policy : { preferredAllowedModes: ['brokered'] },
            },
            isSourceCustodian: sourceOwnerView,
            isQualifiedTeamManager: authority.isQualifiedTeamManager,
            isQualifiedTeamMember: authority.isQualifiedTeamMember,
            isAccountCustodian: authority.isAccountCustodian,
            readsOwnExternalApiKeys: authority.readsOwnExternalApiKeys,
        }),
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    });
    return result.success
        ? { ok: true as const, resource: result.data,
            hostedBroker: sourceResolution !== null && projectTeamCredentialBrokerPersonSource(sourceResolution) !== null }
        : { ok: false as const, issues: result.error.issues };
}

export async function projectTeamCredentialResourceSummaryInTx(
    tx: Tx, resourceId: string, viewerAccountId: string, sourceOwnerDisplayName?: string | null,
) {
    const row = await tx.teamCredentialResource.findUnique({ where: { id: resourceId } });
    if (!row) return { ok: false as const, error: "resource_not_found" as const };
    const isAccountCustodian = row.teamId === null && await admitAccountCredentialResourceCustodianInTx(tx, {
        custodianAccountId: row.custodianAccountId, actorAccountId: viewerAccountId,
    });
    if (row.teamId === null && !isAccountCustodian) return { ok: false as const, error: 'resource_not_found' as const };
    const audience = (await readAudiencesInTx(tx, [row])).get(resourceId) ?? NO_AUDIENCE;
    const actor = row.teamId === null ? null : await resolveTeamActorContextInTx(tx, { teamId: row.teamId, actorAccountId: viewerAccountId });
    const projected = await projectSummary(tx, row, audience, viewerAccountId, {
        isAccountCustodian,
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
    teamId: string | null;
    resourceRevision: number;
    custodianAccountId: string;
    brokerMachineId: string | null;
    brokerPoolId: string | null;
    source: Exclude<ReturnType<typeof TeamCredentialSourceBindingV1Schema.parse>, { kind: 'saved_secret' }>;
    allowedModelIds: readonly string[] | null;
    allowedProtocolKinds?: readonly TeamCredentialRequestProtocolKindV1[] | null;
    reasoningEffort?: TeamCredentialRequestPolicyV1['reasoningEffort'];
    deliveryMode: 'brokered' | 'direct' | 'vendor-native';
    nativeTarget?: NonNullable<Awaited<ReturnType<typeof readManagedNativeCredentialTargetInTx>>>;
    recipientCatalog?: Readonly<{
        accountId: string;
        machineId: string;
        material: Readonly<{ sourceMemberKey: string; sourceVersion: string }>;
        plannedSession?: PlannedSessionTeamCredentialContextV1;
        sessionId?: string;
    }>;
    directMaterialReferences: readonly Readonly<{ sourceMemberKey: string; sourceVersion: string }>[];
}>;

function projectCurrentDirectMaterialReferences(input: Readonly<{
    row: ResourceRow;
    source: ReturnType<typeof TeamCredentialSourceBindingV1Schema.parse> | null;
    sourceResolution: TeamCredentialResourceSourceResolution | null;
    materials: readonly Readonly<{ sourceMemberKey: string; sourceVersion: string; recipientMode: string; recipientContentPublicKeyFingerprint: string | null }>[];
    recipientBinding: TeamDirectRecipientBinding | undefined;
}>) {
    const published = parsePublishedTeamCredentialSourceVersions(input.row.directSourceVersionsJson);
    const publishedForDirect = published !== null && Object.keys(published).length > 0;
    const recipientBinding = input.recipientBinding;
    const brokerHeld = input.sourceResolution?.status === 'current' && input.sourceResolution.brokerHeldDirect === true;
    const projectKey = (key: string) => teamCredentialDirectRowSourceKey(key, brokerHeld);
    const publishedRowKeys = brokerHeld && published ? new Set(Object.keys(published).map(projectKey)) : null;
    const materialCount = publishedRowKeys
        ? input.materials.filter(material => publishedRowKeys.has(material.sourceMemberKey)).length
        : input.materials.length;
    if (!recipientBinding || published === null || input.source === null) {
        return { current: [], materialCount, publishedForDirect };
    }
    const currentByKey = new Map(projectTeamCredentialDirectSourceCurrentnesses(input.source, input.sourceResolution).map(current => {
        const sourceMemberKey = computeTeamCredentialSourceMemberKeyV1(current.sourceMember);
        return [projectKey(sourceMemberKey), { ...current, sourceMemberKey }] as const;
    }));
    return {
        current: input.materials.flatMap(material => {
            const current = currentByKey.get(material.sourceMemberKey);
            if (!current || published[current.sourceMemberKey] !== material.sourceVersion
                || (current.sourceVersion !== null && !matchesTeamCredentialSourceVersionBasisV1(material.sourceVersion, current.sourceVersion))
                || !matchesTeamCredentialRecipientBinding(material, recipientBinding)) return [];
            return [{ sourceMemberKey: current.sourceMemberKey, sourceVersion: material.sourceVersion,
                ...(current.sourceMember.kind === 'connected_account' ? { disclosedMember: {
                    service: current.sourceMember.service, accountId: current.sourceMember.connectedAccountId,
                } } : {}) }];
        }),
        materialCount,
        publishedForDirect,
    };
}

function projectCatalogEntry(
    row: ResourceRow,
    source: TeamCredentialSourceBindingV1 | null,
    audience: ResourceAudience,
    actorAccountId: string,
    resolvedSource: TeamCredentialResourceSourceResolution,
    entitlement: TeamCredentialEntitlementDecision,
    captureProjectionFacts: (facts: Readonly<{
        entitlement: Extract<TeamCredentialEntitlementDecision, { ok: true }>;
        source: ReturnType<typeof TeamCredentialSourceBindingV1Schema.parse> | null;
        sessionUsePolicyValid: boolean;
        sourceIsCurrent: boolean;
        directMaterialReferences: readonly Readonly<{ sourceMemberKey: string; sourceVersion: string }>[];
    }>) => void,
    usageLimitEvaluation: TeamCredentialUsageAdmissionLimitEvaluation | null,
    directMaterial: ReturnType<typeof projectCurrentDirectMaterialReferences>,
    wasDirectlyDelivered: boolean,
    hostedBroker: 'ready' | 'waiting' | null,
) {
    const displayName = projectTeamCredentialResourceDisplayNameForRecipient({
        serialized: row.displayName,
        recipientAccountId: actorAccountId,
    });
    const usageCapabilities = resolveCurrentTeamCredentialUsageCapabilitiesForResource({
        teamId: row.teamId,
        accountGrants: audience.accountGrants,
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
                : source.kind === "provider_connection" || source.kind === "saved_secret"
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
    const usageEvaluation = entitlement.mayBroker ? usageLimitEvaluation : null;
    const usageLimit = usageEvaluation && !usageEvaluation.ok && 'denied' in usageEvaluation
        ? {
            metric: usageEvaluation.denied.metric,
            remaining: '0' as const,
            resetsAtUtc: usageEvaluation.denied.resetsAt.toISOString(),
        }
        : null;
    const sourceResolution = source === null ? null : resolvedSource;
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
        currentDirectReferences = directMaterial.current;
        directDeliveryRecorded = wasDirectlyDelivered;
        directMaterialState = directMaterial.current.length > 0
            ? "current"
            : directMaterial.materialCount > 0 || wasDirectlyDelivered
                ? "stale"
                // The custodian has published this resource's direct source
                // versions, so envelopes for this recipient are owed and on the
                // way: "preparing", not "never delivered".
                : directMaterial.publishedForDirect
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
            : projectSourceAuthenticationReadiness(sourceResolution) ?? (hostedBroker === 'waiting' && directMaterialState !== 'current'
                ? { kind: 'source_unavailable' as const, reason: 'share_again_required' as const }
                : source?.kind === 'provider_connection'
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
    captureProjectionFacts({ entitlement, source, sourceIsCurrent: sourceResolution?.status === 'current',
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
        ...(row.teamId !== null && entitlement.mayBroker && readTeamCredentialPoolMemberService(source) ? { poolMemberEligible: true } : {}),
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
                ...(source?.kind !== 'saved_secret' && entitlement.mayBroker && (hostedBroker === 'ready' || hasBrokerPlacement) ? [{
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
        sourcePresentation: source === null ? null : source.kind === "saved_secret"
            ? { kind: "saved_secret" }
            : source.kind === "provider_connection"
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

/**
 * The one admission for a shared credential's limits and usage. Its Team's
 * credential managers and the person who provided it read all of it, an entitled
 * member their own part. Who left the Team can still withdraw what they provided,
 * but no longer reads what its members do with it.
 */
export async function admitTeamCredentialResourceReaderInTx(tx: Tx, input: Readonly<{
    resource: Readonly<{ id: string; teamId: string | null; custodianAccountId: string }>;
    actorAccountId: string;
    authentication: TeamOperationAuthenticationContext;
}>) {
    const { resource, actorAccountId } = input;
    if (resource.teamId === null) {
        const manager = await admitAccountCredentialResourceCustodianInTx(tx, {
            custodianAccountId: resource.custodianAccountId, actorAccountId,
        });
        if (manager) return { ok: true as const, manager, actor: null, allowedRoutes: [] };
        const entitlement = await resolveTeamCredentialEntitlementInTx(tx, { resourceId: resource.id, accountId: actorAccountId });
        return entitlement.ok
            ? { ok: true as const, manager: false, actor: null, allowedRoutes: entitlement.allowedRoutes }
            : { ok: false as const, error: 'not_found_or_not_visible' as const };
    }
    const actor = await resolveTeamActorContextInTx(tx, { teamId: resource.teamId, actorAccountId });
    if (!actor?.capabilities.viewTeam || actor.accountStatus !== 'active') {
        return { ok: false as const, error: 'not_found_or_not_visible' as const };
    }
    const manager = readsWholeTeamCredentialUsage({ viewerAccountId: actorAccountId, custodianAccountId: resource.custodianAccountId,
        manageCredentials: resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt }).manageCredentials });
    const entitlement = manager ? null : await resolveTeamCredentialEntitlementInTx(tx, { resourceId: resource.id, accountId: actorAccountId });
    if (entitlement && !entitlement.ok) {
        return { ok: false as const, error: entitlement.reason === 'team_seat_required' ? entitlement.reason : 'not_found_or_not_visible' as const };
    }
    const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
    if (!qualification.ok) return qualification;
    return { ok: true as const, manager, actor, allowedRoutes: entitlement?.allowedRoutes ?? [] };
}

type CredentialReadInput = Readonly<{
    teamId: string;
    resourceId?: string;
    actorAccountId: string;
    authentication: TeamOperationAuthenticationContext;
    application?: TeamCredentialProviderApplicationQueryV1;
    executionMachineId?: string;
    plannedSession?: PlannedSessionTeamCredentialContextV1;
    sessionId?: string;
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

export async function readTeamCredentialCatalogInTx(tx: Tx, input: Omit<CredentialReadInput, 'teamId'> & Readonly<{ teamId: string | null }>) {
    if (input.teamId === null) {
        const queryKey = `v1:credential-account-recipient:${input.application ? JSON.stringify(input.application) : ''}`
            + (input.resourceId ? `:resource:${JSON.stringify(input.resourceId)}` : '');
        return readAdmittedTeamCredentialCatalogInTx(tx, { ...input, teamIds: [], includeAccountShares: true, queryKey });
    }
    const actor = await resolveTeamActorContextInTx(tx, { ...input, teamId: input.teamId });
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
    includeAccountShares?: true;
    includeOwnBrokeredTeamShares?: true;
    applications?: readonly TeamCredentialProviderApplicationQueryV1[];
}>) {
    const includeOwnBrokeredTeamShares = input.application || input.applications ? undefined : input.includeOwnBrokeredTeamShares;
    const requestedTeams = new Set(input.teamIds);
    const selectedResources = input.resourceIds === undefined ? undefined
        : await readSelectedTeamCredentialResourceIdentitiesInTx(tx, input.resourceIds);
    const teamIds = requestedTeams.size > 0 || selectedResources === undefined ? [...requestedTeams]
        : [...new Set(selectedResources.flatMap(row => row.teamId === null ? [] : [row.teamId]))];
    const teamKey = JSON.stringify([...requestedTeams].sort());
    const legacyApplicationKey = input.application ? JSON.stringify(input.application) : '';
    const queryKey = `v1:credential-discovery:${teamKey}:${legacyApplicationKey}`
        + (input.applications ? `:applications:${JSON.stringify(input.applications)}` : '')
        + (input.resourceIds ? `:resources:${JSON.stringify([...new Set(input.resourceIds)].sort())}` : '')
        + (input.includeAccountShares ? ':account-shares' : '')
        + (includeOwnBrokeredTeamShares ? ':own-brokered-team-shares' : '');
    // For inferred Teams, audience eligibility must precede qualification
    // failures so a guessed resource ID doesn't expose an unrelated Team.
    let selectedWindow: Awaited<ReturnType<typeof readTeamCredentialResourceCandidatesInTx>> | undefined;
    if (selectedResources !== undefined) {
        const decoded = input.cursor ? decodeTeamCredentialResourcesCursorV1(input.cursor, queryKey) : null;
        if (decoded?.status === 'invalid') return { ok: false as const, error: 'invalid_resource_input' as const };
        selectedWindow = await readTeamCredentialResourceCandidatesInTx(tx, {
            selection: { kind: 'recipient', accountId: input.actorAccountId, teamIds, selectedResources, includeAccountShares: input.includeAccountShares, includeOwnBrokeredTeamShares },
            after: decoded?.status === 'ok' ? decoded.cursor : null,
            limit: input.limit ?? 50,
        });
    }
    const qualificationTeamIds = [...new Set([
        ...requestedTeams,
        ...(selectedWindow?.slice(0, input.limit ?? 50).flatMap(row => row.teamId === null ? [] : [row.teamId]) ?? []),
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
        ...input, teamIds: admittedTeamIds, queryKey, selectedWindow, includeOwnBrokeredTeamShares,
    });
    return result.ok ? { ...result, page: { ...result.page, failures } } : result;
}

/** Both recipient operations share the same current entitlement/material/source projection. */
async function readAdmittedTeamCredentialCatalogInTx(tx: Tx, input: Omit<CredentialReadInput, 'teamId'> & Readonly<{
    teamIds: readonly string[];
    queryKey: string;
    selectedTeamScope?: true;
    includeAccountShares?: true;
    includeOwnBrokeredTeamShares?: true;
    selectedWindow?: Awaited<ReturnType<typeof readTeamCredentialResourceCandidatesInTx>>;
    applications?: readonly TeamCredentialProviderApplicationQueryV1[];
}>) {
    const limit = input.limit ?? 50;
    const queryKey = input.queryKey;
    const decoded = input.cursor ? decodeTeamCredentialResourcesCursorV1(input.cursor, queryKey) : null;
    if (decoded?.status === 'invalid') return { ok: false as const, error: 'invalid_resource_input' as const };
    const after = decoded?.status === 'ok' ? decoded.cursor : null;
    const projected: Array<{ row: ResourceRow; resource: NonNullable<ReturnType<typeof projectCatalogEntry>> }> = [];
    const hostedSources = new Map<string, NonNullable<ReturnType<typeof projectTeamCredentialBrokerPersonSource>>>();
    const projectionFactsByResourceId = new Map<string, Parameters<Parameters<typeof projectCatalogEntry>[6]>[0]>();
    const candidateWindow = input.selectedWindow ?? await readTeamCredentialResourceCandidatesInTx(tx, {
        selection: { kind: 'recipient', accountId: input.actorAccountId, teamIds: input.teamIds, resourceId: input.resourceId,
            includeAccountShares: input.includeAccountShares, includeOwnBrokeredTeamShares: input.includeOwnBrokeredTeamShares }, after, limit,
    });
    const hasMoreCandidates = candidateWindow.length > limit;
    const candidatePage = candidateWindow.slice(0, limit);
    const candidates = input.selectedWindow ? (() => {
        const admittedTeams = new Set(input.teamIds);
        return candidatePage.filter(row => row.teamId === null ? input.includeAccountShares : admittedTeams.has(row.teamId));
    })() : candidatePage;
    if (candidates.length > 0) {
        const audiences = await readAudiencesInTx(tx, candidates);
        const candidateSources = candidates.map(row => {
            const parsed = readTeamCredentialSourceBinding(row.sourceBindingJson);
            return parsed.success ? parsed.data : null;
        });
        const sourceResolutions = await resolveTeamCredentialResourceSourcesInTx(tx, candidates.map((row, index) => ({
            custodianAccountId: row.custodianAccountId, source: candidateSources[index],
        })));
        candidates.forEach((row, index) => {
            const source = projectTeamCredentialBrokerPersonSource(sourceResolutions[index]!);
            if (row.teamId !== null && source) hostedSources.set(row.id, source);
        });
        const membershipAccountsByTeam = new Map<string, Set<string>>();
        const accountCustodianIds = new Set<string>();
        for (const row of candidates) {
            if (row.teamId === null) {
                accountCustodianIds.add(row.custodianAccountId);
                continue;
            }
            const accounts = membershipAccountsByTeam.get(row.teamId) ?? new Set([input.actorAccountId]);
            accounts.add(row.custodianAccountId);
            membershipAccountsByTeam.set(row.teamId, accounts);
        }
        const [membershipRows, materialRows, recipientRow, deliveryActivityRows, teams, accountCustodians] = await Promise.all([
            membershipAccountsByTeam.size === 0 ? [] : tx.teamMembership.findMany({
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
            select: { id: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true,
                ...teamCredentialBrokerRecipientKeySelect },
        }), tx.teamCredentialActivityEvent.findMany({
            where: { resourceId: { in: candidates.map(row => row.id) }, actorAccountId: input.actorAccountId, kind: 'direct_delivered' },
            select: { resourceId: true },
        }), membershipAccountsByTeam.size === 0 ? [] : tx.team.findMany({
            where: { id: { in: [...membershipAccountsByTeam.keys()] } },
            select: { id: true, paidSeats: true, planEndsAt: true },
        }), accountCustodianIds.size === 0 ? [] : tx.account.findMany({
            where: { id: { in: [...accountCustodianIds] } },
            select: { id: true, status: true, name: true, username: true },
        })]);
        const accountCustodianById = new Map(accountCustodians.map(account => [account.id, account]));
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
            const accountCustodian = accountCustodianById.get(row.custodianAccountId);
            const entitlement = projectTeamCredentialEntitlement({
                resource: { ...row, ...audience, team: row.teamId === null ? null : teamPlans.get(row.teamId)!,
                    custodianAccount: accountCustodian },
                accountId: input.actorAccountId,
                membership: actorMembership,
                custodianMembership: custodianRow ? projectExternalKeyMembership(custodianRow) : null,
                groupMemberships: actorGroups,
            });
            const scopeContributions = input.selectedTeamScope && row.teamId !== null ? resolveTeamResourceGrantMatchedContributionsFromFacts({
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
            const sourceOwner = row.teamId === null ? accountCustodian : custodianRow?.account;
            return { row, index, audience, entitlement, sharedWithTeamScope,
                sourceOwnerDisplayName: sourceOwner ? resolveAccountDisplayLabelV1(sourceOwner) : null };
        });
        const hostedTuples = candidateProjectionInputs.flatMap(({ row, entitlement }) => {
            const sourceMemberKey = hostedSources.get(row.id)?.sourceMemberKey;
            return sourceMemberKey && entitlement.ok && entitlement.mayBroker
                ? [{ resourceId: row.id, sourceMemberKey }]
                : [];
        });
        const currentBrokerKey = recipientRow && hostedTuples.length > 0 ? readTeamCredentialBrokerRecipientKey(recipientRow) : null;
        const hostedRows = !currentBrokerKey ? [] : await tx.teamCredentialRecipientMaterial.findMany({
            where: { recipientAccountId: input.actorAccountId, OR: hostedTuples,
                recipientContentPublicKeyFingerprint: currentBrokerKey.fingerprint },
            select: brokerPermissionWithdrawalRowSelect,
        });
        const activeHostedResources = new Set(hostedRows.flatMap(row => {
            const source = hostedSources.get(row.resourceId);
            return source && readTeamCredentialBrokerPermissionForSource(row, source).status === 'ready'
                ? [row.resourceId] : [];
        }));
        const usageEvaluations = await evaluateTeamCredentialUsageAdmissionLimitsForResourcesInTx(tx, {
            resourceIds: candidateProjectionInputs.flatMap(({ row, entitlement }) => (
                entitlement.ok && entitlement.mayBroker ? [row.id] : []
            )),
            actorAccountId: input.actorAccountId,
        });
        const page = candidateProjectionInputs.map(({ row, index, audience, entitlement, sourceOwnerDisplayName, sharedWithTeamScope }) => ({
            row,
            sourceOwnerDisplayName,
            sharedWithTeamScope,
            resource: projectCatalogEntry(
                row,
                candidateSources[index] ?? null,
                audience,
                input.actorAccountId,
                sourceResolutions[index]!,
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
                !hostedSources.has(row.id) ? null : activeHostedResources.has(row.id) ? 'ready' : 'waiting',
            ),
        }));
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
    const applications = input.application ? [input.application] : input.applications ?? [];
    const includesPluginApplication = applications.some(application => 'implementationIdentity' in application);
    if (applications.length > 0) {
        for (const { row, resource } of selected) {
            if (sourceRequiresReconnect(resource.readiness)) continue;
            const facts = projectionFactsByResourceId.get(row.id);
            if (!facts || facts.entitlement.allowedRoutes.length === 0) continue;
            const entitlement = facts.entitlement;
            const source = facts.source;
            if (source === null || source.kind === 'saved_secret' || (!includesPluginApplication && source.kind !== 'provider_connection')) continue;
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
                reasoningEffort: requestPolicy.data?.reasoningEffort,
            };
            const placement = includesPluginApplication && entitlement.mayBroker && !hostedSources.has(row.id)
                ? readTeamCredentialBrokerPlacement(row) : null;
            if (placement?.ok && placement.placement !== null) {
                projectionRequests.push({ ...base, deliveryMode: "brokered",
                    ...(requestPolicy.data?.allowedProtocolKinds != null ? { allowedProtocolKinds: requestPolicy.data.allowedProtocolKinds } : {}),
                    directMaterialReferences: [] });
            }
            if (entitlement.mayReceiveDirect) {
                const [material] = directMaterialReferences;
                const recipientCatalog = input.executionMachineId && source.kind === "provider_connection"
                    && material && directMaterialReferences.length === 1 ? {
                        accountId: input.actorAccountId, machineId: input.executionMachineId, material,
                        ...(input.plannedSession ? { plannedSession: input.plannedSession } : {}),
                        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                    } : undefined;
                projectionRequests.push({ ...base, deliveryMode: "direct", directMaterialReferences, recipientCatalog });
            }
            if (includesPluginApplication && entitlement.allowedRoutes.includes('vendor-native')) {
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
    brokerReadinessRequests: selected.flatMap(({ row, resource }) => (applications.length === 0 || includesPluginApplication)
        && resource.mayBroker
        && !hostedSources.has(row.id)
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
            const current = await retainResourcesWithCurrentExternalApiKeyInTx(tx, processed.filter((row): row is typeof row & { teamId: string } => row.teamId !== null), now);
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
        externalApiAudiences ?? readAudiencesInTx(tx, administrationRows),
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
    const isAccountResource = row.teamId === null;
    const isAccountCustodian = isAccountResource && await admitAccountCredentialResourceCustodianInTx(tx, {
        custodianAccountId: row.custodianAccountId, actorAccountId: input.actorAccountId,
    });
    let authority: ResourceAdministrationAuthority;
    if (row.teamId === null) {
        if (!isAccountCustodian) return { ok: false as const, error: 'not_found_or_not_visible' as const };
        authority = { isAccountCustodian, isQualifiedTeamManager: false, isQualifiedTeamMember: false };
    } else {
        const account = await tx.account.findUnique({
            where: { id: input.actorAccountId },
            select: { status: true },
        });
        if (account?.status !== 'active') return { ok: false as const, error: 'not_found_or_not_visible' as const };
        const actor = await resolveTeamActorContextInTx(tx, {
            teamId: row.teamId,
            actorAccountId: input.actorAccountId,
        });
        if (!actor?.capabilities.viewTeam) {
            return { ok: false as const, error: 'not_found_or_not_visible' as const };
        }
        const viewer = resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt });
        const isSourceCustodian = row.custodianAccountId === input.actorAccountId;
        if (!viewer.manageCredentials && !isSourceCustodian) {
            return { ok: false as const, error: 'not_found_or_not_visible' as const };
        }
        const qualification = await qualifyTeamCredentialOperationInTx(tx, actor, input.authentication);
        if (!qualification.ok) return qualification;
        authority = {
            isQualifiedTeamManager: viewer.manageCredentials,
            isQualifiedTeamMember: true,
            // Managers read every key already; only the source custodian needs their own use right here.
            readsOwnExternalApiKeys: !viewer.manageCredentials && mayUseTeamCredentialExternalApiKey(
                await resolveTeamCredentialEntitlementInTx(tx, { resourceId: row.id, accountId: input.actorAccountId })),
        };
    }
    const includeAutomationScopes = !isAccountResource && input.includeAutomationScopes;
    const [audiences, brokerPresentation] = await Promise.all([
        readAudiencesInTx(tx, [row], includeAutomationScopes),
        projectTeamCredentialBrokerPresentationInTx(tx, row.custodianAccountId),
    ]);
    const audience = audiences.get(row.id) ?? NO_AUDIENCE;
    const projected = await projectSummary(tx, row, audience, input.actorAccountId, authority, { brokerPresentation });
    if (!projected.ok) return { ok: false as const, error: "resource_corrupt" as const };
    const source = readTeamCredentialSourceBinding(row.sourceBindingJson);
    let resource: TeamCredentialResourceSummaryV1 = projected.resource;
    if (includeAutomationScopes) {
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
        resource = { ...resource, automationScopes };
    }
    return { ...projected, resource, readinessResource: projectPrivateBrokerReadinessResource(row, resource,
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
    includeAccountShares?: true;
}> & Readonly<{ source: TeamCredentialSourceLocatorV1; scope?: never } | { scope: 'custodian'; source?: never; projection?: 'sources' | 'broker-permissions'; membershipTeamId?: string }>) {
    const account = await tx.account.findUnique({
        where: { id: input.actorAccountId },
        select: { status: true, name: true, username: true },
    });
    if (account?.status !== "active") {
        return { ok: false as const, error: "not_found_or_not_visible" as const };
    }
    const locatorKey = input.source ? teamCredentialSourceLocatorKeyV1(input.source) : null;
    const limit = input.limit ?? 50;
    const brokerPermissions = input.scope === 'custodian' && input.projection === 'broker-permissions';
    const custodianMode = brokerPermissions ? 'brokered' : 'direct';
    const membershipTeamId = input.scope === 'custodian' && brokerPermissions ? input.membershipTeamId : undefined;
    const queryKey = (input.scope === 'custodian' ? `v1:credential-${custodianMode}-custodian:${input.actorAccountId}`
        : `v1:credential-source-resources:${input.actorAccountId}:${locatorKey}`)
        + (input.includeAccountShares ? ':account-shares' : '')
        + (membershipTeamId ? `:membership:${membershipTeamId}` : '');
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
        selection: { kind: 'custodian', accountId: input.actorAccountId, source: input.source, includeAccountShares: input.includeAccountShares, teamId: membershipTeamId,
            ...(brokerPermissions ? { brokerPermissionPreparation: true } : input.scope === 'custodian' ? { deliveryMode: 'direct' } : {}) }, after, limit,
    });
    const processedCandidates = candidateWindow.slice(0, limit);
    const pageRows = processedCandidates.filter(matchesSource);
    const lastProcessedCandidate = processedCandidates.at(-1) ?? null;
    const teamIds = [...new Set(pageRows.flatMap(row => row.teamId === null ? [] : [row.teamId]))];
    const actorContexts = await resolveTeamActorContextsInTx(tx, { teamIds, actorAccountId: input.actorAccountId });
    const viewableActors = teamIds.flatMap((teamId) => {
        const actor = actorContexts.get(teamId) ?? null;
        return actor?.capabilities.viewTeam ? [actor] : [];
    });
    const qualifications = await qualifyTeamCredentialOperationsInTx(tx, viewableActors, input.authentication);
    const actors = new Map(teamIds.map((teamId) => {
        const actor = actorContexts.get(teamId) ?? null;
        return [teamId, {
            actor,
            qualification: qualifications.get(teamId) ?? { ok: false as const },
        }] as const;
    }));
    const nextCursor = candidateWindow.length > limit && lastProcessedCandidate ? encodeTeamCredentialResourcesCursorV1({
        queryKey, id: lastProcessedCandidate.id,
    }) : null;
    const parsedSources = pageRows.map(row => {
        const parsed = readTeamCredentialSourceBinding(row.sourceBindingJson);
        return parsed.success ? parsed.data : null;
    });
    const sourceResolutions = await resolveTeamCredentialResourceSourcesInTx(tx, pageRows.map((row, index) => ({
        custodianAccountId: row.custodianAccountId, source: parsedSources[index],
    })));
    if (input.scope === 'custodian' && input.projection === 'sources') {
        const directSources = pageRows.flatMap((row, index) => {
            const resolution = sourceResolutions[index];
            if (resolution?.status === 'current' && projectTeamCredentialBrokerAccountSource(resolution)) return [];
            if (row.teamId !== null && !actors.get(row.teamId)?.qualification.ok) return [];
            const source = readTeamCredentialSourceBinding(row.sourceBindingJson);
            const delivery = readTeamCredentialDeliveryConfiguration(row.disclosureCeiling);
            return source.success && delivery.success && delivery.data.policy.preferredAllowedModes.includes('direct')
                ? [{ id: row.id, teamId: row.teamId, source: source.data }] : [];
        });
        // Source eligibility/currentness is checked on preparation and publication.
        return { ok: true as const, readinessResources: [], page: { resources: [], nextCursor }, directSources };
    }
    if (brokerPermissions) {
        const brokerPermissionSources = pageRows.flatMap((row, index) => {
            const source = parsedSources[index];
            const resolution = sourceResolutions[index];
            const delivery = readTeamCredentialDeliveryConfiguration(row.disclosureCeiling);
            if (!row.teamId || !actors.get(row.teamId)?.qualification.ok
                || (source?.kind !== 'connected_account' && source?.kind !== 'saved_secret')
                || !resolution || !projectTeamCredentialBrokerPersonSource(resolution)
                || !delivery.success || !delivery.data.policy.preferredAllowedModes.includes('brokered')) return [];
            return [{ id: row.id, teamId: row.teamId, source }];
        });
        return { ok: true as const, readinessResources: [], page: { resources: [], nextCursor }, brokerPermissionSources };
    }
    const [brokerPresentations, accountAudiences] = await Promise.all([
        projectTeamCredentialBrokerPresentationsInTx(tx, [input.actorAccountId]),
        readAudiencesInTx(tx, pageRows.filter(row => row.teamId === null)),
    ]);
    const profiles = new Map<string, string | null>();
    if (input.source) {
        const ids = [...new Set([...accountAudiences.values()].flatMap(({ accountGrants }) =>
            accountGrants.map(({ accountId }) => accountId)))];
        for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1 })) {
            const grants = await tx.account.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true, name: true, username: true },
            });
            for (const grant of grants) profiles.set(grant.id, resolveAccountDisplayLabelV1(grant));
        }
    }
    const projected = await Promise.all(pageRows.map(async (row, index) => {
        const isAccountCustodian = row.teamId === null;
        const context = row.teamId === null ? undefined : actors.get(row.teamId);
        const actor = context?.actor ?? null;
        const qualification = context?.qualification ?? { ok: false as const };
        const isQualifiedTeamMember = qualification.ok && actor?.capabilities.viewTeam === true;
        if (input.scope === 'custodian' && !isAccountCustodian && !isQualifiedTeamMember) return null;
        const isQualifiedTeamManager = qualification.ok && actor !== null
            && resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt }).manageCredentials;
        const summary = await projectSummary(tx, row, accountAudiences.get(row.id) ?? NO_AUDIENCE, input.actorAccountId, {
            isQualifiedTeamManager,
            isQualifiedTeamMember,
            isAccountCustodian,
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
                team: isQualifiedTeamMember && actor !== null && row.teamId !== null ? { id: row.teamId, name: actor.team.name } : null,
                ...(resource.accountGrants === undefined ? {} : {
                    accountGrants: resource.accountGrants,
                    ...(input.source ? {
                        accountGrantProfiles: resource.accountGrants.map(({ accountId }) => ({
                            accountId, displayName: profiles.get(accountId) ?? null,
                        })),
                    } : {}),
                }),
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
