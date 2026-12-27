import { DeploymentDomainProviderCaptureV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';

export function readProviderCapture(row: Readonly<{ capturedPlacements: unknown }>) {
    if (!row.capturedPlacements || typeof row.capturedPlacements !== 'object' || Array.isArray(row.capturedPlacements)) return null;
    const parsed = DeploymentDomainProviderCaptureV1Schema.safeParse(row.capturedPlacements);
    return parsed.success ? parsed.data : null;
}
