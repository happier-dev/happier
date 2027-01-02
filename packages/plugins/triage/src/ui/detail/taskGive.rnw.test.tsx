// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, expect, it, vi } from 'vitest';

import { TriageStartEntrySessionResultV1Schema } from '../../actions/entrySessionProtocol.js';
import { testkitEntryRef, testkitPresentOutcome } from '../../corpus/testkit/observations.test-support.js';
import { createTaskActionControlTestkit } from './taskActionControl.test-support.js';
import { TaskBaseNotice, TaskGiveNotice } from './taskGive.js';

const entry = { entryRef: testkitEntryRef({
  source: { pluginId: 'happier.triage', localId: 'internal' }, kindId: 'task',
  collisionScope: 'owner', entryId: 'shared-task',
}), sourceInstanceId: 'tasks' };
const attempt = { sessionId: 'session-new', runId: 'run-new' };
const session = { v: 1, sessionId: attempt.sessionId, disposition: 'created' };
const fixtures: PluginUiTestkit[] = [];
afterEach(async () => { await Promise.all(fixtures.splice(0).map(fixture => fixture.dispose())); });

async function mount(result: unknown, existing: boolean, execute = vi.fn(), onUndone = vi.fn(), sessionName = 'Robin') {
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createTaskActionControlTestkit({
      identity: { instanceId: 'task-give-notice', mountNonce: 'notice' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TaskGiveNotice result={TriageStartEntrySessionResultV1Schema.parse(result)}
        entry={entry} existing={existing} handedOver={false} sessionName={sessionName} onUndone={onUndone} />),
      surfaceContext: createSurfaceContextFixture(),
      adapter: bindings => createPluginUiRnwSemanticSurfaceAdapter({ hostWork: true, actionBindings: { commit: bindings.commit } }),
      handlers: { executeAction: ({ action, input }) => execute(action, input) },
    });
  });
  fixtures.push(fixture);
  return fixture;
}

it.each([
  ['task_claimed', 'Someone else took this task first. Nothing was sent.'],
  ['on_hold', 'New work is paused on this task. Nothing was sent.'],
  ['task_not_ready', 'This task still waits for another one. Nothing was sent.'],
  ['task_version_conflict', 'This task changed meanwhile. Nothing was sent. Look at it, then try again.'],
  ['other_refusal', 'This task could not be given. Nothing was sent.'],
])('renders the %s refusal without offering Undo', async (takeRefusal, title) => {
  const ui = await mount({ ...session, type: 'linkPending', takeRefusal }, true);
  expect(await ui.getByText(title)).toBeTruthy();
  expect(await ui.queryByRole('button', { name: 'Undo' })).toBeUndefined();
  expect(await ui.queryByRole('button', { name: 'Open the unused Session' })).toBeUndefined();
});

it('opens an unused Session on the server named by the refusal', async () => {
  const execute = vi.fn().mockResolvedValue(null);
  const ui = await mount({ ...session, type: 'linkPending', takeRefusal: 'on_hold',
    sessionAddress: { sessionId: session.sessionId, serverId: 'work-server' } }, false, execute);
  await act(async () => { await ui.press(await ui.getByRole('button', { name: 'Open the unused Session' })); });
  expect(execute).toHaveBeenCalledWith('session.open', { sessionId: session.sessionId, serverId: 'work-server' });
});

it('starts the notice with a sentence when the new Session has no name yet', async () => {
  const ui = await mount({ ...session, type: 'opened', delivery: 'accepted', taskClaim: { attempt, version: 5 } },
    false, undefined, undefined, 'the selected Session');
  expect(document.body.textContent).toContain('Work started in the selected Session.');
  expect(await ui.getByRole('button', { name: 'Undo' })).toBeDefined();
});

