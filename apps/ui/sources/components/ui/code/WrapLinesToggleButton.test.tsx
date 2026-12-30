import * as React from 'react';
import { Dimensions } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setWrapLines = vi.fn();
let wrapLines = false;

vi.mock('@/sync/domains/state/storage', () => ({
    useSettingMutable: (key: string) => {
        if (key === 'wrapLinesInDiffs') return [wrapLines, setWrapLines];
        if (key === 'filesDiffPresentationStyle') return ['unified', vi.fn()];
        throw new Error(`Unexpected setting: ${key}`);
    },
}));

vi.mock('@/components/ui/buttons/IconButton', () => ({
    IconButton: (props: Record<string, unknown>) => React.createElement('IconButton', props),
}));

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

describe('WrapLinesToggleButton', () => {
    beforeEach(() => {
        wrapLines = false;
        setWrapLines.mockClear();
    });

    it('exposes the global wrap setting through the canonical accessible icon action', async () => {
        const { WrapLinesToggleButton } = await import('./WrapLinesToggleButton');
        const screen = await renderScreen(<WrapLinesToggleButton />);
        const button = screen.findByType('IconButton' as never);

        expect(button.props).toEqual(expect.objectContaining({
            iconName: 'arrow-elbow-down-left',
            variant: 'plain',
            accessibilityRole: 'switch',
            checked: false,
            selected: false,
        }));
        await pressTestInstanceAsync(button, 'WrapLinesToggleButton');
        expect(setWrapLines).toHaveBeenCalledWith(true);
    });

    it('keeps wrapping active without writing the Account preference on an unsized phone', async () => {
        const window = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
        try {
            const { WrapLinesToggleButton } = await import('./WrapLinesToggleButton');
            const { useChangedFilesReviewDisplayMenu } = await import('@/components/workspaces/scm/review/ChangedFilesReviewMoreMenu');
            const screen = await renderScreen(<WrapLinesToggleButton />);
            const button = screen.findByType('IconButton' as never);
            const menu = await renderHook(() => useChangedFilesReviewDisplayMenu({
                diffArea: 'pending',
                availableDiffAreas: [],
                diffAreaLabels: { pending: 'Working tree', included: 'Staged', both: 'All changes' },
                onDiffArea: () => undefined,
            }));
            expect.soft(button.props).toMatchObject({ checked: true, disabled: true });
            expect.soft(menu.getCurrent().items.find((item) => item.id === 'wrap')).toMatchObject({ checked: true, disabled: true });
            await pressTestInstanceAsync(button);
            menu.getCurrent().select('wrap');
            expect(setWrapLines).not.toHaveBeenCalled();
        } finally {
            window.mockRestore();
        }
    });

    it('keeps the glyph stable while selected state carries the setting', async () => {
        wrapLines = true;
        const { WrapLinesToggleButton } = await import('./WrapLinesToggleButton');
        const screen = await renderScreen(<WrapLinesToggleButton />);
        const button = screen.findByType('IconButton' as never);

        expect(button.props.iconName).toBe('arrow-elbow-down-left');
        expect(button.props.selected).toBe(true);
        expect(button.props.checked).toBe(true);
    });
});
