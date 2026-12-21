import { describe, expect, it } from 'vitest';
import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import {
  canTestWorkflowStepOccurrence,
  filterWorkflowTestStepMockOutputs,
  resolveWorkflowProducerOccurrencePath,
  resolveWorkflowStepOccurrencePath,
} from './workflowStepOccurrence';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;

function step(id: string): WorkflowBlock {
  return {
    kind: 'step',
    id,
    document: { text: `Run ${id}`, references: [], attachments: [] },
    input: [],
    result: { kind: 'text' },
  };
}

function makeDraft(blocks: readonly WorkflowBlock[]) {
  const definition: WorkflowDefinitionV1 = {
    version: 1,
    inputs: [],
    defaults: { agentTarget },
    blocks: [...blocks],
  };
  return {
    definition,
    draft: buildWorkflowEditorDraftFromDefinition({
      draftId: 'draft-1',
      name: 'Test workflow',
      definition,
    }),
  };
}

describe('resolveWorkflowStepOccurrencePath (D-R2)', () => {
  it('retains outer Repeat iteration scope across a Group body and Group always', () => {
    const { draft } = makeDraft([
      {
        kind: 'loop',
        id: 'repeat',
        repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
        body: [
          {
            kind: 'group',
            id: 'grp',
            body: [step('nested-work')],
            always: [step('nested-cleanup')],
          },
        ],
      },
    ]);

    expect(resolveWorkflowStepOccurrencePath(draft, 'nested-work')).toEqual({
      blockId: 'nested-work',
      scope: [{ kind: 'iteration', blockId: 'repeat', index: 0 }],
    });
    expect(resolveWorkflowStepOccurrencePath(draft, 'nested-cleanup')).toEqual({
      blockId: 'nested-cleanup',
      scope: [{ kind: 'iteration', blockId: 'repeat', index: 0 }],
    });
  });

  it('addresses the evaluator of an edited Repeat inside its first iteration', () => {
    const { draft } = makeDraft([{
      kind: 'loop', id: 'repeat', body: [step('work')],
      repetition: { kind: 'evaluate', maxIterations: 3, history: 'latest', evaluator: {
        kind: 'step', id: 'judge', document: { text: 'Keep going?', references: [], attachments: [] },
        input: [], result: { kind: 'decision', decisions: ['continue', 'stop'] },
      } },
    }]);
    const occurrence = resolveWorkflowStepOccurrencePath(draft, 'judge');
    expect(occurrence).toEqual({ blockId: 'judge', scope: [{ kind: 'iteration', blockId: 'repeat', index: 0 }] });
    expect(canTestWorkflowStepOccurrence(draft, occurrence)).toBe(true);
  });

  it('retains outer Parallel branch scope across a Group and nested If', () => {
    const { draft } = makeDraft([
      {
        kind: 'parallel',
        id: 'panel',
        failurePolicy: 'fail_stop',
        branches: [
          {
            id: 'lane-a',
            blocks: [
              {
                kind: 'if',
                id: 'guard',
                when: { kind: 'exists', value: { kind: 'literal', value: true } },
                then: [
                  {
                    kind: 'group',
                    id: 'grp',
                    body: [step('lane-work')],
                    always: [],
                  },
                ],
                otherwise: [],
              },
            ],
          },
        ],
      },
    ]);

    expect(resolveWorkflowStepOccurrencePath(draft, 'lane-work')).toEqual({
      blockId: 'lane-work',
      scope: [{ kind: 'branch', blockId: 'panel', branchId: 'lane-a' }],
    });
  });

  it('keeps empty scope for a top-level Group step', () => {
    const { draft } = makeDraft([
      {
        kind: 'group',
        id: 'top-grp',
        body: [step('top-work')],
        always: [],
      },
    ]);

    expect(resolveWorkflowStepOccurrencePath(draft, 'top-work')).toEqual({
      blockId: 'top-work',
      scope: [],
    });
  });

  it('inherits the consumer occurrence iteration when resolving a scoped producer path', () => {
    const { draft } = makeDraft([
      {
        kind: 'loop',
        id: 'repeat',
        repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
        body: [
          {
            kind: 'group',
            id: 'grp',
            body: [step('producer'), step('consumer')],
            always: [],
          },
        ],
      },
    ]);

    expect(
      resolveWorkflowProducerOccurrencePath(draft, { blockId: 'producer', scope: { kind: 'current' } }, {
        blockId: 'consumer',
        scope: [{ kind: 'iteration', blockId: 'repeat', index: 1 }],
      }),
    ).toEqual({
      blockId: 'producer',
      scope: [{ kind: 'iteration', blockId: 'repeat', index: 1 }],
    });
  });

  it('uses the immediately preceding item for a previous-iteration result and has no such value on the first item', () => {
    const { draft } = makeDraft([{
      kind: 'loop', id: 'repeat', repetition: { kind: 'count', count: { kind: 'literal', value: 3 } },
      body: [step('producer'), step('consumer')],
    }]);
    const producer = { blockId: 'producer', scope: { kind: 'previous_iteration', loopBlockId: 'repeat' } } as const;
    const consumer = (index: number) => ({
      blockId: 'consumer', scope: [{ kind: 'iteration' as const, blockId: 'repeat', index }],
    });
    expect(resolveWorkflowProducerOccurrencePath(draft, producer, consumer(2))).toEqual({
      blockId: 'producer', scope: [{ kind: 'iteration', blockId: 'repeat', index: 1 }],
    });
    expect(resolveWorkflowProducerOccurrencePath(draft, producer, consumer(0))).toBeNull();
  });
});

