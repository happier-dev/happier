import { act, useEffect, useState, type ReactNode } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import {
  HAPPIER_WIDGET_FRAME_METRICS,
  HappierWidgetFrame,
  isHappierWidgetFrameSourceShown,
  resolveHappierWidgetFrameMeta,
  resolveHappierWidgetFrameSource,
  resolveHappierWidgetFrameSourceText,
  type HappierWidgetFrameProps,
} from './WidgetFrame.js';
import { HappierStateLine } from '../state/InfoState.js';
import { resolveHappierPageTextStyle } from './pageText.js';
import type { HappierStyleProp } from '../portableTypes.js';

/**
 * The one widget frame (lab `cwidgets` F1, round 2 WK): the same header grammar — mark, title,
 * source, meta, the widget's controls — the same body and the same one footer in every placement,
 * drawn either as a card (its own surface) or plain (no surface, a hairline above).
 */
const CHROME = {
  card: { backgroundColor: 'rgb(1, 2, 3)', borderRadius: 14 },
  divider: 'rgb(9, 8, 7)',
} as const;

function mount(props: Partial<HappierWidgetFrameProps> = {}) {
  return mountThroughReactNativeWeb(
    <HappierWidgetFrame
      testID="frame"
      frameStyle="card"
      placement="board"
      cardStyle={CHROME.card}
      dividerColor={CHROME.divider}
      mark={<Text>mark</Text>}
      title="Release checklist"
      source="Note"
      meta={<Text>as of 10:42</Text>}
      accessory={<Text>menu</Text>}
      footer={<Text>Open Channels</Text>}
      {...props}
    >
      {props.children ?? <Text>body</Text>}
    </HappierWidgetFrame>,
  );
}

