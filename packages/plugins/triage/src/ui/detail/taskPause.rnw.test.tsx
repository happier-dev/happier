// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { Action, Button, defineUiSurface, useSurfaceContext } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, expect, it, vi } from 'vitest';

import { createTaskActionControlTestkit } from './taskActionControl.test-support.js';
import { TriageTaskLeadNotice, TriageTaskPauseBanner } from './taskPause.js';
import { useTriageTaskPause } from './useTaskPause.js';
import { useTriageTaskLeadNotice } from './useTaskLeadNotice.js';
import { TriageListRowEnvironmentContext, useTriageListRowActions } from '../list/rows.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => { await Promise.all(mounted.splice(0).map(fixture => fixture.dispose())); });

async function mount(name: string, element: React.ReactElement, writes: unknown[] = [], options: Readonly<{
  accountScope?: { serverId: string; accountId: string };
  surfaceContext?: ReturnType<typeof createSurfaceContextFixture>;
  executeAction?: (input: { action: string; input: unknown }) => unknown;
  notices?: string[];
  failureWords?: string;
}> = {}) {
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createTaskActionControlTestkit({
      identity: { instanceId: 'task-pause', mountNonce: name },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => element),
      surfaceContext: options.surfaceContext ?? createSurfaceContextFixture(options.accountScope === undefined ? {} : { accountScope: options.accountScope }),
      adapter: bindings => createPluginUiRnwSemanticSurfaceAdapter({ hostWork: true, actionBindings: { commit: bindings.commit } }),
      handlers: { executeAction: ({ action, input }) => {
        writes.push({ action, input });
        return (options.executeAction?.({ action, input }) ?? { status: 'applied' }) as never;
      }, notify: ({ message }) => { options.notices?.push(message); },
      presentActionFailure: ({ failure }) => ({ reason: options.failureWords ?? failure.errorCode, nextStep: null, technicalDetails: [] }) },
    });
  });
  mounted.push(fixture);
  return fixture;
}

const writing = (input: Record<string, unknown>) => ({
  action: 'tasks.internal.edit', controller: { prepare: () => ({ input }), onSettled: () => {} },
});

const allowEntryRef = { source: { pluginId: 'happier.triage', localId: 'internal' }, kindId: 'task', collisionScope: 'personal', entryId: 'job-1' } as const;
const allowed = (title = 'Gift cards', savedLeadSessionId?: string) => ({ status: 'applied', clearedHold: {},
  scope: { serverId: 'home', accountId: 'viewer' }, todo: { title, ...(savedLeadSessionId === undefined ? {} : { savedLeadSessionId }) } });

function AllowPage(props: Readonly<{ taskId?: string; page?: string; leadName?: string }>) {
  const taskId = props.taskId ?? 'job-1';
  const notice = useTriageTaskLeadNotice(props.page ?? 'job-1');
  const pause = useTriageTaskPause({ entryRef: allowEntryRef, taskId,
    onApplied: result => { void notice.onApplied(result); } });
  return <>
    <Action.Control action={pause.action} controller={{
      prepare: ({ signal }) => pause.prepare({ hold: null }, signal), onSettled: pause.onSettled,
    }} title="Allow new work" />
    {notice.failure === null ? null : <TriageTaskLeadNotice failure={notice.failure} busy={notice.busy} leadName={props.leadName} />}
  </>;
}

