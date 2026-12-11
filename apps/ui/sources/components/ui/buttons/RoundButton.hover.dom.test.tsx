/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

installPopoverCommonModuleMocks({
  reactNative: async () => await vi.importActual('react-native-web'),
});
// The pill is an Animated.View: draw it as the real react-native-web View, so the DOM carries the style it paints with.
vi.mock('react-native-reanimated', async () => {
  const { View } =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  return createReanimatedModuleMock({ hostComponents: { View } });
});

const { RoundButton } = await import('./RoundButton');

const DISPLAYS = ['default', 'secondary', 'ghost'] as const;

// A real pointer entering the button, through the real shared pressable on react-native-web, on a glass chrome plane
// as in the Project header: the plane replaces an opaque inner fill with its own mix (its nested opacity is 0% over
// glass), so only an authored translucent ink still shows on that fill.
it('paints a real pointer entering and leaving each enabled display on the painted pill, and not a disabled one', async () => {
  const { HappierMaterialRoleProvider } =
    await import('@happier-dev/plugin-ui/presentation');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const hover = (node: Element, enter: boolean) =>
    node.dispatchEvent(
      new MouseEvent(
        window.PointerEvent != null
          ? enter
            ? 'pointerenter'
            : 'pointerleave'
          : enter
            ? 'mouseenter'
            : 'mouseleave',
        { bubbles: true },
      ),
    );
  const pillOf = (id: string) => {
    const pill = container.querySelector<HTMLElement>(
      `[data-testid="${id}"] > div`,
    );
    if (!pill) throw new Error(`No painted pill under ${id}`);
    return pill;
  };
    // The hover ink as a click-through child of the pill, painted as authored: a plain rgba, never the plane's mix.
    const washOf = (id: string) => Array.from(pillOf(id).children).filter(child => /^rgba\(\d+, \d+, \d+, 0\.\d+\)$/.test((child as HTMLElement).style.backgroundColor)
        && child.className.includes('pointerEvents'));
  const fillOf = (id: string) =>
    `${pillOf(id).style.backgroundColor}|${pillOf(id).style.backgroundImage}`;
  try {
    await act(async () => {
      root.render(
        <HappierMaterialRoleProvider
          role="chrome"
          translucentColor="rgba(120, 120, 120, 0.2)"
        >
          {DISPLAYS.map((display) => (
            <RoundButton
              key={display}
              testID={`on-${display}`}
              title="Publish"
              display={display}
              size="small"
              onPress={() => {}}
            />
          ))}
          {DISPLAYS.map((display) => (
            <RoundButton
              key={`off-${display}`}
              testID={`off-${display}`}
              title="Publish"
              display={display}
              size="small"
              disabled
            />
          ))}
        </HappierMaterialRoleProvider>,
      );
    });
    for (const display of DISPLAYS) {
      const id = `on-${display}`;
      const host = container.querySelector(`[data-testid="${id}"]`)!;
      const rest = fillOf(id);
      expect(washOf(id), `${display} at rest`).toHaveLength(0);
      await act(async () => {
        hover(host, true);
      });
      if (display === 'default')
        expect(fillOf(id), 'default hovered').not.toBe(rest);
      else
        expect(
          washOf(id),
          `${display} hovered`,
        ).toHaveLength(1);
      await act(async () => {
        hover(host, false);
      });
      expect(fillOf(id), `${display} left`).toBe(rest);
      expect(washOf(id), `${display} left`).toHaveLength(0);

      const off = `off-${display}`;
      const offRest = fillOf(off);
      await act(async () => {
        hover(container.querySelector(`[data-testid="${off}"]`)!, true);
      });
      expect(fillOf(off), `${display} disabled`).toBe(offRest);
      expect(washOf(off), `${display} disabled`).toHaveLength(0);
    }
  } finally {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  }
});
