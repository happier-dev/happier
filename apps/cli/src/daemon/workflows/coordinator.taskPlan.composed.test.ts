import { describe, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema, createActionExecutor } from '@happier-dev/protocol/actions';
import { INTERNAL_TASK_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { TodoItemV1Schema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { createCliTasksActionDeps } from '@/session/actions/cliActionDeps/tasks';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from './workflowCoordinator.testkit';

describe('Workflow Task plan', () => {
  it('creates new unbegun Tasks in the admitted Project for each start and retains the graph on Retry and resume', async () => {
    const actionId = INTERNAL_TASK_CREATE_ACTION_ID_V1;
    const project = { machineId: 'target-machine', workspaceRefId: 'next-project', directory: '/next/folder' };
    const rows = new Map<string, { key: string; version: number; value: unknown }>();
    let loseFirstPlanReply = true;
    const port: AccountJsonKvCollectionPort = {
      read: async key => rows.get(key) ?? { version: -1, value: null },
      list: async prefix => [...rows.values()].filter(row => row.key.startsWith(prefix)),
      mutate: async mutations => {
        const saved = mutations.map(row => ({ ...row, version: row.version + 1 }));
        for (const row of saved) rows.set(row.key, row);
        if (loseFirstPlanReply && saved.some(row => row.key.startsWith('todo.') && row.key !== 'todo.index')) {
          loseFirstPlanReply = false;
          throw new Error('transport disconnected after commit');
        }
        return { success: true, results: saved };
      },
    };
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      internalTaskAction: async ({ input, context }) => {
        const planSave = context.workflowPlanSave;
        if (!planSave) throw new Error('No admitted Workflow Task plan');
        return await executeInternalTaskAction({
          actionId, input, scope: { serverId: 'home', accountId: planSave.requesterAccountId },
          workflowPlanOrigin: planSave.origin, port, requireCurrent() {}, createId: () => { throw new Error('Expected stable Task IDs'); },
        });
      },
    });
    const definition = {
      version: 1 as const, inputs: [], defaults: {},
      blocks: [{ kind: 'action' as const, id: 'save-plan', actionId, input: { plan: {
        kind: 'literal' as const,
        value: { kind: 'workflow', title: 'Release checklist', tasks: [
          { id: 'build', title: 'Build', howTested: 'Check the logs' },
          { id: 'verify', title: 'Verify', blockedBy: ['build'] },
        ] },
      } } }],
    };
    const start = (runId: string, actionExecutor = executor) => {
      const store = createInMemoryWorkflowCoordinatorStore();
      const coordinator = createTestWorkflowCoordinator({
        store,
        resolveWorkspace: async () => ({ ok: true, workspace: { ...project, checkoutRootPath: project.directory } }),
        executeStep: async () => { throw new Error('Expected an Action'); },
        action: {
          executor: actionExecutor,
          buildContext: async args => ({
            ...buildWorkflowActionContext(args),
            serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'installed-custodian',
            actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } }),
          }),
          observeRun: async () => { throw new Error('No child Run'); },
        },
      });
      return { store, run: () => coordinator.run({
        runId, definition, inputs: {}, executionTarget: { kind: 'session' },
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
        planSaveStart: { project, requesterAccountId: 'requester' },
      }) };
    };
    const first = start('first-run');
    const second = start('second-run');
    expect(await first.run()).toMatchObject({ state: 'interrupted', reason: 'task_storage_unavailable' });
    const prior = first.store.list().find(row => row.blockId === 'save-plan');
    if (!prior) throw new Error('Expected the failed Task plan invocation');
    const retry = await first.store.admitReplacement({ kind: 'retry', prior, recordId: 'save-plan-retry' });
    expect(await first.run()).toMatchObject({ state: 'succeeded' });
    expect(await first.run()).toMatchObject({ state: 'succeeded' });
    expect(first.store.read(retry.key)).toMatchObject({ lifecycle: 'completed', previousAttemptRecordId: prior.recordId });
    expect(await second.run()).toMatchObject({ state: 'succeeded' });

    const transport = vi.fn(() => { throw new Error('Requester storage must stay closed'); });
    const deniedExecutor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      ...createCliTasksActionDeps({ credentials: { token: 'installed-custodian', encryption: null }, serverId: 'home' }, {
        homeAccountId: 'installed-custodian', resolveServerRequestHeaders: transport,
        todoHomeBaseUrl: 'http://unused.test', todoHomeServerId: 'home', actionHomeId: 'home',
        readWorkflowActionReplayPolicy: async () => null, readDeps: createUnavailableActionTransportDeps,
      }),
    });
    const denied = start('requester-without-custody', deniedExecutor);
    expect(await denied.run()).toMatchObject({ state: 'interrupted', reason: 'task_scope_mismatch' });
    expect(denied.store.list().find(row => row.blockId === 'save-plan')).toMatchObject({ reason: 'task_scope_mismatch' });
    expect(transport).not.toHaveBeenCalled();

    const todos = [...rows.values()].filter(row => row.key.startsWith('todo.') && row.key !== 'todo.index')
      .map(row => TodoItemV1Schema.parse(row.value));
    expect(todos).toHaveLength(6);
    for (const [runId, { store }] of [['first-run', first], ['second-run', second]] as const) {
      const step = runId === 'first-run' ? prior : store.list().find(row => row.blockId === 'save-plan');
      const root = todos.find(todo => todo.planOrigin && 'workflow' in todo.planOrigin && todo.planOrigin.workflow.runId === runId);
      expect(root).toMatchObject({ title: 'Release checklist', owner: 'requester', createdBy: 'requester', linkedSessions: {},
        planOrigin: { workflow: { runId, invocationRecordId: step?.recordId, workspaceRefId: project.workspaceRefId } } });
      expect(root?.planOrigin).not.toHaveProperty('sessionId');
      const children = todos.filter(todo => todo.parentId === root?.id);
      const build = children.find(todo => todo.title === 'Build');
      expect(build).toMatchObject({ owner: 'requester', state: 'unstarted', howTested: 'Check the logs', linkedSessions: {}, startWorkspaceRefId: project.workspaceRefId });
      expect(children.find(todo => todo.title === 'Verify')).toMatchObject({
        owner: 'requester', state: 'unstarted', blockedBy: [build?.id], linkedSessions: {},
      });
    }
  });
});
