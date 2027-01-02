import { describe, expect, it } from 'vitest';

import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from './workflowV1.js';
import { createRecoveredWorkflowInvocationProgress } from '../actions/executor/workflowInvocationRecoveryProgress.js';
import { workflowSequenceKeyV1 } from './workflowDefinitionEditV1.js';
import { WorkflowMaterializedLeafV1Schema } from './workflowDefinitionV1.js';
import { readWorkflowRunRemainingPiecesV1, type WorkflowInvocationBindingRowV1 } from './workflowInvocationStructureV1.js';
import { encodeWorkflowRunDefinitionRevisionV1, type WorkflowCheckpointEnvelopeV1, type WorkflowRunSequenceCursorV1 } from './workflowProgressV1.js';
import { compareWorkflowRunDefinitionRevisionV1, createWorkflowRunRevisionHistoryV1, keepsWorkflowRunStepsV1, initializeWorkflowRunSequenceCursorV1, readWorkflowRunLegacySequenceBoundaryV1, selectWorkflowRunSequenceCursorV1, selectWorkflowRunSequenceRevisionV1, projectWorkflowRunDefinitionRevisionV1, projectWorkflowRunEditedLeafV1, WorkflowRunRevisionV1Schema } from './workflowRunRevisionV1.js';

const accepted = WorkflowDefinitionV1Schema.parse({
  version: 1,
  inputs: [],
  defaults: {},
  blocks: [{
    kind: 'loop', id: 'batch', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'fail_stop',
      items: { kind: 'literal', value: ['first', 'second'] } },
    body: [{
      kind: 'step', id: 'first', document: { text: 'Original', references: [], attachments: [] },
      input: [{ kind: 'item', field: 'value' }], retry: { maxAttempts: 2, allowSideEffects: true },
    }, {
      kind: 'step', id: 'second', document: { text: 'Original', references: [], attachments: [] },
    }],
  }],
});

function loopFixture() {
  const block = accepted.blocks[0];
  if (block?.kind !== 'loop') throw new Error('Expected the batch');
  const step = block.body[0];
  if (step?.kind !== 'step') throw new Error('Expected the editable step');
  return { block, step };
}

