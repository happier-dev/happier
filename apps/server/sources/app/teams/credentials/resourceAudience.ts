import { readDeploymentCredentialCustody } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { readComputeProviderSlotsInTx } from '@/app/sandboxes/homeComputeProviderStorage';
import { withdrawTeamComputeStartPermissionsAfterCommit } from '@/app/sandboxes/teamComputeStartPermissions';

import { projectTeamCredentialBrokerAccountSource } from './sourceResolution';
import {
    brokerPermissionWithdrawalRowSelect, readStoredTeamCredentialBrokerPermission, removeTeamCredentialRecipientRowsInTx,
    type TeamCredentialBrokerWithdrawalRow,
} from './privateBrokerRecipient';
import { TeamCredentialAllowedRoutesV1Schema, type TeamCredentialAutomationScopeV1, type TeamCredentialBrokerPlacementV1, type TeamCredentialDeliveryPolicyV1, type TeamCredentialAllowedRoutesV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { isTeamCredentialAudienceNarrowing, readTeamCredentialAudience, readTeamCredentialDeliveryConfiguration, serializeTeamCredentialAudienceWithAutomationScopes } from './resourceDeliveryRead';
import { readTeamCredentialSourceBinding } from './sourceBindingRead';
import { TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { acquireTeamMembershipAccountAdmissionInTx } from "../memberships/membershipService";
import { AccountStatus } from "@/storage/enums.generated";
import { acquireTeamMutationLockInTx, resolveTeamActorContextInTx, type TeamOperationAuthenticationContext } from "../actorContext";
import { isTeamCredentialResourceOutsider } from "./resourceAccess";
import { resolveTeamCredentialCapabilities } from "../capabilities";
import { resolveTeamMembershipContextsInTx } from "../memberships/effectiveMembership";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { publishTeamChangedInTx } from "../teamChanges";
import { recordTeamCredentialResourceActivitiesInTx, recordTeamCredentialResourceActivityInTx, type TeamCredentialActivityActor } from "./resourceActivity";
import { readTeamCredentialBrokerPlacement, validateTeamCredentialBrokerPlacementForSaveInTx } from "./brokerPlacementResolver";
import { areTeamCredentialAccountGrantSubjectsEligibleInTx } from './resourceAccountGrantEligibility';
import { admitTeamCredentialAccountResourceMutationInTx, publishTeamCredentialResourceChangedInTx } from './resourcePublication';
import { teamCredentialResourceActivityScope } from './resourceActivity';
import { qualifyTeamCredentialOperationInTx } from "./resourceRead";
import { retainEntitledTeamCredentialRecipientMaterialInTx } from "./recipientMaterial";
import { resolveTeamCredentialResourceSourceInTx } from "./resourceSourceResolver";
import { advanceBrokerJobRevisionsForMembershipsInTx } from './brokerJobWithdrawal';
import { publishNativeCredentialPolicyChangesInTx, readNativeCredentialPolicyPublicationAccountIdsInTx } from './nativePolicyChanges';
import { prepareTeamCredentialResourceDisplayNameForWriteInTx, readTeamCredentialResourceDisplayNameStored } from './privateLabels';
import { findTeamCredentialUsageLimitCapabilityRefusal, resolveCurrentTeamCredentialUsageCapabilitiesForResource } from './usageCapabilities';

export type TeamCredentialAudienceInput = Readonly<{
    resourceId: string;
    expectedRevision: number;
    automationScope?: TeamCredentialAutomationScopeV1;
    allMembersAllowedRoutes: TeamCredentialAllowedRoutesV1 | null;
    groupGrants: readonly Readonly<{ teamGroupId: string; allowedRoutes: TeamCredentialAllowedRoutesV1 }>[];
    memberGrants: readonly Readonly<{ teamMembershipId: string; allowedRoutes: TeamCredentialAllowedRoutesV1 }>[];
    accountGrants?: readonly Readonly<{ accountId: string; allowedRoutes: TeamCredentialAllowedRoutesV1 }>[];
}>;

export type TeamCredentialAudienceResult =
    | Readonly<{ ok: false; error: 'access_only_expiry_unavailable'; message?: string }>
    | Readonly<{ ok: true; resourceId: string; revision: number }>
    | Readonly<{ ok: false; error: "resource_not_found" | "resource_forbidden" | "resource_changed" | "invalid_audience" | "disclosure_not_allowed" | "token_limit_unavailable" | "cost_limit_unavailable" | "broker_unavailable" | "update_required" | "resource_corrupt" | "team_authentication_required" | "team_authentication_policy_unavailable" }>;

type StoredAccountGrant = Readonly<{ accountId: string; deliveryMode: string }>;

export async function readTeamCredentialAccountGrantsInTx(
    tx: Tx, resource: Readonly<{ id: string; teamId: string | null }>,
): Promise<StoredAccountGrant[]> {
    if (resource.teamId !== null) return [];
    return await tx.teamCredentialAccountGrant.findMany({
        where: { resourceId: resource.id }, select: { accountId: true, deliveryMode: true },
    });
}

export async function writeTeamCredentialAccountGrantsInTx(tx: Tx, input: Readonly<{
    resourceId: string;
    grants: readonly StoredAccountGrant[];
    replace?: boolean;
}>): Promise<void> {
    if (input.replace) await tx.teamCredentialAccountGrant.deleteMany({ where: { resourceId: input.resourceId } });
    for (const grants of portableQueryChunks({ values: input.grants, bindingsPerValue: 3 })) {
        await tx.teamCredentialAccountGrant.createMany({ data: grants.map(grant => ({ ...grant, resourceId: input.resourceId })) });
    }
}

export async function validateTeamCredentialAudienceDraftInTx(
    tx: Tx,
    input: Readonly<{
        existingAccountGrants?: readonly Readonly<{ accountId: string }>[];
        sessionUsePolicy?: string;
        deliveryPolicy: TeamCredentialDeliveryPolicyV1;
        brokerPlacement: TeamCredentialBrokerPlacementV1 | null;
        hostedBroker?: boolean;
        audience: Omit<TeamCredentialAudienceInput, 'resourceId' | 'expectedRevision'>;
    }> & (Readonly<{ teamId: string }> | Readonly<{ teamId: string | null; custodianAccountId: string }>),
): Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; error: 'invalid_audience' | 'disclosure_not_allowed' | 'broker_unavailable' }>> {
    const { audience, teamId } = input;
    const accountGrants = audience.accountGrants ?? [];
    if (teamId === null ? (audience.allMembersAllowedRoutes !== null || audience.groupGrants.length > 0
        || audience.memberGrants.length > 0 || audience.automationScope !== undefined
        || accountGrants.some(grant => grant.allowedRoutes.some(route => route !== 'brokered' && route !== 'direct'))
        || (input.sessionUsePolicy !== undefined && input.sessionUsePolicy !== 'personal_allowed')) : accountGrants.length > 0) {
        return { ok: false, error: 'invalid_audience' };
    }
    const modes = [
        ...(audience.allMembersAllowedRoutes === null ? [] : [audience.allMembersAllowedRoutes]),
        ...audience.groupGrants.map(grant => grant.allowedRoutes),
        ...audience.memberGrants.map(grant => grant.allowedRoutes),
        ...accountGrants.map(grant => grant.allowedRoutes),
    ];
    if (modes.some(mode => !TeamCredentialAllowedRoutesV1Schema.safeParse(mode).success)
        || new Set(audience.groupGrants.map(grant => grant.teamGroupId)).size !== audience.groupGrants.length
        || new Set(audience.memberGrants.map(grant => grant.teamMembershipId)).size !== audience.memberGrants.length
        || new Set(accountGrants.map(grant => grant.accountId)).size !== accountGrants.length) {
        return { ok: false, error: 'invalid_audience' };
    }
    if (modes.some(routes => routes.some(route => !input.deliveryPolicy.preferredAllowedModes.includes(route)))) {
        return { ok: false, error: 'disclosure_not_allowed' };
    }
    if (modes.some(routes => routes.includes('brokered')) && input.brokerPlacement === null && !input.hostedBroker) {
        return { ok: false, error: 'broker_unavailable' };
    }
    if (input.teamId === null) {
        if (!('custodianAccountId' in input)) return { ok: false, error: 'invalid_audience' };
        const eligible = await areTeamCredentialAccountGrantSubjectsEligibleInTx(tx, {
            custodianAccountId: input.custodianAccountId,
            accountIds: accountGrants.map(grant => grant.accountId),
            existingAccountGrants: input.existingAccountGrants,
        });
        return eligible ? { ok: true } : { ok: false, error: 'invalid_audience' };
    }
    if (audience.groupGrants.length > 0) {
        let matchedGroupCount = 0;
        for (const groupIds of portableQueryChunks({
            values: audience.groupGrants.map(grant => grant.teamGroupId),
            bindingsPerValue: 1,
            fixedBindings: 3, // teamId, archivedAt IS NULL, and Prisma OFFSET bind.
        })) {
            const groups = await tx.teamGroup.findMany({
                where: { id: { in: [...groupIds] }, teamId: input.teamId, archivedAt: null },
                select: { id: true },
            });
            matchedGroupCount += groups.length;
        }
        if (matchedGroupCount !== audience.groupGrants.length) return { ok: false, error: 'invalid_audience' };
    }
    for (const membershipIds of portableQueryChunks({
        values: audience.memberGrants.map(grant => grant.teamMembershipId), bindingsPerValue: 1,
        // Team equality plus Prisma's OFFSET bind; relation reads use the same bounded set.
        fixedBindings: 2,
    })) {
        const memberships = await resolveTeamMembershipContextsInTx(tx, {
            where: { teamId: input.teamId, id: { in: [...membershipIds] } },
        });
        if (memberships.length !== membershipIds.length || memberships.some(membership => !membership.effective)) {
            return { ok: false, error: 'invalid_audience' };
        }
    }
    return { ok: true };
}

/**
 * Batched canonical audience withdrawal across one or more ended membership
 * lifetimes: deletes grants and recipient material in chunked queries, advances
 * broker revisions once per affected resource, and records activity via chunked createMany.
 */
export async function revokeTeamCredentialAudienceForMembershipsInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        memberships: readonly Readonly<{ teamMembershipId: string; accountId: string }>[];
        actor: TeamCredentialActivityActor;
    }>,
): ReturnType<typeof removeTeamCredentialRecipientRowsInTx> {
    if (input.memberships.length === 0) return;
    const membershipIds = [...new Set(input.memberships.map(member => member.teamMembershipId))];
    const accountIds = [...new Set(input.memberships.map(member => member.accountId))];
    if (readDeploymentCredentialCustody() === 'broker') {
        const slots = await readComputeProviderSlotsInTx(tx, { kind: 'team', teamId: input.teamId });
        if (slots.some(({ entry }) => entry?.broker && !entry.broker.withdrawn)) {
            withdrawTeamComputeStartPermissionsAfterCommit(tx, { teamId: input.teamId, accountIds });
        }
    }
    const memberGrants: Array<{ teamMembershipId: string; resource: { id: string; displayName: string } }> = [];
    for (const ids of portableQueryChunks({ values: membershipIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        memberGrants.push(...await tx.teamCredentialMemberGrant.findMany({
            where: { teamMembershipId: { in: [...ids] }, resource: { teamId: input.teamId } },
            select: { teamMembershipId: true, resource: { select: { id: true, displayName: true } } },
        }));
    }
    const departingAccounts = new Set(accountIds);
    const recipientMaterials = new Map<string, TeamCredentialBrokerWithdrawalRow & {
        resource: { id: string; displayName: string; custodianAccountId: string };
    }>();
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 2, fixedBindings: 2 })) {
        const rows = await tx.teamCredentialRecipientMaterial.findMany({
            where: {
                resource: { teamId: input.teamId },
                OR: [{ recipientAccountId: { in: [...ids] } }, { resource: { custodianAccountId: { in: [...ids] } } }],
            },
            select: { ...brokerPermissionWithdrawalRowSelect, resource: { select: { id: true, displayName: true, custodianAccountId: true } } },
        });
        for (const row of rows) {
            if (departingAccounts.has(row.recipientAccountId) || readStoredTeamCredentialBrokerPermission(row)) {
                recipientMaterials.set(row.id, row);
            }
        }
    }

    await advanceBrokerJobRevisionsForMembershipsInTx(tx, {
        teamId: input.teamId,
        memberships: input.memberships,
    });
    if (memberGrants.length === 0 && recipientMaterials.size === 0) return;

    if (memberGrants.length > 0) {
        const grantedMembershipIds = [...new Set(memberGrants.map(row => row.teamMembershipId))];
        for (const ids of portableQueryChunks({ values: grantedMembershipIds, bindingsPerValue: 1, fixedBindings: 2 })) {
            await tx.teamCredentialMemberGrant.deleteMany({
                where: { teamMembershipId: { in: [...ids] }, resource: { teamId: input.teamId } },
            });
        }
    }
    await removeTeamCredentialRecipientRowsInTx(tx, [...recipientMaterials.values()], {
        kind: 'end', ...(input.actor.kind === 'account' ? { actorAccountId: input.actor.accountId } : {}),
    });

    const grantsByMembershipId = new Map<string, Array<{ id: string; displayName: string }>>();
    for (const row of memberGrants) {
        let list = grantsByMembershipId.get(row.teamMembershipId);
        if (!list) {
            list = [];
            grantsByMembershipId.set(row.teamMembershipId, list);
        }
        list.push(row.resource);
    }
    const materialsByAccountId = new Map<string, Array<{ id: string; displayName: string }>>();
    for (const row of recipientMaterials.values()) {
        for (const accountId of [row.recipientAccountId, row.resource.custodianAccountId]) {
            if (!departingAccounts.has(accountId)) continue;
            const list = materialsByAccountId.get(accountId) ?? [];
            list.push(row.resource);
            materialsByAccountId.set(accountId, list);
        }
    }

    const parsedDisplayNameCache = new Map<string, ReturnType<typeof readTeamCredentialResourceDisplayNameStored>>();
    const activities: Array<{
        teamId: string;
        resourceId: string;
        kind: "audience_changed";
        actor: TeamCredentialActivityActor;
        subjectDisplayName: NonNullable<ReturnType<typeof readTeamCredentialResourceDisplayNameStored>>;
    }> = [];
    for (const member of input.memberships) {
        const affectedForMember = new Map<string, { id: string; displayName: string }>();
        for (const resource of grantsByMembershipId.get(member.teamMembershipId) ?? []) {
            affectedForMember.set(resource.id, resource);
        }
        for (const resource of materialsByAccountId.get(member.accountId) ?? []) {
            affectedForMember.set(resource.id, resource);
        }
        for (const resource of affectedForMember.values()) {
            let displayName = parsedDisplayNameCache.get(resource.id);
            if (displayName === undefined) {
                displayName = readTeamCredentialResourceDisplayNameStored(resource.displayName);
                parsedDisplayNameCache.set(resource.id, displayName);
            }
            if (displayName === null) continue;
            activities.push({
                teamId: input.teamId,
                resourceId: resource.id,
                kind: "audience_changed",
                actor: input.actor,
                subjectDisplayName: displayName,
            });
        }
    }
    await recordTeamCredentialResourceActivitiesInTx(tx, activities);
}

