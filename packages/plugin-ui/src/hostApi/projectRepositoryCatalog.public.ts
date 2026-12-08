import { useEffect } from 'react';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { usePluginSurfaceActivity } from './context.js';

/** Observe changes to a catalog of manifests in immediate subdirectories of the mounted Project repository. */
export function useProjectRepositoryCatalogChanges(
  directory: string,
  manifest: string,
  onChange: () => void,
): void {
  const subscribe = useOptionalPluginUiPresentationHost()?.subscribeProjectRepositoryCatalog;
  const { active } = usePluginSurfaceActivity();
  useEffect(() => {
    if (active) return subscribe?.({ directory, manifest }, onChange);
  }, [active, directory, manifest, onChange, subscribe]);
}
