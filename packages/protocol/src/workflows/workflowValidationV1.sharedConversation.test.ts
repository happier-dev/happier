import { describe, expect, it } from 'vitest';
import { parseWorkflowDocumentIngressV1 } from './workflowDocumentV1.js';
import { validateWorkflowDefinition } from './workflowValidationV1.js';

const agent = (id: string) => ({ agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${id}`, localId: id } } });
const step = (id: string, execution?: object, extra: object = {}) => ({ kind: 'step', id, document: { text: id }, ...(execution ? { execution } : {}), ...extra });
const claude = (id: string, extra?: object) => step(id, agent('claude'), extra);
const codex = (id: string, extra?: object) => step(id, agent('codex'), extra);
const shared = { conversation: { kind: 'shared_run' } };
const maybe = { onlyWhen: { kind: 'exists', value: { kind: 'input', name: 'go' } } };
const named = (blocks: readonly object[], extra: object = {}) => {
  const checked = validateWorkflowDefinition({ version: 1, inputs: [{ name: 'go', valueType: 'string', required: false }], blocks, ...extra }, { forStart: true });
  expect(checked.issues.filter(issue => !issue.path.endsWith('/execution/agentTarget'))).toEqual([]);
  return checked.issues.map(issue => issue.blockId);
};

describe('steps that share a conversation with different Agents', () => {
  it('stays readable and savable, and only Start names the step', () => {
    const definition = { version: 1, blocks: [claude('plan'), codex('review')] };
    expect(validateWorkflowDefinition(definition)).toMatchObject({ valid: true, issues: [] });
    expect(parseWorkflowDocumentIngressV1({ kind: 'happier.workflow', version: 1, definition })).toMatchObject({ ok: true });
    expect(validateWorkflowDefinition(definition, { forStart: true })).toMatchObject({ valid: false, issues: [
      { code: 'conversation_workspace_mismatch', blockId: 'review', path: '/blocks/1/execution/agentTarget', severity: 'error' }] });
  });

  it.each<[string, readonly object[], object?]>([
    ['the same Agent', [claude('a'), claude('b')]],
    ['separate conversations', [claude('a'), codex('b')], { defaults: { conversation: { kind: 'fresh' } } }],
    ['one separate conversation', [claude('a'), step('b', { ...agent('codex'), conversation: { kind: 'fresh' } })]],
    ['a step without an Agent of its own', [step('a'), step('b')], { defaults: agent('claude') }],
    ['a Role', [claude('a'), step('b', { roleId: 'reviewer' })], { roles: [{ roleId: 'reviewer' }] }],
    ['a Preset', [claude('a'), step('b', { ...agent('codex'), profileId: 'preset' })]],
    ['a session beside a background run', [step('a', { ...agent('claude'), executionTarget: { kind: 'session' } }),
      step('b', { ...agent('codex'), executionTarget: { kind: 'detached_run' } })]],
    ['parallel branches', [{ kind: 'parallel', id: 'p', failurePolicy: 'fail_stop', branches: [{ id: 'x', blocks: [claude('a')] }, { id: 'y', blocks: [codex('b')] }] }]],
    ['parallel steps that both join the Run conversation', [{ kind: 'parallel', id: 'p', failurePolicy: 'fail_stop', branches: [
      { id: 'x', blocks: [step('a', { ...agent('claude'), ...shared })] }, { id: 'y', blocks: [step('b', { ...agent('codex'), ...shared })] }] }]],
    ['either side of a condition', [{ kind: 'if', id: 'i', when: maybe.onlyWhen, then: [claude('a')], otherwise: [codex('b')] }]],
    ['a fallback Agent', [claude('a', { onFailure: { then: 'continue', steps: [codex('b')] } })]],
    ['a step after one that may fail', [claude('a', { onFailure: { then: 'continue' } }), codex('b')]],
    ['a step after one that may be skipped', [claude('a', maybe), codex('b')]],
    ['a run failure handler', [claude('a')], { onRunFailure: [codex('b')] }],
    ['steps behind an early finish', [claude('a'), { kind: 'finish', id: 'f', outcome: 'no_work' }, codex('b')]],
  ])('does not name %s', (_case, blocks, extra) => expect(named(blocks, extra)).toEqual([]));

  it.each<[string, readonly object[], object?]>([
    ['a default Agent', [step('a'), codex('b')], { defaults: agent('claude') }],
    ['a step that itself may be skipped', [claude('a'), codex('b', maybe)]],
    ['a nested group', [claude('a'), { kind: 'group', id: 'g', body: [codex('b')] }]],
    ['a later step of one branch', [{ kind: 'parallel', id: 'p', failurePolicy: 'fail_stop', branches: [{ id: 'x', blocks: [claude('a'), codex('b')] }, { id: 'y', blocks: [claude('c')] }] }]],
    ['a branch step that joins the Run conversation', [claude('a'), { kind: 'parallel', id: 'p', failurePolicy: 'fail_stop', branches: [
      { id: 'x', blocks: [step('b', { ...agent('codex'), ...shared })] }, { id: 'y', blocks: [codex('c')] }] }]],
    ['a repeated step', [claude('a'), { kind: 'loop', id: 'l', body: [codex('b')],
      repetition: { kind: 'count', count: { kind: 'literal', value: 2 } } }]],
  ])('names the step in %s', (_case, blocks, extra) => expect(named(blocks, extra)).toEqual(['b']));
});
