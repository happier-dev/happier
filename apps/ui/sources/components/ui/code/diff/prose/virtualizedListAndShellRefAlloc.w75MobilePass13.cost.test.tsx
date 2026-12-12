import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listStats = vi.hoisted(() => ({
    capturedProps: [] as Array<Record<string, unknown>>,
}));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/components/ui/lists/virtualized/VirtualizedList', () => ({
    VirtualizedList: React.forwardRef((props: Record<string, unknown>, _ref: unknown) => {
        listStats.capturedProps.push(props);
        return React.createElement('VirtualizedList', props);
    }),
}));

vi.mock('@/hooks/ui/useReducedMotionPreference', async () => {
    const { createReducedMotionPreferenceModuleMock } = await import('@/dev/testkit/mocks/reducedMotionPreference');
    return createReducedMotionPreferenceModuleMock(() => false);
});

const { ProseDiffViewer } = await import('@/components/ui/code/diff/prose/ProseDiffViewer');
const { ThemeDevicePickerView } = await import('@/components/settings/appearance/themeProfiles/ThemeDevicePickerView');
const { useScrollRectIntoViewRegistry } = await import('@/components/ui/scroll/useScrollRectIntoView');

describe('W75 Pass #13 — Mobile VirtualizedList prop stability & shell useRef(new Map/Set) contracts', () => {
    beforeEach(() => {
        listStats.capturedProps = [];
    });

    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('ProseDiffViewer keeps VirtualizedList keyExtractor, renderItem, and style referentially stable across re-renders', async () => {
        const oldText = Array.from({ length: 450 }, (_, i) => `Paragraph line ${i} before change with extra words for threshold.`).join('\n');
        const newText = Array.from({ length: 450 }, (_, i) => `Paragraph line ${i} UPDATED after change with extra words for threshold.`).join('\n');

        const screen = await renderScreen(
            <ProseDiffViewer
                mode="text"
                oldText={oldText}
                newText={newText}
                prose={{ oldLabel: 'Before', newLabel: 'After' }}
                testID="prose-cost"
            />,
        );
        for (let i = 0; i < 3; i += 1) {
            // Change label prop while lines/renderRow stay identical so ProseSide re-renders ProseRows.
            await screen.update(
                <ProseDiffViewer
                    mode="text"
                    oldText={oldText}
                    newText={newText}
                    prose={{ oldLabel: 'Before', newLabel: `After ${i}` }}
                    testID="prose-cost"
                />,
            );
        }

        // ProseSides renders Old side (1x) + New side (4x when newLabel changes) = 5 captures total.
        expect(listStats.capturedProps.length).toBe(5);
        const newSideData = listStats.capturedProps[listStats.capturedProps.length - 1]!.data;
        const newSideCaptures = listStats.capturedProps.filter((p) => p.data === newSideData);
        expect(newSideCaptures.length).toBe(4);
        const keyExtractors = new Set(listStats.capturedProps.map((p) => p.keyExtractor));
        const newSideRenderItems = new Set(newSideCaptures.map((p) => p.renderItem));
        const styles = new Set(newSideCaptures.map((p) => p.style));
        expect(keyExtractors.size).toBe(1);
        expect(newSideRenderItems.size).toBe(1);
        expect(styles.size).toBe(1);
    });

    it('ThemeDevicePickerView keeps VirtualizedList renderItem referentially stable across parent re-renders', async () => {
        const rows = [
            { id: 'd1', name: 'iPhone', isThisDevice: true, selected: false, status: 'idle', currentThemeName: 'Light', subtitle: null },
            { id: 'd2', name: 'iPad', isThisDevice: false, selected: true, status: 'idle', currentThemeName: 'Dark', subtitle: null },
        ] as any;
        const onToggle = vi.fn();
        const onUse = vi.fn();
        const onDismiss = vi.fn();
        const onRetry = vi.fn();

        const screen = await renderScreen(
            <ThemeDevicePickerView
                themeName="Midnight"
                mode="dark"
                state="ready"
                rows={rows}
                dispatching={false}
                onToggle={onToggle}
                onUse={onUse}
                onDismiss={onDismiss}
                onRetry={onRetry}
                testID="tdp"
            />,
        );
        for (let i = 0; i < 3; i += 1) {
            await screen.update(
                <ThemeDevicePickerView
                    themeName={`Midnight-${i}`}
                    mode="dark"
                    state="ready"
                    rows={rows}
                    dispatching={false}
                    onToggle={onToggle}
                    onUse={onUse}
                    onDismiss={onDismiss}
                    onRetry={onRetry}
                    testID="tdp"
                />,
            );
        }

        expect(listStats.capturedProps.length).toBe(4);
        const renderItems = new Set(listStats.capturedProps.map((p) => p.renderItem));
        expect(renderItems.size).toBe(1);
    });

    it('useScrollRectIntoViewRegistry allocates 0 Map/Set instances on steady-state re-renders', async () => {
        let mapAllocs = 0;
        let setAllocs = 0;
        const RealMap = globalThis.Map;
        const RealSet = globalThis.Set;

        function ControlHarness({ tick }: { tick: number }) {
            return React.createElement('View', { testID: `ctrl-${tick}` });
        }
        function HookHarness({ tick }: { tick: number }) {
            useScrollRectIntoViewRegistry({ activeKey: `row-${tick}` });
            return React.createElement('View', { testID: `tick-${tick}` });
        }

        const controlScreen = await renderScreen(<ControlHarness tick={0} />);
        const hookScreen = await renderScreen(<HookHarness tick={0} />);

        class CountingMap<K, V> extends RealMap<K, V> {
            constructor(entries?: readonly (readonly [K, V])[] | null) {
                super(entries);
                mapAllocs += 1;
            }
        }
        class CountingSet<T> extends RealSet<T> {
            constructor(values?: readonly T[] | null) {
                super(values);
                setAllocs += 1;
            }
        }
        vi.stubGlobal('Map', CountingMap);
        vi.stubGlobal('Set', CountingSet);

        for (let i = 1; i <= 5; i += 1) {
            await controlScreen.update(<ControlHarness tick={i} />);
        }
        const controlMapAllocs = mapAllocs;
        const controlSetAllocs = setAllocs;

        mapAllocs = 0;
        setAllocs = 0;
        for (let i = 1; i <= 5; i += 1) {
            await hookScreen.update(<HookHarness tick={i} />);
        }

        expect(mapAllocs - controlMapAllocs).toBe(0);
        expect(setAllocs - controlSetAllocs).toBe(0);
    });
});
