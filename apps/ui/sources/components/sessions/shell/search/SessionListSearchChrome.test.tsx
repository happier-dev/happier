import React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { invokeTestInstanceHandler, renderScreen, standardCleanup } from '@/dev/testkit';
import { Text } from '@/components/ui/text/Text';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { installSessionShellCommonModuleMocks } from '../sessionShellTestHelpers';

const dropdownMenuSpy = vi.fn();
// The window size is a platform boundary: a test may stand the list on a phone.
const deviceOverride = vi.hoisted(() => ({ type: null as 'phone' | 'tablet' | null }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/platform/responsive')>();
    return {
        ...actual,
        useDeviceType: () => {
            const measured = actual.useDeviceType();
            return deviceOverride.type ?? measured;
        },
    };
});

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: React.Attributes & Record<string, unknown> & Readonly<{
        trigger?: (input: { toggle: () => void }) => React.ReactNode;
    }>) => {
        dropdownMenuSpy(props);
        return React.createElement('DropdownMenu', props, props.trigger?.({ toggle: vi.fn() }));
    },
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
    Octicons: 'Octicons',
}));

vi.mock('expo-image', () => ({
    Image: 'Image',
}));

installSessionShellCommonModuleMocks({
    storage: async () => ({
        useLocalSettingMutable: () => [undefined, vi.fn()] as const,
    }),
});

/** The outermost node carrying a test id (an IconButton passes its id down to its pressable). */
function firstByTestId(root: ReactTestInstance, testID: string): ReactTestInstance {
    const [node] = root.findAllByProps({ testID });
    if (!node) throw new Error(`missing ${testID}`);
    return node;
}

/** The text input itself: the innermost node carrying the input's test id and its text handler. */
function inputOf(root: ReactTestInstance): ReactTestInstance {
    const nodes = root.findAll((node) => node.props.testID === 'session-list-search-input' && typeof node.props.onChangeText === 'function');
    const node = nodes[nodes.length - 1];
    if (!node) throw new Error('missing session-list-search-input');
    return node;
}

afterEach(() => {
    standardCleanup();
    dropdownMenuSpy.mockClear();
    setReducedMotionPreferenceOverride(null);
    deviceOverride.type = null;
});

