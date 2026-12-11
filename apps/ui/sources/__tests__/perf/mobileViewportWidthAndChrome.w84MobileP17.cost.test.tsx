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
        useLocalSetting: () => 'default',
    });
});

import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { PaneHeaderLineView } from '@/components/appShell/panes/PaneHeader';
import { useActionSettingsNarrowLayout } from '@/components/settings/actions/useActionSettingsNarrowLayout';
import { useUnauthShellLayout } from '@/components/onboarding/unauthShell/useUnauthShellLayout';
import { AgentInputChipPickerPopover } from '@/components/sessions/agentInput/components/AgentInputChipPickerPopover';

describe('W84 Mobile P17 — viewport width, presentation-gated selectors, and mobile chrome cost contracts', () => {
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

    it('canonical useWindowWidth, usePresentationWindowWidth, usePresentationWindowFontScale, and usePresentationWindowWidthAtLeast cause 0 renders on soft-keyboard height jitter and pause listeners when hidden', async () => {
        const modPath = '@/utils/platform/useWindowWidth';
        const mod = await import(/* @vite-ignore */ modPath) as Record<string, unknown>;
        expect(typeof mod.useWindowWidth).toBe('function');
        expect(typeof mod.usePresentationWindowWidth).toBe('function');
        expect(typeof mod.usePresentationWindowFontScale).toBe('function');
        expect(typeof mod.usePresentationWindowWidthAtLeast).toBe('function');

        const useWindowWidth = mod.useWindowWidth as () => number;
        const usePresentationWindowWidth = mod.usePresentationWindowWidth as () => number;
        const usePresentationWindowFontScale = mod.usePresentationWindowFontScale as () => number;
        const usePresentationWindowWidthAtLeast = mod.usePresentationWindowWidthAtLeast as (minPx: number) => boolean;

        let widthRenders = 0;
        let presWidthRenders = 0;
        let presFontRenders = 0;
        let thresholdRenders = 0;
        let latestWidth = 0;
        let latestFont = 0;
        let latestWide = false;

        function WidthProbe() {
            latestWidth = useWindowWidth();
            widthRenders += 1;
            return React.createElement('WidthProbe', { width: latestWidth });
        }
        function PresProbe() {
            const w = usePresentationWindowWidth();
            presWidthRenders += 1;
            return React.createElement('PresProbe', { w });
        }
        function FontProbe() {
            latestFont = usePresentationWindowFontScale();
            presFontRenders += 1;
            return React.createElement('FontProbe', { fontScale: latestFont });
        }
        function ThresholdProbe() {
            latestWide = usePresentationWindowWidthAtLeast(768);
            thresholdRenders += 1;
            return React.createElement('ThresholdProbe', { wide: latestWide });
        }

        const screen = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active={true} presentationActive={true}>
                <WidthProbe />
                <PresProbe />
                <FontProbe />
                <ThresholdProbe />
            </PluginSurfaceFocusEligibilityProvider>,
        );

        expect(widthRenders).toBe(1);
        expect(presWidthRenders).toBe(1);
        expect(presFontRenders).toBe(1);
        expect(thresholdRenders).toBe(1);
        expect(latestWidth).toBe(390);
        expect(latestFont).toBe(1);
        expect(latestWide).toBe(false);

        await act(async () => {
            dimsState.emit({ height: 510 });
            dimsState.emit({ height: 560 });
            dimsState.emit({ height: 844 });
        });
        expect(widthRenders).toBe(1);
        expect(presWidthRenders).toBe(1);
        expect(presFontRenders).toBe(1);
        expect(thresholdRenders).toBe(1);

        await act(async () => {
            dimsState.emit({ width: 412 });
        });
        expect(widthRenders).toBe(2);
        expect(presWidthRenders).toBe(2);
        expect(presFontRenders).toBe(1);
        expect(thresholdRenders).toBe(1);
        expect(latestWidth).toBe(412);

        await act(async () => {
            dimsState.emit({ width: 820 });
        });
        expect(thresholdRenders).toBe(2);
        expect(latestWide).toBe(true);
        expect(presFontRenders).toBe(1);

        await act(async () => {
            dimsState.emit({ fontScale: 1.3 });
        });
        expect(presFontRenders).toBe(2);
        expect(latestFont).toBe(1.3);
        expect(widthRenders).toBe(3);

        await act(async () => {
            await screen.update(
                <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={false}>
                    <WidthProbe />
                    <PresProbe />
                    <FontProbe />
                    <ThresholdProbe />
                </PluginSurfaceFocusEligibilityProvider>,
            );
        });
        const presWidthBeforeHide = presWidthRenders;
        const presFontBeforeHide = presFontRenders;
        const thresholdBeforeHide = thresholdRenders;
        await act(async () => {
            dimsState.emit({ width: 390, fontScale: 1.0 });
        });
        expect(presWidthRenders).toBe(presWidthBeforeHide);
        expect(presFontRenders).toBe(presFontBeforeHide);
        expect(thresholdRenders).toBe(thresholdBeforeHide);

        await screen.unmount();
    });

    it('PaneHeaderLineView, useActionSettingsNarrowLayout, useUnauthShellLayout, and AgentInputChipPickerPopover make 0 useWindowDimensions calls and 0 renders across keyboard height jitter', async () => {
        let narrowRenders = 0;
        let unauthRenders = 0;
        let narrowValue = false;
        let unauthValue = '';

        function NarrowProbe() {
            narrowValue = useActionSettingsNarrowLayout();
            narrowRenders += 1;
            return React.createElement('NarrowProbe', { narrowValue });
        }
        function UnauthProbe() {
            unauthValue = useUnauthShellLayout();
            unauthRenders += 1;
            return React.createElement('UnauthProbe', { unauthValue });
        }

        const screen = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active={true} presentationActive={true}>
                <NarrowProbe />
                <UnauthProbe />
                <PaneHeaderLineView line={{ segments: ['Machine online'] }} />
                <AgentInputChipPickerPopover
                    open={false}
                    title="Agent"
                    options={[]}
                    onSelect={() => {}}
                    onRequestClose={() => {}}
                    anchorRef={{ current: null }}
                />
            </PluginSurfaceFocusEligibilityProvider>,
        );

        expect(dimsState.useWindowDimensionsCalls).toBe(0);
        expect(narrowValue).toBe(true);
        expect(unauthValue).toBe('compact');
        const initialNarrow = narrowRenders;
        const initialUnauth = unauthRenders;

        await act(async () => {
            dimsState.emit({ height: 510 });
            dimsState.emit({ height: 540 });
            dimsState.emit({ height: 844 });
        });

        expect(dimsState.useWindowDimensionsCalls).toBe(0);
        expect(narrowRenders).toBe(initialNarrow);
        expect(unauthRenders).toBe(initialUnauth);

        await screen.unmount();
    });
});
