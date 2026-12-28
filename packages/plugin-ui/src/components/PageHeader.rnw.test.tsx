import { Pressable, Text, View } from 'react-native';
import { act, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { PageHeader } from './PageHeader.js';
import { HappierPageHeader } from '../presentation/layout/PageHeader.js';
import type { HappierLayoutChangeEvent } from '../presentation/portableTypes.js';
import { HAPPIER_PAGE_METRICS } from '../presentation/layout/pageMetrics.js';
import { HAPPIER_PAGE_TEXT } from '../presentation/layout/pageText.js';
import { HappierPageCountLine } from '../presentation/layout/PageCountLine.js';
import { HappierText } from '../presentation/text/Text.js';

describe('public PageHeader composition', () => {
  it("draws the page's count line from the plugin's own counts, exactly as a core main screen draws it", () => {
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <PageHeader testID="apps" title="Apps" description="What runs here." count={['12 apps', null, '', '3 failing']} />
      <HappierPageCountLine testID="core" parts={['12 apps', '3 failing']} />
    </PluginUiProvider>);
    try {
      const line = view.container.querySelector<HTMLElement>('[data-testid="apps:count"]');
      const core = view.container.querySelector<HTMLElement>('[data-testid="core"]')!;
      expect(line?.textContent).toBe('12 apps · 3 failing');
      // One owner: the plugin's line is the core line, face for face.
      for (const property of ['font-size', 'line-height', 'font-weight', 'font-family', 'color', 'font-variant-numeric'] as const) {
        expect(getComputedStyle(line!).getPropertyValue(property)).toBe(getComputedStyle(core).getPropertyValue(property));
      }
    } finally { view.unmount(); }
  });

  it('lets a count that needs the person speak in its tone, the rest of the line staying quiet', () => {
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <PageHeader testID="checks" title="Checks" count={['7 checks', { text: '1 down', tone: 'danger' }, { text: '1 slow', tone: 'warning' }]} />
      <HappierText testID="danger" tone="danger">x</HappierText>
      <HappierText testID="warning" tone="warning">x</HappierText>
    </PluginUiProvider>);
    try {
      const line = view.container.querySelector<HTMLElement>('[data-testid="checks:count"]')!;
      expect(line.textContent).toBe('7 checks · 1 down · 1 slow');
      const ink = (testID: string) => getComputedStyle(view.container.querySelector(`[data-testid="${testID}"]`)!).color;
      const spoken = [...line.querySelectorAll<HTMLElement>('*')].filter((node) => node.textContent === '1 down' || node.textContent === '1 slow');
      expect(spoken.map((node) => getComputedStyle(node).color)).toEqual([ink('danger'), ink('warning')]);
      expect(getComputedStyle(line).color).not.toBe(ink('danger'));
    } finally { view.unmount(); }
  });

  it('keeps the count line out until a count is reported, and holds its place while counts are read', () => {
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <PageHeader testID="none" title="Apps" description="What runs here." count={[null, '']} />
      <PageHeader testID="pending" title="Apps" description="What runs here." count={[]} countPending />
    </PluginUiProvider>);
    try {
      expect(view.container.querySelector('[data-testid="none:count"]')).toBeNull();
      const pending = view.container.querySelector('[data-testid="pending"]')!;
      expect(pending.querySelector('[aria-hidden="true"]')?.textContent).toBe(' ');
    } finally { view.unmount(); }
  });

  it.each([[undefined, false], ['hang', true]] as const)('with actionsLayout %s the mark hangs from the title line: %s', (actionsLayout, hanging) => {
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <PageHeader testID="header" title="Machine" actionsLayout={actionsLayout} description="One purpose line."
        leading={<View testID="mark" />} actions={<Text>Act</Text>} />
    </PluginUiProvider>);
    try {
      const header = view.container.querySelector('[data-testid="header"]')!;
      const heights: string[] = [];
      for (let node = view.container.querySelector('[data-testid="mark"]')!.parentElement!; node !== header; node = node.parentElement!) {
        heights.push(getComputedStyle(node).height);
      }
      const controlLine = Math.max(HAPPIER_PAGE_TEXT.pageTitle.lineHeight, HAPPIER_PAGE_METRICS.controlHeightPx);
      expect(heights.includes(`${controlLine}px`)).toBe(hanging);
    } finally { view.unmount(); }
  });

  it('copies a mono fact whole on tap, says Copied in its place, and keeps the full value named', async () => {
    const context = createSurfaceContext();
    const written: string[] = [];
    const value = '/home/person/projects/happier/apps/ui/sources/components/ui/layout';
    const view = mountThroughReactNativeWeb(<PluginUiProvider
      hostApi={createHostApiStub(context, { writeClipboard: async (text: string) => { written.push(text); } })} context={context}>
      <PageHeader title="Machine" leading={<View />} meta={[{ key: 'path', text: value, mono: true }]} />
    </PluginUiProvider>);
    try {
      const fact = view.container.querySelector<HTMLElement>(`[aria-label="${value}"]`)!;
      expect(fact).not.toBeNull();
      await act(async () => { fact.click(); });
      expect(written).toEqual([value]);
      expect(view.container.textContent).toContain('Copied');
    } finally { view.unmount(); }
  });

  it.each([undefined, 'centered'] as const)('retains an open, focused action across measured wrapping (%s compact presentation)', compactPresentation => {
    function Menu() {
      const [open, setOpen] = useState(false);
      return <Pressable testID="menu" accessibilityRole="button" aria-expanded={open} onPress={() => setOpen(current => !current)}>
        <Text>{open ? 'Open menu' : 'Closed menu'}</Text>
      </Pressable>;
    }
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <PageHeader testID="header" title="Prepare the release" compactPresentation={compactPresentation}
        description="Review before publishing." leading={<View />} meta={[{ key: 'machine', text: 'Development machine' }]}
        actions={<Menu />} />
    </PluginUiProvider>);
    // Like the neighboring layout-owner tests, deliver platform measurement to RNW's real handler;
    // jsdom supplies no ResizeObserver. No header decisions or React state are substituted.
    const handler = (node: Element) => Reflect.get(node, '__reactLayoutHandler') as ((event: HappierLayoutChangeEvent) => void) | undefined;
    const header = view.container.querySelector<HTMLElement>('[data-testid="header"]')!;
    const layout = (node: Element, width: number, height: number) => act(() => handler(node)!({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }));
    const measuredAncestors = (node: Element) => {
      const boxes: Element[] = [];
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (handler(parent)) boxes.push(parent);
        if (parent === header) break;
      }
      return boxes;
    };
    const titleBoxes = () => measuredAncestors(header.querySelector('[role="heading"]')!);
    const menu = view.container.querySelector<HTMLElement>('[data-testid="menu"]')!;
    try {
      layout(header, 800, 100);
      layout(titleBoxes()[0]!, 300, 30);
      layout(measuredAncestors(menu)[0]!, 300, 34);
      layout(titleBoxes().at(-2)!, 800, 60);
      act(() => { menu.click(); menu.focus(); });
      expect(menu.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(menu);
      for (const width of [400, 800]) {
        layout(header, width, 100);
        const identity = titleBoxes().at(-2);
        if (identity) layout(identity, width, 60);
        expect(view.container.querySelector('[data-testid="menu"]')).toBe(menu);
        expect(document.activeElement).toBe(menu);
        expect(menu.getAttribute('aria-expanded')).toBe('true');
      }
      act(() => menu.click());
      expect(menu.getAttribute('aria-expanded')).toBe('false');
    } finally {
      view.unmount();
    }
  });

  it('keeps focus on a source link as completion adds a fact and the facts wrap', async () => {
    const context = createSurfaceContext();
    const hostApi = createHostApiStub(context);
    const open = () => {};
    const header = (finished: boolean) => <PluginUiProvider hostApi={hostApi} context={context}>
      <HappierPageHeader testID="run" title="Publish" meta={[
        { key: 'started', text: 'Started at 10:00', testID: 'started' },
        { key: 'source', text: 'Source session', onPress: open, testID: 'source' },
        ...(finished ? [{ key: 'finished', text: 'Finished at 10:10', testID: 'finished' }] : []),
      ]} />
    </PluginUiProvider>;
    const view = mountThroughReactNativeWeb(header(false));
    try {
      const fact = (id: string) => view.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
      const link = fact('source').querySelector<HTMLElement>('[role="link"]')!;
      act(() => link.focus());
      expect(document.activeElement).toBe(link);

      await view.render(header(true));
      expect(document.activeElement).toBe(link);
      const lineRoom = fact('source').parentElement!.parentElement!;
      const layout = (node: HTMLElement, width: number, y = 0) => act(() => {
        const handler = Reflect.get(node, '__reactLayoutHandler') as (event: HappierLayoutChangeEvent) => void;
        handler({ nativeEvent: { layout: { x: 0, y, width, height: 20 } } });
      });
      // Supply the viewport geometry at the DOM boundary that jsdom does not lay out.
      for (const [id, top] of [['started', 0], ['source', 0], ['finished', 20]] as const) {
        const node = fact(id);
        Object.defineProperties(node, { offsetTop: { get: () => top }, offsetHeight: { get: () => 20 } });
        layout(node, 85);
      }
      layout(lineRoom, 180);
      expect(fact('source').querySelector('[role="link"]')).toBe(link);
      expect(document.activeElement).toBe(link);
      const separator = (id: string) => [...fact(id).children].find(node => node.textContent === '·')!;
      expect(getComputedStyle(separator('started')).opacity).not.toBe('0');
      expect(getComputedStyle(separator('source')).opacity).toBe('0');
    } finally { view.unmount(); }
  });

  it('moves a hanging header\'s controls after the identity once they would squeeze out the name', () => {
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <PageHeader testID="header" title="NLDW3-5-36-33" actionsLayout="hang" description="One purpose line."
        leading={<View />} actions={<View testID="controls" />} />
    </PluginUiProvider>);
    const handler = (node: Element) => Reflect.get(node, '__reactLayoutHandler') as ((event: HappierLayoutChangeEvent) => void) | undefined;
    const layout = (node: Element | undefined, width: number, height: number) => {
      if (node && handler(node)) act(() => handler(node)!({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }));
    };
    const header = view.container.querySelector<HTMLElement>('[data-testid="header"]')!;
    const measured = (node: Element) => {
      const boxes: Element[] = [];
      for (let parent = node.parentElement; parent && parent !== header; parent = parent.parentElement) if (handler(parent)) boxes.push(parent);
      return boxes;
    };
    const controls = () => view.container.querySelector('[data-testid="controls"]')!;
    const identityColumn = () => measured(header.querySelector('[role="heading"]')!).at(-1);
    const actionsBelow = () => view.container.querySelector('[data-testid="header-actions-below"]');
    try {
      layout(header, 900, 120);
      layout(measured(controls())[0], 280, 34);
      layout(identityColumn(), 760, 60);
      expect(actionsBelow()).toBeNull();
      layout(header, 390, 120);
      layout(identityColumn(), 318, 60);
      layout(measured(header.querySelector('[role="heading"]')!)[0], 220, 30);
      layout(measured(controls())[0], 280, 34);
      layout(identityColumn(), 318, 60);
      expect(actionsBelow()).not.toBeNull();
      expect(view.container.querySelector('[role="heading"]')?.textContent).toBe('NLDW3-5-36-33');
    } finally {
      view.unmount();
    }
  });

  it('keeps the purpose and facts under a title-only mark row before controls that wrap beneath (OWNER-UI-1115B B3)', () => {
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <HappierPageHeader testID="header" title="NLDW6-3-11-20 · 2e0f" actionsLayout="hang" markSpan="title" description="Short on memory. Swapping for 2 h."
        meta={[{ key: 'presence', text: 'Online' }]} leading={<View />} actions={<View testID="controls" />} />
    </PluginUiProvider>);
    const handler = (node: Element) => Reflect.get(node, '__reactLayoutHandler') as ((event: HappierLayoutChangeEvent) => void) | undefined;
    const layout = (node: Element | null | undefined, width: number, height: number) => {
      if (node && handler(node)) act(() => handler(node)!({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }));
    };
    const header = view.container.querySelector<HTMLElement>('[data-testid="header"]')!;
    const measured = (node: Element) => {
      const boxes: Element[] = [];
      for (let parent = node.parentElement; parent && parent !== header; parent = parent.parentElement) if (handler(parent)) boxes.push(parent);
      return boxes;
    };
    const controls = () => view.container.querySelector('[data-testid="controls"]')!;
    const identityColumn = () => measured(header.querySelector('[role="heading"]')!).at(-1);
    try {
      layout(header, 900, 120);
      layout(measured(controls())[0], 280, 34);
      layout(identityColumn(), 760, 30);
      layout(header, 390, 160);
      layout(identityColumn(), 318, 30);
      layout(measured(header.querySelector('[role="heading"]')!)[0], 220, 30);
      layout(measured(controls())[0], 280, 34);
      layout(identityColumn(), 318, 30);
      layout(view.container.querySelector('[data-testid="header-supporting"]'), 358, 50);
      const below = view.container.querySelector<HTMLElement>('[data-testid="header-actions-below"]');
      expect(below).not.toBeNull();
      // The controls start under the sentence and facts (30 title + 50 text), never over them.
      expect(Number.parseFloat(below!.style.top)).toBeGreaterThanOrEqual(80);
    } finally {
      view.unmount();
    }
  });

  it('shows a column summary after the identity row and retains an actionable control', () => {
    const context = createSurfaceContext();
    let refreshed = false;
    const view = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <PageHeader testID="header" title="Personal" compactPresentation="centered" detailsPlacement="column" details={<Text testID="summary">2 accounts need attention</Text>} actions={<Pressable accessibilityRole="button" testID="refresh" onPress={() => { refreshed = true; }}><Text>Refresh</Text></Pressable>} />
    </PluginUiProvider>);
    try {
      expect(view.container.querySelector('[data-testid="summary"]')?.textContent).toBe('2 accounts need attention');
      expect(view.container.querySelector('[data-testid="header-title-row"] [data-testid="summary"]')).toBeNull();
      act(() => view.container.querySelector<HTMLElement>('[data-testid="refresh"]')?.click());
      expect(refreshed).toBe(true);
    } finally {
      view.unmount();
    }
  });
  it('draws the leading mark in the page header mark slot and keeps a control line before controls arrive', () => {
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <PageHeader testID="header" title="Plugin Inspector" description="Inspect plugins." leading={<View testID="mark" />} />
    </PluginUiProvider>);
    try {
      const slot = view.container.querySelector<HTMLElement>('[data-testid="mark"]')!.parentElement!;
      expect(getComputedStyle(slot).width).toBe(`${HAPPIER_PAGE_METRICS.pageHeaderMarkSlotPx}px`);
      expect(getComputedStyle(slot).height).toBe(`${HAPPIER_PAGE_METRICS.pageHeaderMarkSlotPx}px`);
      // No controls yet, yet the title line already holds a control's height (the chip arrives later).
      const titleRow = view.container.querySelector<HTMLElement>('[data-testid="header-title-row"]')!;
      const heights = Array.from(titleRow.querySelectorAll<HTMLElement>('div')).map(node => getComputedStyle(node).minHeight);
      expect(heights).toContain(`${HAPPIER_PAGE_METRICS.controlHeightPx}px`);
    } finally {
      view.unmount();
    }
  });
});
