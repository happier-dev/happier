import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const dimsState = vi.hoisted(() => ({
    width: 390,
    height: 844,
    listeners: new Set<() => void>(),
    useWindowDimensionsCalls: 0,
    emit(next: { width: number; height: number }) {
        dimsState.width = next.width;
        dimsState.height = next.height;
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
            get: () => ({ width: dimsState.width, height: dimsState.height, scale: 3, fontScale: 1 }),
            addEventListener: (_event: string, listener: () => void) => {
                dimsState.listeners.add(listener);
                return { remove: () => dimsState.listeners.delete(listener) };
            },
        },
        useWindowDimensions: () => {
            dimsState.useWindowDimensionsCalls += 1;
            return { width: dimsState.width, height: dimsState.height, scale: 3, fontScale: 1 };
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

vi.mock('@/components/ui/panels/ResizableDockedPane', () => ({
    ResizableDockedPane: (props: any) => React.createElement('ResizableDockedPane', props, props.children),
}));

vi.mock('@/components/settings/shell/SettingsSidebar', () => ({
    SettingsSidebar: () => React.createElement('SettingsSidebar'),
}));

import * as isMobileMod from '@/components/sessions/layout/isMobileLayoutWidth';
import { useCompactStatusRowActions } from '@/components/sessions/agentInput/instrumentStrip/statusRowTrailingActions';
import { SettingsShell } from '@/components/settings/shell/SettingsShell';
import { resolveDetailPhoneBarFit, resolveDetailPhonePlacement } from '@/components/navigation/mobile/chrome/bars/detailPhoneNavigationProjection';
import { useDetailPhoneBarPresentation } from '@/components/navigation/mobile/chrome/bars/detailPhoneNavigation';

describe('W79 Mobile P15 — viewport subscription narrowing & phone nav chrome cost contracts', () => {
    beforeEach(() => {
        dimsState.width = 390;
        dimsState.height = 844;
        dimsState.listeners.clear();
        dimsState.useWindowDimensionsCalls = 0;
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('exports canonical useIsMobileLayoutWidth and narrows statusRowTrailingActions to 0 renders on height/same-side jitter', async () => {
        expect(typeof (isMobileMod as Record<string, unknown>).useIsMobileLayoutWidth).toBe('function');
        const useIsMobileLayoutWidth = (isMobileMod as any).useIsMobileLayoutWidth as () => boolean;

        let mobileRenders = 0;
        let compactRenders = 0;
        function Probe() {
            const mobile = useIsMobileLayoutWidth();
            mobileRenders += 1;
            const compact = useCompactStatusRowActions();
            compactRenders += 1;
            return React.createElement('Probe', { mobile, compact });
        }

        const screen = await renderScreen(<Probe />);
        expect(mobileRenders).toBe(1);
        expect(compactRenders).toBe(1);
        expect(dimsState.useWindowDimensionsCalls).toBe(0);

        await act(async () => {
            dimsState.emit({ width: 390, height: 520 });
            dimsState.emit({ width: 390, height: 540 });
            dimsState.emit({ width: 414, height: 896 });
            dimsState.emit({ width: 500, height: 844 });
        });
        expect(mobileRenders).toBe(1);
        expect(compactRenders).toBe(1);

        await act(async () => {
            dimsState.emit({ width: 600, height: 844 });
        });
        expect(compactRenders).toBe(2);
        expect(screen.findByType('Probe').props).toEqual({ mobile: true, compact: false });

        await act(async () => {
            dimsState.emit({ width: 900, height: 844 });
        });
        expect(mobileRenders).toBe(3);
        expect(screen.findByType('Probe').props).toEqual({ mobile: false, compact: false });
    });

    it('SettingsShell consumes canonical useViewportClass instead of raw useWindowDimensions (0 rerenders on keyboard/height jitter)', async () => {
        let childRenders = 0;
        const Child = React.memo(function Child() {
            childRenders += 1;
            return React.createElement('Child', { testID: 'settings-child' });
        });

        await renderScreen(
            <SettingsShell>
                <Child />
            </SettingsShell>,
        );
        expect(dimsState.useWindowDimensionsCalls).toBe(0);
        expect(childRenders).toBe(1);

        await act(async () => {
            dimsState.emit({ width: 390, height: 500 });
            dimsState.emit({ width: 390, height: 620 });
            dimsState.emit({ width: 430, height: 932 });
        });
        expect(dimsState.useWindowDimensionsCalls).toBe(0);
        expect(childRenders).toBe(1);
    });

    it('detailPhoneNavigationProjection avoids O(N*M) overflow.some inside ordered.filter and detailPhoneNavigation stabilizes menu props', async () => {
        const items = Array.from({ length: 40 }, (_, i) => ({
            id: i === 0 ? 'chat' : `item-${i}`,
            navigation: { kind: i % 2 === 0 ? ('page' as const) : ('companion' as const) },
            phonePlacement: i < 4 ? ('bar' as const) : ('more' as const),
            defaultPlacement: i < 4 ? ('pinned' as const) : ('overflow' as const),
            allowedPlacements: ['pinned', 'overflow'] as const,
        }));
        const placement = resolveDetailPhonePlacement(items, undefined, 'bottom');

        const someSpy = vi.spyOn(Array.prototype, 'some');
        const fit = resolveDetailPhoneBarFit(placement, 4, 'more', { activeId: 'chat' });
        expect(fit.behindMore.length).toBeGreaterThan(20);
        expect(someSpy.mock.calls.length).toBeLessThan(5);
        someSpy.mockRestore();

        const captured: Array<{ onCustomize: unknown; activeTrigger: unknown }> = [];
        const select = vi.fn();
        const onCustomize = vi.fn();
        const menuItems = items.slice(0, 6).map((item) => ({
            ...item,
            title: item.id,
            icon: 'chat-circle' as const,
            phonePlacement: item.phonePlacement,
        }));
        const menuPlacement = resolveDetailPhonePlacement(
            menuItems,
            { orderedIds: [], placements: {} },
            'bottom',
        );

        function Host(props: { tick: number }) {
            const pres = useDetailPhoneBarPresentation({
                items: menuItems,
                placement: {
                    ...menuPlacement,
                    preferences: menuPlacement.preferences ?? { orderedIds: [], placements: {} },
                },
                address: { kind: 'session', surfaceId: 'session-detail' } as any,
                pageKind: 'session',
                activeId: 'chat',
                select,
                native: true,
                onCustomize,
            });
            const moreEl = (pres.menu as React.ReactElement<any>).props.children[0] as React.ReactElement<any>;
            captured.push({
                onCustomize: moreEl.props.onCustomize,
                activeTrigger: moreEl.props.activeTrigger,
            });
            return React.createElement('Host', { tick: props.tick });
        }

        const screen = await renderScreen(<Host tick={1} />);
        await screen.update(<Host tick={2} />);
        await screen.update(<Host tick={3} />);
        expect(captured.length).toBe(3);
        expect(new Set(captured.map((c) => c.onCustomize)).size).toBe(1);
    });
});
