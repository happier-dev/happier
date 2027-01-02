// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { Button, defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { afterEach, expect, it, vi } from 'vitest';

import type { TriageDataActionContext } from '../../actions/dataContext.js';
import { readInternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import { buildTriageTaskHandoverFactsV1 } from '../../internalTasks/handover.js';
import { getInternalTask, INTERNAL_TASK_DRAFT_V1, type TaskList } from '../../internalTasks/source.js';

import type { TriageTaskChangeRequestControlV1 } from './taskChangeRequest.js';
import type { TriageEditTaskPlacementV1 } from './taskFields.js';
import { createTaskActionControlTestkit as createPluginUiTestkit } from './taskActionControl.test-support.js';
import { useAskForChange } from './taskAskChange.js';
import { taskChangeDraftKey } from '../taskDraftHandoff.js';
import { createTriageEphemeralSharedScopeFixture } from '../window/ephemeralSharedScope.test-support.js';
import { TriageTaskReturned } from './taskReturned.js';
import { TriageTaskStory, TriageTaskTopScope } from './taskStory.js';
import { PluginUiPresentationHostProviderInternal, useOptionalPluginUiPresentationHost } from '../../../../../plugin-ui/src/presentationHost/context.js';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const HAPPIER_TASK: TriageEntryRefV1 = {
  source: { pluginId: 'happier.triage', localId: 'internal' },
  kindId: 'task',
  collisionScope: 'personal',
  entryId: 'task-7',
} as TriageEntryRefV1;
const LINEAR_TASK: TriageEntryRefV1 = {
  source: { pluginId: 'happier.linear', localId: 'issues' },
  kindId: 'issue',
  collisionScope: 'workspace',
  entryId: 'ENG-12',
} as TriageEntryRefV1;

function placement(editable: boolean): TriageEditTaskPlacementV1 {
  return {
    lead: null,
    controls: null,
    relations: { blockedBy: null, subTasks: null },
    form: null,
    edit: editable ? { label: 'Edit notes', open: () => {}, disabled: false } : null,
  };
}

const mounted: PluginUiTestkit[] = [];
const transitions: unknown[] = [];
afterEach(async () => {
  await Promise.all(mounted.splice(0).map((fixture) => fixture.dispose()));
});

/** The page around the story: beside a list its head draws the top's card, on a phone the story does. */
function TaskPage({ own = false, unstarted = false, running, requestChangesPrompt, ...props }: Omit<React.ComponentProps<typeof TriageTaskStory>, 'top'> & Pick<React.ComponentProps<typeof TriageTaskTopScope>, 'running' | 'requestChangesPrompt'> & Readonly<{ own?: boolean; unstarted?: boolean }>) {
  return <TriageTaskTopScope task={props.task} entryRef={props.entryRef} review={props.review ?? null} requestChangesPrompt={requestChangesPrompt} own={own} unstarted={unstarted} running={running}
    agentName={props.returnedBy} agentMark={<Text value="Agent mark" />} acceptedBy={props.acceptedBy} mergeFailure={props.mergeFailure ?? null} narrow={props.narrow === true}>
    {top => <>{props.narrow === true ? null : top.card}<Text value="Properties" /><TriageTaskStory {...props} top={top} /></>}
  </TriageTaskTopScope>;
}

async function mountStory(entryRef: TriageEntryRefV1, editable: boolean, extra: Partial<React.ComponentProps<typeof TaskPage>> = {}, task = placement(editable)) {
  return await mountNode(<TaskPage task={task} entryRef={entryRef} notes={null} renderAgentStep={() => null} {...extra} />, `${entryRef.entryId}-${editable}`);
}

async function mountNode(node: React.ReactElement, mountNonce: string,
  presentActionFailure?: NonNullable<Parameters<typeof createPluginUiTestkit>[0]['handlers']>['presentActionFailure'], resolvePrompt?: () => string,
  ephemeralSharedScope?: ReturnType<typeof createTriageEphemeralSharedScopeFixture>) {
  const surface = defineUiSurface(() => node);
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: {
        instanceId: 'task-story-activity',
        mountNonce,
      },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture({ accountScope: { serverId: 'home-server', accountId: 'home' } }),
      adapter: (bindings) => createPluginUiRnwSemanticSurfaceAdapter({ hostWork: true, overlays: true, actionBindings: { commit: bindings.commit },
        ...(ephemeralSharedScope === undefined ? {} : { ephemeralSharedScope }) }),
      handlers: { ...(presentActionFailure === undefined ? {} : { presentActionFailure }), executeAction: ({ action, input }) => {
        if (action === 'prompts.invocation.resolve' && resolvePrompt !== undefined) {
          expect(input).toEqual({ invocationId: 'draft-changes' });
          return { status: 'resolved', text: resolvePrompt() };
        }
        transitions.push({ action, input });
        return { status: 'applied' } as never;
      } },
    });
  });
  mounted.push(fixture);
  return fixture;
}

it('ends a Happier Task story with its comments in the host thread, writable for a person who can edit the Task', async () => {
  // The actual detail region passes the source's Notes and renders the Task's own Activity thread.
  const fixture = await mountStory(HAPPIER_TASK, true, { notes: <Text value="Check the draft before sending." /> });
  expect(await fixture.getByRole('heading', { name: 'Notes' })).toBeTruthy();
  expect(await fixture.getByText('Check the draft before sending.')).toBeTruthy();
  expect(
    await fixture.getByRole('group', { name: 'Comments on task-7' }),
  ).toBeTruthy();
  expect(await fixture.getByRole('textbox', { name: 'Comment' })).toBeTruthy();
  expect(document.body.textContent).toContain('Activity');
});

