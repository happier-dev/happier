// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { Stack, defineUiSurface } from '@happier-dev/plugin-ui';
import type { HostSessionStartMachine, HostSessionStartReadiness, HostSessionStartSetup, HostSessionStartSetupBlock } from '@happier-dev/plugin-ui/hostApi';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { graphFixture, makeTaskStartRefuse, taskTakeRefusalCases } from '../../../internalTasks/taskGraph.test-support.js';
import { TriageStartEntrySessionInputV1Schema } from '../../../actions/entrySessionProtocol.js';
import { internalTaskRef, type TaskList } from '../../../internalTasks/source.js';
import { TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1 } from '../../../sessions/actionResolution.js';
import { testkitTriageActionId } from '../../../sessions/testkit/entrySessionTestkit.test-support.js';
import { appendMissingTriageDefaultActionsV1 } from '../../../settings/actions.js';
import { TriageJobLead, TriageJobStartButton, TriageJobStartResults, TriageJobStartScope, useTriageJobLead, useTriageJobStartHere } from './JobStart.js';
import { TriageJobTop } from './JobTop.js';
import { TriageJobSubTasks } from './JobSubTasks.js';
import { buildTriageJob } from './jobModel.js';
import { useTriageJobWords } from './jobWords.js';
import { useTriageJobStart } from './useTriageJobStart.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const root = { id: 'phase', title: 'Build', group: true, state: 'unstarted', done: false, createdAt: 1, updatedAt: 1 } as const;
const piece = { state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, parentId: root.id, readiness: { ready: true }, version: 3 } as const;
const list: TaskList = {
  status: 'ok', scope: { accountId: 'owner', serverId: 'server-a' },
  todos: [root, { ...piece, id: 'one', title: 'Build the cart' }, { ...piece, id: 'two', title: 'Add checkout' }],
  undoneOrder: [], completedOrder: [],
};
const model = buildTriageJob(list, internalTaskRef(root.id, 'owner', 'owner'))!;
function withPhases(phases: typeof model.phases): typeof model {
  return { ...model, phases, childPhases: phases, pieces: phases.flatMap(phase => phase.pieces) };
}
const actions = appendMissingTriageDefaultActionsV1([]).filter(action => action.actionId === 'ask' || action.actionId === 'fix');
type Start = NonNullable<ReturnType<typeof useTriageJobStart>>;

let fixture: PluginUiTestkit;
afterEach(async () => { await act(async () => { await fixture?.dispose(); }); });

async function mount(Surface: () => React.ReactElement, handlers: Parameters<typeof createPluginUiTestkit>[0]['handlers'] = {},
  sessionStartReadiness?: (machine: HostSessionStartMachine) => HostSessionStartReadiness | null,
  setupHost: { sessionStartSetupReadiness?: (setup: HostSessionStartSetup | null) => readonly HostSessionStartSetupBlock[] } = {}) {
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job-start-view', mountNonce: 'job-start-view' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(Surface), surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, ...setupHost, ...(sessionStartReadiness === undefined ? {} : { sessionStartReadiness }) }), handlers,
  }); });
}

async function pressButton(name: string) {
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name })); });
}

it('offers the counted Tasks, starts with the chosen action and shows progress with Stop', async () => {
  const start = vi.fn<Start['start']>();
  const stop = vi.fn();
  await mount(function Surface() {
    const words = useTriageJobWords(model);
    const [running, setRunning] = React.useState<Start['running']>(null);
    return <TriageJobStartButton words={words} start={{
      actions, count: model.pieces.length, results: {}, retry: null, running, computer: null, chooseComputer: null,
      start(action) { start(action); setRunning({ started: 1, total: model.pieces.length }); }, cancel: stop,
    }} />;
  });
  await fixture.getByRole('button', { name: 'Start 2 Tasks' });
  await pressButton('Action');
  await act(async () => { await fixture.press(await fixture.getByRole('menuitem', { name: 'Fix' })); });
  expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actionId: 'fix' }));
  await fixture.getByRole('button', { name: 'Starting 1 of 2…' });
  expect(await fixture.queryByRole('button', { name: 'Start 2 Tasks' })).toBeUndefined();
  await pressButton('Stop');
  expect(stop).toHaveBeenCalledOnce();
});

