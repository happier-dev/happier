import { describe, expect, it } from 'vitest';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowBlock, WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import {
  canTestWorkflowStepOccurrence,
  draftForWorkflowTestStep,
  filterWorkflowTestStepMockOutputs,
  listWorkflowTestStepResultReads,
  readWorkflowOccurrenceValue,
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

describe('what a Test step starts from', () => {
  const reads = (id: string, producer: string, optional = false): WorkflowBlock => ({ ...step(id) as Extract<WorkflowBlock, { kind: 'step' }>,
    input: [{ kind: 'result', producer: { blockId: producer, scope: { kind: 'current' } }, path: [], ...(optional ? { optional: true as const } : {}) }] });
  const unfinished = (id: string): WorkflowBlock => ({ ...step(id) as Extract<WorkflowBlock, { kind: 'step' }>,
    document: { text: '', references: [], attachments: [] } });

  it('plans the matching count against exact earlier producers in the selected round', () => {
    const { draft } = makeDraft([{
      kind: 'loop', id: 'rounds', repetition: { kind: 'count', count: { kind: 'literal', value: 3 } },
      body: [step('producer'), { ...step('consumer') as Extract<WorkflowBlock, { kind: 'step' }>,
        input: [{ kind: 'loop_trailing_count', producer: { blockId: 'producer', scope: { kind: 'current' } },
          path: [], equals: 'yes' }],
      }],
    }]);
    const round = (index: number) => [{ kind: 'iteration' as const, blockId: 'rounds', index }];
    expect(listWorkflowTestStepResultReads(draft, { blockId: 'consumer', scope: round(2) })).toEqual(
      [2, 1, 0].map(index => ({ occurrencePath: { blockId: 'producer', scope: round(index) }, optional: true })),
    );
  });

  it('lists required and optional earlier reads from its fields and containers', () => {
    const current = (blockId: string) => ({ blockId, scope: { kind: 'current' as const } });
    const { draft } = makeDraft([step('files'), step('gate'), step('note'), step('check'), {
      kind: 'loop', id: 'each', repetition: { kind: 'items', items: { kind: 'result', producer: current('files'), path: [] },
        execution: 'sequential', failurePolicy: 'fail_stop' },
      body: [step('inner'), { ...reads('work', 'check') as Extract<WorkflowBlock, { kind: 'step' }>,
        input: [...(reads('work', 'check') as Extract<WorkflowBlock, { kind: 'step' }>).input,
          ...(reads('work', 'note', true) as Extract<WorkflowBlock, { kind: 'step' }>).input,
          ...(reads('work', 'check', true) as Extract<WorkflowBlock, { kind: 'step' }>).input,
          ...(reads('work', 'inner') as Extract<WorkflowBlock, { kind: 'step' }>).input],
        onlyWhen: { kind: 'exists', value: { kind: 'result', producer: current('gate'), path: [] } } }],
    }]);
    expect(listWorkflowTestStepResultReads(draft, resolveWorkflowStepOccurrencePath(draft, 'work'))).toEqual([
      { occurrencePath: { blockId: 'check', scope: [] } },
      { occurrencePath: { blockId: 'note', scope: [] }, optional: true },
      { occurrencePath: { blockId: 'inner', scope: [{ kind: 'iteration', blockId: 'each', index: 0 }] } },
      { occurrencePath: { blockId: 'files', scope: [] } },
    ]);
  });

  it.each(['all', 'latest'] as const)('plans %s history only when the evaluator is selected', history => {
    const { draft } = makeDraft([{
      kind: 'loop', id: 'rounds', body: [step('body')],
      repetition: { kind: 'evaluate', history, maxIterations: 3,
        evaluator: { ...step('judge') as Extract<WorkflowBlock, { kind: 'step' }>,
          result: { kind: 'decision', decisions: ['continue', 'stop'] } },
      },
    }]);
    const round = (index: number) => [{ kind: 'iteration' as const, blockId: 'rounds', index }];
    expect(listWorkflowTestStepResultReads(draft, { blockId: 'body', scope: round(2) })).toEqual([]);
    expect(listWorkflowTestStepResultReads(draft, { blockId: 'judge', scope: round(2) })).toEqual(
      (history === 'all' ? [0, 1] : [1, 0]).map(index => ({
        occurrencePath: { blockId: 'judge', scope: round(index) }, ...(history === 'latest' ? { optional: true } : {}),
      })),
    );
  });

  it('opens and reads only the two exported branch leaves, restoring the recorded value after unpin', () => {
    const branches = [{ id: 'left', blocks: [step('left-leaf')] }, { id: 'right', blocks: [step('right-leaf')] }];
    const references = branches.map(branch => ({ kind: 'result' as const,
      producer: { blockId: branch.id, scope: { kind: 'current' as const } }, path: [branch.blocks[0]!.id, 'name'],
    }));
    const { draft } = makeDraft([{ kind: 'parallel', id: 'work', failurePolicy: 'collect_outcomes', branches },
      { ...step('consumer') as Extract<WorkflowBlock, { kind: 'step' }>, input: references },
    ]);
    const fromOccurrencePath = { blockId: 'consumer', scope: [] };
    const paths = branches.map(branch => ({ blockId: branch.blocks[0]!.id,
      scope: [{ kind: 'branch' as const, blockId: 'work', branchId: branch.id }],
    }));
    expect(listWorkflowTestStepResultReads(draft, fromOccurrencePath)).toEqual(paths.map(occurrencePath => ({ occurrencePath })));
    const pinned = paths.map(occurrencePath => ({ occurrencePath, output: { name: occurrencePath.blockId } }));
    const readProducerProgress = (path: WorkflowInvocationPathV1) => ({
      kind: 'happier.workflow-progress.v1' as const, blockKind: 'step' as const, attempt: '0',
      logicalInvocationRecordId: path.blockId, invocationPath: path, result: { name: 'recorded ' + path.blockId },
    });
    const read = (pins: readonly (typeof pinned)[number][]) => references.map(reference => readWorkflowOccurrenceValue({
      draft, reference, consumerOccurrencePath: fromOccurrencePath, pins, readProducerProgress,
    }));
    expect(read(pinned)).toEqual(['left-leaf', 'right-leaf']);
    expect(read(pinned.slice(1))).toEqual(['recorded left-leaf', 'right-leaf']);
  });

  it('leaves out unfinished steps the test never reaches, and keeps the problems of what it uses', () => {
    const { draft } = makeDraft([unfinished('unrelated'), step('check'), reads('notify', 'check'), unfinished('later'), reads('last', 'later')]);
    const fromOccurrencePath = resolveWorkflowStepOccurrencePath(draft, 'notify');
    const started = draftForWorkflowTestStep(draft, { fromOccurrencePath });
    expect(started.blocks.map(block => block.id)).toEqual(['check', 'notify']);
    expect(validateWorkflowEditorDraft(started).valid).toBe(true);
    // A reused Run is matched by position: earlier steps stay where they were.
    expect(draftForWorkflowTestStep(draft, { fromOccurrencePath, seed: {} }).blocks[0]?.id).toBe('unrelated');
    const { draft: broken } = makeDraft([unfinished('check'), reads('notify', 'check')]);
    expect(draftForWorkflowTestStep(broken, { fromOccurrencePath }).blocks).toHaveLength(2);
    const { draft: healthy } = makeDraft([step('check'), step('notify')]);
    expect(draftForWorkflowTestStep(healthy, { fromOccurrencePath })).toBe(healthy);
  });
});
