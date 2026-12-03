import type { DeploymentTelemetryAssignmentsV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { readDeploymentDomainArtifactV1, readDeploymentDomainHostnameV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import type { DeploymentArtifactDocumentV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';

type Assignment = DeploymentTelemetryAssignmentsV1['assignments'][number];
type OpenedArtifact = Omit<DeploymentArtifactDocumentV1, 'body'> & { body: unknown };
export type ReadCollectorDomainArtifacts = (artifactIds: readonly string[], signal: AbortSignal) =>
    Promise<readonly PromiseSettledResult<OpenedArtifact | null>[]>;

/** Resolve the assigned E2EE Domain heads with the collector Account's ordinary Artifact reader. */
export async function openCollectorAssignmentOrigins(assignments: readonly Assignment[], signal: AbortSignal,
    readArtifacts?: ReadCollectorDomainArtifacts): Promise<Assignment[]> {
    const artifactIds = [...new Set(assignments.flatMap(assignment =>
        assignment.eventsOriginDomains?.map(ref => ref.contentArtifactId) ?? []))];
    if (!artifactIds.length) return [...assignments];
    const opened = new Map<string, DeploymentArtifactDocumentV1>();
    if (readArtifacts) {
        for (const result of await readArtifacts(artifactIds, signal)) {
            if (result.status !== 'fulfilled' || !result.value || typeof result.value.body !== 'string') continue;
            const artifact = { ...result.value, body: result.value.body };
            opened.set(artifact.artifactId, artifact);
        }
    }
    signal.throwIfAborted();
    return assignments.map(({ eventsOriginDomains, ...assignment }) => {
        if (!eventsOriginDomains) return assignment;
        const origins = new Set(assignment.eventsAllowedOrigins);
        for (const reference of eventsOriginDomains) {
            const domain = readDeploymentDomainArtifactV1(reference, opened.get(reference.contentArtifactId) ?? null);
            const hostname = domain.ok ? readDeploymentDomainHostnameV1(domain.content.hostname) : null;
            if (hostname) origins.add(`https://${hostname}`);
        }
        return { ...assignment, eventsAllowedOrigins: [...origins].sort() };
    });
}
