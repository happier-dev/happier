import type { WorkflowBlock, WorkflowDefinitionV1 } from './workflowV1.js';
import { walkWorkflowBlocks } from './workflowV1.js';
import { createWorkflowBlockId } from './workflowDefinitionEditV1.js';
import { validateWorkflowDefinition } from './workflowValidationV1.js';
import type { WorkflowDefinitionEditabilityV1 } from './workflowValidationIssueV1.js';

type DefinitionFields = Pick<WorkflowDefinitionV1, 'inputs' | 'defaults' | 'roles' | 'blocks' | 'finalOutput' | 'onRunFailure' | 'alwaysAtEnd'>;
type LegacyLocation = Readonly<{ blockId: string; path: string }>;

/** Projects authored content only. Frozen execution and portable serialization use their exact readers. */
export function prepareEditableWorkflowDefinitionV1<T extends DefinitionFields>(
  definition: T,
  intent: 'open' | 'save' = 'open',
): Readonly<{ definition: T; editability?: WorkflowDefinitionEditabilityV1 }> {
  const all = [definition.blocks, definition.onRunFailure, definition.alwaysAtEnd].flatMap(list => list ? walkWorkflowBlocks(list) : []);
  if (!all.some(block => block.runWhen !== undefined)) return { definition };

  const taken = new Set(all.flatMap(block => block.kind === 'parallel' ? [block.id, ...block.branches.map(branch => branch.id)] : [block.id]));
  let firstMove: LegacyLocation | undefined;
  let editability: WorkflowDefinitionEditabilityV1 | undefined;
  const blockLocation = (block: WorkflowBlock, path: string, index: number): LegacyLocation => ({ blockId: block.id, path: `${path}/${index}/runWhen` });
  const readOnly = (location: LegacyLocation, code: WorkflowDefinitionEditabilityV1['issue']['code'], message: string) => {
    editability = { kind: 'read_only', issue: { ...location, code, message, severity: 'error' } };
  };
  const manual = (location: LegacyLocation, message: string) => readOnly(location, 'legacy_run_when_requires_manual_migration', message);

  const migrateList = (list: readonly WorkflowBlock[], path: string): readonly WorkflowBlock[] => {
    const migrated: WorkflowBlock[] = [];
    for (let index = 0; index < list.length && !editability; index += 1) {
      const current = list[index]!;
      if (current.runWhen === 'failure') {
        manual(blockLocation(current, path, index), index === 0
          ? 'This legacy failure block has no preceding block and never runs.'
          : 'This legacy failure block follows cleanup and needs an explicit failure branch.');
        return list;
      }
      if (current.runWhen === 'always' && intent === 'open') {
        readOnly(blockLocation(current, path, index), 'legacy_run_when_requires_save',
          'Save to upgrade positional cleanup before editing these blocks.');
        return list;
      }

      const start = index;
      while (list[index + 1]?.runWhen === 'failure') index += 1;
      let block = migrateBlock(list[index]!, `${path}/${index}`);
      for (let predecessor = index - 1; predecessor >= start && !editability; predecessor -= 1) {
        const owner = migrateBlock(list[predecessor]!, `${path}/${predecessor}`);
        const location = blockLocation(list[predecessor + 1]!, path, predecessor + 1);
        if (owner.kind !== 'step' && owner.kind !== 'action' && owner.kind !== 'workflow' && owner.kind !== 'wait' && owner.kind !== 'code') {
          manual(location, 'A legacy failure block follows a structure without its own failure branch.');
          return list;
        }
        if (owner.onFailure) {
          manual(location, 'A legacy failure block and its predecessor’s failure branch need to be combined explicitly.');
          return list;
        }
        firstMove ??= location;
        block = { ...owner, onFailure: { then: 'continue', steps: [block] } };
      }

      while (!editability && list[index + 1]?.runWhen === 'always') {
        index += 1;
        const cleanup = list[index]!;
        const location = blockLocation(cleanup, path, index);
        if (intent === 'open') {
          readOnly(location, 'legacy_run_when_requires_save', 'Save to upgrade positional cleanup before editing these blocks.');
          return list;
        }
        firstMove ??= location;
        const id = createWorkflowBlockId(`${cleanup.id}-group`, taken);
        taken.add(id);
        // A nested Group for each cleanup keeps later cleanups reachable when an earlier cleanup fails.
        block = { kind: 'group', id, body: [block], always: [migrateBlock(cleanup, `${path}/${index}`)] };
      }
      migrated.push(block);
    }
    return migrated.length === list.length && migrated.every((block, index) => block === list[index]) ? list : migrated;
  };

  function migrateBlock(block: WorkflowBlock, path: string): WorkflowBlock {
    if (block.runWhen !== undefined) {
      const { runWhen: _runWhen, ...rest } = block;
      block = rest;
    }
    switch (block.kind) {
      case 'step':
      case 'action':
      case 'workflow':
      case 'wait':
      case 'code': {
        const original = block.onFailure?.steps;
        if (original === undefined) return block;
        const steps = migrateList(original, `${path}/onFailure/steps`);
        return steps === original ? block : { ...block, onFailure: { then: block.onFailure!.then, steps } };
      }
      case 'finish':
        return block;
      case 'group': {
        const body = migrateList(block.body, `${path}/body`);
        const always = block.always && migrateList(block.always, `${path}/always`);
        return body === block.body && always === block.always ? block : { ...block, body, ...(always ? { always } : {}) };
      }
      case 'parallel': {
        const branches = block.branches.map((branch, index) => {
          const blocks = migrateList(branch.blocks, `${path}/branches/${index}/blocks`);
          return blocks === branch.blocks ? branch : { ...branch, blocks };
        });
        return branches.every((branch, index) => branch === block.branches[index]) ? block : { ...block, branches };
      }
      case 'loop': {
        const body = migrateList(block.body, `${path}/body`);
        if (block.repetition.kind !== 'evaluate') return body === block.body ? block : { ...block, body };
        const evaluator = migrateBlock(block.repetition.evaluator, `${path}/repetition/evaluator`);
        if (evaluator.kind !== 'step' && evaluator.kind !== 'action') return block;
        if (body === block.body && evaluator === block.repetition.evaluator) return block;
        return { ...block, body, repetition: { ...block.repetition, evaluator } };
      }
      case 'if': {
        const then = migrateList(block.then, `${path}/then`);
        const otherwise = migrateList(block.otherwise, `${path}/otherwise`);
        return then === block.then && otherwise === block.otherwise ? block : { ...block, then, otherwise };
      }
    }
  }

  const blocks = migrateList(definition.blocks, '/blocks');
  const onRunFailure = definition.onRunFailure && migrateList(definition.onRunFailure, '/onRunFailure');
  const alwaysAtEnd = definition.alwaysAtEnd && migrateList(definition.alwaysAtEnd, '/alwaysAtEnd');
  if (editability) return { definition, editability };

  const migrated = { ...definition, blocks, ...(onRunFailure ? { onRunFailure } : {}), ...(alwaysAtEnd ? { alwaysAtEnd } : {}) };
  if (firstMove) {
    const { inputs, defaults, roles, finalOutput } = definition;
    const checked = validateWorkflowDefinition({ version: 1, inputs, defaults, roles, blocks, finalOutput, onRunFailure, alwaysAtEnd });
    const issue = checked.issues.find(entry => entry.severity === 'error');
    if (issue) {
      manual(firstMove, `The positional upgrade would invalidate ${issue.path}. ${issue.message}`);
      return { definition, editability };
    }
  }
  return { definition: migrated };
}
