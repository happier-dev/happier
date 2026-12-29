import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { retainEntitledTeamCredentialRecipientMaterialInTx } from './recipientMaterial';

async function advanceResourceRevisionsInTx(tx: Tx, teamId: string, resourceIds: readonly string[]): Promise<void> {
    for (const ids of portableQueryChunks({ values: [...new Set(resourceIds)], bindingsPerValue: 1, fixedBindings: 1 })) {
        await tx.teamCredentialResource.updateMany({
            where: { teamId, id: { in: [...ids] } },
            data: { revision: { increment: 1 } },
        });
    }
}

/**
 * Batched canonical withdrawal for one or more removed/suspended memberships:
 * advances revision once per affected resource in chunked queries instead of
 * repeating resource/grant/group scans per member.
 */
export async function advanceBrokerJobRevisionsForMembershipsInTx(
    tx: Tx,
    input: Readonly<{
        teamId: string;
        memberships: readonly Readonly<{ teamMembershipId: string; accountId: string }>[];
    }>,
): Promise<void> {
    if (input.memberships.length === 0) return;
    const membershipIds = [...new Set(input.memberships.map(m => m.teamMembershipId))];
    const accountIds = [...new Set(input.memberships.map(m => m.accountId))];
    const allMembers = await tx.teamCredentialResource.findMany({
        where: { teamId: input.teamId, allMembersDeliveryMode: { not: null } }, select: { id: true },
    });
    const custodied: Array<{ id: string }> = [];
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        custodied.push(...await tx.teamCredentialResource.findMany({
            where: { custodianAccountId: { in: [...ids] }, teamId: input.teamId }, select: { id: true },
        }));
    }
    const directGrants: Array<{ resourceId: string }> = [];
    for (const ids of portableQueryChunks({ values: membershipIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        directGrants.push(...await tx.teamCredentialMemberGrant.findMany({
            where: { teamMembershipId: { in: [...ids] }, resource: { teamId: input.teamId } },
            select: { resourceId: true },
        }));
    }
    const groupMemberships: Array<{ teamGroupId: string }> = [];
    for (const ids of portableQueryChunks({ values: membershipIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        groupMemberships.push(...await tx.teamGroupMembership.findMany({
            where: { teamId: input.teamId, teamMembershipId: { in: [...ids] } }, select: { teamGroupId: true },
        }));
    }
    const uniqueGroupIds = [...new Set(groupMemberships.map(row => row.teamGroupId))];
    const groupGrants: Array<{ resourceId: string }> = [];
    for (const groupIds of portableQueryChunks({
        values: uniqueGroupIds, bindingsPerValue: 1, fixedBindings: 2,
    })) {
        groupGrants.push(...await tx.teamCredentialGroupGrant.findMany({
            where: { teamGroupId: { in: [...groupIds] }, resource: { teamId: input.teamId } },
            select: { resourceId: true },
        }));
    }
    await advanceResourceRevisionsInTx(tx, input.teamId, [
        ...allMembers.map(row => row.id),
        ...custodied.map(row => row.id),
        ...directGrants.map(row => row.resourceId),
        ...groupGrants.map(row => row.resourceId),
    ]);
}

/**
 * A removed or suspended membership withdraws every resource it could use, and
 * every resource it offers as custodian: Team use requires an effective custodian.
 */
export async function advanceBrokerJobRevisionsForMembershipInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; teamMembershipId: string; accountId: string }>,
): Promise<void> {
    await advanceBrokerJobRevisionsForMembershipsInTx(tx, {
        teamId: input.teamId,
        memberships: [{ teamMembershipId: input.teamMembershipId, accountId: input.accountId }],
    });
}

/** Batched canonical withdrawal for one or more Groups whose grants ended. */
export async function advanceBrokerJobRevisionsForGroupsInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; teamGroupIds: readonly string[] }>,
): Promise<void> {
    const uniqueGroupIds = [...new Set(input.teamGroupIds)];
    if (uniqueGroupIds.length === 0) return;
    const grants: Array<{ resourceId: string }> = [];
    for (const groupIds of portableQueryChunks({ values: uniqueGroupIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        grants.push(...await tx.teamCredentialGroupGrant.findMany({
            where: { teamGroupId: { in: [...groupIds] }, resource: { teamId: input.teamId } },
            select: { resourceId: true },
        }));
    }
    const resourceIds = [...new Set(grants.map(row => row.resourceId))];
    await advanceResourceRevisionsInTx(tx, input.teamId, resourceIds);
    for (const resourceId of resourceIds) {
        await retainEntitledTeamCredentialRecipientMaterialInTx(tx, { resourceId, brokerPermissionsOnly: true });
    }
}

/** Archiving a Group or ending its last roster contribution withdraws its grants. */
export async function advanceBrokerJobRevisionsForGroupInTx(
    tx: Tx,
    input: Readonly<{ teamId: string; teamGroupId: string }>,
): Promise<void> {
    await advanceBrokerJobRevisionsForGroupsInTx(tx, {
        teamId: input.teamId,
        teamGroupIds: [input.teamGroupId],
    });
}

/** Team archive withdraws every admitted credential job in that Team. */
export async function advanceBrokerJobRevisionsForTeamInTx(tx: Tx, teamId: string): Promise<void> {
    await tx.teamCredentialResource.updateMany({
        where: { teamId }, data: { revision: { increment: 1 } },
    });
}