it.each(['can_start', 'backlog'] as const)('leads a whole job to the next phase with Tasks that can start (%s)', async group => {
  const resolveForExecution = vi.fn();
  const opens: unknown[] = [];
  const phase = (key: string, title: string, group: 'working' | 'can_start' | 'backlog') => {
    const piece = { ...model.pieces[0]!, key: `${key}-piece`, phaseKey: key, group };
    return { ...model.phases[0]!, key, task: { ...model.root, key, title }, pieces: [piece] };
  };
  const phases = [phase('understand', 'Understand', 'working'), phase('build', 'Build', group)];
  const job = withPhases(phases);
  await mount(() => <TriageJobStartScope model={job}
    sourceInstanceId="11111111-1111-4111-8111-111111111111" canStart configuredActions={{ actions, resolveForExecution }}>
    <TriageJobLead model={job} isPhase={false} />
  </TriageJobStartScope>, { openSurface: ({ view }: { view: unknown }) => { opens.push(view); } });
  expect(await fixture.queryByRole('button', { name: 'Start 1 Task' })).toBeUndefined();
  await pressButton('Start Build');
  expect(opens).toHaveLength(1);
  expect(resolveForExecution).not.toHaveBeenCalled();
});

it('leads to a begun phase for as long as something in it can start, and then to the next one', async () => {
  const phase = (key: string, title: string, groups: readonly ('done' | 'waiting' | 'can_start')[]) => ({
    ...model.phases[0]!, key, task: { ...model.root, key, title },
    pieces: groups.map((group, index) => ({ ...model.pieces[0]!, key: `${key}-${index}`, phaseKey: key, group })),
  });
  const phases = [phase('build', 'Build', ['done', 'can_start', 'waiting']), phase('move', 'Move', ['can_start'])];
  const begun = withPhases(phases);
  const lead = (shown: typeof begun) => () => <TriageJobStartScope model={shown} sourceInstanceId="11111111-1111-4111-8111-111111111111"
    canStart configuredActions={{ actions, resolveForExecution: vi.fn() }}><TriageJobLead model={shown} isPhase={false} /></TriageJobStartScope>;
  await mount(lead(begun));
  await fixture.getByRole('button', { name: 'Start Build' });
  await act(async () => { await fixture.dispose(); });

  // What is left of it only waits: the next phase doesn't stand still for that.
  const held = [phase('build', 'Build', ['done', 'waiting']), phases[1]!];
  await mount(lead(withPhases(held)));
  await fixture.getByRole('button', { name: 'Start Move' });
  await act(async () => { await fixture.dispose(); });

  const built = [phase('build', 'Build', ['done', 'done']), phases[1]!];
  await mount(lead(withPhases(built)));
  await fixture.getByRole('button', { name: 'Start Move' });
  await act(async () => { await fixture.dispose(); });

  // Where nothing leads, the row of actions is told so: its other controls take the room.
  const Lead = ({ shown }: Readonly<{ shown: typeof begun }>) =>
    <span data-testid="lead">{useTriageJobLead({ model: shown, isPhase: false }) === null ? 'nothing' : 'a button'}</span>;
  const said = async (shown: typeof begun) => {
    await mount(() => <TriageJobStartScope model={shown} sourceInstanceId="11111111-1111-4111-8111-111111111111"
      canStart configuredActions={{ actions, resolveForExecution: vi.fn() }}><Lead shown={shown} /></TriageJobStartScope>);
    const word = document.querySelector('[data-testid="lead"]')?.textContent;
    await act(async () => { await fixture.dispose(); });
    return word;
  };
  const waiting = [phase('build', 'Build', ['done', 'waiting'])];
  expect(await said(withPhases(waiting))).toBe('nothing');
  expect(await said(withPhases(built))).toBe('a button');
  await act(async () => { await fixture.dispose(); });

  await mount(lead(model));
  await fixture.getByRole('button', { name: 'Start 2 Tasks' });
});

