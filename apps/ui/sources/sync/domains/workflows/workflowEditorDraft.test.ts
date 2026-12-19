import { describe, expect, it } from 'vitest';

import { WorkflowDefinitionV1Schema, workflowDefinitionInvocationBlocksV1, type WorkflowBlock, type WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';

import { createWorkflowEditorDraft, resolveSelectionAfterRemoval, type WorkflowEditorDraft } from './workflowEditorDraft';
import * as draftOwner from './workflowEditorDraft';
import { materializeWorkflowStarterExample } from '@happier-dev/protocol/workflows/builtins/examples';
import { WORKFLOW_STARTER_EXAMPLES_V1} from '@happier-dev/protocol/workflows/builtins/examples';
import { AutomationTriggerDefinitionInputSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { act, renderHook } from '@/dev/testkit';
import { useWorkflowEditorHistory } from '@/components/workflows/editor/useWorkflowEditorHistory';
import { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } from './workflowAuthoring';
import { collectWorkflowBlockIds, createWorkflowBlock, findWorkflowBlock, findWorkflowBlockListRef, insertWorkflowBlock, moveWorkflowBlock, resolvePreviousResultInputForInsertion, removeWorkflowBlock, setWorkflowBlockName, setWorkflowDefaultField, setWorkflowFinalOutput, setWorkflowStepExecutionField, setWorkflowStepText, setWorkflowStepTimeout, updateWorkflowBlock, walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

function step(id: string, text = `${id} prompt`): WorkflowStep {
  return { kind: 'step', id, document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' } };
}

function draftWith(blocks: readonly WorkflowBlock[]): WorkflowEditorDraft {
  return createWorkflowEditorDraft({ draftId: 'draft-1', blocks });
}

describe('workflow block creation', () => {
  it('keeps the catalog observation through opening, editing and saving a Workflow draft', () => {
    const example = WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === 'check-first-ci-failure')!;
    const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'check-first', name: 'CI check', definition: example.definition });
    expect(draft.observationFingerprint).toEqual(example.definition.observationFingerprint);

    const edited = setWorkflowBlockName(draft, 'check', 'Inspect CI failure');
    const saved = validateWorkflowEditorDraft(edited).normalizedDefinition;
    expect(saved?.blocks[0]?.name).toBe('Inspect CI failure');
    expect(saved?.observationFingerprint).toEqual(example.definition.observationFingerprint);
  });

  it('keeps a starter fingerprint attached to the inserted producer when block ids collide', () => {
    const example = WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === 'check-first-ci-failure')!;
    const selected = materializeWorkflowStarterExample(example, { session: { sessionId: 'session-a', machineId: 'machine-a' } });
    if (selected.status !== 'ready') throw new Error('Expected materialized example');
    const existing = setWorkflowDefaultField(draftWith([step('check')]), 'agentTarget',
      { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } });
    const inserted = draftOwner.insertWorkflowStarterExample(existing, selected.example);
    expect(inserted.rootIds[0]).toBe('check-2');
    expect(validateWorkflowEditorDraft(inserted.draft).normalizedDefinition?.observationFingerprint).toEqual({
      kind: 'result', producer: { blockId: 'check-2', scope: { kind: 'current' } }, path: ['fingerprint'],
    });

    const another = draftOwner.insertWorkflowStarterExample(inserted.draft, selected.example);
    expect(another.rootIds[0]).toBe('check-3');
    expect(another.draft.observationFingerprint).toEqual(inserted.draft.observationFingerprint);
  });

  it('keeps an ordinary catalog recipe unchanged without Session context and binds it when that context is supplied', () => {
    const example = WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === 'ask-once')!;
    const session = { sessionId: 'session-a', machineId: 'machine-a' };
    expect(materializeWorkflowStarterExample(example)).toEqual({ status: 'ready', example });
    const selected = materializeWorkflowStarterExample(example, { session });
    if (selected.status !== 'ready') throw new Error('Expected materialized ordinary recipe');
    expect(selected.example.sessionTarget).toEqual(session);
    expect(selected.example.definition.defaults.conversation).toEqual({ kind: 'existing_session', ...session });
    const inserted = draftOwner.insertWorkflowStarterExample(setWorkflowDefaultField(draftWith([step('existing')]), 'conversation',
      { kind: 'existing_session', sessionId: 'prior-session', machineId: 'prior-machine' }), selected.example);
    expect(inserted.draft.blocks[1]).toMatchObject({ execution: { conversation: { kind: 'existing_session', ...session } } });
    expect(selected.example.trigger).toBeUndefined();
    expect(example.definition.defaults.conversation).toBeUndefined();
    expect(validateWorkflowEditorDraft({ ...selected.example.definition, name: '', draftId: 'ordinary-recipe' }).issues
      .filter(issue => issue.severity === 'error')).toEqual([]);
  });
  it.each(WORKFLOW_STARTER_EXAMPLES_V1)('inserts $key atomically, renaming collisions without changing the catalog or existing work', (example) => {
    const existing = setWorkflowDefaultField(draftWith([step('fix')]), 'agentTarget',
      { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } });
    const before = structuredClone(example.definition);
    const selected = materializeWorkflowStarterExample(example, { session: { serverId: 'portable-home', sessionId: 'session-a', machineId: 'machine-a' }, timezone: 'Europe/Zurich' });
    if (selected.status !== 'ready') throw new Error('Expected materialized example');
    const emptyInsertion = draftOwner.insertWorkflowStarterExample(draftWith([]), selected.example);
    expect(workflowDefinitionInvocationBlocksV1(emptyInsertion.draft)).toEqual(workflowDefinitionInvocationBlocksV1(selected.example.definition));
    const first = draftOwner.insertWorkflowStarterExample(existing, selected.example);
    const second = draftOwner.insertWorkflowStarterExample(first.draft, selected.example);
    expect(second.draft.blocks[0]).toBe(existing.blocks[0]);
    expect(collectWorkflowBlockIds(second.draft).size).toBe(collectWorkflowBlockIds(existing).size
      + 2 * collectWorkflowBlockIds({ ...example.definition, name: '' }).size);
    expect(validateWorkflowEditorDraft(second.draft).issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    expect(second.before).toEqual(first.draft);
    expect(example.definition).toEqual(before);
  });
  it('refuses a standalone block insertion that could change a positional cleanup relationship', () => {
    const draft = draftWith([step('work'), { ...step('cleanup'), runWhen: 'always' }]);
    expect(insertWorkflowBlock(draft, { list: { kind: 'root' }, index: 1, block: step('extra') })).toBe(draft);
  });
  it('retains a blank-looking root when existing workflow handlers reference it', () => {
    const blank = createWorkflowEditorDraft({ draftId: 'handlers' });
    const input: WorkflowStep['input'] = [{ kind: 'result', producer: { blockId: blank.blocks[0]!.id, scope: { kind: 'current' } }, path: [] }];
    const existing = { ...blank, onRunFailure: [{ ...step('recover'), input }], alwaysAtEnd: [{ ...step('cleanup'), input }] };
    const example = WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === 'ask-once')!;
    const inserted = draftOwner.insertWorkflowStarterExample(existing, example);
    expect(inserted.replacedPlaceholder).toBe(false);
    expect(inserted.draft.blocks[0]).toBe(existing.blocks[0]);
    expect(inserted.draft.onRunFailure).toBe(existing.onRunFailure);
    expect(inserted.draft.alwaysAtEnd).toBe(existing.alwaysAtEnd);
    expect(findWorkflowBlock(inserted.draft, blank.blocks[0]!.id)).toBe(existing.blocks[0]);
  });
  it('appends a complete recipe after positional cleanup and undoes the entire append in one command', async () => {
    const example = WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === 'restore-drill')!;
    const selected = materializeWorkflowStarterExample(example);
    if (selected.status !== 'ready') throw new Error('Expected materialized example');
    const existing = draftWith([step('work'), { ...step('cleanup'), runWhen: 'always' }]);
    const insertion = draftOwner.insertWorkflowStarterExample(existing, selected.example);
    expect(insertion.draft.blocks).toEqual([...existing.blocks, ...selected.example.definition.blocks]);
    for (const [index, block] of existing.blocks.entries()) expect(insertion.draft.blocks[index]).toBe(block);

    let restored = insertion.draft;
    const hook = await renderHook(() => useWorkflowEditorHistory<WorkflowEditorDraft>('recipe', snapshot => { restored = snapshot; }));
    await act(async () => { hook.getCurrent().record(insertion.before, insertion.draft, 'Insert example'); });
    await act(async () => { hook.getCurrent().controls.undo(); });
    expect(restored).toBe(existing);
    expect(hook.getCurrent().controls.undoLabel).toBeNull();
    await act(async () => { hook.getCurrent().controls.redo(); });
    expect(restored).toBe(insertion.draft);
  });
  it('appends deployment recovery with the recipe and restores every invocation list through Undo and Redo', async () => {
    const example = WORKFLOW_STARTER_EXAMPLES_V1.find(entry => entry.key === 'deployment-data-move')!;
    const selected = materializeWorkflowStarterExample(example);
    if (selected.status !== 'ready') throw new Error('Expected materialized deployment recipe');
    expect(selected.example.definition.onRunFailure?.length).toBeGreaterThan(0);
    const existing = { ...draftWith([step('work')]), onRunFailure: [step('recover')], alwaysAtEnd: [step('cleanup')] };
    const first = draftOwner.insertWorkflowStarterExample(existing, selected.example);
    const insertion = draftOwner.insertWorkflowStarterExample(first.draft, selected.example);
    expect(insertion.draft.onRunFailure).toHaveLength(1 + 2 * selected.example.definition.onRunFailure!.length);
    expect(insertion.draft.onRunFailure?.[0]).toBe(existing.onRunFailure[0]);
    expect(insertion.draft.alwaysAtEnd?.[0]).toBe(existing.alwaysAtEnd[0]);
    expect(collectWorkflowBlockIds(insertion.draft).size).toBe(collectWorkflowBlockIds(existing).size
      + 2 * collectWorkflowBlockIds({ ...selected.example.definition, name: '' }).size);

    let restored = insertion.draft;
    const hook = await renderHook(() => useWorkflowEditorHistory<WorkflowEditorDraft>('deployment', snapshot => { restored = snapshot; }));
    await act(async () => { hook.getCurrent().record(insertion.before, insertion.draft, 'Insert example'); });
    await act(async () => { hook.getCurrent().controls.undo(); });
    expect(restored).toBe(first.draft);
    expect(workflowDefinitionInvocationBlocksV1(restored)).toEqual(workflowDefinitionInvocationBlocksV1(first.draft));
    expect(hook.getCurrent().controls.undoLabel).toBeNull();
    await act(async () => { hook.getCurrent().controls.redo(); });
    expect(restored).toBe(insertion.draft);
  });
  it('requires a chosen session before materializing session habits, and preserves their trigger with insertion', () => {
    const example = WORKFLOW_STARTER_EXAMPLES_V1.find((entry) => entry.key === 'notify-when-agent-waits')!;
    expect(materializeWorkflowStarterExample(example).status).toBe('requires_session');
    const selected = materializeWorkflowStarterExample(example, { session: { serverId: 'portable-home', sessionId: 'session-a', machineId: 'machine-a' } });
    if (selected.status !== 'ready') throw new Error('Expected materialized example');
    const inserted = draftOwner.insertWorkflowStarterExample(draftWith([step('existing')]), selected.example);
    expect(inserted.trigger).toMatchObject({ kind: 'sessionLifecycle', subject: { kind: 'session', serverId: 'portable-home', sessionId: 'session-a' }, events: ['userActionRequired'] });
    expect(AutomationTriggerDefinitionInputSchema.safeParse(inserted.trigger).success).toBe(true);
    expect(() => draftOwner.insertWorkflowStarterExample(draftWith([step('existing')]), example)).toThrow('workflow_starter_requires_session');
  });
  it('binds a daily summary to its selected session on a schedule without relying on a firing origin', () => {
    const example = WORKFLOW_STARTER_EXAMPLES_V1.find((entry) => entry.key === 'daily-summary-in-session')!;
    const selected = materializeWorkflowStarterExample(example, { session: { serverId: 'portable-home', sessionId: 'session-a', machineId: 'machine-a' }, timezone: 'Europe/Zurich' });
    if (selected.status !== 'ready') throw new Error('Expected materialized example');
    const inserted = draftOwner.insertWorkflowStarterExample(draftWith([step('existing')]), selected.example);
    expect(inserted.trigger).toMatchObject({ kind: 'schedule', schedule: { timezone: 'Europe/Zurich' } });
    expect(inserted.draft.blocks[1]).toMatchObject({ execution: { conversation: { kind: 'existing_session', sessionId: 'session-a', machineId: 'machine-a' } } });
    if (inserted.draft.blocks[1]?.kind !== 'step') throw new Error('Expected ordinary summary step');
    expect(inserted.draft.blocks[1].execution).not.toHaveProperty('engine');
    expect(inserted.draft.blocks[1].execution).not.toHaveProperty('permissionMode');
    expect(inserted.draft.defaults.conversation).toBeUndefined();
    expect(AutomationTriggerDefinitionInputSchema.safeParse(inserted.trigger).success).toBe(true);
    expect(example.definition.defaults.conversation).toEqual({ kind: 'origin_session' });
  });
  it('materializes editable memory upkeep in the current Bot session with its normal model and permissions', () => {
    const example = WORKFLOW_STARTER_EXAMPLES_V1.find((entry) => entry.key === 'memory-upkeep-in-session');
    expect(example).toBeDefined();
    if (!example) throw new Error('Missing memory upkeep template');
    const selected = materializeWorkflowStarterExample(example, {
      session: { serverId: 'portable-home', sessionId: 'bot-session', machineId: 'bot-machine' }, timezone: 'Europe/Zurich',
    });
    if (selected.status !== 'ready') throw new Error('Expected materialized upkeep');
    const inserted = draftOwner.insertWorkflowStarterExample(draftWith([{ ...step('existing'), execution: {
      conversation: { kind: 'existing_session', sessionId: 'prior-session', machineId: 'prior-machine' },
    } }]), selected.example);
    expect(inserted.trigger).toMatchObject({ kind: 'schedule', enabled: true, schedule: { timezone: 'Europe/Zurich' } });
    expect(inserted.sessionTarget).toEqual({ serverId: 'portable-home', sessionId: 'bot-session', machineId: 'bot-machine' });
    const upkeep = inserted.draft.blocks[1];
    expect(upkeep).toMatchObject({ kind: 'step', execution: {
      conversation: { kind: 'existing_session', sessionId: 'bot-session', machineId: 'bot-machine' },
    } });
    if (upkeep?.kind !== 'step') throw new Error('Expected ordinary agent step');
    expect(upkeep.execution).not.toHaveProperty('engine');
    expect(upkeep.execution).not.toHaveProperty('permissionMode');
    expect(upkeep.document.text).toContain('memory.remember');
    expect(upkeep.document.text).toContain('memory.update');
    expect(upkeep.document.text).toContain('memory.forget');
    expect(validateWorkflowEditorDraft(inserted.draft).issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    expect(WorkflowDefinitionV1Schema.safeParse(example.definition).success).toBe(true);
  });
  it('assigns a stable id at object creation so no block enters the optional-id dialect', () => {
    const first = createWorkflowBlock('step', new Set<string>());
    expect(first.id).toBe('step-1');
    const second = createWorkflowBlock('step', new Set([first.id]));
    expect(second.id).toBe('step-2');
  });

  it('creates a parallel group with two distinct branch ids and explicit failure policy', () => {
    const block = createWorkflowBlock('parallel', new Set<string>());
    expect(block.kind).toBe('parallel');
    if (block.kind !== 'parallel') throw new Error('unreachable');
    expect(block.failurePolicy).toBe('fail_stop');
    expect(new Set(block.branches.map((branch) => branch.id)).size).toBe(2);
  });

  it('never reuses an id already taken anywhere in the draft', () => {
    const draft = draftWith([createWorkflowBlock('parallel', new Set<string>())]);
    const taken = collectWorkflowBlockIds(draft);
    const next = createWorkflowBlock('step', taken);
    expect(taken.has(next.id)).toBe(false);
  });
});

