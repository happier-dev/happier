import { act, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import * as publicUi from '../../index.public.js';
import { HappierUiEnvironmentProvider } from '../../environment/context.js';
import { projectHappierUiEnvironment } from '../../environment/projectEnvironment.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';

function surface(children: ReactNode) {
  return <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContext())}>{children}</HappierUiEnvironmentProvider>;
}

it('presents supplied levels and grant recovery without acquiring grant authority', async () => {
  expect(publicUi.HappierShareGrantRow).toBeTypeOf('function');
  expect(publicUi.HappierShareLevelControl).toBeTypeOf('function');
  const change = vi.fn();
  const remove = vi.fn();
  const retry = vi.fn();
  const open = vi.fn();
  const row = (busy = false) => <publicUi.HappierShareGrantRow busy={busy} levelsAccessibilityLabel="Maya, access level"
    levels={[{ id: 'use', label: 'Use', selected: true, testID: 'use', accessibilityLabel: 'Maya, Use', onPress: change },
      { id: 'manage', label: 'Manage', testID: 'manage', onPress: change }]}
    error="Home unavailable" retry={{ label: 'Retry', testID: 'retry', onPress: retry }}
    removal={{ kind: 'confirming', consequences: ['Maya loses access'],
      confirm: { label: 'Remove', testID: 'remove', onPress: remove },
      cancel: { label: 'Cancel', testID: 'cancel', onPress: open } }} />;
  const mounted = mountThroughReactNativeWeb(surface(<>
    <publicUi.HappierShareLevelControl label="Use" accessibilityLabel="Maya, access level, Use" testID="level" onPress={open} />
    {row()}
  </>));
  try {
    const level = mounted.container.querySelector<HTMLElement>('[data-testid="level"]')!;
    expect(level.getAttribute('aria-label')).toBe('Maya, access level, Use');
    expect(level.getAttribute('tabindex')).toBe('0');
    // RNW uses a native button: browsers synthesize its keyboard click; jsdom does not.
    expect(level.tagName).toBe('BUTTON');
    act(() => level.click());
    expect(open).toHaveBeenCalledOnce();
    // A level is one value among a few: a named radio group with the supplied level checked.
    const use = mounted.container.querySelector<HTMLElement>('[data-testid="use"]')!;
    const group = use.closest('[role="radiogroup"]');
    expect(group?.getAttribute('aria-label')).toBe('Maya, access level');
    expect(use.getAttribute('role')).toBe('radio');
    expect(use.getAttribute('aria-checked')).toBe('true');
    expect(mounted.container.querySelector('[data-testid="manage"]')!.getAttribute('aria-checked')).toBe('false');
    expect(use.getAttribute('aria-label')).toBe('Maya, Use');
    // Choosing the level it already has writes nothing; another level is the one change.
    act(() => use.click());
    expect(change).not.toHaveBeenCalled();
    act(() => mounted.container.querySelector<HTMLElement>('[data-testid="manage"]')!.click());
    expect(change).toHaveBeenCalledOnce();
    act(() => mounted.container.querySelector<HTMLElement>('[data-testid="retry"]')!.click());
    expect(retry).toHaveBeenCalledOnce();
    expect(mounted.container.textContent).toContain('Maya loses access');
    act(() => mounted.container.querySelector<HTMLElement>('[data-testid="remove"]')!.click());
    expect(remove).toHaveBeenCalledOnce();
    await mounted.render(surface(row(true)));
    for (const id of ['use', 'manage', 'remove', 'cancel']) {
      const control = mounted.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
      expect(control.getAttribute('aria-disabled')).toBe('true');
      act(() => control.click());
    }
    expect(change).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
  } finally { mounted.unmount(); }
});

it('keeps supplied sheet content mounted across layouts and hands off only supplied actions', async () => {
  expect(publicUi.HappierShareSheet).toBeTypeOf('function');
  const copy = vi.fn();
  const done = vi.fn();
  const note = 'Anyone with the link can view this preview.';
  const sheet = (phone: boolean) => <publicUi.HappierShareSheet presentation="full" phone={phone}
    note={note}
    handoffs={[{ label: 'Copy link', testID: 'copy', onPress: copy }]}
    done={{ label: 'Done', testID: 'done', onPress: done }}>
    <input aria-label="People" defaultValue="Maya" />
  </publicUi.HappierShareSheet>;
  const mounted = mountThroughReactNativeWeb(surface(sheet(false)));
  try {
    const findButton = (id: string) => mounted.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    expect(getComputedStyle(findButton('copy').parentElement!).flexDirection).toBe('row');
    const input = mounted.container.querySelector('input')!;
    input.value = 'Still typing';
    await mounted.render(surface(sheet(true)));
    expect(mounted.container.querySelector('input')).toBe(input);
    expect(input.value).toBe('Still typing');
    const copyButton = findButton('copy');
    const doneButton = findButton('done');
    const handoffs = copyButton.parentElement!;
    expect(handoffs.firstElementChild?.textContent).toBe(note);
    expect(getComputedStyle(handoffs).flexDirection).toBe('column');
    expect(getComputedStyle(handoffs).alignItems).toBe('stretch');
    expect(getComputedStyle(copyButton).alignSelf).toBe('stretch');
    expect(getComputedStyle(doneButton).alignSelf).toBe('stretch');
    expect(mounted.container.querySelectorAll('[data-testid="done"]')).toHaveLength(1);
    act(() => copyButton.click());
    act(() => doneButton.click());
    expect(copy).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledOnce();
  } finally { mounted.unmount(); }
});

