import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPartialStorageModuleMock } from '@/dev/testkit/mocks/storage';
import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { storage } from '@/sync/domains/state/storageStore';
import { installCodeDiffCommonModuleMocks } from './codeDiffTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const setFilesDiffPresentationStyle = vi.fn();
let styleSettingValue: 'unified' | 'split' | undefined = 'unified';

installCodeDiffCommonModuleMocks({
    storage: async (importOriginal) =>
        await createPartialStorageModuleMock(importOriginal, {
            useSettingMutable: (key: string) => {
                if (key === 'filesDiffPresentationStyle') return [styleSettingValue, setFilesDiffPresentationStyle];
                return [null, vi.fn()];
            },
        }),
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                dark: false,
                colors: {
                    divider: '#ddd',
                    surfaceHigh: '#fff',
                    surfaceHighest: '#fff',
                    textSecondary: '#666',
                },
            },
        });
    },
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

describe('DiffPresentationStyleToggleButton', () => {
    const initialState = storage.getState();
    let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>>;

    beforeEach(async () => {
        browser = await installBrowserRuntimeForTests({ url: 'http://localhost/' });
        vi.stubGlobal('Worker', class Worker {});
        storage.setState({ settings: { ...initialState.settings, filesDiffRendererMode: 'pierre' } });
    });

    afterEach(() => {
        standardCleanup();
        storage.setState(initialState, true);
        browser?.restore();
    });

    it.each(['icon', 'segmented'] as const)('leaves Split unavailable with the Happier renderer (%s)', async (presentation) => {
        setFilesDiffPresentationStyle.mockClear();
        styleSettingValue = 'split';
        storage.setState({ settings: {
            ...initialState.settings, filesDiffRendererMode: 'happier', filesDiffPresentationStyle: 'split',
        } });
        const { DiffPresentationStyleToggleButton } = await import('./DiffPresentationStyleToggleButton');
        const { DiffPresentationWidthProvider } = await import('./diffPresentationStyle');
        const screen = await renderScreen(
            <DiffPresentationWidthProvider widthPx={1100}>
                <DiffPresentationStyleToggleButton presentation={presentation} />
            </DiffPresentationWidthProvider>,
        );
        try {
            expect(screen.findByTestId('diff-presentation:split')).toBeNull();
            expect(screen.findAllByProps({ accessibilityRole: 'button' })).toHaveLength(0);
            expect(setFilesDiffPresentationStyle).not.toHaveBeenCalled();
            expect(storage.getState().settings.filesDiffPresentationStyle).toBe('split');
        } finally {
            await screen.unmount();
        }
    });

    it('offers both view choices explicitly and applies the selected view', async () => {
        setFilesDiffPresentationStyle.mockClear();
        styleSettingValue = 'unified';
        const { DiffPresentationStyleToggleButton } = await import('./DiffPresentationStyleToggleButton');
        const { DiffPresentationWidthProvider } = await import('./diffPresentationStyle');
        const screen = await renderScreen(<DiffPresentationWidthProvider widthPx={1100}><DiffPresentationStyleToggleButton presentation="segmented" /></DiffPresentationWidthProvider>);
        await screen.pressByTestIdAsync('diff-presentation:split');
        expect(setFilesDiffPresentationStyle).toHaveBeenCalledWith('split');
    });
    it('names the segments by the choice alone, not by the setting title that serves as the tooltip', async () => {
        styleSettingValue = 'unified';
        const { DiffPresentationStyleToggleButton } = await import('./DiffPresentationStyleToggleButton');
        const { DiffPresentationWidthProvider } = await import('./diffPresentationStyle');
        const screen = await renderScreen(<DiffPresentationWidthProvider widthPx={1100}><DiffPresentationStyleToggleButton presentation="segmented" /></DiffPresentationWidthProvider>);
        const labels = screen.findAll((node) => typeof node.type === 'string' && node.children.length === 1 && typeof node.children[0] === 'string').map((node) => node.children[0]);
        expect(labels).toContain('settingsSourceControl.page.files.unified');
        expect(labels).toContain('settingsSourceControl.page.files.split');
        expect(labels.some((label) => String(label).includes('diffPresentation.options'))).toBe(false);
    });
    it('toggles unified -> split', async () => {
        setFilesDiffPresentationStyle.mockClear();
        styleSettingValue = 'unified';
        const { DiffPresentationStyleToggleButton } = await import('./DiffPresentationStyleToggleButton');

        const screen = await renderScreen(<DiffPresentationStyleToggleButton />);
        const pressable = screen.findByProps({ accessibilityRole: 'button' });
        await pressTestInstanceAsync(pressable, 'DiffPresentationStyleToggleButton');

        expect(setFilesDiffPresentationStyle).toHaveBeenCalledWith('split');
    });

    it('defaults to unified when the setting is missing', async () => {
        setFilesDiffPresentationStyle.mockClear();
        styleSettingValue = undefined;
        const { DiffPresentationStyleToggleButton } = await import('./DiffPresentationStyleToggleButton');

        const screen = await renderScreen(<DiffPresentationStyleToggleButton />);
        const pressable = screen.findByProps({ accessibilityRole: 'button' });
        await pressTestInstanceAsync(pressable, 'DiffPresentationStyleToggleButton');

        expect(setFilesDiffPresentationStyle).toHaveBeenCalledWith('split');
    });

    it('does not offer split where the pane is too narrow to draw it, and says why', async () => {
        setFilesDiffPresentationStyle.mockClear();
        styleSettingValue = 'unified';
        const { DiffPresentationStyleToggleButton } = await import('./DiffPresentationStyleToggleButton');
        const { DiffPresentationWidthProvider } = await import('./diffPresentationStyle');

        const screen = await renderScreen(
            <DiffPresentationWidthProvider widthPx={600}>
                <DiffPresentationStyleToggleButton />
            </DiffPresentationWidthProvider>,
        );
        const pressable = screen.findByProps({ accessibilityRole: 'button' });
        await pressTestInstanceAsync(pressable, 'DiffPresentationStyleToggleButton');

        expect(setFilesDiffPresentationStyle).not.toHaveBeenCalled();
        expect(screen.findAll((node) => node.props?.accessibilityHint === 'detailsSurface.chrome.splitNeedsWiderPane').length).toBeGreaterThan(0);
    });

    it('offers split once the pane is wide enough', async () => {
        setFilesDiffPresentationStyle.mockClear();
        styleSettingValue = 'unified';
        const { DiffPresentationStyleToggleButton } = await import('./DiffPresentationStyleToggleButton');
        const { DiffPresentationWidthProvider } = await import('./diffPresentationStyle');

        const screen = await renderScreen(
            <DiffPresentationWidthProvider widthPx={1100}>
                <DiffPresentationStyleToggleButton />
            </DiffPresentationWidthProvider>,
        );
        await pressTestInstanceAsync(screen.findByProps({ accessibilityRole: 'button' }), 'DiffPresentationStyleToggleButton');
        expect(setFilesDiffPresentationStyle).toHaveBeenCalledWith('split');
    });
});