describe('accepted Workflow Run settings revisions', () => {
  it('clears omitted launch choices from the frozen leaf', () => {
    const leaf = WorkflowMaterializedLeafV1Schema.parse({
      sourceKey: '$root', blockId: 'first', kind: 'step',
      authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' }, selection: { permissionMode: 'default', profileId: 'old-profile' },
    });
    const updated = projectWorkflowRunEditedLeafV1(leaf, { sourceKey: '$root', blockId: 'first', selection: {} });
    expect(updated.selection).toMatchObject({ permissionMode: 'default' });
    expect(updated.selection).not.toHaveProperty('profileId');
  });

  it('round-trips approved settings by block id inside the original frame', () => {
    const { block, step } = loopFixture();
    const definition = { ...accepted, blocks: [{ ...block, body: [{
      ...step, document: { ...step.document, text: 'Edited' }, retry: { maxAttempts: 3, allowSideEffects: true as const },
    }, block.body[1]!] }] };
    const delta = compareWorkflowRunDefinitionRevisionV1(accepted, definition);
    expect(delta).toMatchObject({ kind: 'settings', steps: [{ blockId: step.id, kind: 'step' }] });
    if (delta.kind !== 'settings') throw new Error('Expected a settings-only revision');
    expect(projectWorkflowRunDefinitionRevisionV1(accepted, delta.steps)).toEqual(definition);
  });

  it('keeps stable slots on a move and refuses changes to a repetition source or to original inputs', () => {
    const { block, step } = loopFixture();
    expect(compareWorkflowRunDefinitionRevisionV1(accepted, { ...accepted,
      blocks: [{ ...block, body: [...block.body].reverse() }] })).toMatchObject({ kind: 'settings',
      structure: [{ members: [{ blockId: 'second', slot: 1 }, { blockId: 'first', slot: 0 }] }],
    });
    expect(compareWorkflowRunDefinitionRevisionV1(accepted, { ...accepted,
      blocks: [{ ...block, body: [block.body[1]!] }, step] })).toEqual({ kind: 'unsupported_change' });
    expect(compareWorkflowRunDefinitionRevisionV1(accepted, { ...accepted,
      blocks: [{ ...block, body: [{ ...step, input: [] }, block.body[1]!] }] })).toEqual({ kind: 'unsupported_change' });
    if (block.repetition.kind !== 'items') throw new Error('Expected an item loop');
    expect(compareWorkflowRunDefinitionRevisionV1(accepted, { ...accepted,
      blocks: [{ ...block, repetition: { ...block.repetition, items: { kind: 'literal', value: ['different'] } } }] }))
      .toEqual({ kind: 'unsupported_change' });
  });

  it('rewords a Run that holds a Saved Secret while preserving its secret and trigger bindings', () => {
    const { block, step } = loopFixture();
    const secret = { v: 1, bindings: { API_KEY: { ref: 'happier:shared-secret:v1:key', revision: 1 } } };
    const at = (first: object, ...added: object[]) => WorkflowDefinitionV1Schema.parse({ ...accepted,
      blocks: [{ ...block, body: [{ ...step, ...first }, block.body[1]!, ...added] }] });
    const held = at({ execution: { secretReferenceOverlay: secret } });
    const document = { ...step.document, text: 'Edited' };
    expect(compareWorkflowRunDefinitionRevisionV1(held, at({ document, execution: { secretReferenceOverlay: secret } })))
      .toMatchObject({ kind: 'settings', steps: [{ blockId: 'first', instructions: 'Edited' }] });
    for (const edited of [
      at({ execution: { secretReferenceOverlay: { v: 1, bindings: { OTHER_KEY: secret.bindings.API_KEY } } } }),
      at({ document }),
      at({ execution: {} }, { ...step, id: 'added', execution: { secretReferenceOverlay: secret } }),
      { ...held, defaults: { ...held.defaults, secretReferenceOverlay: secret } },
      { ...held, triggers: [{ kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'] }] },
    ]) expect(compareWorkflowRunDefinitionRevisionV1(held, edited as typeof held)).toEqual({ kind: 'unsupported_change' });
    expect(compareWorkflowRunDefinitionRevisionV1(accepted, held)).toEqual({ kind: 'unsupported_change' });
  });

  it('keeps what an Agent wrote marked after a person edits something else in the step', () => {
    const at = (blocks: readonly object[]) => WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks });
    const command = (id: string, stdin: string, timeoutMs?: number) => ({ kind: 'action', id, actionId: 'webhooks.call', timeoutMs,
      input: { url: { kind: 'literal', value: 'https://example.test/first' }, body: { kind: 'literal', value: stdin } } });
    const versions = [at([command('held', 'original'), command('reset', 'original')]),
      at([command('held', 'agent'), command('reset', 'agent'), command('added', 'agent')]),
      at([command('held', 'agent', 120_000), command('reset', 'person'), command('added', 'agent', 120_000)])];
    const history = createWorkflowRunRevisionHistoryV1(async () => { throw new Error('Unexpected revision load'); });
    versions.slice(1).forEach((definition, index) => {
      const delta = compareWorkflowRunDefinitionRevisionV1(versions[index]!, definition, history.readStructures(index), versions[0]!);
      if (delta.kind !== 'settings') throw new Error('Expected supported edits');
      history.remember(index + 1, WorkflowRunRevisionV1Schema.parse({ requestDigest: 'a'.repeat(43), materializedLeaves: [],
        settings: delta.steps, ...(delta.structure ? { structure: delta.structure } : {}), ...(index === 0 ? { agentEdited: true } : {}) }));
    });
    expect(['held', 'reset', 'added'].map(id => history.readChanges(2, '$root', id).agentEdited)).toEqual([true, false, true]);
  });

  describe('what an Agent keeps of a Run the person said yes to', () => {
    const at = (...blocks: readonly object[]) => WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks });
    const document = { text: 'Look at this', references: [], attachments: [] };
    const step = (id: string, more: object = {}) => ({ kind: 'step', id, document, ...more });
    const wait = (more: object = {}) => ({ kind: 'wait', id: 'ask', document, onFailure: { then: 'continue' }, ...more });
    const added = { input: [{ kind: 'result', producer: { blockId: 'added', scope: { kind: 'current' } }, path: [] }] };
    const until = (maxIterations: number, ...body: readonly object[]) => ({ kind: 'loop', id: 'again', body, repetition: {
      kind: 'until', maxIterations, stopWhen: { kind: 'compare', operator: 'eq', left: { kind: 'result', producer: { blockId: 'draft', scope: { kind: 'current' } }, path: [] }, right: { kind: 'literal', value: 'done' } } } });

    const start = at(step('first'), until(3, step('draft')), wait(), step('deploy'));

    it.each([
      ['adds and changes steps', start, at(step('first', { timeoutMs: 1 }), step('added'), until(4, step('draft')), wait(), step('deploy', { timeoutMs: 1 })), true],
      ['leaves a step out', start, at(until(3, step('draft')), wait(), step('deploy')), false],
      ['leaves the stop out', start, at(step('first'), until(3, step('draft')), step('deploy')), false],
      ['moves a step', start, at(step('first'), until(3, step('draft')), step('deploy'), wait()), false],
      ['gives the stop another input', start, at(step('first'), until(3, step('draft')), step('added'), wait(added), step('deploy')), false],
      ['changes a step that pauses for review', at(step('draft', { pauseForReview: true })), at(step('draft', { pauseForReview: true, timeoutMs: 1 })), false],
      ['lowers the rounds of a repetition', start, at(step('first'), until(1, step('draft')), wait(), step('deploy')), false],
    ] as const)('an edit that %s', (_name, current, edited, kept) => {
      expect(compareWorkflowRunDefinitionRevisionV1(current, edited)).toMatchObject({ kind: 'settings' });
      expect(keepsWorkflowRunStepsV1(current, edited)).toBe(kept);
    });
  });

  it('refuses creating side-effect retry consent inside a running Workflow', () => {
    const { block, step } = loopFixture();
    const noConsent = { ...accepted, blocks: [{ ...block, body: [{ ...step, retry: { maxAttempts: 1 } }, block.body[1]!] }] };
    expect(compareWorkflowRunDefinitionRevisionV1(noConsent, accepted)).toEqual({ kind: 'unsupported_change' });
  });

  it('round-trips JSON literals without changing Action identity, inputs or retry consent', () => {
    const input = {
      url: { kind: 'literal', value: 'https://example.test/first' },
      body: { kind: 'literal', value: ['first', { n: 1 }] },
      reference: { kind: 'input', name: 'token' },
    };
    const at = (action: object) => WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'action', id: 'send', actionId: 'webhooks.call', input, ...action,
    }] });
    const original = at({});
    const changed = at({ input: { ...input, body: { kind: 'literal', value: { next: [1, null] } } } });
    const delta = compareWorkflowRunDefinitionRevisionV1(original, changed);
    expect(delta).toMatchObject({ kind: 'settings', steps: [{ kind: 'action', blockId: 'send',
      literalInputs: { body: { next: [1, null] } } }] });
    if (delta.kind !== 'settings') throw new Error('Expected the literal edit');
    expect(projectWorkflowRunDefinitionRevisionV1(original, delta.steps)).toEqual(changed);
    for (const edit of [
      { input: { ...input, extra: { kind: 'literal', value: 1 } } },
      { input: { url: input.url, body: input.body } },
      { input: { ...input, reference: { kind: 'literal', value: 'token' } } },
      { input: { ...input, body: { kind: 'input', name: 'token' } } },
      { input: { ...input, reference: { kind: 'input', name: 'elsewhere' } } },
      { actionId: 'session.stop' },
      { retry: { maxAttempts: 2, allowSideEffects: true } },
    ]) expect(compareWorkflowRunDefinitionRevisionV1(original, at(edit))).toEqual({ kind: 'unsupported_change' });
    for (const extra of [{ input: { body: 'Something else' } }, { actionId: 'session.stop' }]) {
      expect(WorkflowRunRevisionV1Schema.safeParse({ requestDigest: 'a'.repeat(43), materializedLeaves: [],
        settings: [{ kind: 'action', blockId: 'send', ...extra }] }).success).toBe(false);
    }
  });

  it('round-trips an Action timeout without rewriting its input or retry settings', () => {
    const at = (action: object) => WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'action', id: 'send', actionId: 'session.message.send',
      input: { sessionId: { kind: 'literal', value: 'lead' }, message: { kind: 'literal', value: 'Done' } }, ...action,
    }] });
    const original = at({});
    expect(compareWorkflowRunDefinitionRevisionV1(original, at({ timeoutMs: 60_000 }))).toEqual({ kind: 'settings',
      steps: [{ kind: 'action', blockId: 'send', timeoutMs: 60_000, maxAttempts: undefined }] });
  });
});