describe('workflow block list addressing', () => {
  const parallel = createWorkflowBlock('parallel', new Set<string>());
  const draft = draftWith([step('analyze'), parallel, step('publish')]);

  it('finds the owning list of a nested block', () => {
    if (parallel.kind !== 'parallel') throw new Error('unreachable');
    const nested = parallel.branches[0]!.blocks[0]!;
    expect(findWorkflowBlockListRef(draft, nested.id)).toEqual({
      kind: 'parallelBranch',
      parallelId: parallel.id,
      branchId: parallel.branches[0]!.id,
    });
    expect(findWorkflowBlockListRef(draft, 'analyze')).toEqual({ kind: 'root' });
  });

  it('walks evaluator steps as addressable blocks', () => {
    const loop: WorkflowBlock = {
      kind: 'loop',
      id: 'judge',
      repetition: {
        kind: 'evaluate',
        maxIterations: 2,
        history: 'latest',
        evaluator: { ...step('judge-step'), result: { kind: 'decision', decisions: ['continue', 'stop'] } },
      },
      body: [step('work')],
    };
    const ids = walkWorkflowBlocks([loop]).map((block) => block.id);
    expect(ids).toContain('judge-step');
    expect(findWorkflowBlock(draftWith([loop]), 'judge-step')).not.toBeNull();
  });
});

