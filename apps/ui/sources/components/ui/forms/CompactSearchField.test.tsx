/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installFormsCommonModuleMocks } from './formsTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installFormsCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock();
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock();
    },
});

const inputFocus = vi.hoisted(() => ({ calls: 0 }));

// The app `TextInput` adds font scaling (a settings boundary); the host input's focus handle is what
// the field's frame drives.
vi.mock('@/components/ui/text/Text', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/components/ui/text/Text')>()),
    TextInput: React.forwardRef((props: Record<string, unknown>, ref) => {
        React.useImperativeHandle(ref, () => ({ focus: () => { inputFocus.calls += 1; } }), []);
        return React.createElement('TextInput', props);
    }),
}));

vi.mock('@/components/ui/icons/Icon', () => ({
    Icon: () => null,
    ICON_SIZE: { xs: 14 },
}));

// The anchored surface portals into the DOM, which the test renderer cannot host; its geometry is the DOM suite's.
vi.mock('@/components/ui/overlays/AnchoredTooltip', () => ({
    default: (props: { testID?: string; label: string }) => React.createElement('View', { testID: props.testID }, props.label),
}));

// Resolve the source dependency closure during collection, outside each interaction test's clock.
await import('./CompactSearchField');

describe('CompactSearchField', () => {
    it('offers Find only while the shared collection field is unfolded', async () => {
        const { CompactSearchField } = await import('./CompactSearchField');
        const { CollectionFoldedSearchContext } = await import('@happier-dev/plugin-ui/presentation');
        const { KeyboardShortcutProvider, useKeyboardCommand, useKeyboardShortcutContextSnapshot } = await import('@/keyboard/KeyboardShortcutProvider');
        let execute: ReturnType<typeof useKeyboardCommand> | undefined;
        let snapshot: ReturnType<typeof useKeyboardShortcutContextSnapshot> | undefined;
        function Commands() {
            execute = useKeyboardCommand();
            snapshot = useKeyboardShortcutContextSnapshot();
            return null;
        }
        const foldedSearch = { listRef: { current: null } };
        const renderField = (folded: boolean) => <KeyboardShortcutProvider handlers={{}}>
            <CollectionFoldedSearchContext.Provider value={folded ? foldedSearch : null}>
                <CompactSearchField value="" onChangeText={() => {}} placeholder="Search projects" />
            </CollectionFoldedSearchContext.Provider>
            <Commands />
        </KeyboardShortcutProvider>;

        const screen = await renderScreen(renderField(true));
        const hasFallback = () => snapshot?.registration?.find.hasOpenFallback();
        const before = inputFocus.calls;
        try {
            expect(hasFallback()).toBe(false);
            expect(execute?.('find.open')).toBe(false);
            expect(inputFocus.calls).toBe(before);

            await screen.update(renderField(false));
            expect(hasFallback()).toBe(true);
            await act(async () => { expect(execute?.('find.open')).toBe(true); });
            expect(inputFocus.calls).toBe(before + 1);

            await screen.update(renderField(true));
            expect(hasFallback()).toBe(false);
            expect(execute?.('find.open')).toBe(false);
            expect(inputFocus.calls).toBe(before + 1);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps its help to a pointer: focus, typing and an opened step never lay the placeholder again over the line beneath (R6 D2)', async () => {
        const { CompactSearchField } = await import('./CompactSearchField');
        const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
        const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}>
            <CompactSearchField testID="search" value="" onChangeText={() => {}} placeholder="Search the catalog" autoFocus />
        </KeyboardShortcutProvider>);
        try {
            const help = () => screen.findAllHostsByTestId('search.help-tooltip');
            await act(async () => { screen.findHostByTestId('search.help')?.props.onFocus?.({}); });
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(help()).toHaveLength(0);
            await act(async () => { screen.findHostByTestId('search.help')?.props.onPointerEnter?.({ nativeEvent: { pointerType: 'mouse' } }); });
            await vi.waitFor(() => expect(help()).toHaveLength(1));
        } finally {
            await screen.unmount();
        }
    });

    it('applies caller geometry through a native layout wrapper without restyling the shared field', async () => {
        const { CompactSearchField } = await import('./CompactSearchField');
        const { flattenTestStyle } = await import('@/dev/testkit');
        const geometry = { flex: 1, minWidth: 0, marginLeft: 4, maxWidth: '100%' as const };
        const screen = await renderScreen(
            <CompactSearchField testID="search" value="" onChangeText={() => {}} placeholder="Search" style={geometry} />,
        );
        const wrapper = screen.findByTestId('search.layout');
        expect(wrapper).not.toBeNull();
        expect(flattenTestStyle(wrapper!.props.style)).toMatchObject(geometry);
        const field = screen.findByTestId('search.field');
        expect(flattenTestStyle(field!.props.style)).not.toHaveProperty('marginLeft');
        expect(field!.props.onPress).toEqual(expect.any(Function));
    });

    it("sets its text on the shared field's text step and fills the drawn well, like every other field (L6)", async () => {
        // Without a step of its own the input drew the platform default inside a 20 pt box, and iOS cut the
        // placeholder at its baseline ("Go to file", PHONE-GEOMETRY-1110 L6).
        const { CompactSearchField } = await import('./CompactSearchField');
        const { flattenTestStyle } = await import('@/dev/testkit');
        const { resolveHappierFieldTextInputMetrics } = await import('@happier-dev/plugin-ui/presentation');
        const screen = await renderScreen(
            <CompactSearchField testID="search" value="" onChangeText={() => {}} placeholder="Go to file" />,
        );
        const input = screen.tree.root.findByType('TextInput' as never);
        const field = resolveHappierFieldTextInputMetrics({});
        expect(flattenTestStyle(input.props.style)).toMatchObject({
            fontSize: field.fontSize,
            lineHeight: field.lineHeight,
            minHeight: field.minHeight,
        });
    });

    it('runs an explicit search on submit and stays read-only while the list cannot be searched', async () => {
        const onSubmit = vi.fn();
        const { CompactSearchField } = await import('./CompactSearchField');
        const screen = await renderScreen(
            <CompactSearchField
                testID="search"
                value="triage"
                onChangeText={() => {}}
                placeholder="Search every source"
                onSubmitEditing={onSubmit}
                editable={false}
            />,
        );
        const input = screen.tree.root.findByType('TextInput' as never);
        expect(input.props.editable).toBe(false);
        expect(input.props.returnKeyType).toBe('search');
        await act(async () => {
            (input.props.onSubmitEditing as () => void)();
        });
        expect(onSubmit).toHaveBeenCalledTimes(1);
    });

    it('filters as the user types when no explicit search is wired', async () => {
        const { CompactSearchField } = await import('./CompactSearchField');
        const screen = await renderScreen(
            <CompactSearchField testID="search" value="" onChangeText={() => {}} placeholder="Search" />,
        );
        const input = screen.tree.root.findByType('TextInput' as never);
        expect(input.props.returnKeyType).toBeUndefined();
        expect(input.props.onSubmitEditing).toBeUndefined();
    });

    it('leaves keyboard focus to the input: the frame around it is not a tab stop', async () => {
        // On web a Pressable is a tab stop by default; a focused frame shows the browser's ring and no
        // caret, and a dialog's initial focus would land on it instead of the input.
        const { CompactSearchField } = await import('./CompactSearchField');
        const screen = await renderScreen(
            <CompactSearchField testID="search" value="" onChangeText={() => {}} placeholder="Search" />,
        );
        const frame = screen.findByTestId('search.field');
        expect(frame?.props.tabIndex).toBe(-1);
    });

    it('focuses the input when the field around it is tapped (icon, padding, border)', async () => {
        inputFocus.calls = 0;
        const { CompactSearchField } = await import('./CompactSearchField');
        const screen = await renderScreen(
            <CompactSearchField testID="search" value="" onChangeText={() => {}} placeholder="Search" />,
        );
        const frame = screen.findByTestId('search.field');
        if (!frame) throw new Error('Missing search field frame');
        await act(async () => {
            (frame.props.onPress as () => void)();
        });
        expect(inputFocus.calls).toBe(1);
        // The frame is not a second control for assistive technology or the keyboard.
        expect(frame.props.accessible).toBe(false);
        expect(frame.props.focusable).toBe(false);
    });

    it('draws the compact 32px field on every platform; a finger reaches it through the hit area', async () => {
        const { HappierUiPlatformProvider } = await import('@happier-dev/plugin-ui/environment');
        const { CompactSearchField } = await import('./CompactSearchField');
        const { flattenTestStyle } = await import('@/dev/testkit');
        const minHeightOn = async (platform: 'ios' | 'android' | 'web') => {
            const screen = await renderScreen(
                <HappierUiPlatformProvider platform={{ platform, colorScheme: 'light' }}>
                    <CompactSearchField testID="search" value="" onChangeText={() => {}} placeholder="Search" />
                </HappierUiPlatformProvider>,
            );
            const value = flattenTestStyle(screen.findByTestId('search.field')!.props.style).minHeight;
            await screen.unmount();
            return value;
        };
        // A touch target is a hit area, not a drawn size (DESIGN.md): the well keeps the lab's 32px.
        expect(await minHeightOn('ios')).toBe(32);
        expect(await minHeightOn('android')).toBe(32);
        expect(await minHeightOn('web')).toBe(32);
    });

    it('draws one compact frame: no vertical padding past its height and a 10px leading inset for the glass', async () => {
        const { CompactSearchField, COMPACT_SEARCH_FIELD_METRICS } = await import('./CompactSearchField');
        const { flattenTestStyle } = await import('@/dev/testkit');
        const screen = await renderScreen(<CompactSearchField testID="search" value="" onChangeText={() => {}} placeholder="Search" />);
        const field = flattenTestStyle(screen.findByTestId('search.field')!.props.style);
        expect(field.paddingLeft ?? field.paddingHorizontal).toBe(10);
        expect(field.paddingVertical ?? 0).toBe(0);
        expect(COMPACT_SEARCH_FIELD_METRICS.heightPx).toBe(32);
        expect(COMPACT_SEARCH_FIELD_METRICS.iconInsetPx).toBe(10);
    });
});

