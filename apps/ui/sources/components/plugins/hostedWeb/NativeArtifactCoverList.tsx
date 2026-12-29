import type { ArtifactCoverPresenter } from '@happier-dev/plugin-ui/advanced';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export function createNativeArtifactCoverPresenter(_lifetime: ServerAccountScopeLifetime): ArtifactCoverPresenter | undefined {
    return undefined;
}
