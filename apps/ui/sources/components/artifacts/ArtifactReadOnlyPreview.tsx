import type { PropsWithChildren } from 'react';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

/**
 * What a read-only viewer opens: an opened Artifact, or a frozen copy held only in memory (a Store payload under
 * review). A binary body names its type; its bytes come beside it.
 */
export type ArtifactReadOnlyPreviewSource = Readonly<{
    id: string;
    title: string | null;
    headerVersion: number;
    bodyVersion?: number;
    header?: DecryptedArtifact['header'];
    rawHeader?: DecryptedArtifact['rawHeader'];
    body?: string | Readonly<{ mime: string }> | null;
}>;

export type ArtifactReadOnlyPreviewProps = PropsWithChildren<Readonly<{
    artifact: ArtifactReadOnlyPreviewSource;
    binaryBytes?: Uint8Array;
}>>;

export function ArtifactReadOnlyPreview({ children }: ArtifactReadOnlyPreviewProps) {
    return children;
}
