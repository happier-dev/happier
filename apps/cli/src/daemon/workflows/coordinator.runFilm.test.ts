import { expect, it } from 'vitest';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowStepExecutor } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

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