it('leads to the chat of the Session that leads the job where nothing starts, and never on a phase', async () => {
  const waiting = withPhases(model.phases.map(phase => ({
    ...phase, task: { ...model.root, key: 'build', title: 'Build' },
    pieces: phase.pieces.map(piece => ({ ...piece, group: 'waiting' })),
  })));
  const opened: unknown[] = [];
  const Lead = (job: NonNullable<Parameters<typeof useTriageJobLead>[0]>) => <>{useTriageJobLead(job)}</>;
  const show = (job: Parameters<typeof Lead>[0]) => mount(() => <TriageJobStartScope model={job.model} sourceInstanceId="11111111-1111-4111-8111-111111111111"
    canStart configuredActions={{ actions, resolveForExecution: vi.fn() }}><Lead {...job} /></TriageJobStartScope>, {
    executeAction: ({ action, input }) => { opened.push([action, input]); return { status: 'opened' } as never; } });

  await show({ model: waiting, isPhase: false, leadSessionId: 'planner' });
  await pressButton('Open the chat');
  expect(opened).toEqual([['session.open', expect.objectContaining({ sessionId: 'planner' })]]);
  await act(async () => { await fixture.dispose(); });

  // Somebody who can't open it is offered nothing.
  await show({ model: waiting, isPhase: false });
  expect(await fixture.queryByRole('button', { name: 'Open the chat' })).toBeUndefined();
  await act(async () => { await fixture.dispose(); });
  await show({ model: waiting, isPhase: true, leadSessionId: 'planner' });
  expect(await fixture.queryByRole('button', { name: 'Open the chat' })).toBeUndefined();
  await act(async () => { await fixture.dispose(); });

  await show({ model, isPhase: false, leadSessionId: 'planner' });
  await fixture.getByRole('button', { name: 'Start 2 Tasks' });
  expect(await fixture.queryByRole('button', { name: 'Open the chat' })).toBeUndefined();
  await act(async () => { await fixture.dispose(); });

  // A job that was finished starts nothing more, and what was said about it stays one press away.
  await show({ model: { ...model, root: { ...model.root, state: 'completed' } }, isPhase: false, leadSessionId: 'planner' });
  await fixture.getByRole('button', { name: 'Open the chat' });
  expect(await fixture.queryByRole('button', { name: 'Start 2 Tasks' })).toBeUndefined();
});

it('keeps Start visible and explains a paused job with no currently free Tasks', async () => {
  const resolveForExecution = vi.fn();
  await mount(function Surface() {
    const words = useTriageJobWords(model);
    const start = useTriageJobStart({
      model: { ...model, pieces: [] }, sourceInstanceId: '11111111-1111-4111-8111-111111111111',
      canStart: true, disabledReason: 'New work is paused', configuredActions: { actions, resolveForExecution },
    });
    return start === null ? <></> : <TriageJobStartButton words={words} start={start} />;
  });
  const button = document.querySelector('[data-testid="triage-job-start"]');
  expect(button?.getAttribute('aria-disabled')).toBe('true');
  expect(document.getElementById(button!.getAttribute('aria-describedby')!)?.textContent).toBe('New work is paused');
  expect(resolveForExecution).not.toHaveBeenCalled();
});

it('shows only the refused Task with its reason and offers the supplied retry', async () => {
  const retry = vi.fn();
  const [started, refused] = model.pieces;
  await mount(function Surface() {
    const words = useTriageJobWords(model);
    return <TriageJobStartResults model={model} words={words} onOpen={() => undefined} start={{
      actions, count: 2, running: null, computer: null, chooseComputer: null, start: vi.fn(), cancel: vi.fn(), retry,
      results: {
        [started!.key]: { status: 'started', sentence: 'Started' },
        [refused!.key]: { status: 'notStarted', sentence: 'The workspace could not be prepared just now, so nothing was started. Try again.' },
      },
    }} />;
  });
  expect(document.body.textContent).toContain(refused!.title);
  expect(document.body.textContent).toContain('The workspace could not be prepared just now');
  expect(document.body.textContent).not.toContain(started!.title);
  await pressButton('Try again');
  expect(retry).toHaveBeenCalledOnce();
});

