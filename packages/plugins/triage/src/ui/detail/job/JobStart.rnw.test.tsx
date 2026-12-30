// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { internalTaskRef, type TaskList } from '../../../internalTasks/source.js';
import { appendMissingTriageDefaultActionsV1 } from '../../../settings/actions.js';
import { TriageJobStartButton, TriageJobStartResults } from './JobStart.js';
import { TriageJobTop } from './JobTop.js';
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
const actions = appendMissingTriageDefaultActionsV1([]).filter(action => action.actionId === 'ask' || action.actionId === 'fix');
type Start = NonNullable<ReturnType<typeof useTriageJobStart>>;

let fixture: PluginUiTestkit;
afterEach(async () => { await act(async () => { await fixture?.dispose(); }); });

async function mount(Surface: () => React.ReactElement) {
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job-start-view', mountNonce: 'job-start-view' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(Surface), surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }), handlers: {},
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
      actions, count: model.pieces.length, results: {}, retry: null, running,
      start(action) { start(action); setRunning({ started: 1, total: model.pieces.length }); }, cancel: stop,
    }} />;
  });
  await pressButton('Action: Ask');
  await act(async () => { await fixture.press(await fixture.getByRole('menuitemradio', { name: 'Fix' })); });
  await pressButton('Start 2 Tasks');
  expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actionId: 'fix' }));
  await fixture.getByRole('button', { name: 'Starting 1 of 2…' });
  expect(await fixture.queryByRole('button', { name: 'Start 2 Tasks' })).toBeUndefined();
  await pressButton('Stop');
  expect(stop).toHaveBeenCalledOnce();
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
      actions, count: 2, running: null, start: vi.fn(), cancel: vi.fn(), retry,
      results: {
        [started!.key]: { status: 'started', sentence: 'Started' },
        [refused!.key]: { status: 'notStarted', sentence: 'The review workspace could not be prepared just now. Nothing was created.' },
      },
    }} />;
  });
  expect(document.body.textContent).toContain(refused!.title);
  expect(document.body.textContent).toContain('The review workspace could not be prepared just now.');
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
  expect(await fixture.queryByRole('button', { name: 'Action: Ask' })).toBeUndefined();
  expect(await fixture.queryByRole('button', { name: 'Start 2 Tasks' })).toBeUndefined();
  expect(resolveForExecution).not.toHaveBeenCalled();
});
