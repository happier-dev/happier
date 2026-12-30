import { decodePlainArtifactStoredContent } from '../storage/artifactStoredContent.js';
import { DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, encodeArtifactKindV1 } from './artifactKindV1.js';

export { DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from './artifactKindV1.js';

/** Private deployment content kinds shared by Artifact privacy and deployment readers. */
export const SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_KIND_V1 = 'source-telemetry-collector-pins.v1';
export const DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 = 'deployment-receipt.v1';
export const PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_KIND_V1 = 'project-deployment-defaults.v1';
export const DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 = 'deployment-version.v1';
const deploymentArtifactKinds = new Set<string>([
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
    DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1,
    DEPLOYMENT_VERSION_ARTIFACT_KIND_V1,
    PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_KIND_V1,
]);

export function isDeploymentArtifactKindV1(kind: string): boolean {
    return deploymentArtifactKinds.has(kind);
}

const hostedDeploymentArtifactKinds = new Set<string>([
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
]);

/** Deployment Artifact kinds Home may author in plain mode on an encrypted Account. */
export function isHostedDeploymentArtifactKindV1(kind: unknown): boolean {
    return typeof kind === 'string' && hostedDeploymentArtifactKinds.has(kind);
}

export function readPlainDeploymentArtifactHeaderKindV1(header: string): unknown {
    const decoded = decodePlainArtifactStoredContent(header);
    return decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? Reflect.get(decoded, 'kind') : undefined;
}

export const DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 = encodeArtifactKindV1({ kind: 'other', kindHint: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 });
export const SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_STORED_KIND_V1 = encodeArtifactKindV1({ kind: 'other', kindHint: SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_KIND_V1 });
export const DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 = encodeArtifactKindV1({ kind: 'other', kindHint: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 });
export const DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1 = encodeArtifactKindV1({ kind: 'other', kindHint: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 });
export const DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1 = encodeArtifactKindV1({ kind: 'other', kindHint: DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1 });
export const PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1 = encodeArtifactKindV1({ kind: 'other', kindHint: PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_KIND_V1 });

export const DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1 = encodeArtifactKindV1({ kind: 'other', kindHint: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 });