describe('workflow structural editing', () => {
  it('inserts after the requested anchor inside the requested scope', () => {
    const parallel = createWorkflowBlock('parallel', new Set<string>());
    if (parallel.kind !== 'parallel') throw new Error('unreachable');
    const branchId = parallel.branches[0]!.id;
    const draft = draftWith([step('analyze'), parallel]);
    const inserted = insertWorkflowBlock(draft, {
      list: { kind: 'parallelBranch', parallelId: parallel.id, branchId },
      block: step('extra'),
    });
    const nextParallel = findWorkflowBlock(inserted, parallel.id);
    if (nextParallel?.kind !== 'parallel') throw new Error('unreachable');
    expect(nextParallel.branches[0]!.blocks.map((block) => block.id)).toEqual([
      parallel.branches[0]!.blocks[0]!.id,
      'extra',
    ]);
  });

  it('patches one row in a 100-step draft without replacing any untouched subtree', () => {
    const blocks = Array.from({ length: 100 }, (_unused, index) => step(`step-${index}`));
    const draft = draftWith(blocks);

    const edited = setWorkflowStepText(draft, 'step-50', 'edited prompt');

    expect(edited.blocks).not.toBe(draft.blocks);
    expect(edited.blocks[50]).not.toBe(draft.blocks[50]);
    for (let index = 0; index < draft.blocks.length; index += 1) {
      if (index === 50) continue;
      expect(edited.blocks[index], `step-${index}`).toBe(draft.blocks[index]);
    }
  });

  it('returns the same draft when an update changes nothing', () => {
    const draft = draftWith([step('analyze', 'same')]);
    expect(setWorkflowStepText(draft, 'analyze', 'same')).toBe(draft);
    expect(updateWorkflowBlock(draft, 'missing', (block) => block)).toBe(draft);
  });

  it('reorders without changing ids so references survive the move', () => {
    const draft = draftWith([step('a'), step('b'), step('c')]);
    const moved = moveWorkflowBlock(draft, 'c', 'up');
    expect(moved.blocks.map((block) => block.id)).toEqual(['a', 'c', 'b']);
    expect(findWorkflowBlock(moved, 'c')).toEqual(findWorkflowBlock(draft, 'c'));
    expect(moveWorkflowBlock(draft, 'a', 'up')).toBe(draft);
  });

  it('moves a block into the container above it and back out after that container', () => {
    const loop = createWorkflowBlock('loop', new Set<string>());
    const draft = draftWith([loop, step('after')]);
    const nested = moveWorkflowBlock(draft, 'after', 'in');
    expect(nested.blocks.map((block) => block.id)).toEqual([loop.id]);
    expect(findWorkflowBlockListRef(nested, 'after')).toEqual({ kind: 'loopBody', loopId: loop.id });

    const lifted = moveWorkflowBlock(nested, 'after', 'out');
    expect(lifted.blocks.map((block) => block.id)).toEqual([loop.id, 'after']);
  });

  it('generates blocks whose only departure from the strict definition schema is the unauthored prompt', () => {
    const kinds = ['step', 'parallel', 'loop', 'if'] as const;
    const asDefinition = (draft: WorkflowEditorDraft) => ({
      version: 1,
      inputs: draft.inputs,
      defaults: draft.defaults,
      blocks: draft.blocks,
    });
    for (const kind of kinds) {
      const generated = draftWith([createWorkflowBlock(kind, new Set<string>())]);

      // A generated step is deliberately unauthored, and the canonical document
      // schema requires a non-empty prompt. That rejection is the contract the
      // editor surfaces as `prompt_required` — so it must be the ONLY reason a
      // freshly generated block is not yet a definition, and it must be
      // reported against the step's own document text.
      const unauthored = WorkflowDefinitionV1Schema.safeParse(asDefinition(generated));
      expect(unauthored.success).toBe(false);
      const issuePaths = unauthored.success
        ? []
        : unauthored.error.issues.map((issue) => issue.path.join('.'));
      expect(issuePaths.length).toBeGreaterThan(0);
      expect(issuePaths.every((path) => path.endsWith('document.text'))).toBe(true);

      const authored = walkWorkflowBlocks(generated.blocks)
        .filter((block) => block.kind === 'step')
        .reduce(
          (draft, block) => setWorkflowStepText(draft, block.id, `${block.id} prompt`),
          generated,
        );
      expect(WorkflowDefinitionV1Schema.safeParse(asDefinition(authored)).success).toBe(true);
    }
  });

  it('removal clears a final output that named the removed block and reports the removed block', () => {
    const draft = setWorkflowFinalOutput(draftWith([step('a'), step('b')]), {
      kind: 'result',
      producer: { blockId: 'b', scope: { kind: 'current' } },
      path: [],
    });
    const result = removeWorkflowBlock(draft, 'b');
    expect(result.removed?.id).toBe('b');
    expect(result.draft).not.toHaveProperty('finalOutput');
    expect(result.draft.blocks.map((block) => block.id)).toEqual(['a']);
  });

  it('removal leaves an unrelated final output intact', () => {
    const draft = setWorkflowFinalOutput(draftWith([step('a'), step('b')]), {
      kind: 'result',
      producer: { blockId: 'a', scope: { kind: 'current' } },
      path: [],
    });
    const result = removeWorkflowBlock(draft, 'b');
    expect(result.draft.finalOutput?.producer.blockId).toBe('a');
  });

  it('relocating the selected final-output producer keeps the selection, in and back out', () => {
    const loop = createWorkflowBlock('loop', new Set<string>());
    const draft = setWorkflowFinalOutput(draftWith([loop, step('after')]), {
      kind: 'result',
      producer: { blockId: 'after', scope: { kind: 'current' } },
      path: [],
    });

    const nested = moveWorkflowBlock(draft, 'after', 'in');
    expect(findWorkflowBlockListRef(nested, 'after')).toEqual({ kind: 'loopBody', loopId: loop.id });
    expect(nested.finalOutput?.producer.blockId).toBe('after');

    const lifted = moveWorkflowBlock(nested, 'after', 'out');
    expect(lifted.blocks.map((block) => block.id)).toEqual([loop.id, 'after']);
    expect(lifted.finalOutput?.producer.blockId).toBe('after');
  });
});

