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
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { graphFixture, makeTaskStartRefuse } from '../../../internalTasks/taskGraph.test-support.js';
import { internalTaskRef, type TaskList } from '../../../internalTasks/source.js';
import { testkitTriageActionId } from '../../../sessions/testkit/entrySessionTestkit.test-support.js';
import { TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../../../settings/actions.js';
import { createTestkitAccountKv } from '../../../settings/testkit/accountKv.test-support.js';
import { useTriageActions } from '../../actions/useTriageActions.js';
import { TriageJobLead, TriageJobStartScope, useTriageJobStartHere } from './JobStart.js';
import { buildTriageJob } from './jobModel.js';
import { TRIAGE_JOB_TOP_TEST_ID_V1, TriageJobTop } from './JobTop.js';
import { useTriageJobWords } from './jobWords.js';
import { useTriageJobStart } from './useTriageJobStart.js';
import german from '../../../../assets/i18n/de.json';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('launches only startable pieces using their own versions and reports the concurrent Take beside the successful start', async () => {
  const graph = await graphFixture();
  graph.rows.set('todo.taken-first', { value: { ...graph.readStored('old'), id: 'taken-first' }, version: 7 });
  makeTaskStartRefuse(graph, 'taken-first', 'claimed');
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
        const request = TriageStartEntrySessionInputV1Schema.parse(input);
        calls.push([request.entryRef.entryId, request.take?.expectedVersion]);
        if (request.entryRef.entryId === 'taken-first') {
          return projectNativeJsonValueForTransport(await graph.kit.invokeAction(id, projectNativeJsonValueForTransport(request)));
        }
        return { v: 1, type: 'linked', sessionId: 'started', disposition: 'created', delivery: 'accepted', finalOpen: 'suppressed' };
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
    await graph.kit.dispose();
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
  { name: 'starts three ready Tasks in the saved Project on one press', scenario: 'direct', count: 3, questions: 0 },
  { name: 'starts in the saved Project rather than the fixed Preset folder', scenario: 'direct', count: 1, questions: 0 },
  { name: 'asks only about the Task without a Project', scenario: 'mixed', count: 3, questions: 1 },
  { name: 'asks once when the saved Project is unreachable', scenario: 'unreachable', count: 3, questions: 1 },
  { name: 'asks once when the Project registry cannot establish exact placement', scenario: 'partial', count: 3, questions: 1 },
  { name: 'asks once when the saved Agent is unavailable', scenario: 'missingAgent', count: 3, questions: 1 },
  { name: 'asks once when the Preset asks for a checkout', scenario: 'askCheckout', count: 3, questions: 1 },
  { name: 'asks once when the Preset asks for placement', scenario: 'askPlacement', count: 3, questions: 1 },
  { name: 'offers one manual Start for a ready Backlog Task', scenario: 'backlog', count: 1, questions: 0 },
  { name: 'asks a colleague who has no Project for the shared job', scenario: 'shared', count: 3, questions: 1 },
])('$name', async ({ scenario, count, questions }) => {
  const agentTarget: AgentExecutionTargetV1 = { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } };
  const targetKey = buildAgentTargetKeyV2(agentTarget);
  const fallbackAgent: AgentExecutionTargetV1 = { ...agentTarget, identity: { ...agentTarget.identity, localId: 'fallback' } };
  const presetTarget = { serverId: 'server-a', machineId: 'machine-a' };
  const taskTarget = { serverId: 'server-a', machineId: 'machine-b' };
  const otherTarget = { serverId: 'server-a', machineId: 'machine-c' };
  const root = { id: 'job', title: 'Build', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1 } as const;
  const piece = { ...root, id: 'piece', parentId: root.id, readiness: { ready: true }, version: 3 } as const;
  const viewer = scenario === 'shared' ? 'colleague' : 'owner';
  const grant = scenario === 'shared' ? { ownerAccountId: 'owner', access: 'edit' as const } : {};
  const each = Array.from({ length: count }, (_, index) => {
    const project = scenario === 'shared' ? undefined : scenario === 'mixed' ? ['project-b', 'project-c'][index] : 'project-b';
    return { ...piece, ...grant, id: `task-${index}`,
      ...(scenario === 'backlog' ? { state: 'backlog' as const } : {}),
      ...(project === undefined ? {} : { startWorkspaceRefId: project }) };
  });
  const list: TaskList = { status: 'ok', scope: { accountId: viewer, serverId: 'server-a' },
    todos: [{ ...root, ...grant, group: true }, ...each,
      ...(scenario === 'backlog'
        ? [
          { ...root, id: 'working', parentId: root.id, state: 'started' as const },
          ...Array.from({ length: 6 }, (_, index) => ({ ...root, id: `done-${index}`, parentId: root.id, state: 'completed' as const, done: true })),
        ]
        : [{ ...piece, ...grant, id: 'ready-backlog', state: 'backlog' as const }]),
      { ...piece, ...grant, id: 'blocked-backlog', state: 'backlog',
        readiness: { ready: false, reason: 'blocker_not_terminal' } },
    ], undoneOrder: [], completedOrder: [] };
  const model = buildTriageJob(list, internalTaskRef(root.id, 'owner', viewer))!;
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
      <Top />
    </TriageJobStartScope>;
  }
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'preset-job-start', mountNonce: 'preset-job-start-mount' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(Surface),
    surfaceContext: createSurfaceContextFixture({ locale: 'de', translations: {
      ...german, 'happier.plugin-ui.newSession.taskInstructionsDefault': 'Mach das und zeig mir das Ergebnis.',
    }, targetedContributions: {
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
            { projectKey: { id: 'project-b' }, ...taskTarget, rootPath: '/project-b', reachable: scenario !== 'unreachable' },
            { projectKey: { id: 'project-c' }, ...otherTarget, rootPath: '/project-c', reachable: true },
          ], truncated: scenario === 'partial' };
          case 'sessions.spawn.profiles.list': return { items: [{ id: 'fixed', name: 'Fixed', preferredAgentTargetKey: targetKey,
            placement: scenario === 'askPlacement' ? 'ask' : { fixed: presetTarget, directory: '/project-a' },
            ...(scenario === 'askCheckout' ? { checkout: 'ask' } : {}) }] };
          case 'agents.backends.list': return { items: [
            { targetKey, agentTarget, enabled: scenario !== 'missingAgent' },
            { targetKey: buildAgentTargetKeyV2(fallbackAgent), agentTarget: fallbackAgent, enabled: true },
          ] };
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
        const directory = request.draft.directory === '/project-b' ? '/project-b' : '/project-a';
        const executionTarget = directory === '/project-b' ? taskTarget : presetTarget;
        return { kind: 'serverStartDraft', draft: {
          executionTarget, agentTarget: scenario === 'missingAgent' ? fallbackAgent : agentTarget,
          directory: { kind: 'path', path: scenario === 'missingAgent' ? '/edited' : directory },
        } };
      },
    },
  }); });
  try {
    const button = await fixture.getByRole('button', { name: count === 1 ? '1 Aufgabe starten' : `${count} Aufgaben starten` });
    if (scenario === 'backlog') {
      const summary = document.querySelector(`[data-testid="${TRIAGE_JOB_TOP_TEST_ID_V1}"]`)?.textContent;
      expect(summary).toContain(german['plugins.triage.tasks.backlog']);
      expect(summary).not.toContain(german['plugins.triage.tasks.job.nothingFree']);
    }
    await act(async () => { await fixture.press(button); });
    expect(drafts).toHaveLength(questions);
    if (questions > 0) {
      expect(drafts[0]).toMatchObject({
        directory: ['shared', 'unreachable', 'mixed'].includes(scenario) ? '/project-a' : '/project-b',
        ...(count === 1 ? {} : { subjectLabel: scenario === 'mixed' ? 'Build' : 'Build +2' }),
        ...(scenario === 'askCheckout' ? { checkoutIntent: 'ask' } : {}),
      });
    }
    expect(starts, JSON.stringify(calls)).toHaveLength(count);
    expect(starts).toEqual(expect.arrayContaining(each.map(({ id, startWorkspaceRefId }) => {
      const project = scenario === 'unreachable' ? 'project-a' : startWorkspaceRefId ?? 'project-a';
      const executionTarget = project === 'project-b' ? taskTarget : project === 'project-c' ? otherTarget : presetTarget;
      return expect.objectContaining({
        entryRef: expect.objectContaining({ entryId: id }),
        take: expect.objectContaining({ expectedVersion: piece.version }),
        delivery: expect.objectContaining({
          text: 'Mach das und zeig mir das Ergebnis.',
          attachments: [expect.objectContaining({ display: expect.objectContaining({ scopeLabel: 'Happier-Aufgaben' }) })],
        }),
        destination: expect.objectContaining({
          spawn: expect.objectContaining({ executionTarget, agentTarget: scenario === 'missingAgent' ? fallbackAgent : agentTarget,
            ...(scenario === 'askCheckout' ? {} : { fixCheckout: 'pressed' }) }),
          materialization: expect.objectContaining({ directory: scenario === 'missingAgent' ? '/edited' : `/${project}` }),
        }),
      });
    })));
  } finally {
    await act(async () => { await fixture.dispose(); });
  }
});
