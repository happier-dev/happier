import { artifactReadOnlyViewerIds } from './artifactReadOnlyViewerIds.generated';

/** Use the shared declaration match before selecting an available native presentation. */
export function resolveArtifactReadOnlyViewer(kind: unknown): 'workflow' | 'design' | 'design-system' | undefined {
    if (typeof kind !== 'string') return undefined;
    const viewer = artifactReadOnlyViewerIds.get(kind);
    if (viewer === 'core/workflow') return 'workflow';
    if (viewer === 'happier.design/design-preview') return 'design';
    if (viewer === 'happier.design/design-system') return 'design-system';
}
