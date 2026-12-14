import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierInlineStateRow } from './InlineStateRow.js';
import { HappierRadioChoiceList } from './RadioChoiceList.js';

const theme = createSurfaceContext().theme;

it('keeps a nested prerequisite borderless with title-aligned action and an inline subtitle action', () => {
  const connect = vi.fn();
  const learn = vi.fn();
  const view = mountThroughReactNativeWeb(<HappierRadioChoiceList theme={theme}
    presentation="rows" accessibilityLabel="Target" value="vercel" onChange={() => {}}
    options={[{ id: 'vercel', title: 'Vercel', detail: <HappierInlineStateRow
      theme={theme} testID="state" title="Connect Vercel to deploy here"
      subtitle="Use your Vercel account." action={{ label: 'Connect', onPress: connect }}
      linkAction={{ label: 'Learn more', onPress: learn }} /> }]} />);
  onTestFinished(() => view.unmount());
  const row = view.container.querySelector<HTMLElement>('[data-testid="state"]')!;
  expect(Number.parseFloat(getComputedStyle(row).borderTopWidth) || 0).toBe(0);
  const title = view.container.querySelector<HTMLElement>('[data-testid="state:title"]')!;
  const subtitle = view.container.querySelector<HTMLElement>('[data-testid="state:subtitle"]')!;
  expect(title.style.lineHeight).toBe('20px');
  expect((subtitle.firstElementChild as HTMLElement).style.lineHeight).toBe('16px');
  expect(getComputedStyle(subtitle).marginTop).toBe('2px');
  const action = view.container.querySelector<HTMLElement>('[data-testid="state:action"]')!;
  expect(getComputedStyle(action.parentElement!).marginTop).toBe('-4px');
  expect(getComputedStyle(action).minHeight).toBe('28px');
  const link = view.container.querySelector<HTMLElement>('[data-testid="state:link"]')!;
  expect(subtitle.contains(link)).toBe(true);
  act(() => { action.click(); link.click(); });
  expect(connect).toHaveBeenCalledOnce();
  expect(learn).toHaveBeenCalledOnce();
});

it('shows plain informational words without manufacturing an action or a leading mark', () => {
  const view = mountThroughReactNativeWeb(<HappierInlineStateRow theme={theme}
    title="No Machines on this Home yet" subtitle="Add a Machine to deploy here." />);
  onTestFinished(() => view.unmount());
  expect(view.container.querySelector('[role="button"]')).toBeNull();
  expect(view.container.textContent).toContain('No Machines on this Home yet');
});

it('stands a first-level list row on one axis: a 20 px mark, the text 8 px after it, the action centred on the whole row', () => {
  const view = mountThroughReactNativeWeb(<HappierInlineStateRow theme={theme} testID="state" placement="list"
    leading={<span data-testid="mark" />} title="Connect GitHub to see your repositories"
    subtitle="Or paste a public link above." action={{ label: 'Connect GitHub', onPress: () => {}, variant: 'primary' }} />);
  onTestFinished(() => view.unmount());
  const row = view.container.querySelector<HTMLElement>('[data-testid="state"]')!;
  expect(getComputedStyle(row).alignItems).toBe('center');
  const markBox = view.container.querySelector<HTMLElement>('[data-testid="state:leading"]')!;
  expect([getComputedStyle(markBox).width, getComputedStyle(markBox).height]).toEqual(['20px', '20px']);
  expect(getComputedStyle(markBox).marginRight).toBe('8px');
  const action = view.container.querySelector<HTMLElement>('[data-testid="state:action"]')!;
  expect(getComputedStyle(action.parentElement!).marginTop).toBe('0px');
});

it('draws no second line when its title says it all', () => {
  const view = mountThroughReactNativeWeb(<HappierInlineStateRow theme={theme} testID="state" placement="list"
    title="Couldn’t check this address" subtitle="" action={{ label: 'Try again', onPress: () => {} }} />);
  onTestFinished(() => view.unmount());
  expect(view.container.querySelector('[data-testid="state:subtitle"]')).toBeNull();
  expect(view.container.querySelector('[data-testid="state:action"]')).not.toBeNull();
});

it.each(['list', 'card'] as const)('keeps a wrapped action on its sentence edge: one wrapping row beside the mark holds both (%s)', placement => {
  const view = mountThroughReactNativeWeb(<HappierInlineStateRow theme={theme} testID="state" placement={placement}
    leading={<span data-testid="mark" />} title="Daytona is not connected on NLDW6-3-11-20, so nothing can run there yet"
    subtitle="" action={{ label: 'Connect Daytona', onPress: () => {} }} />);
  onTestFinished(() => view.unmount());
  const title = view.container.querySelector<HTMLElement>('[data-testid="state:title"]')!;
  const action = view.container.querySelector<HTMLElement>('[data-testid="state:action"]')!;
  const mark = view.container.querySelector<HTMLElement>('[data-testid="state:leading"]')!;
  // The row that wraps is the one the sentence and the action share, so a wrapped action begins where the sentence does.
  let wrapping: HTMLElement | null = action.parentElement;
  while (wrapping !== null && getComputedStyle(wrapping).flexWrap !== 'wrap') wrapping = wrapping.parentElement;
  expect(wrapping).not.toBeNull();
  expect(wrapping!.contains(title)).toBe(true);
  expect(wrapping!.contains(mark)).toBe(false);
  // The gap between the sentence and an action beside it is the row's, never a margin that survives the wrap.
  expect(getComputedStyle(wrapping!).columnGap).toBe('12px');
  expect(getComputedStyle(action.parentElement!).marginLeft).toBe('0px');
});
