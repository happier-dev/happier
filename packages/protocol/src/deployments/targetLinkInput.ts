import { DeploymentTargetLinkInputV1Schema, type DeploymentTargetLinkInputV1,
    type DeploymentTargetLinkIntentInputV1, type DeploymentTargetLinkProviderIntentInputV1 } from './deploymentActionsV1.js';
import type { DeploymentTargetLinkProviderContentV1 } from '../plugins/contributions/deploymentTargetRolesV1.js';

/** The native Create preflight and Home's association CAS consume the same reviewed Link selection. */
export function readDeploymentTargetLinkSelectionConflictV1(
    input: Pick<DeploymentTargetLinkIntentInputV1, 'expectedRevision' | 'role' | 'replacesLinkId' | 'expectedTargetLinkRevision'>,
    current: Readonly<{ revision: number; runtimeTargetLinkId?: string | null }>,
    previous: Readonly<{ revision: number; role: string }> | null | undefined,
): 'environment_revision' | 'runtime_target_link' | 'predecessor_revision' | null {
    if (current.revision !== input.expectedRevision) return 'environment_revision';
    if (input.role === 'runtime' && input.replacesLinkId !== (current.runtimeTargetLinkId ?? undefined)) return 'runtime_target_link';
    if (input.replacesLinkId && (!previous || previous.role !== input.role
        || previous.revision !== input.expectedTargetLinkRevision)) return 'predecessor_revision';
    return null;
}

/** Link adopts an existing resource; creation provenance is authored only after the host's Create acknowledgment. */
export function normalizeDeploymentTargetLinkOriginV1<T extends Pick<DeploymentTargetLinkProviderContentV1, 'providerResourceOrigin'>>(content: T): Omit<T, 'providerResourceOrigin'> {
    const { providerResourceOrigin: _claimedOrigin, ...linked } = content;
    return linked;
}

/** All Action hosts publish private provider operands before building the storage input. */
export function buildDeploymentTargetLinkInputV1(
    input: DeploymentTargetLinkIntentInputV1 | DeploymentTargetLinkProviderIntentInputV1,
    published: Readonly<{ artifactId: string; revision: Readonly<{ headerVersion: number; bodyVersion: number }> }>,
): DeploymentTargetLinkInputV1 {
    // Provider content and its presentation title live in the published Artifact, not the storage input.
    const { provider: _provider, title: _title, ...intent } = 'provider' in input
        ? input : { ...input, provider: undefined, title: undefined };
    return DeploymentTargetLinkInputV1Schema.parse({ ...intent, contentArtifactId: published.artifactId,
        contentHeaderVersion: published.revision.headerVersion, contentBodyVersion: published.revision.bodyVersion });
}


/** The newest unlinked runtime chain head is the predecessor of a fresh runtime Link. */
export function selectUnlinkedRuntimePredecessorV1<T extends Readonly<{
    id: string; role: string; predecessorTargetLinkId?: string | null;
    deletedAtMs?: number; detachedAtMs?: number; createdAtMs: number;
}>>(links: readonly T[]): T | undefined {
    const predecessors = new Set(links.filter(link => link.role === 'runtime').map(link => link.predecessorTargetLinkId));
    return links.filter(link => link.role === 'runtime' && (link.deletedAtMs !== undefined || link.detachedAtMs !== undefined)
        && !predecessors.has(link.id)).sort((left, right) => right.createdAtMs - left.createdAtMs
            || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0))[0];
}
