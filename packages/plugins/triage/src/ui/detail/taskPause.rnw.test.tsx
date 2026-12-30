// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, expect, it } from 'vitest';

import { createTaskActionControlTestkit } from './taskActionControl.test-support.js';
import { TriageTaskPauseBanner } from './taskPause.js';
import { useTriageTaskPause } from './useTaskPause.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => { await Promise.all(mounted.splice(0).map(fixture => fixture.dispose())); });

async function mount(name: string, element: React.ReactElement, writes: unknown[] = []) {
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createTaskActionControlTestkit({
      identity: { instanceId: 'task-pause', mountNonce: name },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => element),
      surfaceContext: createSurfaceContextFixture(),
      adapter: bindings => createPluginUiRnwSemanticSurfaceAdapter({ hostWork: true, actionBindings: { commit: bindings.commit } }),
      handlers: { executeAction: ({ action, input }) => { writes.push({ action, input }); return { status: 'applied' } as never; } },
    });
  });
  mounted.push(fixture);
  return fixture;
}

const writing = (input: Record<string, unknown>) => ({
  action: 'tasks.internal.edit', controller: { prepare: () => ({ input }), onSettled: () => {} },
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
