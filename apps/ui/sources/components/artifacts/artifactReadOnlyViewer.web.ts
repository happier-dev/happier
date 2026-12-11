import type { ArtifactReadOnlyViewerV1 } from '@happier-dev/plugin-sdk/ui';

import { artifactReadOnlyViewerLoaders } from './artifactReadOnlyViewerLoaders.generated.js';

/** Resolve only for an opened artifact. Card summaries never enter the viewer graph. */
export function resolveArtifactReadOnlyViewer(kind: unknown): (() => Promise<ArtifactReadOnlyViewerV1>) | undefined {
    return typeof kind === 'string' ? artifactReadOnlyViewerLoaders.get(kind) : undefined;
}