it('places Task steps in Activity before the comment composer and keeps them off external issues and pull requests', async () => {
  const steps = [{ kind: 'added', at: Date.UTC(2026, 1, 23, 12), who: { kind: 'you' } }, { kind: 'done', at: Date.UTC(2026, 2, 16, 12) }] as const;
  const fixture = await mountStory(HAPPIER_TASK, true, { steps });
  expect(await fixture.getByRole('group', { name: 'Comments on task-7' })).toBeTruthy();
  expect(await fixture.getByRole('textbox', { name: 'Comment' })).toBeTruthy();
  const composer = document.querySelector('[aria-label="Comments on task-7"] [aria-label="Comment"]');
  const activity = [...document.querySelectorAll('h2, [role="heading"]')].find(node => node.textContent === 'Activity');
  expect(activity).toBeDefined();
  expect(composer).not.toBeNull();
  const textBeforeComposer = document.createRange();
  textBeforeComposer.setStartAfter(activity!);
  textBeforeComposer.setEndBefore(composer!);
  expect(textBeforeComposer.toString()).toBe('23 February: You added it16 March: Done');
  await mounted.pop()!.dispose();

  const pullRequest = { ...LINEAR_TASK, source: { pluginId: 'happier.github', localId: 'pull-requests' },
    kindId: 'pull_request', entryId: '42' } as TriageEntryRefV1;
  for (const ref of [LINEAR_TASK, pullRequest]) {
    const external = await mountStory(ref, true, { steps });
    expect(await external.getByRole('heading', { name: 'Notes' })).toBeTruthy();
    expect(await external.queryByRole('heading', { name: 'Activity' })).toBeUndefined();
    expect(await external.queryByText('23 February: You added it')).toBeUndefined();
    expect(await external.queryByText('16 March: Done')).toBeUndefined();
    await mounted.pop()!.dispose();
  }
});

it('passes the Task owner’s View only through, so the thread offers no composer', async () => {
  const fixture = await mountStory(HAPPIER_TASK, false);
  expect(
    await fixture.getByRole('group', { name: 'Comments on task-7, read only' }),
  ).toBeTruthy();
  expect(await fixture.queryByRole('textbox', { name: 'Comment' })).toBeUndefined();
});

it('leaves an external task’s private comments to its source composer', async () => {
  const fixture = await mountStory(LINEAR_TASK, true);
  expect(
    await fixture.queryByRole('group', { name: 'Comments on ENG-12' }),
  ).toBeUndefined();
  expect(document.body.textContent).not.toContain('Activity');
});

const COMPLETE = { label: 'Done', disabled: false, action: 'tasks/transition-v1',
  controller: { prepare: () => ({ input: { transitionId: 'done' } }), onSettled: () => {} } };

it('leads a Ready for review Task with the agent’s Run report and Mark as done as its one step', async () => {
  const fixture = await mountStory(HAPPIER_TASK, true, { review: { state: 'ready_for_review', runLink: { sessionId: 'lead', runId: 'run-7' } } },
    { ...placement(true), complete: COMPLETE });
  expect(await fixture.getByRole('group', { name: 'Run report run-7' })).toBeTruthy();
  expect(await fixture.getByRole('button', { name: 'Mark as done' })).toBeTruthy();
  const text = document.body.textContent ?? '';
  expect(text.indexOf('Run report')).toBeLessThan(text.indexOf('Notes'));
  transitions.length = 0;
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Mark as done' })); });
  expect(transitions).toHaveLength(1);
});

it('keeps the Run notes on a Task with a saved report and no edition', async () => {
  const runLink = { sessionId: 'lead', runId: 'run-7' };
  const report = 'Both emails are written.';
  const notes = 'One email uses the older template.';
  function RunHost(props: React.PropsWithChildren) {
    const host = useOptionalPluginUiPresentationHost()!;
    return <PluginUiPresentationHostProviderInternal host={{ ...host,
      renderWorkerUpdateCard: ({ run, taskResult, fallback }) =>
        run.runId !== runLink.runId ? null : taskResult === 'files' ? <Text value="emails.md" /> : <>{fallback}<Text value={notes} /></>,
    }}>{props.children}</PluginUiPresentationHostProviderInternal>;
  }
  await mountNode(<RunHost><TaskPage task={placement(true)} entryRef={HAPPIER_TASK} notes={null} renderAgentStep={() => null}
    review={{ state: 'ready_for_review', runLink, earlierResult: { by: runLink, version: 3, report } }} /></RunHost>, 'task-run-notes');
  expect(document.body.textContent).toContain(report);
  expect(document.body.textContent).toContain(notes);
});

it('shows the returned report, and who brought it back above the notes', async () => {
  const review = { state: 'ready_for_review', earlierResult: { by: { sessionId: 'lead', runId: 'run-7' }, version: 3, report: 'Both emails are written.' } };
  const fixture = await mountStory(HAPPIER_TASK, true, { review, returnedBy: 'Codex' }, { ...placement(true), complete: COMPLETE });
  const text = document.body.textContent ?? '';
  const inOrder = ['Ready for review', 'Codex brought it back.', 'Both emails are written.', 'Notes'];
  const shown = inOrder.filter(words => text.includes(words)).sort((left, right) => text.indexOf(left) - text.indexOf(right));
  expect(shown).toEqual(inOrder);
  // The test host draws every Action after the surface, so only its presence can be read here.
  expect(await fixture.getByRole('button', { name: 'Mark as done' })).toBeTruthy();
});

const QUOTED = '> **Sam**\n>\n> It is delivery.\n\nLook at March first.';
const inOrder = (...words: string[]) => {
  const shown = document.body.textContent ?? '';
  for (const word of words) expect(shown.split(word), word).toHaveLength(2);
  expect([...words].sort((left, right) => shown.indexOf(left) - shown.indexOf(right))).toEqual(words);
};

it.each([
  ['beside a list, over its properties', false, ['What came back', 'from Codex', 'Both emails are written.', 'Properties', 'Notes']],
  ['on a phone, under them', true, ['Properties', 'What came back', 'from Codex', 'Both emails are written.', 'Notes']],
] as const)('opens a Task on its own with what came back, also once it is done: %s', async (_case, narrow, order) => {
  const earlierResult = { by: { sessionId: 'lead' }, version: 3, report: 'Both emails are written.', pullRequestUrl: 'https://example.test/pull/61' };
  const returned = await mountStory(HAPPIER_TASK, true, { own: true, narrow, returnedBy: 'Codex', review: { state: 'ready_for_review', earlierResult } },
    { ...placement(true), complete: COMPLETE });
  inOrder(...order);
  expect(await returned.getByRole('button', { name: 'Mark as done' })).toBeTruthy();
  expect(await returned.getByRole('button', { name: 'Open pull request' })).toBeTruthy();
  await returned.dispose();
  mounted.splice(mounted.indexOf(returned), 1);
  const done = await mountStory(HAPPIER_TASK, true, { own: true, narrow, returnedBy: 'Codex', acceptedBy: { you: true },
    review: { state: 'completed', earlierResult, acceptance: { returnVersion: 3, by: { kind: 'person', accountId: 'me' } } } });
  inOrder(...order);
  expect(await done.queryByRole('button', { name: 'Mark as done' })).toBeUndefined();
  expect(document.body.textContent).toContain('You accepted it.');
  expect(await done.getByRole('link', { name: 'See the changes' })).toBeTruthy();
});

