import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createCapturingLegendListMock } from '@/dev/testkit/mocks/legendList';

import type {
    SelectionListOption,
    SelectionListProps,
    SelectionListStep,
} from '../_types';

const scrollToSpy = vi.fn<(args: { y: number; animated?: boolean }) => void>();

// Where each row stands in the scroll content, as the browser measures it. `onLayout` reports a row's place in its
// nearest parent only.
const CONTENT_TOP = 100;
const rowRects = new Map<string, Readonly<{ y: number; height: number }>>();
const box = (top: number, height: number) => ({ getBoundingClientRect: () => ({ left: 0, top, width: 300, height }) });
const createNodeMock = (node: Readonly<{ props: Record<string, unknown> }>) => {
    const rect = rowRects.get(String(node.props?.testID).replace(/^sl:root:option-wrapper:/, ''));
    return rect ? box(CONTENT_TOP + rect.y, rect.height) : null;
};

vi.mock('react-native', async () => {
    const React = await import('react');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        ScrollView: React.forwardRef((props: Record<string, unknown> & { children?: React.ReactNode }, ref) => {
            const [offset, setOffset] = React.useState(0);
            React.useImperativeHandle(ref, () => ({ getInnerViewNode: () => box(CONTENT_TOP, 1200), scrollTo: (args: { y: number; animated?: boolean }) => {
                setOffset(args.y); scrollToSpy(args);
            // One scroller keeps one handle across renders, as the real one does.
            } }), []);
            return React.createElement('ScrollView', { ...props, ref, testScrollOffset: offset,
                onScroll: (event: { nativeEvent: { contentOffset: { y: number } } }) => {
                    setOffset(event.nativeEvent.contentOffset.y);
                    (props.onScroll as ((event: unknown) => void) | undefined)?.(event);
                },
            }, props.children);
        }),
    });
});

const { module: capturedLegendList } = createCapturingLegendListMock({ renderItems: true });
vi.mock('@legendapp/list/react-native', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    LegendList: capturedLegendList.LegendList,
}));

function makeOptions(count: number, prefix = 'opt'): ReadonlyArray<SelectionListOption> {
    return Array.from({ length: count }, (_, i) => ({
        id: `${prefix}-${i}`,
        label: `Option ${i}`,
    }));
}

function defaultProps(rootStep: SelectionListStep, overrides: Partial<SelectionListProps> = {}): SelectionListProps {
    return {
        rootStep,
        onSelect: vi.fn(),
        onRequestClose: vi.fn(),
        keyboardHintsEnabled: false,
        disableTransitions: true,
        testID: 'sl',
        ...overrides,
    };
}

/**
 * R9 — Blocker 1: Non-virtualized SelectionList rows can clip when the popover
 * sets `scrollEnabled={false}` and the list height exceeds maxHeight. The
 * orchestrator MUST own its own ScrollView around the non-virtualized body so
 * the user can scroll within the popover.
 *
 * The virtualized FlashList path manages its own scroll, so the wrapping
 * ScrollView must NOT swallow that path. The wrapper exposes a stable testID
 * (`sl:bodyScroll`) so other tests + the popover surface contract can rely on
 * the ownership boundary.
 */
const { SelectionList } = await import('../SelectionList');

