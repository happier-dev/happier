import type { DecryptedArtifactBase } from './artifactTypes';

type ArtifactOwnerAccess = Readonly<Pick<DecryptedArtifactBase, 'access' | 'owner' | 'ownerAccountId' | 'canManageGrants' | 'canDelete'>>;

/** Ownership facts of one row, without absent keys. A Team-owned row has `owner` and no owner Account. */
export function projectArtifactOwnerFacts(row: ArtifactOwnerAccess) {
    return {
        ...(row.ownerAccountId === undefined ? {} : { ownerAccountId: row.ownerAccountId }),
        ...(row.owner === undefined ? {} : { owner: row.owner }),
        ...(row.canManageGrants === undefined ? {} : { canManageGrants: row.canManageGrants }),
        ...(row.canDelete === undefined ? {} : { canDelete: row.canDelete }),
    };
}

/** One comparable owner identity; undefined while no authenticated read has stated the owner. */
export function readArtifactOwnerKey(row: ArtifactOwnerAccess): string | undefined {
    if (row.owner?.kind === 'team') return `team:${row.owner.teamId}`;
    return row.ownerAccountId ? `account:${row.ownerAccountId}` : undefined;
}
