import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});

const { Tooltip } = await import('./Tooltip');

it('hides held touch help while the wrapped control owns an open menu', async () => {
    const scene = (hidden: boolean) => <Tooltip label="Copy" testID="copy-help" hidden={hidden}><React.Fragment /></Tooltip>;
    const screen = await renderScreen(scene(false));
    await act(async () => { screen.findHostByTestId('copy-help')?.props.onLongPress?.(); });
    await vi.waitFor(() => expect(screen.findAllHostsByTestId('copy-help-tooltip')).toHaveLength(1));
    await screen.update(scene(true));
    expect(screen.findAllHostsByTestId('copy-help-tooltip')).toHaveLength(0);
    await act(async () => { screen.findHostByTestId('copy-help')?.props.onPressOut?.(); });
    await screen.update(scene(false));
    expect(screen.findAllHostsByTestId('copy-help-tooltip')).toHaveLength(0);
});