type Order = readonly string[];
type Cursor = WorkflowRunSequenceCursorV1;
const modelKey = workflowSequenceKeyV1('$root', 'body');
const modelBlock = (id: string) => ({
  kind: 'step' as const, id, input: [], document: { text: id, references: [], attachments: [] }, result: { kind: 'text' as const },
});
const modelDefinition = (order: Order): WorkflowDefinitionV1 => ({ version: 1, inputs: [], defaults: {}, blocks: order.map(modelBlock) });

function modelEdits(order: Order, inserted: string): Order[] {
  const targets = new Map<string, Order>();
  const addTarget = (target: Order) => targets.set(target.join(','), target);
  for (let at = 0; at <= order.length; at++) addTarget([...order.slice(0, at), inserted, ...order.slice(at)]);
  for (const [from, id] of order.entries()) {
    const rest = order.filter(member => member !== id);
    addTarget(rest);
    for (let to = 0; to < order.length; to++) {
      if (from !== to) addTarget([...rest.slice(0, to), id, ...rest.slice(to)]);
    }
  }
  return [...targets.values()];
}

function modelHistory(original: Order, changes: readonly Order[], wrap = modelDefinition) {
  const definition = wrap(original);
  const history = createWorkflowRunRevisionHistoryV1(async () => { throw new Error('Unexpected revision load'); });
  const slots = new Map(original.map((id, slot) => [id, slot]));
  let previous = definition;
  for (const [index, order] of changes.entries()) {
    const target = wrap(order);
    const change = compareWorkflowRunDefinitionRevisionV1(previous, target, history.readStructures(index), definition);
    if (change.kind !== 'settings' || !change.structure) throw new Error('Expected a structural Run edit');
    history.remember(index + 1, { requestDigest: 'a'.repeat(43), settings: [], materializedLeaves: [], structure: change.structure });
    for (const member of change.structure[0]!.members) slots.set(member.blockId, member.slot);
    previous = target;
  }
  return { definition, history, slots, changes, original };
}

