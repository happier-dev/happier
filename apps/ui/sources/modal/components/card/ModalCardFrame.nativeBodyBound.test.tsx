import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import Yoga from 'yoga-layout';

import { renderScreen } from '@/dev/testkit';
import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

const viewport = vi.hoisted(() => ({ width: 390, height: 844 }));

// An iPhone-sized native window: the card owner sizes its sheet from it.
installPopoverCommonModuleMocks({
  reactNative: async () => {
    const { createReactNativeNativeMock } =
      await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock(
      { platformOS: 'ios' },
      {
        useWindowDimensions: () => viewport,
        Dimensions: { get: () => ({ ...viewport, scale: 1, fontScale: 1 }) },
      },
    );
  },
});

const { ModalCardFrame } = await import('./ModalCardFrame');
const { ItemList } = await import('@/components/ui/lists/ItemList');

function flattenStyle(style: unknown): Record<string, unknown> {
  if (!style) return {};
  if (Array.isArray(style))
    return style.reduce<Record<string, unknown>>(
      (acc, entry) => ({ ...acc, ...flattenStyle(entry) }),
      {},
    );
  return typeof style === 'object' ? (style as Record<string, unknown>) : {};
}

// NATIVE-AUDIT-1109: a native ScrollView lays its content out with unbounded height. The phone Customize (Bar)
// sheet's own row list therefore never got a height, never scrolled, and its last row (Settings) stayed clipped.
describe('ModalCardFrame body on native', () => {
  it('leaves a catalog as the only native scroll owner', async () => {
    const screen = await renderScreen(<ModalCardFrame presentation="fullscreen" scrollHost="body" bodyScroll="none">
      {React.createElement('Catalog')}
    </ModalCardFrame>);
    expect(screen.findAllByType('ScrollView')).toHaveLength(0);
  });
  it.each(['body', 'bounded'] as const)(
    'hands content that owns its scrolling exactly the %s card body, so its last row is reachable',
    async (scrollHost) => {
      const screen = await renderScreen(
        <ModalCardFrame
          presentation="sheet"
          scrollHost={scrollHost}
          bodyScroll="none"
          title="Bar"
          dimensions={{ size: 'lg' }}
        >
          {React.createElement('RowList')}
        </ModalCardFrame>,
      );
      const body = () => screen.findHostByTestId('modal-card-body-viewport')!;
      act(() =>
        body().props.onLayout?.({
          nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 612 } },
        }),
      );
      // The one scroller is the content's own list: the body stays still and bounds it to its own height,
      // exactly for a fixed-height body (iOS QA: under a mere cap the list stayed 1122 pt in a 522 pt body).
      expect(screen.findAllByType('ScrollView')).toHaveLength(0);
      const content = flattenStyle(screen.findHostByTestId('modal-card-body')!.props.style);
      expect(scrollHost === 'body' ? content.height : content.maxHeight).toBe(612);
    },
  );

  // Content opened without a frame can ask for one later: it keeps its container, so nothing typed is lost.
  it('hands content that opened unframed its exact height once it asks for a bounded body, with the outer scroller off', async () => {
    const content = React.createElement('RowList');
    const screen = await renderScreen(<ModalCardFrame framed={false}>{content}</ModalCardFrame>);
    await screen.update(<ModalCardFrame presentation="sheet" scrollHost="body" bodyScroll="none" title="Bar" dimensions={{ size: 'lg' }}>
      {content}
    </ModalCardFrame>);
    act(() => screen.findHostByTestId('modal-card-body-viewport')!.props.onLayout?.({
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 612 } },
    }));
    expect(screen.findAllByType('ScrollView').map((scroller) => scroller.props.scrollEnabled)).toEqual([false]);
    expect(flattenStyle(screen.findHostByTestId('modal-card-body')!.props.style).height).toBe(612);
  });

  // VISUAL-131 V9: content that grows after its first layout (a row that stacks its control under the label, a
  // command's output) was held to the body's first height, so a phone sheet clipped it under its footer.
  it('lets a bounded body grow into the room its card still has, and no further', async () => {
    const screen = await renderScreen(
      <ModalCardFrame
        testID="card"
        presentation="sheet"
        scrollHost="bounded"
        bodyScroll="none"
        title="Run a command"
        dimensions={{ size: 'md' }}
      >
        {React.createElement('Form')}
      </ModalCardFrame>,
    );
    const frame = () => screen.findByTestId('card')!;
    const body = () => screen.findHostByTestId('modal-card-body-viewport')!;
    const frameMax = flattenStyle(frame().props.style).maxHeight as number;
    expect(frameMax).toBeGreaterThan(420);
    const layout = (height: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height } } });
    act(() => {
      body().props.onLayout?.(layout(300));
      frame().props.onLayout?.(layout(420));
    });
    expect(flattenStyle(screen.findHostByTestId('modal-card-body')!.props.style).maxHeight).toBe(300 + frameMax - 420);
    act(() => {
      body().props.onLayout?.(layout(300 + frameMax - 420));
      frame().props.onLayout?.(layout(frameMax));
    });
    // At its bound the card hands its content exactly the body it has, as before.
    expect(flattenStyle(screen.findHostByTestId('modal-card-body')!.props.style).maxHeight).toBe(300 + frameMax - 420);
  });

  // Android walk, 2 Jan: "Customize rows" opened with its title and buttons only, its list had no height.
  it.each([
    { scrollHost: 'bounded', contentHeight: 300, listHeight: 300 },
    { scrollHost: 'bounded', contentHeight: 2000, listHeight: 500 },
    { scrollHost: 'body', contentHeight: 300, listHeight: 500 },
  ] as const)('gives a list of $contentHeight in a $scrollHost sheet with 500 of room $listHeight', async ({ scrollHost, contentHeight, listHeight }) => {
    const screen = await renderScreen(
      <ModalCardFrame presentation="sheet" scrollHost={scrollHost} title="Customize rows" dimensions={{ size: 'lg' }}>
        <ItemList testID="list">{React.createElement('Rows')}</ItemList>
      </ModalCardFrame>,
    );
    // Yoga, the engine phones lay out with, places the real styles of the body, its content and the list.
    const config = Yoga.Config.create();
    config.setUseWebDefaults(false);
    const room = Yoga.Node.createWithConfig(config);
    if (scrollHost === 'body') room.setHeight(500);
    else room.setMaxHeight(500);
    let parent = room;
    let list = room;
    for (const testId of ['modal-card-body-viewport', 'modal-card-body', 'list']) {
      const style = flattenStyle(screen.findHostByTestId(testId)!.props.style);
      const node = Yoga.Node.createWithConfig(config);
      if (typeof style.flex === 'number') node.setFlex(style.flex);
      if (typeof style.flexGrow === 'number') node.setFlexGrow(style.flexGrow);
      if (typeof style.flexShrink === 'number') node.setFlexShrink(style.flexShrink);
      if (testId === 'list') node.setOverflow(Yoga.OVERFLOW_SCROLL);
      parent.insertChild(node, 0);
      parent = node;
      list = node;
    }
    const content = Yoga.Node.createWithConfig(config);
    content.setHeight(contentHeight);
    list.insertChild(content, 0);
    room.calculateLayout(390, undefined, Yoga.DIRECTION_LTR);
    const height = list.getComputedHeight();
    room.freeRecursive();
    config.free();
    expect(height).toBe(listHeight);
  });

  it('leaves a scrolling body unbounded: there the body is the one scroller', async () => {
    const screen = await renderScreen(
      <ModalCardFrame
        presentation="sheet"
        scrollHost="bounded"
        bodyScroll="auto"
        title="Form"
        dimensions={{ size: 'lg' }}
      >
        {React.createElement('Form')}
      </ModalCardFrame>,
    );
    const body = screen.findAllByType('ScrollView')[0]!;
    expect(body.props.scrollEnabled).toBe(true);
    expect(body.props.onLayout).toBeUndefined();
    expect(
      flattenStyle(body.props.contentContainerStyle).maxHeight,
    ).toBeUndefined();
  });
});
