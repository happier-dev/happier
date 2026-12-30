import * as React from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { act, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { installOptionalNativeModuleForTests } from '@/dev/expoModulesCoreStub';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { renderSessionSettingsEntryView, resetSessionSettingsEntryState } from './sessionSettingsEntryTestHelpers';

const native = vi.hoisted(() => ({ os: 'ios' as 'ios' | 'android' | 'web' }));
await vi.hoisted(async () => {
    const { installSessionSettingsEntryModuleMocks } = await import('./sessionSettingsEntryTestHelpers');
    installSessionSettingsEntryModuleMocks({
        reactNative: async () => {
            const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
            return createReactNativeNativeMock({ platformOS: 'ios' }, { Platform: { get OS() { return native.os; } } });
        },
        textModule: async () => ({
            ...(await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
            getLanguageNativeName: () => 'English', SUPPORTED_LANGUAGES: { en: true },
        }),
    });
});
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }));
vi.mock('expo-status-bar', () => ({ setStatusBarStyle: vi.fn() }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn() }));

const restore = installOptionalNativeModuleForTests('HappierWindowFoldMetrics', {});
afterAll(restore);
await initializeAuthRouteRuntimeForTests();
const { WindowFoldMetricsProvider } = await import('@/utils/platform/useWindowFoldMetrics');
const { useResolvedSettingsPageCatalog } = await import('@/components/settings/catalog/runtime/useResolvedSettingsPageCatalog');
const { WorkspaceRouteBody: AppearanceScreen } = await import('@/app/(app)/settings/appearance');

afterEach(() => { standardCleanup(); resetSessionSettingsEntryState(); native.os = 'ios'; });

describe('Appearance side-rail preference', () => {
    it('shows the searchable row only while iOS reports a rail edge, including with no fold division', async () => {
        let catalog: ReturnType<typeof useResolvedSettingsPageCatalog> | undefined;
        function SearchProbe() {
            catalog = useResolvedSettingsPageCatalog();
            return null;
        }
        const screen = await renderSessionSettingsEntryView(
            <WindowFoldMetricsProvider><SearchProbe /><AppearanceScreen /></WindowFoldMetricsProvider>,
        );
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(catalog?.presentationStatus).toBe('ready');
        });
        const searchRail = () => catalog?.search('systemTabBar').find(result => result.setting?.anchor === 'appearance.systemTabBar');
        expect.soft(catalog?.search('navigation').some(result => result.setting?.anchor === 'appearance.navigationPlacements')).toBe(false);
        const find = () => screen.findByTestId('settings-appearance-systemTabBar-switch');
        expect(find()).toBeNull();
        expect.soft(searchRail()).toBeUndefined();
        const observer = screen.tree.findByType('HappierWindowFoldMetrics');
        const emit = async (verticalBarEdge: unknown) => {
            await act(async () => { observer.props.onMetricsChange({ nativeEvent: { width: 466, height: 678, divisions: [], verticalBarEdge } }); });
        };
        await emit('trailing');
        expect(find()).not.toBeNull();
        expect(searchRail()?.route).toContain('appearance.systemTabBar');
        expect(screen.tree.findAll(node => node.props.setting?.anchor === 'appearance.systemTabBar').length).toBeGreaterThan(0);
        await emit(null);
        expect(find()).toBeNull();
        expect(searchRail()).toBeUndefined();
        await emit('leading');
        expect(find()).not.toBeNull();
        native.os = 'android';
        await emit('trailing');
        expect(find()).toBeNull();
    });
});
