import { act, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { ItemGroup, SelectionTiles, Text, type SelectionTilesOption } from './index.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { HappierSelectionTiles } from '../presentation/form/SelectionTiles.js';
import { HappierPageSheet } from '../presentation/layout/PageSection.js';
import { hitAreaClippingAncestors, readHitAreaReach } from '../presentation/interaction/hitArea.testSupport.js';
import { HAPPIER_TYPE_SCALE, resolveHappierTypeScale, type HappierTypeRole } from '../presentation/text/typeScale.js';
import { PluginUiScrollActivityProvider, type PluginUiScrollActivityTracker } from '../presentationHost/scrollActivity.js';
import { HappierUiPaletteProvider } from '../environment/context.js';
import { resolveHappierUiPalette } from '../environment/hostedRealmPalette.js';
import { HAPPIER_RADIO_MARK_METRICS } from '../presentation/form/RadioMark.js';
import { HAPPIER_MOTION_V1 } from '../presentation/interaction/motion.js';

const ACTION_OPTIONS = [
  { id: 'phone', title: 'Add your phone', subtitle: 'Show a QR code', testID: 'action:phone' },
  { id: 'home', title: 'Add another Home', subtitle: 'Scan a QR code', testID: 'action:home' },
  { id: 'scan', title: 'Scan QR', disabled: true, testID: 'action:scan' },
] as const;
const TILE_COLORS = {
  tileBackground: 'white', tileBorder: 'gray', selection: 'black', glyph: 'black', ring: 'black',
  previewBackground: 'white', actionBackground: 'white', actionBorderHovered: 'black',
};
const SHEET_COLORS = { sheet: 'white', sheetBorder: 'gray', rowDivider: 'gray', groupDivider: 'gray' };

/**
 * The row hairlines a page sheet draws between its rows: decoration hidden from assistive technology since C77
 * (23239f43e5a), never a `separator` a row may own. Read by their drawn shape, an empty hidden one-pixel rule.
 */
function rowRules(container: HTMLElement): HTMLElement[] {
  expect(container.querySelector('[role="separator"]')).toBeNull();
  return [...container.querySelectorAll<HTMLElement>('[aria-hidden="true"]:empty')].filter((node) => getComputedStyle(node).height === '1px');
}

function measureTiles(container: HTMLElement, width: number) {
  // jsdom has no ResizeObserver. Deliver real RNW layout events to the tile's
  // measured ancestors, rather than an unrelated section header's first callback.
  const tile = container.querySelector<HTMLElement>('[data-testid="action:phone"]');
  expect(tile).not.toBeNull();
  for (let node = tile?.parentElement; node && node !== container; node = node.parentElement) {
    const handler = Reflect.get(node, '__reactLayoutHandler');
    if (typeof handler === 'function') {
      act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 240 } } }));
    }
  }
}

function mountTiles(element: React.ReactElement, context = createSurfaceContext()) {
  return mountThroughReactNativeWeb(
    <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      {element}
    </PluginUiProvider>,
  );
}

const DENSITY_OPTIONS: readonly SelectionTilesOption<'comfortable' | 'compact' | 'dense' | 'cozy'>[] = [
  { id: 'comfortable', title: 'Comfortable', subtitle: 'More room' },
  { id: 'compact', title: 'Compact' },
  { id: 'dense', title: 'Dense', disabled: true },
  { id: 'cozy', title: 'Cozy' },
];

function ControlledSingle(props: Readonly<{ variant?: 'card' | 'visual'; onChange?: (next: string | null) => void }>) {
  const [value, setValue] = useState<'comfortable' | 'compact' | 'dense' | 'cozy' | null>('compact');
  return (
    <SelectionTiles
      variant={props.variant}
      accessibilityLabel="Row density"
      options={DENSITY_OPTIONS}
      value={value}
      onChange={(next) => {
        props.onChange?.(next);
        setValue(next);
      }}
      testID="density"
    />
  );
}

function radios(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[role="radio"]')];
}

function checked(container: HTMLElement, role: 'radio' | 'checkbox'): string[] {
  return [...container.querySelectorAll<HTMLElement>(`[role="${role}"]`)]
    .filter((tile) => tile.getAttribute('aria-checked') === 'true')
    .map((tile) => tile.textContent ?? '');
}

async function pressKey(target: HTMLElement, key: string): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
  });
}

