/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

afterEach(() => {
    vi.doUnmock('@/components/ui/overlays/AnchoredTooltip');
});

const keyboardFocus = { target: { matches: (selector: string) => selector === ':focus-visible' } };

describe('help text on a page with a keyboard focus and a pointer', () => {
    it('shows one tooltip at a time: the pointer takes the help from a keyboard-focused control and gives it back', async () => {
        vi.resetModules();
        // The lazy module transport is the system boundary; the interaction and timing owners stay real.
        vi.doMock('@/components/ui/overlays/AnchoredTooltip', () => ({
            default: (props: { testID?: string; label: string }) => React.createElement('View', { testID: props.testID }, props.label),
        }));
        const { Tooltip } = await import('./Tooltip');
        const screen = await renderScreen(
            <>
                <Tooltip testID="back" label="Back"><React.Fragment /></Tooltip>
                <Tooltip testID="other" label="Show pairing link"><React.Fragment /></Tooltip>
            </>,
        );
        const shown = () => ['back-tooltip', 'other-tooltip'].filter((id) => screen.findAllHostsByTestId(id).length > 0);

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        await act(async () => { screen.findHostByTestId('back')?.props.onFocus?.(keyboardFocus); });
        await vi.waitFor(() => expect(shown()).toEqual(['back-tooltip']));

        await act(async () => { screen.findHostByTestId('other')?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } }); });
        await vi.waitFor(() => expect(shown()).toEqual(['other-tooltip']));

        await act(async () => { screen.findHostByTestId('other')?.props.onPointerLeave?.(); });
        await vi.waitFor(() => expect(shown()).toEqual(['back-tooltip']));
    }, 180_000);
});