it('shows the job to a viewer without offering to start its Tasks', async () => {
  const resolveForExecution = vi.fn();
  await mount(function Surface() {
    const words = useTriageJobWords(model);
    const start = useTriageJobStart({
      model, sourceInstanceId: '11111111-1111-4111-8111-111111111111', canStart: false,
      configuredActions: { actions, resolveForExecution },
    });
    return <TriageJobTop model={model} words={words} start={start} onOpen={() => undefined}
      onSeeCanStart={() => undefined} renderWho={() => null} />;
  });
  expect(document.body.textContent).toContain('0 of 2 done');
  expect(await fixture.queryByRole('button', { name: 'Start 2 Tasks' })).toBeUndefined();
  expect(resolveForExecution).not.toHaveBeenCalled();
});

function PhasePage({ whole = model }: Readonly<{ whole?: typeof model }>) {
  const words = useTriageJobWords(whole);
  const start = useTriageJobStartHere();
  return <>
    <TriageJobLead model={whole} isPhase />
    <TriageJobTop model={whole} words={words} around={whole} start={start} onOpen={() => undefined}
      onSeeCanStart={() => undefined} renderWho={() => null} />
  </>;
}
const Phase = () => <TriageJobStartScope model={model} sourceInstanceId="11111111-1111-4111-8111-111111111111" canStart
  configuredActions={{ actions, resolveForExecution: vi.fn() }}><PhasePage /></TriageJobStartScope>;
it.each([
  { label: 'a ready Task and ready Backlog', regular: true, expected: 'one' },
  { label: 'only ready Backlog', regular: false, expected: 'later' },
])('offers and dispatches one Task from a phase with $label', async ({ regular, expected }) => {
  const backlog = { ...piece, id: 'later', title: 'Leave in Backlog', state: 'backlog' } as const;
  const phaseList = { ...list, todos: [root, ...(regular ? [list.todos[1]!] : []), backlog] };
  const whole = buildTriageJob(phaseList, internalTaskRef(root.id, 'owner', 'owner'))!;
  const fix = actions.find(action => action.actionId === 'fix')!;
  const started: string[] = [];
  const drafts: unknown[] = [];
  await mount(() => <TriageJobStartScope model={whole} sourceInstanceId="11111111-1111-4111-8111-111111111111"
    canStart isPhase configuredActions={{ actions: [fix], resolveForExecution: async () => ({ status: 'resolved', action: fix }) }}>
    <PhasePage whole={whole} />
  </TriageJobStartScope>, {
    executeAction({ action, input }) {
      const id = testkitTriageActionId(action);
      if (id === 'projects.list') return { items: [], truncated: false };
      if (id === 'tasks.internal.list') return phaseList;
      expect(id).toBe('sessions/start-entry-v1');
      started.push(TriageStartEntrySessionInputV1Schema.parse(input).entryRef.entryId);
      return { v: 1, type: 'linked', sessionId: 'started', disposition: 'created', delivery: 'accepted', finalOpen: 'suppressed' };
    },
    selectActionInput({ request }) {
      if ('draft' in request) drafts.push(request.draft);
      return { kind: 'serverStartDraft', draft: {
        executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } },
        directory: { kind: 'path', path: '/workspace' },
      } };
    },
  });
  if (regular) expect(document.body.textContent).toContain('1 can start');
  expect(document.querySelector('[data-testid="triage-job-start"]')?.textContent).toBe('Start 1 Task');
  await pressButton('Start 1 Task');
  expect(drafts).toMatchObject([{ subjectLabel: regular ? 'Build the cart' : 'Leave in Backlog' }]);
  expect(started).toEqual([expected]);
});

const startButton = () => document.querySelector('[data-testid="triage-job-start"]')!;

