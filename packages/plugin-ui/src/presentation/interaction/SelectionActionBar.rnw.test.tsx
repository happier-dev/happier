import * as React from 'react';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { PluginUiProvider } from '../../components/PluginUiProvider.js';
import { createHostApiStub, createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierMaterialSurface } from '../layout/Surface.js';
import { happierMaterialBackgroundColor } from '../layout/material.js';
import { readHitAreaReach } from './hitArea.testSupport.js';
import {
  HappierSelectionActionBar,
  HAPPIER_SELECTION_ACTION_BAR_HEIGHT_PX,
  resolveHappierSelectionActionBarLayout,
  type HappierSelectionActionBarAction,
  type HappierSelectionActionBarHost,
} from './SelectionActionBar.js';

const host: HappierSelectionActionBarHost = {
  Text: (props) => <span data-testid={props.testID} aria-label={props.accessibilityLabel}>{props.children}</span>,
  renderGlyph: (glyph) => <span>{glyph === 'dismiss' ? '✕' : glyph === 'more' ? '⋯' : '⌄'}</span>,
  OverflowMenu: (props) => (
    <div data-testid="overflow-menu">
      {props.renderTrigger(() => undefined)}
      {props.items.map((item) => (
        <button key={item.id} type="button" onClick={() => props.onSelect(item.id)}>{item.label}</button>
      ))}
    </div>
  ),
};

const COLORS = { background: 'black', foreground: 'white', primary: { background: 'white', foreground: 'black' } } as const;
const glyph = (name: string) => (_color?: string, size?: number) => <i data-glyph={name} data-size={size} />;

function actions(onPress: (id: string) => void): readonly HappierSelectionActionBarAction[] {
  return [
    { id: 'copy', label: 'Copy', renderIcon: glyph('copy'), onPress: () => onPress('copy') },
    { id: 'send', label: 'Send to session', renderIcon: glyph('send'), onPress: () => onPress('send') },
    { id: 'ask', label: 'Ask Agent', emphasis: 'primary', renderIcon: glyph('ask'), onPress: () => onPress('ask') },
  ];
}

/** RNW keeps the first ResizeObserver it makes, so every test that measures shares this one. */
const observed = new Set<HTMLElement>();
let resized: (entries: readonly { target: HTMLElement }[]) => void = () => {};
class MeasuredBoxes {
  constructor(callback: typeof resized) { resized = callback; }
  observe(node: HTMLElement) { observed.add(node); }
  unobserve(node: HTMLElement) { observed.delete(node); }
  disconnect() { observed.clear(); }
}

const buttonNamed = (container: HTMLElement, name: string) => Array.from(container.querySelectorAll<HTMLElement>('[role="button"]'))
  .find((button) => button.textContent?.includes(name) || button.getAttribute('aria-label') === name);

