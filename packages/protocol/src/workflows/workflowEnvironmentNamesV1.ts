import { loadActionSpecsModuleFromNodeSync, readLoadedActionSpecLookup } from '../actions/lazyActionSpecValue.js';
import { readActionInputLocalKinds } from '../actions/schemaInputHints.js';
import { normalizeSessionTargetV1 } from '../actions/sessionTargetV1.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { hasFixedWorkflowActionTextV1, mapWorkflowActionJsonTextLiteralsV1, readWorkflowActionFieldTextEncodingV1 } from './workflowActionTextV1.js';
import { workflowBlockReferenceLabel } from './workflowStepLabel.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowActionFieldBindingV1, type WorkflowActionValueReferenceV1, type WorkflowDefinitionV1 } from './workflowV1.js';

type ActionSpecLookup = typeof import('../actions/actionSpecs.js').findActionSpec;

/**
 * Portable Workflow projection may start from a cold Registry reader. Load the
 * catalogue when the projection needs an Action schema, after imports settle.
 */
function resolveActionSpecLookupSync(): ActionSpecLookup {
  const loaded = readLoadedActionSpecLookup();
  if (loaded) return loaded;

  type LookupModule = Readonly<{ findActionSpec: ActionSpecLookup }>;
  const fromNode = loadActionSpecsModuleFromNodeSync<LookupModule>();
  if (fromNode) return fromNode.findActionSpec;
  if (typeof require === "function") {
    // The literal module reference lets Metro resolve it without eager evaluation.
    return (require('../actions/actionSpecs.js') as LookupModule).findActionSpec;
  }
  throw new Error('ActionSpec catalog cannot be loaded for portable Workflow projection');
}

function isContextualSessionTarget(value: JsonValue): boolean {
  try {
    const target = normalizeSessionTargetV1(value);
    return typeof target !== 'string' && !('addresses' in target) && !('discussionId' in target)
      && !('filter' in target) && target.of === undefined;
  } catch {
    return false;
  }
}

/** Keep recipient references and portable siblings. An omitted local field is left for its recipient to bind. */
export function projectWorkflowActionLocalInputsV1(
  actionId: string,
  input: Readonly<Record<string, WorkflowActionFieldBindingV1>>,
  serializeForPublication = false,
): Record<string, WorkflowActionFieldBindingV1> | undefined {
  if (Object.keys(input).length === 0) return undefined;
  const local = readActionInputLocalKinds(resolveActionSpecLookupSync()(actionId));
  function projectJson(value: JsonValue, path: readonly string[], isReference: (value: JsonValue) => boolean): JsonValue | undefined {
    if (isReference(value)) return value;
    const kind = local.read(path);
    if (kind) return kind === 'session' && local.isSessionTarget(path) && isContextualSessionTarget(value) ? value : undefined;
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      const items = value.map((item, index) => projectJson(item, [...path, String(index)], isReference));
      if (!items.every(item => item !== undefined)) return undefined;
      return items.every((item, index) => item === value[index]) ? value : items;
    }
    let changed = false;
    const entries = Object.entries(value).flatMap(([key, child]) => {
      const projected = projectJson(child, [...path, key], isReference);
      changed ||= projected !== child;
      return projected === undefined ? [] : [[key, projected] as const];
    });
    return changed ? Object.fromEntries(entries) : value;
  }
  function projectReference(binding: WorkflowActionValueReferenceV1, path: readonly string[]): WorkflowActionValueReferenceV1 | undefined {
    if (binding.kind !== 'literal') return binding;
    const value = projectJson(binding.value, path, () => false);
    if (value === undefined) return undefined;
    return value === binding.value ? binding : { ...binding, value };
  }
  function projectBinding(binding: WorkflowActionFieldBindingV1, path: readonly string[]): WorkflowActionFieldBindingV1 | undefined {
    if (binding.kind === 'list') {
      const items = binding.items.map((item, index) => projectReference(item, [...path, String(index)]));
      // Removing an item from an explicitly selected local list could change which targets are affected.
      if (!items.every(item => item !== undefined)) return undefined;
      return items.every((item, index) => item === binding.items[index]) ? binding : { ...binding, items };
    }
    if (binding.kind === 'object') {
      if (local.read(path) && Object.values(binding.fields).some(field => field.kind === 'literal')) return undefined;
      let changed = false;
      const entries = Object.entries(binding.fields).flatMap(([key, item]) => {
        const projected = projectReference(item, [...path, key]);
        changed ||= projected !== item;
        return projected === undefined ? [] : [[key, projected] as const];
      });
      return changed ? { ...binding, fields: Object.fromEntries(entries) } : binding;
    }
    if (binding.kind !== 'text') return projectReference(binding, path);
    if (local.read(path)) return hasFixedWorkflowActionTextV1(binding) ? undefined : binding;
    return readWorkflowActionFieldTextEncodingV1(local.schema, path.join('.')) === 'json'
      ? mapWorkflowActionJsonTextLiteralsV1(binding, (value, isReference) => projectJson(value, path, isReference), serializeForPublication)
      : binding;
  }
  let changed = false;
  const entries = Object.entries(input).flatMap(([key, binding]) => {
    const projected = projectBinding(binding, key.split('.'));
    changed ||= projected !== binding;
    return projected === undefined ? [] : [[key, projected] as const];
  });
  return changed ? Object.fromEntries(entries) : undefined;
}

/** Names only, in authored step order, for the person about to share the live Workflow. */
export function readWorkflowPublicationDisclosureV1(definition: WorkflowDefinitionV1) {
  const names = new Set(Object.keys(definition.defaults.environmentVariables ?? {}));
  const fixedValueSteps: string[] = [];
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
    if ('execution' in block && block.execution && 'environmentVariables' in block.execution) {
      for (const name of Object.keys(block.execution.environmentVariables ?? {})) names.add(name);
    }
    if (block.kind === 'action' && projectWorkflowActionLocalInputsV1(block.actionId, block.input) !== undefined) {
      fixedValueSteps.push(workflowBlockReferenceLabel(block));
    }
  }
  return { environmentNames: [...names], fixedValueSteps };
}
