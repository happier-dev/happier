import { randomUUID } from 'node:crypto';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createDeploymentPreparationEnvironmentIdV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import type { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';

type ArtifactStore = ReturnType<typeof createCredentialedAccountArtifactStore>;

export function prepareDeploymentEnvironmentId(context: ActionExecutorContext): string {
    const binding = context.externalActionExecutionAuthorization?.binding;
    return binding ? createDeploymentPreparationEnvironmentIdV1(binding) : randomUUID();
}

/** Private deployment content follows its owner and, for receipts, the Environment audience. */
export async function createDeploymentArtifactForHost(input: Readonly<{
    artifacts: Pick<ArtifactStore, 'create' | 'accessGrants' | 'readForUpdate'>;
    owner: DeploymentEnvironmentDetailV1['environment']['owner'];
    content: Parameters<ArtifactStore['create']>[0];
    /** Environment and target link content names the Environment it was saved for. */
    environmentId?: string;
    /** Link jobs publish an immutable identity; native candidates may replace a head before receipt. */
    publication?: 'create';
    assertCurrent(): Promise<void>;
}>): Promise<Awaited<ReturnType<ArtifactStore['create']>>> {
    // A signed native root retains its issued candidate through pending wake.
    // It may already have an unadmitted head: preserve its real CAS rather than
    // treating idempotent create's old response as freshly prepared content.
    const { kind } = input.content.header;
    const content = input.environmentId && (kind === DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 || kind === DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1)
        ? { ...input.content, header: { ...input.content.header, environmentId: input.environmentId } }
        : input.content;
    const resource = content.artifactId && input.publication !== 'create' ? await input.artifacts.readForUpdate(content.artifactId, {
        signal: input.content.signal, prepareRecipients: false, includeSharedAudience: false,
        authorizationHeaders: input.content.authorizationHeaders,
    }) : null;
    let created: Awaited<ReturnType<ArtifactStore['create']>>;
    if (resource) {
        const existing = resource.artifact;
        if (existing.header.kind !== input.content.header.kind || existing.access !== 'owner') {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable' });
        }
        await input.assertCurrent();
        const updated = await resource.update(content);
        if (!updated.ok) throw createActionExecuteFailureError({ ok: false, errorCode: updated.errorCode, error: updated.errorCode });
        created = { artifactId: existing.artifactId, revision: updated.revision };
    } else created = await input.artifacts.create({ ...content, ...(input.owner.kind === 'team' ? { sealAsOwner: false } : {}) });
    // Receipt publication applies the Environment audience at the server owner.
    // Its codec prepares that admitted audience, without selecting grants here.
    if (!input.content.prepareRecipients && input.owner.kind === 'team') {
        await input.assertCurrent();
        const shared = await input.artifacts.accessGrants.set({ artifactId: created.artifactId,
            principal: input.owner, accessLevel: 'admin' }, input.content.signal,
            { authorizationHeaders: input.content.authorizationHeaders });
        if (shared.preparation?.status === 'pending') {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable' });
        }
        await input.assertCurrent();
    }
    return created;
}
