import * as React from 'react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { Tabs } from './Tabs.js';

const SOURCE_TABS = [
  'Occurrences', 'Stack trace', 'Breadcrumbs', 'Tags', 'Replays',
  'Attachments', 'Similar issues', 'Merged issues', 'User feedback', 'Activity',
] as const;

function tabStrip(value: string): React.ReactElement {
  const context = createSurfaceContext();
  return (
    <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <Tabs value={value} onValueChange={() => {}} ariaLabel="Issue detail" testID="detail-tabs">
        {SOURCE_TABS.map((title) => (
          <Tabs.Item key={title} value={title} title={title}>
            <React.Fragment>{`${title} content`}</React.Fragment>
          </Tabs.Item>
        ))}
      </Tabs>
    </PluginUiProvider>
  );
}

function mountTabStrip(value = 'Occurrences'): ReturnType<typeof mountThroughReactNativeWeb> {
  return mountThroughReactNativeWeb(tabStrip(value));
}

function scrollableAncestorsOf(element: Element, root: Element): HTMLElement[] {
  const scrollers: HTMLElement[] = [];
  let current: Element | null = element.parentElement;
  while (current !== null && root.contains(current)) {
    if (/auto|scroll/u.test(getComputedStyle(current).overflowX)) scrollers.push(current as HTMLElement);
    current = current.parentElement;
  }
  return scrollers;
}

describe('Tabs horizontal overflow', () => {
  it('keeps the trigger strip on one line inside a single horizontal scroller', () => {
    const mount = mountTabStrip();
    const tablist = mount.container.querySelector<HTMLElement>('[role="tablist"]');
    expect(tablist).not.toBeNull();

    // A wrapped strip reflows the panel below it every time a source adds or
    // removes a tab, so the strip scrolls instead of wrapping.
    expect(getComputedStyle(tablist!).flexWrap).toBe('nowrap');

    const scrollers = scrollableAncestorsOf(tablist!, mount.container);
    expect(scrollers.length).toBe(1);
    expect(getComputedStyle(scrollers[0]!).overflowY).toBe('hidden');

    // Every trigger stays a direct child of the tablist, so the scroller does
    // not break the tab-to-tablist ownership assistive technology relies on.
    const triggers = Array.from(tablist!.children);
    expect(triggers.every((child) => child.getAttribute('role') === 'tab')).toBe(true);
    expect(triggers.length).toBe(SOURCE_TABS.length);

    // In a row that never wraps, a flexible trigger is compressed until its
    // label is unreadable; the scroller, not the trigger, absorbs the overflow.
    for (const trigger of triggers) expect(getComputedStyle(trigger).flexShrink).toBe('0');
    mount.unmount();
  });

  describe('the selected tab in a narrow pane', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    // jsdom has no layout engine or ResizeObserver: the test supplies the browser's geometry (each trigger's offset
    // box) and delivers RNW's own layout events. The strip, its scroller and React Native Web's measurement stay real.
    const TAB_WIDTH = 90;
    const TAB_PITCH = 100;
    const PANE_WIDTH = 386;
    const deliverLayout = (node: Element, width: number) => {
      const handler = Reflect.get(node, '__reactLayoutHandler') as ((event: unknown) => void) | undefined;
      expect(handler).toBeDefined();
      handler!({ nativeEvent: { layout: { x: 0, y: 0, width, height: 36 } } });
    };
    const layOut = (mount: ReturnType<typeof mountThroughReactNativeWeb>) => {
      const tablist = mount.container.querySelector<HTMLElement>('[role="tablist"]')!;
      Array.from(tablist.children).forEach((trigger, index) => {
        Object.defineProperties(trigger, {
          offsetLeft: { configurable: true, value: index * TAB_PITCH },
          offsetWidth: { configurable: true, value: TAB_WIDTH },
        });
      });
      const scroller = scrollableAncestorsOf(tablist, mount.container)[0]!;
      const scroll = vi.fn();
      Object.defineProperty(scroller, 'scroll', { configurable: true, value: scroll });
      act(() => {
        deliverLayout(scroller, PANE_WIDTH);
        deliverLayout(tablist, SOURCE_TABS.length * TAB_PITCH - (TAB_PITCH - TAB_WIDTH));
      });
      return scroll;
    };
    const settle = () => act(async () => { await vi.runAllTimersAsync(); });

    it('scrolls a chosen tab past the pane edge fully into view, and leaves a visible one where it is', async () => {
      const mount = mountTabStrip();
      const scroll = layOut(mount);
      await settle();
      expect(scroll).not.toHaveBeenCalled();

      await mount.render(tabStrip('Activity'));
      await settle();
      const left = (scroll.mock.calls.at(-1)?.[0] as { left?: number } | undefined)?.left;
      expect(left).toBeDefined();
      const activity = SOURCE_TABS.indexOf('Activity') * TAB_PITCH;
      expect(left!).toBeLessThanOrEqual(activity);
      expect(left! + PANE_WIDTH).toBeGreaterThanOrEqual(activity + TAB_WIDTH);
      mount.unmount();
    });

    it('opens on a selected tab past the pane edge already in view', async () => {
      const mount = mountTabStrip('User feedback');
      const scroll = layOut(mount);
      await settle();
      const left = (scroll.mock.calls.at(-1)?.[0] as { left?: number } | undefined)?.left;
      const feedback = SOURCE_TABS.indexOf('User feedback') * TAB_PITCH;
      expect(left).toBeDefined();
      expect(left!).toBeLessThanOrEqual(feedback);
      expect(left! + PANE_WIDTH).toBeGreaterThanOrEqual(feedback + TAB_WIDTH);
      mount.unmount();
    });
  });
});
