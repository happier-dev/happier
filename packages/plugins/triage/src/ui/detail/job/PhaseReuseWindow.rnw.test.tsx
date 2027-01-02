// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface, usePluginTranslation } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, expect, it } from 'vitest';
import { PhaseReuseWindow } from './PhaseReuseWindow.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Props = Omit<React.ComponentProps<typeof PhaseReuseWindow>, 'text' | 'onKeep' | 'onClose'>;
const many: NonNullable<Props['model']> = {
  title: 'Build', waiting: 1, waitsLeftOut: 1,
  tasks: [{ id: 'task-1', title: 'Basket' }, { id: 'task-2', title: 'Payment', howTested: 'Ten real orders', blockedBy: ['task-1'] }, { id: 'task-3', title: 'Emails' }],
  agentCounts: [{ count: 1 }, { agent: 'codex', count: 2 }],
  people: [{ name: null, count: 1 }, { name: 'Sam', count: 1 }],
  issues: [{ source: 'happier.linear', label: 'SHOP-12' }, { source: 'happier.linear', label: 'SHOP-14' }],
};
let fixture: PluginUiTestkit;
afterEach(async () => { await act(async () => { await fixture?.dispose(); }); });

async function open(props: Omit<Props, 'busy' | 'failure'>) {
  function Surface() {
    return <PhaseReuseWindow busy={false} failure={undefined} {...props} text={usePluginTranslation()} onClose={() => undefined} onKeep={() => undefined} />;
  }
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'phase-reuse', mountNonce: 'phase-reuse' }, authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(Surface), surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
  }); });
  return document.body.textContent ?? '';
}

it('says what goes along and names people and issues only among what is put in again', async () => {
  const words = await open({ model: many });
  const [along, again] = words.split('You put in again');
  expect(along).toContain('3 Tasks, not begun');
  expect(along).toContain("1 of them waits for another one. 1 Task waited for something outside this phase. That wait isn't copied.");
  expect(along).toContain('Codex 2 and chosen at Start 1');
  expect(along).toContain('How the result is looked atTen real orders');
  expect(along).not.toContain('Sam');
  expect(again).toContain('SHOP-12 and SHOP-14 stay with this job');
  expect(again).toContain('Sam sees it when you share it');
});

it('counts several Tasks whose outside waits are left behind', async () => {
  const words = await open({ model: { ...many, waitsLeftOut: 2 } });
  expect(words).toContain("2 Tasks waited for something outside this phase. Those waits aren't copied.");
});

it('says nothing about tests, issues or people a phase of one Task does not have', async () => {
  const words = await open({ model: { title: 'Switch', waiting: 0, tasks: [{ id: 'task-1', title: 'Open the shop' }], agentCounts: [{ count: 1 }] } });
  expect(words).toContain('1 Task, not begunIt waits for nothingWho does itChosen at Start');
  for (const absent of ['tested', 'looked at', 'issue', 'The people']) expect(words).not.toContain(absent);
});

it('stays and only closes once the phase is kept', async () => {
  const words = await open({ model: many, kept: true });
  expect(words).toContain('Kept in Workflows. Only you see it.');
  await fixture.getByRole('button', { name: 'Done' });
  expect(await fixture.queryByRole('button', { name: 'Keep it' })).toBeUndefined();
});