it('opens a Task made from messages with them until somebody starts it, and only a Task on its own', async () => {
  const review = { state: 'unstarted', notes: QUOTED };
  const waiting = await mountStory(HAPPIER_TASK, true, { own: true, unstarted: true, review });
  inOrder('It is delivery.', 'Properties', 'Notes');
  await waiting.dispose();
  mounted.splice(mounted.indexOf(waiting), 1);
  for (const page of [{ own: true, unstarted: false }, { own: false, unstarted: true }]) {
    const fixture = await mountStory(HAPPIER_TASK, true, { ...page, review });
    expect(document.body.textContent).not.toContain('It is delivery.');
    await fixture.dispose();
    mounted.splice(mounted.indexOf(fixture), 1);
  }
});

it('leads with Accept in a job, where other work waits for the yes', async () => {
  const fixture = await mountNode(<TriageTaskReturned review={{ state: 'ready_for_review' }} complete={COMPLETE}
    place={{ waits: '1 waits for it', lastOf: 'Build' }} />, 'returned-in-job');
  expect(await fixture.getByRole('button', { name: 'Accept' })).toBeTruthy();
  expect(await fixture.queryByRole('button', { name: 'Mark as done' })).toBeUndefined();
  expect(document.body.textContent).toContain('1 waits for it');
});

it('offers Accept again when the last acceptance was taken back', async () => {
  function WaitingTask() {
    const ask = useAskForChange({
      offered: true, kind: 'returned', recipient: 'agent', edition: 'third',
      send: async () => ({ kind: 'sent' }),
    }, undefined);
    return <TriageTaskReturned complete={COMPLETE} place={{ waits: '1 waits for it' }}
      acceptedBy={{ you: true }} ask={ask} review={{
        state: 'ready_for_review',
        acceptance: { returnVersion: 3, by: { kind: 'person', accountId: 'me' }, asked: true },
        earlierResult: { by: { sessionId: 'lead' }, version: 3, report: 'Both emails are written.' },
      }} />;
  }
  const fixture = await mountNode(<WaitingTask />, 'accept-taken-back');
  expect(document.body.textContent).not.toContain('You accepted it.');
  const accept = await fixture.getByRole('button', { name: 'Accept' });
  expect(accept.state?.disabled).toBeFalsy();
  expect(await fixture.getByRole('button', { name: 'Ask for a change' })).toBeTruthy();
});

