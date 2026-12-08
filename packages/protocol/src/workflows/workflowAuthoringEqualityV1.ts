import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import type { PluginJsonSchemaV2 } from '../plugins/contributions/jsonSchema.js';
import { walkWorkflowBlocks } from './workflowDefinitionEditV1.js';
import type { WorkflowBlock, WorkflowDefinitionV1 } from './workflowV1.js';

function sameOwnKeyOrder(
  left: Readonly<Record<string, unknown>> | undefined,
  right: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return Object.keys(left ?? {}).length === Object.keys(right ?? {}).length;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let i = 0; i < leftKeys.length; i += 1) {
    if (leftKeys[i] !== rightKeys[i]) return false;
  }
  return true;
}

/** Schema values are already semantically equal; only declared field order remains. */
function schemaPropertyOrdersEqual(left: PluginJsonSchemaV2, right: PluginJsonSchemaV2): boolean {
  if (left === right) return true;
  const pending: Array<readonly [PluginJsonSchemaV2, PluginJsonSchemaV2]> = [[left, right]];
  while (pending.length > 0) {
    const [before, after] = pending.pop()!;
    if (before === after) continue;
    if (!sameOwnKeyOrder(before.properties, after.properties)) return false;
    for (const key of ['properties', '$defs', 'definitions'] as const) {
      const group = before[key];
      if (!group) continue;
      const counterpartGroup = after[key]!;
      for (const name of Object.keys(group)) pending.push([group[name]!, counterpartGroup[name]!]);
    }
    for (const key of ['items', 'additionalItems', 'additionalProperties', 'propertyNames', 'not'] as const) {
      const child = before[key];
      const counterpart = after[key];
      if (typeof child === 'object' && typeof counterpart === 'object'
        && !Array.isArray(child) && !Array.isArray(counterpart)) pending.push([child, counterpart]);
    }
    const items = before.items;
    const counterparts = after.items;
    if (Array.isArray(items) && Array.isArray(counterparts)) {
      items.forEach((child, index) => pending.push([child, counterparts[index]!]));
    }
    for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
      before[key]?.forEach((child, index) => pending.push([child, after[key]![index]!]));
    }
  }
  return true;
}

/** Compare presentation-bearing field order after the caller established semantic content equality. */
export function sameWorkflowResultFieldOrderV1(left: readonly WorkflowBlock[], right: readonly WorkflowBlock[]): boolean {
  if (left === right) return true;
  const before = walkWorkflowBlocks(left);
  const after = walkWorkflowBlocks(right);
  return before.every((block, index) => {
    const counterpart = after[index]!;
    if (block === counterpart) return true;
    return !('result' in block) || block.result?.kind !== 'json'
      || ('result' in counterpart && counterpart.result?.kind === 'json'
        && schemaPropertyOrdersEqual(block.result.schema, counterpart.result.schema));
  });
}

/** Saved authoring content includes visible result-field order; execution and Plan identity remain semantic. */
export function sameWorkflowDefinitionAuthoringContentV1(left: WorkflowDefinitionV1, right: WorkflowDefinitionV1): boolean {
  if (left === right) return true;
  return sameStrictJsonValue(left, right) && sameWorkflowResultFieldOrderV1(left.blocks, right.blocks);
}
