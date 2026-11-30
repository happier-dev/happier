import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Platform, StyleSheet } from 'react-native';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createLayoutChangeEvent, createNativeScrollEvent } from '@/dev/testkit/fixtures/nativeEventFixtures';
import { useHorizontalScrollEdgeMask } from './useHorizontalScrollEdgeMask';

const originalPlatform = Platform.OS;
beforeEach(() => { Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' }); });
afterEach(async () => {
  await standardCleanup();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
});

describe('horizontal bar edge masks', () => {
  const items = Array.from({ length: 7 }, (_, index) => ({ x: index * 46, width: 44 }));
  const getItems = () => items;
  const scroll = (x: number) => createNativeScrollEvent({ contentOffset: { x, y: 0 },
    layoutMeasurement: { width: 203, height: 44 }, contentSize: { width: 320, height: 44 },
    contentInset: { top: 0, left: 0, right: 0, bottom: 0 }, zoomScale: 1 });
  const maskImage = (style: ReturnType<typeof useHorizontalScrollEdgeMask>['scrollerStyle']) =>
    (StyleSheet.flatten(style) as Readonly<{ maskImage?: string }> | undefined)?.maskImage;

  it('updates the existing mask from trailing to leading cut items as the person scrolls', async () => {
    const hook = await renderHook(() => useHorizontalScrollEdgeMask({ fadePx: 18, getItems }));
    await act(async () => {
      hook.getCurrent().onViewportLayout(createLayoutChangeEvent({ x: 0, y: 0, width: 203, height: 44 }));
      hook.getCurrent().onContentSizeChange(320, 44);
    });
    expect(maskImage(hook.getCurrent().scrollerStyle)).toContain('black 182px, transparent 184px');
    await act(async () => { hook.getCurrent().onScroll(scroll(117)); });
    expect(maskImage(hook.getCurrent().scrollerStyle)).toContain('transparent 19px, black 21px');
    expect(maskImage(hook.getCurrent().scrollerStyle)).toContain('black 100%, black 100%');
    await act(async () => { hook.getCurrent().onScroll(scroll(0)); });
    expect(maskImage(hook.getCurrent().scrollerStyle)).toContain('black 182px, transparent 184px');
  });

  it('publishes no render for repeated geometry and scroll events with the same mask', async () => {
    let renders = 0;
    const hook = await renderHook(() => {
      renders++;
      return useHorizontalScrollEdgeMask({ fadePx: 18, getItems });
    });
    await act(async () => { hook.getCurrent().onScroll(scroll(40)); });
    // Settle React's first no-op state-update bailout before observing sustained idle publication.
    await act(async () => { hook.getCurrent().onScroll(scroll(40)); });
    const settled = renders;
    for (let index = 0; index < 10; index++) {
      await act(async () => { hook.getCurrent().onScroll(scroll(40)); });
    }
    expect(renders - settled).toBe(0);
  });
});
