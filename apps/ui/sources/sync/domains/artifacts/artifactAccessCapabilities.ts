import { canDeleteArtifactV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';

import type { DecryptedArtifact } from './artifactTypes';

export type ArtifactAccessCapabilities = Readonly<{
    /** The Account owns the Artifact; an Admin grant can manage it but only its owner can delete it. */
    isOwner: boolean;
    canEdit: boolean;
    canManage: boolean;
    canDelete: boolean;
    canShare: boolean;
}>;

/** Access omitted by retained legacy artifacts keeps their existing owner/edit/manage capabilities. */
export function readArtifactAccessCapabilities(artifact: Readonly<Pick<DecryptedArtifact, 'access' | 'owner' | 'canManageGrants' | 'canDelete'>> | null | undefined): ArtifactAccessCapabilities {
    const access = artifact?.access;
    const canDelete = artifact != null && canDeleteArtifactV1(artifact);
    // The Home states these rights for a Team-owned Artifact, which nobody owns personally.
    if (artifact?.owner?.kind === 'team') return { isOwner: false, canEdit: access === 'edit' || access === 'admin',
        canManage: canDelete, canDelete, canShare: artifact.canManageGrants === true };
    return {
        isOwner: access === undefined || access === 'owner',
        canEdit: access === undefined || access === 'owner' || access === 'edit' || access === 'admin',
        canManage: access === undefined || access === 'owner' || access === 'admin',
        canDelete,
        canShare: access === 'owner' || access === 'admin',
    };
}
