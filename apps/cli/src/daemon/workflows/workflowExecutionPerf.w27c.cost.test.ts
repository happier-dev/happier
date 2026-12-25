import { describe, expect, it, vi } from 'vitest';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import {
  WorkflowRunCustodyStateV1Schema,
  type WorkflowProgressEnvelopeV1,
  type WorkflowRunInvocationIndexV1,
  type WorkflowRunStepProgressV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('axios', async importOriginal => {
  const { default: axios } = await importOriginal<typeof import('axios')>();
  return { default: { defaults: {}, getUri: axios.getUri.bind(axios), interceptors: { request: { use: vi.fn() } }, post } };
});

import { WorkflowStepProgress } from './stepProgress';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';
import type { WorkflowCoordinatorInvocation } from './coordinator';

describe('W27-C daemon workflow execution cost contracts', () => {
  it('runs 50-step workflow step-progress transitions with 0 JSON.stringify calls and 0 idle currentLoops allocations', () => {
    const stepCount = 50;
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: {},
      blocks: Array.from({ length: stepCount }, (_, index) => ({
        kind: 'step',
        id: `step-${index + 1}`,
        document: { text: `Step ${index + 1}`, references: [], attachments: [] },
        input: [],
        result: { kind: 'text' },
      })),
    };
    const destinations: NonNullable<WorkflowRunStepProgressV1['destinations']> = Array.from(
      { length: stepCount },
      (_, index) => ({
        sourceKey: '$root',
        blockId: `step-${index + 1}`,
        sessionIds: [],
      }),
    );

    const tracker = new WorkflowStepProgress({ definition, destinations });
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      const firstEmptyLoops = tracker.currentLoops();
      expect(firstEmptyLoops).toEqual([]);

      let loopArrayAllocations = 0;
      let sequence = 1;
      for (let i = 0; i < stepCount; i += 1) {
        const blockId = `step-${i + 1}`;
        const recordId = `rec-${i + 1}`;
        const path = { blockId, scope: [] };
        const progress: WorkflowProgressEnvelopeV1 = {
          kind: 'happier.workflow-progress.v1',
          logicalInvocationRecordId: recordId,
          invocationPath: path,
          attempt: '0',
          blockKind: 'step',
        };
        expect(tracker.tracksDestination(progress)).toBe(true);

        for (const [rev, lifecycle] of [
          ['0', 'pending'],
          ['1', 'running'],
          ['2', 'completed'],
        ] as const) {
          const index: WorkflowRunInvocationIndexV1 = {
            id: recordId,
            runId: 'run-50',
            parentRecordId: 'root',
            memberOrdinal: String(i),
            attempt: '0',
            sequence: String(sequence),
            contentRevision: rev,
            lifecycle,
            createdAt: '2026-12-07T00:00:00.000Z',
            updatedAt: '2026-12-07T00:00:00.000Z',
          };
          const record: WorkflowCoordinatorInvocation = {
            key: `key-${i + 1}`,
            recordId,
            runId: 'run-50',
            blockId,
            path,
            attempt: 0,
            memberOrdinal: String(i),
            lifecycle,
            acceptedAtMs: 0,
            blockKind: 'step',
          };

          const preview = tracker.preview(index, progress, record, true);
          if (preview.changed) {
            expect(tracker.commitPreview(preview)).toBe(true);
          } else {
            tracker.remember(index, progress, record, true, false);
          }
          if (tracker.currentLoops() !== firstEmptyLoops) loopArrayAllocations += 1;
        }
        sequence += 1;
      }

      expect({
        stringifyCalls: stringifySpy.mock.calls.length,
        loopArrayAllocations,
      }).toEqual({
        stringifyCalls: 0,
        loopArrayAllocations: 0,
      });
      expect(tracker.project()).toMatchObject({ completed: 50, skipped: 0, total: 50 });
    } finally {
      stringifySpy.mockRestore();
    }
  });

  it('avoids per-transition WorkflowRunCustodyStateV1Schema.safeParse across 50 step transitions in workflowRunStorageClient', async () => {
    const transport = await import('../controlHttp');
    const hint = vi.spyOn(transport, 'daemonPost').mockResolvedValue({ ok: true });
    const custodyParseSpy = vi.spyOn(WorkflowRunCustodyStateV1Schema, 'safeParse');

    const client = createWorkflowRunStorageClient({
      token: 'token',
      machineId: 'machine-1',
      serverHttpBaseUrl: 'https://home.test',
      createPublisherHeader: async () => 'signed-publisher',
    });

    try {
      for (let i = 1; i <= 50; i += 1) {
        post.mockResolvedValueOnce({
          data: {
            id: 'run-50',
            revision: i,
            workflowCustodyState: i === 50 ? 'settled' : 'pending',
            state: i === 50 ? 'succeeded' : 'running',
            attentionRequired: false,
            origin: { kind: 'direct', originSessionId: 'c111111111111111111111111' },
          },
        });
        await client.execute({ operation: 'transition', runId: 'run-50' });
      }

      expect(custodyParseSpy).toHaveBeenCalledTimes(0);
      expect(hint).toHaveBeenCalledTimes(50);
    } finally {
      custodyParseSpy.mockRestore();
      hint.mockRestore();
    }
  });
});
