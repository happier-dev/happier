import { DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { createHash } from 'node:crypto';

const prefix = 'team-hosted-deployment-v1-';

export type TeamHostedDeploymentArtifactScope = Readonly<{
    teamId: string;
    environmentId: string;
    deploymentId?: string;
}>;

export function teamHostedDeploymentArtifactId(scope: TeamHostedDeploymentArtifactScope): string {
    return prefix + createHash('sha256')
        .update(JSON.stringify([scope.teamId, scope.environmentId, scope.deploymentId ?? null]))
        .digest('hex');
}

export function teamHostedDeploymentTargetLinkArtifactId(scope: TeamHostedDeploymentArtifactScope, targetLinkId: string): string {
    return teamHostedDeploymentArtifactId(scope) + '-link-' + targetLinkId;
}

export function isReservedTeamHostedDeploymentArtifactId(id: string): boolean {
    return id.startsWith(prefix);
}

export type TeamHostedDeploymentReceiptScope = TeamHostedDeploymentArtifactScope & Readonly<{ deploymentId: string }>;

export function teamHostedDeploymentReceiptWhere(scope: TeamHostedDeploymentReceiptScope) {
    return { id: teamHostedDeploymentArtifactId(scope), ownerTeamId: scope.teamId, accountId: null,
        teamEncryptionMode: 'plain', kind: DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, deletedAt: null };
}
