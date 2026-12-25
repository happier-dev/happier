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
  const { View, ScrollView, Text } =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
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
    // The hover ink: the click-through child of the pill. It stays mounted for an enabled bordered or ghost display, so
    // leaving can fade it back out; it is painted as authored (a plain rgba), never as the plane's mix.
    const layerOf = (id: string) => Array.from(pillOf(id).children).filter(child => child.className.includes('pointerEvents')) as HTMLElement[];
    const isInk = (layer: HTMLElement) => /^rgba\(\d+, \d+, \d+, 0\.\d+\)$/.test(layer.style.backgroundColor);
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
      const inked = display !== 'default';
      const layer = layerOf(id)[0];
      expect(layerOf(id), `${display} at rest`).toHaveLength(inked ? 1 : 0);
      if (inked) expect(isInk(layer!), `${display} at rest`).toBe(false);
      await act(async () => {
        hover(host, true);
      });
      if (inked) {
        expect(layerOf(id)[0], `${display} hovered keeps its layer`).toBe(layer);
        expect(isInk(layer!), `${display} hovered`).toBe(true);
        // The same fade every control takes out of hover, on the layer that changes.
        expect(layer!.style.transitionProperty, `${display} fade`).toContain('background-color');
      } else expect(fillOf(id), 'default hovered').not.toBe(rest);
      await act(async () => {
        hover(host, false);
      });
      expect(fillOf(id), `${display} left`).toBe(rest);
      expect(layerOf(id)[0], `${display} left keeps its layer`).toBe(layer);
      if (inked) expect(isInk(layer!), `${display} left`).toBe(false);

      const off = `off-${display}`;
      const offRest = fillOf(off);
      await act(async () => {
        hover(container.querySelector(`[data-testid="${off}"]`)!, true);
      });
      expect(fillOf(off), `${display} disabled`).toBe(offRest);
      expect(layerOf(off).filter(isInk), `${display} disabled`).toHaveLength(0);
    }
  } finally {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  }
});
