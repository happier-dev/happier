import { loadActionSpecsModuleFromNodeSync, readLoadedActionSpecLookup } from '../actions/lazyActionSpecValue.js';

export type WorkflowActionSpecLookup = typeof import('../actions/actionSpecs.js').findActionSpec;

/**
 * Portable Workflow projection may start from a cold Registry reader. Load the
 * catalogue when the projection needs an Action schema, after imports settle.
 */
export function resolveWorkflowActionSpecLookupSync(): WorkflowActionSpecLookup {
  const loaded = readLoadedActionSpecLookup();
  if (loaded) return loaded;

  type LookupModule = Readonly<{ findActionSpec: WorkflowActionSpecLookup }>;
  const fromNode = loadActionSpecsModuleFromNodeSync<LookupModule>();
  if (fromNode) return fromNode.findActionSpec;
  if (typeof require === 'function') {
    // The literal module reference lets Metro resolve it without eager evaluation.
    return (require('../actions/actionSpecs.js') as LookupModule).findActionSpec;
  }
  throw new Error('ActionSpec catalog cannot be loaded for portable Workflow projection');
}