describe('SelectionList non-virtualized body scroll wrapper (R9 blocker 1)', () => {
    beforeEach(() => {
        scrollToSpy.mockClear();
        rowRects.clear();
        // A caller enabling hints does not invent a keyboard on a touch device. Supply
        // the browser capability boundary so the real detector admits the footer.
        vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => ({ matches: true }) }));
        vi.stubGlobal('navigator', { maxTouchPoints: 0 });
    });

    afterEach(() => {
        standardCleanup();
        vi.unstubAllGlobals();
    });

    it('opens a new step at the top after scrolling its parent', async () => {
        const root: SelectionListStep = { id: 'root', sections: [{ kind: 'static', id: 'entries', options: [{
            id: 'teams', label: 'Teams', openStep: { id: 'teams', sections: [{ kind: 'static', id: 'teams', options: makeOptions(5) }] },
        }] }] };
        const screen = await renderScreen(<SelectionList {...defaultProps(root)} />);
        await act(async () => screen.find(node => String(node.type) === 'ScrollView' && node.props.testID === 'sl:bodyScroll').props.onScroll({ nativeEvent: {
            contentOffset: { x: 0, y: 600 }, layoutMeasurement: { width: 300, height: 200 }, contentSize: { width: 300, height: 900 },
        } }));
        expect(screen.find(node => String(node.type) === 'ScrollView' && node.props.testID === 'sl:bodyScroll').props.testScrollOffset).toBe(600);
        await screen.pressByTestIdAsync('sl:root:option:teams');
        expect(screen.find(node => String(node.type) === 'ScrollView' && node.props.testID === 'sl:bodyScroll').props.testScrollOffset).toBe(0);
    });

    it('wraps non-virtualized rows in a ScrollView so all rows remain reachable', async () => {
        const root: SelectionListStep = {
            id: 'root',
            inputPlaceholder: 'Search',
            sections: [
                {
                    kind: 'static',
                    id: 'shorty',
                    title: 'SHORTY',
                    options: makeOptions(30, 'short'),
                },
            ],
        };
        const screen = await renderScreen(
            <SelectionList {...defaultProps(root, { maxHeight: 200 })} />,
        );
        // The orchestrator must mount a ScrollView around the non-virtualized
        // body so the user can scroll past maxHeight. Identified via stable
        // testID at the wrapper boundary.
        const scrollWrapper = screen.findByTestId('sl:bodyScroll');
        expect(scrollWrapper).not.toBeNull();
        // Every option in the section must still be present in the rendered
        // tree (ScrollView renders all children up-front; user scrolls).
        for (let i = 0; i < 30; i += 1) {
            const row = screen.findByTestId(`sl:root:option:short-${i}`);
            expect(row).not.toBeNull();
        }
    });

    /**
     * RUX-1 Issue 7: footer outside the scroll container. The user
     * screenshot showed the footer hints rendered AS PART OF the scrolling
     * list, only visible when scrolled to the bottom. The fix:
     *   - SelectionList layout = header (sticky) → body (flex: 1) → footer (sticky)
     *   - Footer must NOT be a descendant of the bodyScroll container.
     *   - Body must be constrained to flex: 1, minHeight: 0 so its
     *     contents scroll inside the bounded area instead of overflowing
     *     past the footer.
     */
    it('renders the footer OUTSIDE the bodyScroll container so it stays visible when the list scrolls', async () => {
        const root: SelectionListStep = {
            id: 'root',
            inputPlaceholder: 'Search',
            sections: [
                {
                    kind: 'static',
                    id: 'big',
                    title: 'BIG',
                    options: makeOptions(30, 'b'),
                },
            ],
            footerHints: [
                { id: 'enter', label: '↵', description: 'commit' },
                { id: 'tab', label: 'Tab', description: 'autocomplete' },
            ],
        };
        const screen = await renderScreen(
            <SelectionList {...defaultProps(root, { maxHeight: 300, keyboardHintsEnabled: true })} />,
        );
        const bodyScroll = screen.findByTestId('sl:bodyScroll');
        const footer = screen.findByTestId('sl:footer');
        expect(bodyScroll).not.toBeNull();
        expect(footer).not.toBeNull();
        // Walk up the parent chain from `footer` — none of its ancestors
        // can be `bodyScroll`. Otherwise the footer scrolls with the body.
        let cur: any = footer;
        let isInsideScroll = false;
        // react-test-renderer instances expose `.parent`; walk the chain.
        while (cur && cur.parent) {
            cur = cur.parent;
            if (cur === bodyScroll) {
                isInsideScroll = true;
                break;
            }
        }
        expect(isInsideScroll).toBe(false);
    });

    it('lets every nested flex item shrink so the ScrollView receives a bounded viewport', async () => {
        const root: SelectionListStep = {
            id: 'root',
            inputPlaceholder: 'Search',
            sections: [
                {
                    kind: 'static',
                    id: 'big',
                    title: 'BIG',
                    options: makeOptions(50, 'b'),
                },
            ],
            footerHints: [
                { id: 'enter', label: '↵', description: 'commit' },
            ],
        };
        const screen = await renderScreen(
            <SelectionList {...defaultProps(root, { maxHeight: 300, keyboardHintsEnabled: true })} />,
        );
        // The scroll frame, not the outer content-sized popover frame, must
        // own the bounded body area so the persistent footer stays outside
        // the scrollable rows.
        const body = screen.findByTestId('sl:body') as any;
        const scrollHost = screen.findByTestId('sl:bodyScroll:fadeHost') as any;
        const scrollView = screen.findByTestId('sl:bodyScroll') as any;
        expect(body).not.toBeNull();
        expect(scrollHost).not.toBeNull();
        expect(scrollView).not.toBeNull();

        const flattenStyle = (styleProp: unknown): Record<string, unknown> => Array.isArray(styleProp)
            ? Object.assign({}, ...styleProp.filter(Boolean))
            : ((styleProp as Record<string, unknown> | undefined) ?? {});
        for (const node of [body, scrollHost, scrollView]) {
            const flatStyle = flattenStyle(node?.props?.style);
            expect(flatStyle.flexGrow).toBe(1);
            expect(flatStyle.flexShrink).toBe(1);
            // On web, the default min-height:auto makes this flex item as tall
            // as all rows, so the inner ScrollView has no overflow of its own.
            expect(flatStyle.minHeight).toBe(0);
        }
    });

    it('bounds the single virtualized section to the body viewport so FlashList can own scrolling', async () => {
        const root: SelectionListStep = {
            id: 'root',
            inputPlaceholder: 'Search',
            sections: [
                {
                    kind: 'static',
                    id: 'big',
                    title: 'BIG',
                    options: makeOptions(100, 'b'),
                    virtualization: 'force',
                },
            ],
        };
        const screen = await renderScreen(
            <SelectionList {...defaultProps(root, { maxHeight: 300 })} />,
        );
        const sectionHost = screen.findByTestId('sl:section:big');
        expect(sectionHost).not.toBeNull();

        let virtualizedSectionWrapper = sectionHost?.parent;
        while (virtualizedSectionWrapper && String(virtualizedSectionWrapper.type) !== 'View') {
            virtualizedSectionWrapper = virtualizedSectionWrapper.parent;
        }
        expect(virtualizedSectionWrapper).not.toBeNull();
        const styleProp = virtualizedSectionWrapper?.props?.style;
        const flatStyle = Array.isArray(styleProp)
            ? Object.assign({}, ...styleProp.filter(Boolean))
            : (styleProp ?? {});
        expect(flatStyle.flexGrow).toBe(1);
        expect(flatStyle.flexShrink).toBe(1);
        expect(flatStyle.minHeight).toBe(0);
    });

    it('scrolls the selected non-virtualized row into the body viewport', async () => {
        rowRects.set('short-20', { y: 480, height: 40 });
        const root: SelectionListStep = {
            id: 'root',
            inputPlaceholder: 'Search',
            sections: [
                {
                    kind: 'static',
                    id: 'shorty',
                    title: 'SHORTY',
                    options: makeOptions(30, 'short'),
                },
            ],
        };
        const screen = await renderScreen(
            <SelectionList {...defaultProps(root, {
                maxHeight: 200,
                selectedOptionId: 'short-20',
                activeScrollOptionId: 'short-20',
            })} />,
            { createNodeMock },
        );
        const bodyScroll = screen.findByTestId('sl:bodyScroll');
        const selectedRow = screen.findByTestId('sl:root:option-wrapper:short-20');

        expect(bodyScroll).not.toBeNull();
        expect(typeof bodyScroll?.props?.onLayout).toBe('function');
        expect(selectedRow).not.toBeNull();
        expect(typeof selectedRow?.props?.onLayout).toBe('function');

        await act(async () => {
            bodyScroll?.props?.onLayout?.({ nativeEvent: { layout: { height: 120 } } });
            bodyScroll?.props?.onContentSizeChange?.(320, 1200);
            selectedRow?.props?.onLayout?.({ nativeEvent: { layout: { y: 480, height: 40 } } });
        });
        await act(async () => {});

        expect(scrollToSpy).toHaveBeenCalledWith({ y: 432, animated: false });
    });

    it('opens on a disabled selected row instead of following the seeded focus to the first enabled row', async () => {
        // QA D7: every Machine was offline (disabled) and the only enabled rows were the trailing
        // "New machine" actions, so the seeded focus scrolled the picker to its bottom.
        const options: SelectionListOption[] = makeOptions(30, 'short').map((option, index) => (
            index < 29 ? { ...option, disabled: true } : option
        ));
        rowRects.set('short-5', { y: 200, height: 40 });
        rowRects.set('short-29', { y: 1160, height: 40 });
        const root: SelectionListStep = {
            id: 'root',
            inputPlaceholder: 'Search',
            sections: [{ kind: 'static', id: 'shorty', title: 'SHORTY', options }],
        };
        const screen = await renderScreen(
            <SelectionList {...defaultProps(root, { maxHeight: 200, selectedOptionId: 'short-5' })} />,
            { createNodeMock },
        );
        const bodyScroll = screen.findByTestId('sl:bodyScroll');
        const selectedRow = screen.findByTestId('sl:root:option-wrapper:short-5');
        const lastRow = screen.findByTestId('sl:root:option-wrapper:short-29');

        await act(async () => {
            bodyScroll?.props?.onLayout?.({ nativeEvent: { layout: { height: 120 } } });
            bodyScroll?.props?.onContentSizeChange?.(320, 1200);
            selectedRow?.props?.onLayout?.({ nativeEvent: { layout: { y: 200, height: 40 } } });
            lastRow?.props?.onLayout?.({ nativeEvent: { layout: { y: 1160, height: 40 } } });
        });
        await act(async () => {});

        const lastScroll = scrollToSpy.mock.calls.at(-1)?.[0];
        expect(lastScroll).toBeDefined();
        expect(lastScroll!.y).toBeLessThanOrEqual(200);
        expect(lastScroll!.y + 120).toBeGreaterThanOrEqual(240);
    });

    it.each([undefined, 'short-5'])('without a search field, opens on the row Enter picks (disabled choice: %s)', async (selectedOptionId) => {
        const options: SelectionListOption[] = makeOptions(30, 'short').map((option, index) => (
            index < 29 ? { ...option, disabled: true } : option
        ));
        rowRects.set('short-5', { y: 200, height: 40 });
        rowRects.set('short-29', { y: 1160, height: 40 });
        const root: SelectionListStep = {
            id: 'root',
            sections: [{ kind: 'static', id: 'shorty', title: 'SHORTY', options }],
        };
        const screen = await renderScreen(
            <SelectionList {...defaultProps(root, { maxHeight: 200, ...(selectedOptionId ? { selectedOptionId } : {}) })} />,
            { createNodeMock },
        );
        const bodyScroll = screen.findByTestId('sl:bodyScroll');
        const layoutRow = (id: string, y: number) => (
            screen.findByTestId(`sl:root:option-wrapper:${id}`)?.props?.onLayout?.({ nativeEvent: { layout: { y, height: 40 } } })
        );
        await act(async () => {
            bodyScroll?.props?.onLayout?.({ nativeEvent: { layout: { height: 120 } } });
            bodyScroll?.props?.onContentSizeChange?.(320, 1200);
            layoutRow('short-5', 200);
            layoutRow('short-29', 1160);
        });
        await act(async () => {});

        // The only usable row holds the focus, so it must be inside the 120 px viewport.
        const lastScroll = scrollToSpy.mock.calls.at(-1)?.[0];
        expect(lastScroll).toBeDefined();
        expect(lastScroll!.y + 120).toBeGreaterThanOrEqual(1200);
    });

    it('keeps the row just chosen by a press in view when the list then gets shorter', async () => {
        // Start as: choosing a Crew brings a row under the list, and the list jumped back to its first row.
        rowRects.set('short-0', { y: 0, height: 40 });
        rowRects.set('short-20', { y: 800, height: 40 });
        const root: SelectionListStep = {
            id: 'root',
            inputPlaceholder: 'Search',
            sections: [{ kind: 'static', id: 'shorty', title: 'SHORTY', options: makeOptions(30, 'short') }],
        };
        const Host = () => {
            const [selected, setSelected] = React.useState('short-0');
            return <SelectionList {...defaultProps(root, { maxHeight: 200, selectedOptionId: selected, onSelect: setSelected })} />;
        };
        const screen = await renderScreen(<Host />, { createNodeMock });
        const layout = (height: number) => screen.findByTestId('sl:bodyScroll')?.props?.onLayout?.({ nativeEvent: { layout: { height } } });
        await act(async () => {
            layout(120);
            screen.findByTestId('sl:bodyScroll')?.props?.onContentSizeChange?.(320, 1200);
            for (const id of ['short-0', 'short-20']) {
                screen.findByTestId(`sl:root:option-wrapper:${id}`)?.props?.onLayout?.({ nativeEvent: { layout: { y: 0, height: 40 } } });
            }
        });
        await act(async () => screen.findByTestId('sl:bodyScroll')?.props?.onScroll({ nativeEvent: {
            contentOffset: { x: 0, y: 760 }, layoutMeasurement: { width: 320, height: 120 }, contentSize: { width: 320, height: 1200 },
        } }));
        scrollToSpy.mockClear();
        // The finger: the pointer reaches the row, presses it and leaves.
        const list = screen.findAllByTestId('sl').find((node) => typeof node.props?.onMouseMove === 'function')!;
        const row = screen.findAllByTestId('sl:root:option:short-20').find((node) => typeof node.props?.onHoverIn === 'function')!;
        await act(async () => { list.props.onMouseMove(); });
        await act(async () => { row.props.onHoverIn(); });
        await screen.pressByTestIdAsync('sl:root:option:short-20');
        await act(async () => { layout(100); });
        expect(scrollToSpy.mock.calls.filter(([args]) => args.y < 700)).toEqual([]);
    });

    it('scrolls selected rows from later sections to their place in the whole list', async () => {
        rowRects.set('worktree-12', { y: 560, height: 40 });
        const root: SelectionListStep = {
            id: 'root',
            inputPlaceholder: 'Search',
            sections: [
                {
                    kind: 'static',
                    id: 'quick-actions',
                    title: 'ACTIONS',
                    options: makeOptions(2, 'action'),
                },
                {
                    kind: 'static',
                    id: 'existing-worktrees',
                    title: 'EXISTING',
                    options: makeOptions(20, 'worktree'),
                },
            ],
        };
        const screen = await renderScreen(
            <SelectionList {...defaultProps(root, {
                maxHeight: 200,
                selectedOptionId: 'worktree-12',
                activeScrollOptionId: 'worktree-12',
            })} />,
            { createNodeMock },
        );
        const bodyScroll = screen.findByTestId('sl:bodyScroll');
        const selectedRow = screen.findByTestId('sl:root:option-wrapper:worktree-12');

        expect(bodyScroll).not.toBeNull();
        expect(selectedRow).not.toBeNull();

        await act(async () => {
            bodyScroll?.props?.onLayout?.({ nativeEvent: { layout: { height: 120 } } });
            bodyScroll?.props?.onContentSizeChange?.(320, 1200);
            selectedRow?.props?.onLayout?.({ nativeEvent: { layout: { y: 300, height: 40 } } });
        });
        await act(async () => {});

        expect(scrollToSpy).toHaveBeenCalledWith({ y: 512, animated: false });
    });

    it('reveals a selected tile from a later row of its section, resting on a whole row of tiles', async () => {
        // Eight rows of two 80 px tiles, 8 px apart, under 290 px of earlier content. A tile stands inside its cell
        // and its row of tiles, so it reports y 0 whichever row it is in.
        const tiles = makeOptions(16, 'agent');
        tiles.forEach((tile, index) => rowRects.set(tile.id, { y: 290 + Math.floor(index / 2) * 88, height: 80 }));
        const root: SelectionListStep = {
            id: 'root',
            sections: [
                { kind: 'static', id: 'people', title: 'PEOPLE', options: makeOptions(5, 'person') },
                { kind: 'static', id: 'agents', title: 'AGENTS', optionPresentation: 'tile', options: tiles },
            ],
        };
        const screen = await renderScreen(
            <SelectionList {...defaultProps(root, { selectedOptionId: 'agent-8' })} />,
            { createNodeMock },
        );
        await act(async () => {
            screen.findByTestId('sl')?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 640, height: 500 } } });
        });
        scrollToSpy.mockClear();
        const bodyScroll = screen.findByTestId('sl:bodyScroll');
        await act(async () => {
            for (const tile of tiles) {
                screen.findByTestId(`sl:root:option-wrapper:${tile.id}`)?.props.onLayout({ nativeEvent: { layout: { y: 0, height: 80 } } });
            }
            screen.findByTestId('sl:section:agents')?.props.onLayout?.({ nativeEvent: { layout: { y: 260, height: 740 } } });
            bodyScroll?.props?.onLayout?.({ nativeEvent: { layout: { height: 400 } } });
            bodyScroll?.props?.onContentSizeChange?.(640, 1200);
        });

        // The chosen tile ends at 722: the nearest scroll (354) moves on to the second row of tiles.
        expect(scrollToSpy).toHaveBeenLastCalledWith({ y: 378, animated: false });
    });
});
