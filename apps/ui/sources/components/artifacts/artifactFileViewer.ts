import type { PluginUiDestinationRuntimeFormFactorV1, PluginUiPlatformV1 } from '@happier-dev/protocol/plugins/ui';

import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';

import { createArtifactOpenableContentBinding, deriveWorkspaceFileOpenableContentKind } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { resolveWorkspaceFileViewer, resolveWorkspaceFileViewerCandidates } from '@/components/workspaces/files/details/workspaceFileDetails/resolveWorkspaceFileViewer';
import type { PluginUiPolicyEvaluationContext } from '@/sync/domains/plugins/ui/policy';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/** App-targeted file viewers opt in to kept files; workspace targets keep their existing launch inputs. */
export function resolveArtifactFileViewer(input: Parameters<typeof createArtifactOpenableContentBinding>[0] & Readonly<{
    mime: string;
    scope: ServerAccountScope;
    writableRevision?: ArtifactRevisionV1;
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

    return {
        placement: selected.candidate.candidate.placement,
        source: { kind: 'artifact' as const, artifactId: input.artifactId, revision: String(input.bodyVersion) },
        bind: (signal: AbortSignal) => createArtifactOpenableContentBinding({
            ...input, signal,
            save: input.writableRevision ? { revision: input.writableRevision, account: input.scope } : undefined,
        }),
    };
}
