import { describe, expect, it } from 'vitest';

import { resolveBuiltinWorkflowDefinitionV1 } from './builtins/catalog.js';
import { morningDigest } from './builtins/morningDigest.js';
import { findWorkflowStepRefusingSessionV1 } from './workflowInputSessionV1.js';
import { resolveWorkflowContextInputsV1, resolveWorkflowRunStartInputsV1 } from './workflowStartPreparationV1.js';
import { WorkflowDefinitionV1Schema, WorkflowInputDefinitionSchema } from './workflowV1.js';

const document = { text: 'Work', references: [], attachments: [] };
const ownWorktree = { kind: 'new_worktree', source: { kind: 'original' } };
const participants = { name: 'team', valueType: 'json', multiple: true, required: true, inputType: { hostType: 'agentParticipant' } };
const define = (blocks: unknown[], extra: Record<string, unknown> = {}) => WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {},
  inputs: [participants, { name: 'lead', valueType: 'json', required: false, inputType: { hostType: 'agentParticipant' } }], blocks, ...extra });
const step = (id: string, participant: unknown, workspace?: unknown) => ({ kind: 'step', id, document, input: [], result: { kind: 'text' },
  execution: { ...(participant ? { participant } : {}), ...(workspace ? { workspace } : {}) } });
const each = (body: unknown[], items: unknown = { kind: 'input', name: 'team' }) => ({ kind: 'loop', id: `each-${JSON.stringify(items).length}`,
  repetition: { kind: 'items', items, execution: 'parallel', failurePolicy: 'collect_outcomes' }, body });

describe('which Workflow inputs may be an existing Session', () => {
  it.each([
    ['parallel-implementations', 'first', 'implement-first'], ['parallel-implementations', 'second', 'implement-second'],
    ['parallel-implementations', 'third', 'implement-third'], ['fresh-opinions', 'participants', undefined],
    ['fresh-opinions', 'synthesizer', undefined], ['debate', 'participants', undefined], ['answer-and-review', 'answerer', undefined],
  ])('reads it from the steps of %s: %s', (id, input, blockId) => {
    expect(findWorkflowStepRefusingSessionV1(resolveBuiltinWorkflowDefinitionV1(id)!.definition, input)).toBe(blockId);
  });

  it('follows a list into its repeat, a group and the Workflow\u2019s own default, and leaves other inputs alone', () => {
    const item = { kind: 'item', field: 'value' };
    const grouped = define([each([{ kind: 'group', id: 'both', body: [step('talk', item), step('build', item, ownWorktree)] }])]);
    expect(findWorkflowStepRefusingSessionV1(grouped, 'team')).toBe('build');
    expect(findWorkflowStepRefusingSessionV1(grouped, 'lead')).toBeUndefined();
    expect(findWorkflowStepRefusingSessionV1(define([each([step('talk', item, { kind: 'inherit' })])]), 'team')).toBeUndefined();
    const picked = define([each([step('build', { ...item, roster: 'team' }, ownWorktree)], { kind: 'literal', value: [] })]);
    expect(findWorkflowStepRefusingSessionV1(picked, 'team')).toBe('build');
    const byDefault = define([step('build', undefined, ownWorktree)], { defaults: { participant: { kind: 'input', name: 'lead' } } });
    expect(findWorkflowStepRefusingSessionV1(byDefault, 'lead')).toBe('build');
  });

  it('refuses the Session with the input it was chosen for and says what to choose', async () => {
    const definition = resolveBuiltinWorkflowDefinitionV1('parallel-implementations')!.definition;
    const session = { kind: 'session', session: { serverId: 'home', sessionId: 'existing' } };
    await expect(resolveWorkflowContextInputsV1({ definition, inputs: { request: 'Build it', first: session, second: session, third: session } }))
      .rejects.toMatchObject({ code: 'invalid_input', message: expect.stringMatching(/own folder.*Agent or a model/u),
        issues: [{ code: 'invalid_input', path: '/inputs/first', blockId: 'implement-first' }] });
    const team = define([each([step('build', { kind: 'item', field: 'value' }, ownWorktree)])]);
    await expect(resolveWorkflowContextInputsV1({ definition: team, inputs: { team: [session] } }))
      .rejects.toMatchObject({ issues: [{ path: '/inputs/team', blockId: 'build' }] });
  });
});

describe('Morning Digest Session choices', () => {
  const leads = [{ serverId: 'home', sessionId: 'first' }, { serverId: 'home', sessionId: 'second' }];

  it('lets a Workflow author declare a required list of distinct Sessions', () => {
    expect(WorkflowInputDefinitionSchema.safeParse({ name: 'leads', valueType: 'json', required: true,
      multiple: true, minItems: 1, uniqueItems: true, inputType: { hostType: 'session' } }).success).toBe(true);
  });

  it('admits two chosen Session addresses through the ordinary start input owner', () => {
    expect(resolveWorkflowRunStartInputsV1(morningDigest, { leads })).toEqual({ leads });
  });

  it.each([{ leadChoices: [] }, { leadChoices: [leads[0], leads[0]] }, { leadChoices: ['first', 'second'] }])
    ('refuses invalid Morning Digest leads $leadChoices at start admission', ({ leadChoices }) => {
      expect(() => resolveWorkflowRunStartInputsV1(morningDigest, { leads: leadChoices })).toThrow(expect.objectContaining({
        issues: [expect.objectContaining({ path: '/inputs/leads', code: 'invalid_input' })],
      }));
    });
});