async function click(element: HTMLElement | undefined): Promise<void> {
  expect(element).toBeTruthy();
  await act(async () => {
    element!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

describe('HappierSelectionActionBar', () => {
  it('offers one collapse chevron after the verbs and before ✕, announcing whether what it folds is shown', async () => {
    const onCollapse = vi.fn();
    const bar = (collapsed: boolean) => <HappierSelectionActionBar visible label="2 selected" count={2} shape="capsule"
      actions={actions(() => {})} colors={COLORS} reducedMotion
      host={{ ...host, renderGlyph: (name) => <span data-glyph={name} /> }}
      collapse={{ collapsed, label: collapsed ? 'Show composer' : 'Hide composer', onPress: onCollapse, testID: 'toggle' }}
      dismiss={{ label: 'Clear', onPress: () => {} }} />;
    const mounted = mountThroughReactNativeWeb(bar(false));
    try {
      const toggle = buttonNamed(mounted.container, 'Hide composer')!;
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(toggle.querySelector('[data-glyph]')?.getAttribute('data-glyph')).toBe('collapse');
      // Last before ✕, outside the scrolling verb strip.
      const buttons = Array.from(mounted.container.querySelectorAll<HTMLElement>('[role="button"]'));
      expect(buttons.indexOf(toggle)).toBe(buttons.indexOf(buttonNamed(mounted.container, 'Clear')!) - 1);
      expect(mounted.container.querySelector('[data-testid$=":verbs"]')?.contains(toggle) ?? false).toBe(false);
      await click(toggle);
      expect(onCollapse).toHaveBeenCalledTimes(1);

      await mounted.render(bar(true));
      const shown = buttonNamed(mounted.container, 'Show composer')!;
      expect(shown.getAttribute('aria-expanded')).toBe('false');
      expect(shown.querySelector('[data-glyph]')?.getAttribute('data-glyph')).toBe('restore');
    } finally {
      mounted.unmount();
    }
  });

  it('asks with a card for each answer and keeps the other verbs under its menu', async () => {
    const pressed: string[] = [];
    const card = (id: string, picture: 'oneForAll' | 'sorted', description: string, primary = false): HappierSelectionActionBarAction => ({
      id, label: id, renderIcon: glyph(id), card: { picture, description }, ...(primary ? { emphasis: 'primary' as const } : {}), onPress: () => pressed.push(id),
    });
    const mounted = mountThroughReactNativeWeb(<HappierSelectionActionBar visible label="3 chosen." question="Who should look after them?" count={3}
      actions={[{ id: 'pin', label: 'Pin', renderIcon: glyph('pin'), onPress: () => pressed.push('pin') },
        card('One for all', 'oneForAll', 'One after the other'), card('Organise', 'sorted', 'What belongs together', true)]}
      colors={COLORS} host={host} reducedMotion moreLabel="More" dismiss={{ label: 'Clear', onPress: () => pressed.push('clear') }} />);
    try {
      expect(mounted.container.textContent).toContain('Who should look after them?');
      const organise = buttonNamed(mounted.container, 'Organise')!;
      expect(document.getElementById(organise.getAttribute('aria-describedby')!)?.textContent).toBe('What belongs together');
      await click(organise);
      await click(buttonNamed(mounted.container, 'One for all'));
      const menu = mounted.container.querySelector('[data-testid="overflow-menu"]')!;
      const listed = Array.from(menu.querySelectorAll<HTMLElement>('button[type="button"]'));
      expect(listed.map(item => item.textContent).filter(name => name !== '⋯')).toEqual(['Pin']);
      await click(listed.find(item => item.textContent === 'Pin'));
      await click(buttonNamed(mounted.container, 'Clear'));
      expect(pressed).toEqual(['Organise', 'One for all', 'pin', 'clear']);
    } finally { mounted.unmount(); }
  });

  it('uses the desktop glyph slot for both rendered verbs and width folding', () => {
    const mounted = mountThroughReactNativeWeb(<HappierSelectionActionBar visible label="2 selected" count={2}
      actions={actions(() => {})} colors={COLORS} host={host} reducedMotion />);
    try {
      expect(buttonNamed(mounted.container, 'Copy')!.querySelector('[data-glyph]')?.getAttribute('data-size')).toBe('16');
      const nine = Array.from({length: 9}, (_, index) => ({id: String(index), label: String(index), renderIcon: glyph(String(index)), onPress: () => {}}));
      const folded = resolveHappierSelectionActionBarLayout({actions: nine, containerWidth: 300, labeledWidth: 900,
        glyphWidth: 110 + 9 * 38, canHideLabels: true});
      expect(folded.inline).toHaveLength(9);
    } finally { mounted.unmount(); }
  });

  it('gives a touch pill 44px targets and reports the same touch-sized fold without republishing unchanged placement', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' || query === '(hover: none)' }));
    // Browser layout is the boundary: real RNW delivers these measured boxes to the bar.
    vi.stubGlobal('ResizeObserver', MeasuredBoxes);
    const placement = vi.fn();
    const verbs = Array.from({ length: 9 }, (_, index) => ({ id: `verb-${index}`, label: `Verb ${index}`, renderIcon: glyph(`${index}`),
      ...(index === 7 ? { emphasis: 'primary' as const } : {}), onPress: () => {} }));
    const scene = () => <HappierSelectionActionBar visible count={2} label="2 selected" actions={[...verbs]}
      dismiss={{ label: 'Clear selection', onPress: () => {} }} colors={COLORS} host={host} reducedMotion onLayoutChange={placement} />;
    const mounted = mountThroughReactNativeWeb(scene());
    try {
      expect(Number.parseFloat(getComputedStyle(buttonNamed(mounted.container, 'Verb 0')!).height)).toBeGreaterThanOrEqual(44);
      expect(buttonNamed(mounted.container, 'Verb 0')!.querySelector('[data-glyph]')?.getAttribute('data-size')).toBe('22');
      expect(HAPPIER_SELECTION_ACTION_BAR_HEIGHT_PX).toBeGreaterThanOrEqual(44 + 8);
      for (const node of observed) {
        const width = node.querySelector('[role="toolbar"]') ? 326 : node.textContent?.includes('Verb') ? 980 : 120 + 9 * 46;
        Object.defineProperties(node, { offsetWidth: { configurable: true, value: width }, offsetHeight: { configurable: true, value: 44 } });
      }
      await act(async () => { resized([...observed].map(target => ({ target }))); vi.runOnlyPendingTimers(); });
      const result = placement.mock.lastCall?.[0];
      expect(result?.inline.map((action: HappierSelectionActionBarAction) => action.id)).toEqual(verbs.map(verb => verb.id));
      expect(result?.overflow).toHaveLength(0);
      expect(Number.parseFloat(getComputedStyle(buttonNamed(mounted.container, 'Verb 7')!).width)).toBeGreaterThanOrEqual(44);
      placement.mockClear();
      await mounted.render(scene());
      expect(placement).not.toHaveBeenCalled();
    } finally { mounted.unmount(); vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it('stacks a spanning bar only while one line cannot hold its name and verbs whole', async () => {
    // Browser layout is the boundary: real RNW delivers these measured boxes to the bar.
    vi.stubGlobal('ResizeObserver', MeasuredBoxes);
    const mounted = mountThroughReactNativeWeb(<HappierSelectionActionBar visible stacked="if-needed" label="The second paragraph" testID="bar"
      actions={actions(() => {})} colors={COLORS} host={host} reducedMotion />);
    const measure = async (available: number) => {
      for (const node of observed) Object.defineProperties(node, {
        offsetWidth: { configurable: true, value: node.querySelector('[role="toolbar"]') ? available : 400 }, offsetHeight: { configurable: true, value: 44 } });
      await act(async () => { resized([...observed].map(target => ({ target }))); await new Promise(resolve => setTimeout(resolve, 0)); });
      const bar = mounted.container.querySelector<HTMLElement>('[data-testid="bar"]')!;
      const verbs = bar.querySelector('[data-testid="bar:verbs"]')!;
      return getComputedStyle(verbs.parentElement!).flexDirection;
    };
    try {
      expect(await measure(420)).toBe('row');
      expect(await measure(370)).toBe('column');
      expect(await measure(420)).toBe('row');
    } finally { mounted.unmount(); vi.unstubAllGlobals(); }
  });

  it('keeps a small companion verb wordless beside the words of the others, and still says its name', async () => {
    const onPress = vi.fn();
    const mounted = await mountThroughReactNativeWeb(<HappierSelectionActionBar visible label="Prices, B4 to B9" colors={COLORS} reducedMotion host={host}
      testID="bar" actions={actions(onPress).map((action) => (action.id === 'copy' ? { ...action, presentation: 'glyph' as const } : action))} />);
    try {
      const bar = mounted.container.querySelector<HTMLElement>('[data-testid="bar"]')!;
      expect(bar.textContent).toContain('Send to session');
      expect(bar.textContent).not.toContain('Copy');
      await click(buttonNamed(bar, 'Copy'));
      expect(onPress).toHaveBeenCalledWith('copy');
    } finally {
      await mounted.unmount();
    }
  });

  it('gives up the words of its verbs before it cuts the status off', async () => {
    // Browser layout is the boundary: every text is 90 wide here, so the status alone decides whether the words fit.
    vi.stubGlobal('ResizeObserver', MeasuredBoxes);
    const mounted = mountThroughReactNativeWeb(<HappierSelectionActionBar visible count={1} label="1 selected" status="Nothing to read"
      actions={[{ id: 'read', label: 'Mark read', renderIcon: glyph('read'), onPress: () => {} }]} colors={COLORS} host={host} reducedMotion />);
    try {
      for (const node of observed) {
        const texts = ['1 selected', 'Nothing to read', 'Mark read'].filter(text => node.textContent?.includes(text)).length;
        Object.defineProperties(node, { offsetHeight: { configurable: true, value: 44 },
          offsetWidth: { configurable: true, value: node.querySelector('[role="toolbar"]') ? 250 : 60 + texts * 90 } });
      }
      await act(async () => { resized([...observed].map(target => ({ target }))); await new Promise(resolve => setTimeout(resolve, 0)); });
      const bar = mounted.container.querySelector('[role="toolbar"]')!;
      expect(bar.textContent).toContain('Nothing to read');
      expect(bar.textContent).not.toContain('Mark read');
      expect(buttonNamed(mounted.container, 'Mark read')?.getAttribute('aria-label')).toBe('Mark read');
    } finally { mounted.unmount(); vi.unstubAllGlobals(); }
  });

  it('keeps the words of the main verb where the others give theirs up', async () => {
    // Browser layout is the boundary: the words of every verb don't fit, one verb's words do.
    vi.stubGlobal('ResizeObserver', MeasuredBoxes);
    const mounted = mountThroughReactNativeWeb(<HappierSelectionActionBar visible count={2} label="2 selected"
      actions={[{ id: 'copy', label: 'Copy', renderIcon: glyph('copy'), onPress: () => {} },
        { id: 'task', label: 'Make a task', presentation: 'label', emphasis: 'primary', renderIcon: glyph('task'), onPress: () => {} }]}
      colors={COLORS} host={host} reducedMotion />);
    try {
      for (const node of observed) {
        const texts = ['2 selected', 'Copy', 'Make a task'].filter(text => node.textContent?.includes(text)).length;
        Object.defineProperties(node, { offsetHeight: { configurable: true, value: 44 },
          offsetWidth: { configurable: true, value: node.querySelector('[role="toolbar"]') ? 250 : 60 + texts * 90 } });
      }
      await act(async () => { resized([...observed].map(target => ({ target }))); await new Promise(resolve => setTimeout(resolve, 0)); });
      const bar = mounted.container.querySelector('[role="toolbar"]')!;
      expect(bar.textContent).toContain('Make a task');
      expect(bar.textContent).not.toContain('Copy');
      expect(buttonNamed(mounted.container, 'Make a task')!.querySelector('[data-glyph]')).toBeNull();
      expect(buttonNamed(mounted.container, 'Copy')!.querySelector('[data-glyph]')).not.toBeNull();
    } finally { mounted.unmount(); vi.unstubAllGlobals(); }
  });

  it('offers one verb tab stop and moves focus with arrows without executing a verb', async () => {
    const ran = vi.fn();
    const mounted = mountThroughReactNativeWeb(<HappierSelectionActionBar visible count={2} label="2 selected"
      actions={actions(ran)} colors={COLORS} host={host} reducedMotion />);
    try {
      const copy = buttonNamed(mounted.container, 'Copy')!;
      const send = buttonNamed(mounted.container, 'Send to session')!;
      const ask = buttonNamed(mounted.container, 'Ask Agent')!;
      expect([copy, send, ask].map(node => node.tabIndex)).toEqual([0, -1, -1]);
      await act(async () => {
        copy.focus();
        copy.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(send);
      expect([copy, send, ask].map(node => node.tabIndex)).toEqual([-1, 0, -1]);
      await act(async () => { send.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })); });
      expect(document.activeElement).toBe(ask);
      expect(ran).not.toHaveBeenCalled();
    } finally { mounted.unmount(); }
  });

  it('activates a phone-width inline decision exactly once for a Space press', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' || query === '(hover: none)' }));
    const decide = vi.fn();
    const mounted = mountThroughReactNativeWeb(<div style={{ width: 390 }}>
      <HappierSelectionActionBar visible label="Review decision" colors={COLORS} host={host} reducedMotion
        actions={[
          { id: 'keep', label: 'Keep', selected: false, renderIcon: glyph('keep'), onPress: () => decide('keep') },
          { id: 'drop', label: 'Drop', selected: true, renderIcon: glyph('drop'), onPress: () => decide('drop') },
        ]} />
    </div>);
    try {
      const radio = mounted.container.querySelector<HTMLElement>('[role="radio"][aria-label="Keep"]')!;
      await act(async () => {
        radio.focus();
        for (const type of ['keydown', 'keyup']) {
          radio.dispatchEvent(new KeyboardEvent(type, { key: ' ', bubbles: true, cancelable: true }));
        }
      });
      expect(decide.mock.calls).toEqual([['keep']]);
    } finally { mounted.unmount(); vi.unstubAllGlobals(); }
  });

  it('keeps the keyboard focus ring rounded and inside each bar control', async () => {
    const mounted = mountThroughReactNativeWeb(<HappierSelectionActionBar visible count={2} label="2 selected"
      selectAll={{ label: 'Select all', onPress: () => {} }}
      actions={[...actions(() => {}), { id: 'rare', label: 'Rare', renderIcon: glyph('rare'), placement: 'menu', onPress: () => {} }]}
      moreLabel="More actions" dismiss={{ label: 'Clear selection', onPress: () => {} }} colors={COLORS} host={host} reducedMotion />);
    try {
      for (const name of ['2 selected', 'Copy', 'More actions', 'Clear selection']) {
        const control = buttonNamed(mounted.container, name)!;
        await act(async () => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
          control.focus();
        });
        const style = getComputedStyle(control);
        expect(style.outlineStyle).toBe('solid');
        expect(Number.parseFloat(style.borderTopLeftRadius)).toBeGreaterThan(0);
        expect(Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth)).toBeLessThanOrEqual(0);
      }
    } finally { mounted.unmount(); }
  });

  it('opens each held verb menu after closing the previous one without executing a verb', async () => {
    vi.useFakeTimers();
    const pressed: string[] = [];
    function Scene() {
      const [held, setHeld] = React.useState<string | null>(null);
      return <><HappierSelectionActionBar visible label="2 selected" colors={COLORS} host={host} reducedMotion
        actions={['Compose', 'Remove'].map(id => ({ id, label: id, renderIcon: glyph(id), onPress: () => pressed.push(id), onLongPress: () => setHeld(id) }))} />
        {held && <button autoFocus data-testid="close-held" onClick={() => setHeld(null)}>{held} menu</button>}</>;
    }
    const mounted = mountThroughReactNativeWeb(<Scene />);
    const touch = (node: HTMLElement, type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const point = { identifier: 1, target: node, pageX: 10, pageY: 10, clientX: 10, clientY: 10 };
      Object.assign(event, { touches: type === 'touchend' ? [] : [point], changedTouches: [point] });
      node.dispatchEvent(event);
    };
    try {
      for (const name of ['Compose', 'Remove']) {
        const verb = buttonNamed(mounted.container, name)!;
        await act(async () => { verb.focus(); touch(verb, 'touchstart'); vi.advanceTimersByTime(600); });
        // The held menu takes focus. RNW terminates the blurred responder and
        // admits the browser's compatibility mouse events as a fresh press.
        await act(async () => {
          touch(verb, 'touchend');
          verb.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
          verb.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
          verb.click();
        });
        expect(mounted.container.querySelector('[data-testid="close-held"]')?.textContent).toBe(`${name} menu`);
        expect(pressed).toEqual([]);
        await click(mounted.container.querySelector<HTMLElement>('[data-testid="close-held"]')!);
      }
    } finally { mounted.unmount(); vi.useRealTimers(); }
  });

  it('opens a context menu without activating the verb on the following click', async () => {
    const onPress = vi.fn();
    const onLongPress = vi.fn();
    const mounted = mountThroughReactNativeWeb(<HappierSelectionActionBar visible label="2 selected" colors={COLORS} host={host} reducedMotion
      actions={[{ id: 'remove', label: 'Remove', renderIcon: glyph('remove'), onPress, onLongPress }]} />);
    try {
      const verb = buttonNamed(mounted.container, 'Remove')!;
      await act(async () => verb.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
      expect(onLongPress).toHaveBeenCalledOnce();
      await click(verb);
      expect(onPress).not.toHaveBeenCalled();
      // A new keyboard activation is a new gesture, rather than the context click.
      await act(async () => {
        verb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        verb.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
      });
      await click(verb);
      expect(onPress).toHaveBeenCalledOnce();
      await act(async () => {
        verb.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
        verb.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        verb.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        verb.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
        verb.click();
      });
      expect(onPress).toHaveBeenCalledTimes(2);
    } finally { mounted.unmount(); }
  });

  it('keeps the full touch target inside the scrolling viewport', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' || query === '(hover: none)' }));
    const context = createSurfaceContext();
    const mounted = mountThroughReactNativeWeb(<PluginUiProvider context={context} hostApi={createHostApiStub(context)}>
      <HappierSelectionActionBar visible label="2 selected" actions={actions(() => {})} dismiss={{ label: 'Clear selection', onPress: () => {} }} colors={COLORS} host={host} reducedMotion testID="bar" />
    </PluginUiProvider>);
    try {
      const action = buttonNamed(mounted.container, 'Ask Agent')!;
      const reach = readHitAreaReach(action);
      expect(Number.parseFloat(getComputedStyle(action).height) + (reach?.top ?? 0) + (reach?.bottom ?? 0)).toBeGreaterThanOrEqual(44);
      expect(Number.parseFloat(getComputedStyle(action).height)).toBeGreaterThanOrEqual(44);
      expect(action.querySelector('[data-glyph]')?.getAttribute('data-size')).toBe('22');
      expect(Number.parseFloat(getComputedStyle(action).borderTopLeftRadius)).toBe(22);
    } finally {
      mounted.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the overflow and dismiss touch targets finger-sized without overlapping', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' || query === '(hover: none)' }));
    const context = createSurfaceContext();
    const mounted = mountThroughReactNativeWeb(<PluginUiProvider context={context} hostApi={createHostApiStub(context)}>
      <HappierSelectionActionBar visible label="2 selected" moreLabel="More actions"
        actions={[{ id: 'copy', label: 'Copy', renderIcon: glyph('copy'), onPress: () => {} }, { id: 'rare', label: 'Rare', renderIcon: glyph('rare'), placement: 'menu', onPress: () => {} }]}
        dismiss={{ label: 'Clear selection', onPress: () => {} }} colors={COLORS} host={host} reducedMotion testID="bar" />
    </PluginUiProvider>);
    try {
      const moreControl = buttonNamed(mounted.container, 'More actions')!;
      const dismissControl = buttonNamed(mounted.container, 'Clear selection')!;
      const more = readHitAreaReach(moreControl);
      const dismiss = readHitAreaReach(dismissControl);
      for (const control of [moreControl, dismissControl]) expect(Number.parseFloat(getComputedStyle(control).minWidth)).toBeGreaterThanOrEqual(44);
      expect((more?.right ?? 0) + (dismiss?.left ?? 0)).toBeLessThanOrEqual(2);
    } finally {
      mounted.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('finishes its floating rail once without replacing its inverted fill, selection identity or actions when Flat changes', async () => {
    const context = createSurfaceContext();
    const gradient = { colors: ['rgba(0,0,0,0)', 'rgba(0,0,0,0.024)'] as const };
    const pressed: string[] = [];
    const scene = (soft: boolean) => {
      const projected = { ...context, theme: { ...context.theme, surfaceFinish: { floating: soft ? gradient : null } } };
      return <PluginUiProvider context={projected} hostApi={createHostApiStub(projected)}>
        <HappierMaterialSurface materialRole="floating" gradient={gradient}>
        <HappierSelectionActionBar visible label="2 selected" actions={actions(id => pressed.push(id))} dismiss={{ label: 'Clear selection', onPress: () => {} }} colors={COLORS} host={host} reducedMotion testID="bar" />
        </HappierMaterialSurface>
      </PluginUiProvider>;
    };
    const mounted = mountThroughReactNativeWeb(scene(true));
    const paints = () => [...mounted.container.querySelectorAll<HTMLElement>('[data-testid="bar"], [data-testid="bar"] *')]
      .filter(node => getComputedStyle(node).backgroundImage.includes('linear-gradient'));
    expect(paints()).toHaveLength(1);
    // The host writes each material group's opacity on the document root (apps/ui glassDocumentPresentation). The
    // inverted fill takes it through the material owner's un-nested floating paint: its alpha follows the token.
    const root = document.documentElement;
    const fillAlpha = () => {
      const fill = getComputedStyle(paints()[0]!).backgroundColor;
      const probe = mounted.container.appendChild(document.createElement('div'));
      probe.style.backgroundColor = happierMaterialBackgroundColor(COLORS.background, 'floating', true);
      try { expect(fill).toBe(getComputedStyle(probe).backgroundColor); } finally { probe.remove(); }
      const alpha = /\/\s*([\d.]+)\)$/u.exec(fill)?.[1];
      return alpha === undefined ? 1 : Number(alpha);
    };
    try {
      for (const opacity of [0.72, 0.4]) {
        root.style.setProperty('--happier-glass-floating-opacity', `${opacity * 100}%`);
        expect(fillAlpha()).toBeCloseTo(opacity, 3);
      }
    } finally { root.style.removeProperty('--happier-glass-floating-opacity'); }
    const action = buttonNamed(mounted.container, 'Ask Agent');
    await mounted.render(scene(false));
    expect(paints()).toHaveLength(0);
    expect(buttonNamed(mounted.container, 'Ask Agent')).toBe(action);
    await click(action);
    expect(pressed).toEqual(['ask']);
    expect(mounted.container.textContent).toContain('2 selected');
    mounted.unmount();
  });
  it('says how many are selected, offers the actions in order, and clears with one ✕ named by its label', async () => {
    const pressed: string[] = [];
    let dismissed = 0;
    const mounted = mountThroughReactNativeWeb(
      <HappierSelectionActionBar
        visible
        label="2 selected"
        actions={actions((id) => pressed.push(id))}
        dismiss={{ label: 'Clear selection', onPress: () => { dismissed += 1; } }}
        colors={COLORS}
        host={host}
        reducedMotion
        testID="bar"
      />,
    );

    const bar = mounted.container.querySelector('[role="toolbar"]');
    expect(bar?.textContent).toContain('2 selected');
    const text = bar?.textContent ?? '';
    expect(text.indexOf('Copy')).toBeLessThan(text.indexOf('Send to session'));
    expect(text.indexOf('Send to session')).toBeLessThan(text.indexOf('Ask Agent'));

    await click(buttonNamed(mounted.container, 'Ask Agent'));
    expect(pressed).toEqual(['ask']);

    const dismiss = buttonNamed(mounted.container, 'Clear selection');
    // The default dismiss is the ✕ glyph; its name is spoken, never printed beside it.
    expect(dismiss?.textContent).toBe('✕');
    await click(dismiss);
    expect(dismissed).toBe(1);
    mounted.unmount();
  });

  it('prints a dismiss that stops live work, so the one control says what it does', async () => {
    const mounted = mountThroughReactNativeWeb(
      <HappierSelectionActionBar
        visible
        label="Archiving 2 of 5"
        actions={[]}
        dismiss={{ label: 'Stop', presentation: 'label', onPress: vi.fn() }}
        colors={COLORS}
        host={host}
        reducedMotion
      />,
    );
    const buttons = Array.from(mounted.container.querySelectorAll<HTMLElement>('[role="button"]'));
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toBe('Stop');
    mounted.unmount();
  });

  it('keeps nothing on screen when never shown, and leaves at once under reduced motion', async () => {
    const mounted = mountThroughReactNativeWeb(
      <HappierSelectionActionBar visible={false} label="1 selected" actions={[]} dismiss={{ label: 'Clear selection', onPress: vi.fn() }} colors={COLORS} host={host} reducedMotion />,
    );
    expect(mounted.container.querySelector('[role="toolbar"]')).toBeNull();
    await mounted.render(
      <HappierSelectionActionBar visible label="1 selected" actions={[]} dismiss={{ label: 'Clear selection', onPress: vi.fn() }} colors={COLORS} host={host} reducedMotion />,
    );
    expect(mounted.container.querySelector('[role="toolbar"]')).not.toBeNull();
    await mounted.render(
      <HappierSelectionActionBar visible={false} label="1 selected" actions={[]} dismiss={{ label: 'Clear selection', onPress: vi.fn() }} colors={COLORS} host={host} reducedMotion />,
    );
    expect(mounted.container.querySelector('[role="toolbar"]')).toBeNull();
    mounted.unmount();
  });

  it('keeps the last content through the exit, so a cleared bar never flashes empty while it leaves', async () => {
    const mounted = mountThroughReactNativeWeb(
      <HappierSelectionActionBar visible label="3 selected" actions={[]} dismiss={{ label: 'Clear selection', onPress: vi.fn() }} colors={COLORS} host={host} reducedMotion={false} />,
    );
    await mounted.render(
      <HappierSelectionActionBar visible={false} label="0 selected" actions={[]} dismiss={{ label: 'Clear selection', onPress: vi.fn() }} colors={COLORS} host={host} reducedMotion={false} />,
    );
    const toolbar = mounted.container.querySelector('[role="toolbar"]');
    expect(toolbar?.textContent).toContain('3 selected');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(mounted.container.querySelector('[role="toolbar"]')).toBeNull();
    mounted.unmount();
  });
});

describe('resolveHappierSelectionActionBarLayout', () => {
  it('moves the glyphs under ⋯ before it cuts the words of the main verb', () => {
    const verb = (id: string, more: Partial<HappierSelectionActionBarAction> = {}): HappierSelectionActionBarAction => ({ id, label: id, renderIcon: () => null, onPress: () => {}, ...more });
    const input = { actions: [verb('copy'), verb('ask'), verb('task', { presentation: 'label' }), verb('all', { placement: 'menu' })],
      labeledWidth: 600, canHideLabels: true, glyphSlotWidth: 46 };
    const at = (containerWidth: number, glyphWidth: number) => {
      const layout = resolveHappierSelectionActionBarLayout({ ...input, containerWidth, glyphWidth });
      return [layout.inline.map(action => action.id), layout.overflow.map(action => action.id), layout.scrolling];
    };
    expect(at(366, 360)).toEqual([['copy', 'ask', 'task'], ['all'], false]);
    expect(at(366, 400)).toEqual([['copy', 'task'], ['ask', 'all'], false]);
    expect(at(366, 440)).toEqual([['task'], ['copy', 'ask', 'all'], false]);
    // Even alone its words don't fit: they can be scrolled.
    expect(at(366, 500)).toEqual([['task'], ['copy', 'ask', 'all'], true]);
  });

  const list = actions(() => undefined);
  // One glyph action takes 36 + its 2 px gap; the count, divider and ✕ around them take the rest of the glyph width.
  const nine = Array.from({ length: 9 }, (_, index) => ({ id: `verb-${index}`, label: `Verb ${index}`, renderIcon: glyph(`verb-${index}`),
    ...(index === 7 ? { emphasis: 'primary' as const } : {}), onPress: () => undefined }));

  it('keeps six pinned verbs inline and scrollable at 390; only unpinned verbs stay in More (owner 11-30)', () => {
    const pinned = nine.slice(0, 6);
    const rare = { ...nine[6]!, placement: 'menu' as const };
    const layout = resolveHappierSelectionActionBarLayout({ actions: [...pinned, rare], containerWidth: 390,
      labeledWidth: 900, glyphWidth: 160 + 6 * 46, canHideLabels: true, glyphSlotWidth: 46 });
    expect(layout.inline).toEqual(pinned);
    expect(layout.overflow).toEqual([rare]);
    expect(layout).toMatchObject({ labels: 'hidden', scrolling: true });
  });

  it('shows every action with its label when the labeled bar fits its column', () => {
    const layout = resolveHappierSelectionActionBarLayout({ actions: list, containerWidth: 900, labeledWidth: 520, glyphWidth: 200, canHideLabels: true });
    expect(layout).toMatchObject({ labels: 'shown', scrolling: false });
    expect(layout.inline.map((action) => action.id)).toEqual(['copy', 'send', 'ask']);
    expect(layout.overflow).toEqual([]);
  });

  it('drops every label at once, never some, when only the glyphs fit', () => {
    const layout = resolveHappierSelectionActionBarLayout({ actions: list, containerWidth: 360, labeledWidth: 520, glyphWidth: 200, canHideLabels: true });
    expect(layout).toMatchObject({ labels: 'hidden', scrolling: false });
    expect(layout.inline.map((action) => action.id)).toEqual(['copy', 'send', 'ask']);
  });

  it('treats a bar that fills its column as not fitting, because the bar never grows past it', () => {
    expect(resolveHappierSelectionActionBarLayout({ actions: list, containerWidth: 520, labeledWidth: 520, glyphWidth: 200, canHideLabels: true }).labels).toBe('hidden');
  });

  it('scrolls every pinned glyph when glyphs do not fit (owner 11-30)', () => {
    // 9 glyphs need 9 × 38 = 342 beyond a 120 px frame; a 350 phone bar holds the frame, the ⋯ and five glyphs.
    const layout = resolveHappierSelectionActionBarLayout({ actions: nine, containerWidth: 350, labeledWidth: 980, glyphWidth: 120 + 9 * 38, canHideLabels: true });
    expect(layout).toMatchObject({ labels: 'hidden', scrolling: true });
    expect(layout.inline).toEqual(nine);
    expect(layout.overflow).toEqual([]);
  });

  it('keeps a rare action behind ⋯ in every mode, and leaves the frequent ones in view', () => {
    const withRare = [...list, { id: 'side-run', label: 'Ask in a side run', renderIcon: glyph('side'), placement: 'menu', onPress: () => undefined } as const];
    const wide = resolveHappierSelectionActionBarLayout({ actions: withRare, containerWidth: 900, labeledWidth: 560, glyphWidth: 240, canHideLabels: true });
    expect(wide.inline.map((action) => action.id)).toEqual(['copy', 'send', 'ask']);
    expect(wide.overflow.map((action) => action.id)).toEqual(['side-run']);
    const glyphs = resolveHappierSelectionActionBarLayout({ actions: withRare, containerWidth: 300, labeledWidth: 560, glyphWidth: 240, canHideLabels: true });
    expect(glyphs).toMatchObject({ labels: 'hidden', scrolling: false });
    expect(glyphs.overflow.map((action) => action.id)).toEqual(['side-run']);
  });

  it('keeps every label on a bar whose words are its state (confirm, progress, a choice), scrolling the verbs instead (owner 11-30)', () => {
    const layout = resolveHappierSelectionActionBarLayout({ actions: list, containerWidth: 300, labeledWidth: 520, glyphWidth: 200, canHideLabels: false });
    expect(layout).toMatchObject({ labels: 'shown', scrolling: true });
    expect(layout.inline).toEqual(list);
    expect(layout.overflow).toEqual([]);
  });

  it('moves an answer that does not fit whole into ⋯ when asked, and keeps the chosen one on the bar', () => {
    const rare = { id: 'task', label: 'Create task', renderIcon: glyph('task'), placement: 'menu', onPress: () => undefined } as const;
    const fold = (chosen?: string) => resolveHappierSelectionActionBarLayout({
      actions: [...list.map(action => ({ ...action, selected: action.id === chosen })), rare],
      containerWidth: 358, labeledWidth: 404, glyphWidth: 200, canHideLabels: false, glyphSlotWidth: 46, overflowBehavior: 'more',
      labeledVerbWidths: new Map([['copy', 126], ['send', 88], ['ask', 126]]),
    });
    const ids = (actions: readonly { id: string }[]) => actions.map(action => action.id);
    expect(fold()).toMatchObject({ labels: 'shown', scrolling: false });
    expect(ids(fold().inline)).toEqual(['copy', 'send']);
    expect(ids(fold().overflow)).toEqual(['ask', 'task']);
    expect(ids(fold('ask').inline)).toEqual(['copy', 'ask']);
    expect(ids(fold('ask').overflow)).toEqual(['send', 'task']);
  });

  it('shows labels and folds nothing before the widths are known', () => {
    expect(resolveHappierSelectionActionBarLayout({ actions: list, containerWidth: 0, labeledWidth: 0, glyphWidth: 0, canHideLabels: true }))
      .toMatchObject({ labels: 'shown', scrolling: false });
  });
});

describe('HappierSelectionActionBar count chip', () => {
  it('announces whether the count and More menus are open', async () => {
    const menuHost: HappierSelectionActionBarHost = {
      ...host,
      OverflowMenu: function TestMenu({ renderTrigger }) {
        const [open, setOpen] = React.useState(false);
        return renderTrigger(() => setOpen(previous => !previous), open);
      },
    };
    const mounted = mountThroughReactNativeWeb(
      <HappierSelectionActionBar visible label="2 selected" count={2} colors={COLORS} host={menuHost} reducedMotion
        selectAll={{ label: 'Select all', onPress: () => {} }} moreLabel="More"
        actions={[{ id: 'archive', label: 'Archive', placement: 'menu', onPress: () => {} }]} />,
    );
    try {
      for (const name of ['2 selected', 'More']) {
        const trigger = buttonNamed(mounted.container, name);
        expect(trigger?.getAttribute('aria-expanded')).toBe('false');
        await click(trigger);
        expect(trigger?.getAttribute('aria-expanded')).toBe('true');
        await click(trigger);
        expect(trigger?.getAttribute('aria-expanded')).toBe('false');
      }
    } finally {
      mounted.unmount();
    }
  });

  it('opens Select all from the count, and keeps ✕ the last control', async () => {
    let selectedAll = 0;
    const mounted = mountThroughReactNativeWeb(
      <HappierSelectionActionBar visible label="2 selected" count={2} selectAll={{ label: 'Select all', onPress: () => { selectedAll += 1; } }}
        actions={actions(() => {})} dismiss={{ label: 'Clear selection', onPress: () => {} }} colors={COLORS} host={host} reducedMotion testID="bar" />,
    );
    try {
      const buttons = Array.from(mounted.container.querySelectorAll<HTMLElement>('[role="button"]'));
      expect(buttons[0]?.getAttribute('aria-haspopup')).toBe('menu');
      expect(buttons[0]?.textContent).toContain('2 selected');
      expect(buttons.at(-1)?.getAttribute('aria-label')).toBe('Clear selection');
      await click(Array.from(mounted.container.querySelectorAll<HTMLElement>('button')).find((button) => button.textContent === 'Select all'));
      expect(selectedAll).toBe(1);
    } finally {
      mounted.unmount();
    }
  });

  it('uses the surface locale for the compact count', () => {
    const context = createSurfaceContext({ locale: 'de-DE' });
    const mounted = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <HappierSelectionActionBar visible label="1.234 ausgewählt" count={1234} actions={actions(() => {})}
          dismiss={{ label: 'Clear selection', onPress: () => {} }} colors={COLORS} host={host} reducedMotion />
      </PluginUiProvider>,
    );
    try {
      const measuredLabels = Array.from(mounted.container.querySelectorAll('span'), (node) => node.textContent);
      expect(measuredLabels).toContain('1.234');
    } finally {
      mounted.unmount();
    }
  });

  it('prints the count as plain text when the consumer offers no Select all', () => {
    const mounted = mountThroughReactNativeWeb(
      <HappierSelectionActionBar visible label="2 selected" count={2} actions={actions(() => {})}
        dismiss={{ label: 'Clear selection', onPress: () => {} }} colors={COLORS} host={host} reducedMotion />,
    );
    try {
      const buttons = Array.from(mounted.container.querySelectorAll<HTMLElement>('[role="button"]'));
      expect(buttons.some((button) => button.getAttribute('aria-haspopup') === 'menu')).toBe(false);
      expect(mounted.container.querySelector('[role="toolbar"]')?.textContent).toContain('2 selected');
    } finally {
      mounted.unmount();
    }
  });

  it('names a plain-text count by its label, as the Select all chip is, so a glyph-mode "2" still says what it counts', () => {
    const mounted = mountThroughReactNativeWeb(
      <HappierSelectionActionBar visible label="2 messages selected" count={2} labelTestID="count" actions={actions(() => {})}
        dismiss={{ label: 'Clear selection', onPress: () => {} }} colors={COLORS} host={host} reducedMotion />,
    );
    try {
      expect(mounted.container.querySelector('[data-testid="count"]')?.getAttribute('aria-label')).toBe('2 messages selected');
    } finally {
      mounted.unmount();
    }
  });
});

