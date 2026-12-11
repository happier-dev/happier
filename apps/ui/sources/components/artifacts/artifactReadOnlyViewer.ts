import {
    DESIGN_PREVIEW_ARTIFACT_KIND_V1,
    DESIGN_WORK_ARTIFACT_KIND_V1,
    WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
} from '@happier-dev/protocol/artifacts/artifactKindV1';

export function resolveArtifactReadOnlyViewer(kind: unknown): 'workflow' | 'design' | undefined {
    if (kind === WORKFLOW_DEFINITION_ARTIFACT_KIND_V1) return 'workflow';
    if (kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1 || kind === DESIGN_WORK_ARTIFACT_KIND_V1) return 'design';
    return undefined;
}
