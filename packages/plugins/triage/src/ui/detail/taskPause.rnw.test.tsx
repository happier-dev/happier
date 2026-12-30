// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, expect, it } from 'vitest';

import { createTaskActionControlTestkit } from './taskActionControl.test-support.js';
import { TriageTaskPauseBanner, TriageTaskPauseForm } from './taskPause.js';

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

it('says before pausing whom the pause does not reach', async () => {
  await mount('form', <TriageTaskPauseForm sharedInside pause={reason => writing({ hold: reason === '' ? {} : { reason } })} onCancel={() => {}} />);
  expect(document.body.textContent).toContain('People you gave only one task can still start it.');
  await mount('nobody', <TriageTaskPauseForm sharedInside={false} pause={() => writing({ hold: {} })} onCancel={() => {}} />);
  expect(document.body.textContent!.split('People you gave only one task')).toHaveLength(2);
});

it('takes the cursor when it opens, and Escape closes only the field', async () => {
  let closed = 0;
  let outside = 0;
  const listen = () => { outside += 1; };
  document.addEventListener('keydown', listen);
  await mount('keys', <TriageTaskPauseForm sharedInside={false} pause={() => writing({ hold: {} })} onCancel={() => { closed += 1; }} />);
  const field = document.querySelector('input, textarea') as HTMLElement;
  expect(document.activeElement).toBe(field);
  await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  document.removeEventListener('keydown', listen);
  expect([closed, outside]).toEqual([1, 0]);
});
