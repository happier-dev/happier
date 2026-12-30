// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { expect, it } from 'vitest';
import { readTriageActionsForSurface } from '../../../actions/actionsCatalog.js';
import { TriageStartEntrySessionInputV1Schema } from '../../../actions/entrySessionProtocol.js';
import { internalTaskRef, type TaskList } from '../../../internalTasks/source.js';
import { testkitTriageActionId } from '../../../sessions/testkit/entrySessionTestkit.test-support.js';
import { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../../../settings/actions.js';
import { createTestkitAccountKv } from '../../../settings/testkit/accountKv.test-support.js';
import { useTriageActions } from '../../actions/useTriageActions.js';
import { buildTriageJob } from './jobModel.js';
import { useTriageJobStart } from './useTriageJobStart.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('launches only startable pieces using their own versions and reports the concurrent Take beside the successful start', async () => {
  const task = { id: 'phase', title: 'Phase', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1 } as const;
  const piece = { ...task, parentId: task.id, readiness: { ready: true }, version: 3 } as const;
  const list: TaskList = { status: 'ok', scope: { accountId: 'owner', serverId: 'server-a' },
    todos: [{ ...task, group: true }, { ...piece, id: 'will-start' },
      { ...piece, id: 'taken-first', version: 7 }, { ...piece, id: 'view-only', access: 'view' },
      { ...piece, id: 'already-done', state: 'completed', done: true }], undoneOrder: [], completedOrder: [] };
  const model = buildTriageJob(list, internalTaskRef(task.id, 'owner', 'owner'));
  const calls: unknown[] = [];
  const catalog = createTestkitAccountKv();
  let start!: ReturnType<typeof useTriageJobStart>;
  function Probe() {
    const configuredActions = useTriageActions();
    start = useTriageJobStart({ model, sourceInstanceId: '11111111-1111-4111-8111-111111111111', canStart: true, configuredActions });
    return null;
  }
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job-start', mountNonce: 'job-start-mount' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(Probe),
    surfaceContext: createSurfaceContextFixture({ targetedContributions: {
      target: { pluginId: 'happier.triage', occurrenceId: 'triage-generation',
        sourceCustody: { kind: 'development', registeredRootId: 'triage-root' } }, points: [],
    } }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      async executeAction({ action, input }) {
        const id = testkitTriageActionId(action);
        if (id === 'actions/read-v1') return readTriageActionsForSurface({ v: 1 }, { catalog: catalog.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1) });
        if (id === 'projects.list') return { items: [], truncated: false };
        if (id === 'tasks.internal.list') return list;
        expect(id).toBe('sessions/start-entry-v1');
        const { entryRef, take } = TriageStartEntrySessionInputV1Schema.parse(input);
        calls.push([entryRef.entryId, take?.expectedVersion]);
        return entryRef.entryId === 'taken-first' ? { v: 1, type: 'linkPending', sessionId: 'lost', disposition: 'created',
          failure: { codes: ['task_version_conflict'] } }
          : { v: 1, type: 'linked', sessionId: 'started', disposition: 'created', delivery: 'accepted', finalOpen: 'suppressed' };
      },
      async selectActionInput() {
        return { kind: 'serverStartDraft', draft: {
          executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } },
          directory: { kind: 'path', path: '/workspace' },
        } };
      },
    },
  }); });
  try {
    const action = start?.actions.find(action => action.actionId === 'fix');
    expect(action).toBeDefined();
    await act(async () => { start?.start(action!); });
    expect(calls).toEqual(expect.arrayContaining([['will-start', 3], ['taken-first', 7]]));
    expect(calls).toHaveLength(2);
    expect(Object.values(start!.results).map(result => result.status)).toEqual(expect.arrayContaining(['started', 'takenFirst']));
    expect(start?.retry).toBeNull();
  } finally {
    await act(async () => { await fixture.dispose(); });
  }
});

it('starts on the other computer the person chose while the page’s own is offline', async () => {
  const task = { id: 'phase', title: 'Phase', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1 } as const;
  const list: TaskList = { status: 'ok', scope: { accountId: 'owner', serverId: 'server-a' },
    todos: [{ ...task, group: true }, { ...task, id: 'piece', parentId: task.id, readiness: { ready: true }, version: 3 }],
    undoneOrder: [], completedOrder: [] };
  const model = buildTriageJob(list, internalTaskRef(task.id, 'owner', 'owner'));
  const catalog = createTestkitAccountKv();
  const seeds: unknown[] = [];
  let start!: ReturnType<typeof useTriageJobStart>;
  function Probe() {
    const configuredActions = useTriageActions();
    start = useTriageJobStart({ model, sourceInstanceId: '11111111-1111-4111-8111-111111111111', canStart: true, configuredActions });
    return null;
  }
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job-start-elsewhere', mountNonce: 'job-start-elsewhere-mount' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(Probe),
    surfaceContext: createSurfaceContextFixture({ targetedContributions: {
      target: { pluginId: 'happier.triage', occurrenceId: 'triage-generation',
        sourceCustody: { kind: 'development', registeredRootId: 'triage-root' } }, points: [],
    } }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ sessionStartReadiness: machine => machine === null ? null
      : machine === 'page' ? { status: 'offline', machineName: 'Shop computer' } : { status: 'ready', machineName: 'Laptop' } }),
    handlers: {
      async executeAction({ action }) {
        const id = testkitTriageActionId(action);
        if (id === 'actions/read-v1') return readTriageActionsForSurface({ v: 1 }, { catalog: catalog.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1) });
        return id === 'projects.list' ? { items: [], truncated: false } : list;
      },
      async selectActionInput({ request }) {
        if ('hostAction' in request && request.hostAction.projection === 'machineTarget') {
          return { kind: 'machineTarget', target: { serverId: 'server-a', machineId: 'laptop' }, machineDisplayName: 'Laptop' };
        }
        if ('draft' in request) seeds.push(request.draft);
        return { kind: 'cancelled' };
      },
    },
  }); });
  try {
    expect(start?.computer?.status).toBe('offline');
    await act(async () => { await start?.chooseComputer?.(); });
    expect(start?.computer).toBeNull();
    await act(async () => { start?.start(start.actions.find(action => action.actionId === 'fix')!); });
    expect(seeds).toEqual([expect.objectContaining({ executionTarget: { serverId: 'server-a', machineId: 'laptop' } })]);
  } finally {
    await act(async () => { await fixture.dispose(); });
  }
});