describe('the Result follows the last step until another is chosen', () => {
  const reported = (draft: WorkflowEditorDraft) => draft.finalOutput?.producer.blockId;
  const result = (blockId: string, path: readonly string[] = []) => ({ kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path: [...path] });

  it('moves to an added last step, and back when that step is removed', () => {
    const fresh = createWorkflowEditorDraft({ draftId: 'draft-1' });
    const first = fresh.blocks[0]!.id;
    const inserted = draftOwner.insertWorkflowEditorBlock(fresh, { request: { kind: 'step' }, list: { kind: 'root' }, index: 1 });
    const added = draftOwner.followLastWorkflowStep(fresh, inserted.draft);
    expect(reported(added)).toBe(inserted.block.id);
    expect(reported(draftOwner.followLastWorkflowStep(added, removeWorkflowBlock(added, inserted.block.id).draft))).toBe(first);
  });

  it('keeps a chosen earlier step, a chosen field and a chosen "nothing"', () => {
    for (const finalOutput of [result('a'), result('b', ['summary']), null]) {
      const before = setWorkflowFinalOutput(draftWith([step('a'), step('b')]), finalOutput);
      const after = insertWorkflowBlock(before, { list: { kind: 'root' }, block: step('c') });
      expect(draftOwner.followLastWorkflowStep(before, after)).toBe(after);
    }
  });

  it('keeps the result an edit chooses itself, and stays put when the last step is unchanged', () => {
    const before = setWorkflowFinalOutput(draftWith([step('a'), step('b')]), result('b'));
    const chosen = setWorkflowFinalOutput(insertWorkflowBlock(before, { list: { kind: 'root' }, block: step('c') }), result('a'));
    expect(draftOwner.followLastWorkflowStep(before, chosen)).toBe(chosen);
    const loop = insertWorkflowBlock(before, { list: { kind: 'root' }, block: createWorkflowBlock('loop', new Set(['a', 'b'])) });
    expect(reported(draftOwner.followLastWorkflowStep(before, loop))).toBe('b');
  });
});

