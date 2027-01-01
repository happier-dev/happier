// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { buildAgentTargetKeyV2, type AgentExecutionTargetV1 } from '@happier-dev/plugin-sdk/agents';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { expect, it } from 'vitest';
import { administerTriageAction, readTriageActionsForSurface } from '../../../actions/actionsCatalog.js';
import { TriageStartEntrySessionInputV1Schema } from '../../../actions/entrySessionProtocol.js';
import { internalTaskRef, type TaskList } from '../../../internalTasks/source.js';
import { testkitTriageActionId } from '../../../sessions/testkit/entrySessionTestkit.test-support.js';
import { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../../../settings/actions.js';
import { createTestkitAccountKv } from '../../../settings/testkit/accountKv.test-support.js';
import { useTriageActions } from '../../actions/useTriageActions.js';
import { TriageJobLead, TriageJobStartScope, useTriageJobStartHere } from './JobStart.js';
import { buildTriageJob } from './jobModel.js';
import { TriageJobTop, TRIAGE_JOB_TOP_TEST_ID_V1 } from './JobTop.js';
import { useTriageJobWords } from './jobWords.js';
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

it.each([
  { name: 'the editable Task Project over a fixed Preset', mixed: false, reachable: true },
  { name: 'separate places for Tasks with different Projects or none', mixed: true, reachable: true },
  { name: 'the ordinary Start when a saved Project is unreachable', mixed: false, reachable: false },
  { name: 'one manual Start for a ready Backlog Task', mixed: false, reachable: true, backlog: true },
])('offers $name from the job Start', async ({ mixed, reachable, backlog }) => {
  const agentTarget: AgentExecutionTargetV1 = { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } };
  const targetKey = buildAgentTargetKeyV2(agentTarget);
  const presetTarget = { serverId: 'server-a', machineId: 'machine-a' };
  const taskTarget = { serverId: 'server-a', machineId: 'machine-b' };
  const otherTarget = { serverId: 'server-a', machineId: 'machine-c' };
  const root = { id: 'job', title: 'Build', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1 } as const;
  const piece = { ...root, id: 'piece', parentId: root.id, readiness: { ready: true }, version: 3 } as const;
  const list: TaskList = { status: 'ok', scope: { accountId: 'owner', serverId: 'server-a' },
    todos: [{ ...root, group: true }, { ...piece, state: backlog ? 'backlog' : 'unstarted', startWorkspaceRefId: 'project-b' },
      ...(backlog ? [
        { ...piece, id: 'blocked-backlog', state: 'backlog' as const,
          readiness: { ready: false as const, reason: 'blocker_not_terminal' as const } },
        { ...root, id: 'working', parentId: root.id, state: 'started' as const },
        ...Array.from({ length: 6 }, (_, index) => ({ ...root, id: `done-${index}`, parentId: root.id, state: 'completed' as const, done: true })),
      ] : []),
      ...(mixed ? [{ ...piece, id: 'other', startWorkspaceRefId: 'project-c' }, { ...piece, id: 'no-project' }] : [])],
    undoneOrder: [], completedOrder: [] };
  const model = buildTriageJob(list, internalTaskRef(root.id, 'owner', 'owner'))!;
  const catalog = createTestkitAccountKv().catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1);
  expect(await administerTriageAction({
    v: 1, kind: 'update', actionId: 'fix', expectedRevision: 'absent', label: 'Work with a preset', enabled: true,
    appliesTo: ['issue'], profileId: 'fixed', workspaceMode: 'repository', target: { kind: 'agent', promptInvocationId: null, delivery: 'compose' },
  }, { catalog, mintActionId: () => 'unused' })).toMatchObject({ status: 'applied' });
  const starts: ReturnType<typeof TriageStartEntrySessionInputV1Schema.parse>[] = [];
  const drafts: unknown[] = [];
  const calls: unknown[] = [];
  function Top() {
    const start = useTriageJobStartHere();
    const words = useTriageJobWords(model);
    return <TriageJobTop model={model} words={words} start={start} questionSessionId={() => undefined}
      onOpen={() => undefined} onSeeCanStart={() => undefined} renderWho={() => null} />;
  }
  function Surface() {
    const configuredActions = useTriageActions();
    return <TriageJobStartScope model={model} sourceInstanceId="11111111-1111-4111-8111-111111111111" canStart
      configuredActions={{ ...configuredActions, actions: configuredActions.actions.filter(action => action.actionId === 'fix') }}>
      <TriageJobLead model={model} isPhase={false} />
      {backlog ? <Top /> : null}
    </TriageJobStartScope>;
  }
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'preset-job-start', mountNonce: 'preset-job-start-mount' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(Surface),
    surfaceContext: createSurfaceContextFixture({ targetedContributions: {
      target: { pluginId: 'happier.triage', occurrenceId: 'triage-generation',
        sourceCustody: { kind: 'development', registeredRootId: 'triage-root' } }, points: [],
    } }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      async executeAction({ action, input }) {
        const id = testkitTriageActionId(action);
        calls.push(id === 'sessions/start-entry-v1' ? { id, input } : id);
        switch (id) {
          case 'actions/read-v1': return readTriageActionsForSurface({ v: 1 }, { catalog });
          case 'tasks.internal.list': return list;
          case 'projects.list': return { items: [
            { projectKey: { id: 'project-a' }, ...presetTarget, rootPath: '/project-a', reachable: true },
            { projectKey: { id: 'project-b' }, ...taskTarget, rootPath: '/project-b', reachable },
            { projectKey: { id: 'project-c' }, ...otherTarget, rootPath: '/project-c', reachable: true },
          ], truncated: false };
          case 'sessions.spawn.profiles.list': return { items: [{ id: 'fixed', name: 'Fixed', preferredAgentTargetKey: targetKey,
            placement: { fixed: presetTarget, directory: '/project-a' }, checkout: 'reuse_workspace' }] };
          case 'agents.backends.list': return { items: [{ targetKey, agentTarget, enabled: true }] };
          case 'sessions/start-entry-v1':
            starts.push(TriageStartEntrySessionInputV1Schema.parse(input));
            return { v: 1, type: 'linked', sessionId: 'started', disposition: 'created', delivery: 'accepted', finalOpen: 'suppressed' };
          default: throw new Error('Unexpected host Action: ' + testkitTriageActionId(action));
        }
      },
      async selectActionInput({ request }) {
        if (!('draft' in request)) return { kind: 'cancelled' };
        expect(starts).toHaveLength(0);
        drafts.push(request.draft);
        const directory = request.draft.directory;
        const executionTarget = directory === '/project-b' ? taskTarget : directory === '/project-c' ? otherTarget : presetTarget;
        return { kind: 'serverStartDraft', draft: { executionTarget, agentTarget,
          directory: { kind: 'path', path: directory === '/project-b' ? '/edited' : String(directory) } } };
      },
    },
  }); });
  try {
    const name = mixed ? 'Start 3 Tasks' : 'Start 1 Task';
    if (backlog) {
      expect(await fixture.getByRole('button', { name })).toBeDefined();
      const summary = document.querySelector(`[data-testid="${TRIAGE_JOB_TOP_TEST_ID_V1}"]`)?.textContent;
      expect(summary).not.toContain('Nothing can start right now');
      expect(summary).toContain('Backlog');
    }
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name })); });
    const firstTarget = reachable ? taskTarget : presetTarget;
    const draftFor = (executionTarget: typeof taskTarget, directory: string) => expect.objectContaining({ executionTarget, directory });
    expect(drafts, JSON.stringify(starts)).toHaveLength(mixed ? 2 : 1);
    expect(drafts).toEqual(expect.arrayContaining([
      draftFor(firstTarget, reachable ? '/project-b' : '/project-a'),
      ...(mixed ? [draftFor(otherTarget, '/project-c')] : []),
    ]));
    expect(starts, JSON.stringify(calls)).toHaveLength(mixed ? 3 : 1);
    const startFor = (entryId: string, executionTarget: typeof taskTarget, directory: string) => expect.objectContaining({
      entryRef: expect.objectContaining({ entryId }),
      destination: expect.objectContaining({
        spawn: expect.objectContaining({ executionTarget }),
        materialization: expect.objectContaining({ directory }),
      }),
    });
    expect(starts).toEqual(expect.arrayContaining([
      startFor('piece', firstTarget, reachable ? '/edited' : '/project-a'),
      ...(mixed ? [startFor('other', otherTarget, '/project-c'), startFor('no-project', presetTarget, '/project-a')] : []),
    ]));
  } finally {
    await act(async () => { await fixture.dispose(); });
  }
});
