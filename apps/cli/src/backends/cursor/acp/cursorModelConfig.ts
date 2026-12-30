import type { CatalogAcpRuntimeSessionModelAdapter } from '@/backends/types';

import {
  resolveCursorSessionConfigOptionUpdate,
  resolveCursorSessionModelConfigUpdate,
} from './cursorModelConfigUpdates';

export type {
  CursorSessionConfigOptionUpdate,
  CursorSessionModelConfigUpdate,
  CursorSessionModelsFromConfigOptions,
  CursorSessionModesFromConfigOptions,
} from './cursorModelConfigTypes';
export {
  buildCursorSessionModelsFromConfigOptions,
  buildCursorSessionModesFromConfigOptions,
} from './cursorModelConfigProjection';
export {
  resolveCursorSessionConfigOptionUpdate,
  resolveCursorSessionModelConfigUpdate,
};

export const cursorAcpRuntimeSessionModelAdapter = {
  // CursorAcpBackend alone publishes the merged standard/proprietary catalog.
  deriveSessionModelsFromConfigOptions: () => null,
  resolveSessionModelConfigUpdate: resolveCursorSessionModelConfigUpdate,
  resolveSessionConfigOptionUpdate: resolveCursorSessionConfigOptionUpdate,
} satisfies CatalogAcpRuntimeSessionModelAdapter;
