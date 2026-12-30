import { describe, expect, it } from 'vitest';

import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { readWorkflowLocatorRepairTargetV1, replaceWorkflowLocatorV1 } from './workflowLocatorRepairV1.js';

const oldLocator = 'role=button[name="Save filter"]';
const newLocator = 'role=button[name="Keep filter"]';
const literal = <T>(value: T) => ({ kind: 'literal', value });
const action = (id: string, operation: string, payload: object) => ({
  kind: 'action', id, actionId: operation, input: { payload: literal(payload) },
});

describe('Workflow locator repair', () => {
  const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
    action('save', 'browser.automation.click', { locator: oldLocator, button: 'left' }),
    action('check', 'browser.automation.check', { locator: oldLocator, expected: 'Filter saved' }),
  ] });

  it('replaces only the named authored locator', () => {
    const target = readWorkflowLocatorRepairTargetV1(definition, {}, { blockId: 'save', scope: [] }, 'selector_not_found');
    expect(target?.locator).toBe(oldLocator);
    if (!target) throw new Error('Expected the named click to be eligible');
    expect(replaceWorkflowLocatorV1(target, oldLocator)).toBeNull();
    expect(replaceWorkflowLocatorV1(target, newLocator)).toMatchObject({ blocks: [
      action('save', 'browser.automation.click', { locator: newLocator, button: 'left' }),
      definition.blocks[1],
    ] });
    expect(definition.blocks[0]).toMatchObject(action('save', 'browser.automation.click', { locator: oldLocator, button: 'left' }));
  });

  it('excludes checks and unrelated failures and resolves an occurrence in the called definition', () => {
    const ref = 'repo:.happier/workflows/child.yaml';
    const root = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
      action('save', 'browser.automation.click', { locator: 'role=button[name="Save other"]' }),
      { kind: 'workflow', id: 'child', workflowRef: ref, input: {} },
    ] });
    const children = { [ref]: definition };
    const childPath = { scope: [{ kind: 'workflow' as const, blockId: 'child' }] };
    expect(readWorkflowLocatorRepairTargetV1(root, children, { ...childPath, blockId: 'save' }, 'selector_ambiguous'))
      .toMatchObject({ definitionRef: ref, locator: oldLocator });
    expect(readWorkflowLocatorRepairTargetV1(root, children, { ...childPath, blockId: 'check' }, 'selector_not_found')).toBeNull();
    expect(readWorkflowLocatorRepairTargetV1(root, children, { ...childPath, blockId: 'save' }, 'check_failed')).toBeNull();
  });
});
