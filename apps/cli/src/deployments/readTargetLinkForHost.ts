import { readDeploymentTargetLinkArtifactV1 } from '@happier-dev/deployment-protocol';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { AccountArtifact } from '@/api/artifacts/accountArtifactStore';
import { requireSavedContentAuthorship } from '@/api/encryption/resourceDataKey';

type LinkReference = Parameters<typeof readDeploymentTargetLinkArtifactV1>[0];
type OpenedLink = NonNullable<Parameters<typeof readDeploymentTargetLinkArtifactV1>[1]>
    & Partial<Pick<AccountArtifact, 'access' | 'encryptionMode' | 'authoredBy'>>
    & Readonly<{ finishDeviceUpdate?: true }>;
/** The Environment being acted on, never the one a link row names. */
export type TargetLinkEnvironment = Pick<DeploymentEnvironmentHeaderV1, 'id'> & Partial<Pick<DeploymentEnvironmentHeaderV1, 'owner'>>;

/** A link is used only for the Environment it was saved for, checked on the bytes returned by this same open.
 * A person may still use a link saved before links named one; automatic use on an encrypted personal Account may not. */
export function readDeploymentTargetLinkForHost(reference: LinkReference, opened: OpenedLink | null,
    context: Pick<ActionExecutorContext, 'authority'>, environment: TargetLinkEnvironment): ReturnType<typeof readDeploymentTargetLinkArtifactV1>
    & Readonly<{ savedFor?: NonNullable<DeploymentEnvironmentDetailV1['targetLinks'][number]['savedFor']> }> {
    const result = readDeploymentTargetLinkArtifactV1(reference, opened);
    if (result.ok && opened) {
        const savedFor = opened.header.environmentId;
        if (savedFor !== undefined && savedFor !== environment.id)
            throw createActionExecuteFailureError({ ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' });
        if (context.authority === 'account_automation' && environment.owner?.kind !== 'team' && opened.encryptionMode === 'e2ee' && opened.access === 'owner')
            requireSavedContentAuthorship(savedFor === undefined ? undefined : opened.authoredBy, 'environment', opened.finishDeviceUpdate);
    }
    if (!result.ok || !opened) return result;
    const secretMark = typeof opened.header.secretMark === 'string' ? opened.header.secretMark : undefined;
    const ownAccount = opened.authoredBy === 'account' && opened.header.environmentId === environment.id;
    return { ...result, ...(secretMark || ownAccount ? { savedFor: { ...(secretMark ? { secretMark } : {}),
        ...(ownAccount ? { ownAccount: true as const } : {}) } } : {}) };
}
