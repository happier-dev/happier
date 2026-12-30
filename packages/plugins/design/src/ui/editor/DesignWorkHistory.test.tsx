// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createPricingWork } from '../../testkit/pricingWork.js';
import { DesignWorkHistory, type DesignHistoryActions } from './DesignWorkHistory.js';

it('names an author only once a version was opened, and keeps the name after another one opens', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const savedBy = { 3: 'agent', 2: 'person', 1: 'agent' } as const;
  const read = vi.fn<DesignHistoryActions['read']>(async ({ bodyVersion }) => ({ title: 'Pricing', preview: { work: createPricingWork() },
    savedBy: { kind: savedBy[bodyVersion as 1 | 2 | 3], accountId: 'account' } }));
  const actions: DesignHistoryActions = {
    list: async () => ({ current: { headerVersion: 4, bodyVersion: 4 }, versions: [
      { version: 3, savedAt: 3, writer: { bodyVersion: 3, displayName: null } },
      { version: 2, savedAt: 2, writer: { bodyVersion: 2, displayName: null } },
      { version: 1, savedAt: 1, writer: { bodyVersion: 1, displayName: 'Lena Park' } },
    ] }),
    read, restore: vi.fn(),
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(async () => { await act(async () => root.unmount()); container.remove(); });
  await act(async () => root.render(<DesignWorkHistory actions={actions} pageId="page" modeId={null} previewHost={null} onRestored={vi.fn()} />));
  const row = (version: number) => container.querySelector<HTMLButtonElement>(`[data-version="${version}"]`)!;
  const authors = () => [3, 2, 1].map(version => row(version).querySelector('.x > span')!.textContent);
  const open = (version: number) => act(async () => row(version).click());

  expect(authors()).toEqual(['Saved', 'Saved', 'Lena Park']);
  expect(read).not.toHaveBeenCalled();
  await open(3);
  expect(authors()).toEqual(['Saved by agent session', 'Saved', 'Lena Park']);
  await open(2);
  expect(authors()).toEqual(['Saved by agent session', 'Saved by you', 'Lena Park']);
  await open(1);
  expect(authors()).toEqual(['Saved by agent session', 'Saved by you', 'Saved by agent session for Lena Park']);
  await act(async () => container.querySelector<HTMLButtonElement>('.dce-ver')!.click());
  expect(authors()).toEqual(['Saved by agent session', 'Saved by you', 'Saved by agent session for Lena Park']);
  expect(read).toHaveBeenCalledTimes(3);
});