describe('previous-result default at the insertion point', () => {
  it('names the step immediately before the insertion point in the same scope', () => {
    const draft = draftWith([step('analyze'), step('implement')]);
    expect(resolvePreviousResultInputForInsertion(draft, { list: { kind: 'root' }, afterBlockId: 'analyze' }))
      .toEqual({ kind: 'result', producer: { blockId: 'analyze', scope: { kind: 'current' } }, path: [] });
    expect(resolvePreviousResultInputForInsertion(draft, { list: { kind: 'root' } }))
      .toEqual({ kind: 'result', producer: { blockId: 'implement', scope: { kind: 'current' } }, path: [] });
  });

  it('resolves inside the nested scope the insertion actually targets', () => {
    const loop = createWorkflowBlock('loop', new Set<string>());
    if (loop.kind !== 'loop') throw new Error('unreachable');
    const bodyStepId = loop.body[0]!.id;
    const draft = draftWith([step('outer'), loop]);
    expect(resolvePreviousResultInputForInsertion(draft, { list: { kind: 'loopBody', loopId: loop.id } }))
      .toEqual({ kind: 'result', producer: { blockId: bodyStepId, scope: { kind: 'current' } }, path: [] });
  });

  it('supplies no default when the previous block is not one unambiguous producer', () => {
    const parallel = createWorkflowBlock('parallel', new Set<string>());
    const draft = draftWith([parallel]);
    expect(resolvePreviousResultInputForInsertion(draft, { list: { kind: 'root' } })).toBeNull();
    expect(resolvePreviousResultInputForInsertion(draftWith([]), { list: { kind: 'root' } })).toBeNull();
  });
});

