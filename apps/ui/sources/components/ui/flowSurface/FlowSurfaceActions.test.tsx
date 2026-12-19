import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { createDeferred, flattenTestStyle, renderScreen } from '@/dev/testkit';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { lightTheme } from '@/theme';

import { FlowSurfaceActions } from './FlowSurfaceActions';

describe('FlowSurfaceActions', () => {
    it('preserves the primary action Promise for same-control admission', async () => {
        const deferred = createDeferred<void>();
        const onPress = vi.fn(() => deferred.promise);
        const screen = await renderScreen(
            <FlowSurfaceActions primary={{ label: 'Continue', onPress, testID: 'flow-primary' }} />,
        );

        screen.pressByTestId('flow-primary');
        screen.pressByTestId('flow-primary');

        expect(onPress).toHaveBeenCalledTimes(1);
        deferred.resolve();
        await act(async () => deferred.promise);
    });
    it('keeps a pending primary filled and worded, its activity beside the words (FO-VISUAL-C item 5)', async () => {
        // Add phone is pressed; until the Home answers, the same primary says Adding… and offers nothing else.
        const deferred = createDeferred<void>();
        const screen = await renderScreen(
            <FlowSurfaceActions
                primary={{ label: 'Add phone', onPress: () => deferred.promise, testID: 'flow-primary' }}
                secondary={{ label: "Don't add", onPress: vi.fn(), testID: 'flow-secondary' }}
            />,
        );
        await act(async () => screen.pressByTestId('flow-primary'));
        await screen.update(
            <FlowSurfaceActions primary={{ label: 'Adding…', onPress: () => undefined, disabled: true, testID: 'flow-adding' }} />,
        );

        const button = screen.findByTestId('flow-adding')!;
        const label = button.find((node) => node.props.children === 'Adding…');
        expect(flattenTestStyle(label.props.style).opacity).toBe(1);
        expect(button.findAll((node) => node.type === ActivitySpinner)).toHaveLength(1);
        const fill = flattenTestStyle(button.findAll((node) => String(node.type) === 'Animated.View')[0]!.props.style).backgroundColor;
        expect(fill).toBe(lightTheme.colors.button.primary.background);
        deferred.resolve();
        await act(async () => deferred.promise);
    });

    it('keeps a withdrawn secondary\'s room under the primary, so the primary never moves (FO-VISUAL-C item 6)', async () => {
        const screen = await renderScreen(
            <FlowSurfaceActions
                placement="column"
                primary={{ label: 'Add phone', onPress: vi.fn(), testID: 'flow-primary' }}
                secondary={{ label: "Don't add", onPress: vi.fn(), testID: 'flow-secondary' }}
            />,
        );
        // The secondary lays out at its drawn height.
        let node: ReturnType<typeof screen.findByTestId> = screen.findByTestId('flow-secondary');
        while (node && typeof node.props.onLayout !== 'function') node = node.parent;
        await act(async () => node?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 54, width: 512, height: 42 } } }));

        await screen.update(
            <FlowSurfaceActions placement="column" primary={{ label: 'Adding…', onPress: vi.fn(), disabled: true, testID: 'flow-adding' }} />,
        );

        expect(screen.findByTestId('flow-secondary')).toBeNull();
        const room = screen.findByTestId('flow-surface-actions-secondary-room');
        expect(room).toBeTruthy();
        expect(flattenTestStyle(room!.props.style).height).toBe(42);
    });
});