type Offered = Extract<TriageTaskChangeRequestControlV1, { offered: true }>;
/** The page of a Task whose Session takes it back with the words: from then on the Task waits for no answer, until the Session gave its own. */
function AskedTask({ outcome, sent, comesBack = true, newer, answered, mergeFailure, requestChangesPrompt, changeDraftKey }: Readonly<{
  changeDraftKey?: string; requestChangesPrompt?: string; outcome: Awaited<ReturnType<Offered['send']>>; sent: string[]; comesBack?: boolean;
  /** Brings another result while the person writes. */ newer?: { bring?: () => void };
  /** The Session's answer comes with this. */ answered?: Promise<void>;
  /** What its merged pull request said; the page asks no more once the Task is taken. */ mergeFailure?: React.ComponentProps<typeof TriageTaskReturned>['mergeFailure'] }>) {
  const [edition, setEdition] = React.useState('first');
  if (newer) newer.bring = () => setEdition('second');
  const [taken, setTaken] = React.useState(false);
  return <TaskPage own entryRef={HAPPIER_TASK} notes={null} renderAgentStep={() => null} returnedBy="Claude" mergeFailure={taken ? null : mergeFailure} requestChangesPrompt={requestChangesPrompt}
    review={{ state: taken ? 'in_progress' : 'ready_for_review', ...(mergeFailure === undefined || taken ? {} : { acceptance: { returnVersion: 3, pullRequest: 'open' as const } }), earlierResult: { by: { sessionId: 'lead' }, version: 3, report: 'Both emails are written.' } }}
    task={{ ...placement(true), ...(changeDraftKey === undefined ? {} : { changeDraftKey }), complete: taken ? null : COMPLETE, askForChange: taken ? { offered: false } : { offered: true, kind: 'returned', recipient: 'agent', edition, async send(words) {
      sent.push(words);
      setTaken(true);
      await (answered ?? new Promise(resolve => setTimeout(resolve, 20)));
      if (outcome.kind !== 'sent' && comesBack) setTaken(false);
      return outcome;
    } } }} />;
}
async function askForChange(fixture: PluginUiTestkit, words: string) {
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Ask for a change' })); });
  expect(await fixture.queryByRole('button', { name: 'Mark as done' })).toBeUndefined();
  expect((await fixture.getByRole('button', { name: 'Send it to Claude' })).state?.disabled).toBe(true);
  await write(words);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Send it to Claude' })); });
}
async function write(words: string) {
  const field = document.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('prepares the Request changes prompt for editing before sending it', async () => {
  const sent: string[] = [];
  const fixture = await mountNode(<AskedTask sent={sent} requestChangesPrompt="draft-changes" outcome={{ kind: 'sent' }} />,
    'asked-with-default', undefined, () => 'Explain the date.');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Ask for a change' })); });
  expect(document.querySelector('textarea')?.value).toBe('Explain the date.');
  expect(sent).toEqual([]);
  await write('Explain the date and time.');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Send it to Claude' })); });
  expect(sent).toEqual(['Explain the date and time.']);
});

it('sends what should change to the agent, and shows the result once while its Session takes the Task', async () => {
  const sent: string[] = [];
  let answer = () => {};
  const answered = new Promise<void>(resolve => { answer = resolve; });
  const fixture = await mountNode(<AskedTask sent={sent} answered={answered} outcome={{ kind: 'sent' }} />, 'asked-sent');
  await askForChange(fixture, 'Say the date as well.');
  expect(sent).toEqual(['Say the date as well.']);
  expect(document.querySelector('textarea')).toBeNull();
  expect(await fixture.queryByRole('button', { name: 'Ask for a change' })).toBeUndefined();
  expect(document.body.textContent!.split('Both emails are written.')).toHaveLength(2);
  await act(async () => { answer(); });
  await vi.waitFor(async () => { await act(async () => {}); expect(document.querySelector('[data-testid="triage-task-review"]')).toBeNull(); });
  expect(document.body.textContent!.split('Both emails are written.')).toHaveLength(2);
});

it.each([
  ['task_pr_head_rewritten', 'It’s merged, but the commits were changed after this came back.'],
  ['task_pr_unavailable', 'Couldn’t check whether this work was merged.'],
] as const)('says once why the merge left the Task open, beside one closing step and the ask: %s', async (reason, said) => {
  const once = () => expect(document.body.textContent!.split(said)).toHaveLength(2);
  let answer = () => {};
  const answered = new Promise<void>(resolve => { answer = resolve; });
  const fixture = await mountNode(<AskedTask sent={[]} answered={answered} outcome={{ kind: 'sent' }} mergeFailure={{ status: 'refused', reason }} />, `asked-${reason}`);
  once();
  expect(document.body.textContent!.split('Mark as done')).toHaveLength(2);
  expect(await fixture.queryByRole('button', { name: 'Accept' })).toBeUndefined();
  // The Session takes the Task before it reads the words; the card stays as the person left it.
  await askForChange(fixture, 'Keep the commits.');
  once();
  await act(async () => { answer(); });
  await vi.waitFor(async () => { await act(async () => {}); expect(document.body.textContent).not.toContain(said); });
});

it('keeps the words of a refused request with the Task that waits again', async () => {
  const fixture = await mountNode(<AskedTask sent={[]} outcome={{ kind: 'refused', reason: 'session_input_refused' }} />, 'asked-refused');
  await askForChange(fixture, 'Say the date as well.');
  await vi.waitFor(async () => { await act(async () => {}); expect(document.body.textContent).toContain('It wasn’t sent'); });
  expect(document.querySelector('textarea')!.value).toBe('Say the date as well.');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Cancel' })); });
  expect(await fixture.getByRole('button', { name: 'Mark as done' })).toBeTruthy();
});

it('restores every word after leaving during a send that is refused', async () => {
  const changeDraftKey = taskChangeDraftKey(createSurfaceContextFixture().mount, HAPPIER_TASK, 'internal-instance');
  const sent: string[] = [];
  let refuse = () => {};
  const answered = new Promise<void>(resolve => { refuse = resolve; });
  let showTask!: (show: boolean) => void;
  function Location() {
    const [show, setShow] = React.useState(true);
    showTask = setShow;
    return show ? <AskedTask changeDraftKey={changeDraftKey} sent={sent} answered={answered}
      outcome={{ kind: 'refused', reason: 'session_input_refused' }} /> : null;
  }
  const fixture = await mountNode(<Location />, 'asked-after-navigation', undefined, undefined, createTriageEphemeralSharedScopeFixture());
  const words = 'Say the date as well.\nKeep the rest of the draft.';
  await askForChange(fixture, words);
  expect(document.querySelector('textarea')).toBeNull();
  expect(sent).toEqual([words]);
  await act(async () => { showTask(false); });
  await act(async () => { refuse(); });
  await act(async () => { showTask(true); });
  expect(document.querySelector('textarea')?.value).toBe(words);
});

it('says what is missing when nothing could be sent', async () => {
  const missing = 'Add or connect a machine to use this here.';
  await mountNode(<AskedTask sent={[]} outcome={{ kind: 'refused', reason: 'plugin_action_machine_required', message: missing }} />, 'asked-no-computer',
    async ({ failure }) => ({ reason: failure.message ?? failure.errorCode, nextStep: null, technicalDetails: [] }));
  await askForChange(mounted.at(-1)!, 'Say the date as well.');
  await vi.waitFor(async () => { await act(async () => {}); expect(document.body.textContent).toContain(missing); });
  expect(document.body.textContent).toContain('It wasn’t sent');
  expect(document.querySelector('textarea')!.value).toBe('Say the date as well.');
});

it('says so where the refused Task no longer waits for an answer', async () => {
  const fixture = await mountNode(<AskedTask sent={[]} comesBack={false} outcome={{ kind: 'refused', reason: 'linkPending' }} />, 'asked-gone');
  await askForChange(fixture, 'Say the date as well.');
  await vi.waitFor(async () => { await act(async () => {}); expect(document.body.textContent).toContain('no longer waits for your answer'); });
});

it('sends nothing about a result that came while the person wrote, until they send again', async () => {
  const sent: string[] = [];
  const newer: { bring?: () => void } = {};
  const fixture = await mountNode(<AskedTask sent={sent} newer={newer} outcome={{ kind: 'sent' }} />, 'asked-newer');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Ask for a change' })); });
  await write('Say the date as well.');
  await act(async () => { newer.bring!(); });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Send it to Claude' })); });
  expect(sent).toEqual([]);
  expect(document.body.textContent).toContain('It changed while you were reading.');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Send it to Claude' })); });
  expect(sent).toEqual(['Say the date as well.']);
});

it.each([
  ['its opening sentences', 'Both. At €7.90 fewer people paid, and a dark photo sold half.\n\nCounted from the orders.', 'Both. At €7.90 fewer people paid, and a dark photo sold half.', 'Counted from the orders.'],
  ['only as much as three lines hold', 'The new checkout works from the basket to the invoice, beside the old one. No customer sees it yet.', 'The new checkout works from the basket to the invoice, beside the old one.', 'No customer sees it yet.'],
  ['no list', '- The basket works.\n- The invoice works.', null, '- The basket works.\n- The invoice works.'],
  ['no long sentence', `The checkout ${'really '.repeat(14)}works.`, null, `The checkout ${'really '.repeat(14)}works.`],
] as const)('opens a returned report with %s as the headline', async (name, report, headline, rest) => {
  const review = { state: 'ready_for_review' as const, earlierResult: { by: { sessionId: 'lead' }, version: 3, report } };
  await mountNode(<TriageTaskReturned review={review} complete={COMPLETE} own={{ agentMark: null }} />, `headline-${name}`);
  const shown = [...document.querySelectorAll('*')].filter(node => node.childElementCount === 0).map(node => node.textContent);
  if (headline !== null) expect(shown).toContain(headline);
  expect(shown).toContain(rest);
});

/** Stands in for the App's Markdown, which draws the words without their marks. */
function MarkdownHost({ children }: React.PropsWithChildren) {
  const host = useOptionalPluginUiPresentationHost()!;
  return <PluginUiPresentationHostProviderInternal host={{ ...host, renderMarkdown: ({ value }) => <Text value={value.replaceAll('**', '')} /> }}>
    {children}</PluginUiPresentationHostProviderInternal>;
}

it('draws an earlier result as the card drew it', async () => {
  await mountNode(<MarkdownHost><TaskPage task={placement(true)} entryRef={HAPPIER_TASK} notes={null} renderAgentStep={() => null}
    review={{ state: 'in_progress', earlierResult: { by: { sessionId: 'lead' }, version: 3, report: '**Summary:** both emails are written.' } }} /></MarkdownHost>, 'earlier-result');
  const earlier = document.querySelector('[data-testid="triage-task-story:earlier"]')!;
  expect(earlier.textContent).toContain('Summary: both emails are written.');
  expect(earlier.textContent).not.toContain('**');
});

/** A finished Task that is opened again from its page's head. */
function FinishedTask({ sent, outcome, result = true, assigneeName }: Readonly<{ sent: string[]; outcome: Outcome; result?: boolean; assigneeName?: string }>) {
  const [state, setState] = React.useState('completed');
  const send = async (words: string) => {
    sent.push(words);
    if (outcome.kind !== 'sent') return outcome;
    setState(result ? 'in_progress' : 'unstarted');
    if (outcome.undo === undefined) return outcome;
    const undo = outcome.undo;
    return { ...outcome, undo: async () => { const answer = await undo(); if (answer.kind === 'undone') setState('completed'); return answer; } };
  };
  const task = { ...placement(true), askForChange: state !== 'completed' ? { offered: false as const }
    : { offered: true as const, kind: 'finished' as const, recipient: result ? 'agent' as const : 'person' as const, edition: 'first', send } };
  const review = { state, ...(result ? { earlierResult: { by: { sessionId: 'lead' }, version: 3, report: 'Both emails are written.' } } : {}) };
  return <TriageTaskTopScope task={task} review={review} own unstarted={false} agentName={result ? 'Codex' : undefined} reopenAgentName={result ? 'Codex' : undefined}
    agentMark={null} {...(assigneeName === undefined ? {} : { assigneeName })} acceptedBy={undefined} mergeFailure={null} narrow={false}>
    {top => <>{top.ask.reopen === null ? null : <Button title="Open again" onPress={top.ask.reopen.press} />}{top.card}
      <TriageTaskStory task={task} top={top} entryRef={HAPPIER_TASK} notes={null} renderAgentStep={() => null} review={review} returnedBy="Codex" /></>}
  </TriageTaskTopScope>;
}
async function openAgain(fixture: PluginUiTestkit, words: string, button: string) {
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Open again' })); });
  expect(document.body.textContent).toContain('What’s missing?');
  // The result gives way to the question; it is back once the person cancels or sends.
  expect(document.body.textContent).not.toContain('Both emails are written.');
  expect((await fixture.getByRole('button', { name: button })).state?.disabled).toBe(true);
  await write(words);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: button })); });
}

