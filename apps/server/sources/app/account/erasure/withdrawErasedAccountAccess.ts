import { removeCommunityIndexListingsInTx } from '@/app/communityIndex/erase';
import { writeCommunityIndexCatalogRevisionInTx } from '@/app/communityIndex/catalogRevision';
import { enqueueAccountChangePublication } from '@/app/changes/markAccountChanged';
import { eraseDiscussionAccessGrantsForAccountInTx } from '@/app/discussions/accessService';
import { applyMachineAccessImpactsInTx, captureMachineAccessImpactsInTx } from '@/app/machines/machineAccessEffects';
import { eraseSessionAccessGrantsForAccountInTx } from '@/app/session/access/sessionAccessGrantService';
import { withdrawRetiredAccountSessionSharingInTx } from '@/app/session/delete/deleteOwnedSession';
import type { Tx } from '@/storage/inTx';

/**
 * Ends every other person's access to what an erased Account owns, and the
 * Account's own access to what others own. It commits before the first content
 * row goes, because the content itself is deleted over several transactions.
 * Every write is keyed by what is still there, so a resumed erasure repeats it.
 */
export async function withdrawErasedAccountAccessInTx(tx: Tx, input: Readonly<{
    accountId: string;
    machineIds: readonly string[];
    machineAccountIds: readonly string[];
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
    await tx.artifactGrant.deleteMany({ where: { artifact: { accountId } } });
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
