import * as React from 'react';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { SessionListSelectionProvider } from './SessionListSelectionContext';
import { SessionListSelectionCheckbox } from './SessionListSelectionCheckbox';

describe('SessionListSelectionCheckbox', () => {
    it('uses the stable e2e checkbox test id based on the session id and toggles selection', async () => {
        const screen = await renderScreen(
            <SessionListSelectionProvider scopeKey="scope-a" visibleOrderedKeys={['server-a:session-a']}>
                <SessionListSelectionCheckbox sessionId="session-a" selectionKey="server-a:session-a" />
            </SessionListSelectionProvider>,
        );

        const checkbox = screen.findByProps({ testID: 'session-list-selection-checkbox-session-a' });
        expect(checkbox.props.accessibilityState).toMatchObject({ checked: false });
        expect(checkbox.props.accessibilityLabel).toBeTruthy();

        await act(async () => {
            checkbox.props.onPress();
        });

        expect(screen.findByProps({ testID: 'session-list-selection-checkbox-session-a' }).props.accessibilityState)
            .toMatchObject({ checked: true });
    });

    it('does not also run the default toggle when a custom press handler is provided', async () => {
        const onPress = vi.fn();
        const screen = await renderScreen(
            <SessionListSelectionProvider scopeKey="scope-a" visibleOrderedKeys={['server-a:session-a']}>
                <SessionListSelectionCheckbox
                    sessionId="session-a"
                    selectionKey="server-a:session-a"
                    onPress={onPress}
                />
            </SessionListSelectionProvider>,
        );

        const checkbox = screen.findByProps({ testID: 'session-list-selection-checkbox-session-a' });

        await act(async () => {
            checkbox.props.onPress();
        });

        expect(onPress).toHaveBeenCalledTimes(1);
        expect(screen.findByProps({ testID: 'session-list-selection-checkbox-session-a' }).props.accessibilityState)
            .toMatchObject({ checked: false });
    });

    it('draws the selection control inside its identity slot, not a touch-sized box', async () => {
        const screen = await renderScreen(
            <SessionListSelectionProvider scopeKey="scope-a" visibleOrderedKeys={['server-a:session-a']}>
                <SessionListSelectionCheckbox sessionId="session-a" selectionKey="server-a:session-a" />
            </SessionListSelectionProvider>,
        );

        const checkbox = screen.findByProps({ testID: 'session-list-selection-checkbox-session-a' });
        const rootStyle = StyleSheet.flatten(checkbox.props.style);

        // The root is the row's identity slot, never a touch-sized box; the hit area is the pressable's.
        expect(rootStyle.width).toBeLessThan(40);
        expect(rootStyle.height).toBeLessThan(40);
        expect(checkbox.findByType('Icon').props.size).toBeLessThan(24);
    });

    it('draws the one shared list selection mark: an ink ring, an ink filled check once selected', async () => {
        const screen = await renderScreen(
            <SessionListSelectionProvider scopeKey="scope-a" visibleOrderedKeys={['server-a:session-a']}>
                <SessionListSelectionCheckbox sessionId="session-a" selectionKey="server-a:session-a" />
            </SessionListSelectionProvider>,
        );

        const checkbox = () => screen.findByProps({ testID: 'session-list-selection-checkbox-session-a' });
        expect(checkbox().findByType('Icon').props.name).toBe('circle');

        await act(async () => {
            checkbox().props.onPress();
        });

        const mark = checkbox().findByType('Icon');
        expect(mark.props.name).toBe('check-circle');
        expect(mark.props.weight).toBe('fill');
    });
});
