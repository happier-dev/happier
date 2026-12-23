import { readDeploymentTargetLinkArtifactV1 } from '@happier-dev/deployment-protocol';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { AccountArtifact } from '@/api/artifacts/accountArtifactStore';
import { requireSavedContentAuthorship } from '@/api/encryption/resourceDataKey';

type LinkReference = Parameters<typeof readDeploymentTargetLinkArtifactV1>[0];
type OpenedLink = NonNullable<Parameters<typeof readDeploymentTargetLinkArtifactV1>[1]>
    & Partial<Pick<AccountArtifact, 'access' | 'encryptionMode' | 'authoredBy'>>
    & Readonly<{ finishDeviceUpdate?: true }>;

/** Automatic use and provider-coordinate reads consume the checked bytes from this same open. */
export function readDeploymentTargetLinkForHost(reference: LinkReference, opened: OpenedLink | null,
    context: Pick<ActionExecutorContext, 'authority'>, owner?: DeploymentEnvironmentHeaderV1['owner']) {
    const result = readDeploymentTargetLinkArtifactV1(reference, opened);
    if (result.ok && context.authority === 'account_automation' && owner?.kind !== 'team'
        && opened?.encryptionMode === 'e2ee' && opened.access === 'owner') {
        requireSavedContentAuthorship(opened.authoredBy, 'environment', opened.finishDeviceUpdate);
    }
    return result;
}
