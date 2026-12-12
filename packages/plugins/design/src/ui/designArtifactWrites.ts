import { isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionOutputSchemasV1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import type { HostedWebArtifactBinaryClient } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import type { DesignParameterMedia } from '../artifacts/designParameters.js';
import type { DesignSystemV1 } from '../artifacts/designSystemV1.js';
import { designWorkDocument, type DesignWorkCreation } from '../artifacts/designWorkCreation.js';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import type { DesignArtifactExecute } from './designArtifactReads.js';

export async function duplicateDesignArtifact(
    execute: DesignArtifactExecute,
    input: Readonly<{
        ref: Readonly<{ serverId: string; artifactId: string }>;
        title: string;
        revision?: ArtifactRevisionV1;
        destination?: 'personal';
    }>,
    options: Readonly<{ signal: AbortSignal }>,
): Promise<Readonly<{ kind: 'approval' }> | Readonly<{ kind: 'copied'; artifactId: string }>> {
    const result = await execute(DESIGN_ACTION_IDS.duplicate, input, options);
    if (isPluginActionApprovalRequestCreated(result)) return { kind: 'approval' };
    if (!isRecord(result) || typeof result.artifactId !== 'string' || !result.artifactId) {
        throw new Error('The copy could not be opened.');
    }
    return { kind: 'copied', artifactId: result.artifactId };
}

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

export async function createDesignSystemArtifact(
    executeAction: DesignArtifactExecute,
    title: string,
    system: DesignSystemV1,
    signal: AbortSignal,
) {
    const result = await executeAction('artifact.create', {
        header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title },
        body: JSON.stringify(system),
    }, { signal });
    if (isPluginActionApprovalRequestCreated(result)) {
        throw new Error('Approve the request to finish saving the design system.');
    }
    const created = ArtifactActionOutputSchemasV1['artifact.create'].safeParse(result);
    if (!created.success) throw new Error('The design system could not be saved.');
    return created.data;
}