function modelApply(before: Order, target: Order, passed: Order, ahead: Order, held: string | undefined) {
  // For a one-member addition all retained members are unchanged. Moves and
  // omissions introduce no IDs, so newly eligible members need no move inference.
  const pinned = held === undefined ? [] : [held];
  const pending = ahead.filter(id => id !== held && target.includes(id));
  const lastHandled = [...passed, ...pinned].filter(id => target.includes(id)).at(-1);
  const boundary = lastHandled === undefined ? -1 : target.indexOf(lastHandled);
  return [...pinned, ...target.filter((id, index) => pending.includes(id) || !before.includes(id)
    && (index > boundary || target.slice(0, index).some(prior => pending.includes(prior))))];
}

function modelRows(slots: ReadonlyMap<string, number>, completed: Order, held?: string, retry?: string, skipped?: string) {
  const rows = new Map<number, WorkflowInvocationBindingRowV1>();
  for (const id of new Set([...completed, ...(held ? [held] : [])])) {
    const slot = slots.get(id)!;
    const lifecycle = id === retry || id === held && !completed.includes(id) ? 'running' : id === skipped ? 'skipped' : 'completed';
    const attempt = id === retry ? '1' : '0';
    rows.set(slot, {
      index: { id, runId: 'run', parentRecordId: 'root', memberOrdinal: String(slot), attempt, sequence: String(slot + 1),
        lifecycle, contentRevision: '0', createdAt: '', updatedAt: '' },
      progress: { kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: id, attempt,
        invocationPath: { blockId: id, scope: [] }, blockKind: 'step', definitionRevision: encodeWorkflowRunDefinitionRevisionV1(0) },
    });
  }
  return rows;
}

function modelSelect(model: ReturnType<typeof modelHistory>, through: number, rows: ReturnType<typeof modelRows>,
  nextSlot: number, cursor: Cursor | undefined) {
  const edited = model.history.readEditedSequence(through, modelKey, model.definition.blocks);
  if (!edited) throw new Error('Expected an edited order');
  const retained = new Map([...rows].map(([slot, row]) => [slot, row.index]));
  const held = new Set([...rows].filter(([slot, row]) => row.index.lifecycle === 'running' || slot === nextSlot).map(([slot]) => slot));
  return selectWorkflowRunSequenceCursorV1(edited, {
    cursor: cursor ?? initializeWorkflowRunSequenceCursorV1(edited, retained, held, nextSlot), retained, held,
  });
}

