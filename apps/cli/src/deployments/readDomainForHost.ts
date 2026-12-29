import { readDeploymentDomainArtifactV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import type { DeploymentArtifactDocumentV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { needsDeploymentContentAuthorship, type DeploymentContentReaderContext } from './deploymentContentOwner';
import {
    DEPLOYMENT_DOMAIN_VERIFY_ACTION_ID_V1, DEPLOYMENT_TEARDOWN_ACTION_ID_V1, isDeploymentDomainRemoveActionIdV1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { DeploymentDomainContentV1, DeploymentDomainHeaderV1, DeploymentDomainPlacementV1 } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import type { AccountArtifact } from '@/api/artifacts/accountArtifactStore';
import { requireSavedContentAuthorship } from '@/api/encryption/resourceDataKey';

export type OpenedDomainArtifact = DeploymentArtifactDocumentV1
    & Partial<Pick<AccountArtifact, 'authoredBy' | 'encryptionMode' | 'access' | 'owner'>>
    & Readonly<{ finishDeviceUpdate?: true }>;

/** The same artifact read binds the saved Domain to its selected Environment. */
export function readDeploymentDomainContentForHost(reference: Parameters<typeof readDeploymentDomainArtifactV1>[0],
    opened: OpenedDomainArtifact | null, context: DeploymentContentReaderContext,
    environment: Readonly<{ id: string; owner?: ArtifactOwnerV1 }>,
    use: Readonly<{
        actionId: string;
        domain?: Pick<DeploymentDomainHeaderV1, 'state' | 'deletedAtMs'>;
        placement?: Pick<DeploymentDomainPlacementV1, 'desired'>;
        selectsContent?: (content: DeploymentDomainContentV1) => boolean;
    }>) {
    const result = readDeploymentDomainArtifactV1(reference, opened);
    const withdrawing = isDeploymentDomainRemoveActionIdV1(use.actionId) || use.actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1
        || use.placement?.desired === false
        || (use.actionId === DEPLOYMENT_DOMAIN_VERIFY_ACTION_ID_V1
            && (use.domain?.state === 'removing' || use.domain?.deletedAtMs !== undefined));
    if (result.ok && !withdrawing && opened
        && needsDeploymentContentAuthorship(context, environment.owner, opened)
        && (use.selectsContent?.(result.content) ?? true)) {
        requireSavedContentAuthorship(opened.header.environmentId === environment.id ? opened.authoredBy : undefined,
            'domain', opened.finishDeviceUpdate);
    }
    return result;
}