describe('SelectionTiles', () => {
  it.each(['light', 'dark'] as const)('draws the chosen card check in the on-ink colour at control glyph size (%s)', (mode) => {
    const context = createSurfaceContext();
    const palette = { ...resolveHappierUiPalette(context.theme), switchThumb: mode === 'light' ? '#fbfbfb' : '#1b1a19' };
    const mount = mountTiles(<HappierUiPaletteProvider palette={palette}>
      <HappierSelectionTiles variant="card" accessibilityLabel="Amount" options={[{ id: 'ten', title: '$10' }]}
        value="ten" onChange={() => {}} colors={{ ...TILE_COLORS, tileBackground: '#777777' }}
        renderText={({ text }) => <span>{text}</span>}
        renderGlyph={({ glyph, size, color }) => <span data-glyph={glyph.kind} data-size={size} style={{ color }} />} />
    </HappierUiPaletteProvider>);
    try {
      const check = mount.container.querySelector<HTMLElement>('[data-glyph="check"]')!;
      expect(check).not.toBeNull();
      expect(check.style.color).toBe(mode === 'light' ? 'rgb(251, 251, 251)' : 'rgb(27, 26, 25)');
      expect(Number(check.dataset.size)).toBe(HAPPIER_RADIO_MARK_METRICS.size);
    } finally { mount.unmount(); }
  });
  it('keeps a visual tile accessory outside the choice so its operation does not select the theme', async () => {
    const onChange = vi.fn();
    const onMenu = vi.fn();
    const mount = mountTiles(<SelectionTiles variant="visual" accessibilityLabel="Theme" value="linen"
      onChange={onChange} options={[{ id: 'linen', title: 'Linen', preview: <Text>Linen preview</Text> }]}
      renderOptionAccessory={({ option, revealed }) => revealed
        ? <button aria-label={`Manage ${option.title}`} onClick={onMenu}>Manage</button> : null} />);
    try {
      const accessory = mount.container.querySelector<HTMLElement>('[aria-label="Manage Linen"]');
      expect(accessory).not.toBeNull();
      expect(accessory!.closest('[role="radio"]')).toBeNull();
      await act(async () => { accessory!.click(); });
      expect(onMenu).toHaveBeenCalledOnce();
      expect(onChange).not.toHaveBeenCalled();
    } finally { mount.unmount(); }
  });

  // QA-LIVE-3 c6: the choice inside the frame is itself hoverable, and React Native Web gives hover to the innermost
  // hoverable only, so a frame that waits for its own hover never reveals an unselected tile's operations.
  it('reveals an unselected visual tile accessory when the pointer enters over its choice', async () => {
    const mount = mountTiles(<SelectionTiles variant="visual" accessibilityLabel="Theme" value="linen" onChange={vi.fn()}
      options={[
        { id: 'linen', title: 'Linen', preview: <Text>Linen preview</Text> },
        { id: 'slate', title: 'Slate', preview: <Text>Slate preview</Text> },
      ]}
      renderOptionAccessory={({ option, revealed }) => revealed
        ? <button aria-label={`Manage ${option.title}`}>Manage</button> : null} />);
    try {
      expect(mount.container.querySelector('[aria-label="Manage Slate"]')).toBeNull();
      const choice = [...mount.container.querySelectorAll<HTMLElement>('[role="radio"]')]
        .find((node) => node.getAttribute('aria-checked') === 'false');
      expect(choice).toBeDefined();
      await act(async () => {
        for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter']) {
          const event = new MouseEvent(type, { bubbles: type.endsWith('over'), cancelable: true, relatedTarget: document.body });
          Object.defineProperty(event, 'pointerType', { value: 'mouse' });
          choice!.dispatchEvent(event);
        }
      });
      expect(mount.container.querySelector('[aria-label="Manage Slate"]')).not.toBeNull();
    } finally { mount.unmount(); }
  });

  it('renders theme card previews above their description and lets a leading option span the grid', () => {
    const mount = mountTiles(<SelectionTiles accessibilityLabel="Theme" value="linen" onChange={() => undefined}
      descriptionPlacement="below" maximumColumns={2} testID="themes"
      options={[
        { id: 'linen', title: 'Linen', subtitle: 'Warm paper', span: 'row', preview: <Text>Linen preview</Text> },
        { id: 'ink', title: 'Ink', subtitle: 'Deep night', preview: <Text>Ink preview</Text> },
        { id: 'mist', title: 'Mist', subtitle: 'Quiet grey', preview: <Text>Mist preview</Text> },
      ]} />);
    try {
      expect(mount.container.textContent).toContain('Linen preview');
      expect(mount.container.querySelector('[data-testid="themes:linen:description"]')?.textContent).toBe('Warm paper');
      const leading = mount.container.querySelector<HTMLElement>('[data-testid="themes:linen"]')!;
      const next = mount.container.querySelector<HTMLElement>('[data-testid="themes:ink"]')!;
      for (let node = leading.parentElement; node && node !== mount.container; node = node.parentElement) {
        const handler = Reflect.get(node, '__reactLayoutHandler');
        if (typeof handler === 'function') act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width: 600, height: 300 } } }));
      }
      expect(getComputedStyle(leading.parentElement!).width).toBe('100%');
      expect(getComputedStyle(leading).width).toBe('100%');
      expect(getComputedStyle(next).width).toBe('295px');
    } finally { mount.unmount(); }
  });

  it('draws a page-scrolled visual picker only near the page window, keeping the chosen tile', async () => {
    // A theme library scales with the person's data: its tiles window like the page Collection's (finding 4 + G13).
    const listeners = new Set<() => void>();
    let window = { top: 0, bottom: 400 };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {}, invalidateLayout() {},
      getLayoutRevision: () => 0, getWindow: () => window,
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      measureSpan: async () => ({ top: 0 }),
    };
    const prepareTile = vi.fn((index: number) => `Theme ${index}`);
    const options = Array.from({ length: 200 }, (_, index) => ({
      id: `theme-${index}`, get title() { return prepareTile(index); }, preview: <Text>{`Preview ${index}`}</Text>,
    }));
    const mount = mountTiles(<PluginUiScrollActivityProvider tracker={tracker}>
      <HappierSelectionTiles variant="visual" tileSizing="fill" scroll="page" maximumColumns={4} previewAspectRatio={1.6}
        accessibilityLabel="Light mode" value="theme-150" onChange={() => undefined} options={options}
        colors={TILE_COLORS} renderText={({ text }) => <Text>{text}</Text>} renderGlyph={() => null} />
    </PluginUiScrollActivityProvider>);
    try {
      const drawn = () => radios(mount.container).map((radio) => radio.getAttribute('aria-label'));
      await act(async () => {});
      expect(drawn().length).toBeGreaterThan(0);
      expect(drawn().length).toBeLessThan(40);
      expect(drawn()).toContain('Theme 0');
      // The chosen tile is the group's tab stop: it stays drawn wherever it is.
      expect(drawn()).toContain('Theme 150');
      const before = drawn();
      prepareTile.mockClear();
      window = { top: 44, bottom: 444 };
      await act(async () => { listeners.forEach((listener) => listener()); });
      expect(drawn()).toEqual(before);
      expect.soft(prepareTile).not.toHaveBeenCalled();

      prepareTile.mockClear();
      window = { top: 2_000, bottom: 2_400 };
      await act(async () => { listeners.forEach((listener) => listener()); });
      expect(prepareTile).toHaveBeenCalled();
      expect(drawn()).not.toContain('Theme 0');
      // Lines further down the page take the window's place; the chosen line (148–151) stays besides them.
      expect(drawn().some((name) => !['Theme 148', 'Theme 149', 'Theme 150', 'Theme 151'].includes(name ?? ''))).toBe(true);
      expect(drawn().length).toBeLessThan(40);
    } finally { mount.unmount(); }
  });

  it.each(['visual', 'card'] as const)('places 200 measured %s tiles without copying heights or probing untouched options', async (variant) => {
    let viewport = { top: 0, bottom: 1 };
    const listeners = new Set<() => void>();
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {}, invalidateLayout() {},
      getLayoutRevision: () => 0, getWindow: () => viewport,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      measureSpan: async () => ({ top: 0 }),
    };
    const open = vi.fn();
    const options = Array.from({ length: 200 }, (_, index) => ({
      id: `height-option-${index}`, title: `Theme ${index}`, preview: <Text>{`Preview ${index}`}</Text>,
      ...(index === 199 ? { action: open } : {}),
    }));
    function Themes() {
      const [value, setValue] = useState<string | null>('height-option-0');
      return <PluginUiScrollActivityProvider tracker={tracker}>
        <HappierSelectionTiles variant={variant} tileSizing="fill" scroll="page" maximumColumns={2} minimumTileWidth={230}
          descriptionPlacement="below" accessibilityLabel="Themes" testIdPrefix="height" value={value} onChange={setValue} options={options}
          colors={TILE_COLORS} renderText={({ text }) => <Text>{text}</Text>} renderGlyph={() => null} />
      </PluginUiScrollActivityProvider>;
    }
    const mount = mountTiles(<Themes />);
    const group = mount.container.querySelector<HTMLElement>('[role="radiogroup"]')!;
    const tile = (index: number) => mount.container.querySelector<HTMLElement>(`[data-testid="height:height-option-${index}"]`);
    const layout = (node: HTMLElement, width: number, height: number) => {
      const handler = Reflect.get(node, '__reactLayoutHandler');
      if (typeof handler !== 'function') throw new Error('Expected a laid-out tile or picker');
      handler({ nativeEvent: { layout: { x: 0, y: 0, width, height } } });
    };
    const measure = (node: HTMLElement, height: number) => layout(variant === 'visual' ? node : node.parentElement!, 390, height);
    const scroll = (top: number, bottom = top + 400) => act(async () => {
      viewport = { top, bottom };
      listeners.forEach(listener => listener());
    });
    const spacer = () => Number.parseFloat([...group.children].reverse().find(node =>
      node.getAttribute('aria-hidden') === 'true' && !(node.textContent ?? '').trim())?.getAttribute('style')?.match(/height: (\d+)px/)?.[1] ?? '0');
    const measured = new Set<string>();
    let measuring: string | null = null;
    let copies = 0;
    let untouched = 0;
    const rawGet = Map.prototype.get;
    const rawIterator = Map.prototype[Symbol.iterator];
    const isHeightMap = (map: Map<unknown, unknown>) => {
      const first: unknown = map.keys().next().value;
      return typeof first === 'string' && first.startsWith('height-option-') && Number(rawGet.call(map, first)) >= 120;
    };
    // Plain patches, not vi.spyOn: a mock records its own bookkeeping in Maps, so spying on
    // Map.prototype.get re-enters itself (stack overflow) and records every Map read in the process.
    Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
      if (measuring !== null && key !== measuring && typeof key === 'string' && key.startsWith('height-option-') && isHeightMap(this)) untouched++;
      return rawGet.call(this, key);
    };
    Map.prototype[Symbol.iterator] = function (this: Map<unknown, unknown>) {
      if (measuring !== null && isHeightMap(this)) copies += this.size;
      return rawIterator.call(this);
    };
    try {
      await act(async () => { layout(group, 390, 400); });
      act(() => measure(tile(0)!, 120));
      const initialSpacer = spacer();
      act(() => measure(tile(0)!, 180));
      expect(spacer() - initialSpacer).toBe(199 * 60);
      act(() => measure(tile(0)!, 120));
      expect(spacer()).toBe(initialSpacer);
      for (let offset = 0; measured.size < 200 && offset < 28_000; offset += 390) {
        await scroll(offset);
        for (const node of group.querySelectorAll<HTMLElement>('[data-testid^="height:height-option-"][role]')) {
          const key = node.dataset.testid!.split(':')[1]!;
          if (measured.has(key)) continue;
          measured.add(key);
          measuring = key;
          act(() => measure(node, 120));
          measuring = null;
        }
      }
      expect(measured.size).toBe(200);
      expect.soft(copies, 'copied tile heights on first scroll').toBe(0);
      expect.soft(untouched, 'height probes for untouched options').toBe(0);
      expect(tile(0)?.tabIndex).toBe(0);
      expect(tile(199)?.textContent).toContain('Preview 199');
      act(() => tile(199)?.click());
      expect(open).toHaveBeenCalledOnce();
      await act(async () => { tile(0)?.focus(); });
      await pressKey(tile(0)!, 'End');
      expect(document.activeElement).toBe(tile(198));
      await pressKey(tile(198)!, 'Home');
      await scroll(0, 1);
      await act(async () => { layout(group, 700, 400); });
      expect(tile(1)).not.toBeNull();
      act(() => { measure(tile(0)!, 120); measure(tile(1)!, 160); });
      const twoColumnSpacer = spacer();
      act(() => measure(tile(1)!, 100));
      expect(twoColumnSpacer - spacer()).toBe(99 * 40);
      expect(document.activeElement).toBe(tile(0));
    } finally { Map.prototype.get = rawGet; Map.prototype[Symbol.iterator] = rawIterator; mount.unmount(); }
  });

  it.each(['card', 'visual'] as const)('retains the first eligible %s tab stop before focus and away from its line', async (variant) => {
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {}, invalidateLayout() {},
      getLayoutRevision: () => 0, getWindow: () => ({ top: 3200, bottom: 3600 }),
      subscribe: () => () => {}, measureSpan: async () => ({ top: 0 }),
    };
    const options = Array.from({ length: 200 }, (_, index) => ({
      id: `r${index}`, title: `Choice ${index}`, disabled: index === 0 || index === 2,
    }));
    for (const [value, tabStop] of [[null, 'r1'], ['r2', 'r1'], ['r4', 'r4']] as const) {
      const mount = mountThroughReactNativeWeb(<PluginUiScrollActivityProvider tracker={tracker}>
        <HappierSelectionTiles variant={variant} scroll="page" maximumColumns={1} accessibilityLabel="Options"
          testIdPrefix="entry" options={options} value={value} onChange={() => {}} colors={TILE_COLORS}
          renderText={({ text }) => <span>{text}</span>} renderGlyph={() => null} />
      </PluginUiScrollActivityProvider>);
      try {
        await act(async () => {});
        expect(mount.container.querySelector('[role="radio"][tabindex="0"]')?.getAttribute('data-testid')).toBe(`entry:${tabStop}`);
      } finally { mount.unmount(); }
    }
  });

  it.each(['card', 'visual'] as const)('does no untouched %s option work on focus or blur', async (variant) => {
    const listeners = new Set<() => void>();
    let window = { top: 0, bottom: 400 };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {}, invalidateLayout() {},
      getLayoutRevision: () => 0, getWindow: () => window,
      subscribe: callback => { listeners.add(callback); return () => { listeners.delete(callback); }; },
      measureSpan: async () => ({ top: 0 }),
    };
    let untouched = 0;
    let preparations = 0;
    const options = Array.from({ length: 200 }, (_, index) => {
      const option = { id: `r${index}`, get title() { preparations++; return `Choice ${index}`; }, action: undefined, disabled: false, subtitle: undefined };
      return index > 20 && index < 195 ? new Proxy(option, {
        get: (target, key, receiver) => {
          if (key === 'id' || key === 'action' || key === 'disabled' || key === 'subtitle') untouched += 1;
          return Reflect.get(target, key, receiver);
        },
      }) : option;
    });
    const onChoose = vi.fn();
    const mount = mountThroughReactNativeWeb(<>
      <button>Outside the choices</button>
      <PluginUiScrollActivityProvider tracker={tracker}>
        <HappierSelectionTiles variant={variant} scroll="page" maximumColumns={1} accessibilityLabel="Options"
          options={options} testIdPrefix="cost" value="r199" onChange={onChoose} colors={TILE_COLORS}
          renderText={({ text }) => <span>{text}</span>} renderGlyph={() => null} />
      </PluginUiScrollActivityProvider>
    </>);
    try {
      await act(async () => {});
      const selected = mount.container.querySelector<HTMLElement>('[data-testid="cost:r199"]')!;
      const near = mount.container.querySelector<HTMLElement>('[data-testid="cost:r1"]')!;
      const outside = mount.container.querySelector<HTMLButtonElement>('button')!;
      expect(mount.container.querySelector('[data-testid="cost:r100"]')).toBeNull();
      untouched = 0;
      preparations = 0;
      await act(async () => { near.focus(); });
      expect(document.activeElement).toBe(near);
      expect.soft(untouched, 'offscreen option reads on focus').toBe(0);
      expect.soft(preparations, 'drawn tile preparations on focus').toBe(0);
      untouched = 0;
      preparations = 0;
      await act(async () => { outside.focus(); });
      expect(document.activeElement).toBe(outside);
      expect.soft(untouched, 'offscreen option reads on departure').toBe(0);
      expect.soft(preparations, 'drawn tile preparations on departure').toBe(0);
      await act(async () => { near.focus(); });
      await act(async () => {
        window = { top: 3200, bottom: 3600 };
        listeners.forEach(listener => listener());
      });
      expect(near.isConnected).toBe(true);
      expect(document.activeElement).toBe(near);
      await act(async () => { outside.focus(); });
      expect(near.isConnected).toBe(false);
      await pressKey(selected, ' ');
      expect(onChoose).toHaveBeenLastCalledWith('r199');
    } finally { mount.unmount(); }
  });

  it.each(['card', 'visual'] as const)('moves keyboard focus to a newly drawn distant %s choice', async (variant) => {
    const pageWindow = { top: 0, bottom: 400 };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {}, invalidateLayout() {},
      getLayoutRevision: () => 0, getWindow: () => pageWindow,
      subscribe: () => () => {}, measureSpan: async () => ({ top: 0 }),
    };
    const options = Array.from({ length: 200 }, (_, index) => ({ id: `c${index}`, title: `Choice ${index}` }));
    let commitSelection: (next: string | null) => void = () => {};
    let deferSelection = false;
    let requested: string | null = null;
    function ControlledChoices() {
      const [value, setValue] = useState<string | null>('c0');
      commitSelection = setValue;
      return <PluginUiScrollActivityProvider tracker={tracker}>
        <HappierSelectionTiles variant={variant} scroll="page" maximumColumns={1} accessibilityLabel="Options"
          testIdPrefix="focus" value={value} onChange={(next) => {
            if (deferSelection) requested = next;
            else setValue(next);
          }} options={options} colors={TILE_COLORS}
          renderText={({ text }) => <span>{text}</span>} renderGlyph={() => null} />
      </PluginUiScrollActivityProvider>;
    }
    const mount = mountThroughReactNativeWeb(<ControlledChoices />);
    try {
      const group = mount.container.querySelector<HTMLElement>('[role="radiogroup"]')!;
      const layout = Reflect.get(group, '__reactLayoutHandler');
      await act(async () => { layout({ nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 400 } } }); });
      const first = mount.container.querySelector<HTMLElement>('[data-testid="focus:c0"]')!;
      expect(mount.container.querySelector('[data-testid="focus:c199"]')).toBeNull();
      await act(async () => { first.focus(); });
      await pressKey(first, 'End');
      const last = mount.container.querySelector<HTMLElement>('[data-testid="focus:c199"]')!;
      expect(last.getAttribute('aria-checked')).toBe('true');
      expect(document.activeElement).toBe(last);
      await pressKey(last, 'Home');
      expect(document.activeElement).toBe(first);
      // Theme previews can leave the committed selection untouched until Keep.
      deferSelection = true;
      await pressKey(first, 'End');
      const preview = mount.container.querySelector<HTMLElement>('[data-testid="focus:c199"]');
      expect(requested).toBe('c199');
      expect(document.activeElement).toBe(preview);
      expect(preview?.getAttribute('aria-checked')).toBe('false');
      expect(first.tabIndex).toBe(0);
      await act(async () => { commitSelection(requested); });
      expect(document.activeElement).toBe(preview);
      // An unrelated controlled value change is never an instruction to move focus.
      await act(async () => { commitSelection('c100'); });
      expect(document.activeElement).toBe(preview);
      await act(async () => { preview?.blur(); });
      expect(mount.container.querySelector('[data-testid="focus:c199"]')).toBeNull();
    } finally { mount.unmount(); }
  });

  // DESIGN-ACCEPT-2 M1: Deploy → Where's "More platforms" opens Plugins, yet drew as a radio tile with an empty circle. A
  // tile that does something is a button among the choices: no selection mark, a dashed edge, never chosen, and the
  // radio group's arrows pass it by.
  it('draws an action tile among the choices as a button the selection and arrow keys never reach', async () => {
    const onChange = vi.fn();
    const openPlugins = vi.fn();
    const mount = mountTiles(<HappierSelectionTiles variant="card" accessibilityLabel="Where" value="b" onChange={onChange}
      colors={TILE_COLORS} testIdPrefix="where" renderText={({ text }) => <span>{text}</span>}
      renderGlyph={({ glyph }) => <span data-testid={`glyph:${glyph.kind}`} />}
      options={[{ id: 'a', title: 'On a Machine' }, { id: 'b', title: 'Cloudflare Pages' },
        { id: 'more', title: 'More platforms', action: openPlugins }]} />);
    try {
      const more = mount.container.querySelector<HTMLElement>('[data-testid="where:more"]')!;
      expect(more.getAttribute('role')).toBe('button');
      expect(more.hasAttribute('aria-checked')).toBe(false);
      // The radio group holds only the choices.
      expect(radios(mount.container).map((radio) => radio.textContent)).toEqual(['On a Machine', 'Cloudflare Pages']);
      await act(async () => { more.click(); });
      expect(openPlugins).toHaveBeenCalledTimes(1);
      expect(onChange).not.toHaveBeenCalled();
      // From the last choice the arrow wraps to the first, past the action.
      await pressKey(radios(mount.container)[1]!, 'ArrowRight');
      expect(onChange).toHaveBeenLastCalledWith('a');
    } finally { mount.unmount(); }
  });

  it('marks a picture card by its outline alone and says its status where the check stood', () => {
    // Theme slots (lab A1, finding 4): the ring alone marks the chosen slot; "Showing now" is a quiet fact of the card.
    const mount = mountTiles(<HappierSelectionTiles variant="card" selectionMark="outline" density="compact" accessibilityLabel="Modes"
      value="light" onChange={() => undefined} colors={TILE_COLORS} testIdPrefix="slot"
      renderText={({ text }) => <span>{text}</span>}
      renderGlyph={({ glyph }) => <span data-testid={`glyph:${glyph.kind}`} />}
      options={[{ id: 'light', title: 'Paper', subtitle: 'Light mode', status: 'Showing now', preview: <Text>Light preview</Text> },
        { id: 'dark', title: 'Ink', subtitle: 'Dark mode', preview: <Text>Dark preview</Text> }]} />);
    try {
      expect(mount.container.querySelector('[data-testid="glyph:check"]')).toBeNull();
      expect(mount.container.querySelector('[data-testid="slot:light"]')?.textContent).toContain('Showing now');
      expect(mount.container.querySelector('[data-testid="slot:light"]')?.getAttribute('aria-label')).toBe('Paper, Light mode, Showing now');
      expect(mount.container.querySelector('[data-testid="slot:dark"]')?.textContent).not.toContain('Showing now');
    } finally { mount.unmount(); }
  });

  it('hides visual captions without losing accessible names or keyboard selection', async () => {
    const onChange = vi.fn();
    const mount = mountTiles(<SelectionTiles variant="visual" tileSizing="fill" labels="hidden"
      previewAspectRatio={1} labelLines={1} accessibilityLabel="Theme" value="light" onChange={onChange}
      options={[{ id: 'light', title: 'Light', preview: <Text>Day preview</Text>, previewEdge: 'dashed' },
        { id: 'dark', title: 'Dark', preview: <Text>Night preview</Text> }]} />);
    try {
      expect(mount.container.textContent).toBe('Day previewNight preview');
      expect(radios(mount.container).map((radio) => radio.getAttribute('aria-label'))).toEqual(['Light', 'Dark']);
      await pressKey(radios(mount.container)[0]!, 'ArrowRight');
      expect(onChange).toHaveBeenLastCalledWith('dark');
    } finally { mount.unmount(); }
  });
  it('recomposes shared action tiles into one contained page sheet, preserving activation and disabled state through resize', async () => {
    const onPress = vi.fn();
    const mount = mountTiles(
      <HappierPageSheet surface="none" colors={SHEET_COLORS}>
        <HappierSelectionTiles variant="action" accessibilityLabel="Devices" options={ACTION_OPTIONS}
          onPress={onPress} colors={TILE_COLORS} renderText={({ text }) => <span>{text}</span>} renderGlyph={() => null} />
      </HappierPageSheet>,
    );
    const separators = () => rowRules(mount.container);
    try {
      expect(separators()).toHaveLength(0);
      measureTiles(mount.container, 358);
      expect(separators()).toHaveLength(2);
      expect(mount.container.querySelector('[role="group"][aria-label="Devices"]')).not.toBeNull();
      const home = mount.container.querySelector<HTMLElement>('[data-testid="action:home"]')!;
      const scan = mount.container.querySelector<HTMLElement>('[data-testid="action:scan"]')!;
      expect(home.getAttribute('role')).toBe('button');
      expect(home.getAttribute('aria-label')).toBe('Add another Home, Scan a QR code');
      expect(scan.getAttribute('aria-disabled')).toBe('true');
      // C77 (phone Machines, 11-17): the option's button is the item; the row anatomy it draws is not a list item
      // with no list (axe aria-required-parent).
      expect(home.querySelector('[role="listitem"]')).toBeNull();
      await act(async () => { home.click(); scan.click(); });
      expect(onPress.mock.calls).toEqual([['home']]);
      measureTiles(mount.container, 704);
      expect(separators()).toHaveLength(0);
      measureTiles(mount.container, 358);
      expect(separators()).toHaveLength(2);
    } finally { mount.unmount(); }
  });

  it('keeps each action option one control across the card/row change, so focus stays on it', () => {
    const mount = mountTiles(
      <HappierPageSheet surface="none" colors={SHEET_COLORS}>
        <HappierSelectionTiles variant="action" accessibilityLabel="Devices" options={ACTION_OPTIONS}
          onPress={() => undefined} colors={TILE_COLORS} renderText={({ text }) => <span>{text}</span>} renderGlyph={() => null} />
      </HappierPageSheet>,
    );
    const option = () => mount.container.querySelector<HTMLElement>('[data-testid="action:home"]')!;
    const separators = () => rowRules(mount.container);
    try {
      measureTiles(mount.container, 704);
      const control = option();
      act(() => control.focus());
      expect(document.activeElement).toBe(control);
      for (const width of [358, 704, 358]) {
        measureTiles(mount.container, width);
        // Rows when narrow, cards when wide: the anatomy changes, the control does not.
        expect(separators()).toHaveLength(width < 400 ? 2 : 0);
        expect(option()).toBe(control);
        expect(document.activeElement).toBe(control);
      }
    } finally { mount.unmount(); }
  });

  it('lets plugin authors use action tiles and inherits page rows from their section', async () => {
    const onPress = vi.fn();
    const mount = mountTiles(
      <ItemGroup title="Devices" surface="none">
        <SelectionTiles variant="action" accessibilityLabel="Add a device" options={ACTION_OPTIONS} onPress={onPress} />
      </ItemGroup>,
    );
    try {
      measureTiles(mount.container, 358);
      expect(rowRules(mount.container)).toHaveLength(2);
      await act(async () => { mount.container.querySelector<HTMLElement>('[data-testid="action:phone"]')!.click(); });
      expect(onPress).toHaveBeenCalledWith('phone');
      expect(mount.container.querySelector('[role="radio"]')).toBeNull();
    } finally { mount.unmount(); }
  });

  it('reserves the measured grid before its first layout, so a lone last tile never spans the row', () => {
    const options = [...ACTION_OPTIONS, { id: 'lima', title: 'Lima', subtitle: 'A light Linux VM', testID: 'action:lima' }];
    const mount = mountTiles(<HappierSelectionTiles variant="action" accessibilityLabel="Local" options={options}
      onPress={() => {}} colors={TILE_COLORS} renderText={({ text }) => <span>{text}</span>} renderGlyph={() => null}
      renderOptionFooter={({ option }) => <Text>{`${option.id} checking`}</Text>} />);
    try {
      // Before any layout event: every tile, the wrapped fourth included, is held to one of three columns.
      for (const id of ['phone', 'lima']) {
        const tile = mount.container.querySelector<HTMLElement>(`[data-testid="action:${id}"]`)!;
        expect(getComputedStyle(tile).maxWidth).toBe(getComputedStyle(mount.container.querySelector<HTMLElement>('[data-testid="action:phone"]')!).maxWidth);
        expect(getComputedStyle(tile).maxWidth).not.toBe('');
      }
    } finally { mount.unmount(); }
  });

  it.each(['standalone', 'grouped', 'footer'] as const)('retains action cards in the %s context', (context) => {
    const tiles = <HappierSelectionTiles variant="action" accessibilityLabel="Devices" options={ACTION_OPTIONS}
      onPress={() => {}} colors={TILE_COLORS} renderText={({ text }) => <span>{text}</span>} renderGlyph={() => null}
      listPresentation={context === 'grouped' ? 'grouped' : undefined}
      renderOptionFooter={context === 'footer' ? ({ option }) => <Text>{`${option.id} status`}</Text> : undefined} />;
    const mount = mountTiles(context !== 'standalone'
      ? <HappierPageSheet surface="none" colors={SHEET_COLORS}>{tiles}</HappierPageSheet> : tiles);
    try {
      measureTiles(mount.container, 358);
      expect(rowRules(mount.container)).toHaveLength(0);
      if (context === 'footer') {
        expect(mount.container.textContent).toContain('home status');
        expect(mount.container.querySelector('[data-testid="action:home"]')?.getAttribute('role')).toBe('group');
      }
    } finally { mount.unmount(); }
  });

  it('shows compact card previews beside their labels while retaining radio keyboard selection', async () => {
    function ControlledPreviewRows() {
      const [value, setValue] = useState<'list' | 'grid'>('grid');
      return <SelectionTiles
        density="compact" maximumColumns={1} accessibilityLabel="Layout" testID="layout"
        options={[
          { id: 'list', title: 'List', subtitle: 'One column', preview: <Text value="list preview" testID="preview:list" /> },
          { id: 'grid', title: 'Grid', subtitle: 'Two columns', preview: <Text value="grid preview" testID="preview:grid" /> },
        ]}
        value={value} onChange={setValue}
      />;
    }
    const mount = mountTiles(<ControlledPreviewRows />);
    const list = mount.container.querySelector<HTMLElement>('[data-testid="layout:list"]')!;
    const grid = mount.container.querySelector<HTMLElement>('[data-testid="layout:grid"]')!;
    expect(list.querySelector('[data-testid="preview:list"]')?.textContent).toBe('list preview');
    expect(grid.querySelector('[data-testid="preview:grid"]')?.textContent).toBe('grid preview');
    const group = mount.container.querySelector<HTMLElement>('[role="radiogroup"]')!;
    const onLayout = Reflect.get(group, '__reactLayoutHandler');
    for (const width of [900, 390]) {
      act(() => onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 300 } } }));
      expect(getComputedStyle(list.parentElement!).width).toBe('100%');
      expect(getComputedStyle(list).width).toBe('100%');
    }
    expect(list.textContent).toContain('List');
    expect(grid.getAttribute('aria-checked')).toBe('true');
    await pressKey(grid, 'ArrowUp');
    expect(list.getAttribute('aria-checked')).toBe('true');
    expect(grid.getAttribute('aria-checked')).toBe('false');
    expect(list.getAttribute('tabindex')).toBe('0');
    expect(document.activeElement).toBe(list);
    mount.unmount();
  });
  it('lets a finger reach a one-line compact tile past its drawn edge (the tile frame never clips it)', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' || query === '(hover: none)' }));
    const mount = mountTiles(<SelectionTiles density="compact" minimumColumns={2} maximumColumns={2} accessibilityLabel="Scope" testID="scope"
      options={[{ id: 'mine', title: 'Mine' }, { id: 'team', title: 'Team' }]} value="mine" onChange={() => undefined} />);
    try {
      const tile = mount.container.querySelector<HTMLElement>('[data-testid="scope:mine"]')!;
      // Drawn at the field height; the hit area reaches up and down to the finger target.
      expect(readHitAreaReach(tile)?.top).toBeGreaterThan(0);
      expect(hitAreaClippingAncestors(tile, mount.container)).toEqual([]);
    } finally {
      mount.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('presents author-supplied bare marks, badges and current option footers without losing choice semantics', async () => {
    const onChange = vi.fn();
    const mount = mountTiles(<SelectionTiles
      accessibilityLabel="Speech service" value="one" onChange={onChange}
      options={[{ id: 'one', title: 'One', mark: <Text>Identity</Text>, badge: 'Preview' },
        { id: 'two', title: 'Two' }]}
      density="compact" minimumColumns={2} maximumColumns={2} minimumTileWidth={170} subtitleLines={0}
      renderOptionFooter={({ option, selected }) => <Text>{`${option.id}:${selected ? 'selected' : 'available'}`}</Text>}
    />);
    expect(mount.container.textContent).toContain('Identity');
    expect(mount.container.textContent).toContain('Preview');
    expect(mount.container.textContent).toContain('one:selected');
    expect(mount.container.textContent).toContain('two:available');
    await act(async () => { radios(mount.container)[1]?.click(); });
    expect(onChange).toHaveBeenLastCalledWith('two');
    mount.unmount();
  });
  it('wraps a four-option visual picker into the requested two columns without changing selection order', async () => {
    const onChange = vi.fn();
    const mount = mountThroughReactNativeWeb(<HappierSelectionTiles
      variant="visual" tileSizing="fill" maximumColumns={2}
      accessibilityLabel="Starting style" options={DENSITY_OPTIONS} value="compact" onChange={onChange}
      colors={{ tileBackground: 'white', tileBorder: 'gray', selection: 'black', glyph: 'black', ring: 'black',
        previewBackground: 'white', actionBackground: 'white', actionBorderHovered: 'black' }}
      renderText={({ text }) => <span>{text}</span>}
      renderGlyph={() => null}
    />);
    // RNW exposes the wrapping basis in the real DOM. Three bases plus two gaps cannot fit
    // a row, so the four previews wrap into two equal pairs instead of being squeezed together.
    const basis = getComputedStyle(radios(mount.container)[0]!).flexBasis;
    expect(basis.endsWith('%')).toBe(true);
    // jsdom serializes the percentage to four decimals (33.3333%), so three bases sum to 99.9999.
    expect(Number.parseFloat(basis) * 3).toBeCloseTo(100, 3);
    await pressKey(radios(mount.container)[1]!, 'ArrowDown');
    expect(onChange).toHaveBeenLastCalledWith('cozy');
    mount.unmount();
  });
  it('lays a phone option row out as its square preview, its text, then its own operation at the row end', async () => {
    // Themes B3P: one option per line, a 96 square miniature, name and description, then Try outside the choice.
    const onChange = vi.fn();
    const onTry = vi.fn();
    const mount = mountThroughReactNativeWeb(<HappierSelectionTiles
      density="compact" maximumColumns={1} previewWidth={96} previewAspectRatio={1} footerPlacement="trailing"
      selectionMark="outline" accessibilityLabel="Options" testIdPrefix="opt" value="b" onChange={onChange}
      options={[{ id: 'a', title: 'Notebook', subtitle: 'Cream page', preview: <span data-testid="pv:a" /> },
        { id: 'b', title: 'Linen', subtitle: 'Sage', preview: <span data-testid="pv:b" /> }]}
      renderOptionFooter={({ option }) => <button data-testid={`try:${option.id}`} onClick={() => onTry(option.id)}>Try</button>}
      colors={TILE_COLORS}
      renderText={({ text }) => <span>{text}</span>}
      renderGlyph={() => null}
    />);
    try {
      const row = mount.container.querySelector<HTMLElement>('[data-testid="opt:a"]')!;
      const frame = mount.container.querySelector<HTMLElement>('[data-testid="pv:a"]')!.parentElement!;
      expect([getComputedStyle(frame).width, getComputedStyle(frame).height]).toEqual(['96px', '96px']);
      const tryButton = mount.container.querySelector<HTMLElement>('[data-testid="try:a"]')!;
      expect(row.contains(tryButton)).toBe(false);
      const tile = row.parentElement!;
      expect(getComputedStyle(tile).flexDirection).toBe('row');
      expect(tile.lastElementChild!.contains(tryButton)).toBe(true);
      await act(async () => { tryButton.click(); });
      expect(onTry).toHaveBeenCalledWith('a');
      expect(onChange).not.toHaveBeenCalled();
    } finally { mount.unmount(); }
  });

  it('keeps a single choice\'s mark at the card\'s top end with its operation under it; the mark chooses, the operation does not', async () => {
    // Owner 2026-11-20 (Which Home): the "…" of a saved Home pushed the check to the middle of the card.
    const onChange = vi.fn();
    const onMenu = vi.fn();
    const address = 'https://leeroy-mbp.tailfce179.ts.net:8443';
    const mount = mountThroughReactNativeWeb(<HappierSelectionTiles
      density="compact" maximumColumns={2} footerPlacement="trailing" accessibilityLabel="Homes" testIdPrefix="home" value="b" onChange={onChange}
      options={[{ id: 'a', title: 'This Home', subtitle: address, subtitleTruncation: 'middle' }, { id: 'b', title: 'Happier Cloud', subtitle: 'Find your Homes' }]}
      renderOptionFooter={({ option }) => option.id === 'a' ? <button data-testid="menu:a" onClick={() => onMenu(option.id)}>…</button> : null}
      colors={TILE_COLORS}
      renderText={({ text }) => <span>{text}</span>}
      renderGlyph={() => null}
    />);
    try {
      const choice = mount.container.querySelector<HTMLElement>('[data-testid="home:a"]')!;
      const menu = mount.container.querySelector<HTMLElement>('[data-testid="menu:a"]')!;
      expect(choice.contains(menu)).toBe(false);
      // The card's end column: the mark first (top), the operation after it (foot).
      const column = choice.parentElement!.lastElementChild as HTMLElement;
      expect(column.contains(menu)).toBe(true);
      const mark = column.firstElementChild as HTMLElement;
      expect(mark.contains(menu)).toBe(false);
      await act(async () => { menu.click(); });
      expect(onMenu).toHaveBeenCalledWith('a');
      expect(onChange).not.toHaveBeenCalled();
      await act(async () => { mark.click(); });
      expect(onChange).toHaveBeenLastCalledWith('a');
      // The address stays one line that gives up its middle; the choice still names all of it.
      expect(choice.getAttribute('aria-label')).toContain(address);
      expect(choice.textContent).toContain(address);
      expect([...choice.querySelectorAll('span')].filter((span) => address.includes(span.textContent ?? '') && span.textContent !== address)).toHaveLength(2);
    } finally { mount.unmount(); }
  });

  it('spaces card tiles by their named gap role, regular unless a group asks for tight', () => {
    // Themes B3P: phone option rows stand 8 apart; every other card group keeps the regular 10.
    const gapOf = (tileGap?: 'regular' | 'tight') => {
      const mount = mountThroughReactNativeWeb(<HappierSelectionTiles
        accessibilityLabel="Options" value="a" onChange={() => {}} {...(tileGap ? { tileGap } : {})}
        options={[{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }]}
        colors={TILE_COLORS} renderText={({ text }) => <span>{text}</span>} renderGlyph={() => null}
      />);
      try { const group = mount.container.querySelector<HTMLElement>('[role="radiogroup"]')!; return group.style.gap || getComputedStyle(group).gap; } finally { mount.unmount(); }
    };
    expect(gapOf()).toBe('10px');
    expect(gapOf('regular')).toBe('10px');
    expect(gapOf('tight')).toBe('8px');
  });

  it('lets the theme runtime settle a card outline and fill with the new palette instead of fading them', () => {
    // A light/dark switch sets the shared hover-fade duration to 0 for its first paint (L191, ff0bd591016);
    // a card that kept its own duration still faded its fill and outline while the text switched at once.
    const mount = mountThroughReactNativeWeb(<HappierSelectionTiles
      accessibilityLabel="Options" value="a" onChange={() => {}}
      options={[{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }]}
      colors={TILE_COLORS} renderText={({ text }) => <span>{text}</span>} renderGlyph={() => null}
    />);
    try {
      const painted = [...mount.container.querySelectorAll<HTMLElement>('*')]
        .filter((node) => node.style.transitionProperty === 'border-color, background-color');
      expect(painted.length).toBeGreaterThan(0);
      for (const node of painted) {
        expect(node.style.transitionDuration).toBe(`var(--happier-hover-fade-duration, ${HAPPIER_MOTION_V1.hoverMs}ms)`);
      }
    } finally { mount.unmount(); }
  });

  it('draws a page-scrolled card group only near the page window, keeping the chosen card', async () => {
    const options = Array.from({ length: 200 }, (_, index) => ({ id: `c${index}`, title: `Choice ${index}`, subtitle: 'Proposal' }));
    const pageWindow = { top: 0, bottom: 400 };
    const measureSpan = vi.fn(async () => ({ top: 0 }));
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {}, invalidateLayout() {},
      getLayoutRevision: () => 0, getWindow: () => pageWindow,
      subscribe: () => () => {}, measureSpan,
    };
    const mount = mountThroughReactNativeWeb(<PluginUiScrollActivityProvider tracker={tracker}>
      <HappierSelectionTiles scroll="page" maximumColumns={1} accessibilityLabel="Options" testIdPrefix="opt" value="c150" onChange={() => {}}
        options={options} colors={TILE_COLORS} renderText={({ text }) => <span>{text}</span>} renderGlyph={() => null} />
    </PluginUiScrollActivityProvider>);
    try {
      const group = mount.container.querySelector<HTMLElement>('[role="radiogroup"]')!;
      const handler = Reflect.get(group, '__reactLayoutHandler');
      await act(async () => { handler({ nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 400 } } }); });
      expect(measureSpan).toHaveBeenCalledTimes(1);
      const drawn = radios(mount.container);
      expect(drawn.length).toBeGreaterThan(0);
      expect(drawn.length).toBeLessThan(200);
      expect(mount.container.querySelector('[data-testid="opt:c150"]')?.getAttribute('aria-checked')).toBe('true');
    } finally { mount.unmount(); }
  });

  it('drops picture columns before a filling tile would fall under its minimum width', async () => {
    // A theme listing's faces in a 420 px pane (Themes C2): two large previews per row, never four thumbnails.
    const options = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, title: id.toUpperCase() }));
    const mount = mountThroughReactNativeWeb(<HappierSelectionTiles
      variant="visual" tileSizing="fill" maximumColumns={4} minimumTileWidth={160}
      accessibilityLabel="Faces" options={options} value="a" onChange={() => {}}
      colors={TILE_COLORS}
      renderText={({ text }) => <span>{text}</span>}
      renderGlyph={() => null}
    />);
    const grid = radios(mount.container)[0]!.parentElement!;
    const handler = Reflect.get(grid, '__reactLayoutHandler');
    const widths = () => radios(mount.container).map((tile) => Number.parseFloat(tile.style.width));
    // The browser rounds the grid's width, so half a pixel stays free: columns sized to it would wrap.
    act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width: 372, height: 400 } } }));
    expect(widths()).toEqual(Array(6).fill((372 - 0.5 - 10) / 2));
    // A wide row still stops at the requested maximum.
    act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 400 } } }));
    expect(widths()).toEqual(Array(6).fill((900 - 0.5 - 30) / 4));
    mount.unmount();
  });
  it('keeps every wrapped row of natural-size visual tiles at one width, so a short last row lines up', async () => {
    const options = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, title: id.toUpperCase() }));
    const mount = mountThroughReactNativeWeb(<HappierSelectionTiles
      variant="visual"
      accessibilityLabel="Theme" options={options} value="a" onChange={() => {}}
      colors={TILE_COLORS}
      renderText={({ text }) => <span>{text}</span>}
      renderGlyph={() => null}
    />);
    const tiles = radios(mount.container);
    const grid = tiles[0]!.parentElement!;
    const handler = Reflect.get(grid, '__reactLayoutHandler');
    expect(typeof handler).toBe('function');
    // A phone sheet: three shrunken tiles per row, then a row of two. Every tile, including the
    // short last row, takes the same width; nothing stretches to the natural maximum.
    act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width: 330, height: 240 } } }));
    expect(radios(mount.container).map((tile) => Number.parseFloat(tile.style.width)))
      .toEqual(Array(5).fill(expect.closeTo((330 - 0.5 - 20) / 3, 2)));
    mount.unmount();
  });
  it('is one named radio group whose tiles say which option is chosen, and a press chooses', async () => {
    const onChange = vi.fn();
    const mount = mountTiles(<ControlledSingle onChange={onChange} />);

    const group = mount.container.querySelector<HTMLElement>('[role="radiogroup"]');
    expect(group?.getAttribute('aria-label')).toBe('Row density');
    expect(radios(mount.container)).toHaveLength(4);
    expect(checked(mount.container, 'radio')).toEqual(['Compact']);
    expect(mount.container.textContent).toContain('More room');

    await act(async () => { radios(mount.container)[0]?.click(); });
    expect(onChange).toHaveBeenLastCalledWith('comfortable');
    expect(checked(mount.container, 'radio')).toEqual(['Comfortable' + 'More room']);

    // A disabled tile is announced as disabled and never chooses.
    const dense = radios(mount.container)[2]!;
    expect(dense.getAttribute('aria-disabled')).toBe('true');
    await act(async () => { dense.click(); });
    expect(onChange).not.toHaveBeenCalledWith('dense');
    mount.unmount();
  });

  it.each(['card', 'visual'] as const)('keeps one tab stop and moves the %s selection with the arrow keys, skipping disabled tiles', async (variant) => {
    const mount = mountTiles(<ControlledSingle variant={variant} />);

    const tabStops = () => radios(mount.container).map((tile) => tile.getAttribute('tabindex'));
    expect(tabStops()).toEqual(['-1', '0', '-1', '-1']);

    await pressKey(radios(mount.container)[1]!, 'ArrowRight');
    expect(checked(mount.container, 'radio')).toEqual(['Cozy']);
    expect(tabStops()).toEqual(['-1', '-1', '-1', '0']);

    await pressKey(radios(mount.container)[3]!, 'Home');
    expect(checked(mount.container, 'radio')[0]).toContain('Comfortable');
    mount.unmount();
  });

  it('toggles checkbox tiles in multiple selection and keeps each one in the tab order', async () => {
    const onChange = vi.fn();
    function ControlledMultiple() {
      const [value, setValue] = useState<readonly string[]>(['compact']);
      return (
        <SelectionTiles
          selectionMode="multiple"
          accessibilityLabel="Columns"
          options={DENSITY_OPTIONS}
          value={value}
          onChange={(next) => {
            onChange(next);
            setValue(next);
          }}
        />
      );
    }
    const mount = mountTiles(<ControlledMultiple />);
    const boxes = () => [...mount.container.querySelectorAll<HTMLElement>('[role="checkbox"]')];

    expect(boxes()).toHaveLength(4);
    // Every enabled checkbox is its own tab stop (a disabled one leaves the order).
    expect(boxes().map((tile) => tile.getAttribute('tabindex'))).toEqual(['0', '0', '-1', '0']);
    await act(async () => { boxes()[3]?.click(); });
    expect(onChange).toHaveBeenLastCalledWith(['compact', 'cozy']);
    await pressKey(boxes()[1]!, ' ');
    expect(onChange).toHaveBeenLastCalledWith(['cozy']);
    expect(checked(mount.container, 'checkbox')).toEqual(['Cozy']);
    mount.unmount();
  });

  it('draws every tile text slot on a canonical type role (scale roles R1/R4)', () => {
    const roleMetrics = new Set((Object.keys(HAPPIER_TYPE_SCALE) as HappierTypeRole[]).map((role) => {
      const step = resolveHappierTypeScale(role, 'web');
      return `${step.fontSize}/${step.lineHeight}`;
    }));
    const mount = mountTiles(<>
      <SelectionTiles accessibilityLabel="Card" value="card-a" onChange={() => undefined}
        options={[{ id: 'card-a', title: 'Card title', subtitle: 'Card subtitle', badge: 'Card badge' }]} />
      <SelectionTiles density="compact" accessibilityLabel="Compact" value="compact-a" onChange={() => undefined}
        options={[{ id: 'compact-a', title: 'Compact title', subtitle: 'Compact subtitle' }]} />
      <SelectionTiles variant="visual" accessibilityLabel="Visual" value="visual-a" onChange={() => undefined}
        options={[{ id: 'visual-a', title: 'Visual chosen', subtitle: 'Visual sublabel', preview: <Text value="p" /> },
          { id: 'visual-b', title: 'Visual other', preview: <Text value="q" /> }]} />
      <SelectionTiles variant="action" accessibilityLabel="Actions" onPress={() => undefined}
        options={[{ id: 'action-a', title: 'Action title', subtitle: 'Action subtitle' }]} />
    </>);
    const texts = ['Card title', 'Card subtitle', 'Card badge', 'Compact title', 'Compact subtitle', 'Visual chosen',
      'Visual sublabel', 'Visual other', 'Action title', 'Action subtitle'];
    for (const text of texts) {
      const node = [...mount.container.querySelectorAll<HTMLElement>('*')]
        .find((candidate) => candidate.children.length === 0 && candidate.textContent === text);
      expect(node, text).toBeDefined();
      // The text owner may nest a run inside its styled host; read the nearest element carrying the step.
      let styled: HTMLElement | null = node!;
      while (styled && styled.style.fontSize === '') styled = styled.parentElement;
      expect(styled, `${text} carries a type step`).not.toBeNull();
      const style = styled!.style;
      expect(roleMetrics, `${text}: ${style.fontSize}/${style.lineHeight}`)
        .toContain(`${Number.parseFloat(style.fontSize)}/${Number.parseFloat(style.lineHeight)}`);
    }
    mount.unmount();
  });
  it('renders each visual tile as its preview with the label beneath, and rings the chosen one', async () => {
    const context = createSurfaceContext();
    function ControlledVisual() {
      const [value, setValue] = useState<'list' | 'grid'>('grid');
      return (
        <SelectionTiles
          variant="visual"
          accessibilityLabel="Layout"
          options={[
            { id: 'list', title: 'List', badge: 'Current', preview: <Text value="list preview" testID="preview:list" /> },
            { id: 'grid', title: 'Grid', preview: <Text value="grid preview" testID="preview:grid" /> },
          ]}
          value={value}
          onChange={(next) => { if (next !== null) setValue(next); }}
          testID="layout"
        />
      );
    }
    const mount = mountTiles(<ControlledVisual />, context);

    const list = mount.container.querySelector<HTMLElement>('[data-testid="layout:list"]')!;
    const grid = mount.container.querySelector<HTMLElement>('[data-testid="layout:grid"]')!;
    // The preview is the author's real element, inside its tile, above the label.
    expect(list.querySelector('[data-testid="preview:list"]')?.textContent).toBe('list preview');
    expect(grid.querySelector('[data-testid="preview:grid"]')?.textContent).toBe('grid preview');
    expect(list.textContent).toContain('Current');
    expect(list.getAttribute('aria-label')).toBe('List');
    expect(grid.getAttribute('aria-checked')).toBe('true');

    const ringOf = (tile: HTMLElement) => getComputedStyle(tile.firstElementChild as HTMLElement).borderTopColor;
    expect(ringOf(grid)).not.toBe(ringOf(list));
    await act(async () => { list.click(); });
    expect(list.getAttribute('aria-checked')).toBe('true');
    expect(grid.getAttribute('aria-checked')).toBe('false');
    mount.unmount();
  });
});