describe('filterWorkflowTestStepMockOutputs (D-R4)', () => {
  it('retains only strictly upstream pins and excludes selected and later pins', () => {
    const { draft } = makeDraft([step('first'), step('second'), step('third')]);
    const pinFirst = { occurrencePath: { blockId: 'first', scope: [] }, output: 'one' };
    const pinSecond = { occurrencePath: { blockId: 'second', scope: [] }, output: 'two' };
    const pinThird = { occurrencePath: { blockId: 'third', scope: [] }, output: 'three' };
    const allPins = [pinFirst, pinSecond, pinThird];

    expect(
      filterWorkflowTestStepMockOutputs({
        draft,
        fromOccurrencePath: { blockId: 'first', scope: [] },
        pins: allPins,
      }),
    ).toEqual([]);

    expect(
      filterWorkflowTestStepMockOutputs({
        draft,
        fromOccurrencePath: { blockId: 'second', scope: [] },
        pins: allPins,
      }),
    ).toEqual([pinFirst]);

    expect(
      filterWorkflowTestStepMockOutputs({
        draft,
        fromOccurrencePath: { blockId: 'third', scope: [] },
        pins: allPins,
      }),
    ).toEqual([pinFirst, pinSecond]);
  });

  it('filters loop pins using canonical occurrence order for a selected iteration', () => {
    const { draft } = makeDraft([
      {
        kind: 'loop',
        id: 'files',
        repetition: { kind: 'items', items: { kind: 'literal', value: ['Alpha', 'Beta'] },
          execution: 'sequential', failurePolicy: 'collect_outcomes' },
        body: [step('producer'), step('consumer')],
      },
    ]);
    const producer0 = {
      occurrencePath: { blockId: 'producer', scope: [{ kind: 'iteration' as const, blockId: 'files', index: 0 }] },
      output: 'p0',
    };
    const producer1 = {
      occurrencePath: { blockId: 'producer', scope: [{ kind: 'iteration' as const, blockId: 'files', index: 1 }] },
      output: 'p1',
    };
    const consumer1 = {
      occurrencePath: { blockId: 'consumer', scope: [{ kind: 'iteration' as const, blockId: 'files', index: 1 }] },
      output: 'c1',
    };

    expect(
      filterWorkflowTestStepMockOutputs({
        draft,
        fromOccurrencePath: consumer1.occurrencePath,
        pins: [producer0, producer1, consumer1],
      }),
    ).toEqual([producer0, producer1]);
  });
});
