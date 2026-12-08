import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { invokeTestInstanceHandler, renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('@/text', async () => {
    const { installTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return installTextModuleMock({ translate: (key: string) => key })();
});

vi.mock('react-native-unistyles', async () => {
    const { installUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return installUnistylesMock()();
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: (props: React.Attributes & Record<string, unknown>) => React.createElement('Ionicons', props),
}));

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: React.Attributes & Record<string, unknown>) => React.createElement('DropdownMenu', props),
}));

afterEach(() => {
    standardCleanup();
});

describe('SessionListHeaderControls', () => {
    it('toggles search from the header trigger', async () => {
        const { SessionListHeaderControls } = await import('./SessionListHeaderControls');
        const onSearchOpenChange = vi.fn();
        const baseProps = {
            allKnownTags: [],
            selectedTags: [],
            onSelectedTagsChange: vi.fn(),
            onSearchOpenChange,
            viewMenu: null,
        };
        const screen = await renderScreen(<SessionListHeaderControls {...baseProps} searchOpen={false} />);

        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId('session-list-search-trigger'), 'onPress', { stopPropagation: vi.fn() });
        });
        expect(onSearchOpenChange.mock.lastCall?.[0]).toBe(true);

        await screen.update(<SessionListHeaderControls {...baseProps} searchOpen={true} />);
        expect(screen.findByTestId('session-list-search-trigger')?.props.accessibilityState).toEqual({ selected: true });
        // The input lives in the pinned search bar, never inside this recyclable header row.
        expect(screen.findAllByTestId('session-list-search-input')).toHaveLength(0);

        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId('session-list-search-trigger'), 'onPress', { stopPropagation: vi.fn() });
        });
        expect(onSearchOpenChange).toHaveBeenLastCalledWith(false);
    });
});

describe('SessionListSearchBar', () => {
    const baseProps = {
        autoFocus: true,
        onQueryChange: vi.fn(),
        onFocus: vi.fn(),
        onLayout: vi.fn(),
    };

    it('closes search from the clear control while the trailing accessory is idle', async () => {
        const { SessionListSearchBar } = await import('./search/SessionListSearchBar');
        const onClose = vi.fn();
        const screen = await renderScreen(
            <SessionListSearchBar {...baseProps} query="memory" trailingAccessory={null} onClose={onClose} />,
        );

        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId('session-list-search-clear'), 'onPress', { stopPropagation: vi.fn() });
        });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('closes search on Escape', async () => {
        const { SessionListSearchBar } = await import('./search/SessionListSearchBar');
        const onClose = vi.fn();
        const screen = await renderScreen(<SessionListSearchBar {...baseProps} query="" onClose={onClose} />);

        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId('session-list-search-input'), 'onKeyPress', { nativeEvent: { key: 'Escape' } });
        });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('shows busy content in the clear control slot without changing the slot', async () => {
        const { SessionListSearchBar } = await import('./search/SessionListSearchBar');
        const screen = await renderScreen(
            <SessionListSearchBar {...baseProps} query="vector" trailingAccessory={<IoniconsTestNode />} onClose={vi.fn()} />,
        );
        const slotStyle = screen.findByTestId('session-list-search-trailing-accessory')?.props.style;
        expect(screen.findByTestId('session-list-search-trailing-accessory-content')).toBeTruthy();
        expect(screen.findByTestId('session-list-search-clear')).toBeNull();

        await screen.update(
            <SessionListSearchBar {...baseProps} query="vector" trailingAccessory={null} onClose={vi.fn()} />,
        );
        expect(screen.findByTestId('session-list-search-trailing-accessory')?.props.style).toEqual(slotStyle);
        expect(screen.findAllByTestId('session-list-search-trailing-accessory-content')).toHaveLength(0);
        expect(screen.findByTestId('session-list-search-clear')).toBeTruthy();
    });
});

function IoniconsTestNode() {
    return React.createElement('View', { testID: 'session-list-search-trailing-accessory-content' });
}