it('opens a finished Task again with what is missing, and Undo makes it done again', async () => {
  const sent: string[] = [];
  const fixture = await mountNode(<FinishedTask sent={sent} outcome={{ kind: 'sent', undo: async () => ({ kind: 'undone' }) }} />, 'reopen-undone');
  await openAgain(fixture, 'The islands cost more.', 'Open it again for Codex');
  expect(sent).toEqual(['The islands cost more.']);
  await vi.waitFor(async () => { await act(async () => {}); expect(document.body.textContent).toContain('Open again: The islands cost more.What came back stays below.'); });
  expect(document.body.textContent!.split('Both emails are written.')).toHaveLength(2);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Undo' })); });
  await vi.waitFor(async () => { await act(async () => {}); expect(document.body.textContent).not.toContain('The islands cost more.'); });
  expect(await fixture.getByRole('button', { name: 'Open again' })).toBeTruthy();
});

it('keeps the line without Undo once the agent has read the words', async () => {
  const fixture = await mountNode(<FinishedTask sent={[]} outcome={{ kind: 'sent', undo: async () => ({ kind: 'too_late' }) }} />, 'reopen-late');
  await openAgain(fixture, 'The islands cost more.', 'Open it again for Codex');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Undo' })); });
  await vi.waitFor(async () => { await act(async () => {}); expect(await fixture.queryByRole('button', { name: 'Undo' })).toBeUndefined(); });
  expect(document.body.textContent).toContain('Open again: The islands cost more.');
});

it.each([['Sam', 'Open it again for Sam'], [undefined, 'Open it again']] as const)('opens a person’s Task again for %s and claims no result', async (assigneeName, button) => {
  const fixture = await mountNode(<FinishedTask sent={[]} result={false} {...(assigneeName === undefined ? {} : { assigneeName })} outcome={{ kind: 'sent' }} />, `reopen-person-${assigneeName}`);
  await openAgain(fixture, 'Ask the printer too.', button);
  await vi.waitFor(async () => { await act(async () => {}); expect(document.body.textContent).toContain('Open again: Ask the printer too.'); });
  expect(document.body.textContent).not.toContain('What came back');
  expect(document.body.textContent).not.toContain('A result, without a report.');
});

it('keeps the words and the finished Task when it could not be opened again', async () => {
  const fixture = await mountNode(<FinishedTask sent={[]} outcome={{ kind: 'refused', reason: 'session_input_refused' }} />, 'reopen-refused');
  await openAgain(fixture, 'The islands cost more.', 'Open it again for Codex');
  await vi.waitFor(async () => { await act(async () => {}); expect(document.body.textContent).toContain('It wasn’t opened again.'); });
  expect(document.querySelector('textarea')!.value).toBe('The islands cost more.');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Cancel' })); });
  expect(document.body.textContent).toContain('Both emails are written.');
});

it('says who accepted it and links the changes in that sentence', async () => {
  const review = { state: 'completed', acceptance: { returnVersion: 3, by: { kind: 'person' as const, accountId: 'me' } },
    earlierResult: { by: { sessionId: 'lead' }, version: 3, pullRequestUrl: 'https://example.test/pull/61' } };
  const fixture = await mountNode(<TriageTaskReturned review={review} complete={null} acceptedBy={{ you: true }} />, 'returned-accepted');
  expect(document.body.textContent).toContain('You accepted it.');
  expect(await fixture.getByRole('link', { name: 'See the changes' })).toBeTruthy();
});

