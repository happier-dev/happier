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
} from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import type { WorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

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

  it('reads nothing without an inspected Run', async () => {
    const hook = await renderHook(() =>
      useWorkflowCanvasRunStates({ runId: null, definition }),
    );
    expect(hook.getCurrent()).toBeUndefined();
    expect(home.requestsFor(route)).toEqual([]);
    await hook.unmount();
  });
});
