// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface, List, useListMultiSelectionController } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PluginUiPresentationHostProviderInternal, type PluginUiPresentationHost } from '../../../../../plugin-ui/src/presentationHost/context.js';
import { TriageBulkActionBar } from './BulkActionBar.js';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { graphFixture, makeTaskStartRefuse, taskTakeRefusalCases } from '../../internalTasks/taskGraph.test-support.js';
import { TriageStartEntrySessionInputV1Schema, TriageStartEntrySessionResultV1Schema, TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1 } from '../../actions/entrySessionProtocol.js';
import { TESTKIT_LINK_DISPLAY, TESTKIT_SPAWN_REQUEST } from '../../sessions/testkit/entrySessionTestkit.test-support.js';
import { bindTodoClaimV1, createTodoItemV1, transitionTodoItemV1, type TodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { projectTriageBulkEntryOutcomesV1 } from './bulkSessionOutcome.js';
import { runTriageBulkEntrySessionStartsV1 } from './bulkEntrySessionExecution.js';
import type { TriageBulkSelectedEntryV1 } from './bulkSelectionEntries.js';
import { findInternalTaskStartActionV1 } from '../../internalTasks/taskStart.js';
import { TRIAGE_TASK_DETAIL_DESTINATION_V1 } from '../../composer/openEntryDetails.js';
import { internalTaskRef } from '../../internalTasks/source.js';
import { parseTriageRouteSubPathV1 } from '../navigation/location.js';
import { isTriageBulkSessionOutcomeRetryableV1, readTriageBulkDestinationUnavailableReasonV1, type TriageBulkSessionsPhaseV1, type TriageBulkSettledPhaseV1 } from '../../sessions/bulkEntrySessionsController.js';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../../settings/actions.js';
import { testkitEntryRef } from '../../corpus/testkit/observations.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let fixture: PluginUiTestkit | undefined;
afterEach(async () => { await fixture?.dispose(); fixture = undefined; });

// Icons are a genuine host renderer boundary. The selection and bar beneath it remain real.
const iconHost: PluginUiPresentationHost = {
  renderMarkdown: () => null, renderCodeBlock: () => null, renderPopover: () => null,
  renderIcon: ({ name }) => <span data-icon-token={name} />,
};

it('distinguishes Pin from Unpin by glyph in the selection bar', async () => {
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'pin-glyphs', mountNonce: 'pin-glyphs' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => {
        const store = useListMultiSelectionController({ scopeKey: 'entries', rows: 'collection' });
        React.useEffect(() => { store.replaceWith('task'); }, [store]);
        return <PluginUiPresentationHostProviderInternal host={iconHost}>
          <List items={['task']} keyForItem={item => item} accessibilityLabel="Tasks"
            selection={{ multiple: { store } }} renderItem={item => <List.Item title={item} />}
            footer={<TriageBulkActionBar actions={[]} selectedWorkflowSubjects={() => []}
              destinationUnavailableReason={() => null} phase={{ kind: 'idle' }} selectedActionId={null}
              retryable={false} onRun={() => undefined} onRetry={() => undefined} onCancel={() => undefined}
              onDismiss={() => store.exit()} pins={{ busy: false, unavailableReason: null, onRun: () => undefined }} />} />
        </PluginUiPresentationHostProviderInternal>;
      }), surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
    });
  });
  const glyph = (name: string) => document.querySelector(`[aria-label="${name} selected"] [data-icon-token]`)?.getAttribute('data-icon-token');
  expect(glyph('Pin')).toBe('pin');
  expect(glyph('Unpin')).toBe('close');
});

type Result = TriageBulkSettledPhaseV1['results'][number];
const refusedStart = (key: string): Result => ({ unit: { creationKey: key, entries: [{ key, entryRef: testkitEntryRef(), presentation: { label: key } }] }, status: 'settled',
  outcome: { start: { v: 1, type: 'creationFailed', failureCode: 'permission_denied', failureCause: {
    phase: 'rpc.admission.execution', errorClass: 'Error', errorCode: 'RPC_FORBIDDEN', httpStatus: 403 } }, entries: [] } }) as unknown as Result;