function byId(root: ParentNode, id: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

describe('HappierWidgetFrame', () => {
  it('exposes its title as a section heading beneath the page', () => {
    const view = mount();
    try { expect(byId(view.container, 'frame.title')?.getAttribute('aria-level')).toBe('2'); }
    finally { view.unmount(); }
  });
  it('exposes a widget nested in another widget as a third-level heading', () => {
    const view = mountThroughReactNativeWeb(
      <HappierWidgetFrame testID="outer" title="Usage">
        <HappierWidgetFrame testID="inner" title="Costs"><Text>Values</Text></HappierWidgetFrame>
      </HappierWidgetFrame>,
    );
    try {
      expect(byId(view.container, 'outer.title')?.getAttribute('aria-level')).toBe('2');
      expect(byId(view.container, 'inner.title')?.getAttribute('aria-level')).toBe('3');
    } finally { view.unmount(); }
  });
  it('does not consume a heading rank for an untitled layout group', () => {
    const view = mountThroughReactNativeWeb(<HappierWidgetFrame><HappierWidgetFrame testID="inner" title="Costs"><Text>Values</Text></HappierWidgetFrame></HappierWidgetFrame>);
    try { expect(byId(view.container, 'inner.title')?.getAttribute('aria-level')).toBe('2'); }
    finally { view.unmount(); }
  });
  it.each(['plain', 'card'] as const)('omits absent %s header slots across content updates instead of retaining hidden Yoga nodes', async (frameStyle) => {
    // RN 0.81 can retain a shared Yoga child for an empty display:none slot during a measure-only pass.
    // The native Usage replay identified the unmarked identity slot; the DOM boundary checks its absence.
    const frame = (hasControls: boolean) => <HappierWidgetFrame testID="frame" frameStyle={frameStyle}
      placement="board" title="Daily usage" source="Tokens"
      meta={hasControls ? <Text>Reading</Text> : null}
      accessory={hasControls ? <Pressable accessibilityRole="button"><Text>Options</Text></Pressable> : null}>
      <Text>Usage chart</Text>
    </HappierWidgetFrame>;
    const view = mountThroughReactNativeWeb(frame(false));
    try {
      for (const hasControls of [false, true, false]) {
        await view.render(frame(hasControls));
        const header = byId(view.container, 'frame.header')!;
        const hiddenEmptySlots = Array.from(header.querySelectorAll<HTMLElement>('*'))
          .filter(node => getComputedStyle(node).display === 'none' && !node.textContent);
        expect(hiddenEmptySlots).toEqual([]);
        expect(byId(view.container, 'frame.title')!.textContent).toBe('Daily usage');
        expect(header.textContent?.includes('Options')).toBe(hasControls);
      }
    } finally { view.unmount(); }
  });

  it.each([false, true])('keeps its body and controls mounted across card → plain → card (host material: %s)', async (hosted) => {
    // A real host supplies its own component type, as Happier does with GlassSurface.
    function HostMaterial(input: Readonly<{ children?: ReactNode; style?: HappierStyleProp; testID?: string }>) {
      return <View testID={input.testID} style={input.style}>{input.children}</View>;
    }
    const renderMaterialSurface: HappierWidgetFrameProps['renderMaterialSurface'] = input => (
      <HostMaterial style={input.style} testID={input.testID}>{input.children}</HostMaterial>
    );
    let mounts = 0;
    let releases = 0;
    function Body() {
      const [draft, setDraft] = useState('draft');
      useEffect(() => { mounts += 1; return () => { releases += 1; }; }, []);
      return <Pressable testID="live-body" onPress={() => setDraft('edited')}><Text>{draft}</Text></Pressable>;
    }
    const frame = (frameStyle: HappierWidgetFrameProps['frameStyle']) => (
      <HappierWidgetFrame testID="frame" frameStyle={frameStyle} placement="board" cardStyle={CHROME.card}
        dividerColor={CHROME.divider} renderMaterialSurface={hosted ? renderMaterialSurface : undefined}
        mark={<Text>mark</Text>} title="Vitals" source="NLDW3" meta={<Text testID="live-meta">now</Text>}
        accessory={<Pressable testID="options" accessibilityRole="button" onPress={() => undefined}><Text>Options</Text></Pressable>}>
        <Body />
      </HappierWidgetFrame>
    );
    const view = mountThroughReactNativeWeb(frame('card'));
    try {
      const body = byId(view.container, 'live-body')!;
      const options = byId(view.container, 'options')!;
      const meta = byId(view.container, 'live-meta')!;
      const header = byId(view.container, 'frame.header')!;
      await act(async () => { body.click(); options.focus(); });
      for (const next of ['plain', 'card'] as const) {
        await view.render(frame(next));
        expect(mounts).toBe(1);
        expect(releases).toBe(0);
        expect(byId(view.container, 'live-body')).toBe(body);
        expect(body.textContent).toBe('edited');
        expect(byId(view.container, 'options')).toBe(options);
        expect(byId(view.container, 'live-meta')).toBe(meta);
        expect(byId(view.container, 'frame.header')).toBe(header);
        expect(document.activeElement).toBe(options);
      }
    } finally { view.unmount(); }
    expect(releases).toBe(1);
  });

  it('opens from its own target while header and retained body controls act independently', async () => {
    let opened = 0;
    let edited = 0;
    let inspected = 0;
    const view = mount({
      onOpen: () => { opened += 1; },
      accessory: <Pressable testID="inspect-card" accessibilityRole="button" onPress={() => { inspected += 1; }}><Text>Inspect</Text></Pressable>,
      children: <Pressable testID="edit-card" accessibilityRole="button" onPress={() => { edited += 1; }}><Text>Edit</Text></Pressable>,
    });
    try {
      const open = byId(view.container, 'frame:open');
      expect(open).not.toBeNull();
      expect(open!.contains(byId(view.container, 'inspect-card'))).toBe(false);
      expect(open!.contains(byId(view.container, 'edit-card'))).toBe(false);
      await act(async () => { byId(view.container, 'inspect-card')!.click(); byId(view.container, 'edit-card')!.click(); });
      expect([opened, inspected, edited]).toEqual([0, 1, 1]);
      await act(async () => { open!.click(); });
      expect(opened).toBe(1);
    } finally { view.unmount(); }
  });

  it.each(['plain', 'card'] as const)('keeps %s controlled disclosure separate from header actions and retains the body input across collapse', async (frameStyle) => {
    let mounts = 0;
    let inspections = 0;
    function Body() {
      const [text, setText] = useState('draft');
      useEffect(() => { mounts += 1; }, []);
      return <><TextInput testID="retained-input" value={text} onChangeText={setText} />
        <Pressable testID="edit-input" onPress={() => setText('edited draft')}><Text>Edit</Text></Pressable></>;
    }
    function Frame() {
      const [collapsed, setCollapsed] = useState(false);
      return <HappierWidgetFrame frameStyle={frameStyle} placement="companion" title="Notes" testID="disclosure"
        disclosure={{ collapsed, onCollapsedChange: setCollapsed, expandLabel: 'Expand notes', collapseLabel: 'Collapse notes' }}
        accessory={<Pressable accessibilityRole="button" testID="header-action" onPress={() => { inspections += 1; }}><Text>About</Text></Pressable>}>
        <Body />
      </HappierWidgetFrame>;
    }
    const view = mountThroughReactNativeWeb(<Frame />);
    const input = byId(view.container, 'retained-input') as HTMLInputElement;
    const toggle = () => byId(view.container, 'disclosure.disclosure')!;
    expect(toggle()).not.toBeNull();
    await act(async () => { byId(view.container, 'edit-input')!.click(); });
    expect(input.value).toBe('edited draft');
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    await act(async () => { toggle().click(); });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(byId(view.container, 'header-action')).not.toBeNull();
    expect(byId(view.container, 'retained-input')).toBe(input);
    expect(input.closest('[aria-hidden="true"]')).not.toBeNull();
    await act(async () => { byId(view.container, 'header-action')!.click(); });
    expect(inspections).toBe(1);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    await act(async () => { toggle().click(); });
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(byId(view.container, 'retained-input')).toBe(input);
    expect(input.closest('[aria-hidden="true"]')).toBeNull();
    expect(input.value).toBe('edited draft');
    expect(mounts).toBe(1);
    view.unmount();
  });

  it('draws a card with one surface around its header, body and quiet facts', () => {
    const view = mount();
    const frame = byId(view.container, 'frame')!;
    expect(frame.style.backgroundColor).toBe('rgb(1, 2, 3)');
    expect(frame.textContent).toContain('Release checklist');
    expect(frame.textContent).toContain('Note');
    expect(frame.textContent).toContain('as of 10:42');
    expect(frame.textContent).toContain('menu');
    expect(frame.textContent).toContain('body');
    const footer = byId(frame, 'frame.footer')!;
    expect(footer.textContent).toBe('Open Channels');
    expect(footer.style.borderTopColor).not.toBe('rgb(9, 8, 7)');
    expect(frame.style.borderTopColor).not.toBe('rgb(9, 8, 7)');
  });

  it('draws plain with no surface and a hairline above, keeping the same header, body and footer', () => {
    const view = mount({ frameStyle: 'plain' });
    const frame = byId(view.container, 'frame')!;
    expect(frame.style.backgroundColor).not.toBe('rgb(1, 2, 3)');
    expect(frame.style.borderTopColor).toBe('rgb(9, 8, 7)');
    for (const text of ['Release checklist', 'Note', 'as of 10:42', 'menu', 'body', 'Open Channels']) {
      expect(frame.textContent).toContain(text);
    }
    // The footer sits on the page, not on a second divider.
    expect(byId(frame, 'frame.footer')!.style.borderTopColor).not.toBe('rgb(9, 8, 7)');
  });

  it('draws no header row when there is nothing to say in it (an untitled group is only what it holds)', () => {
    const view = mount({ title: null, mark: undefined, source: undefined, meta: undefined, accessory: undefined });
    const frame = byId(view.container, 'frame')!;
    expect(byId(frame, 'frame.header')).toBeNull();
    expect(byId(frame, 'frame.body')!.textContent).toBe('body');
    // A title alone keeps the header.
    const titled = mount({ title: 'happier', mark: undefined, source: undefined, meta: undefined, accessory: undefined });
    expect(byId(titled.container, 'frame.header')).not.toBeNull();
  });

  it('says a source that only repeats the title once, and keeps a source that differs', () => {
    const named = mount({ title: 'QA · Review progress', source: 'QA · Review progress' });
    expect(byId(named.container, 'frame.source')).toBeNull();
    expect(byId(named.container, 'frame.header')!.textContent).toContain('QA · Review progress');
    const distinct = mount({ title: 'Release checklist', source: 'Note' });
    expect(byId(distinct.container, 'frame.source')!.textContent).toBe('Note');
  });

  it('puts the source under the title when asked (phones), and beside it otherwise', () => {
    const inline = mount({ frameStyle: 'plain' });
    const below = mount({ sourcePlacement: 'below' });
    const titleRowOf = (root: ParentNode) => byId(root, 'frame.titleBlock')!;
    expect(titleRowOf(inline.container).style.flexDirection).toBe('row');
    expect(titleRowOf(below.container).style.flexDirection).toBe('column');
  });

  it('keeps a fitting source beside the title and wraps it whole beneath when it does not fit (phones, lab d2top-P)', () => {
    const fit = mount({ sourcePlacement: 'fit', source: 'Days with usage' });
    const row = byId(fit.container, 'frame.titleBlock')!;
    expect(row.style.flexDirection).toBe('row');
    expect(row.style.flexWrap).toBe('wrap');
    // Fitting never narrows the source away: the whole caption is in the title's row, two lines at most.
    expect(row.textContent).toContain('Days with usage');
  });

  it('keeps a fitting source on the title line when baseline alignment sets it a pixel lower (cold 390, USAGE-DESIGN-ACCEPT-335-1213)', () => {
    // Usage Work cold at 390: "what it bought" laid out beside "Project ledger" at x 101, y 1 (its smaller line
    // sits lower on the shared baseline), then moved under the header, while a page resized from desktop kept it inline.
    type Measured = HTMLElement & { __reactLayoutHandler: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void };
    const fit = mount({ sourcePlacement: 'fit', source: 'what it bought' });
    act(() => (byId(fit.container, 'frame') as Measured).__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 358, height: 200 } } }));
    act(() => (byId(fit.container, 'frame.sourceSlot') as Measured).__reactLayoutHandler({ nativeEvent: { layout: { x: 101, y: 1, width: 85, height: 18 } } }));
    expect(byId(fit.container, 'frame.titleBlock')!.textContent).toContain('what it bought');
  });

  it('moves a fitting source that would wrap beside the controls under the whole header, on its full width (cut 81 P3)', () => {
    // Recap at 390: "private · Days with usage" wrapped into a narrow column beside Play recap and Share card.
    const fit = mount({ sourcePlacement: 'fit', source: 'private · Days with usage' });
    type Measured = HTMLElement & { __reactLayoutHandler: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void };
    act(() => (byId(fit.container, 'frame') as Measured).__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 358, height: 200 } } }));
    expect(byId(fit.container, 'frame.titleBlock')!.textContent).toContain('Days with usage');
    // Laid out beneath the title, beside the controls: it does not fit their line.
    act(() => (byId(fit.container, 'frame.sourceSlot') as Measured).__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 21, width: 85, height: 36 } } }));
    expect(byId(fit.container, 'frame.titleBlock')!.textContent).not.toContain('Days with usage');
    expect(byId(fit.container, 'frame.header')!.style.flexWrap).toBe('wrap');
    expect(byId(fit.container, 'frame.source')!.textContent).toBe('private · Days with usage');
  });

  it('returns the caption to the title line when the widget is renamed to a shorter title', async () => {
    const frame = (title: string) => <HappierWidgetFrame testID="frame" title={title}
      sourcePlacement="fit" source="Last seven days"><Text>Activity</Text></HappierWidgetFrame>;
    const view = mountThroughReactNativeWeb(frame('Daily usage across all machines'));
    const layout = (id: string, y: number, width: number, height: number) => {
      const listener = Reflect.get(byId(view.container, id)!, '__reactLayoutHandler') as (event: unknown) => void;
      act(() => listener({ nativeEvent: { layout: { x: 0, y, width, height } } }));
    };
    try {
      layout('frame', 0, 358, 200);
      layout('frame.sourceSlot', 21, 100, 18);
      const titleBlock = () => byId(view.container, 'frame.titleBlock')?.textContent;
      expect(titleBlock()).not.toContain('Last seven days');

      await view.render(frame('Usage'));
      expect(titleBlock()).toContain('Last seven days');
      layout('frame.sourceSlot', 1, 100, 18);
      expect(titleBlock()).toContain('Last seven days');
    } finally { view.unmount(); }
  });

  it('keeps the caption below a measured custom title when its element is recreated', async () => {
    const frame = () => <HappierWidgetFrame testID="frame" title={<Text>Daily usage across all machines</Text>}
      sourcePlacement="fit" source="Last seven days"><Text>Activity</Text></HappierWidgetFrame>;
    const view = mountThroughReactNativeWeb(frame());
    const layout = (id: string, y: number, width: number, height: number) => {
      const listener = Reflect.get(byId(view.container, id)!, '__reactLayoutHandler') as (event: unknown) => void;
      act(() => listener({ nativeEvent: { layout: { x: 0, y, width, height } } }));
    };
    try {
      layout('frame', 0, 358, 200);
      layout('frame.sourceSlot', 21, 100, 18);
      const titleBlock = () => byId(view.container, 'frame.titleBlock')?.textContent;
      expect(titleBlock()).not.toContain('Last seven days');

      await view.render(frame());
      expect(titleBlock()).not.toContain('Last seven days');
    } finally { view.unmount(); }
  });

  it('moves a phone card’s wide controls beneath its title, and keeps short ones beside it', () => {
    // PRs & Issues at 390: the Machine choice and the filter left the title one letter.
    type Measured = HTMLElement & { __reactLayoutHandler: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void };
    const metaPlace = (metaWidth: number, frameStyle: 'card' | 'plain' = 'card') => {
      const { container } = mount({ frameStyle, title: 'PRs & Issues', source: undefined, sourcePlacement: 'fit', meta: <span data-testid="controls">NLDW3 · Needs you</span> });
      const lay = (element: Element, width: number) => act(() => (element as Measured).__reactLayoutHandler?.({ nativeEvent: { layout: { x: 0, y: 0, width, height: 28 } } }));
      lay(byId(container, 'frame')!, 358);
      const slot = byId(container, 'controls')!.parentElement!;
      const end = slot.parentElement!;
      lay(slot, metaWidth);
      lay(end.lastElementChild!, 28);
      return byId(container, 'frame.header')!.lastElementChild!.contains(byId(container, 'controls')) && byId(container, 'frame.header')!.style.flexWrap === 'wrap' ? 'beneath' : 'beside';
    };
    expect(metaPlace(250)).toBe('beneath');
    // Limits: "Plans and resets" leaves its title room enough.
    expect(metaPlace(98)).toBe('beside');
    expect(metaPlace(250, 'plain')).toBe('beside');
  });

  it('keeps a plain header’s wrapped caption clear of the body beneath it, as a caption placed below is (USAGE-DESIGN-R4-1208)', () => {
    // Usage at 390: "what it bought" wrapped under "Project ledger" and sat on the ledger's first row, 0 px apart.
    type Measured = HTMLElement & { __reactLayoutHandler: (event: { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } }) => void };
    const gap = (root: ParentNode) => byId(root, 'frame.header')!.style.paddingBottom;
    const below = gap(mount({ frameStyle: 'plain', sourcePlacement: 'below', source: 'what it bought' }).container);
    expect(below).not.toBe('0px');
    const fit = mount({ frameStyle: 'plain', sourcePlacement: 'fit', source: 'what it bought' });
    act(() => (byId(fit.container, 'frame') as Measured).__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width: 326, height: 200 } } }));
    act(() => (byId(fit.container, 'frame.sourceSlot') as Measured).__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 28, width: 120, height: 18 } } }));
    expect(byId(fit.container, 'frame.header')!.contains(byId(fit.container, 'frame.source'))).toBe(true);
    expect(gap(fit.container)).toBe(below);
    // A phone holds no caption line (owner 2026-12-14), so a header whose caption has not arrived adds no room under it.
    expect(gap(mount({ frameStyle: 'plain', sourcePlacement: 'fit', source: undefined, sourceHeld: true }).container)).toBe('0px');
    // On the title's line the caption shares the header's height: no room is added under it.
    expect(gap(mount({ frameStyle: 'plain', sourcePlacement: 'fit', source: 'what it bought' }).container)).toBe('0px');
  });

  it('holds the line under the title for a source its body names later, so the header keeps its height when it arrives', () => {
    // Usage at 390: "Last 7 days" arrives with the body; the declared caption keeps its line from the first paint.
    const held = mount({ sourcePlacement: 'below', source: undefined, sourceHeld: true });
    const line = byId(held.container, 'frame.source.held');
    expect(line).not.toBeNull();
    expect(line!.getAttribute('aria-hidden')).toBe('true');
    expect(byId(held.container, 'frame.titleBlock')!.children).toHaveLength(1);
    // Once named, the source takes that line; beside the title (wide) nothing is held, since the title line holds it.
    const named = mount({ sourcePlacement: 'below', source: 'Last 7 days', sourceHeld: true });
    expect(byId(named.container, 'frame.source.held')).toBeNull();
    expect(byId(named.container, 'frame.source')!.textContent).toBe('Last 7 days');
    const inline = mount({ source: undefined, sourceHeld: true });
    expect(byId(inline.container, 'frame.source.held')).toBeNull();
    // Undeclared, an absent source keeps no line.
    expect(byId(mount({ sourcePlacement: 'below', source: undefined }).container, 'frame.source.held')).toBeNull();
  });

  it('holds no line for a phone caption its body names later (owner 2026-12-14): a fitting caption needs none', () => {
    // Usage cold at 390: a held line under the title stayed as 22 px of blank room once a short caption settled on the
    // title line, which a page resized from desktop never had. The caption arrives with its body; only one that wraps
    // grows the header, once.
    expect(byId(mount({ sourcePlacement: 'fit', source: undefined, sourceHeld: true }).container, 'frame.source.held')).toBeNull();
    expect(byId(mount({ sourcePlacement: 'fit', source: undefined }).container, 'frame.source.held')).toBeNull();
    expect(byId(mount({ sourcePlacement: 'fit', source: 'Last 7 days', sourceHeld: true }).container, 'frame.source')!.textContent).toBe('Last 7 days');
  });

  it('draws a widget card on one identity line (mark · title · source · meta · controls) and stacks only an item card', () => {
    // A glance on Home or a Board (atmosphere lab, berthd): the mark sits on the title's line, and so do its controls.
    for (const placement of ['home', 'board'] as const) {
      const widget = mount({ placement });
      expect(byId(widget.container, 'frame.header')!.style.flexDirection).toBe('row');
      expect(byId(widget.container, 'frame.titleBlock')!.style.flexDirection).toBe('row');
    }
    // A Collection item card (lab store `y:card`) keeps its identity row above a full-width title.
    const item = mount({ anatomy: 'item' });
    expect(byId(item.container, 'frame.header')!.style.flexDirection).toBe('column-reverse');
    expect(byId(item.container, 'frame.titleBlock')!.style.flexDirection).toBe('column');
  });

  it("ends a card's meta on the content edge when it has no controls, and steps it aside by one gap when it has", () => {
    const metaBox = (root: ParentNode) => byId(root, 'frame-meta')!.parentElement!;
    const bare = mount({ placement: 'home', meta: <Text testID="frame-meta">last 24 h</Text>, accessory: undefined });
    const slotAfter = (root: ParentNode) => metaBox(root).nextElementSibling as HTMLElement | null;
    // The card keeps its (empty) controls box, but it takes no room: no gap, no margin before it.
    expect(slotAfter(bare.container)?.style.marginLeft ?? '').toBe('');
    expect(metaBox(bare.container).parentElement!.style.gap ?? '').toBe('');
    const withMenu = mount({ placement: 'home', meta: <Text testID="frame-meta">last 24 h</Text> });
    expect(slotAfter(withMenu.container)!.style.marginLeft).toBe(`${HAPPIER_WIDGET_FRAME_METRICS.headerGapPx}px`);
  });

  it('aligns body and header on the placement inset: a card keeps its padding, plain lines up with the page', () => {
    const card = mount();
    const plain = mount({ frameStyle: 'plain' });
    const headerOf = (root: ParentNode) => byId(root, 'frame.header')!;
    expect(headerOf(card.container).style.paddingLeft).toBe(`${HAPPIER_WIDGET_FRAME_METRICS.cardInsetPx}px`);
    expect(headerOf(plain.container).style.paddingLeft).toBe(`${HAPPIER_WIDGET_FRAME_METRICS.plainInsetPx}px`);
    expect(byId(card.container, 'frame.body')!.style.paddingLeft).toBe(`${HAPPIER_WIDGET_FRAME_METRICS.cardInsetPx}px`);
  });

  it("stands a card's first line as far down from its edge as in from its side; mark and controls centre on that line (owner 2026-11-11)", () => {
    // Owner 04: "QA33 pull request 2" sat far lower than its left inset because the 32 pt identity row centred a
    // 20 pt title in it. The mark and the ⋯ keep their boxes, centred on the title's line without growing it.
    const line = Number(resolveHappierPageTextStyle('sectionTitle', null).lineHeight);
    const slack = (HAPPIER_WIDGET_FRAME_METRICS.identityRowPx - line) / 2;
    for (const props of [{}, { anatomy: 'item' as const, mark: undefined }]) {
      const card = mount(props);
      const header = byId(card.container, 'frame.header')!;
      expect(header.style.paddingTop).toBe(header.style.paddingLeft);
      expect(header.style.alignItems).toBe('flex-start');
      const slots = [...header.children].map((node) => node as HTMLElement)
        .filter((node) => node.getAttribute('data-testid') !== 'frame.titleBlock');
      expect(slots.length).toBeGreaterThan(0);
      for (const slot of slots) {
        expect(slot.style.minHeight).toBe(`${HAPPIER_WIDGET_FRAME_METRICS.identityRowPx}px`);
        expect(slot.style.marginTop).toBe(`${-slack}px`);
        expect(slot.style.marginBottom).toBe(`${-slack}px`);
      }
      card.unmount();
    }
  });

  it('draws a move handle before the mark, and keeps a header for a frame that has only one', () => {
    const framed = mount({ leading: <Text testID="grip">grip</Text> });
    const header = byId(framed.container, 'frame.header')!;
    expect(header.textContent!.indexOf('grip')).toBeLessThan(header.textContent!.indexOf('mark'));
    const only = mount({ title: null, mark: undefined, meta: undefined, accessory: undefined, leading: <Text testID="grip">grip</Text> });
    expect(byId(only.container, 'frame.header')).not.toBeNull();
  });

  it('draws the meta compact below the narrowing width, so the title keeps its room', () => {
    const limit = HAPPIER_WIDGET_FRAME_METRICS.sourceHiddenBelowPx;
    expect(resolveHappierWidgetFrameMeta({ widthPx: limit - 1, meta: 'Refreshing…', compactMeta: '◌' })).toBe('◌');
    expect(resolveHappierWidgetFrameMeta({ widthPx: limit, meta: 'Refreshing…', compactMeta: '◌' })).toBe('Refreshing…');
    expect(resolveHappierWidgetFrameMeta({ widthPx: limit - 1, meta: 'as of 10:42' })).toBe('as of 10:42');
  });

  it('lets the source leave before the title truncates: hidden only below the narrowing width', () => {
    const limit = HAPPIER_WIDGET_FRAME_METRICS.sourceHiddenBelowPx;
    expect(isHappierWidgetFrameSourceShown(null)).toBe(true);
    expect(isHappierWidgetFrameSourceShown(limit)).toBe(true);
    expect(isHappierWidgetFrameSourceShown(limit - 1)).toBe(false);
  });

  it('draws a bound source from its descriptor: the binding glyph, the line, and the full phrase as its accessible name', () => {
    const followed = mount({
      source: { binding: 'follow', text: 'happier', accessibilityLabel: 'Following group · happier' },
      renderSourceGlyph: (binding) => <Text testID={`glyph-${binding}`}>g</Text>,
    });
    const line = byId(followed.container, 'frame.source')!;
    expect(line.getAttribute('aria-label')).toBe('Following group · happier');
    expect(byId(followed.container, 'glyph-follow')).not.toBeNull();
    expect(line.textContent).toContain('happier');
    // A plugin frame passes no glyph adapter: the frame draws the pin itself.
    const pinned = mount({ source: { binding: 'pin', text: 'website · main' } });
    expect(byId(pinned.container, 'frame.source.glyph')).not.toBeNull();
    expect(byId(pinned.container, 'frame.source')!.getAttribute('aria-label')).toBe('website · main');
  });

  it('keeps a bound source narrow by its short text, and lets it leave when it has none', () => {
    const limit = HAPPIER_WIDGET_FRAME_METRICS.sourceHiddenBelowPx;
    const followed = { binding: 'follow' as const, text: 'Following group · happier', compactText: 'happier' };
    expect(resolveHappierWidgetFrameSourceText({ widthPx: limit, source: followed })).toBe('Following group · happier');
    expect(resolveHappierWidgetFrameSourceText({ widthPx: limit - 1, source: followed })).toBe('happier');
    expect(resolveHappierWidgetFrameSourceText({ widthPx: limit - 1, source: { binding: 'pin', text: 'website · main' } })).toBeNull();
  });

  it('falls back to a compact source below the narrowing width instead of hiding it, when the widget supplies one', () => {
    const limit = HAPPIER_WIDGET_FRAME_METRICS.sourceHiddenBelowPx;
    expect(resolveHappierWidgetFrameSource({ widthPx: limit - 1, source: 'Following group · happier', compactSource: 'happier' })).toBe('happier');
    expect(resolveHappierWidgetFrameSource({ widthPx: limit, source: 'Following group · happier', compactSource: 'happier' })).toBe('Following group · happier');
    // Without a compact form, the source still leaves before the title truncates.
    expect(resolveHappierWidgetFrameSource({ widthPx: limit - 1, source: 'Note' })).toBeNull();
  });

  it('stands a state line on the body edge the frame already draws, never a second collection inset', () => {
    // A one-sentence empty note in a widget body ("No runs recorded today") lines up with the body's
    // titles and figures; the frame's body inset is the only inset.
    const view = mount({ children: <HappierStateLine testID="note"><Text>No runs recorded today</Text></HappierStateLine> });
    const line = byId(view.container, 'note')!;
    expect(line.style.paddingLeft).toBe('0px');
    expect(line.style.paddingRight).toBe('0px');
    view.unmount();
    // Outside a widget body the line keeps its collection-row inset.
    const loose = mountThroughReactNativeWeb(<HappierStateLine testID="loose"><Text>Nothing yet</Text></HappierStateLine>);
    expect(byId(loose.container, 'loose')!.style.paddingLeft).not.toBe('0px');
    loose.unmount();
  });

  it('measures its header width only for an anatomy that reads it (ui-refinements r15 P2 #2)', () => {
    // A connected-account card (item anatomy, or an explicit caption below) draws its full source and meta under the
    // title and has no row controls or fitting caption: nothing reads the header width, so nothing listens for it.
    const listenerFor = (props: Partial<HappierWidgetFrameProps>) => {
      let listening: boolean | undefined;
      const view = mount({
        ...props,
        renderMaterialSurface: (input) => {
          listening = input.onLayout !== undefined;
          return <View testID={input.testID} style={input.style as never}>{input.children}</View>;
        },
      });
      view.unmount();
      return listening;
    };
    expect(listenerFor({ anatomy: 'item' })).toBe(false);
    expect(listenerFor({ sourcePlacement: 'below' })).toBe(false);
    // Row controls, a fitting caption and an inline source still read it.
    expect(listenerFor({ anatomy: 'row' })).toBe(true);
    expect(listenerFor({ sourcePlacement: 'fit' })).toBe(true);
    expect(listenerFor({ sourcePlacement: 'inline' })).toBe(true);
  });
});