describe('CompactSearchField clearing', () => {
    it('offers a clear control only while the field holds a query, and clearing empties it', async () => {
        const { CompactSearchField } = await import('./CompactSearchField');
        const onChangeText = vi.fn();
        const screen = await renderScreen(
            <CompactSearchField testID="search" value="" onChangeText={onChangeText} placeholder="Search" />,
        );
        expect(screen.tree.root.findAll((node) => node.props.testID === 'search.clear')).toHaveLength(0);

        await act(async () => {
            screen.tree.update(<CompactSearchField testID="search" value="term" onChangeText={onChangeText} placeholder="Search" />);
        });
        await screen.pressByTestIdAsync('search.clear');
        expect(onChangeText).toHaveBeenCalledWith('');
    });

    it('leaves the trailing place to the control the caller put there', async () => {
        const { CompactSearchField } = await import('./CompactSearchField');
        const screen = await renderScreen(
            <CompactSearchField testID="search" value="term" onChangeText={() => {}} placeholder="Search" trailing={<React.Fragment />} />,
        );
        expect(screen.tree.root.findAll((node) => node.props.testID === 'search.clear')).toHaveLength(0);
    });
});

describe('CompactSearchField placement above a page list', () => {
    it('sits in the page content column, aligned with the sheets, instead of spanning the pane', async () => {
        const { CompactSearchField } = await import('./CompactSearchField');
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const { PAGE_COLUMN_MAX_WIDTH_PX } = await import('@/components/ui/layout/contentWidthMode');
        const { resolveItemGroupContentHorizontalInsetPx } = await import('@/components/ui/lists/itemGroupSpacing');
        const { flattenTestStyle } = await import('@/dev/testkit');
        const screen = await renderScreen(
            <ListPresentationProvider value="page">
                <CompactSearchField testID="search" value="" onChangeText={() => {}} placeholder="Search" placement="page" />
            </ListPresentationProvider>,
        );
        const column = screen.tree.root.findAll((node) => typeof node.type === 'string' && node.props.testID === 'search.column')[0];
        expect(column).toBeDefined();
        const style = flattenTestStyle(column!.props.style) as Record<string, unknown>;
        // The same column the page's sheets use: capped at the page column, centred, with the sheet inset.
        expect(typeof style.maxWidth).toBe('number');
        expect(style.maxWidth as number).toBeLessThanOrEqual(PAGE_COLUMN_MAX_WIDTH_PX.reading);
        expect(style.width).toBe('100%');
        // Centred in a band that spans the list header, as ItemGroup centres its sheets.
        const band = flattenTestStyle(column!.parent!.props.style) as Record<string, unknown>;
        expect(band.alignSelf).toBe('stretch');
        expect(band.alignItems).toBe('center');
        expect(style.paddingHorizontal).toBe(resolveItemGroupContentHorizontalInsetPx());
    });

    it('puts its accessory beside the field', async () => {
        const { CompactSearchField } = await import('./CompactSearchField');
        const { flattenTestStyle } = await import('@/dev/testkit');
        const screen = await renderScreen(
            <CompactSearchField testID="search" value="" onChangeText={() => {}} placeholder="Search" accessory={React.createElement('View', { testID: 'select' })} />,
        );
        expect(flattenTestStyle(screen.findByTestId('select')!.parent!.props.style)).toMatchObject({ flexDirection: 'row' });
    });

    it('adds no column of its own where it is placed inline (a rail or a section row)', async () => {
        const { CompactSearchField } = await import('./CompactSearchField');
        const screen = await renderScreen(
            <CompactSearchField testID="search" value="" onChangeText={() => {}} placeholder="Search" />,
        );
        expect(screen.tree.root.findAll((node) => node.props.testID === 'search.column')).toHaveLength(0);
    });
});
