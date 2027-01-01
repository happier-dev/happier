import { describe, expect, it, vi } from 'vitest';

import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowRunListRowRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { WorkflowRunCollectionRow } from './useWorkflowRunCollection';
import { projectWorkflowRunsNow } from './workflowRunsNow';

vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);

/** A collection row as `useWorkflowRunCollection` projects it: the status comes from the one Work status owner. */
function row(summary: WorkflowRunSummaryV1): WorkflowRunCollectionRow {
  const run = {
    id: summary.id,
    revision: summary.revision,
    updatedAt: Date.parse(summary.updatedAt),
    summary,
    metadata: null,
    automation: null,
  };
  return {
    key: summary.id,
    title: summary.id,
    route: createWorkflowRunListRowRoute(run, undefined, summary.ownerAccountId),
    run,
    facts: {
      workflows: undefined,
      results: summary.state,
      startedBy: undefined,
      projects: undefined,
      machineId: summary.machineId,
    },
    date: { key: 'd', title: 'Today' },
    project: { key: 'p', title: 'p' },
    workflow: { key: 'w', title: 'Queue' },
    result: null,
    quietOutcome: null,
    status: resolveWorkStatusTone({
      kind: 'workflow_run',
      facts: readWorkflowRunWorkStatusFacts(summary),
    }),
    startedBy: null,
    setUpBy: null,
    subject: null,
    createdAt: Date.parse(summary.createdAt),
  };
}

describe('projectWorkflowRunsNow', () => {
  it('keeps the Run in Needs you when the child approval detail arrives', () => {
    const summary = createWorkflowRunSummaryFixture({
      id: 'approval-run', state: 'running', attentionRequired: true, invocationAttentionRequired: true,
    });
    const reopened = row(summary).status;
    const open = row({
      ...summary, heldStep: { kind: 'child_session_permission', invocationId: 'inv-a', label: 'Review', sessionId: 'child-a' },
    }).status;

    expect(reopened).toMatchObject({ bucket: 'needs_you', word: 'workStatus.buckets.needs_you' });
    expect(reopened).not.toHaveProperty('hasCurrentRequest');
    expect(open).toEqual({ ...reopened, hasCurrentRequest: true });
  });

  it('asks only for runs the list below shows, and still counts the whole fleet', () => {
    const fixture = (id: string, asks: boolean) => row(createWorkflowRunSummaryFixture({ id, machineId: 'machine-a', attentionRequired: asks, invocationAttentionRequired: asks }));
    const shown = fixture('shown', true);
    const now = projectWorkflowRunsNow(
      [shown, fixture('filtered-out', true), fixture('working', false)],
      { complete: true, listed: ({ key }) => key === 'shown' },
    );
    expect(now.needsYou).toEqual([shown]);
    expect(now.machines).toEqual([{ machineId: 'machine-a', working: 1, parked: 2 }]);
  });

  it('leads with the runs that need the person and counts working runs per Machine, parked runs apart', () => {
    const asks = row(
      createWorkflowRunSummaryFixture({
        id: 'asks',
        machineId: 'nl-1',
        attentionRequired: true,
        invocationAttentionRequired: true,
      }),
    );
    const working = row(
      createWorkflowRunSummaryFixture({ id: 'working', machineId: 'nl-1' }),
    );
    const second = row(
      createWorkflowRunSummaryFixture({ id: 'second', machineId: 'nl-2' }),
    );
    const third = row(
      createWorkflowRunSummaryFixture({ id: 'third', machineId: 'nl-2' }),
    );
    const done = row(
      createWorkflowRunSummaryFixture({
        id: 'done',
        machineId: 'nl-3',
        state: 'succeeded',
        finishedAt: '2026-09-08T10:10:00.000Z',
      }),
    );

    const now = projectWorkflowRunsNow([asks, working, second, third, done], { complete: true });

    expect(now.needsYou.map((r) => r.key)).toEqual(['asks']);
    // A settled run holds no slot, so its Machine is not listed; a parked ask is counted apart from working runs.
    expect(now.machines).toEqual([
      { machineId: 'nl-2', working: 2, parked: 0 },
      { machineId: 'nl-1', working: 1, parked: 1 },
    ]);
    expect(now.workingCount).toBe(3);
  });

  it('counts an assigned Run once claimed and still includes the queued row in loaded coverage', () => {
    const summary = createWorkflowRunSummaryFixture({ id: 'assigned', machineId: 'nl-1', state: 'queued' });
    const queued = row(summary);
    expect(queued.status?.bucket).toBe('working');
    expect(projectWorkflowRunsNow([queued], { complete: false })).toMatchObject({
      workingCount: 0, machines: [], counted: { kind: 'loaded', loadedCount: 1 },
    });
    expect(projectWorkflowRunsNow([row({ ...summary, state: 'claimed' })], { complete: false })).toMatchObject({
      workingCount: 1, machines: [{ machineId: 'nl-1', working: 1, parked: 0 }],
      counted: { kind: 'loaded', loadedCount: 1 },
    });
  });

  it('lists no Machine whose only runs wait on the person: an ask released its slot, so nothing is held (LAB-PARITY R1)', () => {
    const asks = row(
      createWorkflowRunSummaryFixture({
        id: 'asks',
        machineId: 'nl-1',
        attentionRequired: true,
        invocationAttentionRequired: true,
      }),
    );

    const now = projectWorkflowRunsNow([asks], { complete: true });

    expect(now.needsYou.map((r) => r.key)).toEqual(['asks']);
    expect(now.machines).toEqual([]);
  });

  it('keeps the same projection object when an unrelated settled row is added', () => {
    const working = row(
      createWorkflowRunSummaryFixture({ id: 'working', machineId: 'nl-1' }),
    );
    const done = row(
      createWorkflowRunSummaryFixture({
        id: 'done',
        state: 'succeeded',
        finishedAt: '2026-09-08T10:10:00.000Z',
      }),
    );
    const first = projectWorkflowRunsNow([working], { complete: true });
    expect(projectWorkflowRunsNow([working, done], { complete: true }, first)).toBe(first);
  });

  it('says its counts cover only the loaded runs while older runs remain unloaded', () => {
    const working = row(
      createWorkflowRunSummaryFixture({ id: 'working', machineId: 'nl-1' }),
    );
    const done = row(
      createWorkflowRunSummaryFixture({
        id: 'done',
        state: 'succeeded',
        finishedAt: '2026-09-08T10:10:00.000Z',
      }),
    );
    const complete = projectWorkflowRunsNow([working, done], { complete: true });
    expect(complete.counted).toEqual({ kind: 'all' });
    // Paging can still reveal an older working run, so the reader is told which runs were counted.
    const partial = projectWorkflowRunsNow([working, done], { complete: false }, complete);
    expect(partial).not.toBe(complete);
    expect(partial.counted).toEqual({ kind: 'loaded', loadedCount: 2 });
    expect(partial.workingCount).toBe(1);
  });
});
