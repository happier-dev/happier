import type { PluginUiDestinationRuntimeFormFactorV1, PluginUiPlatformV1 } from '@happier-dev/protocol/plugins/ui';

import { OFFICE_ACTION_REFS } from '@happier-dev/plugins-document-previews/office-action-contract';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';

import { createArtifactOpenableContentBinding, deriveWorkspaceFileOpenableContentKind } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { resolveWorkspaceFileViewer, resolveWorkspaceFileViewerCandidates } from '@/components/workspaces/files/details/workspaceFileDetails/resolveWorkspaceFileViewer';
import type { PluginUiPolicyEvaluationContext } from '@/sync/domains/plugins/ui/policy';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { ArtifactFilePosition } from './artifactDetailsTab';
import { readArtifactWordReviewMarker, resolveArtifactWordReviewBinding } from './artifactWordReviewBinding';

/** App-targeted file viewers opt in to kept files; workspace targets keep their existing launch inputs. */
export function resolveArtifactFileViewer(input: Parameters<typeof createArtifactOpenableContentBinding>[0] & Readonly<{
    mime: string;
    scope: ServerAccountScope;
    writableRevision?: ArtifactRevisionV1;
    officeWordReview?: unknown;
    previousPictureMayRemain?: true;
    filePosition?: ArtifactFilePosition;
    projection: PluginUiProjectionModel;
    platform: PluginUiPlatformV1;
    formFactor: PluginUiDestinationRuntimeFormFactorV1;
    policyContext?: PluginUiPolicyEvaluationContext;
}>) {
    const { name, mime, projection, platform, formFactor, policyContext } = input;
    const metadata = deriveWorkspaceFileOpenableContentKind(name, undefined, true, mime);
    const availablePluginViewers = resolveWorkspaceFileViewerCandidates({
        projection, platform, formFactor, policyContext, targetKind: 'app',
    });
    const selected = resolveWorkspaceFileViewer({ targetKind: 'app', metadata, availablePluginViewers });
    if (selected.kind !== 'plugin') return null;

    const placement = selected.candidate.candidate.placement;
    const office = placement.pluginId === OFFICE_ACTION_REFS.inspect.pluginId && placement.renderer.kind === 'hostedWeb';
    const keptWord = office && placement.descriptorId === 'docx-app-file';
    const keptFormat = !office ? undefined : placement.descriptorId === 'pptx-app-file' ? 'pptx'
        : placement.descriptorId === 'xlsx-app-file' ? 'xlsx' : undefined;
    const marker = keptWord ? readArtifactWordReviewMarker(input.officeWordReview, input) : null;

    // A place is read only by the plugin that wrote it.
    const position = input.filePosition?.pluginId === placement.pluginId ? { fileViewerPosition: input.filePosition.position } : undefined;

    return {
        placement,
        keptWord,
        launch: keptWord ? { name, ...(input.writableRevision ? { writable: true } : {}), ...position }
            : keptFormat ? { format: keptFormat, writable: input.writableRevision !== undefined,
            ...(input.previousPictureMayRemain ? { previousPictureMayRemain: input.previousPictureMayRemain } : {}), ...position } : position,
        prepare: marker ? (current: ReturnType<typeof createArtifactOpenableContentBinding>, signal: AbortSignal) =>
            resolveArtifactWordReviewBinding({ ...input, signal, marker, writable: input.writableRevision !== undefined }, current) : undefined,
        source: { kind: 'artifact' as const, artifactId: input.artifactId, revision: String(input.bodyVersion) },
        bind: (signal: AbortSignal) => createArtifactOpenableContentBinding({
            ...input, signal,
            save: input.writableRevision ? { revision: input.writableRevision, account: input.scope } : undefined,
        }),
    };
}