describe('HappierSelectionActionBar held verb', () => {
  // The verb's placement menu (Keep in bar / Move to ⋯ / Customize bar…) opens from a held finger or a right-click.
  it('hands a right-click on a verb to its onLongPress, and leaves the browser menu closed', async () => {
    const held: string[] = [];
    const mounted = mountThroughReactNativeWeb(
      <HappierSelectionActionBar visible label="2 selected" count={2}
        actions={actions(() => {}).map((action) => ({ ...action, onLongPress: () => held.push(action.id) }))}
        dismiss={{ label: 'Clear selection', onPress: () => {} }} colors={COLORS} host={host} reducedMotion />,
    );
    try {
      const copy = buttonNamed(mounted.container, 'Copy')!;
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
      await act(async () => { copy.dispatchEvent(event); });
      expect(held).toEqual(['copy']);
      expect(event.defaultPrevented).toBe(true);
    } finally {
      mounted.unmount();
    }
  });

  // The placement menu opens at the verb that was held, not at the middle of the bar.
  it('hands the held verb its own anchor: a node around that verb alone', async () => {
    const anchors: unknown[] = [];
    const mounted = mountThroughReactNativeWeb(
      <HappierSelectionActionBar visible label="2 selected" count={2}
        actions={actions(() => {}).map((action) => ({ ...action, onLongPress: (anchor: Readonly<{ current: unknown }>) => anchors.push(anchor.current) }))}
        dismiss={{ label: 'Clear selection', onPress: () => {} }} colors={COLORS} host={host} reducedMotion />,
    );
    try {
      const send = buttonNamed(mounted.container, 'Send to session')!;
      await act(async () => { send.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })); });
      const anchor = anchors[0] as HTMLElement;
      expect(anchor).toBeInstanceOf(HTMLElement);
      expect(anchor.contains(send)).toBe(true);
      expect(anchor.contains(buttonNamed(mounted.container, 'Copy')!)).toBe(false);
    } finally {
      mounted.unmount();
    }
  });
});

