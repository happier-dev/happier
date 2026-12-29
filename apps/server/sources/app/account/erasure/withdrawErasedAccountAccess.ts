import { removeCommunityIndexListingsInTx } from '@/app/communityIndex/erase';
import { writeCommunityIndexCatalogRevisionInTx } from '@/app/communityIndex/catalogRevision';
import { enqueueAccountChangePublication } from '@/app/changes/markAccountChanged';
import { eraseDiscussionAccessGrantsForAccountInTx } from '@/app/discussions/accessService';
import { applyMachineAccessImpactsInTx, captureMachineAccessImpactsInTx } from '@/app/machines/machineAccessEffects';
import { eraseSessionAccessGrantsForAccountInTx } from '@/app/session/access/sessionAccessGrantService';
import { withdrawRetiredAccountSessionSharingInTx } from '@/app/session/delete/deleteOwnedSession';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Tx } from '@/storage/inTx';

/**
 * Ends every other person's access to what an erased Account owns, and the
 * Account's own access to what others own. It commits with the Account's
 * retirement, because its files and content are deleted afterwards, in steps
 * that can stop halfway.
 * Every write is keyed by what is still there, so a resumed erasure repeats it.
 */
export async function withdrawErasedAccountAccessInTx(tx: Tx, input: Readonly<{
    accountId: string;
    machineIds: readonly string[];
    machineAccountIds: readonly string[];
    transferringArtifactIds?: readonly string[];
}>): Promise<void> {
    const { accountId } = input;
    const machineAccessImpacts = await captureMachineAccessImpactsInTx(tx, {
        machineIds: input.machineIds,
        accountIds: input.machineAccountIds.filter(id => id !== accountId),
    });
    await eraseSessionAccessGrantsForAccountInTx(tx, { accountId });
    await withdrawRetiredAccountSessionSharingInTx(tx, accountId);
    // This owner wakes the readers of owned Discussions while their grants still name them.
    await eraseDiscussionAccessGrantsForAccountInTx(tx, { accountId });
    await tx.discussionGrant.deleteMany({ where: { discussion: { ownerAccountId: accountId } } });

    await tx.publicSessionShare.deleteMany({ where: { createdByUserId: accountId } });
    await tx.publicSessionShare.deleteMany({ where: { session: { accountId } } });
    await tx.publicSessionShare.deleteMany({ where: { artifact: { accountId } } });
    await tx.artifactSignedInLink.deleteMany({ where: { createdByUserId: accountId } });
    await tx.artifactSignedInLink.deleteMany({ where: { artifact: { accountId } } });
    const transferring = new Set(input.transferringArtifactIds);
    const owned = { artifact: { accountId } };
    if (transferring.size === 0) {
        await tx.artifactGrant.deleteMany({ where: owned });
    } else {
        const grants = await tx.artifactGrant.findMany({ where: owned, select: { id: true, artifactId: true } });
        const idsToWithdraw = grants.flatMap(grant => transferring.has(grant.artifactId) ? [] : [grant.id]);
        for (const ids of portableQueryChunks({ values: idsToWithdraw, bindingsPerValue: 1 })) {
            await tx.artifactGrant.deleteMany({ where: { id: { in: [...ids] } } });
        }
    }
    // A document kept in someone else's shared folder is open to that folder's readers.
    await tx.artifact.updateMany({ where: { accountId, sharedFolderId: { not: null } }, data: { sharedFolderId: null } });
    await tx.artifactSharedFolderGrant.deleteMany({ where: { folder: { accountId } } });
    await tx.dataView.deleteMany({ where: { accountId } });
    await tx.taskGrant.deleteMany({ where: { task: { accountId } } });
    await tx.pluginCollectionGrant.deleteMany({ where: { row: { accountId } } });
    await tx.savedSecretAccountGrant.deleteMany({ where: { resource: { ownerAccountId: accountId } } });
    await tx.savedSecretTeamGrant.deleteMany({ where: { resource: { ownerAccountId: accountId } } });
    await tx.savedSecretGroupGrant.deleteMany({ where: { resource: { ownerAccountId: accountId } } });
    await tx.teamCredentialResource.deleteMany({ where: { custodianAccountId: accountId } });

    const machineGrants = await tx.machineGrant.deleteMany({ where: { OR: [
        { accountId }, { createdByAccountId: accountId }, { machine: { accountId } },
    ] } });
    await applyMachineAccessImpactsInTx(tx, {
        impacts: machineAccessImpacts.values(), grantRosterChanged: machineGrants.count > 0,
    });
    // The catalog row is written after the Account changes, as in the final purge.
    enqueueAccountChangePublication(tx, [accountId], async publicationTx => {
        if (await removeCommunityIndexListingsInTx(publicationTx, { accountId }) > 0) {
            await writeCommunityIndexCatalogRevisionInTx(publicationTx, 'advance');
        }
    });
}
