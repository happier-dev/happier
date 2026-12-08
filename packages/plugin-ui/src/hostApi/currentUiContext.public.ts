import { useLayoutEffect } from 'react';
import type { PluginUiContextEnrichmentV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

/** Publishes a mounted surface's context and retires it when the surface unmounts. */
export function usePublishCurrentUiContext(
  hostApi: Pick<PluginUiHostApi, 'publishCurrentUiContext'> | undefined,
  enrichment: PluginUiContextEnrichmentV1 | null,
): void {
  useLayoutEffect(() => {
    hostApi?.publishCurrentUiContext(enrichment);
  }, [hostApi, enrichment]);
  useLayoutEffect(() => () => hostApi?.publishCurrentUiContext(null), [hostApi]);
}
