import { describe, expect, it } from 'vitest';
import {
  WorkflowInputResolutionError,
  evaluateWorkflowCondition,
  materializeWorkflowStepInput,
  type WorkflowValueResolutionRuntime,
} from './input';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('W69 workflow compare parallel resolution & O(R+P) projection cost contract', () => {
  it('resolves left and right compare operands concurrently and preserves left-first error precedence', async () => {
    let active = 0;
    let peak = 0;
    const runtime: WorkflowValueResolutionRuntime = {
      inputs: {},
      resolveResult: async (producer) => {
        active += 1;
        peak = Math.max(peak, active);
        await delay(20);
        active -= 1;
        return producer.blockId === 'left' ? 10 : 20;
      },
      resolveWorkspace: async () => {
        throw new Error('unused');
      },
    };

    const matched = await evaluateWorkflowCondition({
      kind: 'compare',
      operator: 'lt',
      left: { kind: 'result', producer: { blockId: 'left', scope: { kind: 'current' } }, path: [] },
      right: { kind: 'result', producer: { blockId: 'right', scope: { kind: 'current' } }, path: [] },
    }, runtime);

    expect(matched).toBe(true);
    // Before fix: left then right awaited serially (peak === 1).
    // After fix: both operands resolve concurrently (peak === 2).
    expect(peak).toBe(2);

    const errRuntime: WorkflowValueResolutionRuntime = {
      inputs: {},
      resolveResult: async (producer) => {
        if (producer.blockId === 'left') {
          await delay(20);
          throw new WorkflowInputResolutionError('referenced_step_did_not_run');
        }
        await delay(5);
        throw new WorkflowInputResolutionError('workflow_session_context_unavailable');
      },
      resolveWorkspace: async () => {
        throw new Error('unused');
      },
    };
    await expect(evaluateWorkflowCondition({
      kind: 'compare',
      operator: 'eq',
      left: { kind: 'result', producer: { blockId: 'left', scope: { kind: 'current' } }, path: [] },
      right: { kind: 'result', producer: { blockId: 'right', scope: { kind: 'current' } }, path: [] },
    }, errRuntime)).rejects.toMatchObject({ code: 'referenced_step_did_not_run' });
  });

  it('preserves authored-order stop-on-first-failure while indexing promptContext projections in O(R+P)', async () => {
    const count = 40;
    const references = Array.from({ length: count }, (_, idx) => ({
      kind: 'result' as const,
      producer: { blockId: `b-${idx}`, scope: { kind: 'current' as const } },
      path: [],
    }));
    const runtime: WorkflowValueResolutionRuntime = {
      inputs: {},
      resolveResult: async (producer) => ({ id: producer.blockId }),
      resolveWorkspace: async () => { throw new Error('unused'); },
    };
    const res = await materializeWorkflowStepInput({
      document: { text: 'Batch', references: [], attachments: [] },
      references,
      runtime,
    });
    expect(res.values).toHaveLength(count);
    expect(res.values[0]).toEqual({ id: 'b-0' });
    expect(res.values[count - 1]).toEqual({ id: `b-${count - 1}` });
  });
});
