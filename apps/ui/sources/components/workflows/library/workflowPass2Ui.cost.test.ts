import { describe, expect, it, vi } from 'vitest';
import type { WorkflowRunSummaryV1, WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

const mocks = vi.hoisted(() => ({
  listWorkflowRuns: vi.fn(),
  applyWorkflowRunListMembershipPatch: vi.fn(),
  upsertWorkflowRuns: vi.fn(),
  state: {
    workflowRunsById: {} as Record<string, any>,
    workflowRunListWindows: {} as Record<string, any>,
    applyWorkflowRunListMembershipPatch: vi.fn(),
    upsertWorkflowRuns: vi.fn(),
  },
}));

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    getStorage: () => ({ getState: () => mocks.state }),
});
});

vi.mock('@/sync/domains/workflows/workflowRunListActions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/domains/workflows/workflowRunListActions')>();
  return {
    ...actual,
    listWorkflowRuns: mocks.listWorkflowRuns,
  };
});

import { refreshWorkflowRunWindowChanges } from './workflowRunWindowChanges';
import { workflowRunListWindowStoreKey, workflowRunRowFromSummary, workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { formatWorkflowRunConsequenceSentence } from '../run/workflowRunDetailPresentation';

function makeSummary(id: string, state: WorkflowRunSummaryV1['state'], createdAt = '2026-12-06T00:00:00.000Z'): WorkflowRunSummaryV1 {
  return {
    id,
    ownerAccountId: 'acct_1',
    state,
    revision: 2,
    createdAt,
    updatedAt: createdAt,
    finishedAt: null,
    origin: { kind: 'direct', originSessionId: null },
    workflowCustodyState: 'pending',
    failureUnseen: false,
    attentionSeenFailureAt: null,
    invocationAttentionRequired: false,
    attentionRequired: false,
    controlAvailability: { canPause: true, canResume: false, canCancel: true, canDelete: false },
  } as unknown as WorkflowRunSummaryV1;
}

describe('Workflows Pass 2 UI Window & Presentation Cost Contracts', () => {
  it('refreshWorkflowRunWindowChanges skips redundant listWorkflowRuns RPC for active window when summaryCurrent confirms active membership unchanged', async () => {
    mocks.listWorkflowRuns.mockReset();
    const scope = { serverId: 'srv_1', accountId: 'acct_1' };
    const lifetime = { scope, isCurrent: () => true } as any;
    const storeId = workflowRunListWindowStoreKey('active', scope);

    const summary = makeSummary('run_active_1', 'running');
    const row = workflowRunRowFromSummary(summary);
    mocks.state.workflowRunsById = { [workflowRunStoreKey('run_active_1', scope)]: row };
    mocks.state.workflowRunListWindows = {
      [storeId]: {
        runIds: ['run_active_1'],
        nextCursor: null,
        loaded: true,
        scope,
      },
    };

    const result = await refreshWorkflowRunWindowChanges(
      'active',
      { summaryCurrent: true, runIds: ['run_active_1'] },
      lifetime,
      new AbortController().signal,
    );

    expect(result).toBe('current');
    // Previously fired listWorkflowRuns on EVERY live step update of an active run!
    expect(mocks.listWorkflowRuns).not.toHaveBeenCalled();

    // Verify a state flip OUT of active (running -> succeeded) still triggers membership reconciliation
    const doneSummary = makeSummary('run_active_1', 'succeeded');
    mocks.state.workflowRunsById[workflowRunStoreKey('run_active_1', scope)] = workflowRunRowFromSummary(doneSummary);
    mocks.listWorkflowRuns.mockResolvedValueOnce({ runs: [], metadataByRunId: {}, nextCursor: undefined });
    const afterDone = await refreshWorkflowRunWindowChanges(
      'active',
      { summaryCurrent: true, runIds: ['run_active_1'] },
      lifetime,
      new AbortController().signal,
    );
    expect(afterDone).toBe('unchanged');
  });

  it('formatWorkflowRunConsequenceSentence skips AST walks for non-parallel running steps', () => {
    const N = 30;
    let blockIdReads = 0;
    const blocks = Array.from({ length: N }, (_, i) => {
      const raw = {
        kind: 'step' as const,
        id: `step_${i}`,
        document: { text: `Run step ${i}`, references: [], attachments: [] },
        input: [],
        result: { kind: 'text' as const },
      };
      return new Proxy(raw, {
        get(target, prop, receiver) {
          if (prop === 'id') blockIdReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
    });

    const definition = {
      version: 1 as const,
      defaults: {},
      inputs: [],
      blocks,
    } as unknown as WorkflowDefinitionV1;

    const invocations: WorkflowRunInvocationIndexV1[] = Array.from({ length: N }, (_, i) => ({
      id: `inv_${i}`,
      runId: 'run_1',
      sequence: String(i + 1),
      parentRecordId: 'root',
      memberOrdinal: String(i),
      attempt: '0',
      contentRevision: '1',
      lifecycle: 'running',
      createdAt: '2026-12-06T00:00:00.000Z',
      updatedAt: '2026-12-06T00:00:00.000Z',
    }));

    const structure = new Map(invocations.map((inv, i) => [inv.id, {
      blockId: `step_${i}`,
      isFrame: false,
      occurrence: [],
      coverageKind: 'executable',
    } as any]));

    const sentence = formatWorkflowRunConsequenceSentence({
      run: makeSummary('run_1', 'running'),
      definition,
      invocations,
      structure,
    });
    expect(sentence).toBeNull();

    // Previously called findWorkflowBlock(draft, entry.blockId) inside the loop for EVERY running step:
    // N * N = 900+ block.id reads!
    // Pre-indexing blocks once reads block.id at most N times (<= 35).
    expect(blockIdReads).toBeLessThanOrEqual(N + 5);
  });
});
