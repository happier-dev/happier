declare module 'happier:public-artifact-viewers' {
    import type { ArtifactReadOnlyViewerV1 } from '@happier-dev/plugin-sdk/ui';

    export function loadArtifactViewer(kind: string): Promise<ArtifactReadOnlyViewerV1> | undefined;
}
