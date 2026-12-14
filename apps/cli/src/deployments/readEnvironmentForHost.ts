import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { refuseDeploymentArtifactRead } from '@/deployments/deploymentFailure';
import type { ActionExecutorContext, DeploymentEnvironmentGetResultV1Schema } from '@happier-dev/protocol';
import { readDeploymentEnvironmentArtifactV1, type DeploymentArtifactDocumentV1 } from '@happier-dev/deployments';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { deploymentBackupPolicyV1, type DeploymentBackupPolicyV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { deploymentBackupTargetOperands, selectDeploymentRuntimeTargetLinkV1 } from '@happier-dev/deployments';
import { deploymentUnavailableError } from './deploymentFailure';

/** Environment detail whose private content artifact has been opened and verified non-null. */
export type OpenedDeploymentEnvironmentDetailV1<
    Detail extends Pick<DeploymentEnvironmentDetailV1, 'content'> = DeploymentEnvironmentDetailV1,
> = Omit<Detail, 'content'> & Readonly<{
    content: NonNullable<Detail['content']>;
}>;

/** Fail closed when a host path requires private Environment content (e.g. Link-only Guest redacted detail). */
export function requireOpenedDeploymentEnvironmentForHost<
    Detail extends Pick<DeploymentEnvironmentDetailV1, 'content'>,
>(detail: Detail): OpenedDeploymentEnvironmentDetailV1<Detail> {
    if (!detail.content) {
        throw createActionExecuteFailureError({
            ok: false,
            errorCode: 'deployment_content_unavailable',
            error: 'deployment_content_unavailable',
        });
    }
    return { ...detail, content: detail.content };
}

/** One exact selected Environment opener for native preparation and read-only template demand. */
export async function readDeploymentEnvironmentForHost(
    request: Readonly<{ environmentId: string; context: ActionExecutorContext; backupPolicy?: DeploymentBackupPolicyV1 }>,
    host: Readonly<{
        readMetadata(request: Readonly<{ environmentId: string; context: ActionExecutorContext }>):
            Promise<Extract<import('zod/mini').infer<typeof DeploymentEnvironmentGetResultV1Schema>, { ok: true }>>;
        open(artifactId: string, context: ActionExecutorContext): Promise<DeploymentArtifactDocumentV1 | null>;
        assertCurrent(context: ActionExecutorContext): Promise<void>;
    }>,
) {
    const detail = await host.readMetadata(request);
    if (detail.environment.id !== request.environmentId || !detail.environment.capabilities.read) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_access_denied', error: 'deployment_access_denied' });
    }
    const opened = await host.open(detail.environment.contentArtifactId, request.context);
    const content = readDeploymentEnvironmentArtifactV1(detail.environment, opened);
    if (!content.ok) return refuseDeploymentArtifactRead(content);
    await host.assertCurrent(request.context);
    const backup = content.content.backup;
    const backupTarget = request.backupPolicy && backup && !('notNeeded' in backup)
        ? deploymentBackupTargetOperands({ environment: detail.environment,
            runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1({ environment: detail.environment,
                targetLinks: detail.targetLinks.map(targetLink => ({ targetLink })) }) }, backup) : null;
    if (request.backupPolicy && !backupTarget)
        throw deploymentUnavailableError('deployment.environment.read.backup_target', 'binding_missing');
    return { environment: detail.environment, content: content.content, targetLinks: detail.targetLinks,
        ...(backupTarget && backup && !('notNeeded' in backup) ? {
            backupTarget: { serverId: detail.environment.serverId, ...backupTarget }, backupPolicy: deploymentBackupPolicyV1(backup),
        } : {}),
        ...(detail.savedSecretRevisions === undefined ? {} : { savedSecretRevisions: detail.savedSecretRevisions }),
        ...(detail.secretScope === undefined ? {} : { secretScope: detail.secretScope }),
        ...(detail.targetLinkCoordinates === undefined ? {} : { targetLinkCoordinates: detail.targetLinkCoordinates }),
        ...(detail.controller ? { controller: detail.controller } : {}) };
}
