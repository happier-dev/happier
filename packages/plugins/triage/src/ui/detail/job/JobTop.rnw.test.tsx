// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import type { SessionQuestionProps } from '@happier-dev/plugin-ui/components';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, expect, it } from 'vitest';
import { PluginUiPresentationHostProviderInternal, useOptionalPluginUiPresentationHost } from '../../../../../../plugin-ui/src/presentationHost/context.js';
import { internalTaskRef, type TaskList } from '../../../internalTasks/source.js';
import { phaseCameBackModel } from './phaseCameBackModel.js';
import { TriageJobTop } from './JobTop.js';
import { buildTriageJob, localRefKey, type TriageJobActivity, type TriageJobPiece } from './jobModel.js';
import { useTriageJobWords } from './jobWords.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let fixture: PluginUiTestkit;
afterEach(async () => { await act(async () => { await fixture?.dispose(); }); });

const task = { state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, version: 1, parentId: 'job' } as const;
const list: TaskList = {
  status: 'ok', scope: { accountId: 'owner', serverId: 'server-a' },
  todos: [
    { state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, version: 1, id: 'job', title: 'Build', group: true },
    { ...task, id: 'texts', title: 'Agree on the texts' },
    { ...task, id: 'cart', title: 'Build the cart' },
    { ...task, id: 'checkout', title: 'Add checkout', blockedBy: [internalTaskRef('cart', 'owner', 'owner')] },
    { ...task, id: 'gift', title: 'Use a gift card' },
  ],
  undoneOrder: [], completedOrder: [],
};

type Address = NonNullable<SessionQuestionProps['candidates'][number]['task']>;

/** Stands in for the App, which knows which of these Sessions waits for an answer. */
function QuestionHost(props: React.PropsWithChildren<{ answerable: string; about?: Address; onCandidates?: (sessionIds: string[]) => void; onWorkers?: (names: string[]) => void; onPreview?: (editions: readonly string[]) => void }>) {
  const host = useOptionalPluginUiPresentationHost()!;
  return <PluginUiPresentationHostProviderInternal host={{ ...host,
    renderWorkerUpdateCard: ({ run, taskResult }) => <>{`${taskResult === 'run' ? 'Open Run' : 'Files from'} ${run.runId}`}</>,
    renderReturnedArtifactPreview: ({ results }) => {
      const editions = results.map(result => `${result.artifactId} v${result.bodyVersion}`);
      props.onPreview?.(editions);
      return <>{editions.join(', ')}</>;
    },
    renderSessionQuestion: ({ candidates }: SessionQuestionProps) => {
    props.onCandidates?.(candidates.filter(candidate => candidate.task === undefined).map(candidate => candidate.sessionId));
    const drawn = candidates.find(({ sessionId, task }) => sessionId === props.answerable
      && (task === undefined || (task.taskId === props.about?.taskId && task.ownerAccountId === props.about.ownerAccountId)));
    return drawn === undefined ? null : <>{drawn.detail}<button type="button" role="button">The question</button></>;
  }, renderTaskWorkerScreens: ({ workers }) => {
    props.onWorkers?.(workers.map(worker => `${worker.title}: ${worker.sessionId}`));
    return null;
  } }}>
    {props.children}
  </PluginUiPresentationHostProviderInternal>;
}

async function show(sessions: Readonly<Record<string, string>>, answerable: string,
  options: Readonly<{ tasks?: TaskList; activity?: ReadonlyMap<string, TriageJobActivity>; phase?: boolean; open?: string; about?: Address; onCandidates?: (sessionIds: string[]) => void; working?: Readonly<Record<string, string>>; onWorkers?: (names: string[]) => void; onPreview?: (editions: readonly string[]) => void }> = {}) {
  const tasks = options.tasks ?? list;
  const job = buildTriageJob(tasks, internalTaskRef('job', 'owner', 'owner'), { activity: options.activity })!;
  const built = options.open === undefined ? job : buildTriageJob(tasks, internalTaskRef(options.open, 'owner', 'owner'))!;
  const pieces = options.activity !== undefined ? built.pieces : built.pieces.map(piece => piece.title in sessions
    ? { ...piece, group: 'needs_you' as const }
    : piece.title in (options.working ?? {}) ? { ...piece, group: 'working' as const, takenBySessionId: options.working![piece.title]! } : piece);
  const model = { ...built, pieces };
  const session = (piece: TriageJobPiece) => sessions[piece.title];
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job-top', mountNonce: 'job-top' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(function Surface() {
      const words = useTriageJobWords(model);
      return <QuestionHost answerable={answerable} about={options.about} onCandidates={options.onCandidates} onWorkers={options.onWorkers} onPreview={options.onPreview}>
        <TriageJobTop model={model} words={words} start={null} questionSessionId={session} around={options.open !== undefined ? job : options.phase === true ? model : null}
          cameBack={options.open === undefined ? null : phaseCameBackModel(model, job)}
          onOpen={() => undefined} onSeeCanStart={() => undefined} renderWho={() => null} />
      </QuestionHost>;
    }),
    surfaceContext: createSurfaceContextFixture({ accountScope: list.scope }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }), handlers: {},
  }); });
  // The picture names its squares for a screen reader; only the words beside the question count here.
  return [...document.querySelectorAll<HTMLElement>('[role="button"]')].map(row => row.textContent ?? '').join('\n');
}