describe('HappierSelectionActionBar overflow rows', () => {
  // A folded verb keeps its glyph and keys under ⋯; the bar's own setting row is set apart from the verbs.
  it('hands each ⋯ row its action\'s glyph, shortcut and whether a rule sets it apart', () => {
    let items: readonly Parameters<HappierSelectionActionBarHost['OverflowMenu']>[0]['items'][number][] = [];
    const recording: HappierSelectionActionBarHost = { ...host, OverflowMenu: (props) => { items = props.items; return <>{props.renderTrigger(() => undefined)}</>; } };
    const copyIcon = glyph('copy');
    const mounted = mountThroughReactNativeWeb(
      <HappierSelectionActionBar visible label="2 selected" count={2} moreLabel="More actions"
        actions={[
          { id: 'copy', label: 'Copy', renderIcon: copyIcon, shortcutCommandId: 'transcript.copy', placement: 'menu', onPress: () => {} },
          { id: 'customize', label: 'Customize bar…', renderIcon: glyph('sliders'), placement: 'menu', separated: true, onPress: () => {} },
        ]}
        dismiss={{ label: 'Clear selection', onPress: () => {} }} colors={COLORS} host={recording} reducedMotion />,
    );
    try {
      expect(items.map((item) => [item.id, item.shortcutCommandId, item.separated === true, typeof item.renderIcon])).toEqual([
        ['copy', 'transcript.copy', false, 'function'],
        ['customize', undefined, true, 'function'],
      ]);
      expect(items[0]!.renderIcon).toBe(copyIcon);
    } finally {
      mounted.unmount();
    }
  });
});
