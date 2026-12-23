import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen } from '@/dev/testkit';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { installPopoverCommonModuleMocks } from './popoverTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installPopoverCommonModuleMocks({
  reactNative: async () => {
    const { createReactNativeNativeMock } =
      await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock(
      { platformOS: 'ios' },
      {
        useWindowDimensions: () => ({ width: 1000, height: 800 }),
      },
    );
  },
});

let restorePopoverGlobals: (() => void) | undefined;
beforeEach(() => {
  restorePopoverGlobals = withPopoverWebGlobals();
});
afterEach(() => {
  restorePopoverGlobals?.();
});

describe('Popover: side choice', { timeout: 180_000 }, () => {
  it('opens a narrow submenu on the side that fits its width, whatever vertical room it prefers', async () => {
    const { Popover } = await import('./Popover');
    const { OverlayPortalProvider, OverlayPortalHost } =
      await import('./OverlayPortal');
    const { PopoverPortalTargetContextProvider } =
      await import('./PopoverPortalTarget');
    const portalTarget = {
      rootRef: { current: {
        measureInWindow: (cb: (...args: number[]) => void) => cb(0, 0, 1000, 800),
        measure: (cb: (...args: number[]) => void) => cb(0, 0, 1000, 800, 0, 0),
      } },
      layout: { width: 1000, height: 800 },
    };
    let placement: string | undefined;
    // 252 free on the right holds a 220-wide submenu; the 320 of vertical room a menu prefers must not flip it left.
    await renderScreen(
      <PopoverPortalTargetContextProvider value={portalTarget}>
        <OverlayPortalProvider>
          <Popover
            open
            backdrop={false}
            anchor={{ kind: 'rect', rect: { left: 700, top: 200, width: 40, height: 18 } }}
            portal={{ native: true }}
            placement="auto-horizontal"
            gap={8}
            maxWidthCap={220}
            placementMinSpace={320}
          >
            {(layout) => {
              placement = layout.placement;
              return React.createElement('Submenu');
            }}
          </Popover>
          <OverlayPortalHost />
        </OverlayPortalProvider>
      </PopoverPortalTargetContextProvider>,
    );
    await act(async () => {
      await flushHookEffects({ cycles: 1, turns: 6, frames: 1 });
    });
    expect(placement).toBe('right');
  });
});