describe('SessionListSearchChrome', () => {
    it('stands on the shared column header, with no band under the title while no strip or notice shows', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                filterControl={<Text>My work</Text>}
                spacesStrip={null}
                overlays={<Text testID="space-form">Save as space</Text>}
                searchQuery=""
                onSearchQueryChange={vi.fn()}
            />,
        );
        // One column header for every sidebar column: the shared Collection list draws it, magnifier and New included.
        const head = firstByTestId(screen.root, 'session-list-search-chrome');
        expect(head.findAllByProps({ testID: 'session-list-search-input:toggle' }).length).toBeGreaterThan(0);
        expect(head.findAllByProps({ testID: 'session-list-new-session:header' }).length).toBeGreaterThan(0);
        expect(screen.findByTestId('session-list-spaces-band')).toBeNull();
        // The space form portals from the title, so it never takes a band of its own under it.
        const title = firstByTestId(screen.root, 'session-list-head-anchor');
        expect(title.findAllByProps({ testID: 'space-form' }).length).toBeGreaterThan(0);
    });

    it('opens the corpus filters from View options, beside the row choices', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const onOpen = vi.fn();
        await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                filterControl={<Text>My work</Text>}
                filterButton={{ open: false, onOpen, menu: <Text testID="session-list-filter-open">Filter</Text> }}
                searchQuery=""
                onSearchQueryChange={vi.fn()}
            />,
        );
        const viewOptions = dropdownMenuSpy.mock.calls
            .map(([props]) => props as { items?: Array<{ id: string; testID?: string }>; onSelect?: (id: string) => unknown })
            .reverse()
            .find((props) => props.items?.some((item) => item.id.startsWith('layout:')));
        const filter = viewOptions?.items?.find((item) => item.testID === 'session-list-view-filter');
        expect(filter).toBeDefined();
        await act(async () => { await viewOptions?.onSelect?.(filter!.id); });
        expect(onOpen).toHaveBeenCalledOnce();
    });

    it('puts the missing-Home notice below the controls and offers Edit space', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const { SessionListMissingHomesNotice } = await import('./SessionListFilterControl');
        const onEdit = vi.fn();
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                filterControl={<Text>My work</Text>}
                spaceNotice={<SessionListMissingHomesNotice onEdit={onEdit} />}
                searchQuery=""
                onSearchQueryChange={vi.fn()}
            />,
        );
        const title = firstByTestId(screen.root, 'session-list-head-anchor');
        expect(title.findAllByProps({ testID: 'session-list-space-missing-homes' })).toHaveLength(0);
        expect(screen.findByTestId('session-list-space-missing-homes')).not.toBeNull();
        await screen.pressByTestIdAsync('session-list-space-missing-homes-edit');
        expect(onEdit).toHaveBeenCalledOnce();
    });

    it('keeps the canonical corpus filter control beside the stable search field', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                filterControl={<Text testID="filter-control">My work</Text>}
                searchQuery=""
                onSearchQueryChange={vi.fn()}
            />,
        );

        expect(screen.findByTestId('filter-control')).not.toBeNull();
        expect(firstByTestId(screen.root, 'session-list-search-input:toggle')).toBeDefined();
    });

    it('shows an active facet as a chip under the title that turns off only that facet', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const { buildSessionListActiveFilterChips } = await import('./SessionListFilterControl');
        const { createSessionListViewFilterDefaults } = await import('./sessionListViewFilters');
        const filters = createSessionListViewFilterDefaults({ scope: 'following', coordinator: 'coordinator', homeServerIds: ['home-a'] });
        const updateFilters = vi.fn();
        const chips = (current: typeof filters) => buildSessionListActiveFilterChips({ filters: current, updateFilters }, null);
        expect(chips({ ...filters, coordinator: undefined })).toEqual([]);

        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                filterControl={<Text testID="filter-control">Following</Text>}
                filterChips={chips(filters)}
                searchQuery=""
                onSearchQueryChange={vi.fn()}
            />,
        );
        const chip = firstByTestId(screen.root, 'session-list-filter-chip-coordinator');
        await invokeTestInstanceHandler(chip, 'onPress');
        const update = updateFilters.mock.calls[0]?.[0] as (current: typeof filters) => typeof filters;
        const next = update(filters);
        expect(next.coordinator).toBeUndefined();
        expect(next).toMatchObject({ scope: 'following', homeServerIds: ['home-a'] });
    });

    it('renders the query from its single owner without a second local echo state', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const onSearchQueryChange = vi.fn();
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                searchQuery="sta"
                onSearchQueryChange={onSearchQueryChange}
            />,
        );

        const input = inputOf(screen.root);
        expect(input.props.value).toBe('sta');

        await act(async () => {
            invokeTestInstanceHandler(input, 'onChangeText', 'stab');
        });

        expect(onSearchQueryChange).toHaveBeenCalledWith('stab');
        // The chrome does not shadow the query: an unchanged prop keeps the rendered value.
        expect(inputOf(screen.root).props.value).toBe('sta');
    });

    it('offers an interactive Search everything escalation carrying the current query', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const onSearchEverything = vi.fn();
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                searchQuery="  vector  "
                onSearchQueryChange={vi.fn()}
                onSearchEverything={onSearchEverything}
            />,
        );

        const escalation = screen.root.findByProps({ testID: 'session-list-search-everything' });
        expect(escalation.props.accessibilityRole).toBe('button');
        expect(escalation.props.pointerEvents).not.toBe('none');

        await act(async () => {
            escalation.props.onPress?.({ stopPropagation: vi.fn() });
        });

        expect(onSearchEverything).toHaveBeenCalledWith('vector');
    });

    it('keeps local escalation available beside a polite retryable search-source status', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const onRetrySearch = vi.fn();
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                searchQuery="vector"
                searchStatus={{
                    message: 'Transcript search is temporarily unavailable.',
                    onRetry: onRetrySearch,
                }}
                onSearchQueryChange={vi.fn()}
                onSearchEverything={vi.fn()}
            />,
        );

        const status = screen.root.findByProps({ testID: 'session-list-search-status' });
        expect(status.props.accessibilityLiveRegion).toBe('polite');
        expect(status.props.role).toBe('status');
        expect(screen.root.findByProps({ testID: 'session-list-search-everything' })).toBeDefined();

        const retry = screen.root.findByProps({ testID: 'session-list-search-retry' });
        expect(retry.props.accessibilityRole).toBe('button');
        await act(async () => retry.props.onPress?.({ stopPropagation: vi.fn() }));
        expect(onRetrySearch).toHaveBeenCalledOnce();
    });

    it('labels the exact Home searched for transcript and Other matches results', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                searchQuery="vector"
                searchScopeLabel="Server: Studio Home"
                onSearchQueryChange={vi.fn()}
            />,
        );

        const scope = screen.root.findByProps({ testID: 'session-list-search-scope' });
        expect(scope.props.accessibilityLiveRegion).toBe('polite');
        expect(scope.findByType(Text).props.children).toBe('Server: Studio Home');
    });

    it('does not show transcript scope when there is no active query', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                searchQuery=""
                searchScopeLabel="Server: Studio Home"
                onSearchQueryChange={vi.fn()}
            />,
        );

        expect(screen.root.findAllByProps({ testID: 'session-list-search-scope' })).toHaveLength(0);
    });

    it('hides the escalation while the contextual query is empty', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                searchQuery=""
                onSearchQueryChange={vi.fn()}
                onSearchEverything={vi.fn()}
            />,
        );

        expect(screen.root.findAllByProps({ testID: 'session-list-search-everything' })).toHaveLength(0);
    });

    it('opens search in the title row in place of the title, up to New (owner 2026-12-10)', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                filterControl={<Text testID="filter-control">My work</Text>}
                searchQuery="vector"
                onSearchQueryChange={vi.fn()}
            />,
        );

        const row = firstByTestId(screen.root, 'session-list-search-chrome');
        expect(row.findAllByProps({ testID: 'session-list-search-input' }).length).toBeGreaterThan(0);
        // The field takes the title's place and the other controls' room; New stays at the row's end.
        expect(row.findAllByProps({ testID: 'filter-control' })).toHaveLength(0);
        expect(row.findAllByProps({ testID: 'session-list-search-input:toggle' })).toHaveLength(0);
        expect(row.findAllByProps({ testID: 'session-list-new-session:header' }).length).toBeGreaterThan(0);
    });

    it('closes search from one trailing close button that clears the query', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');

        function Harness() {
            const [query, setQuery] = React.useState('vector');
            return (
                <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                    searchQuery={query}
                    onSearchQueryChange={setQuery}
                />
            );
        }

        const screen = await renderScreen(<Harness />);
        // One dismiss action: no separate "clear" beside a "collapse" chevron.
        expect(screen.root.findAllByProps({ testID: 'session-list-search-clear' })).toHaveLength(0);
        const field = firstByTestId(screen.root, 'session-list-search-input.field');
        const close = firstByTestId(field, 'session-list-search-input:close');
        // Trailing: the close control comes after the input inside the field.
        const order = field.findAll((node) => (
            node.props.testID === 'session-list-search-input' || node.props.testID === 'session-list-search-input:close'
        )).map((node) => node.props.testID);
        expect(order.indexOf('session-list-search-input')).toBeLessThan(order.indexOf('session-list-search-input:close'));

        await act(async () => {
            close.props.onPress?.({ stopPropagation: vi.fn() });
        });

        expect(screen.root.findAllByProps({ testID: 'session-list-search-input' })).toHaveLength(0);
        expect(firstByTestId(screen.root, 'session-list-search-input:toggle')).toBeDefined();
    });

    it('closes search and clears the query on Escape', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const onSearchQueryChange = vi.fn();

        function Harness() {
            const [query, setQuery] = React.useState('');
            return (
                <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                    searchQuery={query}
                    onSearchQueryChange={(next) => {
                        onSearchQueryChange(next);
                        setQuery(next);
                    }}
                />
            );
        }

        const screen = await renderScreen(<Harness />);
        await act(async () => {
            firstByTestId(screen.root, 'session-list-search-input:toggle').props.onPress?.();
        });
        const input = inputOf(screen.root);
        await act(async () => {
            invokeTestInstanceHandler(input, 'onChangeText', 'vec');
        });
        await act(async () => {
            invokeTestInstanceHandler(inputOf(screen.root), 'onKeyPress', {
                nativeEvent: { key: 'Escape' },
            });
        });

        expect(onSearchQueryChange).toHaveBeenLastCalledWith('');
        expect(screen.root.findAllByProps({ testID: 'session-list-search-input' })).toHaveLength(0);
    });

    it('renders the search trailing accessory in a stable hidden slot when search is open', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                searchQuery="vector"
                onSearchQueryChange={vi.fn()}
                searchTrailingAccessory={React.createElement('ActivityIndicator', {
                    testID: 'session-list-memory-search-loading-indicator',
                })}
            />,
        );

        const slot = screen.root.findByProps({ testID: 'session-list-search-trailing-accessory' });

        expect(slot.props.pointerEvents).toBe('none');
        expect(slot.props.accessibilityElementsHidden).toBe(true);
        expect(slot.findByProps({ testID: 'session-list-memory-search-loading-indicator' })).toBeTruthy();
    });

    it('keeps the same input instance when an async search accessory publishes', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const baseProps = {
            searchQuery: 'vector',
            onSearchQueryChange: vi.fn(),
        };
        const screen = await renderScreen(<SessionListSearchChrome rowLayout={{ preset: 'calm' }} {...baseProps} />);
        const inputBeforePublication = inputOf(screen.root);

        await act(async () => {
            await screen.update(
                <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                    {...baseProps}
                    searchTrailingAccessory={React.createElement('ActivityIndicator')}
                />,
            );
        });

        expect(inputOf(screen.root)).toBe(inputBeforePublication);
    });

    it('keeps the opened input mounted when clear is followed by an incidental native blur', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');

        function Harness() {
            const [query, setQuery] = React.useState('');
            return (
                <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                    searchQuery={query}
                    onSearchQueryChange={setQuery}
                />
            );
        }

        const screen = await renderScreen(<Harness />);
        await act(async () => {
            firstByTestId(screen.root, 'session-list-search-input:toggle').props.onPress?.();
        });
        const openedInput = inputOf(screen.root);

        await act(async () => {
            invokeTestInstanceHandler(openedInput, 'onChangeText', 'v');
        });
        await act(async () => {
            invokeTestInstanceHandler(openedInput, 'onChangeText', '');
            invokeTestInstanceHandler(openedInput, 'onBlur');
        });

        expect(inputOf(screen.root)).toBe(openedInput);
    });

    it('keeps source filtering in the corpus editor instead of View options', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                searchQuery=""
                onSearchQueryChange={vi.fn()}
            />,
        );

        expect(screen.root.findByProps({ testID: 'session-list-view-options-trigger' })).toBeTruthy();
        expect(screen.root.findAllByProps({ testID: 'session-list-active-filter-indicator' })).toHaveLength(0);

        const viewOptionsProps = dropdownMenuSpy.mock.calls
            .map(([props]) => props as { items?: Array<{ id: string }> })
            .find((props) => props.items?.some((item) => item.id.startsWith('layout:')));
        expect(viewOptionsProps?.items?.some((item) => item.id.startsWith('sessionListStorageFilter'))).toBe(false);
    });

    it('lets the open field use the available width without fixing its height', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                searchQuery="responsive"
                onSearchQueryChange={vi.fn()}
                onSearchEverything={vi.fn()}
            />,
        );
        const flatten = (style: unknown): Record<string, unknown> => (
            Array.isArray(style)
                ? style.reduce<Record<string, unknown>>((acc, entry) => ({ ...acc, ...flatten(entry) }), {})
                : (style as Record<string, unknown> | null) ?? {}
        );

        const fieldStyle = flatten(firstByTestId(screen.root, 'session-list-search-input.field').props.style);
        expect(fieldStyle.width).toBeUndefined();
        expect(fieldStyle.height).toBeUndefined();

        const inputStyle = flatten(inputOf(screen.root).props.style);
        expect(inputStyle.height).toBeUndefined();

        const escalation = screen.root.findByProps({ testID: 'session-list-search-everything' });
        // The row keeps its design height (padding around one line); a finger reaches it through the hit area.
        expect(flatten(escalation.props.style).minHeight).toBeUndefined();
        expect(escalation.findByType(Text).props.numberOfLines).toBeUndefined();
    });

    it('on a phone tab page folds the shell line and glyphs into one nav row above the large title', async () => {
        deviceOverride.type = 'phone';
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const { PhoneTabNavRowProvider } = await import('@/components/navigation/shell/phoneTabNavRow');
        const screen = await renderScreen(
            <PhoneTabNavRowProvider
                leading={<Text testID="shell-home-line">Personal Home</Text>}
                trailing={<Text testID="shell-glyphs">glyphs</Text>}
            >
                <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                    filterControl={<Text testID="filter-control">My work</Text>}
                    searchQuery=""
                    onSearchQueryChange={vi.fn()}
                />
            </PhoneTabNavRowProvider>,
        );

        // The main-screen head loads its phone shell line lazily (a cold module load when no earlier test warmed it).
        await vi.waitFor(() => expect(screen.root.findAllByProps({ testID: 'main-tab-nav-row' }).length).toBeGreaterThan(0),
            { timeout: 15_000 });
        const navRow = firstByTestId(screen.root, 'main-tab-nav-row');
        for (const id of ['shell-home-line', 'shell-glyphs']) {
            expect(navRow.findAllByProps({ testID: id }).length).toBeGreaterThan(0);
        }
        // My work is a main screen: its title row is the one main-screen head every main screen draws (owner 11-11).
        const head = firstByTestId(screen.root, 'session-list-header');
        for (const id of ['filter-control', 'session-list-search:toggle', 'session-list-view-options-trigger']) {
            expect(navRow.findAllByProps({ testID: id })).toHaveLength(0);
            expect(head.findAllByProps({ testID: id }).length, id).toBeGreaterThan(0);
        }
        // The magnifier opens the field; its close clears the query and folds the field away again.
        await screen.pressByTestIdAsync('session-list-search:toggle');
        expect(screen.root.findAllByProps({ testID: 'session-list-search' }).length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('session-list-search:close');
        expect(screen.root.findAllByProps({ testID: 'session-list-search' })).toHaveLength(0);
    });

    it('on a phone tab page keeps the spaces on their line with no chip row beside them', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const { PhoneTabNavRowProvider } = await import('@/components/navigation/shell/phoneTabNavRow');
        const screen = await renderScreen(
            <PhoneTabNavRowProvider leading={null} trailing={null}>
                <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                    filterControl={<Text testID="filter-control">My work</Text>}
                    spacesStrip={<Text testID="spaces-strip">spaces</Text>}
                    searchQuery=""
                    onSearchQueryChange={vi.fn()}
                />
            </PhoneTabNavRowProvider>,
        );

        // The spaces stand right under the title, in the main-screen head (not in a phone-only controls line).
        expect(firstByTestId(screen.root, 'session-list-header')).toBeTruthy();
        expect(screen.root.findAllByProps({ testID: 'session-list-phone-controls' })).toHaveLength(0);
        expect(screen.root.findAllByProps({ testID: 'spaces-strip' }).length).toBeGreaterThan(0);
        expect(screen.root.findAllByProps({ testID: 'session-list-quick-filters' })).toHaveLength(0);
    });

    it.each(['ios', 'web'] as const)('ends Find with the funnel that opens the filters on %s', async (platform) => {
        const { Platform } = await import('react-native');
        const initialPlatform = Platform.OS;
        Platform.OS = platform;
        try {
            const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
            const funnel = <Text testID="session-list-filter-open">Filter</Text>;
            const screen = await renderScreen(
                <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                    filterControl={<Text testID="filter-control">My work</Text>}
                    filterButton={{ open: false, onOpen: vi.fn(), menu: funnel }}
                    searchQuery=""
                    onSearchQueryChange={vi.fn()}
                />,
            );
            // Folded, no field shows the funnel; View options' Filter… reaches the same editor meanwhile.
            expect(screen.root.findAllByProps({ testID: 'session-list-search-input' })).toHaveLength(0);
            await screen.pressByTestIdAsync('session-list-search-input:toggle');
            const field = firstByTestId(screen.root, 'session-list-search-input.field');
            expect(field.findAllByProps({ testID: 'session-list-filter-open' }).length).toBeGreaterThan(0);
        } finally {
            Platform.OS = initialPlatform;
        }
    });

    it('opens the field its funnel ends when the filters open from elsewhere', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const funnel = <Text testID="session-list-filter-open">Filter</Text>;
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                filterControl={<Text testID="filter-control">My work</Text>}
                filterButton={{ open: true, onOpen: vi.fn(), menu: funnel }}
                searchQuery=""
                onSearchQueryChange={vi.fn()}
            />,
        );
        const field = firstByTestId(screen.root, 'session-list-search-input.field');
        expect(field.findAllByProps({ testID: 'session-list-filter-open' }).length).toBeGreaterThan(0);
    });

    it('keeps the title beside its controls when no shell row is folded in', async () => {
        const { SessionListSearchChrome } = await import('./SessionListSearchChrome');
        const screen = await renderScreen(
            <SessionListSearchChrome rowLayout={{ preset: 'calm' }}
                filterControl={<Text testID="filter-control">My work</Text>}
                searchQuery=""
                onSearchQueryChange={vi.fn()}
            />,
        );

        expect(screen.root.findAllByProps({ testID: 'main-tab-nav-row' })).toHaveLength(0);
        const title = firstByTestId(screen.root, 'session-list-head-anchor');
        expect(title.findAllByProps({ testID: 'filter-control' }).length).toBeGreaterThan(0);
    });


});
