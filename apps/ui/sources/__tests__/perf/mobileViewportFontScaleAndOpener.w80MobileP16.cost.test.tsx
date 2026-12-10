import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const dimsState = vi.hoisted(() => ({
    width: 390,
    height: 844,
    fontScale: 1,
    listeners: new Set<() => void>(),
    useWindowDimensionsCalls: 0,
    emit(next: { width?: number; height?: number; fontScale?: number }) {
        if (next.width !== undefined) dimsState.width = next.width;
        if (next.height !== undefined) dimsState.height = next.height;
        if (next.fontScale !== undefined) dimsState.fontScale = next.fontScale;
        for (const listener of [...dimsState.listeners]) listener();
    },
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            OS: 'ios',
            select: (options: any) => options?.ios ?? options?.native ?? options?.default,
        },
        Dimensions: {
            get: () => ({
                width: dimsState.width,
                height: dimsState.height,
                scale: 3,
                fontScale: dimsState.fontScale,
            }),
            addEventListener: (_event: string, listener: () => void) => {
                dimsState.listeners.add(listener);
                return { remove: () => dimsState.listeners.delete(listener) };
            },
        },
        useWindowDimensions: () => {
            dimsState.useWindowDimensionsCalls += 1;
            return {
                width: dimsState.width,
                height: dimsState.height,
                scale: 3,
                fontScale: dimsState.fontScale,
            };
        },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub, createStorageStoreMock } = await import('@/dev/testkit/mocks/storage');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    return createStorageModuleStub({
        storage: createStorageStoreMock({ settings: settingsParse({}) }),
        useSetting: () => 'standard',
        useLocalSetting: () => true,
        useLocalSettingMutable: () => [230, vi.fn()],
    });
});

vi.mock('@/components/workspaces/files/useWorkspaceFilePaneNavigation', () => ({
    useWorkspaceFilePaneNavigation: (_scopeId: string, onNavigate: (tabId: 'files' | 'git') => void) => ({
        onNavigate,
    }),
}));

import { AgentInputNewSessionRestingBox } from '@/components/sessions/agentInput/components/AgentInputNewSessionRestingBox';
import { AgentInputChipPickerPanel } from '@/components/sessions/agentInput/components/AgentInputChipPickerPanel';
import { useSessionFilePaneNavigation } from '@/components/sessions/panes/useSessionFileDetailsOpener';

describe('W80 Mobile P16 — viewport fontScale, chip picker, resting box, and opener narrowing cost contracts', () => {
    beforeEach(() => {
        dimsState.width = 390;
        dimsState.height = 844;
        dimsState.fontScale = 1;
        dimsState.listeners.clear();
        dimsState.useWindowDimensionsCalls = 0;
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('canonical useWindowFontScale causes 0 renders across keyboard height & width resize jitter and updates on fontScale change', async () => {
        const modPath = '@/utils/platform/useWindowFontScale';
        const mod = await import(/* @vite-ignore */ modPath) as Record<string, unknown>;
        expect(typeof mod.useWindowFontScale).toBe('function');
        const useWindowFontScale = mod.useWindowFontScale as () => number;

        let renders = 0;
        let observedScale = 0;
        function Probe() {
            observedScale = useWindowFontScale();
            renders += 1;
            return React.createElement('Probe', { fontScale: observedScale });
        }

        const screen = await renderScreen(<Probe />);
        expect(renders).toBe(1);
        expect(observedScale).toBe(1);
        expect(dimsState.useWindowDimensionsCalls).toBe(0);

        await act(async () => {
            dimsState.emit({ height: 520 });
            dimsState.emit({ width: 412, height: 844 });
            dimsState.emit({ width: 820, height: 600 });
            dimsState.emit({ width: 390, height: 500 });
        });
        expect(renders).toBe(1);
        expect(dimsState.useWindowDimensionsCalls).toBe(0);

        await act(async () => {
            dimsState.emit({ fontScale: 1.35 });
        });
        expect(renders).toBe(2);
        expect(observedScale).toBe(1.35);

        await screen.unmount();
    });

    it('AgentInputNewSessionRestingBox and AgentInputChipPickerPanel make 0 useWindowDimensions calls and 0 renders on keyboard height jitter', async () => {
        const restingScreen = await renderScreen(
            <AgentInputNewSessionRestingBox input={React.createElement('Input')} />,
        );
        const pickerScreen = await renderScreen(
            <AgentInputChipPickerPanel
                title="Agent"
                onSelect={() => {}}
                options={[
                    { id: 'a', label: 'Claude', renderDetailContent: () => React.createElement('Detail') },
                    { id: 'b', label: 'Codex', renderDetailContent: () => React.createElement('Detail') },
                ]}
                selectedOptionId="a"
                onRequestClose={() => {}}
            />,
        );

        expect(dimsState.useWindowDimensionsCalls).toBe(0);

        await act(async () => {
            dimsState.emit({ height: 510 });
            dimsState.emit({ height: 844 });
        });
        expect(dimsState.useWindowDimensionsCalls).toBe(0);

        await pickerScreen.unmount();
        await restingScreen.unmount();
    });

    it('useSessionFilePaneNavigation makes 0 useWindowDimensions calls and preserves callback identity across window resizes', async () => {
        const callbacks: Array<(tabId: 'files' | 'git') => void> = [];
        let renders = 0;

        function Probe() {
            const nav = useSessionFilePaneNavigation({ scopeId: 'session:s1', sessionId: 's1', serverId: 'srv-1' }) as unknown as {
                onNavigate: (tabId: 'files' | 'git') => void;
            };
            renders += 1;
            callbacks.push(nav.onNavigate);
            return React.createElement('Probe');
        }

        const screen = await renderScreen(<Probe />);
        expect(renders).toBe(1);
        expect(dimsState.useWindowDimensionsCalls).toBe(0);

        await act(async () => {
            dimsState.emit({ width: 412, height: 520 });
            dimsState.emit({ width: 420, height: 610 });
            dimsState.emit({ width: 390, height: 844 });
        });
        expect(dimsState.useWindowDimensionsCalls).toBe(0);
        expect(new Set(callbacks).size).toBe(1);

        await screen.unmount();
    });
});
