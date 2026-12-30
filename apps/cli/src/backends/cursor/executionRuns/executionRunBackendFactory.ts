import { createCatalogDefinedExecutionRunBackendFactory } from '@/agent/acp/catalog/createCatalogDefinedExecutionRunBackendFactory';
import type { CursorBackendOptions } from '@/backends/cursor/acp/backend';
import { cursorAcpRuntimeSessionModelAdapter } from '@/backends/cursor/acp/cursorModelConfig';

export const executionRunBackendFactory = createCatalogDefinedExecutionRunBackendFactory(
  'cursor',
  cursorAcpRuntimeSessionModelAdapter,
  { trustWorkspace: true, lockInitialMode: true } satisfies Partial<CursorBackendOptions>,
);
