import * as React from 'react';
import type { DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { CatalogueReadFailure } from './CatalogueReadFailure.js';
import { openWorkbenchPage } from './openWorkbenchPage.js';

/** Open a database from beside its row. A refusal stays there with its retry. */
export function useOpenWorkbench(hostApi: Pick<PluginUiHostApi, 'openSurface'>) {
  const [failed, setFailed] = React.useState<Readonly<{ error: unknown; descriptor: DatabaseDescriptorV1 }>>();
  const open = React.useCallback((descriptor: DatabaseDescriptorV1) => {
    setFailed(undefined);
    openWorkbenchPage(hostApi, descriptor).catch((error: unknown) => setFailed({ error, descriptor }));
  }, [hostApi]);
  return { open, failure: failed ? <CatalogueReadFailure error={failed.error} refresh={() => open(failed.descriptor)} /> : null };
}