it.each([
  { kind: 'applied', type: 'opened', delivery: 'accepted' },
  { kind: 'refused', type: 'opened', delivery: 'accepted' },
  { kind: 'applied', type: 'linked', delivery: 'notRequested' },
] as const)('settles $kind Undo for the receipt when delivery is $delivery', async ({ kind, type, delivery }) => {
  const observation = { ...testkitPresentOutcome(), localRef: { kindId: 'task', collisionScope: 'owner', entryId: 'shared-task' } };
  const execute = vi.fn().mockResolvedValue(kind === 'applied' ? { kind, observation } : { kind, reason: 'task_version_conflict' });
  const onUndone = vi.fn();
  const ui = await mount({
    ...session,
    type,
    delivery,
    ...(type === 'linked' ? { disposition: 'existing', finalOpen: 'suppressed' } : {}),
    taskClaim: { attempt, version: 5 },
  }, true, execute, onUndone);
  expect(await ui.getByText('Given to Robin.')).toBeTruthy();
  await act(async () => { await ui.press(await ui.getByRole('button', { name: 'Undo' })); });
  expect(execute).toHaveBeenCalledExactlyOnceWith('tasks/transition-v1', {
    v: 1, ...entry, transitionId: 'unstarted', expectedVersion: 5, claim: { kind: 'release', attemptBinding: attempt },
  });
  expect(await ui.getByText(kind === 'applied' ? 'Taken back. The task is free again.' : 'It moved on, so this can’t be undone any more.')).toBeTruthy();
  expect(onUndone).toHaveBeenCalledTimes(kind === 'applied' ? 1 : 0);
  expect(await ui.queryByRole('button', { name: 'Undo' })).toBeUndefined();
});

it.each([
  { name: 'Prepare the kitchen', missingOnComputer: false, words: 'has no branch to build on. Nothing was sent.' },
  { name: undefined, missingOnComputer: false, words: 'The task before this one has no branch to build on. Nothing was sent.' },
  { name: 'Prepare the kitchen', missingOnComputer: true, words: 'The branch this task builds on isn’t on that computer. Nothing was sent.' },
])('says which branch is missing (name: $name, on the computer: $missingOnComputer) and goes on from another', async ({ name, missingOnComputer, words }) => {
  const onUseProject = vi.fn();
  const onChoose = vi.fn();
  const openSurface = vi.fn().mockResolvedValue(undefined);
  let ui!: PluginUiTestkit;
  await act(async () => {
    ui = await createTaskActionControlTestkit({
      identity: { instanceId: 'task-base-notice', mountNonce: 'notice' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TaskBaseNotice predecessor={{ entryRef: entry.entryRef, ...(name === undefined ? {} : { name }) }}
        missingOnComputer={missingOnComputer} recovery={{ useProject: onUseProject, chooseBranch: onChoose }} />),
      surfaceContext: createSurfaceContextFixture(),
      adapter: bindings => createPluginUiRnwSemanticSurfaceAdapter({ hostWork: true, actionBindings: { commit: bindings.commit } }),
      handlers: { openSurface },
    });
  });
  fixtures.push(ui);
  expect(document.body.textContent).toContain(words);
  const link = await ui.queryByRole('link', { name: 'Prepare the kitchen' });
  if (name === undefined || missingOnComputer) expect(link).toBeUndefined();
  else {
    expect(document.body.textContent).toContain(`“${name}” ${words}`);
    await act(async () => { await ui.press(link!); });
    expect(openSurface).toHaveBeenCalledOnce();
  }
  await act(async () => { await ui.press(await ui.getByRole('button', { name: 'Start from the project’s branch' })); });
  expect(onUseProject).toHaveBeenCalledOnce();
  await act(async () => { await ui.press(await ui.getByRole('button', { name: 'Choose a branch…' })); });
  expect(onChoose).toHaveBeenCalledOnce();
});

it('keeps the predecessor link but offers no new start when branch recovery is unavailable', async () => {
  let ui!: PluginUiTestkit;
  await act(async () => {
    ui = await createTaskActionControlTestkit({
      identity: { instanceId: 'task-base-notice', mountNonce: 'notice' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TaskBaseNotice predecessor={{ entryRef: entry.entryRef, name: 'Prepare the kitchen' }}
        missingOnComputer={false} />),
      surfaceContext: createSurfaceContextFixture(),
      adapter: bindings => createPluginUiRnwSemanticSurfaceAdapter({ hostWork: true, actionBindings: { commit: bindings.commit } }),
    });
  });
  fixtures.push(ui);
  expect(await ui.getByRole('link', { name: 'Prepare the kitchen' })).toBeDefined();
  expect.soft(await ui.queryByRole('button', { name: 'Start from the project’s branch' })).toBeUndefined();
  expect.soft(await ui.queryByRole('button', { name: 'Choose a branch…' })).toBeUndefined();
});
