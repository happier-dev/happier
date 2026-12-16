import * as React from 'react';
import { Pressable, View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_REVIEW_LIST_FILTER_V1, reviewListFilterFieldsV1, type ReviewListFilterV1 } from '@happier-dev/protocol/reviews/reviewListFilterV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { flattenTestStyle } from '@/dev/testkit/harness/popoverHarness';

// An iPad: the OS and its window are the boundary; the column, its search, the funnel, its menu and the Popover stay real.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock(
    { platformOS: 'ios' }, { useWindowDimensions: () => ({ width: 1194, height: 834, scale: 2, fontScale: 1 }) }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/reviews' }).module);

const { OverlayPortalHost, OverlayPortalProvider } = await import('@/components/ui/popover/OverlayPortal');
const { CollectionList, CollectionShellColumnScope } = await import('./CollectionList');
const { useCollectionConditionHeader } = await import('./useCollectionConditionHeader');

type Screen = Awaited<ReturnType<typeof renderScreen>>;
type MeasureReceiver = (x: number, y: number, width: number, height: number) => void;

/** Where the funnel stands once its field is laid out, and everything else in the column, far below it. */
const FUNNEL = { x: 300, y: 120, width: 28, height: 28 } as const;
const ELSEWHERE = { x: 0, y: 600, width: 340, height: 32 } as const;

afterEach(standardCleanup);

function Column({ query: initialQuery }: Readonly<{ query: string }>) {
    const [filters, setFilters] = React.useState<ReviewListFilterV1>(DEFAULT_REVIEW_LIST_FILTER_V1);
    const [query, setQuery] = React.useState(initialQuery);
    const header = useCollectionConditionHeader({ testIDPrefix: 'list', registry: reviewListFilterFieldsV1, bindings: {},
        filters, setFilters, baseFilter: DEFAULT_REVIEW_LIST_FILTER_V1 });
    return (
        <CollectionList
            title="Reviews"
            // The title's menu and View options open the filter this way, with the field folded or not.
            viewOptions={<Pressable testID="open-filter" onPress={header.openEditor} />}
            search={{ testID: 'list-search', value: query, onChangeText: setQuery, placeholder: 'Search',
                trailing: header.filterButton, held: header.searchHeld }}
        ><View /></CollectionList>
    );
}

/** The view the menu hangs from: it holds the funnel's button. */
const holdsFunnel = (children: unknown) => React.Children.toArray(children as React.ReactNode)
    .some(child => React.isValidElement<{ testID?: string }>(child) && child.props.testID === 'list-filter-open');

async function renderColumn(query = '') {
    const focusedInputs: unknown[] = [];
    const screen = await renderScreen(
        <OverlayPortalProvider><CollectionShellColumnScope><Column query={query} /></CollectionShellColumnScope><OverlayPortalHost /></OverlayPortalProvider>,
        // Native focus and layout are the boundary.
        { createNodeMock: ({ type, props }) => {
            let laidOut = false;
            return {
                focus: () => { if (String(type) === 'TextInput') focusedInputs.push(props.testID ?? props.placeholder); },
                scrollTo: () => {},
                measureInWindow: (receive: MeasureReceiver) => {
                    // A view just mounted reports no size until the platform has laid it out.
                    const frame = !holdsFunnel(props.children) ? ELSEWHERE : laidOut ? FUNNEL : { x: 0, y: 0, width: 0, height: 0 };
                    laidOut = true;
                    receive(frame.x, frame.y, frame.width, frame.height);
                },
            };
        } },
    );
    return { screen, focusedInputs };
}

const settled = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check(); });
const filterRow = (screen: Screen) => screen.findAll(node => typeof node.type === 'string'
    && typeof node.props.testID === 'string' && node.props.testID.startsWith('dropdown-option-collection-filter'))[0] ?? null;

/** The top edge the menu is drawn at; null while nothing has placed it. */
function menuTop(screen: Screen): number | null {
    for (let at = filterRow(screen)?.parent ?? null; at; at = at.parent) {
        if (typeof at.type !== 'string') continue;
        const style = flattenTestStyle(at.props.style);
        if (style.position !== 'absolute' || typeof style.zIndex !== 'number') continue;
        return typeof style.top === 'number' ? style.top + (typeof style.paddingTop === 'number' ? style.paddingTop : 0) : null;
    }
    return null;
}

describe('the filter of a native tablet column whose search is folded', () => {
    it('opens under the field it unfolds, takes no keyboard, and folds the field again when it closes', async () => {
        const { screen, focusedInputs } = await renderColumn();
        expect(screen.findHostByTestId('list-search')).toBeNull();
        expect(filterRow(screen)).toBeNull();

        await screen.pressByTestIdAsync('open-filter');
        await settled(() => expect(filterRow(screen)).not.toBeNull());
        // The menu waits for the funnel's own frame, which the platform reports only after the field has mounted.
        await settled(() => expect(menuTop(screen)).not.toBeNull());
        expect(menuTop(screen)).toBeGreaterThanOrEqual(FUNNEL.y + FUNNEL.height);
        expect(menuTop(screen)).toBeLessThan(FUNNEL.y + FUNNEL.height + 16);
        expect(screen.findHostByTestId('list-search')).not.toBeNull();
        expect(screen.findHostByTestId('list-search')?.props.autoFocus).not.toBe(true);
        expect(focusedInputs).toEqual([]);

        await screen.pressByTestIdAsync('list-filter-open');
        await settled(() => expect(filterRow(screen)).toBeNull());
        expect(screen.findHostByTestId('list-search')).toBeNull();

        // The magnifier still opens the same field for typing.
        await screen.pressByTestIdAsync('list-search:toggle');
        expect(screen.findHostByTestId('list-search')?.props.autoFocus).toBe(true);
    });

    it('keeps the field and its query when the filter closes over a search', async () => {
        const { screen } = await renderColumn('relay');
        await screen.pressByTestIdAsync('list-filter-open');
        await settled(() => expect(filterRow(screen)).not.toBeNull());
        await screen.pressByTestIdAsync('list-filter-open');
        await settled(() => expect(filterRow(screen)).toBeNull());
        expect(screen.findHostByTestId('list-search')?.props.value).toBe('relay');
    });
});