it.each(taskTakeRefusalCases)('shows the stale Task’s current %s refusal on a 390px Job page', async (refusal, sentence) => {
  const fix = actions.find(action => action.actionId === 'fix')!;
  const graph = await graphFixture();
  try {
    const task = { ...graph.readStored('old'), id: 'one', parentId: 'phase' };
    const phase = { ...graph.readStored('other'), id: 'phase', group: true };
    graph.rows.set('todo.phase', { value: phase, version: 3 });
    graph.rows.set('todo.one', { value: task, version: 3 });
    makeTaskStartRefuse(graph, 'one', refusal);
    if (refusal !== 'changed') graph.rows.get('todo.one')!.version++;
    const job = withPhases(model.phases.map(phase => ({ ...phase, pieces: phase.pieces.slice(0, 1) })));
    await mount(() => <Stack style={{ width: 390, maxWidth: '100%' }}>
      <TriageJobStartScope model={job} sourceInstanceId="11111111-1111-4111-8111-111111111111" canStart isPhase configuredActions={{ actions: [fix], resolveForExecution: async () => ({ status: 'resolved', action: fix }) }}>
        <PhasePage whole={job} />
      </TriageJobStartScope>
    </Stack>, {
      async executeAction({ action, input }) {
        const id = testkitTriageActionId(action);
        if (id === 'projects.list') return { items: [], truncated: false };
        if (id === 'tasks.internal.list') return projectNativeJsonValueForTransport(await graph.invoke(id, input));
        expect(id).toBe('sessions/start-entry-v1');
        const request = TriageStartEntrySessionInputV1Schema.parse(input);
        expect(request.take).toEqual({ expectedVersion: 3 });
        return projectNativeJsonValueForTransport(await graph.kit.invokeAction(id, projectNativeJsonValueForTransport(request)));
      },
      selectActionInput() {
        return { kind: 'serverStartDraft', draft: {
          executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.test.agent', localId: 'agent' } },
          directory: { kind: 'path', path: '/workspace' },
        } };
      },
    });
    await pressButton('Start 1 Task');
    expect(document.body.textContent).toContain(sentence);
    expect(document.body.textContent).not.toMatch(/unconfirmed/iu);
    expect(await fixture.queryByRole('button', { name: 'Try again' })).toBeUndefined();
  } finally { await graph.kit.dispose(); }
});

it('says before the press that the computer sleeps, holds Start back and wakes it from there', async () => {
  let answer: HostSessionStartReadiness = { status: 'asleep', machineName: 'Shop computer' };
  let redraw = () => undefined as void;
  const wake = vi.fn(() => { answer = { status: 'waking', machineName: 'Shop computer' }; redraw(); });
  answer = { ...answer, wake: { label: 'Start', onPress: wake, starts: true } };
  await mount(Phase, {}, () => { const [, change] = React.useState(0); redraw = () => change(value => value + 1); return answer; });
  expect(document.body.textContent).toContain('One thing is missing');
  expect(document.body.textContent).toContain('Shop computer is asleep');
  expect(startButton().getAttribute('aria-disabled')).toBe('true');
  await pressButton('Wake it');
  expect(wake).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain('Wakes up');
  expect(await fixture.queryByRole('button', { name: 'Wake it' })).toBeUndefined();
  await act(async () => { answer = { status: 'ready', machineName: 'Shop computer' }; redraw(); });
  expect(document.body.textContent).not.toContain('One thing is missing');
  expect(startButton().getAttribute('aria-disabled')).not.toBe('true');
});

it('offers to add a computer when there is no other one to choose', async () => {
  const add = vi.fn();
  await mount(Phase, {}, () => ({ status: 'offline', machineName: 'Shop computer', addMachine: { label: 'Add a machine', onPress: add } }));
  expect(await fixture.queryByRole('button', { name: 'Use another computer' })).toBeUndefined();
  await pressButton('Add a machine');
  expect(add).toHaveBeenCalledOnce();
});

it.each([['unknown'], ['older App']] as const)('claims nothing about the computer while it knows nothing (%s)', async state => {
  await mount(Phase, {}, state === 'unknown' ? () => ({ status: 'unknown', machineName: 'Shop computer' }) : undefined);
  expect(document.body.textContent).not.toContain('One thing is missing');
  expect(startButton().getAttribute('aria-disabled')).not.toBe('true');
});

