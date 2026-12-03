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
