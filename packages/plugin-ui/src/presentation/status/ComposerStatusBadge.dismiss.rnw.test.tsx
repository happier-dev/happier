import { act, type ReactNode } from 'react';
import { Text } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginUiPlatform } from '@happier-dev/plugin-sdk/ui';

import { HappierUiPlatformProvider } from '../../environment/context.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { hitAreaClippingAncestors, readHitAreaFrame, readHitAreaReach } from '../interaction/hitArea.testSupport.js';
import { HAPPIER_MOTION_V1 } from '../interaction/motion.js';
import { HAPPIER_COMPOSER_STATUS_BADGE_METRICS, HappierComposerStatusBadge } from './ComposerStatusBadge.js';

/**
 * The status item's optional dismiss action (side question chip, lab btw-1129 round 3): one capsule, two
 * targets. The words toggle, the caret slot dismisses; the caret shows at rest and × on hover, focus or
 * under a finger, in the same slot, so nothing moves.
 */
function mountIn(platform: PluginUiPlatform, children: ReactNode) {
  return mountThroughReactNativeWeb(
    <HappierUiPlatformProvider platform={{ platform, colorScheme: 'light' }}>
      {children}
    </HappierUiPlatformProvider>,
  );
}

function byTestId(container: HTMLElement, id: string): HTMLElement {
  const node = container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (node === null) throw new Error(`missing ${id}`);
  return node;
}

function layOut(node: HTMLElement, width: number, height: number) {
  const handler = Reflect.get(node, '__reactLayoutHandler');
  if (typeof handler === 'function')
    act(() =>
      handler({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }),
    );
}

const opacityOf = (node: HTMLElement) =>
  getComputedStyle(node.parentElement!).opacity;

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderItem(onPress: () => void, onDismiss: () => void) {
  return (
    <HappierComposerStatusBadge
      label="Which file owns the draft now?"
      text={<Text>Which file owns the draft now?</Text>}
      tintColor="#eee"
      inkColor="#111"
      opensPopover
      caret={<Text testID="q:caret">v</Text>}
      onPress={onPress}
      accessibilityState={{ expanded: false }}
      dismiss={{
        onPress: onDismiss,
        label: 'Stop and dismiss',
        icon: <Text testID="q:x">x</Text>,
      }}
      testID="q"
    />
  );
}

describe('HappierComposerStatusBadge dismiss action', () => {
  it('keeps the words and the × as separate buttons: one toggles, the other dismisses', () => {
    const onPress = vi.fn();
    const onDismiss = vi.fn();
    const mount = mountIn('web', renderItem(onPress, onDismiss));
    try {
      const toggle = byTestId(mount.container, 'q:toggle');
      const dismiss = byTestId(mount.container, 'q:dismiss');
      expect(toggle.getAttribute('role')).toBe('button');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(dismiss.getAttribute('aria-label')).toBe('Stop and dismiss');
      act(() => {
        toggle.click();
      });
      expect(onPress).toHaveBeenCalledTimes(1);
      expect(onDismiss).not.toHaveBeenCalled();
      act(() => {
        dismiss.click();
      });
      expect(onDismiss).toHaveBeenCalledTimes(1);
      expect(onPress).toHaveBeenCalledTimes(1);
    } finally {
      mount.unmount();
    }
  });

  it('shows the caret at rest and the × on keyboard focus, in the same slot', () => {
    const mount = mountIn(
      'web',
      renderItem(
        () => {},
        () => {},
      ),
    );
    try {
      const caret = byTestId(mount.container, 'q:caret');
      const glyph = byTestId(mount.container, 'q:x');
      expect(opacityOf(caret)).toBe('1');
      expect(opacityOf(glyph)).toBe('0');
      act(() => {
        byTestId(mount.container, 'q:toggle').focus();
      });
      expect(opacityOf(caret)).toBe('0');
      expect(opacityOf(glyph)).toBe('1');
      act(() => {
        byTestId(mount.container, 'q:toggle').blur();
      });
      expect(opacityOf(glyph)).toBe('0');
    } finally {
      mount.unmount();
    }
  });

  it('always shows the × under a finger and reaches both targets to the touch floor without overlap', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)' || query === '(hover: none)',
    }));
    const mount = mountIn(
      'ios',
      renderItem(
        () => {},
        () => {},
      ),
    );
    try {
      expect(opacityOf(byTestId(mount.container, 'q:x'))).toBe('1');
      const toggle = byTestId(mount.container, 'q:toggle');
      const dismiss = byTestId(mount.container, 'q:dismiss');
      layOut(toggle, 200, 24);
      layOut(dismiss, 22, 24);
      const words = readHitAreaReach(toggle);
      const slot = readHitAreaReach(dismiss);
      // Both reach 44 high; the words never reach right into the ×, the × never reaches left into the words.
      expect(words).toMatchObject({ top: 10, bottom: 10, right: 0 });
      expect(slot).toMatchObject({ top: 10, bottom: 10, left: 0 });
      expect(22 + (slot?.right ?? 0)).toBeGreaterThanOrEqual(44);
    } finally {
      mount.unmount();
    }
  });

  it('lets neither hit frame be clipped inside the item, and keeps the words a finger wide on a crowded row', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)' || query === '(hover: none)',
    }));
    const mount = mountIn('ios', renderItem(() => {}, () => {}));
    try {
      const toggle = byTestId(mount.container, 'q:toggle');
      const dismiss = byTestId(mount.container, 'q:dismiss');
      layOut(toggle, 44, 24);
      layOut(dismiss, 22, 24);
      // QA-1 pass 2: the live words shrank to 8 px with their mark spilling into the × slot.
      expect(Number.parseFloat(getComputedStyle(toggle).minWidth)).toBeGreaterThanOrEqual(44);
      const item = byTestId(mount.container, 'q');
      expect(Number.parseFloat(getComputedStyle(item).minWidth))
        .toBeGreaterThanOrEqual(HAPPIER_COMPOSER_STATUS_BADGE_METRICS.wordsMinWidth + HAPPIER_COMPOSER_STATUS_BADGE_METRICS.dismissSlotSize);
      for (const target of [toggle, dismiss]) {
        expect(readHitAreaFrame(target)).not.toBeNull();
        expect(hitAreaClippingAncestors(target, mount.container)).toEqual([]);
      }
    } finally {
      mount.unmount();
    }
  });

  it('fades the item out before × dismisses, and back in when the dismiss did not take', async () => {
    let finish!: () => void;
    const cancel = vi.fn();
    const animate = vi.fn(() => ({ finished: new Promise<void>((resolve) => { finish = resolve; }), cancel }));
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, writable: true, value: animate });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
    const onDismiss = vi.fn(async () => {});
    const mount = mountIn('web', renderItem(() => {}, onDismiss));
    try {
      act(() => {
        byTestId(mount.container, 'q:dismiss').click();
      });
      expect(onDismiss).not.toHaveBeenCalled();
      expect(animate).toHaveBeenCalledWith(
        [{ opacity: 1 }, { opacity: 0 }],
        expect.objectContaining({ duration: HAPPIER_MOTION_V1.overlayExitMs, fill: 'forwards' }),
      );
      await act(async () => {
        finish();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(onDismiss).toHaveBeenCalledTimes(1);
      // Still mounted after the dismiss settled: it was refused, so the item comes back.
      await act(async () => {
        await Promise.resolve();
      });
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally {
      mount.unmount();
      Reflect.deleteProperty(HTMLElement.prototype, 'animate');
    }
  });
});