it.each([true, false])('says what the Launch Profile lacks and holds that Action until it is repaired (opened phase: %s)', async isPhase => {
  const fix = actions.find(action => action.actionId === 'fix')!;
  const resolveForExecution = vi.fn();
  const repair = vi.fn();
  // On the whole job a second way to start needs nothing.
  const configuredActions = { actions: [{ ...fix, profileId: 'build-profile' }, ...(isPhase ? [] : [{ ...fix, actionId: 'other', label: 'Another way', titleKey: undefined }])], resolveForExecution };
  let resolved = false;
  let pushChange = () => {};
  await mount(function Surface() {
    return <TriageJobStartScope model={model} sourceInstanceId="11111111-1111-4111-8111-111111111111"
      canStart isPhase={isPhase} configuredActions={configuredActions}>
      <ProfilePage />
    </TriageJobStartScope>;
    function ProfilePage() {
      const start = useTriageJobStartHere();
      const words = useTriageJobWords(model);
      return <>
        <TriageJobLead model={model} isPhase={isPhase} />
        <TriageJobTop model={model} words={words} start={start} onOpen={() => undefined}
          onSeeCanStart={() => undefined} renderWho={() => null} {...(isPhase ? { around: model } : {})} />
        <TriageJobSubTasks model={model} words={words} view="list" filter="all" isPhase={isPhase}
          viewerAccountId="owner" nameOf={() => undefined} onOpen={() => undefined} renderWho={() => null}
          onViewChange={() => undefined} onFilterChange={() => undefined} editing={null} />
      </>;
    }
  }, {}, undefined, {
    sessionStartSetupReadiness(setup) {
      const [, redraw] = React.useState(0);
      pushChange = () => redraw(value => value + 1);
      return resolved || setup?.profileId !== 'build-profile' ? []
        : [{ code: 'secret_requirement_unsatisfied', reason: 'A required key is missing', repair: { label: 'Edit profile', onPress: repair } }];
    },
  });
  const missing = document.querySelector('[data-testid="triage-job-missing"]');
  expect(missing?.textContent).toContain('A required key is missing');
  expect(missing?.textContent).toContain('One thing is missing');
  expect(missing?.textContent).toContain(isPhase ? '2 Tasks need it.' : '“Fix” needs it.');
  expect(startButton().textContent).toBe('Start 0 of 2 Tasks');
  expect(startButton().getAttribute('aria-disabled')).toBe('true');
  expect(document.body.textContent).not.toContain('2 can start');
  expect(document.querySelector('[data-testid="triage-job-sub-tasks"]')?.textContent).toContain('Waiting');
  expect(document.querySelector('[data-testid="triage-job-sub-tasks"]')?.textContent).not.toContain('Can start');
  await pressButton('Edit profile');
  expect(repair).toHaveBeenCalledOnce();
  expect(resolveForExecution).not.toHaveBeenCalled();
  await act(async () => { resolved = true; pushChange(); });
  expect(document.querySelector('[data-testid="triage-job-missing"]')).toBeNull();
  expect(startButton().textContent).toBe('Start 2 Tasks');
  expect(document.body.textContent).toContain('2 can start');
  expect(document.querySelector('[data-testid="triage-job-sub-tasks"]')?.textContent).toContain('Can start');
  expect(startButton().getAttribute('aria-disabled')).not.toBe('true');
});

it('names a missing key on a view-only Profile and opens the Start window', async () => {
  const fix = { ...actions.find(action => action.actionId === 'fix')!, profileId: 'view-only-profile' };
  const drafts: unknown[] = [];
  await mount(function Surface() {
    return <TriageJobStartScope model={model} sourceInstanceId="11111111-1111-4111-8111-111111111111"
      canStart isPhase configuredActions={{ actions: [fix], resolveForExecution: async () => ({ status: 'resolved', action: fix }) }}>
      <PhasePage />
    </TriageJobStartScope>;
  }, {
    executeAction({ action }) {
      const id = testkitTriageActionId(action);
      if (id === TRIAGE_SPAWN_PROFILES_LIST_ACTION_ID_V1) {
        return { items: [{ id: fix.profileId, name: 'Shared Profile' }], coverage: 'complete' };
      }
      expect(id).toBe('projects.list');
      return { items: [], truncated: false };
    },
    selectActionInput({ request }) {
      if ('draft' in request) drafts.push(request.draft);
      return { kind: 'cancelled' };
    },
  }, undefined, {
    sessionStartSetupReadiness: setup => setup?.profileId === fix.profileId
      ? [{ code: 'secret_requirement_unsatisfied', reason: 'SHOP_MAIL_KEY is missing' }] : [],
  });
  expect(document.querySelector('[data-testid="triage-job-missing"]')?.textContent).toContain('SHOP_MAIL_KEY');
  expect(startButton().getAttribute('aria-disabled')).not.toBe('true');
  await pressButton('Start 2 Tasks');
  await vi.waitFor(() => expect(drafts).toHaveLength(1));
});