it.each([
  ['the merged commits are others', { status: 'refused', reason: 'task_pr_head_rewritten' }, 'It’s merged, but the commits were changed after this came back.'],
  ['nothing to compare came back', { status: 'refused', reason: 'task_pr_returned_head_missing' }, 'It’s merged, but this came back without a commit to compare.'],
  ['the comparison gave no answer', { status: 'refused', reason: 'task_pr_comparison_unavailable' }, 'It’s merged, but whether it holds this work couldn’t be checked.'],
  ['the merged commit is not known', { status: 'refused', reason: 'task_pr_unavailable' }, 'Couldn’t check whether this work was merged.'],
  ['the computer was offline', { status: 'failed', reason: 'machine_offline' }, 'Couldn’t check whether this work was merged.'],
  ['the send failed', { status: 'failed', error: new Error('socket closed') }, 'Couldn’t check whether this work was merged.'],
  ['the merge is still to come', { status: 'refused', reason: 'task_pr_not_merged' }, null],
  ['the reader may only look', { status: 'refused', reason: 'task_not_found' }, null],
  ['somebody was quicker', { status: 'refused', reason: 'task_version_conflict' }, null],
  ['the host hands that over as an error', { status: 'failed', error: new PluginError({ code: 'task_version_conflict' }) }, null],
] satisfies [string, React.ComponentProps<typeof TriageTaskReturned>['mergeFailure'], string | null][])('says why an accepted Task stays open after its merge: %s', async (nonce, mergeFailure, said) => {
  const review = { state: 'ready_for_review', acceptance: { returnVersion: 3, by: { kind: 'person' as const, accountId: 'me' }, pullRequest: 'open' as const },
    earlierResult: { by: { sessionId: 'lead' }, version: 3, pullRequestUrl: 'https://example.test/pull/61' } };
  const fixture = await mountNode(<TriageTaskReturned review={review} complete={COMPLETE} acceptedBy={{ you: true }} mergeFailure={mergeFailure} own={{ agentMark: null }} />, nonce);
  const merged = said?.startsWith('It’s merged') === true;
  const shown = document.body.textContent ?? '';
  if (said === null) expect(shown).not.toMatch(/It’s merged|Couldn’t check/u);
  else expect(shown.split(said)).toHaveLength(2);
  expect(shown.includes('It’s done once the pull request is merged.')).toBe(!merged);
  // The line has the merge as its open step, unless the sentence already says what became of it.
  expect(await fixture.queryByRole('list', { name: 'Where it stands' }) !== undefined).toBe(!merged);
  // The person ends what its merge didn't. What couldn't be checked may still be open, so the merge ends it.
  expect(await fixture.queryByRole('button', { name: 'Mark as done' }) !== undefined).toBe(merged);
  expect(await fixture.getByRole('link', { name: 'See the changes' })).toBeTruthy();
});

/** Stands in for the App's own top of a Task given to a person: `returned` has their result, else nobody brought anything. */
function PersonHost(props: React.PropsWithChildren<{ returned: boolean }>) {
  const host = useOptionalPluginUiPresentationHost()!;
  return <PluginUiPresentationHostProviderInternal host={{ ...host, renderTaskPersonTop: ({ completion, otherwise }) =>
    props.returned ? <><Text value="Their words" />{completion}</> : otherwise }}>{props.children}</PluginUiPresentationHostProviderInternal>;
}

it.each([
  ['a person brought it back', true, ['Their words'], ['Agent report']],
  ['the person brought nothing back', false, ['Agent report'], ['Their words']],
] as const)('ends a Task given to a person with one Mark as done: %s', async (_case, returned, shown, absent) => {
  const task = { ...placement(true), complete: COMPLETE };
  const review = { state: 'ready_for_review', ask: { to: 'sam', by: 'owner', at: 1 },
    earlierResult: { by: { sessionId: 'lead', runId: 'run-7' }, version: 3, report: 'Agent report' } };
  const person = { taskRef: { taskId: 'task-7', ownerAccountId: 'owner', scope: { serverId: 'home', accountId: 'owner' } },
    title: 'Check the draft', done: false, version: 3, ask: review.ask, hasAgentClaim: false, canEdit: true, onFoot: () => {} };
  const fixture = await mountNode(<PersonHost returned={returned}><TaskPage task={task} entryRef={HAPPIER_TASK} notes={null}
    renderAgentStep={() => null} review={review} person={person} /></PersonHost>, `person-${returned}`);
  for (const words of shown) expect(document.body.textContent).toContain(words);
  for (const words of absent) expect(document.body.textContent).not.toContain(words);
  expect((await fixture.queryAllByRole('button')).filter(button => button.name === 'Mark as done')).toHaveLength(1);
});

it.each([
  ['beside a list, over its properties', false, ['Agent at work', 'Properties', 'Notes']],
  ['on a phone, under them', true, ['Properties', 'Agent at work', 'Notes']],
] as const)('opens a Task on its own with the agent’s work while it runs, then with what came back: %s', async (_case, narrow, order) => {
  const running = { taskRef: { taskId: 'task-7', ownerAccountId: 'owner', scope: { serverId: 'home', accountId: 'owner' } },
    title: 'Check the draft', done: false, version: 3, hasAgentClaim: true, claim: { sessionId: 'worker' }, canEdit: true, onFoot: () => {} };
  const page = (state: string, own = true) => mountNode(<WorkHost><TaskPage own={own} narrow={narrow} task={placement(true)} entryRef={HAPPIER_TASK}
    notes={null} renderAgentStep={() => null} running={running} returnedBy="Codex"
    review={{ state, earlierResult: { by: { sessionId: 'worker' }, version: 3, report: 'Both emails are written.' } }} /></WorkHost>, `running-${state}-${own}-${narrow}`);
  await page('started');
  inOrder(...order);
  await mounted.pop()!.dispose();
  for (const other of [() => page('ready_for_review'), () => page('started', false)]) {
    await other();
    expect(document.body.textContent).not.toContain('Agent at work');
    await mounted.pop()!.dispose();
  }
});

