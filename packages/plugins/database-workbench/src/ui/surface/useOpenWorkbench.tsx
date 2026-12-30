import * as React from 'react';
import type { DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { CatalogueReadFailure } from './CatalogueReadFailure.js';
import { openWorkbenchCatalogue, openWorkbenchPage } from './openWorkbenchPage.js';

/** Open a database or the Databases page. A refusal stays at the launching surface with its retry. */
export function useOpenWorkbench(hostApi: Pick<PluginUiHostApi, 'openSurface'>) {
  const [failed, setFailed] = React.useState<Readonly<{ error: unknown; descriptor: DatabaseDescriptorV1 | undefined }>>();
  const open = React.useCallback((descriptor?: DatabaseDescriptorV1) => {
    setFailed(undefined);
    const opening = descriptor ? openWorkbenchPage(hostApi, descriptor) : openWorkbenchCatalogue(hostApi);
    opening.catch((error: unknown) => setFailed({ error, descriptor }));
  }, [hostApi]);
  return { open, failure: failed ? <CatalogueReadFailure error={failed.error} refresh={() => open(failed.descriptor)} /> : null };
}
