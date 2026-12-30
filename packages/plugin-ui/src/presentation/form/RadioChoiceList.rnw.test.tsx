import { act, useState } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierUiPaletteProvider, resolveHappierUiPalette } from '../../environment/context.js';
import { HappierRadioChoiceList } from './RadioChoiceList.js';

const OPTIONS = [
  { id: 'keep', title: 'Until I delete it' },
  { id: 'stop', title: 'Stop after 1 h unused', disabled: true },
  { id: 'delete', title: 'Delete after 1 h unused' },
  { id: 'archive', title: 'Archive after 1 h unused' },
] as const;

describe('radio choice list', () => {
  it('draws an option’s description under its title and reads it after the title', () => {
    const view = mountThroughReactNativeWeb(
      <HappierRadioChoiceList
        accessibilityLabel="How much you hear"
        options={[
          { id: 'important', title: 'Important', description: 'Interrupts you only when it needs you.' },
          { id: 'quiet', title: 'Quiet' },
        ]}
        value="important"
        onChange={() => undefined}
        theme={createSurfaceContext().theme}
        testIDPrefix="level"
      />,
    );
    onTestFinished(() => view.unmount());
    const important = view.container.querySelector<HTMLElement>('[data-testid="level:important"]')!;
    expect(important.textContent).toContain('Important');
    expect(important.textContent).toContain('Interrupts you only when it needs you.');
    // The title stays the accessible name; the description is read after it.
    expect(important.getAttribute('aria-label')).toBe('Important');
  });

  it('keeps a menu row’s count and line out of its name, and reads both after it', () => {
    const view = mountThroughReactNativeWeb(
      <HappierRadioChoiceList presentation="menu" accessibilityLabel="Try again" value="failed" onChange={() => undefined}
        options={[{ id: 'failed', title: 'Failed only', tag: '1', description: 'Renaming keeps the results' }, { id: 'all', title: 'Everything', tag: '4' }]}
        theme={createSurfaceContext().theme} testIDPrefix="again" />,
    );
    onTestFinished(() => view.unmount());
    const failed = view.container.querySelector<HTMLElement>('[data-testid="again:failed"]')!;
    expect(failed.getAttribute('role')).toBe('radio');
    expect(failed.getAttribute('aria-label')).toBe('Failed only');
    expect(failed.textContent).toContain('1');
    expect(failed.textContent).toContain('Renaming keeps the results');
  });

  it('does not change a disabled group with arrow keys, including keys sent to its previously focused choice', () => {
    const onChange = vi.fn();
    const view = mountThroughReactNativeWeb(
      <HappierRadioChoiceList
        accessibilityLabel="Keep it"
        options={OPTIONS}
        value="keep"
        onChange={onChange}
        disabled
        theme={createSurfaceContext().theme}
        testIDPrefix="keep"
      />,
    );
    onTestFinished(() => view.unmount());
    const selected = view.container.querySelector<HTMLElement>('[data-testid="keep:keep"]')!;
    act(() => {
      selected.focus();
      for (const key of ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft']) {
        selected.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      }
      selected.click();
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(selected.getAttribute('aria-checked')).toBe('true');
  });

  it('keeps disabled choices announced without leaving an editor tab stop in a disabled group', () => {
    const view = mountThroughReactNativeWeb(
      <HappierRadioChoiceList
        accessibilityLabel="Keep it"
        options={OPTIONS}
        value="keep"
        onChange={() => {}}
        disabled
        theme={createSurfaceContext().theme}
        testIDPrefix="keep"
      />,
    );
    onTestFinished(() => view.unmount());
    const choices = Array.from(view.container.querySelectorAll<HTMLElement>('[role="radio"]'));
    expect(choices).toHaveLength(OPTIONS.length);
    for (const choice of choices) {
      expect(choice.getAttribute('aria-disabled')).toBe('true');
      expect(choice.tabIndex).toBe(-1);
    }
  });

  it('is one radio group: the chosen option is checked and holds the only tab stop, and pressing chooses', () => {
    const onChange = vi.fn();
    const view = mountThroughReactNativeWeb(
      <HappierRadioChoiceList
        accessibilityLabel="Keep it"
        options={OPTIONS}
        value="keep"
        onChange={onChange}
        theme={createSurfaceContext().theme}
        testIDPrefix="keep"
      />,
    );
    onTestFinished(() => view.unmount());
    const option = (id: string) => view.container.querySelector<HTMLElement>(`[data-testid="keep:${id}"]`)!;
    expect(view.container.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('Keep it');
    expect(option('keep').getAttribute('aria-checked')).toBe('true');
    expect(option('delete').getAttribute('aria-checked')).toBe('false');
    expect(option('keep').tabIndex).toBe(0);
    expect(option('delete').tabIndex).toBe(-1);
    act(() => { option('delete').click(); });
    expect(onChange).toHaveBeenCalledWith('delete');
    onChange.mockClear();
    // An unavailable option stays visible and cannot be chosen.
    act(() => { option('stop').click(); });
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each(['compact', 'rows', 'menu'] as const)('keeps the %s group in the tab order with a disabled selection', (presentation) => {
    const theme = createSurfaceContext().theme;
    const onChange = vi.fn();
    function Group() {
      const [value, setValue] = useState<(typeof OPTIONS)[number]['id']>('stop');
      return <HappierRadioChoiceList accessibilityLabel="Keep it" options={OPTIONS} value={value}
        onChange={(next) => { onChange(next); setValue(next); }} presentation={presentation}
        theme={theme} testIDPrefix="keep" />;
    }
    const view = mountThroughReactNativeWeb(<Group />);
    onTestFinished(() => view.unmount());
    const option = (id: string) => view.container.querySelector<HTMLElement>(`[data-testid="keep:${id}"]`)!;
    const tabStops = () => Array.from(view.container.querySelectorAll<HTMLElement>('[role="radio"]'))
      .filter(choice => choice.tabIndex === 0);
    expect(option('stop').getAttribute('aria-checked')).toBe('true');
    expect(tabStops()).toEqual([option('keep')]);
    act(() => { option('keep').focus(); });
    expect(document.activeElement).toBe(option('keep'));
    expect(onChange).not.toHaveBeenCalled();
    act(() => { option('keep').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    expect(onChange).toHaveBeenLastCalledWith('delete');
    expect(document.activeElement).toBe(option('delete'));
    expect(option('delete').getAttribute('aria-checked')).toBe('true');
    expect(tabStops()).toEqual([option('delete')]);
  });

  it('moves the choice with the arrow keys, past an unavailable option and around the ends', () => {
    const onChange = vi.fn();
    const view = mountThroughReactNativeWeb(
      <HappierRadioChoiceList
        accessibilityLabel="Keep it"
        options={OPTIONS}
        value="keep"
        onChange={onChange}
        theme={createSurfaceContext().theme}
        testIDPrefix="keep"
      />,
    );
    onTestFinished(() => view.unmount());
    const option = (id: string) => view.container.querySelector<HTMLElement>(`[data-testid="keep:${id}"]`)!;
    act(() => { option('keep').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    expect(onChange).toHaveBeenLastCalledWith('delete');
    expect(document.activeElement).toBe(option('delete'));
    act(() => { option('keep').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); });
    expect(onChange).toHaveBeenLastCalledWith('archive');
    expect(document.activeElement).toBe(option('archive'));
    act(() => { option('archive').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    expect(onChange).toHaveBeenLastCalledWith('keep');
    expect(document.activeElement).toBe(option('keep'));
  });

  describe('choice rows', () => {
    const theme = createSurfaceContext().theme;
    const CHOSEN_FILL = 'rgba(1, 2, 3, 0.02)';
    const TARGETS = [
      { id: 'vercel', title: 'Vercel', description: 'fathom · Hobby plan', trailing: '$0' },
      { id: 'pages', title: 'Cloudflare Pages', description: 'Static sites only', disabled: true, action: <button type="button" data-testid="pages-copy">Make a copy</button> },
      {
        id: 'machine', title: 'A machine', description: 'One of your own servers', tag: 'Last used',
        trailing: '$5', trailingUnit: '/mo', leading: <span data-testid="machine-mark" />,
        detail: <span data-testid="machine-field">vps-ams</span>,
      },
    ] as const;
    const mount = (value: 'vercel' | 'pages' | 'machine') => mountThroughReactNativeWeb(
      <HappierUiPaletteProvider palette={{ ...resolveHappierUiPalette(theme), choiceSelected: CHOSEN_FILL }}>
        <HappierRadioChoiceList
          presentation="rows"
          accessibilityLabel="Where it runs"
          options={TARGETS}
          value={value}
          onChange={() => undefined}
          theme={theme}
          testIDPrefix="target"
        />
      </HappierUiPaletteProvider>,
    );

    it('fills the chosen row edge to edge with the lightest selection and leaves the others bare', () => {
      const view = mount('machine');
      onTestFinished(() => view.unmount());
      const row = (id: string) => view.container.querySelector<HTMLElement>(`[data-testid="target:${id}:row"]`)!;
      expect(getComputedStyle(row('machine')).backgroundColor).toBe(CHOSEN_FILL);
      expect(getComputedStyle(row('vercel')).backgroundColor).not.toBe(CHOSEN_FILL);
      // The tint is the row's own fill, so the content keeps its padding inside it.
      expect(Number.parseFloat(getComputedStyle(row('machine')).paddingLeft)).toBe(0);
    });

    it('keeps keyboard focus visible inside both end rows of the choice sheet', () => {
      const view = mount('vercel');
      onTestFinished(() => view.unmount());
      const first = view.container.querySelector<HTMLElement>('[data-testid="target:vercel"]')!;
      const last = view.container.querySelector<HTMLElement>('[data-testid="target:machine"]')!;

      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        first.focus();
      });
      const expectInsetRing = (focused: HTMLElement) => {
        expect(document.activeElement).toBe(focused);
        const ring = getComputedStyle(focused);
        const width = Number.parseFloat(ring.outlineWidth);
        expect(ring.outlineStyle).toBe('solid');
        expect(width).toBeGreaterThan(0);
        expect(Number.parseFloat(ring.outlineOffset) + width).toBeLessThanOrEqual(0);
      };
      expectInsetRing(first);
      expect(getComputedStyle(last).outlineStyle).not.toBe('solid');
      act(() => first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })));
      expectInsetRing(last);
    });

    it('opens the chosen row\'s follow-up fields inside that row, under its text', () => {
      const view = mount('machine');
      onTestFinished(() => view.unmount());
      const row = view.container.querySelector<HTMLElement>('[data-testid="target:machine:row"]')!;
      expect(row.querySelector('[data-testid="machine-field"]')).not.toBeNull();
      // The follow-up is not part of the choice: pressing a field never re-chooses the row.
      expect(view.container.querySelector('[data-testid="target:machine"] [data-testid="machine-field"]')).toBeNull();
    });

    it('keeps a row\'s own action beside its radio, so it works on a choice that is not available', () => {
      const view = mount('vercel');
      onTestFinished(() => view.unmount());
      const action = view.container.querySelector<HTMLElement>('[data-testid="pages-copy"]')!;
      expect(action.closest('[data-testid="target:pages:row"]')).not.toBeNull();
      expect(action.closest('[role="radio"]')).toBeNull();
    });

    it('draws a row\'s mark, its tag after the title and its price at the end, the title staying its name', () => {
      const view = mount('vercel');
      onTestFinished(() => view.unmount());
      const machine = view.container.querySelector<HTMLElement>('[data-testid="target:machine"]')!;
      expect(machine.querySelector('[data-testid="machine-mark"]')).not.toBeNull();
      expect(machine.textContent).toContain('Last used');
      expect(machine.textContent).toContain('$5/mo');
      expect(machine.getAttribute('aria-label')).toBe('A machine');
      expect(machine.getAttribute('aria-checked')).toBe('false');
      expect(view.container.querySelector('[data-testid="target:pages"]')?.getAttribute('aria-disabled')).toBe('true');
    });

    it('draws open rows on the surface itself: the mark in front, the radio after the words, and the detail still inside', () => {
      const view = mountThroughReactNativeWeb(
        <HappierRadioChoiceList
          accessibilityLabel="Who to ask"
          presentation="open"
          options={[
            { id: 'a', title: 'Codex', tag: 'Agent', description: 'Reads the question', leading: <span data-testid="mark" />, detail: <span data-testid="more" /> },
            { id: 'b', title: 'Sam' },
          ]}
          value="a"
          onChange={() => undefined}
          theme={createSurfaceContext().theme}
          testIDPrefix="who"
        />,
      );
      onTestFinished(() => view.unmount());
      const list = view.container.querySelector<HTMLElement>('[role="radiogroup"]')!;
      expect(getComputedStyle(list).borderTopWidth).not.toBe('1px');
      const row = view.container.querySelector<HTMLElement>('[data-testid="who:a"]')!;
      expect(row.getAttribute('aria-checked')).toBe('true');
      expect(row.firstElementChild!.contains(view.container.querySelector('[data-testid="mark"]'))).toBe(true);
      expect(row.lastElementChild!.textContent).toBe('');
      expect(view.container.querySelector('[data-testid="who:a:row"] [data-testid="more"]')).not.toBeNull();
    });

    it('draws a quiet state word at the row\'s end smaller and in muted ink, where a price stays in title ink', () => {
      const view = mountThroughReactNativeWeb(
        <HappierRadioChoiceList
          presentation="rows"
          accessibilityLabel="Speech engine"
          options={[
            { id: 'endpoint', title: 'OpenAI-compatible endpoint', description: 'Your own server', trailing: 'Needs setup', trailingTone: 'quiet' },
            { id: 'pack', title: 'Top-up pack', trailing: '$3' },
          ]}
          value="pack"
          onChange={() => undefined}
          theme={theme}
          testIDPrefix="engine"
        />,
      );
      onTestFinished(() => view.unmount());
      const word = (id: string, text: string) => [...view.container.querySelectorAll<HTMLElement>(`[data-testid="engine:${id}"] *`)]
        .find((node) => node.textContent === text && node.children.length === 0)!;
      // The row's own drawn style (jsdom's computed font size does not follow RNW's inline text metrics).
      const status = word('endpoint', 'Needs setup').style;
      const price = word('pack', '$3').style;
      expect(Number.parseFloat(status.fontSize)).toBeLessThan(Number.parseFloat(price.fontSize));
      expect(status.color).not.toBe(price.color);
      // The title keeps its name; the state is not folded into it.
      expect(view.container.querySelector('[data-testid="engine:endpoint"]')?.getAttribute('aria-label')).toBe('OpenAI-compatible endpoint');
    });

    it('composes HappierSkeletonRows inside the choice sheet when loadingRows is set (N5)', () => {
      const view = mountThroughReactNativeWeb(
        <HappierRadioChoiceList
          presentation="rows"
          accessibilityLabel="From the catalog"
          options={[]}
          loadingRows={{ count: 2, leading: true, testID: 'catalog.loading' }}
          value={null}
          onChange={() => undefined}
          theme={theme}
        />,
      );
      onTestFinished(() => view.unmount());
      const progress = view.container.querySelector<HTMLElement>('[data-testid="catalog.loading"]');
      expect(progress?.getAttribute('role')).toBe('progressbar');
      expect(progress?.getAttribute('aria-busy')).toBe('true');
      const row0 = view.container.querySelector<HTMLElement>('[data-testid="catalog.loading:row:0"]');
      const row1 = view.container.querySelector<HTMLElement>('[data-testid="catalog.loading:row:1"]');
      expect(row0).not.toBeNull();
      expect(row1).not.toBeNull();
      // N7: full-bleed between-rows divider sits in layout via borderTopWidth (matching real choice rows, 0 px shift).
      expect(row0?.style.borderTopWidth).toBeFalsy();
      expect(Number.parseFloat(row1?.style.borderTopWidth ?? '0')).toBeGreaterThan(0);
    });
  });
});