describe('workflow override semantics', () => {
  it('records an override equal to the current default as an explicit override', () => {
    const base = setWorkflowDefaultField(draftWith([step('a')]), 'permissionMode', 'default');
    const overridden = setWorkflowStepExecutionField(base, 'a', 'permissionMode', 'default');
    const block = overridden.blocks[0] as WorkflowStep;
    expect(block.execution).toEqual({ permissionMode: 'default' });
  });

  it('removes the override, and then the empty execution object, when the step inherits again', () => {
    const base = setWorkflowStepExecutionField(draftWith([step('a')]), 'a', 'profileId', 'reviewer');
    const inherited = setWorkflowStepExecutionField(base, 'a', 'profileId', undefined);
    expect(inherited.blocks[0]).not.toHaveProperty('execution');
  });

  it('keeps an explicit null override distinct from inheritance', () => {
    const draft = setWorkflowStepExecutionField(draftWith([step('a')]), 'a', 'profileId', null);
    const block = draft.blocks[0] as WorkflowStep;
    expect(block.execution).toEqual({ profileId: null });
    expect(Object.hasOwn(block.execution ?? {}, 'profileId')).toBe(true);
  });

  /**
   * An authored timeout is an explicit observation deadline; omission means no
   * workflow deadline. The draft records exactly the value chosen and removes
   * the key on clear, so a saved definition never carries a default duration.
   */
  it('records an explicit step timeout and omits the key entirely when cleared', () => {
    const base = draftWith([step('a')]);
    const withTimeout = setWorkflowStepTimeout(base, 'a', 90_000);
    expect((withTimeout.blocks[0] as WorkflowStep).timeoutMs).toBe(90_000);
    expect(WorkflowDefinitionV1Schema.safeParse({
      version: 1, inputs: [], defaults: {}, blocks: withTimeout.blocks,
    }).success).toBe(true);

    const cleared = setWorkflowStepTimeout(withTimeout, 'a', undefined);
    expect(cleared.blocks[0]).not.toHaveProperty('timeoutMs');
    expect(setWorkflowStepTimeout(base, 'a', undefined)).toBe(base);
    expect(setWorkflowStepTimeout(withTimeout, 'a', 90_000)).toBe(withTimeout);
  });

  it('removes a workflow default without disturbing the rest', () => {
    const draft = setWorkflowDefaultField(
      setWorkflowDefaultField(draftWith([step('a')]), 'profileId', 'reviewer'),
      'permissionMode',
      'read_only',
    );
    const cleared = setWorkflowDefaultField(draft, 'profileId', undefined);
    expect(cleared.defaults).toEqual({ permissionMode: 'read_only' });
  });
});