it('allows once and tells the edited Task lead with the real Action input', async () => {
  const writes: unknown[] = [];
  const fixture = await mount('allow-notice', <AllowPage />, writes, {
    accountScope: { serverId: 'home', accountId: 'viewer' },
    executeAction: ({ action }) => action === 'tasks.internal.edit' ? allowed('Gift cards', 'lead-session') : { status: 'accepted', localId: 'sent' },
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Allow new work' })); });
  expect(writes).toEqual([
    { action: 'tasks.internal.edit', input: { taskId: 'job-1', fields: { hold: null } } },
    { action: 'session.message.send', input: expect.objectContaining({ sessionId: 'lead-session', message: 'New work can start again: Gift cards.', reply: 'none', idempotencyKey: expect.any(String) }) },
  ]);
});

it('does not tell the lead when the applied Task was already free', async () => {
  const writes: unknown[] = [];
  const fixture = await mount('allow-noop', <AllowPage />, writes, {
    accountScope: { serverId: 'home', accountId: 'viewer' },
    executeAction: ({ action }) => action === 'tasks.internal.edit' ? { ...allowed('Gift cards', 'lead-session'), clearedHold: undefined } : { status: 'accepted', localId: 'sent' },
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Allow new work' })); });
  expect(writes).toHaveLength(1);
});

it('uses the held parent lead and parent name when the child page edits it', async () => {
  const writes: unknown[] = [];
  const fixture = await mount('allow-parent', <AllowPage taskId="parent" />, writes, {
    accountScope: { serverId: 'home', accountId: 'viewer' },
    executeAction: ({ action }) => action === 'tasks.internal.edit' ? allowed('Gift cards', 'parent-lead') : { status: 'accepted', localId: 'sent' },
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Allow new work' })); });
  expect(writes[1]).toEqual({ action: 'session.message.send', input: expect.objectContaining({ sessionId: 'parent-lead', message: 'New work can start again: Gift cards.' }) });
});

it('shows a refused notice and retries the same message without editing the Task again', async () => {
  const writes: unknown[] = [];
  const fixture = await mount('allow-refused', <AllowPage />, writes, {
    accountScope: { serverId: 'home', accountId: 'viewer' },
    executeAction: ({ action }) => action === 'tasks.internal.edit' ? allowed('Gift cards', 'lead-session') : { status: 'rejected', code: 'session_input_unauthorized' },
    failureWords: 'You may only read this chat.',
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Allow new work' })); });
  expect(document.body.textContent).toContain('Notify lead');
  expect(document.body.textContent).toContain("New work can start, but the lead wasn't told.");
  expect(document.body.textContent).toContain('You may only read this chat.');
  expect(document.body.textContent).not.toMatch(/lead-session|session_input/);
  const first = writes[1];
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Notify lead' })); });
  expect(writes).toHaveLength(3);
  expect(writes[1]).toEqual(writes[2]);
  expect(writes[2]).toEqual(first);
});

it("names the lead's chat, and leaves out a reason that has no words", async () => {
  const fixture = await mount('allow-refused-named', <AllowPage leadName="Shop launch" />, [], {
    executeAction: ({ action }) => action === 'tasks.internal.edit' ? allowed('Gift cards', 'lead-session') : { status: 'rejected', code: 'session_input_unauthorized' },
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Allow new work' })); });
  expect(document.body.textContent).toContain("New work can start, but Shop launch wasn't told.");
  expect(document.body.textContent).not.toMatch(/lead-session|session_input/);
});

it('says nothing when a person is asked before the lead is told', async () => {
  const writes: unknown[] = [];
  const fixture = await mount('allow-asked', <AllowPage />, writes, {
    executeAction: ({ action }) => action === 'tasks.internal.edit' ? allowed('Gift cards', 'lead-session')
      : { kind: 'approval_request_created', artifactId: 'ask-1', created: true, durability: 'durable' },
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Allow new work' })); });
  expect(writes).toHaveLength(2);
  expect(document.body.textContent).not.toContain('Notify lead');
});

it("keeps one Task's notice off another Task's page", async () => {
  let show!: (page: string) => void;
  function Page() {
    const [page, setPage] = React.useState('job-1');
    show = setPage;
    return <AllowPage page={page} />;
  }
  const fixture = await mount('allow-other-page', <Page />, [], {
    executeAction: ({ action }) => action === 'tasks.internal.edit' ? allowed('Gift cards', 'lead-session') : { status: 'rejected', code: 'session_input_unauthorized' },
  });
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Allow new work' })); });
  expect(document.body.textContent).toContain('Notify lead');
  await act(async () => { show('job-2'); });
  expect(document.body.textContent).not.toContain('Notify lead');
});

it("tells the lead after the person left the page, and shows nothing of it on the next Account's page", async () => {
  const writes: unknown[] = [];
  let answer!: (value: unknown) => void;
  const initial = createSurfaceContextFixture({ accountScope: { serverId: 'home', accountId: 'viewer' } });
  // The App mounts a plugin's page per Account and refuses Actions from a page whose Account is gone.
  function Page() {
    const { accountScope } = useSurfaceContext();
    return <AllowPage key={accountScope?.accountId} />;
  }
  const fixture = await mount('allow-left', <Page />, writes, {
    surfaceContext: initial, executeAction: ({ action }) => action === 'tasks.internal.edit'
      ? new Promise(resolve => { answer = resolve; }) : { status: 'rejected', code: 'session_input_unauthorized' },
  });
  await act(async () => { void fixture.press(await fixture.getByRole('button', { name: 'Allow new work' })); });
  await vi.waitFor(() => expect(writes).toHaveLength(1));
  await act(async () => { await fixture.updateSurface({ ...initial, accountScope: { serverId: 'home', accountId: 'changed' } }); });
  await act(async () => { answer(allowed('Gift cards', 'lead-session')); });
  await vi.waitFor(() => expect(writes).toHaveLength(2));
  expect(document.body.textContent).not.toContain('Notify lead');
});

it('silently skips a Task without a lead and a lead that is gone', async () => {
  const noLeadWrites: unknown[] = [];
  const noLead = await mount('allow-no-lead', <AllowPage />, noLeadWrites, {
    accountScope: { serverId: 'home', accountId: 'viewer' },
    executeAction: ({ action }) => action === 'tasks.internal.edit' ? allowed() : { status: 'accepted', localId: 'sent' },
  });
  await act(async () => { await noLead.press(await noLead.getByRole('button', { name: 'Allow new work' })); });
  expect(noLeadWrites).toHaveLength(1);

  const goneWrites: unknown[] = [];
  const gone = await mount('allow-gone-lead', <AllowPage />, goneWrites, {
    accountScope: { serverId: 'home', accountId: 'viewer' },
    executeAction: ({ action }) => action === 'tasks.internal.edit' ? allowed('Gift cards', 'lead-session') : { status: 'rejected', code: 'session_not_found' },
  });
  await act(async () => { await gone.press(await gone.getByRole('button', { name: 'Allow new work' })); });
  expect(goneWrites).toHaveLength(2);
  expect(document.body.textContent).not.toContain('Notify lead');
});

it("tells the lead from a row's menu too, and says in the list's own notice what didn't arrive", async () => {
  const item = { key: 'row-1', row: { key: 'row-1', title: 'Gift cards', materialized: true, pinned: false, entryRef: allowEntryRef },
    task: { readiness: { ready: false, reason: 'on_hold', taskId: 'job-1' } } } as unknown as Parameters<typeof useTriageListRowActions>[0];
  function Row() {
    const { secondaryActions, onSecondaryAction } = useTriageListRowActions(item);
    return secondaryActions?.map(({ id, label }) => <Button key={id} title={String(label)} onPress={() => { onSecondaryAction?.(id); }} />);
  }
  const environment = { handlers: { busyKey: null, unavailableReason: null, onSetPinned: () => {} }, onOpen: () => {}, onTaskApplied: () => {} };
  const writes: unknown[] = [];
  const notices: string[] = [];
  let refused = false;
  const fixture = await mount('allow-row', <TriageListRowEnvironmentContext.Provider value={environment}><Row /></TriageListRowEnvironmentContext.Provider>, writes, {
    accountScope: { serverId: 'home', accountId: 'viewer' }, notices, failureWords: 'You may only read this chat.',
    executeAction: ({ action }) => action === 'tasks.internal.edit' ? allowed('Gift cards', 'lead-session')
      : refused ? { status: 'rejected', code: 'session_input_unauthorized' } : { status: 'accepted', localId: 'sent' },
  });
  const press = () => act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Allow new work' })); });
  await press();
  expect(writes).toEqual([
    { action: 'tasks.internal.edit', input: { taskId: 'job-1', fields: { hold: null } } },
    { action: 'session.message.send', input: expect.objectContaining({ sessionId: 'lead-session', message: 'New work can start again: Gift cards.' }) },
  ]);
  expect(notices).toEqual([]);
  refused = true;
  await press();
  expect(notices).toEqual(["New work can start, but the lead wasn't told. You may only read this chat."]);
});

it('says why new work is paused, who still works and who paused it, and lets it go on', async () => {
  const writes: unknown[] = [];
  const fixture = await mount('own', <TriageTaskPauseBanner at={Date.now() - 60_000} reason="Waiting for the contract" byName="Ann"
    working={2} allow={writing({ hold: null })} />, writes);
  expect(document.body.textContent).toContain('New work paused');
  expect(document.body.textContent).toMatch(/Waiting for the contract · 2 are still working · Ann, /);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Allow new work' })); });
  expect(writes).toEqual([{ action: 'tasks.internal.edit', input: { hold: null } }]);
});

it('names the job an inherited pause comes from, and offers a reader nothing to press', async () => {
  const fixture = await mount('inherited', <TriageTaskPauseBanner at={Date.now()} inheritedFrom="Checkout" working={0} />);
  expect(document.body.textContent).toContain('Paused with Checkout');
  expect(await fixture.queryByRole('button', { name: 'Allow new work' })).toBeUndefined();
});

it('waits with the pause for what the page still sends first', async () => {
  let settle!: () => void;
  const before = new Promise<void>(resolve => { settle = resolve; });
  function Page() {
    const pause = useTriageTaskPause({
      entryRef: { source: { pluginId: 'happier.triage', localId: 'internal' }, kindId: 'task', collisionScope: 'personal', entryId: 'job-1' }, taskId: 'job-1',
      before: () => before, onApplied: () => {},
    });
    return <TriageTaskPauseBanner at={Date.now()} working={0} onSayWhy={async words => await pause.apply({ hold: { reason: words } }) === null} />;
  }
  const writes: unknown[] = [];
  await mount('after', <Page />, writes);
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Say why"]')!;
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Until Sam has read it');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { field.blur(); });
  expect(writes).toHaveLength(0);
  await act(async () => { settle(); });
  expect(writes).toHaveLength(1);
});

it('waits with "Allow new work" for what the page still sends first', async () => {
  let settle!: () => void;
  const before = new Promise<void>(resolve => { settle = resolve; });
  function Page() {
    const pause = useTriageTaskPause({
      entryRef: { source: { pluginId: 'happier.triage', localId: 'internal' }, kindId: 'task', collisionScope: 'personal', entryId: 'job-1' }, taskId: 'job-1',
      before: () => before, onApplied: () => {},
    });
    return <TriageTaskPauseBanner at={Date.now()} working={0} allow={{ action: pause.action, disabled: pause.busy,
      controller: { prepare: ({ signal }) => pause.prepare({ hold: null }, signal), onSettled: pause.onSettled } }} />;
  }
  const writes: unknown[] = [];
  const fixture = await mount('allow-after', <Page />, writes);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Allow new work' })); });
  expect(writes).toHaveLength(0);
  await act(async () => { settle(); });
  expect(writes).toHaveLength(1);
});

it('keeps the typed reason in its field while the page still reads the Task again', async () => {
  let read!: () => void;
  const reading = new Promise<void>(resolve => { read = resolve; });
  function Page() {
    const [reason, setReason] = React.useState<string>();
    const pause = useTriageTaskPause({
      entryRef: { source: { pluginId: 'happier.triage', localId: 'internal' }, kindId: 'task', collisionScope: 'personal', entryId: 'job-1' }, taskId: 'job-1',
      onApplied: async () => { await reading; setReason('Until Sam has read it'); },
    });
    return <TriageTaskPauseBanner at={Date.now()} working={0} {...(reason === undefined ? {} : { reason })}
      onSayWhy={async words => await pause.apply({ hold: { reason: words } }) === null} />;
  }
  const writes: unknown[] = [];
  await mount('slow', <Page />, writes);
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Say why"]')!;
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Until Sam has read it');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { field.blur(); });
  expect(writes).toHaveLength(1);
  expect(field.value).toBe('Until Sam has read it');
  await act(async () => { read(); });
  expect(field.value).toBe('Until Sam has read it');
});

it('takes the reason beside "Allow new work" and keeps the words when they were not saved', async () => {
  const said: string[] = [];
  let saves = false;
  await mount('why', <TriageTaskPauseBanner at={Date.now()} working={0} allow={writing({ hold: null })}
    onSayWhy={async reason => { said.push(reason); return saves; }} />);
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Say why"]')!;
  const leave = () => act(async () => { field.focus(); field.blur(); });
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Until Sam has read it');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await leave();
  expect(field.value).toBe('Until Sam has read it');
  saves = true;
  await leave();
  expect(said).toEqual(['Until Sam has read it', 'Until Sam has read it']);
});
