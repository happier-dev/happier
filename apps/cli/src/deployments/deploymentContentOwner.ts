import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import type { AccountArtifact } from '@/api/artifacts/accountArtifactStore';

export type DeploymentContentReaderContext = Pick<ActionExecutorContext,
    'authority' | 'runtimeAccountId' | 'machineAdmission' | 'externalActionExecutionAuthorization'>;

export function expectedDeploymentContentOwner(context: DeploymentContentReaderContext, owner?: ArtifactOwnerV1) {
    return context.authority === 'account_automation' && owner?.kind === 'account' ? owner : undefined;
}

export function needsDeploymentContentAuthorship(context: DeploymentContentReaderContext, owner: ArtifactOwnerV1 | undefined,
    opened: Partial<Pick<AccountArtifact, 'encryptionMode'>> | null): boolean {
    if (context.authority !== 'account_automation' || owner?.kind === 'team' || opened?.encryptionMode !== 'e2ee') return false;
    const requester = context.externalActionExecutionAuthorization?.binding.accountId ?? context.runtimeAccountId
        ?? context.machineAdmission?.actorAccountId;
    return owner === undefined || requester === undefined || owner.accountId === requester;
}
