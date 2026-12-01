/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});

// The anchored surface portals into the DOM, which the test renderer cannot host; its geometry is the DOM suite's.
vi.mock('@/components/ui/overlays/AnchoredTooltip', () => ({
    default: (props: { testID?: string; label: string }) => React.createElement('View', { testID: props.testID }, props.label),
}));

describe('Tooltip under a scrolling ancestor', () => {
  // A scroll moves the control from under a resting pointer without a pointer leave (a selection bar's verb strip).
  it('hides a hovered hint when anything scrolls, and shows it again on the next pointer enter', async () => {
    const { Tooltip } = await import('./Tooltip');
    const screen = await renderScreen(
      <Tooltip testID="hint" label="Archive">
        <React.Fragment />
      </Tooltip>,
    );
    const enter = () =>
      screen
        .findHostByTestId('hint')
        ?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } });
    await act(async () => {
      enter();
    });
    await vi.waitFor(() =>
      expect(screen.findAllHostsByTestId('hint-tooltip')).toHaveLength(1),
    );

    await act(async () => {
      document.body.dispatchEvent(new Event('scroll'));
    });
    expect(screen.findAllHostsByTestId('hint-tooltip')).toHaveLength(0);

    await act(async () => {
      enter();
    });
    await vi.waitFor(() =>
      expect(screen.findAllHostsByTestId('hint-tooltip')).toHaveLength(1),
    );
    await screen.unmount();
  });
});
