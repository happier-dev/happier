import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

import { resolveArtifactReadOnlyViewer } from './artifactReadOnlyViewer';

/** Whether an opened page draws from the saved file itself, by its kind's viewer or its file type. */
export function artifactPreviewNeedsBytes(artifact: DecryptedArtifact): boolean {
    const { body } = artifact;
    return body !== null && typeof body === 'object'
        && (resolveArtifactReadOnlyViewer((artifact.rawHeader ?? artifact.header)?.kind) !== undefined
            || resolveFileViewerKind({ path: artifact.title ?? '', mimeType: body.mime }).previewable);
}
