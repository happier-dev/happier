import * as z from 'zod/mini';
import { describe, expect, it } from 'vitest';
import Ajv from 'ajv';

import {
  applyWorkflowDefinitionEditsV1, copyWorkflowBlocks, createWorkflowBlock, createWorkflowLeafBlock, duplicateWorkflowBlock, insertWorkflowBlock, moveWorkflowBlock,
  removeWorkflowBlock, restoreWorkflowBlock, listWorkflowResultFieldConsumers, renameWorkflowResultField, setWorkflowDefaultField, setWorkflowFinalOutput, setWorkflowInputs,
  setWorkflowStepExecutionField, setWorkflowStepText, setWorkflowStepTimeout, updateWorkflowBlock,
  setWorkflowBlockOnlyWhen, setWorkflowLeafPauseForReview, setWorkflowStepExecutionTarget, setWorkflowParallelBranchName,
  WorkflowDefinitionEditOpV1Schema, WorkflowInsertBlockV1Schema,
  type WorkflowDefinitionDraftV1, type WorkflowDefinitionEditOpV1,
} from './workflowDefinitionEditV1.js';
import { roleInstructionsFromTextV1 } from '../prompts/roles/roleInstructionsV1.js';
import { WorkflowBlockSchema, type WorkflowBlock } from './workflowV1.js';
import { WorkflowValueReferenceSchema } from './workflowReferenceV1.js';
import { validateWorkflowDefinition } from './workflowValidationV1.js';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from './builtins/examples.js';

function fixture(): WorkflowDefinitionDraftV1 {
  const first = createWorkflowBlock('step', new Set());
  const second = createWorkflowBlock('step', new Set([first.id]));
  const draft = { name: 'Work', inputs: [], defaults: {}, blocks: [first, second] };
  return setWorkflowStepText(setWorkflowStepText(draft, first.id, 'First'), second.id, 'Second');
}

