import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '../artifacts/deploymentArtifactKindsV1.js';
import { DeploymentTargetLinkProviderContentV1Schema } from '../plugins/contributions/deploymentTargetRolesV1.js';
import { DeploymentTargetLinkMetadataV1Schema } from './deploymentTargetLinkHeaderV1.js';
import { deploymentStoredContentV1Schema } from './deploymentStoredContentV1.js';
import { DeploymentIdentifierV1Schema as id } from './deploymentIdentifiersV1.js';
import { DeploymentTelemetryInstallationPinV1Schema } from './deploymentTelemetryV1.js';
import { readDeploymentArtifactHeaderV1, readDeploymentArtifactContentV1, type RetainedDeploymentArtifactContentReferenceV1,
    type DeploymentArtifactDocumentV1, type DeploymentArtifactReadResultV1 } from './deploymentArtifactContentReferenceV1.js';

/** Target-host capture only; Machine and installation identity stay on link membership. */
export const DeploymentNativeComposeOriginV1Schema = z.strictObject({
    projectName: z.string().check(z.minLength(1)),
    dockerEndpoint: z.string().check(z.minLength(1)),
    workingDirectory: z.string().check(z.minLength(1)),
    capture: z.optional(z.strictObject({ installationId: id,
    })),
});
export type DeploymentNativeComposeOriginV1 = z.infer<typeof DeploymentNativeComposeOriginV1Schema>;
export const DeploymentOwnServerTargetLinkContentV1Schema = z.strictObject({
    nativeOrigin: z.optional(DeploymentNativeComposeOriginV1Schema),
});
export type DeploymentOwnServerTargetLinkContentV1 = z.infer<typeof DeploymentOwnServerTargetLinkContentV1Schema>;
export const DeploymentTargetLinkContentV1Schema = z.extend(DeploymentOwnServerTargetLinkContentV1Schema,
    z.partial(DeploymentTargetLinkProviderContentV1Schema).shape,
).check(z.refine(content => content.credentialPrincipal === undefined && content.providerEnvironment === undefined
    && content.repositoryAccess === undefined || content.credentialPrincipal !== undefined
        && content.providerEnvironment !== undefined && content.providerIdentity !== undefined,
{ message: 'Operational platform links require the complete recorded principal, identity and native scope.' }));
export type DeploymentTargetLinkContentV1 = z.infer<typeof DeploymentTargetLinkContentV1Schema>;

export function readDeploymentTargetLinkArtifactV1(reference: RetainedDeploymentArtifactContentReferenceV1, artifact: DeploymentArtifactDocumentV1 | null): DeploymentArtifactReadResultV1<z.infer<typeof DeploymentTargetLinkContentV1Schema>> {
    return readDeploymentArtifactContentV1(reference, artifact, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DeploymentTargetLinkContentV1Schema);
}

/** Private header extension. Older clients still open the same strict Link body. */
export const DeploymentRuntimeLinkCollectorPinV1Schema = lazyZodSchema(() => z.strictObject({
    environmentId: id,
    collector: DeploymentTelemetryInstallationPinV1Schema,
}));
export type DeploymentRuntimeLinkCollectorPinV1 = z.infer<typeof DeploymentRuntimeLinkCollectorPinV1Schema>;

export function readDeploymentRuntimeLinkCollectorPinV1(reference: RetainedDeploymentArtifactContentReferenceV1,
    artifact: DeploymentArtifactDocumentV1, environmentId: string): DeploymentRuntimeLinkCollectorPinV1['collector'] | undefined {
    if (!readDeploymentArtifactHeaderV1(reference, artifact, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1).ok) return undefined;
    const pin = DeploymentRuntimeLinkCollectorPinV1Schema.safeParse(artifact.header.telemetryCollectorPin);
    return pin.success && pin.data.environmentId === environmentId ? pin.data.collector : undefined;
}

export const DeploymentTargetLinkStoredContentV1Schema = lazyZodSchema(() => deploymentStoredContentV1Schema(DeploymentTargetLinkContentV1Schema));
export type DeploymentTargetLinkStoredContentV1 = z.infer<typeof DeploymentTargetLinkStoredContentV1Schema>;
export const DeploymentTargetLinkV1Schema = lazyZodSchema(() => z.extend(DeploymentTargetLinkMetadataV1Schema, {
    content: DeploymentTargetLinkStoredContentV1Schema,
}));
export type DeploymentTargetLinkV1 = z.infer<typeof DeploymentTargetLinkV1Schema>;
