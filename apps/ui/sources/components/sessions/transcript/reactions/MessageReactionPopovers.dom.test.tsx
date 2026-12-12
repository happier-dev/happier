/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

// W5 real-Chromium QA (Lab 4): the quick bar drew ~512 px for six glyphs and +, and at 390 px the reaction picker
// hung a 420 px panel off the right edge of the screen.
const viewport = vi.hoisted(() => ({ width: 1440, height: 900 }));
vi.mock('react-native-reanimated', async () => {
  const { View, ScrollView, Text } = await import('react-native');
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
installPopoverCommonModuleMocks({
  reactNative: async () => ({
    ...(await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    )),
    // Physical dimensions are the boundary; placement, portals and motion stay real.
    useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
    Dimensions: {
      get: () => ({ ...viewport, scale: 1, fontScale: 1 }),
      addEventListener: () => ({ remove: () => {} }),
    },
  }),
});
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const { MessageQuickReactionPopover, MessageReactionPickerPopover, MessageReactorListPopover } =
  await import('./MessageReactionPopovers');
const { CONTENT_SIZED_POPOVER_WIDTH } =
  await import('@/components/ui/popover/Popover');
const { View } = await import('react-native');

afterEach(() => {
  vi.restoreAllMocks();
});

async function renderAt(
  size: Readonly<{ width: number; height: number }>,
  trigger: Readonly<{ x: number; y: number }>,
  popover: (
    anchorRef: React.RefObject<React.ComponentRef<typeof View> | null>,
  ) => React.ReactNode,
) {
  viewport.width = size.width;
  viewport.height = size.height;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      if (this.dataset.testid === 'reaction-trigger')
        return new DOMRect(trigger.x, trigger.y, 28, 28);
      return new DOMRect(0, 0, 240, 40);
    },
  );
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  function Harness() {
    const anchor = React.useRef<React.ComponentRef<typeof View>>(null);
    return (
      <>
        <View ref={anchor} testID="reaction-trigger" />
        {popover(anchor)}
      </>
    );
  }
  await act(async () => root.render(<Harness />));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  return {
    panel: () => document.querySelector<HTMLElement>('[id^="popover-"]'),
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it('sizes the quick bar to its six reactions and + instead of the popover width cap', async () => {
  const screen = await renderAt(
    { width: 1440, height: 900 },
    { x: 364, y: 196 },
    (anchorRef) => (
      <MessageQuickReactionPopover
        testID="quick"
        open
        anchorRef={anchorRef}
        quickReactions={['👍', '❤️', '😂', '🎉', '👀', '🚀']}
        onClose={() => {}}
        onPick={() => {}}
        onMore={() => {}}
      />
    ),
  );
  try {
    const panel = screen.panel();
    expect(panel).not.toBeNull();
    // A content-sized popover takes no fixed pixel width; its bound is the content-sized ceiling, not the 520 cap.
    expect(panel!.style.width).not.toMatch(/px$/);
    expect(Number.parseFloat(panel!.style.maxWidth)).toBeLessThanOrEqual(
      CONTENT_SIZED_POPOVER_WIDTH.maxPx,
    );
  } finally {
    await screen.unmount();
  }
});

it('keeps the phone reaction picker inside a 390 px screen', async () => {
  // The ☺+ control sits at the message's left edge, as in the Discussion thread.
  const screen = await renderAt(
    { width: 390, height: 844 },
    { x: 24, y: 220 },
    (anchorRef) => (
      <MessageReactionPickerPopover
        testID="react-picker"
        open
        anchorRef={anchorRef}
        onClose={() => {}}
        onPick={() => {}}
      />
    ),
  );
  try {
    const panel = screen.panel();
    expect(panel).not.toBeNull();
    const left = Number.parseFloat(panel!.style.left);
    const right = Number.parseFloat(panel!.style.right);
    const width = Number.parseFloat(panel!.style.width);
    const shownLeft = Number.isFinite(left) ? left : 390 - right - width;
    expect(shownLeft).toBeGreaterThanOrEqual(0);
    expect(shownLeft + width).toBeLessThanOrEqual(390);
    // The picker body follows the panel: nothing inside it is wider than the screen.
    const fixed = [...panel!.querySelectorAll<HTMLElement>('*')].map((node) =>
      Number.parseFloat(node.style.width),
    );
    expect(Math.max(0, ...fixed.filter(Number.isFinite))).toBeLessThanOrEqual(
      390,
    );
  } finally {
    await screen.unmount();
  }
});

it('offers explicit replacement only for the viewer’s own reaction', async () => {
  const onReplace = vi.fn();
  const screen = await renderAt(
    { width: 1440, height: 900 },
    { x: 364, y: 196 },
    (anchorRef) => (
      <MessageReactorListPopover
        testID="reactors"
        open
        anchorRef={anchorRef}
        initialKey={null}
        viewerAccountId="alice"
        pills={[
          { key: 'unicode:👍', reaction: { kind: 'unicode', emoji: '👍' }, count: 1, actorIds: ['alice'], mine: true, viewerToken: 'own-token' },
          { key: 'unicode:🎉', reaction: { kind: 'unicode', emoji: '🎉' }, count: 1, actorIds: ['bob'], mine: false, viewerToken: null },
        ]}
        resolveActor={(accountId) => ({ label: accountId, avatar: { id: accountId, imageUrl: null } })}
        onToggle={() => {}}
        onReplace={onReplace}
        onClose={() => {}}
      />
    ),
  );
  try {
    const own = screen.panel()?.querySelector<HTMLElement>('[data-testid="reactors:replace:unicode:👍"]');
    expect(own).toBeTruthy();
    expect(screen.panel()?.querySelector('[data-testid="reactors:replace:unicode:🎉"]')).toBeNull();
    await act(async () => { own!.click(); });
    expect(onReplace).toHaveBeenCalledWith('own-token');
  } finally {
    await screen.unmount();
  }
});