/** Stands in for the App's own screen of an agent at work. */
function WorkHost(props: React.PropsWithChildren) {
  const host = useOptionalPluginUiPresentationHost()!;
  return <PluginUiPresentationHostProviderInternal host={{ ...host, renderTaskPersonTop: ({ ask, claim }) =>
    ask === undefined && claim !== undefined ? <Text value="Agent at work" /> : null }}>{props.children}</PluginUiPresentationHostProviderInternal>;
}

it('leaves the result of an accepted Task to its changes, and keeps it where there are none to follow', async () => {
  const accepted = (pullRequestUrl?: string) => ({ state: 'completed',
    acceptance: { returnVersion: 3, by: { kind: 'person' as const, accountId: 'me' } },
    earlierResult: { by: { sessionId: 'lead' }, version: 3, report: 'Both emails are written.',
      ...(pullRequestUrl === undefined ? {} : { pullRequestUrl }) } });
  const linked = await mountNode(<TriageTaskReturned review={accepted('https://example.test/pull/61')} complete={null}
    acceptedBy={{ you: true }} />, 'returned-accepted-linked');
  expect(await linked.getByRole('link', { name: 'See the changes' })).toBeTruthy();
  expect(await linked.queryByText('Both emails are written.')).toBeUndefined();
  const plain = await mountNode(<TriageTaskReturned review={accepted()} complete={null} acceptedBy={{ you: true }} />, 'returned-accepted-plain');
  expect(await plain.getByText('You accepted it.')).toBeTruthy();
  expect(await plain.getByText('Both emails are written.')).toBeTruthy();
});

it('hands on that a Run report was recorded at Save, and leaves the card to the result', async () => {
  const scope = { serverId: 'home', accountId: 'owner' };
  const { source, ...localRef } = HAPPIER_TASK;
  const instance = { ...INTERNAL_TASK_DRAFT_V1, v: 1 as const,
    instance: { source, sourceInstanceId: '6a741117-c35d-47ee-9060-efb56c6ea275' } };

  for (const [runId, version, addedAtSave] of [['ordinary', 5, false], ['saved', 0, true]] as const) {
    const runLink = { sessionId: 'worker', runId };
    const lastReturned = { by: runLink, version, ...(addedAtSave ? { addedAtSave: true as const } : {}) };
    const todo = { id: localRef.entryId, title: 'Review the work', version: 6, state: 'ready_for_review', done: false,
      createdAt: 1, updatedAt: 2, runLink, lastReturned } satisfies TaskList['todos'][number];
    const result = await getInternalTask({ v: 1, instance, localRef }, {
      accountScope: scope, signal: new AbortController().signal,
      services: { actions: { execute: async (id: string) => id === 'tasks.internal.read'
        ? { status: 'applied', scope, todo }
        : { status: 'ok', scope, todos: [], undoneOrder: [], completedOrder: [] } } },
    } as unknown as TriageDataActionContext);
    if (result.kind !== 'present' || !result.taskFields) throw new Error('Expected the opened Task and its request');
    const review = readInternalTaskDetailDataV1(result.detailData);
    const fixture = await mountStory(HAPPIER_TASK, true, { review }, { ...placement(true), complete: COMPLETE });
    expect(await fixture.getByRole('group', { name: `Run report ${runId}` })).toBeTruthy();
    expect(await fixture.getByRole('button', { name: 'Mark as done' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('saved as a task');
    const handover = buildTriageTaskHandoverFactsV1(result.taskFields, review?.earlierResult, []);
    if (addedAtSave) expect(handover.earlierResult).toHaveProperty('addedAtSave', true);
    else expect(handover.earlierResult).not.toHaveProperty('addedAtSave');
    await fixture.dispose();
    mounted.splice(mounted.indexOf(fixture), 1);
  }
});

it('keeps the report when the Task has no completion step', async () => {
  const fixture = await mountStory(HAPPIER_TASK, true, { review: { state: 'started', runLink: { sessionId: 'lead', runId: 'run-7' } } });
  expect(await fixture.getByRole('group', { name: 'Run report run-7' })).toBeTruthy();
  expect(await fixture.queryByRole('button', { name: 'Mark as done' })).toBeUndefined();
});

it('says calmly when a Task’s claim was released, and says nothing while it is held', async () => {
  const released = await mountStory(HAPPIER_TASK, true, { claimRelease: 'host_lost' });
  const notice = Array.from(document.querySelectorAll('[role="status"]')).map(node => node.textContent ?? '').join(' ');
  expect(notice).toContain('Released');
  expect(notice).toContain('went offline');
  await released.dispose();
  mounted.splice(mounted.indexOf(released), 1);
  await mountStory(HAPPIER_TASK, true, { claimRelease: null });
  expect(document.body.textContent).not.toContain('Released');
});

it('says the last worker failed when the Task is free after its failed Run', async () => {
  await mountStory(HAPPIER_TASK, true, {
    review: readInternalTaskDetailDataV1({ state: 'unstarted', lastAttemptFailed: true }),
  });
  const notice = Array.from(document.querySelectorAll('[role="alert"], [role="status"]'))
    .map(node => node.textContent ?? '').join(' ');
  expect(notice).toContain('Failed');
  expect(notice).toContain('free to take again');
  expect(document.body.textContent).not.toContain('Ready for review');
});

it('folds the earlier of many steps behind one press', async () => {
  const day = (date: number) => Date.UTC(2026, 1, date, 12);
  const claude = { kind: 'name', name: 'Claude' } as const;
  const fixture = await mountStory(HAPPIER_TASK, true, { steps: [
    { kind: 'added', at: day(1), who: { kind: 'you' } }, { kind: 'asked', at: day(2), who: { kind: 'you' }, to: { kind: 'name', name: 'Pat' } },
    { kind: 'taken', at: day(3), who: claude }, { kind: 'returned', at: day(4), who: claude }, { kind: 'done', at: day(5) },
  ] });
  expect(await fixture.queryByText('1 February: You added it')).toBeUndefined();
  expect(await fixture.getByText('4 February: Claude brought it back')).toBeTruthy();
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: '2 earlier' })); });
  expect(await fixture.getByText('1 February: You added it')).toBeTruthy();
  expect(await fixture.getByText('2 February: You asked Pat to take it')).toBeTruthy();
});

