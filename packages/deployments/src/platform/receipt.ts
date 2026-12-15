import {
    DeploymentTargetRoleFailureV1Schema, DeploymentTargetRoleResultV1Schema,
} from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';

export function bindPlatformDeploymentReceipt<T extends object>(operands: T, receipt: Readonly<{
    id: string;
    revision: number;
    actionOperationId: string;
}>) {
    return { ...operands, deploymentId: receipt.id, expectedDeploymentRevision: receipt.revision,
        actionOperationId: receipt.actionOperationId };
}

export function readPlatformDeploymentProgress(output: unknown) {
    return DeploymentTargetRoleResultV1Schema.safeParse(output);
}

export function readPlatformDeploymentEffectFailure(output: unknown) {
    return DeploymentTargetRoleFailureV1Schema.safeParse(output);
}
