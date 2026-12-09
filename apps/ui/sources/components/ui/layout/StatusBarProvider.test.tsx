import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';

type ReactActEnvironmentGlobal = typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
};
(globalThis as ReactActEnvironmentGlobal).IS_REACT_ACT_ENVIRONMENT = true;

const statusBarTestState = vi.hoisted(() => ({
    platformOS: 'android' as 'android' | 'ios',
    renders: 0,
    lastStatusBarProps: null as Record<string, unknown> | null,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            get OS() {
                return statusBarTestState.platformOS;
            },
            select: (options: Record<string, unknown>) =>
                options?.[statusBarTestState.platformOS] ?? options?.default,
        },
    });
});

vi.mock('expo-status-bar', () => ({
    StatusBar: (props: Record<string, unknown>) => {
        statusBarTestState.renders++;
        statusBarTestState.lastStatusBarProps = props;
        return React.createElement('StatusBar', props);
    },
}));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

describe('StatusBarProvider', () => {
    beforeEach(() => {
        vi.resetModules();
        statusBarTestState.platformOS = 'android';
        statusBarTestState.lastStatusBarProps = null;
    });

    it('renders zero times on unrelated store commits and parent updates', async () => {
        const { act } = await import('react-test-renderer');
        const { storage, useStorage } = await import('@/sync/domains/state/storageStore');
        const { StatusBarProvider } = await import('./StatusBarProvider');
        function Shell() {
            useStorage(state => state.socketStatus);
            return <StatusBarProvider />;
        }
        const screen = await renderScreen(<Shell />);
        const before = statusBarTestState.renders;
        for (let i = 0; i < 10; i++) {
            await act(async () => { storage.setState({ socketStatus: i % 2 ? 'connected' : 'disconnected' }); });
        }
        expect(statusBarTestState.renders - before).toBe(0);
        await screen.unmount();
    });

    it('disables animated status bar updates on Android', async () => {
        const { StatusBarProvider } = await import('./StatusBarProvider');

        await renderScreen(<StatusBarProvider />);

        expect(statusBarTestState.lastStatusBarProps?.animated).toBe(false);
    });

    it('keeps animated status bar updates on iOS', async () => {
        statusBarTestState.platformOS = 'ios';
        const { StatusBarProvider } = await import('./StatusBarProvider');

        await renderScreen(<StatusBarProvider />);

        expect(statusBarTestState.lastStatusBarProps?.animated).toBe(true);
    });
});