it('says which steps a change put in another place, apart from the ones it took in or left out', () => {
  const { definition, history } = modelHistory(['A', 'B', 'C', 'D'], [['C', 'A', 'B', 'D'], ['C', 'B', 'E', 'D']]);
  expect(history.projectHistory(2, definition)).toEqual([
    { revision: 1, blockIds: ['C'], movedBlockIds: ['C'] },
    { revision: 2, blockIds: ['A', 'E'], omittedBlockIds: ['A'] },
  ]);
});

it.each([
  ['one step down by one', ['B', 'A', 'C', 'D'], ['B', 'A']],
  ['one step over two places', ['B', 'C', 'A', 'D'], ['A']],
  ['two pairs', ['B', 'A', 'D', 'C'], ['B', 'A', 'D', 'C']],
  ['a pair around an added step', ['B', 'E', 'A', 'C', 'D'], ['B', 'A']],
])('names both steps only where two neighbours changed places: %s', (_name, order, moved) => {
  const { definition, history } = modelHistory(['A', 'B', 'C', 'D'], [order]);
  expect(history.projectHistory(1, definition)[0]?.movedBlockIds).toEqual(moved);
});

it('leaves a skipped omitted member out of the first cursor', () => {
  const model = modelHistory(['b', 'a', 'h', 'd', 'e'], [['b', 'h', 'd', 'e'], ['b', 'h', 'e', 'd']]);
  const rows = modelRows(model.slots, ['b', 'a'], 'h', undefined, 'a');
  const selected = modelSelect(model, 2, rows, model.slots.get('h')!, undefined);
  expect(selected).toMatchObject({ passed: ['b'], ahead: ['h', 'e', 'd'] });
});

