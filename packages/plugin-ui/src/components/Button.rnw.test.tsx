import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import type { ReactNode } from 'react';
import { act, useState } from 'react';
import { View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { HappierPressable } from '../presentation/interaction/Pressable.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { HappierTextActionEdgeContext } from '../presentation/interaction/textActionEdge.js';
import { HAPPIER_PAGE_METRICS } from '../presentation/layout/pageMetrics.js';
import { resolveThemeSurfaceState } from '../presentation/themeSurfaceBinding.js';
import { Button, IconButton } from './Button.js';
import { InlineCode } from './InlineCode.js';
import { TextField, Toggle } from './Form.js';
import { HappierModalHeader } from '../presentation/layout/ModalHeader.js';
import { HappierModalCardFooterActions } from '../presentation/interaction/ModalCardFooterActions.js';
import { PluginUiProvider } from './PluginUiProvider.js';

/**
 * EU-7b, family `pressable interaction` — the §3.10.9.2 row that makes every
 * deciding journey's "run a typed action" step buildable through public API.
 *
 * RED at 2026-08-07: `@happier-dev/plugin-ui` exported no pressable at all, so
 * an author could render text and state but could not offer the user anything to
 * press. Meanwhile Happier core carried the async-pending press mechanism TWICE
 * — `IconButton.tsx` (`isPromiseLike` + `busyRef` + a mount guard) and
 * `RoundButton.tsx` (its own `setLoading` around `action`) — which is the
 * duplicate this family's shared owner removes.
 *
 * The assertions below are written against a real React-Native-Web mount, not a
 * serialized tree: the defect class this family guards against (an element with
 * no role, no accessible name, or a press that keeps firing while busy) is
 * invisible in a `react-test-renderer` snapshot.
 *
 * Supporting evidence only (§7 excludes jsdom from layer 6); the packed browser
 * and device lanes own the gate.
 */
function mountSurface(children: ReactNode, context?: SurfaceContext) {
  const resolved = context ?? createSurfaceContext();
  return mountThroughReactNativeWeb(
    <PluginUiProvider hostApi={createHostApiStub(resolved)} context={resolved}>
      {children}
    </PluginUiProvider>,
  );
}

function findButton(container: HTMLElement): HTMLElement {
  const element = container.querySelector<HTMLElement>('[role="button"]');
  expect(element, 'no element with an accessible button role was rendered').not.toBeNull();
  return element!;
}

function resolveRenderedBorderColor(value: string): string {
  const probe = document.createElement('div');
  probe.style.borderTopColor = value;
  document.body.appendChild(probe);
  const rendered = getComputedStyle(probe).borderTopColor;
  probe.remove();
  return rendered;
}

/** The painted focus ring, or null when none shows (no outline style, or a zero-width one). */
function readFocusRing(element: HTMLElement): Readonly<{ color: string; width: string; offset: string }> | null {
  const style = getComputedStyle(element);
  if (style.outlineStyle !== 'solid' || style.outlineWidth === '' || style.outlineWidth === '0px') return null;
  return { color: style.outlineColor, width: style.outlineWidth, offset: style.outlineOffset };
}

async function activateWithEnter(button: HTMLElement): Promise<void> {
  await act(async () => {
    button.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      bubbles: true,
      cancelable: true,
    }));
    button.dispatchEvent(new KeyboardEvent('keyup', {
      key: 'Enter',
      code: 'Enter',
      bubbles: true,
      cancelable: true,
    }));
    // A real browser turns the native button's Enter cycle into this click;
    // jsdom does not synthesize that default action for raw keyboard events.
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

describe('plugin-ui Button renders real React Native pressable semantics', () => {
  it('keeps interaction feedback out of button semantic state and emits switch checked state', async () => {
    expect(resolveThemeSurfaceState('button', { disabled: true, selected: true })).toBe('disabled');
    const render = (disabled: boolean) => <>
      <Button title="Stateful action" disabled={disabled} onPress={() => {}} />
      <Toggle label="Enabled state" value onChange={() => {}} />
    </>;
    const mount = mountSurface(render(false));
    try {
      const button = findButton(mount.container);
      await act(async () => {
        button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1 }));
        await new Promise(resolve => setTimeout(resolve, 80));
      });
      expect(button.getAttribute('data-state')).toBe('default');
      expect(button.querySelector('[data-part="label"]')?.getAttribute('data-state')).toBe('default');
      const context = createSurfaceContext();
      await mount.render(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>{render(true)}</PluginUiProvider>);
      expect(button.getAttribute('data-state')).toBe('disabled');
      expect(button.querySelector('[data-part="label"]')?.getAttribute('data-state')).toBe('disabled');
      for (const part of ['root', 'track', 'thumb']) {
        expect(mount.container.querySelector(`[data-surface="switch"][data-part="${part}"]`)?.getAttribute('data-state')).toBe('checked');
      }
    } finally {
      await act(async () => { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 })); });
      mount.unmount();
    }
  });

  it('emits addressable theme parts from the shared painted controls', () => {
    const mount = mountSurface(<>
      <Button title="Save" icon={<View />} onPress={() => {}} />
      <InlineCode>git status</InlineCode>
      <TextField label="Name" value="Draft" onChange={() => {}} />
      <Toggle label="Enabled" value={false} onChange={() => {}} />
      <HappierModalHeader title="Edit draft" />
      <HappierModalCardFooterActions gap={8}><View /></HappierModalCardFooterActions>
    </>);
    try {
      for (const [surface, parts] of [
        ['button', ['root', 'label', 'icon']],
        ['inline-code', ['root', 'text']],
        ['input', ['root', 'text']],
        ['switch', ['root', 'track', 'thumb']],
        ['dialog', ['header', 'footer']],
      ] as const) {
        for (const part of parts) {
          expect(mount.container.querySelector(`[data-surface="${surface}"][data-part="${part}"][data-state="default"]`), `${surface}/${part}`).not.toBeNull();
        }
      }
    } finally {
      mount.unmount();
    }
  });

  it('keeps focus out of input semantic state and emits disabled on the well and text', async () => {
    const mount = mountSurface(<TextField label="Theme field" value="Draft" onChange={() => {}} />);
    try {
      const input = mount.container.querySelector<HTMLInputElement>('input')!;
      expect(input.getAttribute('data-happier-text-input')).toBe('true');
      await act(async () => input.focus());
      for (const part of ['root', 'text']) {
        expect(mount.container.querySelector(`[data-surface="input"][data-part="${part}"]`)?.getAttribute('data-state')).toBe('default');
      }
      const context = createSurfaceContext();
      await mount.render(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}><TextField label="Theme field" value="Draft" disabled onChange={() => {}} /></PluginUiProvider>);
      for (const part of ['root', 'text']) {
        expect(mount.container.querySelector(`[data-surface="input"][data-part="${part}"]`)?.getAttribute('data-state')).toBe('disabled');
      }
    } finally { mount.unmount(); }
  });

  it('binds the projected native state paint at the actual button root and label', () => {
    const original = createSurfaceContext();
    const theme = { ...original.theme, surfaces: { button: {
      root: { base: { backgroundColor: 'rgb(1, 2, 3)' }, states: { disabled: { backgroundColor: 'rgb(12, 34, 56)' } } },
      label: { base: { color: 'rgb(4, 5, 6)' }, states: { disabled: { color: 'rgb(65, 43, 21)' } } },
    } } };
    for (const platform of ['ios', 'web'] as const) {
      const mount = mountSurface(<Button title="Painted action" disabled onPress={() => {}} />, createSurfaceContext({ platform, theme }));
      try {
        const button = findButton(mount.container);
        const label = button.querySelector<HTMLElement>('[data-part="label"]')!;
        if (platform === 'ios') {
          expect(button.style.backgroundColor).toBe('rgb(12, 34, 56)');
          expect(label.style.color).toBe('rgb(65, 43, 21)');
        } else {
          expect(button.style.backgroundColor).not.toBe('rgb(12, 34, 56)');
          expect(label.style.color).not.toBe('rgb(65, 43, 21)');
        }
      } finally { mount.unmount(); }
    }
  });

  it('announces the pressable value on the real web element and updates it', async () => {
    const mount = mountThroughReactNativeWeb(<HappierPressable testID="scope" onPress={() => {}}
      accessibilityLabel="Comparison scope" accessibilityValue={{ min: 0, max: 5, now: 0, text: 'All changes' }} />);
    try {
      const control = findButton(mount.container);
      expect(control.getAttribute('aria-valuemin')).toBe('0');
      expect(control.getAttribute('aria-valuemax')).toBe('5');
      expect(control.getAttribute('aria-valuenow')).toBe('0');
      expect(control.getAttribute('aria-valuetext')).toBe('All changes');
      await mount.render(<HappierPressable onPress={() => {}} accessibilityValue={{ text: 'Working tree' }} />);
      expect(control.getAttribute('aria-valuetext')).toBe('Working tree');
      expect(control.hasAttribute('aria-valuenow')).toBe(false);
      await mount.render(<HappierPressable onPress={() => {}} />);
      expect(control.hasAttribute('aria-valuetext')).toBe(false);
    } finally { mount.unmount(); }
  });

  it('exposes none, mixed, all, then none for a controlled checkbox group', () => {
    function GroupCheckbox() {
      const states = [false, 'mixed', true] as const;
      const [index, setIndex] = useState(0);
      return <HappierPressable accessibilityRole="checkbox" accessibilityLabel="Collect group" checked={states[index]}
        onPress={() => setIndex(current => (current + 1) % states.length)} />;
    }
    const mount = mountSurface(<GroupCheckbox />);
    try {
      const checkbox = mount.container.querySelector<HTMLElement>('[role="checkbox"]')!;
      for (const checked of ['false', 'mixed', 'true', 'false']) {
        expect(checkbox.getAttribute('aria-checked')).toBe(checked);
        act(() => { checkbox.click(); });
      }
    } finally { mount.unmount(); }
  });

  it.each([
    { disabled: true, busy: false },
    { disabled: false, busy: true },
  ])('blocks compound keyboard edits while unavailable ($disabled disabled, $busy busy)', ({ disabled, busy }) => {
    function CompoundControl() {
      const [value, setValue] = useState(0);
      return (
        <HappierPressable
          accessibilityRole="radio"
          accessibilityLabel="Compound choice"
          disabled={disabled}
          busy={busy}
          tabIndex={0}
          onPress={() => setValue((current) => current + 1)}
          onKeyDown={(key) => {
            if (key !== 'ArrowDown') return false;
            setValue((current) => current + 1);
            return true;
          }}
        >
          <span data-testid="compound-value">{value}</span>
        </HappierPressable>
      );
    }
    const mount = mountSurface(<CompoundControl />);
    const control = mount.container.querySelector<HTMLElement>('[role="radio"]')!;
    const key = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    act(() => {
      control.dispatchEvent(key);
      control.click();
    });
    expect(mount.container.querySelector('[data-testid="compound-value"]')?.textContent).toBe('0');
    expect(key.defaultPrevented).toBe(false);
    expect(control.tabIndex).toBe(busy ? 0 : -1);
    expect(control.getAttribute('aria-disabled')).toBe('true');
    mount.unmount();
  });

  it.each(['tab', 'switch', 'checkbox'] as const)('activates a %s with Space through the shared pressable owner', async (role) => {
    function ToggleSurface() {
      const [active, setActive] = useState(false);
      return <HappierPressable accessibilityRole={role} accessibilityLabel="Files"
        selected={role === 'tab' ? active : undefined}
        checked={role === 'tab' ? undefined : active}
        onPress={() => setActive(true)}><span>Files</span></HappierPressable>;
    }
    const mount = mountSurface(<ToggleSurface />);
    const control = mount.container.querySelector<HTMLElement>(`[role="${role}"]`)!;
    const attribute = role === 'tab' ? 'aria-selected' : 'aria-checked';
    expect(control.getAttribute(attribute)).toBe('false');
    await act(async () => {
      control.focus();
      control.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
      control.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
    });
    expect(control.getAttribute(attribute)).toBe('true');
    mount.unmount();
  });

  it('renders a real accessible button carrying its label, never a marker element', () => {
    const mount = mountSurface(<Button title="Refresh findings" onPress={() => {}} testID="plugin-button" />);

    expect(mount.container.innerHTML).not.toContain('happier-plugin-');
    const button = findButton(mount.container);
    expect(button.getAttribute('aria-label') ?? button.textContent).toContain('Refresh findings');
    expect(button.className).toContain('css-view');

    mount.unmount();
  });

  it('rejects untyped input that would render a focusable icon-only button without an accessible name', () => {
    const unsafeUntypedProps = {
      icon: <span aria-hidden="true">↻</span>,
      onPress: () => undefined,
    } as unknown as Parameters<typeof Button>[0];

    expect(() => mountSurface(<Button {...unsafeUntypedProps} />)).toThrow(
      /Button requires a non-empty accessible name/u,
    );
  });

  it('rejects an untyped icon-button whose accessible name is whitespace only', () => {
    const unsafeUntypedProps = {
      accessibilityLabel: ' \t ',
      icon: <span aria-hidden="true">↻</span>,
      onPress: () => undefined,
    } as unknown as Parameters<typeof IconButton>[0];

    expect(() => {
      const mount = mountSurface(<IconButton {...unsafeUntypedProps} />);
      mount.unmount();
    }).toThrow(/requires a non-empty accessible name/u);
  });

  it('resolves a declared translation key and falls back to author text for an undeclared one', () => {
    const context = createSurfaceContext({ translations: {
      'acme.refresh': 'Rafraîchir',
      'acme.refresh.accessible': 'Actualiser les résultats',
    } });
    const mount = mountSurface(
      <>
        <Button
          titleKey="acme.refresh"
          title="Refresh"
          accessibilityLabel="Refresh results"
          accessibilityLabelKey="acme.refresh.accessible"
          onPress={() => {}}
          testID="translated"
        />
        <Button titleKey="acme.absent" title="Retry" onPress={() => {}} testID="fallback" />
      </>,
      context,
    );

    expect(mount.container.textContent).toContain('Rafraîchir');
    expect(mount.container.textContent).toContain('Retry');
    expect(mount.container.textContent).not.toContain('acme.absent');
    expect(mount.container.querySelector('[data-testid="translated"]')?.getAttribute('aria-label'))
      .toBe('Actualiser les résultats');

    mount.unmount();
  });

  it('uses the centrally projected high-contrast focus token', async () => {
    const context = createSurfaceContext({ contrast: 'high' });
    const mount = mountSurface(<Button title="Refresh findings" onPress={() => {}} />, context);
    const button = findButton(mount.container) as HTMLButtonElement;

    await act(async () => { button.focus(); });

    expect(getComputedStyle(button).outlineColor).toBe(
      resolveRenderedBorderColor(context.theme.colors.text),
    );
    mount.unmount();
  });

  it('paints the focus ring for keyboard focus only, not for focus a pointer press leaves behind', async () => {
    const context = createSurfaceContext({ contrast: 'high' });
    const mount = mountSurface(<Button title="Refresh findings" onPress={() => {}} />, context);
    const button = findButton(mount.container) as HTMLButtonElement;
    const ring = resolveRenderedBorderColor(context.theme.colors.text);
    // The browser's focus-visible heuristic is the platform boundary: a pointer press focuses
    // the control without making its focus visible.
    const matches = button.matches.bind(button);
    const matchesSpy = vi.spyOn(button, 'matches').mockImplementation((selector: string) => (
      selector === ':focus-visible' ? false : matches(selector)
    ));

    await act(async () => { button.focus(); });
    expect(readFocusRing(button)).toBeNull();

    await act(async () => { button.blur(); });
    matchesSpy.mockRestore();
    await act(async () => { button.focus(); });
    // One ring: 2px of the focus colour, held 2px off the control so the page shows through
    // as the gap, and never a border-colour swap that merges with the control's own edge.
    expect(readFocusRing(button)).toEqual({ color: ring, width: '2px', offset: '2px' });
    expect(getComputedStyle(button).borderTopColor).not.toBe(ring);
    mount.unmount();
  });

  it('shows a pending indicator while an async press is unresolved and swallows further presses', async () => {
    let settle: () => void = () => {};
    const pending = new Promise<void>((resolve) => { settle = resolve; });
    const onPress = vi.fn(() => pending);
    const mount = mountSurface(<Button title="Run review" onPress={onPress} testID="run" />);

    const button = findButton(mount.container);
    expect(mount.container.querySelector('[role="progressbar"]')).toBeNull();

    await act(async () => {
      button.click();
    });

    expect(mount.container.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(button.getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      button.click();
      button.click();
    });
    expect(onPress).toHaveBeenCalledTimes(1);

    await act(async () => {
      settle();
      await pending;
    });

    expect(mount.container.querySelector('[role="progressbar"]')).toBeNull();
    expect(button.getAttribute('aria-busy')).not.toBe('true');

    mount.unmount();
  });

  it.each([
    { name: 'a long label', icon: false },
    { name: 'a leading glyph', icon: true },
  ])('keeps its idle box while busy, with $name (spinner over the hidden content)', ({ icon }) => {
    const mount = mountSurface(
      <Button title="Review this pull request with Claude Code" busy testID="busy"
        {...(icon ? { icon: <View testID="glyph" style={{ width: 16, height: 16 }} /> } : {})} />,
    );
    const spinner = mount.container.querySelector<HTMLElement>('[data-testid="busy-spinner"]');
    expect(spinner).not.toBeNull();
    // The spinner takes no room in the row: it is laid over the content, which keeps its box (glyph and words).
    const overlay = spinner?.closest<HTMLElement>('[data-testid="busy-spinner-overlay"]');
    expect(overlay === null || overlay === undefined ? null : getComputedStyle(overlay).position).toBe('absolute');
    expect(mount.container.textContent).toContain('Review this pull request with Claude Code');
    if (icon) expect(mount.container.querySelector('[data-testid="glyph"]')).not.toBeNull();
    expect(findButton(mount.container).getAttribute('aria-busy')).toBe('true');
    mount.unmount();
  });

  it('keeps a title that says how far the work is readable beside the spinner', () => {
    const mount = mountSurface(<Button title="Starting 1 of 3" busy busyKeepsTitle testID="busy" onPress={() => {}} />);
    expect(mount.container.querySelector('[data-testid="busy-spinner"]')).not.toBeNull();
    expect(mount.container.querySelector('[data-testid="busy-spinner-overlay"]')).toBeNull();
    const words = [...mount.container.querySelectorAll<HTMLElement>('*')].filter(node => node.textContent === 'Starting 1 of 3');
    expect(words.length).toBeGreaterThan(0);
    expect(words.every(node => getComputedStyle(node).opacity !== '0')).toBe(true);
    expect(findButton(mount.container).getAttribute('aria-busy')).toBe('true');
    mount.unmount();
  });

  it('does not steal focus moved to a sibling after an Enter-activated pending press settles', async () => {
    let settle: () => void = () => {};
    const pending = new Promise<void>((resolve) => { settle = resolve; });
    const mount = mountSurface(
      <>
        <Button title="Refresh findings" onPress={() => pending} testID="refresh" />
        <button type="button">Sibling control</button>
      </>,
    );
    const button = findButton(mount.container) as HTMLButtonElement;
    const sibling = mount.container.querySelector<HTMLButtonElement>('button:not([role="button"])');
    expect(sibling).not.toBeNull();

    await act(async () => { button.focus(); });
    await activateWithEnter(button);

    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(button);
    await act(async () => { sibling?.focus(); });
    expect(document.activeElement).toBe(sibling);

    await act(async () => {
      settle();
      await pending;
    });

    expect(document.activeElement).toBe(sibling);
    mount.unmount();
  });

  it('keeps the Enter opener focused so a pending press can open a dialog', async () => {
    let settle: () => void = () => {};
    const pending = new Promise<void>((resolve) => { settle = resolve; });
    const mount = mountSurface(<Button title="Refresh findings" onPress={() => pending} testID="refresh" />);
    const button = findButton(mount.container) as HTMLButtonElement;

    await act(async () => { button.focus(); });
    await activateWithEnter(button);
    expect(document.activeElement).toBe(button);

    await act(async () => {
      settle();
      await pending;
    });

    expect(document.activeElement).toBe(button);
    mount.unmount();
  });

  it('does not restore focus after a pointer pending press, even when the button was focused', async () => {
    let settle: () => void = () => {};
    const pending = new Promise<void>((resolve) => { settle = resolve; });
    const mount = mountSurface(<Button title="Refresh findings" onPress={() => pending} testID="refresh" />);
    const button = findButton(mount.container) as HTMLButtonElement;

    await act(async () => { button.focus(); });
    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    await act(async () => { button.blur(); });
    expect(document.activeElement).toBe(document.body);

    await act(async () => {
      settle();
      await pending;
    });

    expect(document.activeElement).toBe(document.body);
    mount.unmount();
  });

  it('does not steal sibling focus when an Enter-activated pending press rejects', async () => {
    let reject: (error: Error) => void = () => {};
    const pending = new Promise<void>((_resolve, rejectPromise) => { reject = rejectPromise; });
    const mount = mountSurface(
      <>
        <Button title="Refresh findings" onPress={() => pending} testID="refresh" />
        <button type="button">Sibling control</button>
      </>,
    );
    const button = findButton(mount.container) as HTMLButtonElement;
    const sibling = mount.container.querySelector<HTMLButtonElement>('button:not([role="button"])');
    expect(sibling).not.toBeNull();

    await act(async () => { button.focus(); });
    await activateWithEnter(button);
    await act(async () => { sibling?.focus(); });
    await act(async () => {
      reject(new Error('request failed'));
      await pending.catch(() => undefined);
    });

    expect(document.activeElement).toBe(sibling);
    mount.unmount();
  });

  it('keeps the Enter opener focused until caller-owned busy state settles', async () => {
    let settleInternal: () => void = () => {};
    let settleCallerBusy: () => void = () => {};
    const internal = new Promise<void>((resolve) => { settleInternal = resolve; });

    function CallerOwnedBusyButton() {
      const [busy, setBusy] = useState(false);
      settleCallerBusy = () => setBusy(false);
      return (
        <Button
          title="Refresh findings"
          busy={busy}
          onPress={() => {
            setBusy(true);
            return internal;
          }}
          testID="refresh"
        />
      );
    }

    const mount = mountSurface(<CallerOwnedBusyButton />);
    const button = findButton(mount.container) as HTMLButtonElement;

    await act(async () => { button.focus(); });
    await activateWithEnter(button);
    await act(async () => {
      settleInternal();
      await internal;
    });
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(button);

    await act(async () => { settleCallerBusy(); });

    expect(button.getAttribute('aria-busy')).not.toBe('true');
    expect(document.activeElement).toBe(button);
    mount.unmount();
  });

  it('keeps a returned promise pending when a caller explicitly declares busy false', async () => {
    let settle: () => void = () => {};
    const pending = new Promise<void>((resolve) => { settle = resolve; });
    const mount = mountSurface(
      <Button title="Run review" busy={false} onPress={() => pending} testID="run" />,
    );
    const button = findButton(mount.container);

    await act(async () => { button.click(); });
    expect(button.getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      settle();
      await pending;
    });
    expect(button.getAttribute('aria-busy')).not.toBe('true');
    mount.unmount();
  });

  it('clears the pending state when the async press rejects, without fabricating a status', async () => {
    let fail: (error: Error) => void = () => {};
    const pending = new Promise<void>((_resolve, reject) => { fail = reject; });
    const onPress = vi.fn(() => pending);
    const mount = mountSurface(<Button title="Run review" onPress={onPress} testID="run" />);

    const button = findButton(mount.container);
    await act(async () => {
      button.click();
    });
    expect(button.getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      fail(new Error('the daemon refused'));
      await pending.catch(() => undefined);
    });

    expect(button.getAttribute('aria-busy')).not.toBe('true');
    // Pressing again is possible: a failed action is not a terminal state.
    await act(async () => {
      button.click();
    });
    expect(onPress).toHaveBeenCalledTimes(2);

    mount.unmount();
  });

  it('keeps a disabled primary legible: its own fill and words receded into the page, not dimmed twice', () => {
    // The host's primary recedes the same way (RoundButton, unified-work lab `.uwr-dis`): accent and label
    // mixed at 0.38 over the page as solid colours. A generic disabled slab under the white label, dimmed
    // again by opacity, left "Review" unreadable in a pull request's header while its detail was read.
    const mount = mountSurface(<Button title="Review" disabled onPress={() => {}} testID="review" />);
    const button = findButton(mount.container);
    const label = [...button.querySelectorAll<HTMLElement>('*')].find((node) => node.textContent === 'Review' && node.children.length === 0)!;

    // Fixture accent #2277ee and label #ffffff over the page #202020.
    expect(getComputedStyle(button).backgroundColor).toBe('rgb(33, 65, 110)');
    expect(getComputedStyle(label).color).toBe('rgb(117, 117, 117)');
    expect(getComputedStyle(button).opacity).toBe('1');

    mount.unmount();
  });

  it('blocks a disabled press and announces the disabled state', async () => {
    const onPress = vi.fn();
    const mount = mountSurface(<Button title="Run review" disabled onPress={onPress} testID="run" />);

    const button = findButton(mount.container);
    expect(button.getAttribute('aria-disabled')).toBe('true');

    await act(async () => {
      button.click();
    });
    expect(onPress).not.toHaveBeenCalled();

    mount.unmount();
  });

  it('activates a Button exactly once for one complete Enter keydown and keyup', async () => {
    const onPress = vi.fn();
    const mount = mountSurface(<Button title="Run review" onPress={onPress} testID="run" />);
    const button = findButton(mount.container);
    expect(button.tagName).toBe('BUTTON');

    await act(async () => {
      button.focus();
      button.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        bubbles: true,
        cancelable: true,
      }));
      button.dispatchEvent(new KeyboardEvent('keyup', {
        key: 'Enter',
        code: 'Enter',
        bubbles: true,
        cancelable: true,
      }));
      // A browser turns the native button's Enter cycle into this click; jsdom
      // deliberately does not synthesize that default action for raw events.
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });

    expect(onPress).toHaveBeenCalledOnce();
    mount.unmount();
  });

  it('leaves an Enter consumed by a shared keyboard owner out of the paired native button click', async () => {
    const onPress = vi.fn();
    const onConsumeEnter = vi.fn();
    const mount = mountSurface(
      <HappierPressable
        accessibilityLabel="Keyboard-owned action"
        onPress={onPress}
        onKeyDown={(key) => {
          if (key !== 'Enter') return false;
          onConsumeEnter();
          return true;
        }}
      />,
    );
    const button = findButton(mount.container);
    expect(button.tagName).toBe('BUTTON');

    await act(async () => {
      button.focus();
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      button.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }));
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });

    expect(onConsumeEnter).toHaveBeenCalledOnce();
    expect(onPress).not.toHaveBeenCalled();
    mount.unmount();
  });

  it('does not let a consumed native Enter block a later pointer press', async () => {
    const onPress = vi.fn();
    const onConsumeEnter = vi.fn();
    const mount = mountSurface(
      <HappierPressable
        accessibilityLabel="Keyboard-owned action"
        onPress={onPress}
        onKeyDown={(key) => {
          if (key !== 'Enter') return false;
          onConsumeEnter();
          return true;
        }}
      />,
    );
    const button = findButton(mount.container);

    await act(async () => {
      button.focus();
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      button.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }));
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });

    expect(onConsumeEnter).toHaveBeenCalledOnce();
    expect(onPress).toHaveBeenCalledOnce();
    mount.unmount();
  });

  it('reports the pointer press lifecycle to a caller, symmetric on press-in and press-out', async () => {
    const onPressIn = vi.fn();
    const onPressOut = vi.fn();
    const mount = mountSurface(
      <HappierPressable
        accessibilityLabel="Tactile action"
        onPress={() => {}}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
      >{state => <span data-testid="press-fact">{state.pressed ? 'pressed' : 'resting'}</span>}</HappierPressable>,
    );
    const button = findButton(mount.container);

    await act(async () => {
      button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1 }));
      // React Native Web defers press-in past its default press delay.
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(onPressIn).toHaveBeenCalledOnce();
    expect(mount.container.querySelector('[data-testid="press-fact"]')?.textContent).toBe('pressed');
    expect(onPressOut).not.toHaveBeenCalled();

    await act(async () => {
      button.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(onPressOut).toHaveBeenCalledOnce();
    expect(mount.container.querySelector('[data-testid="press-fact"]')?.textContent).toBe('resting');
    mount.unmount();
  });

  it('draws buttons at the page control heights on every pointer and gives a finger its target as hit area', () => {
    const measure = (size: 'normal' | 'small', platform?: 'ios' | 'android') => {
      const mount = mountSurface(
        <Button title="Open" size={size} onPress={() => {}} />,
        platform === undefined ? undefined : createSurfaceContext({ platform }),
      );
      const button = findButton(mount.container);
      const height = Number.parseFloat(getComputedStyle(button).minHeight);
      const hitFrame = button.querySelector<HTMLElement>(':scope > [data-happier-hit-area="true"]');
      // The frame is offset from the padding edge, inside the button's border, so its reach past the
      // drawn outer box is its offset minus that border.
      const border = Number.parseFloat(getComputedStyle(button).borderTopWidth);
      const reach = hitFrame === null ? 0 : -Number.parseFloat(getComputedStyle(hitFrame).top) - border;
      mount.unmount();
      return { height, reach };
    };

    // The design draws the page action at the page control height and a dense action at the lab's small
    // control, under a mouse and under a finger alike (settings lab `.btn` / `.btn.sm`).
    for (const platform of [undefined, 'ios', 'android'] as const) {
      expect(measure('normal', platform).height).toBe(HAPPIER_PAGE_METRICS.controlHeightPx);
      expect(measure('small', platform).height).toBe(28);
    }
    // A precise pointer gets no hit frame; a finger reaches the platform target past the drawing.
    expect(measure('normal').reach).toBe(0);
    for (const size of ['normal', 'small'] as const) {
      const ios = measure(size, 'ios');
      expect(ios.height + 2 * ios.reach).toBe(44);
      const android = measure(size, 'android');
      expect(android.height + 2 * android.reach).toBe(48);
    }
  });

  it('keeps a declared selection in the shared pressable style state', () => {
    let observedSelection: boolean | undefined;
    const mount = mountSurface(
      <HappierPressable
        selected
        onPress={() => {}}
        style={(state) => {
          observedSelection = state.selected;
          return undefined;
        }}
      />,
    );

    expect(observedSelection).toBe(true);
    mount.unmount();
  });
  it('puts a plain button on the text edge of a section whose action sits on its own line without changing its box', () => {
    const plain = (stacked: boolean) => {
      const mount = mountSurface(
        <HappierTextActionEdgeContext.Provider value={stacked ? 'start' : null}>
          <Button variant="plain" title="Start a conversation" onPress={() => {}} />
        </HappierTextActionEdgeContext.Provider>,
      );
      const style = getComputedStyle(findButton(mount.container));
      const edge = { left: style.left, marginLeft: style.marginLeft };
      mount.unmount();
      return edge;
    };
    expect(plain(false).left).not.toMatch(/^-/);
    // The label's own inset is given up so it reads on the section text's edge, not 18 px inside it. The
    // offset is visual only: a negative margin would shrink the section's measured action, which wrapped
    // the label and flipped the section header between inline and stacked.
    expect(plain(true).left).toMatch(/^-\d/);
    expect(plain(true).marginLeft).not.toMatch(/^-/);
  });

  it("puts a plain button that ends a row on that row's trailing edge, keeping its box and hit area", () => {
    const mount = mountSurface(
      <HappierTextActionEdgeContext.Provider value="end">
        <Button variant="plain" title="Select" onPress={() => {}} />
      </HappierTextActionEdgeContext.Provider>,
    );
    // A computed style is live and empty once its button is gone: read it while the button stands.
    const read = ({ paddingLeft, paddingRight, left }: CSSStyleDeclaration) => ({ paddingLeft, paddingRight, left });
    const ended = read(getComputedStyle(findButton(mount.container)));
    mount.unmount();
    const free = mountSurface(<Button variant="plain" title="Select" onPress={() => {}} />);
    const resting = read(getComputedStyle(findButton(free.container)));
    free.unmount();
    // Its label meets the trailing edge: the trailing inset moves to the leading side, so the box (the hit area)
    // keeps its width and never moves past the edge, where it would scroll the row sideways.
    expect(ended.paddingRight).toBe('0px');
    expect(parseFloat(ended.paddingLeft) + parseFloat(ended.paddingRight))
      .toBe(parseFloat(resting.paddingLeft) + parseFloat(resting.paddingRight));
    expect(ended.left).not.toMatch(/^\d*[1-9]/);
  });

  it('draws an icon alone in the middle, with no empty label beside it', () => {
    const pieces = (button: ReactNode) => {
      const mount = mountSurface(button);
      const count = [...findButton(mount.container).children].filter(child => child.querySelector('[data-testid="glyph"]') || child.textContent === 'Ask' || child.children.length > 0).length;
      mount.unmount();
      return count;
    };
    expect(pieces(<Button title="Ask" icon={<View testID="glyph" />} onPress={() => {}} />)).toBe(2);
    expect(pieces(<Button accessibilityLabel="Ask" icon={<View testID="glyph" />} onPress={() => {}} />)).toBe(1);
  });
});