/**
 * Ends membership-lifetime credential authority before the membership row is
 * removed. This is deliberately owned beside the ordinary audience writer:
 * membership deletion must not rely on foreign-key cascade as its only
 * authorization mutation, and recipient material must disappear in the same
 * transaction as the lifetime that made it readable.
 */
export async function revokeTeamCredentialAudienceForMembershipInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        teamMembershipId: string;
        accountId: string;
        actor: TeamCredentialActivityActor;
    }>,
): ReturnType<typeof revokeTeamCredentialAudienceForMembershipsInTx> {
    return revokeTeamCredentialAudienceForMembershipsInTx(tx, {
        teamId: input.teamId,
        memberships: [{ teamMembershipId: input.teamMembershipId, accountId: input.accountId }],
        actor: input.actor,
    });
}

/** Replace the complete audience at the resource's one revision boundary. */
export async function setTeamCredentialAudienceInTx(
    tx: Tx,
    params: Readonly<{ actorAccountId: string; input: TeamCredentialAudienceInput; authentication: TeamOperationAuthenticationContext }>,
): Promise<TeamCredentialAudienceResult> {
    const { input } = params;
    const resourceIdentity = await tx.teamCredentialResource.findUnique({ where: { id: input.resourceId }, select: { id: true, custodianAccountId: true, teamId: true } });
    if (!resourceIdentity || (resourceIdentity.teamId === null && input.accountGrants === undefined)) {
        return { ok: false, error: "resource_not_found" };
    }
    const materializedRecipients = await tx.teamCredentialRecipientMaterial.findMany({
        where: { resourceId: input.resourceId }, select: { recipientAccountId: true }, distinct: ["recipientAccountId"],
    });
    const admittedAccountGrants = await readTeamCredentialAccountGrantsInTx(tx, resourceIdentity);
    const accountIds = [params.actorAccountId, resourceIdentity.custodianAccountId,
        ...materializedRecipients.map(row => row.recipientAccountId),
        ...await readNativeCredentialPolicyPublicationAccountIdsInTx(tx, { resourceIds: [input.resourceId] }),
        ...admittedAccountGrants.map(grant => grant.accountId), ...(input.accountGrants ?? []).map(grant => grant.accountId)];
    if (resourceIdentity.teamId === null) {
        await admitTeamCredentialAccountResourceMutationInTx(tx, { custodianAccountId: resourceIdentity.custodianAccountId, accountIds });
    } else {
        const recheckAdmission = await acquireTeamMembershipAccountAdmissionInTx(tx, {
            discussions: 'unchanged', teamId: resourceIdentity.teamId, accountIds,
            membershipIds: input.memberGrants.map(grant => grant.teamMembershipId),
        });
        await acquireTeamMutationLockInTx(tx, resourceIdentity.teamId);
        await recheckAdmission();
    }
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId },
        select: {
            id: true,
            teamId: true,
            custodianAccountId: true,
            revision: true,
            displayName: true,
            disclosureCeiling: true,
            sourceBindingJson: true,
            sessionUsePolicy: true,
            allMembersDeliveryMode: true,
            allMembersAllowTeamAutomations: true,
            brokerMachineId: true,
            brokerPoolId: true,
        },
    });
    if (!resource) return { ok: false, error: "resource_not_found" };
    if (resource.custodianAccountId !== resourceIdentity.custodianAccountId) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    const actor = resource.teamId === null ? null : await resolveTeamActorContextInTx(tx, { teamId: resource.teamId, actorAccountId: params.actorAccountId });
    const canManageStructurally = actor !== null
        && resolveTeamCredentialCapabilities({ ...actor, teamArchivedAt: actor.team.archivedAt }).manageCredentials;
    const isCustodian = resource.custodianAccountId === params.actorAccountId;
    const isActiveCustodian = isCustodian && (
        actor !== null
            ? actor.accountStatus === AccountStatus.active
            : (await tx.account.findUnique({ where: { id: params.actorAccountId }, select: { status: true } }))?.status === AccountStatus.active
    );
    if (!canManageStructurally && !isActiveCustodian) {
        return { ok: false, error: isTeamCredentialResourceOutsider({
            actor, custodianAccountId: resource.custodianAccountId, actorAccountId: params.actorAccountId,
        }) ? "resource_not_found" : "resource_forbidden" };
    }
    const qualification = canManageStructurally && actor
        ? await qualifyTeamCredentialOperationInTx(tx, actor, params.authentication)
        : { ok: false as const, error: "team_authentication_required" as const };
    if (!isActiveCustodian && !qualification.ok) return qualification;
    const canManage = (resource.teamId === null && isActiveCustodian) || (canManageStructurally && qualification.ok);
    // Stored-row state is disclosed only to the authorized, qualified actor.
    if (resource.revision !== input.expectedRevision) return { ok: false, error: "resource_changed" };
    const displayName = readTeamCredentialResourceDisplayNameStored(resource.displayName);
    if (displayName === null) return { ok: false, error: 'resource_corrupt' };
    if (input.automationScope) {
        if (resource.teamId === null || input.allMembersAllowedRoutes !== null || input.groupGrants.length !== 0
            || input.memberGrants.length !== 0 || (input.accountGrants?.length ?? 0) > 0) {
            return { ok: false, error: 'invalid_audience' };
        }
        const { grant, allowed } = input.automationScope;
        const resourceId = resource.id;
        const scopeData = { allowTeamAutomations: allowed };
        const scopeWhere = { resourceId, allowTeamAutomations: { not: allowed } };
        const changed = grant.kind === 'team'
            ? await tx.teamCredentialResource.updateMany({
                where: { id: resourceId, allMembersDeliveryMode: { not: null }, allMembersAllowTeamAutomations: { not: allowed } },
                data: { allMembersAllowTeamAutomations: allowed },
            })
            : grant.kind === 'team_group'
                ? await tx.teamCredentialGroupGrant.updateMany({ where: { ...scopeWhere, teamGroupId: grant.teamGroupId }, data: scopeData })
                : await tx.teamCredentialMemberGrant.updateMany({ where: { ...scopeWhere, teamMembershipId: grant.teamMembershipId }, data: scopeData });
        if (changed.count === 0) {
            const exists = grant.kind === 'team' ? resource.allMembersDeliveryMode !== null
                : grant.kind === 'team_group'
                    ? (await tx.teamCredentialGroupGrant.count({ where: { resourceId, teamGroupId: grant.teamGroupId } })) > 0
                    : (await tx.teamCredentialMemberGrant.count({ where: { resourceId, teamMembershipId: grant.teamMembershipId } })) > 0;
            if (!exists) return { ok: false, error: 'invalid_audience' };
            return { ok: true, resourceId, revision: resource.revision };
        }
        await recordTeamCredentialResourceActivityInTx(tx, {
            teamId: resource.teamId, resourceId, kind: 'audience_changed',
            actor: { kind: 'account', accountId: params.actorAccountId }, subjectDisplayName: displayName,
        });
        await publishTeamChangedInTx(tx, { teamId: resource.teamId, additionalAccountIds: [resource.custodianAccountId], discussions: 'unchanged' });
        return { ok: true, resourceId, revision: resource.revision };
    }
    const ceiling = readTeamCredentialDeliveryConfiguration(resource.disclosureCeiling);
    if (!ceiling.success) return { ok: false, error: "resource_corrupt" };
    const modes = [
        ...(input.allMembersAllowedRoutes === null ? [] : [input.allMembersAllowedRoutes]),
        ...input.groupGrants.map(grant => grant.allowedRoutes),
        ...input.memberGrants.map(grant => grant.allowedRoutes),
        ...(input.accountGrants ?? []).map(grant => grant.allowedRoutes),
    ];
    const storedPlacement = readTeamCredentialBrokerPlacement(resource);
    if (!storedPlacement.ok) return { ok: false, error: 'resource_corrupt' };
    const requestsDirect = modes.some(routes => routes.includes('direct'));
    const needsHostedSource = resource.teamId !== null && storedPlacement.placement === null
        && modes.some(routes => routes.includes('brokered'));
    let hostedBroker = false;
    if (requestsDirect || needsHostedSource) {
        const source = readTeamCredentialSourceBinding(resource.sourceBindingJson);
        if (!source.success) return { ok: false, error: "resource_corrupt" };
        const currentSource = await resolveTeamCredentialResourceSourceInTx(tx, {
            custodianAccountId: resource.custodianAccountId,
            source: source.data,
        });
        if (currentSource.status !== "current") {
            return { ok: false, error: "resource_changed" };
        }
        if (requestsDirect && currentSource.directExportSupport === "unsupported") {
            return { ok: false, error: "disclosure_not_allowed" };
        }
        if (requestsDirect && currentSource.directExportFailure) {
            return { ok: false, error: currentSource.directExportFailure.code, message: currentSource.directExportFailure.message };
        }
        hostedBroker = needsHostedSource && projectTeamCredentialBrokerAccountSource(currentSource) !== null;
    }
    const currentGroupGrants = await tx.teamCredentialGroupGrant.findMany({
        where: { resourceId: resource.id },
        select: { teamGroupId: true, deliveryMode: true, allowTeamAutomations: true },
    });
    const currentMemberGrants = await tx.teamCredentialMemberGrant.findMany({
        where: { resourceId: resource.id },
        select: { teamMembershipId: true, deliveryMode: true, allowTeamAutomations: true },
    });
    const currentAccountGrants = await readTeamCredentialAccountGrantsInTx(tx, resource);
    const admittedAccountIds = new Set(accountIds);
    if (currentAccountGrants.some(grant => !admittedAccountIds.has(grant.accountId))) {
        throw new TransactionReplayRequiredError('transaction-account-audience-changed');
    }
    if (!canManage) {
        const current = readTeamCredentialAudience({ allMembersDeliveryMode: resource.allMembersDeliveryMode,
            groupGrants: currentGroupGrants, memberGrants: currentMemberGrants, accountGrants: currentAccountGrants });
        if (!current.success) return { ok: false, error: 'resource_corrupt' };
        if (!isTeamCredentialAudienceNarrowing(current.data, input)) return { ok: false, error: "resource_forbidden" };
    }
    const validation = await validateTeamCredentialAudienceDraftInTx(tx, {
        teamId: resource.teamId,
        custodianAccountId: resource.custodianAccountId,
        existingAccountGrants: currentAccountGrants,
        sessionUsePolicy: resource.sessionUsePolicy,
        deliveryPolicy: ceiling.data.policy,
        brokerPlacement: storedPlacement.placement,
        hostedBroker,
        audience: input,
    });
    if (!validation.ok) return validation;
    if (resource.teamId === null) {
        const existing = new Set(currentAccountGrants.map(grant => grant.accountId));
        const recipients = (input.accountGrants ?? []).map(grant => grant.accountId);
        if (recipients.some(accountId => !existing.has(accountId))) {
            const label = await prepareTeamCredentialResourceDisplayNameForWriteInTx({
                tx, ownerAccountId: resource.custodianAccountId, teamId: null, recipientAccountIds: recipients, label: displayName,
            });
            if (label.kind !== 'ready') return { ok: false, error: 'invalid_audience' };
        }
    }
    const storedAudience = serializeTeamCredentialAudienceWithAutomationScopes({
        allMembersAllowedRoutes: input.allMembersAllowedRoutes,
        groupGrants: [...input.groupGrants],
        memberGrants: [...input.memberGrants],
        accountGrants: input.accountGrants ? [...input.accountGrants] : undefined,
    }, { ...resource, groupGrants: currentGroupGrants, memberGrants: currentMemberGrants });
    // An audience-only withdrawal does not select a new location. Retain its
    // repair path; an audience that still grants brokerage validates the saved location.
    if (modes.some(routes => routes.includes('brokered'))) {
        const limits = await tx.teamCredentialUsageLimit.findMany({
            where: { resourceId: resource.id, enabled: true },
            select: { metric: true, enabled: true },
        });
        const limitRefusal = findTeamCredentialUsageLimitCapabilityRefusal(limits,
            resolveCurrentTeamCredentialUsageCapabilitiesForResource({ ...storedAudience, teamId: resource.teamId, sessionUsePolicy: resource.sessionUsePolicy }));
        if (limitRefusal) return { ok: false, error: limitRefusal };
        const placement = await validateTeamCredentialBrokerPlacementForSaveInTx(tx, {
            custodianAccountId: resource.custodianAccountId,
            placement: storedPlacement.placement,
        });
        if (!placement.ok) return placement;
    }
    const updated = await tx.teamCredentialResource.updateMany({
        where: { id: resource.id, revision: input.expectedRevision },
        data: { allMembersDeliveryMode: storedAudience.allMembersDeliveryMode,
            allMembersAllowTeamAutomations: storedAudience.allMembersAllowTeamAutomations,
            disclosureCeiling: JSON.stringify(ceiling.data), revision: { increment: 1 } },
    });
    if (updated.count !== 1) return { ok: false, error: "resource_changed" };
    await tx.teamCredentialGroupGrant.deleteMany({ where: { resourceId: resource.id } });
    await tx.teamCredentialMemberGrant.deleteMany({ where: { resourceId: resource.id } });
    if (input.groupGrants.length > 0) {
        const groupGrantRows = storedAudience.groupGrants.map(grant => ({ resourceId: resource.id, ...grant }));
        for (const batch of portableQueryChunks({ values: groupGrantRows, bindingsPerValue: 6, fixedBindings: 1 })) {
            await tx.teamCredentialGroupGrant.createMany({ data: [...batch] });
        }
    }
    if (input.memberGrants.length > 0) {
        const memberGrantRows = storedAudience.memberGrants.map(grant => ({ resourceId: resource.id, ...grant }));
        for (const batch of portableQueryChunks({ values: memberGrantRows, bindingsPerValue: 6, fixedBindings: 1 })) {
            await tx.teamCredentialMemberGrant.createMany({ data: [...batch] });
        }
    }
    if (resource.teamId === null) {
        await writeTeamCredentialAccountGrantsInTx(tx, { resourceId: resource.id, grants: storedAudience.accountGrants, replace: true });
    }
    // Recipient material is a projection of who may receive directly, per
    // recipient — not of the audience as a whole. Replacing the audience ends
    // it for exactly the recipients the new audience no longer entitles, and
    // the entitlement owner decides that. The source is unchanged by an
    // audience edit, so the published source versions are unchanged too and a
    // retained recipient keeps working while the custodian is offline.
    await retainEntitledTeamCredentialRecipientMaterialInTx(tx, { resourceId: resource.id, actorAccountId: params.actorAccountId });
    await publishNativeCredentialPolicyChangesInTx(tx, { resourceIds: [resource.id] });
    await recordTeamCredentialResourceActivityInTx(tx, {
        ...teamCredentialResourceActivityScope(resource), resourceId: resource.id, kind: "audience_changed",
        actor: { kind: "account", accountId: params.actorAccountId }, subjectDisplayName: displayName,
    });
    await publishTeamCredentialResourceChangedInTx(tx, { ...resource,
        accountIds: [...currentAccountGrants, ...storedAudience.accountGrants].map(grant => grant.accountId),
    });
    return { ok: true, resourceId: resource.id, revision: resource.revision + 1 };
}