it('enumerates edit arrivals, retry and restart in short Workflow sequences', async () => {
  const failures = new Map<string, unknown>();
  const fail = (kind: string, context: unknown) => {
    if (!failures.has(kind)) failures.set(kind, context);
  };
  const same = (left: Order, right: Order) => left.join(',') === right.join(',');
  for (const original of [['a', 'b', 'c'], ['a', 'b', 'c', 'd']]) {
    for (const first of modelEdits(original, 'x')) {
      for (const second of [undefined, ...modelEdits(first, 'y')]) {
        const changes = second ? [first, second] : [first];
        const model = modelHistory(original, changes);
        for (let firstAt = 0; firstAt <= original.length; firstAt++) {
          const firstPassed = original.slice(0, firstAt);
          for (const firstHeld of [undefined, original[firstAt]]) {
            const firstAhead = modelApply(original, first, firstPassed, original.slice(firstAt), firstHeld);
            const firstEdited = model.history.readEditedSequence(1, modelKey, model.definition.blocks);
            const firstSelected = second && firstEdited?.firstMove !== undefined
              ? modelSelect(model, 1, modelRows(model.slots, firstPassed, firstHeld), firstAt, undefined)
              : undefined;
            if (firstSelected && (!same(firstSelected.passed, firstPassed) || !same(firstSelected.ahead, firstAhead))) {
              fail('first order', { original, first, firstAt, firstHeld, firstPassed, firstAhead, firstSelected });
            }
            for (let secondAt = 0; secondAt <= (second ? firstAhead.length : 0); secondAt++) {
              const passed = [...firstPassed, ...firstAhead.slice(0, secondAt)];
              const before = firstAhead.slice(secondAt);
              for (const held of second && !(firstHeld && secondAt === 0) ? [undefined, before[0]] : [firstHeld]) {
                const expected = second ? modelApply(first, second, passed, before, held) : firstAhead;
                const edit = model.history.readEditedSequence(changes.length, modelKey, model.definition.blocks);
                if (edit?.firstMove === undefined) continue;
                const saved = firstSelected ? {
                  revision: encodeWorkflowRunDefinitionRevisionV1(firstSelected.revision),
                  passed: [...firstSelected.passed, ...firstSelected.ahead.slice(0, secondAt)],
                  ahead: firstSelected.ahead.slice(secondAt),
                } : undefined;
                const slot = before[0] === undefined ? model.slots.size : model.slots.get(before[0])!;
                const rows = modelRows(model.slots, passed, held);
                const selected = modelSelect(model, changes.length, rows, slot, saved);
                const context = { original, changes, passed, held, slot, expected, selected };
                if (!same(selected.passed, passed) || !same(selected.ahead, expected)) fail('order', context);
                const cursor = { revision: encodeWorkflowRunDefinitionRevisionV1(selected.revision), passed: selected.passed, ahead: selected.ahead };
                for (let at = 0; at <= expected.length; at++) {
                  const done = [...passed, ...expected.slice(0, at)];
                  const remaining = expected.slice(at);
                  const lastWritten = { ...cursor, passed: [...cursor.passed, ...cursor.ahead.slice(0, at)], ahead: cursor.ahead.slice(at) };
                  for (const retry of [undefined, ...done]) {
                    // In the window between the row and cursor writes, the
                    // completed head remains ahead and must be replayed.
                    for (const headFinished of remaining.length ? [false, true] : [false]) {
                      const persistedRows = modelRows(model.slots, headFinished ? [...done, remaining[0]!] : done, retry, retry);
                      const restored = modelSelect(model, changes.length, persistedRows, 0,
                        JSON.parse(JSON.stringify(lastWritten)) as Cursor);
                      if (!same(restored.ahead, remaining) || !same(restored.reopened, retry ? [retry] : [])) {
                        fail('restart and retry', { ...context, at, retry, headFinished, restored });
                      }
                    }
                  }
                }
                const checkpoint = {
                  rootRecordId: 'root', frontier: { nextBlockOrdinal: slot, paused: false, ...(saved && { sequenceCursor: saved }) },
                } as WorkflowCheckpointEnvelopeV1;
                const counts = await readWorkflowRunRemainingPiecesV1({
                  definition: model.definition, checkpoint, structureRevision: changes.length,
                  readEditedSequence: model.history.readEditedSequence, insertedIds: new Set(model.slots.keys()),
                  inputs: {}, readMember: async () => undefined,
                  listMembers: async () => [...rows.values()].map(row => row.index),
                  readInvocation: async id => [...rows.values()].find(row => row.index.id === id),
                });
                for (const [id, count] of counts) {
                  if (count !== Number(id !== held && expected.includes(id))) fail('editor', { ...context, id, count });
                }
              }
            }
          }
        }
      }
    }
  }
  for (const original of [['a', 'b', 'c'], ['a', 'b', 'c', 'd']]) {
    const body = (order: Order): WorkflowDefinitionV1 => ({ ...modelDefinition(order), blocks: [{
      kind: 'if', id: 'body', when: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true },
        right: { kind: 'literal', value: true } }, then: order.map(modelBlock), otherwise: [],
    }] });
    for (const wrap of [modelDefinition, body]) {
      const inBody = wrap === body;
      const key = inBody ? workflowSequenceKeyV1('body', 'then') : modelKey;
      for (const [retryAt, retry] of original.entries()) {
        for (let at = 0; at <= original.length; at++) {
          const order = [...original.slice(0, at), 'x', ...original.slice(at)];
          const model = modelHistory(original, [order], wrap);
          const edited = model.history.readEditedSequence(1, key, original.map(modelBlock));
          if (!edited || edited.firstMove !== undefined) throw new Error('Expected only an addition');
          const completed = original.slice(0, retryAt);
          const frame = createRecoveredWorkflowInvocationProgress({
            prior: {
              kind: 'happier.workflow-progress.v1', logicalInvocationRecordId: 'body', attempt: '0',
              invocationPath: { blockId: 'body', scope: [] }, blockKind: 'if',
              container: { kind: 'if', selected: 'then', nextBlockOrdinal: String(retryAt) },
            },
            priorRecordId: 'body', attempt: '1', conversation: 'same_conversation', input: { kind: 'original' },
          });
          const nextSlot = inBody && frame.container?.kind === 'if' ? Number(frame.container.nextBlockOrdinal) : retryAt;
          const rows = modelRows(model.slots, completed, retry, retry);
          const retained = new Map([...rows].map(([slot, row]) => [slot, row.index]));
          const boundary = readWorkflowRunLegacySequenceBoundaryV1(edited.members, retained, nextSlot);
          const { revision } = selectWorkflowRunSequenceRevisionV1(edited, boundary, retained);
          const remaining = edited.members.slice(boundary + 1)
            .filter(member => member.introducedAt <= revision && retained.get(member.slot)?.lifecycle !== 'completed')
            .map(member => member.block.id);
          // In the legacy Run an addition before the Agent already in flight
          // has been passed. Reopening its row leaves it first, then its suffix.
          const expected = order.slice(order.indexOf(retry));
          if (!same(remaining, expected)) fail('retry after insertion', { inBody, original, order, retry, nextSlot, remaining, expected });
        }
      }
    }
  }
  expect([...failures]).toEqual([]);
}, 20_000);
