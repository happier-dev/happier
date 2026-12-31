import { readFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowStepExecutor } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from './coordinator';
import { createFilmedBrowser, openFilmedPage } from './workflowRunFilm.testkit';

it.each([['failed', 'failed'], ['needs_attention', 'interrupted']] as const)(
  'publishes the %s test film outcome without delaying the Run result', async (kind, state) => {
  const filmOutcomes: unknown[] = [];
  const executeStep: WorkflowStepExecutor = async params => {
    await params.beforeInputAdmission();
    return { kind, code: 'test_failed' };
  };
  const publishTestFilm = async ({ invocationId, keep, capture }: {
    invocationId: string; keep: boolean; capture: Promise<unknown>;
  }) => { filmOutcomes.push({ invocationId, keep, capture: await capture }); };
  const deps = {
    store: createInMemoryWorkflowCoordinatorStore(), executeStep,
    resolveWorkspace: async () => ({ ok: true as const, workspace: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } }),
    browserAccountId: 'requester', rootInvocationRecordId: 'root-test', publishTestFilm,
  };
  const coordinator = createTestWorkflowCoordinator(deps);
  const definition: WorkflowDefinitionV1 = {
    version: 1, purpose: 'test', inputs: [],
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
    blocks: [{ kind: 'step', id: 'check', input: [], result: { kind: 'text' },
      document: { text: 'check', references: [], attachments: [] } }],
  };
  const result = await coordinator.run({ runId: 'failed-with-film', definition, inputs: {},
    executionTarget: { kind: 'session' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } });
  expect(result).toMatchObject({ state });
  expect(filmOutcomes).toEqual([{ invocationId: 'root-test', keep: true,
    capture: { kind: 'unavailable', reason: 'capture_unavailable' } }]);
});

it.each(['before', 'after', 'neither', 'explicit keep'] as const)('settles each wrapped test film after its hooks (%s)', async failure => {
  const filmOutcomes: { invocationId: string; keep: boolean }[] = [];
  const order: string[] = [];
  const store = createInMemoryWorkflowCoordinatorStore();
  const executeStep: WorkflowStepExecutor = async params => {
    await params.beforeInputAdmission();
    order.push(params.step.id);
    return params.step.id === failure ? { kind: 'failed', code: 'test_failed' } : { kind: 'completed', result: 'ok' };
  };
  const publishTestFilm = async ({ invocationId, keep }: { invocationId: string; keep: boolean }) => {
    order.push('film');
    filmOutcomes.push({ invocationId, keep });
  };
  const coordinator = createTestWorkflowCoordinator({
    store, executeStep, publishTestFilm, keepPassedTestFilms: failure === 'explicit keep',
    resolveWorkspace: async () => ({ ok: true as const, workspace: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } }),
    browserAccountId: 'requester',
  });
  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } as const;
  const defaults = { agentTarget };
  const step = (id: string): Extract<WorkflowDefinitionV1['blocks'][number], { kind: 'step' }> => ({
    kind: 'step', id, input: [], result: { kind: 'text' }, document: { text: id, references: [], attachments: [] },
  });
  const child: WorkflowDefinitionV1 = { version: 1, purpose: 'test', inputs: [], defaults, blocks: [step('assert')] };
  const definition: WorkflowDefinitionV1 = { version: 1, purpose: 'suite', inputs: [], defaults, blocks: [
    { kind: 'group', id: 'wrapper', body: [
      { kind: 'group', id: 'setup', purpose: 'setup', body: [step('before')] },
      { kind: 'workflow', id: 'test', workflowRef: 'child', input: {}, onFailure: { then: 'continue' } },
    ], always: [step('after')] },
  ] };
  const executionTarget = { kind: 'session' } as const;
  const materializedLeaves = [
    { sourceKey: '$root', blockId: 'test', kind: 'workflow', childRef: 'child' },
    { sourceKey: '$root', blockId: 'before', kind: 'step' },
    { sourceKey: '$root', blockId: 'after', kind: 'step' },
    { sourceKey: 'child', blockId: 'assert', kind: 'step' },
  ] as const;
  await coordinator.run({ runId: 'suite-with-film', definition, inputs: {}, executionTarget,
    materializedLeaves: materializedLeaves.map(leaf => ({ ...leaf, authoredWorkspace: { kind: 'inherit' }, selection: { agentTarget }, executionTarget })),
    frozenChildren: { child }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
  });
  const test = store.list().find(row => row.path.blockId === 'test');
  expect(test?.lifecycle).toBe(failure === 'before' ? 'failed' : 'completed');
  expect(filmOutcomes).toEqual([{ invocationId: test?.recordId, keep: failure !== 'neither' }]);
  expect(order).toEqual(failure === 'before' ? ['before', 'after', 'film'] : ['before', 'assert', 'after', 'film']);
});