describe('workflow editor view state', () => {
  it('moves selection to a surviving meaningful control after a removal', () => {
    const draft = draftWith([step('a'), step('b'), step('c')]);
    expect(resolveSelectionAfterRemoval({ draftBeforeRemoval: draft, removedBlockId: 'b' })).toBe('c');
    expect(resolveSelectionAfterRemoval({ draftBeforeRemoval: draft, removedBlockId: 'c' })).toBe('b');

    const loop = createWorkflowBlock('loop', new Set<string>());
    if (loop.kind !== 'loop') throw new Error('unreachable');
    const onlyChild = loop.body[0]!.id;
    const nestedDraft = draftWith([loop]);
    expect(resolveSelectionAfterRemoval({ draftBeforeRemoval: nestedDraft, removedBlockId: onlyChild }))
      .toBe(loop.id);

    // A step's own "If it fails" list hands selection back to its step; an end list has no owner to return to.
    const failing = { ...draftWith([{ ...step('work'), onFailure: { then: 'stop' as const, steps: [step('rescue')] } }]),
      alwaysAtEnd: [step('cleanup')] };
    expect(resolveSelectionAfterRemoval({ draftBeforeRemoval: failing, removedBlockId: 'rescue' })).toBe('work');
    expect(resolveSelectionAfterRemoval({ draftBeforeRemoval: failing, removedBlockId: 'cleanup' })).toBeNull();
  });
});