/** Whose question the top asks the App for, first one first. */
async function candidates(sessions: Readonly<Record<string, string>>, tasks: TaskList, phase = false) {
  let asked: string[] = [];
  await show(sessions, 'nobody', { tasks, phase, onCandidates: ids => { asked = ids; } });
  return asked;
}

it('names the Task whose agent asks, also in a short job', async () => {
  expect(await show({ 'Agree on the texts': 'session-texts', 'Build the cart': 'session-cart' }, 'session-texts'))
    .toContain('Agree on the texts');
});

it('keeps questions and active work visible even when the Tasks are in Backlog', async () => {
  const tasks: TaskList = { ...list, todos: list.todos.map(row => ['texts', 'cart', 'gift'].includes(row.id)
    ? { ...row, state: 'backlog', ...(row.id === 'cart' ? { claimedAt: 1, attemptBinding: { sessionId: 'session-cart' } } : {}) }
    : row) };
  const key = (id: string) => localRefKey(internalTaskRef(id, 'owner', 'owner'), 'owner');
  const activity = new Map<string, TriageJobActivity>([
    [key('texts'), { questionWaiting: true }],
    [key('cart'), { running: true }],
  ]);
  let workers: string[] = [];
  const shown = await show({ 'Agree on the texts': 'session-texts' }, 'session-texts', {
    tasks, activity, onWorkers: names => { workers = names; },
  });
  expect(shown).toContain('Agree on the texts');
  expect(shown).toContain('The question');
  expect(workers).toEqual(['Build the cart: session-cart']);
  expect(buildTriageJob(tasks, internalTaskRef('job', 'owner', 'owner'), { activity })?.pieces)
    .toEqual(expect.arrayContaining([
      expect.objectContaining({ key: key('texts'), group: 'needs_you' }),
      expect.objectContaining({ key: key('cart'), group: 'working' }),
      expect.objectContaining({ key: key('gift'), group: 'backlog' }),
    ]));
});

it('names the Task that holds the most up when one Session works on several', async () => {
  const shown = await show({ 'Agree on the texts': 'one-session', 'Build the cart': 'one-session' }, 'one-session');
  expect(shown).toContain('Build the cart');
  expect(shown).not.toContain('Agree on the texts');
});

it('asks what the Session that planned the job wants to know, after the agents at work', async () => {
  const planned: TaskList = { ...list, todos: list.todos.map(row => row.id === 'job' ? { ...row, savedLeadSessionId: 'session-lead' } : row) };
  expect(await candidates({}, planned)).toEqual(['session-lead']);
  await act(async () => { await fixture.dispose(); });
  expect(await candidates({ 'Agree on the texts': 'session-texts' }, planned)).toEqual(['session-texts', 'session-lead']);
});

it('leaves that question to the job when only a phase is open', async () => {
  const planned: TaskList = { ...list, todos: list.todos.map(row => row.id === 'job' ? { ...row, savedLeadSessionId: 'session-lead' } : row) };
  expect(await candidates({ 'Agree on the texts': 'session-texts' }, planned, true)).toEqual(['session-texts']);
});

const phased: TaskList = { ...list, todos: [
  { ...list.todos[0]!, savedLeadSessionId: 'session-lead' },
  { ...task, id: 'pay', title: 'Payment', group: true }, { ...task, id: 'card', title: 'Pay by card', parentId: 'pay' },
  { ...task, id: 'send', title: 'Delivery', group: true }, { ...task, id: 'prices', title: 'Delivery prices', parentId: 'send' },
] };
const about = (taskId: string, ownerAccountId = 'owner') => ({ tasks: phased, about: { taskId, ownerAccountId } });

it('counts a begun phase the same while it waits for an answer', async () => {
  const tasks: TaskList = { ...phased, todos: phased.todos.map(row => row.id === 'pay' ? { ...row, state: 'started' } : row) };
  const built = buildTriageJob(tasks, internalTaskRef('job', 'owner', 'owner'))!;
  const model = { ...built, phases: built.phases.map(phase => ({ ...phase, questionWaiting: true as const })) };
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job-words', mountNonce: 'job-words' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(function Surface() {
      const words = useTriageJobWords(model);
      return <>{model.phases.map(phase => `${phase.task?.title}: ${words.phaseSummary(phase)}`).join(', ')}</>;
    }),
    surfaceContext: createSurfaceContextFixture({ accountScope: list.scope }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }), handlers: {},
  }); });
  // Nobody began the second, so there is only its size to say.
  expect(document.body.textContent).toContain('Payment: 0 of 1, Delivery: 1');
});

