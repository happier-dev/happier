import { randomUUID } from 'node:crypto';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createDeploymentPreparationEnvironmentIdV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { nameArtifactProjectSourceV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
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
    /** The Project whose people may read this content. */
    projectSourceId: string;
    /** A receipt also follows the deployment target it ran on. `projectOwner`: whose Project it is when the writer isn't the owner. */
    receiptOf?: Readonly<{ targetLinkArtifactId: string; projectOwner?: ArtifactOwnerV1 }>;
    content: Parameters<ArtifactStore['create']>[0];
    /** The Environment this content was saved for, named in its header. */
    environmentId?: string;
    /** The mark of the encrypted Environment a platform target is linked for. */
    secretMark?: string;
    /** Link jobs publish an immutable identity; native candidates may replace a head before receipt. */
    publication?: 'create';
    assertCurrent(): Promise<void>;
}>): Promise<Awaited<ReturnType<ArtifactStore['create']>>> {
    // A signed native root retains its issued candidate through pending wake.
    // It may already have an unadmitted head: preserve its real CAS rather than
    // treating idempotent create's old response as freshly prepared content.
    const { projectOwner, targetLinkArtifactId } = input.receiptOf ?? {};
    const named = nameArtifactProjectSourceV1(input.content.header, input.projectSourceId, input.owner);
    const content = { ...input.content, header: { ...named,
        ...(projectOwner && input.owner.kind !== 'team' ? { projectSource: { ...named.projectSource, owner: projectOwner } } : {}),
        ...(targetLinkArtifactId ? { targetLinkArtifactId } : {}),
        ...(input.environmentId ? { environmentId: input.environmentId } : {}),
        ...(input.secretMark ? { secretMark: input.secretMark } : {}) },
        ...(input.receiptOf ? { receiptEnvironmentOwner: input.owner } : {}) };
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
    if (!input.content.prepareRecipients && input.owner.kind === 'team' && content.owner?.kind !== 'team') {
        await input.assertCurrent();
        const shared = await input.artifacts.accessGrants.set({ artifactId: created.artifactId,
            principal: input.owner, accessLevel: 'admin' }, input.content.signal,
            { authorizationHeaders: input.content.authorizationHeaders, followsProject: true });
        if (shared.preparation?.status === 'pending') {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable' });
        }
        await input.assertCurrent();
    }
    return created;
}
