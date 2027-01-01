import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import {
  createWorkflowDefinitionFixture,
  createWorkflowInvocationIndexFixture,
  createWorkflowRunListStorageFixture,
  createWorkflowRunSummaryFixture,
} from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import {
  WorkflowProgressEnvelopeV1Schema,
  type WorkflowInvocationLifecycleV1,
  type WorkflowProgressEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import {
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

// Home HTTP is the one replaced boundary: the Run's invocation index and its bodies both cross it.
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } =
  await import('@/sync/domains/server/serverRuntime');
const {
  getAppliedActiveServerSnapshot,
  isAppliedActiveServerRuntimeAvailable,
  publishAppliedActiveServerSnapshot,
} = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { publishHomeAccountChange } =
  await import('@/sync/runtime/orchestration/homeAccountChange');
const { useWorkflowCanvasRunStates } =
  await import('./useWorkflowCanvasRunStates');
const { listWorkflowFlowNotTakenNodeIds, projectWorkflowFlow } = await import('./workflowFlowProjection');
const { useWorkflowEditorRun } = await import('../editor/useWorkflowEditorRun');
const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
const { useWorkflowRunStepOutput } =
  await import('../editor/useWorkflowTestRunPresentation');
const { useWorkflowRunInvocationHistory } =
  await import('../run/useWorkflowRunInvocationHistory');

const route = '/v3/automations/runs/workflow-storage';
const definition = createWorkflowDefinitionFixture({
  blocks: [
    {
      kind: 'wait',
      id: 'fetch',
      document: { text: 'Fetch', references: [], attachments: [] },
    },
    {
      kind: 'wait',
      id: 'draft',
      document: { text: 'Draft', references: [], attachments: [] },
    },
  ],
});
let serverId: string;
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();
beforeEach(async () => {
  previous = storage.getState();
  applied = getAppliedActiveServerSnapshot();
  available = isAppliedActiveServerRuntimeAvailable();
  await home.reset();
  serverId = await home.addHome({
    name: 'Canvas Home',
    serverUrl: 'https://workflow-canvas.test',
    serverIdentityId: 'srv_workflow_canvas',
    accountId: 'canvas-owner',
    currentAccount: true,
  });
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  storage.setState({ profileScope: { serverId, accountId: 'canvas-owner' } });
  home.answer(serverId, '/v1/account/encryption/currentness', {
    body: createPlainAccountEncryptionCurrentnessFixture(),
  });
});
afterEach(async () => {
  await home.reset();
  storage.setState(previous);
  publishAppliedActiveServerSnapshot(applied, available);
});

describe('canvas run status', () => {
  it('follows N status-only updates of the inspected Run without reading one invocation body', async () => {
    const steps: WorkflowInvocationLifecycleV1[][] = [
      ['running', 'pending'],
      ['completed', 'running'],
      ['completed', 'waiting_for_approval'],
      ['completed', 'completed'],
    ];
    let revision = 0;
    home.answer(serverId, route, {
      select: (input) => {
        if (typeof input !== 'object' || input === null || !('operation' in input) || input.operation !== 'invocations.list')
          return { status: 404, body: { error: 'not_found' } };
        const [fetch, draft] = steps[Math.min(revision, steps.length - 1)]!;
        return {
          body: {
            parentRevision: revision + 1,
            invocations: [
              createWorkflowInvocationIndexFixture({
                id: 'root',
                runId: 'run-1',
                lifecycle: 'running',
                contentRevision: String(revision),
              }),
              createWorkflowInvocationIndexFixture({
                id: 'fetch-1',
                runId: 'run-1',
                parentRecordId: 'root',
                memberOrdinal: '0',
                sequence: '1',
                lifecycle: fetch,
                contentRevision: String(revision),
              }),
              createWorkflowInvocationIndexFixture({
                id: 'draft-1',
                runId: 'run-1',
                parentRecordId: 'root',
                memberOrdinal: '1',
                sequence: '2',
                lifecycle: draft,
                contentRevision: String(revision),
              }),
            ],
          },
        };
      },
    });
    const hook = await renderHook(() => {
      const history = useWorkflowRunInvocationHistory('run-1');
      const state = useWorkflowCanvasRunStates({ runId: 'run-1', definition });
      useWorkflowRunStepOutput({ runId: 'run-1', definition, blockId: 'new-draft-step', history });
      return state;
    });
    const lifecycleOf = (nodeId: string) =>
      hook.getCurrent()?.get(nodeId)?.[0]?.lifecycle;
    await waitForHomeGovernance(() =>
      expect([lifecycleOf('fetch'), lifecycleOf('draft')]).toEqual(steps[0]),
    );
    for (let update = 1; update < steps.length; update += 1) {
      revision = update;
      await act(async () =>
        publishHomeAccountChange(serverId, ['workflow-run:run-1']),
      );
      await waitForHomeGovernance(() =>
        expect([lifecycleOf('fetch'), lifecycleOf('draft')]).toEqual(
          steps[update],
        ),
      );
    }
    const reads = home
      .requestsFor(route)
      .map((request) => request.input as Record<string, unknown>);
    expect(reads.length).toBe(steps.length);
    // The falsifier: status rides the bodyless index; no read asks for a body or one exact occurrence.
    expect(
      reads.filter(
        (read) =>
          read.operation !== 'invocations.list' ||
          read.includeContent !== undefined ||
          read.invocationId !== undefined ||
          read.progressEnvelopes !== undefined,
      ),
    ).toEqual([]);
    await hook.unmount();
  });

  it.each([2, 20])('opens only applicable branch decisions with %i unrelated steps', async unrelatedCount => {
    const code = (id: string): WorkflowBlock => ({ kind: 'code', id, code: 'return null;', input: [] });
    const nestedDefinition = createWorkflowDefinitionFixture({
      blocks: [{
        kind: 'if', id: 'outside',
        when: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } },
        then: [{
          kind: 'if', id: 'inside',
          when: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: false }, right: { kind: 'literal', value: true } },
          then: [code('inner-untaken')], otherwise: [code('inner-taken')],
        }],
        otherwise: [code('outer-untaken')],
      }, {
        kind: 'loop', id: 'repeat', repetition: { kind: 'count', count: { kind: 'literal', value: 1 } },
        body: [{
          kind: 'if', id: 'in-loop',
          when: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } },
          then: [code('loop-taken')], otherwise: [code('loop-untaken')],
        }],
      }, {
        kind: 'if', id: 'failure-only', runWhen: 'failure',
        when: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } },
        then: [code('failure-then')], otherwise: [code('failure-otherwise')],
      }, {
        kind: 'if', id: 'in-flight',
        when: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } },
        then: [code('in-flight-then')], otherwise: [code('in-flight-otherwise')],
      }, ...Array.from({ length: unrelatedCount }, (_, index) => code(`unrelated-${index}`))],
    });
    const run = createWorkflowRunSummaryFixture({
      id: 'run-1', ownerAccountId: 'canvas-owner', origin: { kind: 'direct' }, state: 'running',
    });
    const snapshot = await createWorkflowRunListStorageFixture({ runs: [run], definition: nestedDefinition });
    const keyCensus = snapshot.keyCensusByRunId[run.id];
    const loopScope = [{ kind: 'iteration', blockId: 'repeat', index: 0 }] as const;
    const entries: readonly (readonly [
      id: string, parentRecordId: string | null, memberOrdinal: string, blockKind: WorkflowProgressEnvelopeV1['blockKind'],
      blockId: string, scope?: WorkflowProgressEnvelopeV1['invocationPath']['scope'],
      selected?: 'then' | 'otherwise',
    ])[] = [
      ['root', null, '0', 'root', '$root'],
      ['outer', 'root', '0', 'if', 'outside', [], 'then'],
      ['inner', 'outer', '0', 'if', 'inside', [], 'otherwise'],
      ['nested-code', 'inner', '0', 'code', 'inner-taken'],
      ['loop', 'root', '1', 'loop', 'repeat'],
      ['round', 'loop', '0', 'loop', 'repeat', [...loopScope]],
      ['loop-if', 'round', '0', 'if', 'in-loop', [...loopScope], 'then'],
      ['loop-code', 'loop-if', '0', 'code', 'loop-taken', [...loopScope]],
      ['skipped-if', 'root', '2', 'if', 'failure-only'],
      ['running-if', 'root', '3', 'if', 'in-flight'],
      ...Array.from({ length: unrelatedCount }, (_, index) => [
        `unrelated-${index}`, 'root', String(index + 4), 'code', `unrelated-${index}`,
      ] as const),
    ];
    const rows = entries.map(([id, parentRecordId, memberOrdinal, blockKind, blockId, scope = [], selected], sequence) => {
      const index = createWorkflowInvocationIndexFixture({
        id, runId: run.id, parentRecordId, memberOrdinal, sequence: String(sequence),
        lifecycle: id === 'skipped-if' ? 'skipped' : id === 'running-if' || id === 'root' ? 'running' : 'completed',
      });
      const progress = WorkflowProgressEnvelopeV1Schema.parse({
        kind: 'happier.workflow-progress.v1', blockKind, attempt: index.attempt, logicalInvocationRecordId: id,
        invocationPath: { blockId, scope },
        ...(id === 'round' ? { frame: { ownerBlockId: blockId, source: { kind: 'iteration', index: '0' } } } : {}),
        ...(selected === undefined ? {} : { container: { kind: 'if', selected, nextBlockOrdinal: '1' } }),
      });
      const envelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId: run.ownerAccountId, runId: run.id,
          recordId: id, sequence: index.sequence, parentRecordId, memberOrdinal, attempt: index.attempt },
        progress,
      }));
      return { index, envelope };
    });
    home.answer(serverId, route, {
      select: (raw) => {
        const input = raw as { operation?: string; progressEnvelopes?: boolean; invocationId?: string; invocationIds?: string[] };
        if (input.operation === 'get') return { body: { run, keyCensus,
          acceptedEnvelope: snapshot.acceptedEnvelopesByRunId[run.id], checkpointEnvelope: null, resultEnvelope: null } };
        if (input.operation !== 'invocations.list') return { status: 404, body: { error: 'not_found' } };
        const ids = input.invocationId === undefined ? input.invocationIds : [input.invocationId];
        const selected = ids === undefined ? rows : rows.filter(({ index }) => ids.includes(index.id));
        return { body: { invocations: selected.map(({ index }) => index), parentRevision: run.revision,
          ...(input.progressEnvelopes === true ? { keyCensus,
            progressEnvelopesByInvocationId: Object.fromEntries(selected.map(({ index, envelope }) => [index.id, envelope])),
          } : {}),
        } };
      },
    });

    const hook = await renderHook(() => {
      const { detail, history, lifetime, run: shownRun } = useWorkflowEditorRun(run.id);
      const states = useWorkflowCanvasRunStates({
        runId: run.id, definition: detail?.definition ?? null, accountLifetime: lifetime ?? undefined,
        retryAttempt: history.attempt, reportFailure: history.reportFailure,
      });
      return { detail, history, states, shownRun };
    });
    const projection = projectWorkflowFlow(nestedDefinition);
    try {
      await waitForHomeGovernance(() => {
        const { detail, history, states } = hook.getCurrent()!;
        expect(detail?.run.id).toBe(run.id);
        expect(history.failure).toBeNull();
        expect(states?.get('outside')?.[0]?.lifecycle).toBe('completed');
        expect(states?.get('failure-only')?.[0]?.lifecycle).toBe('skipped');
        expect(states?.get('in-flight')?.[0]?.lifecycle).toBe('running');
        expect(states?.get('inner-taken')?.[0]).toMatchObject({ invocationId: 'nested-code', lifecycle: 'completed' });
        expect(states?.get('loop-taken')?.[0]).toMatchObject({ invocationId: 'loop-code', lifecycle: 'completed' });
        expect(states?.get('inside')?.[0]?.selectedBranch).toBe('otherwise');
        expect(states?.get('in-loop')?.[0]?.selectedBranch).toBe('then');
        const notTaken = listWorkflowFlowNotTakenNodeIds(projection, states);
        for (const id of ['outer-untaken', 'inner-untaken', 'loop-untaken']) {
          expect(states?.has(id)).toBe(false);
          expect(notTaken.has(id)).toBe(true);
        }
        expect(notTaken.has('inner-taken')).toBe(false);
        expect(notTaken.has('loop-taken')).toBe(false);
      });
      const opened = home.requestsFor(route).flatMap(({ input }) => {
        const read = input as { progressEnvelopes?: boolean; invocationId?: string; invocationIds?: string[] };
        return read.progressEnvelopes ? read.invocationIds ?? [read.invocationId ?? 'all'] : [];
      });
      expect(opened.sort()).toEqual(['inner', 'loop-if', 'outer', 'running-if']);
      // A live update writes the Run's lean row; the opened detail stays as it was read.
      await act(async () => storage.getState().upsertWorkflowRuns([
        workflowRunRowFromSummary({ ...run, state: 'failed', revision: run.revision + 1 }),
      ], { serverId, accountId: 'canvas-owner' }));
      expect(hook.getCurrent()!.shownRun).toMatchObject({ state: 'failed', revision: run.revision + 1 });
    } finally {
      await hook.unmount();
    }
  });

  it('reads nothing without an inspected Run', async () => {
    const hook = await renderHook(() =>
      useWorkflowCanvasRunStates({ runId: null, definition }),
    );
    expect(hook.getCurrent()).toBeUndefined();
    expect(home.requestsFor(route)).toEqual([]);
    await hook.unmount();
  });
});
