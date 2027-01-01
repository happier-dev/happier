import { readLoadedActionSpecLookup } from '../actions/lazyActionSpecValue.js';
import type { WorkflowActionSpecLookup } from './workflowActionSpecLookup.js';

/**
 * Hosted-web plugin bundles run as browser ESM where CJS `require` does not exist.
 * Omitting the Metro CJS fallback keeps the host ActionSpec catalog out of hosted UI artifacts.
 */
export function resolveWorkflowActionSpecLookupSync(): WorkflowActionSpecLookup {
  const loaded = readLoadedActionSpecLookup();
  if (loaded) return loaded;
  throw new Error('ActionSpec catalog cannot be loaded for portable Workflow projection');
}