describe('typed workflow definition edits', () => {
  it('validates the Session selector and tracks the nested result through editor references', () => {
    const source = fixture();
    const [first, second] = source.blocks;
    if (first?.kind !== 'step' || second?.kind !== 'step') throw new Error('Expected the editable fixture to contain steps');
    const producer = { blockId: first.id, scope: { kind: 'current' } } as const;
    const context = { kind: 'session_context', recentTurns: 1, session: {
      kind: 'result', producer, path: ['builderSessionId'], optional: true,
    } } as const;
    expect(WorkflowValueReferenceSchema.safeParse(context).success).toBe(true);
    expect(WorkflowValueReferenceSchema.safeParse({ ...context, session: { kind: 'session', producer, field: 'sessionId' } }).success).toBe(true);
    expect(WorkflowValueReferenceSchema.safeParse({ ...context, session: { kind: 'session', producer } }).success).toBe(false);
    expect(WorkflowValueReferenceSchema.safeParse({ kind: 'session', producer, optional: true }).success).toBe(false);
    expect(WorkflowValueReferenceSchema.parse({ kind: 'session', producer, field: 'sessionId', optional: true })).toMatchObject({
      kind: 'session', field: 'sessionId', optional: true,
    });
    expect(WorkflowValueReferenceSchema.safeParse({ ...context, session: { kind: 'literal', value: 'session' } }).success).toBe(false);
    const draft: WorkflowDefinitionDraftV1 = { ...source, blocks: [{ ...first,
      result: { kind: 'json', schema: { type: 'object', properties: { builderSessionId: { type: 'string' } } } },
    }, { ...second, input: [WorkflowValueReferenceSchema.parse(context)] }] };
    expect(listWorkflowResultFieldConsumers(draft, first.id, 'builderSessionId')).toEqual([{ blockId: second.id }]);
    expect(renameWorkflowResultField(draft, first.id, 'builderSessionId', 'previousSession').blocks[1]).toMatchObject({
      input: [{ session: { path: ['previousSession'] } }],
    });
    const bad = WorkflowValueReferenceSchema.parse({ ...context, session: { ...context.session,
      producer: { ...producer, blockId: 'missing' },
    } });
    expect(validateWorkflowDefinition({ version: 1, defaults: draft.defaults, inputs: draft.inputs,
      blocks: [draft.blocks[0]!, { ...second, input: [bad] }] }).issues)
      .toEqual(expect.arrayContaining([expect.objectContaining({ code: 'missing_reference', path: expect.stringContaining('/session/') })]));
  });

  it('clears the catalog observation only when its producer is removed', () => {
    const example = WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === 'check-first-ci-failure')!;
    const draft: WorkflowDefinitionDraftV1 = { ...example.definition, name: 'CI check' };
    expect(draft.observationFingerprint).toBeDefined();
    expect(removeWorkflowBlock(draft, 'decide').draft.observationFingerprint).toEqual(draft.observationFingerprint);
    const removal = removeWorkflowBlock(draft, 'check');
    expect(removal.removed?.id).toBe('check');
    expect(removal.draft).not.toHaveProperty('observationFingerprint');
  });

  it('moves an existing step to the exact slot in a Group Always list', () => {
    const base = fixture();
    const [step, sibling] = base.blocks;
    const draft: WorkflowDefinitionDraftV1 = { ...base, blocks: [step!, {
      kind: 'group', id: 'group', body: [], always: [sibling!],
    }] };
    const move = (index: number) => applyWorkflowDefinitionEditsV1(draft, [WorkflowDefinitionEditOpV1Schema.parse({
      kind: 'move_block', blockId: step!.id, slot: { list: { kind: 'groupAlways', groupId: 'group' }, index },
    })]);
    expect(move(0)).toMatchObject({
      ok: true, draft: { blocks: [{ id: 'group', always: [step, sibling] }] }, changedBlockIds: [step!.id],
    });
    expect(move(2)).toEqual({ ok: false, issue: { opIndex: 0, code: 'invalid_target' } });
  });
  it('inserts a Group with Always, step recovery, and a workflow end handler through typed edit slots', () => {
    const base = fixture();
    const first = base.blocks[0]!;
    if (first.kind !== 'step') throw new Error('Expected the editable fixture to contain a step');
    const group: WorkflowBlock = {
      kind: 'group', id: 'group', body: [{
        ...first, id: 'work', onFailure: { then: 'continue', steps: [] },
      }],
    };
    const clean = { ...base.blocks[1]!, id: 'clean' };
    const explain = { ...base.blocks[1]!, id: 'explain' };
    const close = { ...base.blocks[1]!, id: 'close' };
    const result = applyWorkflowDefinitionEditsV1(base, [
      { kind: 'insert_block', list: { kind: 'root' }, block: group },
      { kind: 'insert_block', list: { kind: 'groupAlways', groupId: 'group' }, block: clean },
      { kind: 'insert_block', list: { kind: 'stepFailure', stepId: 'work' }, block: explain },
      { kind: 'insert_block', list: { kind: 'alwaysAtEnd' }, block: close },
    ]);
    expect(result).toMatchObject({ ok: true, draft: {
      blocks: expect.arrayContaining([{
        kind: 'group', id: 'group', always: [clean], body: [expect.objectContaining({
          onFailure: { then: 'continue', steps: [explain] },
        })],
      }]),
      alwaysAtEnd: [close],
    } });
  });
  it('leaves no empty failure list once a step loses its last failure step, and Undo puts it back', () => {
    const base = fixture();
    const [first, second] = base.blocks;
    if (first?.kind !== 'step' || second === undefined) throw new Error('Expected the editable fixture to contain two steps');
    const fallback = { ...second, id: 'fallback' };
    const stopping: WorkflowDefinitionDraftV1 = { ...base, blocks: [{ ...first, onFailure: { then: 'stop', steps: [fallback] } }, second] };
    const removal = removeWorkflowBlock(stopping, 'fallback');
    expect(removal.draft.blocks[0]).not.toHaveProperty('onFailure');
    expect(restoreWorkflowBlock(removal.draft, removal.removal!).blocks[0])
      .toMatchObject({ onFailure: { then: 'stop', steps: [fallback] } });

    const continuing: WorkflowDefinitionDraftV1 = { ...base, blocks: [{ ...first, onFailure: { then: 'continue', steps: [fallback] } }, second] };
    expect(removeWorkflowBlock(continuing, 'fallback').draft.blocks[0]).toMatchObject({ onFailure: { then: 'continue' } });
    expect(removeWorkflowBlock(continuing, 'fallback').draft.blocks[0]).not.toHaveProperty('onFailure.steps');
  });

  it('keeps a legacy cleanup attached to its original sibling when list edits are attempted', () => {
    const base = fixture();
    const cleanup = { ...base.blocks[1]!, runWhen: 'always' as const };
    const draft: WorkflowDefinitionDraftV1 = { ...base, blocks: [base.blocks[0]!, cleanup] };
    expect(moveWorkflowBlock(draft, cleanup.id, 'up')).toBe(draft);
    expect(removeWorkflowBlock(draft, base.blocks[0]!.id).removed).toBeNull();
  });

  it('does not traverse unrelated blocks for a role-only edit', () => {
    let traversals = 0;
    const blocks = new Proxy(fixture().blocks, { get(target, key, receiver) {
      if (key === Symbol.iterator) traversals += 1;
      return Reflect.get(target, key, receiver);
    } });
    const result = applyWorkflowDefinitionEditsV1({ ...fixture(), blocks }, [WorkflowDefinitionEditOpV1Schema.parse({
      kind: 'upsert_role', role: { roleId: 'plugin:acme.review/reviewer' },
    })]);
    expect(result).toMatchObject({ ok: true, changedBlockIds: [] });
    expect(traversals).toBe(0);
  });
  it('upserts and removes workflow-local roles through the shared edit schema without changing defaults or blocks', () => {
    const original = fixture();
    const role = { roleId: 'workflow_reviewer', name: 'Reviewer', instructions: roleInstructionsFromTextV1('Review changes'), runsAs: { kind: 'session' } };
    const apply = (draft: WorkflowDefinitionDraftV1, ops: unknown[]) => {
      const result = applyWorkflowDefinitionEditsV1(draft, ops.map(op => WorkflowDefinitionEditOpV1Schema.parse(op)));
      if (!result.ok) throw new Error('Expected role edit');
      expect(result.changedBlockIds).toEqual([]);
      expect(result.draft.defaults).toBe(original.defaults);
      expect(result.draft.blocks).toBe(original.blocks);
      return result.draft;
    };
    const added = apply(original, [{ kind: 'upsert_role', role },
      { kind: 'upsert_role', role: { roleId: 'plugin:acme.review/reviewer' } }]);
    const renamed = apply(added, [{ kind: 'upsert_role', role: { ...role, name: 'Security reviewer',
      engine: { agentTargetKey: 'agent:happier.agent.claude/claude' }, runsAs: { kind: 'background_run', intent: 'task' } } }]);
    expect(renamed.roles).toEqual([{ ...role, name: 'Security reviewer',
      engine: { agentTargetKey: 'agent:happier.agent.claude/claude' }, runsAs: { kind: 'background_run', intent: 'task' } },
      { roleId: 'plugin:acme.review/reviewer' }]);
    expect(apply(renamed, [{ kind: 'remove_role', roleId: role.roleId }]).roles)
      .toEqual([{ roleId: 'plugin:acme.review/reviewer' }]);
    expect(applyWorkflowDefinitionEditsV1(added, [WorkflowDefinitionEditOpV1Schema.parse({ kind: 'remove_role', roleId: 'missing' })]))
      .toEqual({ ok: false, issue: { opIndex: 0, code: 'invalid_target' } });
    expect(original).not.toHaveProperty('roles');
    expect(WorkflowDefinitionEditOpV1Schema.safeParse({ kind: 'upsert_role', role: { ...role, unknown: true } }).success).toBe(false);
  });
  it('remaps copied Action object fields while preserving origin Session and literal values', () => {
    const block = WorkflowBlockSchema.parse({ kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: {
      payload: { kind: 'object', fields: {
        session: { kind: 'origin_session_id' },
        selected: { kind: 'input', name: 'target', path: ['id'] },
        previous: { kind: 'result', producer: { blockId: 'notify', scope: { kind: 'current' } }, path: ['answer'] },
        literal: { kind: 'literal', value: { name: 'target' } },
      } },
    } });
    const copied = copyWorkflowBlocks([block], new Set(['notify']), new Map([['target', 'target2']]));
    expect(copied.blocks[0]).toMatchObject({ id: 'notify-2', input: { payload: { kind: 'object', fields: {
      session: { kind: 'origin_session_id' },
      selected: { kind: 'input', name: 'target2', path: ['id'] },
      previous: { kind: 'result', producer: { blockId: 'notify-2', scope: { kind: 'current' } }, path: ['answer'] },
      literal: { kind: 'literal', value: { name: 'target' } },
    } } } });
  });
  it('remaps copied Session conversation inputs and preserves their bound Action value paths', () => {
    const block = WorkflowBlockSchema.parse({ kind: 'step', id: 'verify', document: { text: 'Verify', references: [], attachments: [] },
      execution: { conversation: { kind: 'input', name: 'reviewSession' } },
      input: [{ kind: 'input', name: 'reviewSession', path: ['sessionId'] }] });
    const copied = copyWorkflowBlocks([block], new Set(['verify']), new Map([['reviewSession', 'reviewSession2']]));
    expect(copied.blocks[0]).toMatchObject({ id: 'verify-2', execution: { conversation: { kind: 'input', name: 'reviewSession2' } },
      input: [{ kind: 'input', name: 'reviewSession2', path: ['sessionId'] }] });
  });
  it('keeps copied Action execution bound to its copied Session and workspace producers', () => {
    const producer = createWorkflowBlock('step', new Set());
    const ref = { blockId: producer.id, scope: { kind: 'current' } } as const;
    const action = WorkflowBlockSchema.parse({ kind: 'action', id: 'publish', actionId: 'notifications.notify_me',
      input: {}, execution: { conversation: { kind: 'from_step', producer: ref },
        workspace: { kind: 'from_step', producer: ref } } });
    const copied = copyWorkflowBlocks([producer, action], new Set([producer.id, action.id]));
    expect(copied.blocks[1]).toMatchObject({ execution: {
      conversation: { producer: { blockId: copied.blocks[0]!.id } },
      workspace: { producer: { blockId: copied.blocks[0]!.id } },
    } });
    expect(action).toMatchObject({ execution: { conversation: { producer: ref }, workspace: { producer: ref } } });
  });
  it('remaps a copied engine input binding without rewriting its JSON value path', () => {
    const block = WorkflowBlockSchema.parse({ kind: 'step', id: 'answer', document: { text: 'Answer', references: [], attachments: [] },
      execution: { engine: { kind: 'input', name: 'participant', path: ['participant'] } } });
    const copied = copyWorkflowBlocks([block], new Set(['answer']), new Map([['participant', 'participant_2']]));
    expect(copied.blocks[0]).toMatchObject({ id: 'answer-2', execution: {
      engine: { kind: 'input', name: 'participant_2', path: ['participant'] },
    } });
    expect(block).toMatchObject({ execution: { engine: { name: 'participant' } } });
  });
  it('remaps a copied executable participant binding without changing its selected value path', () => {
    const block = WorkflowBlockSchema.parse({ kind: 'step', id: 'answer', document: { text: 'Answer', references: [], attachments: [] },
      execution: { participant: { kind: 'input', name: 'reviewer', path: ['choice'] } } });
    const copied = copyWorkflowBlocks([block], new Set(['answer']), new Map([['reviewer', 'reviewer_2']]));
    expect(copied.blocks[0]).toMatchObject({ execution: { participant: { kind: 'input', name: 'reviewer_2', path: ['choice'] } } });
    expect(block).toMatchObject({ execution: { participant: { name: 'reviewer' } } });
  });
  it('names a Side by side lane, keeps the name through the canonical schema, and clears a blank one (07 lane captions)', () => {
    const group = createWorkflowBlock('parallel', new Set());
    if (group.kind !== 'parallel') throw new Error('unreachable');
    const lane = group.branches[0]!;
    let draft: WorkflowDefinitionDraftV1 = { name: 'Release', inputs: [], defaults: {}, blocks: [group] };
    for (const branch of group.branches) for (const block of branch.blocks) draft = setWorkflowStepText(draft, block.id, 'Write');
    const named = setWorkflowParallelBranchName(draft, group.id, lane.id, '  Changelog  ');
    const parsed = WorkflowBlockSchema.parse(named.blocks[0]);
    expect(parsed.kind === 'parallel' ? parsed.branches[0] : null).toMatchObject({ id: lane.id, name: 'Changelog' });
    const cleared = setWorkflowParallelBranchName(named, group.id, lane.id, '   ');
    expect((cleared.blocks[0] as typeof group).branches[0]).not.toHaveProperty('name');
    const blank = named.blocks[0] as typeof group;
    const reparsed = WorkflowBlockSchema.parse({ ...blank, branches: blank.branches.map((branch) => ({ ...branch, name: ' ' })) });
    expect(reparsed.kind === 'parallel' ? reparsed.branches[0] : null).not.toHaveProperty('name');
  });

  it('edits and clears a block name through the typed Action operations without changing its prompt', () => {
    const draft = fixture();
    const block = draft.blocks[0]!;
    const named = applyWorkflowDefinitionEditsV1(draft, [WorkflowDefinitionEditOpV1Schema.parse({
      kind: 'set_block_name', blockId: block.id, name: '  Implement  ',
    })]);
    expect(named).toMatchObject({ ok: true, changedBlockIds: [block.id] });
    if (!named.ok) throw new Error('expected name edit');
    expect(named.draft.blocks[0]).toMatchObject({ name: 'Implement', document: { text: 'First' } });
    const cleared = applyWorkflowDefinitionEditsV1(named.draft, [WorkflowDefinitionEditOpV1Schema.parse({
      kind: 'set_block_name', blockId: block.id, name: '  ',
    })]);
    if (!cleared.ok) throw new Error('expected name clear');
    expect(cleared.draft.blocks[0]).not.toHaveProperty('name');
    expect(cleared.changedBlockIds).toEqual([block.id]);
    expect(cleared.draft.blocks[1]).toBe(draft.blocks[1]);
  });

  it('copies evaluated loops with fresh evaluator ids, aggregate paths and iteration scopes while preserving external references and literal data', () => {
    const draft: WorkflowDefinitionDraftV1 = { ...fixture(), blocks: [{ kind: 'loop', id: 'loop', body: [
      { kind: 'step', id: 'producer', document: { text: 'Produce', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
      { kind: 'action', id: 'consumer', actionId: 'notifications.notify_me', input: {
        internal: { kind: 'result', producer: { blockId: 'producer', scope: { kind: 'previous_iteration', loopBlockId: 'loop' } }, path: [] },
        external: { kind: 'workspace', producer: { blockId: 'external', scope: { kind: 'outer', levels: 1 } }, field: 'directory' },
        literal: { kind: 'literal', value: { blockId: 'producer', path: ['producer'] } },
      } },
      { kind: 'step', id: 'review', document: { text: 'Review', references: [], attachments: [] }, input: [],
        discussionReplyTo: { blockId: 'producer', scope: { kind: 'current' } }, result: { kind: 'text' } },
    ], repetition: { kind: 'evaluate', maxIterations: 3, history: 'none', evaluator: {
      kind: 'action', id: 'judge', actionId: 'notifications.notify_me', input: {
        aggregate: { kind: 'result', producer: { blockId: 'loop', scope: { kind: 'current' } }, path: ['last', 'producer'] },
      },
    } } }] };
    const { draft: next, blockId } = duplicateWorkflowBlock(draft, 'loop');
    expect(next.blocks[0]).toBe(draft.blocks[0]);
    const copy = next.blocks[1];
    if (copy?.kind !== 'loop' || copy.repetition.kind !== 'evaluate') throw new Error('Expected evaluated loop copy');
    expect(copy.id).toBe(blockId);
    expect(copy.repetition.evaluator.id).not.toBe('judge');
    expect(copy.body[1]).toMatchObject({ input: {
      internal: { producer: { blockId: copy.body[0]!.id, scope: { loopBlockId: copy.id } } },
      external: { producer: { blockId: 'external', scope: { kind: 'outer', levels: 1 } } },
      literal: { value: { blockId: 'producer', path: ['producer'] } },
    } });
    expect(copy.repetition.evaluator).toMatchObject({ input: { aggregate: {
      producer: { blockId: copy.id }, path: ['last', copy.body[0]!.id],
    } } });
    expect(copy.body[2]).toMatchObject({ discussionReplyTo: { blockId: copy.body[0]!.id, scope: { kind: 'current' } } });
    expect(duplicateWorkflowBlock(draft, 'missing')).toEqual({ draft, blockId: null });
  });
  it('inserts every canonical leaf with optional nested identities and canonical defaults', () => {
    const op = WorkflowDefinitionEditOpV1Schema.parse({
      kind: 'insert_block', list: { kind: 'root' }, block: {
        kind: 'parallel', failurePolicy: 'fail_stop', branches: [{ blocks: [
          { kind: 'action', actionId: 'notifications.notify_me' },
          { kind: 'workflow', workflowRef: 'builtin:review-and-converge' },
          { kind: 'wait', document: { text: 'Check the result', references: [], attachments: [] }, result: { kind: 'text' } },
          { kind: 'if', when: { kind: 'exists', value: { kind: 'literal', value: true } }, then: [
            { kind: 'wait', id: 'wait-1', document: { text: 'Confirm', references: [], attachments: [] }, result: { kind: 'text' } },
          ] },
          { kind: 'loop', body: [{ kind: 'action', actionId: 'notifications.notify_me', input: {} }],
            repetition: { kind: 'evaluate', maxIterations: 1, history: 'none', evaluator: {
              kind: 'action', actionId: 'notifications.notify_me', input: {},
            } } },
        ] }] },
    });
    const result = applyWorkflowDefinitionEditsV1(fixture(), [op]);
    expect(result).toMatchObject({ ok: true, changedBlockIds: [
      'parallel-1', 'action-1', 'workflow-1', 'wait-2', 'if-1', 'wait-1', 'loop-1', 'action-3', 'action-2',
    ] });
    if (!result.ok) throw new Error('expected successful insertion');
    const inserted = result.draft.blocks.at(-1);
    expect(WorkflowBlockSchema.safeParse(inserted).success).toBe(true);
    if (inserted?.kind !== 'parallel') throw new Error('expected parallel');
    expect(inserted.branches[0]?.id).toBe('branch-1');
    expect(inserted.branches[0]?.blocks.slice(0, 2)).toMatchObject([{ kind: 'action', input: {} }, { kind: 'workflow', input: {} }]);
    expect(inserted.branches[0]?.blocks[3]).toMatchObject({ kind: 'if', otherwise: [] });
    expect(WorkflowInsertBlockV1Schema.safeParse({ kind: 'action', actionId: 'notifications.notify_me', input: {}, unknown: true }).success).toBe(false);
    expect(WorkflowInsertBlockV1Schema.safeParse({ kind: 'wait', id: '', document: { text: 'Check', references: [], attachments: [] }, result: { kind: 'text' } }).success).toBe(false);
    expect(WorkflowInsertBlockV1Schema.safeParse('Check').success).toBe(false);
    expect(WorkflowBlockSchema.safeParse({ kind: 'action', actionId: 'notifications.notify_me', input: {} }).success).toBe(false);
  });

  it('parses and inserts deeply nested optional-id blocks without a recursion limit', () => {
    let block: unknown = { kind: 'step', document: { text: 'Deep leaf', references: [], attachments: [] }, result: { kind: 'text' } };
    for (let index = 0; index < 1200; index += 1) {
      block = { kind: 'loop', repetition: { kind: 'count', count: { kind: 'literal', value: 1 } }, body: [block] };
    }
    const parsed = WorkflowDefinitionEditOpV1Schema.safeParse({ kind: 'insert_block', list: { kind: 'root' }, block });
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error('expected valid deep insertion');
    const result = applyWorkflowDefinitionEditsV1(fixture(), [parsed.data]);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected successful insertion');
    expect(result.changedBlockIds).toHaveLength(1201);
    expect(result.changedBlockIds.at(-1)).toBe('step-3');
  });

  it('projects optional identities and evaluator restrictions through the canonical Action schema bridge', () => {
    const validate = new Ajv({ strict: false }).compile(z.toJSONSchema(WorkflowInsertBlockV1Schema, { io: 'input', target: 'draft-7' }));
    const evaluator = { kind: 'action', actionId: 'notifications.notify_me', input: {} };
    const loop = { kind: 'loop', body: [evaluator], repetition: { kind: 'evaluate', maxIterations: 1, history: 'none', evaluator } };
    expect(validate(loop)).toBe(true);
    const invalidEvaluator = { ...loop, repetition: { ...loop.repetition,
      evaluator: { kind: 'workflow', workflowRef: 'builtin:review-and-converge', input: {} },
    } };
    expect(validate(invalidEvaluator)).toBe(false);
    expect(WorkflowInsertBlockV1Schema.safeParse(invalidEvaluator).success).toBe(false);
    expect(validate({ ...loop, body: [{ ...evaluator, unknown: true }] })).toBe(false);
    const cyclic = { kind: 'loop', repetition: { kind: 'count', count: { kind: 'literal', value: 1 } }, body: [] as unknown[] };
    cyclic.body.push(cyclic);
    const parsed = WorkflowInsertBlockV1Schema.safeParse(cyclic);
    expect(parsed.success).toBe(false);
    if (parsed.success) throw new Error('expected cycle rejection');
    expect(parsed.error.issues[0]?.path).toEqual(['body', 0]);
  });

  it('delegates each operation to the editor document owner', () => {
    const draft = fixture();
    const blank = createWorkflowBlock('step', new Set(['step-1', 'step-2']));
    if (blank.kind !== 'step') throw new Error('expected step');
    const block = { ...blank, document: { ...blank.document, text: 'Inserted' } };
    const replacement = { ...draft.blocks[0]!, onlyWhen: { kind: 'exists' as const, value: { kind: 'literal' as const, value: true } } };
    const finalOutput = { kind: 'result' as const, producer: { blockId: 'step-2', scope: { kind: 'current' as const } }, path: [] };
    const inputs = [{ name: 'topic', valueType: 'string' as const, required: true }];
    const cases: readonly [WorkflowDefinitionEditOpV1, WorkflowDefinitionDraftV1][] = [
      [{ kind: 'insert_block', list: { kind: 'root' }, block, afterBlockId: 'step-1' }, insertWorkflowBlock(draft, { list: { kind: 'root' }, block, afterBlockId: 'step-1' })],
      [{ kind: 'replace_block', blockId: 'step-1', block: replacement }, updateWorkflowBlock(draft, 'step-1', () => replacement)],
      [{ kind: 'remove_block', blockId: 'step-1' }, removeWorkflowBlock(draft, 'step-1').draft],
      [{ kind: 'move_block', blockId: 'step-2', direction: 'up' }, moveWorkflowBlock(draft, 'step-2', 'up')],
      [{ kind: 'set_step_prompt', blockId: 'step-1', text: 'New prompt' }, setWorkflowStepText(draft, 'step-1', 'New prompt')],
      [{ kind: 'set_step_setting', blockId: 'step-1', field: 'profileId', value: null }, setWorkflowStepExecutionField(draft, 'step-1', 'profileId', null)],
      [{ kind: 'set_step_setting', blockId: 'step-1', field: 'timeoutMs', value: 1000 }, setWorkflowStepTimeout(draft, 'step-1', 1000)],
      [{ kind: 'set_default', field: 'profileId', value: null }, setWorkflowDefaultField(draft, 'profileId', null)],
      [{ kind: 'set_inputs', inputs }, setWorkflowInputs(draft, inputs)],
      [{ kind: 'set_final_output', finalOutput }, setWorkflowFinalOutput(draft, finalOutput)],
      [{ kind: 'rename', name: 'Renamed' }, { ...draft, name: 'Renamed' }],
    ];
    for (const [op, expected] of cases) {
      const result = applyWorkflowDefinitionEditsV1(draft, [WorkflowDefinitionEditOpV1Schema.parse(op)]);
      expect(result).toMatchObject({ ok: true, draft: expected });
    }
  });

  it('refuses the whole batch at the first unknown block without mutating the input', () => {
    const draft = fixture();
    const before = structuredClone(draft);
    expect(applyWorkflowDefinitionEditsV1(draft, [
      { kind: 'set_step_prompt', blockId: 'step-1', text: 'Changed' },
      { kind: 'remove_block', blockId: 'missing' },
      { kind: 'rename', name: 'Never applied' },
    ])).toEqual({ ok: false, issue: { opIndex: 1, code: 'unknown_block_id' } });
    expect(draft).toEqual(before);
  });

  it('returns surviving changed ids once in operation order and assigns missing nested ids by the editor rule', () => {
    const draft = fixture();
    const inserted = createWorkflowBlock('if', new Set());
    if (inserted.kind !== 'if') throw new Error('expected if');
    const { id: _id, ...withoutId } = inserted;
    const firstChild = inserted.then[0]!;
    if (firstChild.kind !== 'step') throw new Error('expected step');
    const { id: _childId, ...child } = { ...firstChild, document: { ...firstChild.document, text: 'Inserted' } };
    const result = applyWorkflowDefinitionEditsV1(draft, [
      { kind: 'insert_block', list: { kind: 'root' }, block: { ...withoutId, then: [child] } },
      { kind: 'replace_block', blockId: 'step-2', block: { ...draft.blocks[1]!, onlyWhen: { kind: 'exists', value: { kind: 'literal', value: true } } } },
      { kind: 'set_step_prompt', blockId: 'step-1', text: 'Change' },
      { kind: 'move_block', blockId: 'step-2', direction: 'up' },
      { kind: 'set_step_prompt', blockId: 'step-2', text: 'Again' },
      { kind: 'remove_block', blockId: 'step-1' },
      { kind: 'rename', name: 'New' },
    ]);
    expect(result).toMatchObject({ ok: true, changedBlockIds: ['if-1', 'step-3', 'step-2'] });
    expect(draft.blocks.map((entry) => entry.id)).toEqual(['step-1', 'step-2']);
  });

  it('refuses impossible list, anchor, move and non-step targets instead of silently doing nothing', () => {
    const draft = fixture();
    const block = createWorkflowBlock('step', new Set(['step-1', 'step-2']));
    for (const op of [
      { kind: 'insert_block', list: { kind: 'loopBody', loopId: 'step-1' }, block },
      { kind: 'insert_block', list: { kind: 'root' }, block, afterBlockId: 'missing' },
      { kind: 'move_block', blockId: 'step-1', direction: 'up' },
    ] satisfies WorkflowDefinitionEditOpV1[]) {
      expect(applyWorkflowDefinitionEditsV1(draft, [op])).toEqual({ ok: false, issue: { opIndex: 0, code: 'invalid_target' } });
    }
    const container = createWorkflowBlock('loop', new Set());
    expect(applyWorkflowDefinitionEditsV1({ ...draft, blocks: [container] }, [
      { kind: 'set_step_prompt', blockId: container.id, text: 'No' },
    ])).toEqual({ ok: false, issue: { opIndex: 0, code: 'invalid_target' } });
  });

  it('preserves clear versus null and rejects unknown operation and setting fields', () => {
    const draft = setWorkflowStepExecutionField(fixture(), 'step-1', 'profileId', 'profile-1');
    expect(applyWorkflowDefinitionEditsV1(draft, [{ kind: 'set_step_setting', blockId: 'step-1', field: 'profileId' }]))
      .toMatchObject({ ok: true, draft: fixture() });
    for (const op of [
      { kind: 'rename', name: 'New', unexpected: true },
      { kind: 'set_step_setting', blockId: 'step-1', field: 'unknown', value: 'x' },
      { kind: 'set_step_setting', blockId: 'step-1', field: 'timeoutMs', value: 0 },
    ]) expect(WorkflowDefinitionEditOpV1Schema.safeParse(op).success).toBe(false);
  });

  // Owner 12-14: a direct Action step takes its own approval profile, as an Agent step does. The Action has no
  // Agent, so the other Session settings stay refused there.
  it('sets, keeps null for, and clears an Action step\'s approval profile, and refuses its other settings', () => {
    const action = createWorkflowLeafBlock({ kind: 'action', actionId: 'notifications.notify_me' }, new Set());
    const draft: WorkflowDefinitionDraftV1 = { ...fixture(), blocks: [action] };
    const edit = (op: Record<string, unknown>) => applyWorkflowDefinitionEditsV1(draft,
      [WorkflowDefinitionEditOpV1Schema.parse({ kind: 'set_step_setting', blockId: action.id, ...op })]);
    for (const value of ['custom:careful', null]) {
      const result = edit({ field: 'approvalProfileId', value });
      expect(result).toMatchObject({ ok: true, changedBlockIds: [action.id],
        draft: { blocks: [{ kind: 'action', execution: { approvalProfileId: value } }] } });
      if (!result.ok) throw new Error('refused');
      expect(WorkflowBlockSchema.safeParse(result.draft.blocks[0]).success).toBe(true);
      expect(setWorkflowStepExecutionField(result.draft, action.id, 'approvalProfileId', undefined).blocks).toEqual([action]);
    }
    expect(edit({ field: 'profileId', value: 'profile-1' })).toEqual({ ok: false, issue: { opIndex: 0, code: 'invalid_target' } });
  });

  it('creates each step kind as a parseable block with a fresh id, ready for its first edit', () => {
    const taken = new Set(['action-1', 'workflow-1', 'wait-1']);
    const action = createWorkflowLeafBlock({ kind: 'action', actionId: 'notifications.notify_me' }, taken);
    const nested = createWorkflowLeafBlock({ kind: 'workflow', workflowRef: 'builtin:review-and-converge' }, taken);
    const wait = createWorkflowLeafBlock({ kind: 'wait' }, taken);
    expect(action).toMatchObject({ kind: 'action', id: 'action-2', actionId: 'notifications.notify_me', input: {} });
    expect(nested).toMatchObject({ kind: 'workflow', id: 'workflow-2', workflowRef: 'builtin:review-and-converge', input: {} });
    expect(wait).toMatchObject({ kind: 'wait', id: 'wait-2' });
    // FIN-JOURNEY-OPUS-1107 F6: Continue is the default; a result is authored explicitly.
    expect(wait).not.toHaveProperty('result');
    // Like a new Agent step, a Wait for you parses once it says what to do.
    const authoredWait = wait.kind === 'wait' ? { ...wait, document: { ...wait.document, text: 'Check the notes' } } : wait;
    for (const block of [action, nested, authoredWait]) expect(WorkflowBlockSchema.safeParse(block).error?.issues ?? []).toEqual([]);
    expect(WorkflowBlockSchema.parse({ ...authoredWait, result: { kind: 'text' } }))
      .toMatchObject({ kind: 'wait', result: { kind: 'text' } });
    // Composition is a Workflow leaf, never a workflow.run.* Action.
    expect(() => createWorkflowLeafBlock({ kind: 'action', actionId: 'workflow.run.start' }, taken)).toThrow();
  });
  it('authors Step options as own properties that clearing deletes, so the block inherits or always runs again', () => {
    const condition = { kind: 'exists' as const, value: { kind: 'literal' as const, value: true } };
    const loop = createWorkflowBlock('loop', new Set(['step-1', 'step-2']));
    const action = createWorkflowLeafBlock({ kind: 'action', actionId: 'notifications.notify_me' }, new Set());
    const draft = { ...fixture(), blocks: [...fixture().blocks, loop, action] };

    const conditioned = setWorkflowBlockOnlyWhen(setWorkflowBlockOnlyWhen(draft, 'step-1', condition), loop.id, condition);
    expect(conditioned.blocks[0]).toMatchObject({ onlyWhen: condition });
    expect(conditioned.blocks[2]).toMatchObject({ onlyWhen: condition });
    expect(setWorkflowBlockOnlyWhen(conditioned, 'step-1', undefined).blocks[0]).not.toHaveProperty('onlyWhen');

    const reviewed = setWorkflowLeafPauseForReview(setWorkflowLeafPauseForReview(draft, 'step-1', true), action.id, true);
    expect(reviewed.blocks[0]).toMatchObject({ pauseForReview: true });
    expect(reviewed.blocks[3]).toMatchObject({ pauseForReview: true });
    // Off is omission, never a stored false.
    expect(setWorkflowLeafPauseForReview(reviewed, 'step-1', false).blocks[0]).not.toHaveProperty('pauseForReview');

    const pinned = setWorkflowStepExecutionTarget(draft, 'step-1', 'detached_run');
    expect(pinned.blocks[0]).toMatchObject({ execution: { executionTarget: { kind: 'detached_run' } } });
    // "Workflow default" deletes the step's own choice (and an emptied execution), so later defaults reach it.
    expect(setWorkflowStepExecutionTarget(pinned, 'step-1', undefined).blocks[0]).not.toHaveProperty('execution');
    expect(WorkflowBlockSchema.safeParse(pinned.blocks[0]).error?.issues ?? []).toEqual([]);

    // An Action's result-wait deadline is authored like a step's.
    expect(setWorkflowStepTimeout(draft, action.id, 5000).blocks[3]).toMatchObject({ timeoutMs: 5000 });
  });
});