it('keeps a lone Done beside the note on a phone', () => {
  const mounted = mountThroughReactNativeWeb(surface(<publicUi.HappierShareSheet presentation="full" phone
    note="Changes apply as you make them." done={{ label: 'Done', testID: 'done', onPress: vi.fn() }}>
    <input aria-label="People" />
  </publicUi.HappierShareSheet>));
  try {
    const doneButton = mounted.container.querySelector<HTMLElement>('[data-testid="done"]')!;
    expect(getComputedStyle(doneButton.parentElement!).flexDirection).toBe('row');
    expect(getComputedStyle(doneButton).alignSelf).not.toBe('stretch');
  } finally { mounted.unmount(); }
});

it('keeps the filled Done of a sheet with no other action beside the note on a phone, and still stacks a commit', () => {
  const done = { label: 'Done', testID: 'done', onPress: vi.fn() };
  const footer = (primary: { label: string; testID: string; onPress: () => void }) => {
    const mounted = mountThroughReactNativeWeb(surface(<publicUi.HappierShareSheet presentation="full" phone
      note="Changes apply as you make them." primary={primary} done={primary === done ? done : undefined}>
      <input aria-label="People" />
    </publicUi.HappierShareSheet>));
    try {
      const button = mounted.container.querySelector<HTMLElement>(`[data-testid="${primary.testID}"]`)!;
      return [getComputedStyle(button.parentElement!).flexDirection, getComputedStyle(button).alignSelf];
    } finally { mounted.unmount(); }
  };
  const lone = footer(done);
  expect(lone[0]).toBe('row');
  expect(lone[1]).not.toBe('stretch');
  expect(footer({ label: 'Create link', testID: 'create', onPress: vi.fn() })).toEqual(['column', 'stretch']);
});

it('keeps Cancel and the commit apart when a hand-off stacks them on a phone', () => {
  const action = (testID: string) => ({ label: testID, testID, onPress: vi.fn() });
  const mounted = mountThroughReactNativeWeb(surface(<publicUi.HappierShareSheet presentation="full" phone
    handoffs={[action('copy')]} cancel={action('cancel')} primary={action('create')}>
    <input aria-label="People" />
  </publicUi.HappierShareSheet>));
  try {
    const group = mounted.container.querySelector<HTMLElement>('[data-testid="cancel"]')!.parentElement!;
    expect(getComputedStyle(group).flexDirection).toBe('column');
    expect(parseFloat(getComputedStyle(group).rowGap)).toBeGreaterThan(0);
  } finally { mounted.unmount(); }
});

it('never draws closing as the primary act: Done is quiet and only the commit is filled', () => {
  const emphases: Record<string, string> = {};
  const Button = (props: { testID?: string; label: string; emphasis: string; onPress: () => void }) => {
    emphases[props.testID ?? props.label] = props.emphasis;
    return <button data-testid={props.testID} onClick={props.onPress}>{props.label}</button>;
  };
  const sheet = (primary?: { label: string; testID: string; onPress: () => void }) => <publicUi.HappierShareSheet presentation="full"
    Button={Button} handoffs={[{ label: 'Copy link', testID: 'copy', onPress: vi.fn() }]}
    done={{ label: 'Done', testID: 'done', onPress: vi.fn() }} {...(primary ? { primary } : {})}>
    <input aria-label="People" />
  </publicUi.HappierShareSheet>;
  const closing = mountThroughReactNativeWeb(surface(sheet()));
  try {
    expect(emphases).toEqual({ copy: 'secondary', done: 'secondary' });
  } finally { closing.unmount(); }
  for (const key of Object.keys(emphases)) delete emphases[key];
  const reviewed = mountThroughReactNativeWeb(surface(sheet({ label: 'Share', testID: 'share', onPress: vi.fn() })));
  try {
    expect(emphases).toEqual({ copy: 'secondary', share: 'primary' });
  } finally { reviewed.unmount(); }
});
