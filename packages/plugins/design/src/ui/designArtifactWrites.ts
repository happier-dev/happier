import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { HostedWebArtifactBinaryClient } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import type { DesignParameterMedia } from '../artifacts/designParameters.js';
import { designWorkDocument, type DesignWorkCreation } from '../artifacts/designWorkCreation.js';

export function createHostedDesignWork(
    binary: Pick<HostedWebArtifactBinaryClient, 'withStagedUpload'>,
    executeAction: (id: 'artifact.create', input: JsonValue, options: { signal: AbortSignal }) => Promise<unknown>,
    input: DesignWorkCreation & { media?: DesignParameterMedia },
    signal: AbortSignal,
): Promise<unknown> {
    const { header, snapshot } = designWorkDocument(input);
    if (!input.media) return executeAction('artifact.create', { header, body: snapshot }, { signal });
    const bytes = encodeDesignPackageV1({ snapshot, assets: [...input.media.assets.values()], fontFaces: input.media.fontFaces });
    const artifactId = globalThis.crypto.randomUUID();
    return binary.withStagedUpload({ artifactId, mime: DESIGN_PACKAGE_MIME_V1, bytes },
        uploadHandle => executeAction('artifact.create', { artifactId, header, uploadHandle }, { signal }), { signal });
}
