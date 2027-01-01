import { DESIGN_PLUGIN_ID, DESIGN_STUDIO_ID, resolveDesignStudioArtifactPath } from '@happier-dev/plugins-design/studio-paths';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';

import type { PluginSurfaceOpenRequest } from '@/components/plugins/surfaces/openPluginSurface';

export function buildDesignStudioOpenRequest(artifactId: string, input: PluginUiJsonValueV1): PluginSurfaceOpenRequest | null {
    const subPath = resolveDesignStudioArtifactPath(DESIGN_WORK_ARTIFACT_KIND_V1, artifactId);
    return subPath ? { destination: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID }, subPath, input } : null;
}