async function mountBar(phase: TriageBulkSessionsPhaseV1, keys: string[], options: {
  openSurface?: (request: { view: unknown; subPath?: string }) => void;
  selected?: boolean; onTryTakeAgain?: () => void; onCancel?: () => void; onDismiss?: () => void;
  handlers?: Parameters<typeof createPluginUiTestkit>[0]['handlers'];
  actions?: React.ComponentProps<typeof TriageBulkActionBar>['actions'];
  onRun?: React.ComponentProps<typeof TriageBulkActionBar>['onRun'];
} = {}): Promise<void> {
  const { selected = true, openSurface, onTryTakeAgain, onCancel, onDismiss, handlers, actions = [], onRun } = options;
  const entries = keys.map(() => ({ entryRef: testkitEntryRef({ kindId: 'issue' }), workflowSubject: 'issue' as const, repository: null }));
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'bulk-bar', mountNonce: keys.join('-') },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => {
        const store = useListMultiSelectionController({ scopeKey: 'entries', rows: 'collection' });
        React.useEffect(() => { if (selected) store.setSelectedKeys(keys); }, [store]);
        return <List items={keys} keyForItem={item => item} accessibilityLabel="Tasks"
          selection={{ multiple: { store } }} renderItem={item => <List.Item title={item} />}
          footer={<TriageBulkActionBar actions={actions} selectedWorkflowSubjects={() => entries.map(({ workflowSubject }) => workflowSubject)}
            destinationUnavailableReason={input => readTriageBulkDestinationUnavailableReasonV1({ ...input, entries })} selectedActionId={null}
            phase={phase}
            takeAgain={onTryTakeAgain === undefined ? undefined : { key: keys[0]!, onPress: onTryTakeAgain }}
            retryable={phase.kind === 'settled' && phase.results.some(isTriageBulkSessionOutcomeRetryableV1)}
            onRun={onRun ?? (() => undefined)} onRetry={() => undefined} onCancel={onCancel ?? (() => undefined)}
            onDismiss={onDismiss ?? (() => store.exit())} pins={{ busy: false, unavailableReason: null, onRun: () => undefined }} />} />;
      }), surfaceContext: createSurfaceContextFixture({ accountScope: { accountId: 'me', serverId: 'home' } }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...handlers, openSurface, presentActionFailure: async ({ failure }) => ({ reason: 'Permission denied', nextStep: null, technicalDetails: [
        { key: 'cause', label: 'Cause code', value: failure.failureCause?.errorCode ?? '' }] }) },
    });
  });
}

async function mountSettled(results: readonly Result[], onTryTakeAgain?: () => void): Promise<void> {
  const keys = results.map(result => result.unit.creationKey);
  await mountBar({ kind: 'settled', results, selectionKeys: keys, unavailableKeys: [], refusals: [] }, keys,
    { onTryTakeAgain });
}

it('shows starting progress and stops the run from the selection bar', async () => {
  const stop = vi.fn();
  await mountBar({ kind: 'starting', started: 1, total: 3 }, ['one', 'two', 'three'], { onCancel: stop });
  await fixture!.getByRole('progressbar', { name: 'Starting 1 of 3…' });
  await act(async () => { await fixture!.press(await fixture!.getByRole('button', { name: 'Stop' })); });
  expect(stop).toHaveBeenCalledOnce();
});

async function startRefusedTask(refusal: typeof taskTakeRefusalCases[number][0]): Promise<Result> {
  const graph = await graphFixture();
  try {
    const unit = { creationKey: 'task', entries: [{ key: 'task', entryRef: graph.ref('old'),
      presentation: { label: 'Existing task' } }] };
    makeTaskStartRefuse(graph, 'old', refusal);
    if (refusal !== 'changed') graph.rows.get('todo.old')!.version++;
    const input = TriageStartEntrySessionInputV1Schema.parse({
      v: 1, entryRef: graph.ref('old'), display: TESTKIT_LINK_DISPLAY, workspaceMode: 'reference_only',
      destination: { kind: 'new', creationKey: 'task', spawn: TESTKIT_SPAWN_REQUEST,
        materialization: { kind: 'referenceOnly', directory: '/workspace' } },
      take: { expectedVersion: 1 },
    });
    const raw = await graph.kit.invokeAction(TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1, projectNativeJsonValueForTransport(input));
    const start = TriageStartEntrySessionResultV1Schema.parse(projectNativeJsonValueForTransport(raw));
    return { unit, status: 'settled', outcome: { start, entries: projectTriageBulkEntryOutcomesV1({
      entries: unit.entries, start, secondaryLinks: [], compose: 'notRequested',
    }) } };
  } finally { await graph.kit.dispose(); }
}

