import { decodeBase64, encodeBase64 } from 'privacy-kit';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import {
    DeploymentArtifactContentReferenceV1Schema,
    type DeploymentArtifactContentReferenceV1,
} from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { decryptString, encryptString } from '@/modules/encrypt';

function artifactReadPath(binding: ExternalActionExecutionAuthorizationBindingV1, artifactId: string): string[] {
    return ['deployments', 'preview-artifact-read', 'v1', JSON.stringify([
        binding.serverIdentityId, binding.accountId, binding.installationId, binding.actionId,
        binding.requestId, binding.requestEnvelopeDigest, artifactId,
    ])];
}

/** Retain the list owner's exact selection for the Artifact route under the same signed root. */
export function sealDeploymentPreviewArtifactRead(binding: ExternalActionExecutionAuthorizationBindingV1,
    content: DeploymentArtifactContentReferenceV1) {
    const artifactId = content.contentArtifactId;
    const admitted = { contentArtifactId: artifactId, contentHeaderVersion: content.contentHeaderVersion,
        contentBodyVersion: content.contentBodyVersion };
    return { artifactId, admission: encodeBase64(encryptString(artifactReadPath(binding, artifactId), JSON.stringify(admitted))) };
}

export function openDeploymentPreviewArtifactRead(binding: ExternalActionExecutionAuthorizationBindingV1,
    artifactId: string, admission: string): DeploymentArtifactContentReferenceV1 | null {
    try {
        const content = DeploymentArtifactContentReferenceV1Schema.parse(JSON.parse(
            decryptString(artifactReadPath(binding, artifactId), decodeBase64(admission))));
        return content.contentArtifactId === artifactId ? content : null;
    } catch { return null; }
}