it('draws the edition returned by the Task that needs review in a phase', async () => {
  const withReturn: TaskList = { ...phased, todos: phased.todos.map(row => row.id !== 'card' ? row
    : { ...row, state: 'ready_for_review', results: [{ artifactId: 'checkout-screenshot', bodyVersion: 2 }] }) };
  await show({}, 'nobody', { tasks: withReturn, open: 'pay' });
  expect(document.body.textContent).toContain('checkout-screenshot v2');
});

it.each(['report', 'files'] as const)('shows the phase result as %s when there is no edition', async (kind) => {
  const report = 'Payment by card is ready.';
  const withReturn: TaskList = { ...phased, todos: phased.todos.map(row => row.id !== 'card' ? row
    : { ...row, state: 'ready_for_review', ...(kind === 'report' ? { report } : {}),
      runLink: { sessionId: 'worker', runId: 'payment-run' } }) };
  await show({}, 'nobody', { tasks: withReturn, open: 'pay' });
  const content = document.body.textContent;
  expect(content).toContain(kind === 'report' ? report : 'Files from payment-run');
  expect(content).not.toContain(kind === 'report' ? 'Files from payment-run' : report);
  expect(content).toContain('Open Run payment-run');
});

it('names on the job the phase or Task the planner asks about', async () => {
  const phase = await show({}, 'session-lead', about('send'));
  expect(phase).toContain('DeliveryWaits for your answer');
  expect(phase).toContain('The question');
  await act(async () => { await fixture.dispose(); });
  expect(await show({}, 'session-lead', about('card'))).toContain('Pay by cardPayment · Waits for your answer');
});

it('names that Task too when the planner itself works on another one', async () => {
  const shown = await show({ 'Delivery prices': 'session-lead' }, 'session-lead', about('card'));
  expect(shown).toContain('Pay by cardPayment · Waits for your answer');
  expect(shown).not.toContain('Delivery pricesDelivery · Waits for your answer');
});

it('shows on a phase only what the planner asks about it or a Task in it', async () => {
  expect(await show({}, 'session-lead', { ...about('pay'), open: 'pay' })).toContain('The question');
  for (const [taskId, owner] of [['send', 'owner'], ['prices', 'owner'], ['card', 'somebody-else']] as const) {
    await act(async () => { await fixture.dispose(); });
    expect(await show({}, 'session-lead', { ...about(taskId, owner), open: 'pay' }), taskId).not.toContain('The question');
  }
  await act(async () => { await fixture.dispose(); });
  expect(await show({}, 'session-lead', { ...about('card'), open: 'pay' })).toContain('Waits for your answer');
});

it('says how many Tasks wait for the one a question is about', async () => {
  await show({ 'Build the cart': 'session-cart' }, 'session-cart');
  expect(document.body.textContent).toContain('1 waits for it');
  await act(async () => { await fixture.dispose(); });
  await show({ 'Agree on the texts': 'session-texts' }, 'session-texts');
  expect(document.body.textContent).not.toContain('for it');
});

const PICTURE = '[data-testid="triage-job-picture"]';
it('shows each agent of a small job on its own screen, and blocks once there are phases or more than five agents', async () => {
  let shown: string[] = [];
  const onWorkers = (names: string[]) => { shown = names; };
  await show({}, 'nobody', { onWorkers, working: { 'Agree on the texts': 'one', 'Build the cart': 'two', 'Use a gift card': 'two' } });
  expect(shown).toEqual(['Agree on the texts: one', 'Build the cart: two']);
  expect(document.querySelector(PICTURE)).toBeNull();

  const many: TaskList = { ...list, todos: [list.todos[0]!, ...Array.from({ length: 6 }, (_, index) => ({ ...task, id: `t${index}`, title: `Task ${index}` }))] };
  for (const options of [
    { tasks: phased, working: { 'Pay by card': 'one' } },
    { tasks: many, working: Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`Task ${index}`, `session-${index}`])) },
  ]) {
    shown = [];
    await act(async () => { await fixture.dispose(); });
    await show({}, 'nobody', { ...options, onWorkers });
    expect(shown).toEqual([]);
    expect(document.querySelector(PICTURE)).not.toBeNull();
  }
});

it.each([2, 20])('hands all %i returned editions of a finished phase to one gallery', async (size) => {
  const requested: string[][] = [];
  const tasks: TaskList = { ...list, todos: [
    list.todos[0]!,
    { ...task, id: 'phase', title: 'Phase', group: true, state: 'completed', done: true },
    ...Array.from({ length: size }, (_, i) => ({ ...task, id: `task-${i}`, title: `Task ${i}`, parentId: 'phase',
      state: 'completed' as const, done: true, results: [{ artifactId: `result-${i}`, bodyVersion: 3 }] })),
  ] };
  await show({}, 'nobody', { tasks, open: 'phase', onPreview: editions => { requested.push([...editions]); } });
  expect(requested).toHaveLength(1);
  expect(requested[0]).toHaveLength(size);
  expect(requested[0]).toContain(`result-${size - 1} v3`);
});