it('shows the earlier worker’s returned result alongside the current worker after reopening', async () => {
  const view = {
    review: { state: 'started', earlierResult: {
      by: { sessionId: 'first-worker' }, version: 3, report: 'Found the failing migration',
      branch: 'worker/first', pullRequestUrl: 'https://example.test/work/pull/42',
    } },
    renderAgentStep: () => <Text value="Second worker is active" />,
  };
  const initial = await mountStory(HAPPIER_TASK, true, view);
  expect(await initial.getByRole('heading', { name: 'Earlier result' })).toBeTruthy();
  await initial.dispose();
  mounted.splice(mounted.indexOf(initial), 1);
  const reopened = await mountStory(HAPPIER_TASK, true, view);
  expect(await reopened.getByText('Second worker is active')).toBeTruthy();
  expect(await reopened.getByText('Found the failing migration')).toBeTruthy();
  expect(await reopened.getByText('worker/first')).toBeTruthy();
  expect(await reopened.getByRole('button', { name: 'Open pull request' })).toBeTruthy();
});

it.each(['started', 'completed'] as const)('opens the retained Run from the %s Task', async (state) => {
  const runLink = { sessionId: 'first-worker', runId: 'returning-workflow-run' };
  const earlierResult = { by: runLink, runLink, version: 3, report: 'Found the failing migration',
    pullRequestUrl: 'https://example.test/work/pull/42' };
  function RunHost(props: React.PropsWithChildren) {
    const host = useOptionalPluginUiPresentationHost()!;
    return <PluginUiPresentationHostProviderInternal host={{ ...host,
      renderWorkerUpdateCard: ({ run, fallback }) => <>{fallback}<Text value={`Open Run ${run.runId}`} /></>,
    }}>{props.children}</PluginUiPresentationHostProviderInternal>;
  }
  const fixture = await mountNode(<RunHost><TaskPage task={placement(true)} entryRef={HAPPIER_TASK} notes={null} renderAgentStep={() => null}
    review={{ state, earlierResult, ...(state === 'completed'
      ? { runLink, acceptance: { returnVersion: 3, by: { kind: 'person', accountId: 'me' } } }
      : { runLink: { sessionId: 'second-worker', runId: 'replacement-workflow-run' } }) }} /></RunHost>, `task-retained-run-${state}`);
  expect(await fixture.getByText('Open Run returning-workflow-run')).toBeTruthy();
  expect(await fixture.queryByText('Open Run replacement-workflow-run')).toBeUndefined();
});

it('shows a returned report once and above the notes, while it awaits review and after completion', async () => {
  const report = 'The migration is ready.';
  const earlierResult = { by: { sessionId: 'worker' }, version: 3, report };
  for (const state of ['ready_for_review', 'completed'] as const) {
    const fixture = await mountStory(HAPPIER_TASK, false, { review: { state, earlierResult } },
      { ...placement(false), complete: null });
    expect(await fixture.getByText(report)).toBeTruthy();
    const content = document.body.textContent ?? '';
    expect(content.split(report)).toHaveLength(2);
    expect(content.indexOf(report)).toBeLessThan(content.indexOf('Notes'));
    await fixture.dispose();
    mounted.splice(mounted.indexOf(fixture), 1);
  }
});

it('presents the returned edition while work is back, and leaves it out of the top during a correction', async () => {
  const earlierResult = { by: { sessionId: 'worker' }, version: 3, results: [{ artifactId: 'screenshot', bodyVersion: 2 }],
    report: 'What changed' };
  function ResultHost(props: React.PropsWithChildren) {
    const host = useOptionalPluginUiPresentationHost()!;
    return <PluginUiPresentationHostProviderInternal host={{ ...host,
      renderReturnedArtifactPreview: ({ results, task }) =>
        <Text value={`${results.map(({ artifactId, bodyVersion }) => `${artifactId} v${bodyVersion}`).join(', ')} of ${task?.ownerAccountId}/${task?.taskId}`} />,
    }}>{props.children}</PluginUiPresentationHostProviderInternal>;
  }
  // A returned Review opens with this Task, so the host is told which one it is.
  const edition = `screenshot v2 of home/${HAPPIER_TASK.entryId}`;
  for (const state of ['ready_for_review', 'started']) {
    const fixture = await mountNode(<ResultHost><TaskPage own task={placement(false)} entryRef={HAPPIER_TASK} notes={null}
      renderAgentStep={() => null} review={{ state, earlierResult }} /></ResultHost>, `edition-${state}`);
    if (state === 'ready_for_review') expect(await fixture.getByText(edition)).toBeTruthy();
    else {
      expect(await fixture.getByRole('heading', { name: 'Earlier result' })).toBeTruthy();
      expect(await fixture.getByText(edition)).toBeTruthy();
      const page = document.body.textContent ?? '';
      expect(page.indexOf('Earlier result')).toBeLessThan(page.indexOf('screenshot v2'));
      expect(page.split('screenshot v2')).toHaveLength(2);
    }
    await fixture.dispose();
    mounted.splice(mounted.indexOf(fixture), 1);
  }
});

it.each([
  [{ pullRequest: 'open', deployment: 'waiting', asked: true }, ['Pull request', 'Accept', 'Merge', 'Deploy'], false],
  [{ pullRequest: 'merged', deployment: 'clean', asked: true }, ['Pull request', 'Accept', 'Merged', 'Deployed'], false],
  [{ pullRequest: 'merged', deployment: 'regression', by: { kind: 'person', accountId: 'me' } }, ['Pull request', 'Accepted', 'Merged', 'Deploy failed'], true],
  [{ pullRequest: 'open', mergeOnly: true }, ['Pull request', 'Merge'], false],
  [{ pullRequest: 'merged', deployment: 'clean', by: { kind: 'person', accountId: 'me' } }, [], true],
  [{ asked: true }, [], false],
] as const)('draws the recorded and required steps of a returned Task as one line: %j', async (facts, wanted, accepted) => {
  const review = readInternalTaskDetailDataV1({
    state: 'completed', acceptance: { returnVersion: 3, ...facts },
    earlierResult: { by: { sessionId: 'worker' }, version: 3, report: 'Changed the emails.', pullRequestUrl: 'https://example.test/pull/61' },
  });
  const fixture = await mountNode(<TriageTaskReturned review={review} complete={null} />, 'where-it-stands');
  const line = await fixture.queryByRole('list', { name: 'Where it stands' });
  expect(line === undefined).toBe(wanted.length === 0);
  expect(Array.from(document.querySelectorAll('[role="listitem"]')).map(step => step.textContent)).toEqual(wanted);
  expect((document.body.textContent ?? '').includes('It was accepted.')).toBe(accepted);
});
