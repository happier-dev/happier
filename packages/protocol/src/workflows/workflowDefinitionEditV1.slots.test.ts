import { describe, expect, it } from 'vitest';

import {
  canMoveWorkflowBlockToSlot,
  createWorkflowBlock,
  getWorkflowBlockList,
  insertWorkflowBlock,
  moveWorkflowBlockToSlot,
  resolvePreviousResultInputForInsertion,
  setWorkflowFinalOutput,
  setWorkflowStepText,
  type WorkflowDefinitionDraftV1,
} from './workflowDefinitionEditV1.js';

/** a, b, c at the root, then an If whose Yes holds d and whose Otherwise is empty. */
function fixture(): WorkflowDefinitionDraftV1 {
  const taken = new Set<string>();
  const step = (text: string) => {
    const block = createWorkflowBlock('step', taken);
    taken.add(block.id);
    return { ...block, document: { text, attachments: [] } } as typeof block;
  };
  const [a, b, c, d] = [step('A'), step('B'), step('C'), step('D')];
  const condition = createWorkflowBlock('if', taken);
  if (condition.kind !== 'if') throw new Error('expected an If');
  const draft: WorkflowDefinitionDraftV1 = {
    name: 'Slots',
    inputs: [],
    defaults: {},
    blocks: [a!, b!, c!, { ...condition, then: [d!], otherwise: [] }],
  };
  return setWorkflowStepText(draft, a!.id, 'A');
}

const ids = (
  draft: WorkflowDefinitionDraftV1,
  list: Parameters<typeof getWorkflowBlockList>[1] = { kind: 'root' },
) => getWorkflowBlockList(draft, list)?.map((block) => block.id);

describe('workflow block slots', () => {
  it('previews exactly the moves that change the draft', () => {
    const draft = fixture();
    const [first, , , condition] = draft.blocks;
    const slots = [
      { list: { kind: 'root' as const }, index: 0 },
      { list: { kind: 'root' as const }, index: 2 },
      { list: { kind: 'ifOtherwise' as const, ifId: condition!.id }, index: 0 },
      { list: { kind: 'root' as const }, index: 99 },
    ];
    for (const id of [first!.id, condition!.id, 'missing']) {
      for (const slot of slots) {
        expect(canMoveWorkflowBlockToSlot(draft, id, slot)).toBe(moveWorkflowBlockToSlot(draft, id, slot) !== draft);
      }
    }
  });
  it('adds the first handler to a step whose failure disposition is the implicit Stop', () => {
    const base = fixture();
    const owner = base.blocks[0]!;
    const list = { kind: 'stepFailure', stepId: owner.id } as const;
    const step = createWorkflowBlock('step', new Set(base.blocks.map(block => block.id)));
    const edited = insertWorkflowBlock(base, { list, block: step, index: 0 });

    expect(edited.blocks[0]).toMatchObject({ onFailure: { then: 'stop', steps: [step] } });
    expect(ids(edited, list)).toEqual([step.id]);
  });

  it('moves a block to a slot counted in the list as it is drawn, keeping its id and the final output', () => {
    const base = fixture();
    const [a, b, c] = base.blocks;
    const withReport = setWorkflowFinalOutput(base, {
      kind: 'result',
      producer: { blockId: a!.id, scope: { kind: 'current' } },
      path: [],
    });
    // The slot between b and c is index 2 of the drawn list; a lands there.
    const moved = moveWorkflowBlockToSlot(withReport, a!.id, {
      list: { kind: 'root' },
      index: 2,
    });
    expect(ids(moved)).toEqual([b!.id, a!.id, c!.id, base.blocks[3]!.id]);
    expect(moved.finalOutput?.producer.blockId).toBe(a!.id);
  });

  it('moves a block into another list, including an empty one, and to its start', () => {
    const base = fixture();
    const [, b, c, condition] = base.blocks;
    const intoOtherwise = moveWorkflowBlockToSlot(base, b!.id, {
      list: { kind: 'ifOtherwise', ifId: condition!.id },
      index: 0,
    });
    expect(
      ids(intoOtherwise, { kind: 'ifOtherwise', ifId: condition!.id }),
    ).toEqual([b!.id]);
    expect(ids(intoOtherwise)).not.toContain(b!.id);
    const toStart = moveWorkflowBlockToSlot(base, c!.id, {
      list: { kind: 'root' },
      index: 0,
    });
    expect(ids(toStart)?.[0]).toBe(c!.id);
  });

  it('leaves the draft untouched for a slot beside the block itself or inside it', () => {
    const base = fixture();
    const [a, , , condition] = base.blocks;
    expect(
      moveWorkflowBlockToSlot(base, a!.id, {
        list: { kind: 'root' },
        index: 0,
      }),
    ).toBe(base);
    expect(
      moveWorkflowBlockToSlot(base, a!.id, {
        list: { kind: 'root' },
        index: 1,
      }),
    ).toBe(base);
    expect(
      moveWorkflowBlockToSlot(base, condition!.id, {
        list: { kind: 'ifThen', ifId: condition!.id },
        index: 0,
      }),
    ).toBe(base);
    expect(
      moveWorkflowBlockToSlot(base, 'missing', {
        list: { kind: 'root' },
        index: 0,
      }),
    ).toBe(base);
  });

  it('inserts at a slot index, and a block inserted first reads no earlier result', () => {
    const base = fixture();
    const added = createWorkflowBlock(
      'step',
      new Set(base.blocks.map((block) => block.id)),
    );
    const first = insertWorkflowBlock(base, {
      list: { kind: 'root' },
      block: added,
      index: 0,
    });
    expect(ids(first)?.[0]).toBe(added.id);
    expect(
      resolvePreviousResultInputForInsertion(base, {
        list: { kind: 'root' },
        index: 0,
      }),
    ).toBeNull();
    expect(
      resolvePreviousResultInputForInsertion(base, {
        list: { kind: 'root' },
        index: 1,
      })?.producer.blockId,
    ).toBe(base.blocks[0]!.id);
  });
});
