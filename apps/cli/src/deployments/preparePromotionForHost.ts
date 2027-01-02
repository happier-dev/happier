import { DeploymentTargetLinkProviderProjectionV1Schema } from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
import { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { randomUUID } from 'node:crypto';
import { buildDeploymentPromoteInputV1 } from '@happier-dev/protocol/deployments/promoteInput';
import type { ActionExecutorContext, DeploymentPromoteIntentInputV1, DeploymentArtifactContentReferenceV1 } from '@happier-dev/protocol';
import { DeploymentPlatformContentV1Schema, type DeploymentContentV1, type DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { readPromotionSelectionForHost, prepareStoredPromotionForHost, createStoredPromotionReceiptContentForHost } from './storedPromotionCandidate';
import { requirePromotionSource } from './secrets/environmentSecretAnchor';
import { DEFAULT_OWN_SERVER_DEPLOYMENT_ON_FAILURE } from './targets/ownServer/prepareCandidate';

/** Compact requests join the existing promotion review and publication path. */
export async function preparePromotionForHost(request: Readonly<{
    input: DeploymentPromoteIntentInputV1; context: ActionExecutorContext;
}>, host: Parameters<typeof readPromotionSelectionForHost>[1] & Readonly<{
    createCandidate(environment: DeploymentEnvironmentDetailV1, content: DeploymentContentV1, targetLinkArtifactId: string): Promise<DeploymentArtifactContentReferenceV1>;
    readSourceContent(request: Readonly<{ environmentId: string; context: ActionExecutorContext }>): Promise<Parameters<typeof requirePromotionSource>[0]>;
    readProjectRepository(projectSourceId: string, context: ActionExecutorContext): ReturnType<Parameters<typeof requirePromotionSource>[3]>;
}>) {
    const selected = await readPromotionSelectionForHost(request, host);
    const { destination, link } = selected;
    const { environment } = destination;
    const promotion = link.source.kind === 'plugin' ? undefined : prepareStoredPromotionForHost(selected);
    if (promotion && destination.content.secretAnchor) await requirePromotionSource(
        await host.readSourceContent({ environmentId: selected.sourceEnvironment.id, context: request.context }), promotion.sourceReceipt.content, destination,
        () => host.readProjectRepository(environment.projectSourceId, request.context));
    let content: DeploymentContentV1;
    if (promotion) content = createStoredPromotionReceiptContentForHost(promotion, DEFAULT_OWN_SERVER_DEPLOYMENT_ON_FAILURE);
    else {
        const { failure: _previousFailure, ...retained } = z.object(DeploymentPlatformContentV1Schema.shape).parse(selected.sourceReceipt.content);
        content = DeploymentPlatformContentV1Schema.parse({ ...retained, machineResults: [], steps: [],
            platform: { ...DeploymentTargetLinkProviderProjectionV1Schema.parse(selected.target.content), targetLinkRevision: link.revision,
                // The source deployment is carried separately as priorDeployment.
                // A new promotion has no native effect to resume yet.
                observation: { v: 1, state: 'queued', observedAtMs: Date.now() } } });
    }
    const candidate = await host.createCandidate(destination, content, link.contentArtifactId);
    return { promotion, environment: destination, sourceReceipt: selected.sourceReceipt, input: buildDeploymentPromoteInputV1(request.input, {
        requestKey: request.input.requestKey ?? randomUUID(), expectedRevision: environment.revision,
        targetLinkId: link.id, expectedTargetLinkRevision: link.revision, candidate,
        // The existing review owner publishes a replacement before approval when Compose changes.
        destinationContent: { contentArtifactId: environment.contentArtifactId,
            contentHeaderVersion: environment.contentHeaderVersion, contentBodyVersion: environment.contentBodyVersion },
    }) };
}