it('explains that the Task changed and lets the person close the result after selection ends', async () => {
  const close = vi.fn();
  const changed = await startRefusedTask('changed');
  await mountBar({ kind: 'settled', results: [changed], selectionKeys: ['task'], unavailableKeys: [], refusals: [] },
    ['task'], { selected: false, onTryTakeAgain: vi.fn(), onDismiss: close });
  expect(document.body.textContent).toContain('This task changed meanwhile. Nothing was sent. Look at it, then try again.');
  expect(await fixture!.queryByRole('button', { name: 'Try again' })).toBeUndefined();
  await act(async () => { await fixture!.press(await fixture!.getByRole('button', { name: 'Close' })); });
  expect(close).toHaveBeenCalledOnce();
});

it('names the Task already started by the requester in a multi-selection', async () => {
  const rows = [['old', 'Existing task'], ['other', 'Waiting task']] as const;
  const graph = await graphFixture({
    rows: new Map([...rows, ['destination', 'Blocker'] as const].map(([id, title]) =>
      [`todo.${id}`, { value: createTodoItemV1({ id, title }, 1), version: 1 }])),
  });
  try {
    const held = await graph.execute('tasks.internal.transition', {
      taskId: 'old', expectedVersion: 1, state: 'started',
      claim: { kind: 'take', takeKey: 'first-press', attemptBinding: { sessionId: 'earlier-session' } },
    });
    expect(held).toMatchObject({ status: 'applied', claimOwnedByCall: true });
    makeTaskStartRefuse(graph, 'other', 'waiting');
    const entries = rows.map(([key, title]): TriageBulkSelectedEntryV1 => {
      const entryRef = graph.ref(key);
      return { key, entryRef, presentation: { label: title }, taskVersion: 1,
        display: TESTKIT_LINK_DISPLAY, lastKnownLocator: TESTKIT_LINK_DISPLAY.locator,
        sourceInstance: { source: entryRef.source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' } };
    });
    const dispatch = vi.fn(async () => { throw new Error('Unexpected Start dispatch'); });
    const action = findInternalTaskStartActionV1(TRIAGE_DEFAULT_ACTIONS_V1);
    expect(action).toBeDefined();
    const results = await runTriageBulkEntrySessionStartsV1({
      host: { executeAction: (id, input) => id === 'tasks.internal.list' ? graph.invoke(id, input) : dispatch() },
      action: action!, units: entries.map(entry => ({ creationKey: entry.key, entries: [entry] })),
      destination: 'oneSessionPerEntry', promptText: 'Start these Tasks', signal: new AbortController().signal,
    });
    expect(dispatch).not.toHaveBeenCalled();
    await mountSettled(results);
    expect(document.body.textContent).toContain('Started · Existing task');
    expect(document.body.textContent).toContain('1 started, 1 not started');
    expect(document.body.textContent).not.toContain('Someone else took this task first');
  } finally { await graph.kit.dispose(); }
});

it('explains who took a single stale Task without asking for a second press', async () => {
  const stopped = await startRefusedTask('claimed');
  await mountSettled([stopped]);
  expect(document.body.textContent).toContain('Someone else took this task first. Nothing was sent.');
  expect(document.body.textContent).not.toContain('This task changed meanwhile');
});

it('keeps Done visible when a normal selection ends after the Task finishes', async () => {
  const stopped = await startRefusedTask('finished');
  await mountBar({ kind: 'settled', results: [stopped], selectionKeys: ['task'], unavailableKeys: [], refusals: [] },
    ['task'], { selected: false });
  expect(document.body.textContent).toContain('Done');
  await fixture!.getByRole('button', { name: 'Close' });
});

it.each(taskTakeRefusalCases)('counts the Task store’s %s refusal apart from a lost reply', async (refusal, sentence) => {
  const stopped = await startRefusedTask(refusal);
  const lost: Result = { unit: refusedStart('Lost reply').unit, status: 'unknownOutcome' };
  await mountSettled([stopped, lost]);

  expect(document.body.textContent).toContain(sentence);
  expect(document.body.textContent).toContain('1 unconfirmed, 1 not started');
});

it('says in words that one Task did not start and why, and takes it again', async () => {
  let again = 0;
  await mountSettled([refusedStart('task')], () => { again += 1; });
  await vi.waitFor(() => expect(document.body.textContent).toContain('This session could not be created. Permission denied'));
  expect(document.body.textContent).not.toMatch(/RPC_FORBIDDEN|permission_denied|\d (started|unconfirmed|not started|could not be used)/u);
  await act(async () => { await fixture!.press(await fixture!.getByRole('button', { name: 'Try again' })); });
  expect(again).toBe(1);
});

it('explains a typed workspace refusal when several sessions did not start', async () => {
  const refused = (key: string): Result => ({
    ...refusedStart(key),
    status: 'settled',
    outcome: { start: {
      v: 1, type: 'workspacePreparationFailed', reason: 'refused', retryable: false,
      failure: { codes: ['permission_denied'] },
    }, entries: [] },
  });
  await mountSettled([refused('one'), refused('two')]);
  await vi.waitFor(() => expect(document.body.textContent).toContain('2 not started: Permission denied'));
});

it('counts only what happened for several, with the reason of the first refusal', async () => {
  await mountSettled([refusedStart('one'), refusedStart('two')]);
  await vi.waitFor(() => expect(document.body.textContent).toContain('2 not started: Permission denied'));
  expect(document.body.textContent).not.toMatch(/0 |RPC_FORBIDDEN/u);
});

function choiceStart(issue: string, tasks: readonly [string, string]): Result {
  const unit = refusedStart(issue).unit;
  const start = {
    v: 1, type: 'linkPending', sessionId: 'empty', disposition: 'created', restartRequired: true,
    outsideTake: { status: 'task_choices', choices: tasks.map(title => ({
      task: { ownerAccountId: 'me', taskId: title.toLowerCase() }, title,
    })) },
  } as const;
  return { unit, status: 'settled', outcome: {
    start, entries: projectTriageBulkEntryOutcomesV1({ entries: unit.entries, start, secondaryLinks: [], compose: 'applied' }),
  } };
}

it('opens the chosen Task when one issue has several Tasks', async () => {
  const openSurface = vi.fn<(request: { view: unknown; subPath?: string }) => void>();
  const keys = ['Issue A'];
  await mountBar({
    kind: 'settled', results: [choiceStart('Issue A', ['First', 'Second'])],
    selectionKeys: keys, unavailableKeys: [], refusals: [],
  }, keys, { openSurface });

  expect(document.body.textContent).toContain('several of your Tasks');
  expect(document.body.textContent).not.toContain('Try again');
  expect(document.body.textContent).not.toContain('took this task first');
  await fixture!.getByRole('button', { name: 'First' });
  await act(async () => { await fixture!.press(await fixture!.getByRole('button', { name: 'Second' })); });
  const request = openSurface.mock.calls[0]?.[0];
  expect(request?.view).toEqual(TRIAGE_TASK_DETAIL_DESTINATION_V1);
  const lens = parseTriageRouteSubPathV1(request?.subPath);
  expect(lens.selection).toEqual(internalTaskRef('second', 'me', 'me'));
  expect(lens.filters.tasks).toBe('mine');
});

async function mountTaskChoice(todos: readonly TodoItemV1[], finishedSessionId?: string): Promise<void> {
  await mountBar({
    kind: 'settled', results: [choiceStart('Issue A', ['First', 'Second'])],
    selectionKeys: ['Issue A'], unavailableKeys: [], refusals: [],
  }, ['Issue A'], { handlers: {
    executeAction: ({ action }) => {
      expect(action).toBe('tasks.internal.list');
      return JSON.parse(JSON.stringify({ status: 'ok', scope: { accountId: 'me', serverId: 'home' },
        todos: todos.map(todo => ({ ...todo, version: 1 })), undoneOrder: [], completedOrder: [] }));
    },
    readSession: ({ sessionId }) => ({ sessionId, title: 'Fix', lifecycle: 'active', runtime: 'idle', operational: 'ready',
      agent: { agentId: 'claude', displayName: 'Claude' }, ...(sessionId === finishedSessionId ? { settled: true } : {}),
      workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' }, pendingPermissions: [] }),
  } });
}

it('tells Tasks with the same title apart by their state, agent and age', async () => {
  const now = Date.now();
  const day = 86_400_000;
  const task = (id: string) => createTodoItemV1({ id, title: 'Accept every postcode' }, now - 9 * day);
  await mountTaskChoice([
    bindTodoClaimV1(task('first'), { sessionId: 'worker' }, now - 2 * day),
    transitionTodoItemV1(task('second'), 'completed', now - 5 * day),
  ]);
  await vi.waitFor(() => {
    expect(document.body.textContent).toContain('In progress · Claude · 2 days ago');
    expect(document.body.textContent).toContain('Done · 5 days ago');
  });
});

it('says a Task is ready for review once it was returned, not when the agent that has it ends a turn', async () => {
  const now = Date.now();
  const day = 86_400_000;
  const taken = (id: string, sessionId: string) => bindTodoClaimV1(
    createTodoItemV1({ id, title: 'Accept every postcode' }, now - 9 * day), { sessionId }, now - 2 * day);
  await mountTaskChoice([transitionTodoItemV1(taken('first', 'returned'), 'ready_for_review', now - 2 * day), taken('second', 'finished')], 'finished');
  await vi.waitFor(() => {
    expect(document.body.textContent).toContain('Ready for review · Claude · 2 days ago');
    expect(document.body.textContent).toContain('In progress · Claude · 2 days ago');
  });
});

it('shows when each Task was created if state, agent and age are the same', async () => {
  const now = Date.now();
  const hour = 3_600_000;
  const working = (id: string, createdAt: number) => bindTodoClaimV1(
    createTodoItemV1({ id, title: 'Accept every postcode' }, createdAt), { sessionId: 'worker' }, now - 3 * hour);
  await mountTaskChoice([working('first', now - 5 * hour), working('second', now - 4 * hour)]);
  await vi.waitFor(() => expect(document.body.textContent).toContain('In progress · Claude · '));
  const rows = [...document.querySelectorAll('[aria-label*=", In progress · Claude · "]')]
    .map(row => row.getAttribute('aria-label')!.split(', ').slice(1).join(', '));
  expect(rows).toHaveLength(2);
  expect(new Set(rows).size).toBe(2);
});

it('keeps the started and left counts beside the issues that require a choice or changed', async () => {
  const started: Result = {
    unit: refusedStart('Running issue').unit, status: 'settled',
    outcome: { start: { v: 1, type: 'linked', sessionId: 'running', disposition: 'created' }, entries: [] },
  };
  const lostUnit = refusedStart('Changed Task').unit;
  const lost = { v: 1, type: 'linkPending', sessionId: 'lost', disposition: 'created', restartRequired: true,
    takeRefusal: 'task_version_conflict' } as const;
  await mountSettled([
    started, choiceStart('Issue A', ['First', 'Second']), choiceStart('Issue B', ['Third', 'Fourth']),
    { unit: lostUnit, status: 'settled', outcome: {
      start: lost, entries: projectTriageBulkEntryOutcomesV1({
        entries: lostUnit.entries, start: lost, secondaryLinks: [], compose: 'applied',
      }),
    } },
  ]);

  const text = document.body.textContent;
  expect(text).toContain('1 started, 1 not started, 2 could not be used');
  expect(text).toContain('This task changed meanwhile. Nothing was sent. Look at it, then try again.');
  expect(text).toMatch(/Issue A.*several of your Tasks.*First.*Second.*Issue B.*several of your Tasks.*Third.*Fourth/su);
});

it('opens the one Session that started beside the issue somebody else has', async () => {
  const taken = refusedStart('Stock count').unit.entries[0]!;
  const free = refusedStart('Gift wrap').unit.entries[0]!;
  const unit = { creationKey: 'all', entries: [taken, { ...free, entryRef: testkitEntryRef({ entryId: 'free' }) }] };
  const start = { v: 1, type: 'linked', sessionId: 'both', disposition: 'created', finalOpen: 'deferred', delivery: 'accepted',
    outsideTakeRefusals: [{ entryRef: taken.entryRef, refusal: {
      status: 'task_claimed', task: { ownerAccountId: 'owner', taskId: 'task' }, holder: { sessionId: 'other' },
    } }],
  } as const;
  await mountBar({ kind: 'settled', results: [{ unit, status: 'settled', outcome: { start, entries: projectTriageBulkEntryOutcomesV1({
    entries: unit.entries, start, secondaryLinks: ['created'], compose: 'notRequested',
  }) } }], selectionKeys: ['Stock count', 'Gift wrap'], unavailableKeys: [], refusals: [] }, ['Stock count', 'Gift wrap']);
  await vi.waitFor(() => expect(document.body.textContent).toMatch(/Started · Gift wrap.*Stock count.*Someone else took this task first/su));
  await expect(fixture!.getByRole('button', { name: 'Open' })).resolves.toBeDefined();
});

it.each([
  { path: 'one entry', readable: true }, { path: 'one entry', readable: false },
  { path: 'grouped', readable: true }, { path: 'grouped', readable: false },
])('names the refused issue and uses only a readable holder title ($path, $readable)', async ({ path, readable }) => {
  const unit = refusedStart('Ticket 17').unit;
  const refusal = { status: 'task_claimed', task: { ownerAccountId: 'owner', taskId: 'task' },
    holder: { sessionId: 'private-holder' } } as const;
  const start = { v: 1, type: 'linkPending', sessionId: 'empty', disposition: 'created',
    ...(path === 'one entry' ? { outsideTake: refusal } : { outsideTakeRefusals: [{ entryRef: unit.entries[0]!.entryRef, refusal }] }),
  } as const;
  const outcome = { start, entries: projectTriageBulkEntryOutcomesV1({
    entries: unit.entries, start, secondaryLinks: [], compose: 'notRequested',
  }) };
  await mountBar({ kind: 'settled', results: [{ unit, status: 'settled', outcome }],
    selectionKeys: ['Ticket 17'], unavailableKeys: [], refusals: [] }, ['Ticket 17'], {
    handlers: { readSession: async ({ sessionId }) => readable ? {
      sessionId, title: 'Release fixes', lifecycle: 'active', runtime: 'idle', operational: 'ready',
      workStatus: { state: 'ready', bucket: 'finished', tone: 'neutral', attentionType: null, word: 'Ready' },
      pendingPermissions: [],
    } : null },
  });
  await vi.waitFor(() => expect(document.body.textContent).toContain('Someone else took this task first. Nothing was sent.'));
  if (readable) await vi.waitFor(() => expect(document.body.textContent).toContain('Taken by Release fixes'));
  expect(document.body.textContent).toContain('Ticket 17');
  expect(document.body.textContent).not.toContain('private-holder');
  expect(document.body.textContent).not.toContain('Try again');
});

it('offers to start one or two Sessions for two issues before the person has chosen an action', async () => {
  const onRun = vi.fn();
  await mountBar({ kind: 'idle' }, ['one', 'two'], { actions: TRIAGE_DEFAULT_ACTIONS_V1, onRun });
  const offered = [...document.querySelectorAll('button, [role="button"]')].map(button => button.getAttribute('aria-label') ?? button.textContent);
  expect(offered).toEqual(expect.arrayContaining(['One session for all', 'A session each']));
  await act(async () => { await fixture!.press(await fixture!.getByRole('button', { name: 'A session each' })); });
  expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ destination: 'oneSessionPerEntry',
    action: expect.objectContaining({ label: 'Fix' }) }));
});