it.each([
  { stop: false, state: 'failed', reason: 'workflow_tests_failed' },
  { stop: true, state: 'cancelled', reason: 'user_cancelled' },
])('settles a $state Run while its Browser encoder is still finishing', async ({ stop, state, reason }) => {
  const signal = new AbortController();
  const bytes = Buffer.from('encoded Browser film');
  const finishStarted = Promise.withResolvers<void>();
  const finishReleased = Promise.withResolvers<void>();
  const published = Promise.withResolvers<Buffer>();
  const browser = await createFilmedBrowser({
    bytes,
    beforeEncoderFinish: async () => {
      finishStarted.resolve();
      await finishReleased.promise;
    },
  });
  const coordinator = createTestWorkflowCoordinator({
    store: createInMemoryWorkflowCoordinatorStore(), browserAccountId: 'requester', rootInvocationRecordId: 'test',
    action: {
      executor: browser.executor,
      buildContext: async ({ runId, authorization }) => ({
        surface: 'agent', authority: 'account_automation', bypassApprovals: true, serverId: 'home',
        runtimeAccountId: 'requester', defaultSessionMachineId: 'machine',
        actionCaller: { kind: 'workflowRun', runId, authorization, authenticatedStarterV1: {
          requestRef: 'film-manual-start', requester: { serverId: 'home', accountId: 'requester' },
        } },
      }),
      observeApproval: async () => { throw new Error('Unexpected approval'); },
      observeRun: async () => { throw new Error('Unexpected Run'); },
    },
    async executeStep(params) {
      await params.beforeInputAdmission();
      if (stop) {
        signal.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
        return { kind: 'cancelled', code: 'user_cancelled' };
      }
      return { kind: 'failed', code: 'test_failed' };
    },
    resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine', directory: browser.directory, checkoutRootPath: browser.directory } }),
    async publishTestFilm({ capture }) {
      try {
        const film = await capture;
        if (film.kind !== 'captured') throw new Error(`Browser film unavailable: ${film.reason}`);
        published.resolve(await readFile(film.path));
        await film.discard();
      } catch (error) {
        published.reject(error);
      }
    },
  });
  const definition: WorkflowDefinitionV1 = {
    version: 1, purpose: 'test', inputs: [],
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
    blocks: [openFilmedPage, { kind: 'step', id: 'check', input: [], result: { kind: 'text' },
      document: { text: 'check', references: [], attachments: [] } }],
  };
  let verdict: Awaited<ReturnType<typeof coordinator.run>> | undefined;
  const run = coordinator.run({ runId: 'finished-with-film', definition, signal: signal.signal, inputs: {}, executionTarget: { kind: 'session' },
    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } }).then(result => { verdict = result; });
  try {
    await finishStarted.promise;
    await vi.waitFor(() => expect(verdict).toMatchObject({ state, ...(stop ? {} : { reason }) }));
    expect(browser.finishedFilms()).toBe(0);
  } finally {
    finishReleased.resolve();
    await run;
    try { expect(await published.promise).toEqual(bytes); }
    finally { await browser.dispose(); }
  }
});
