import { createCatalogDefinedExecutionRunBackendFactory } from '@/agent/acp/catalog/createCatalogDefinedExecutionRunBackendFactory';
import type { CursorBackendOptions } from '@/backends/cursor/acp/backend';
import { cursorAcpRuntimeSessionModelAdapter } from '@/backends/cursor/acp/cursorModelConfig';

export const executionRunBackendFactory = createCatalogDefinedExecutionRunBackendFactory(
  'cursor',
  {
    ...cursorAcpRuntimeSessionModelAdapter,
    resolveCatalogBackendOptions: (_options, defaults) => ({
      ...defaults,
      trustWorkspace: true,
      lockInitialMode: true,
    } satisfies CursorBackendOptions),
  },
);
