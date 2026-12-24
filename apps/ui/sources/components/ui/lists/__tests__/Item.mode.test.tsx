import React from 'react';
import { act } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findTestInstanceByTypeWithProps, flattenTestStyle, renderScreen } from '@/dev/testkit';
import { installUiListsCommonModuleMocks } from '../uiListsTestHelpers';
import { lightTheme } from '@/theme';
import { ITEM_ICON_BOX_SIZE, ITEM_ICON_GLYPH_SIZE } from '@/components/ui/lists/itemDensityMetrics';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let uiItemDensitySetting: 'comfortable' | 'cozy' | 'compact' = 'comfortable';
let uiFontScaleSetting = 1;

function findTextNode(screen: Pick<ReactTestRenderer | ReactTestInstance, 'findAllByType'>, text: string) {
    return findTestInstanceByTypeWithProps(screen, 'Text' as any, { children: text });
}

function findHostNodeByTestID(
    screen: { findAllByTestId: (testID: string) => ReactTestInstance[] },
    testID: string,
) {
    return screen.findAllByTestId(testID).find((node) => typeof node.type === 'string');
}

/**
 * The row surface a split row paints: the nearest host `View` around the row's own pressable. Found by
 * host type rather than a fixed `.parent` hop, because the pressable reaches the tree through wrapper
 * components whose depth is not part of the contract.
 */
function findRowSurface(node: ReactTestInstance): ReactTestInstance | null {
    let parent = node.parent;
    while (parent && (parent.type as unknown) !== 'View') parent = parent.parent;
    return parent;
}

function hasAncestor(node: ReactTestInstance, ancestor: ReactTestInstance) {
    let parent = node.parent;
    while (parent) {
        if (parent === ancestor) return true;
        parent = parent.parent;
    }
    return false;
}

installUiListsCommonModuleMocks();

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroupSelectionContext: React.createContext(null),
}));

vi.mock('@/components/ui/lists/ItemGroupRowPosition', () => ({
    useItemGroupRowPosition: () => 'middle',
}));

vi.mock('@/components/ui/lists/itemGroupRowCorners', () => ({
    getItemGroupRowCornerRadii: () => ({}),
}));

vi.mock('@/components/ui/rendering/normalizeNodeForView', () => ({
    normalizeNodeForView: (node: any) => node,
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: ({ children, ...props }: any) => React.createElement('Text', props, children),
}));

vi.mock('expo-clipboard', () => ({
    setStringAsync: vi.fn(),
}));

vi.mock('@/sync/store/settingsReadHooks', () => ({
    useLocalSetting: (key: string) => {
        if (key === 'uiItemDensity') return uiItemDensitySetting;
        if (key === 'uiFontScale') return uiFontScaleSetting;
        return null;
    },
}));

// Density and platform are read at render time, so cases share one real component graph.
await import('../Item');

describe('Item mode prop', () => {
    beforeEach(() => {
        uiItemDensitySetting = 'comfortable';
    });

    it('renders a Pressable when mode is undefined and onPress is set', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(<Item title="Test" testID="item-default" onPress={() => {}} />);
        expect(findHostNodeByTestID(screen, 'item-default')?.type).toBe('Pressable');
    });

    it('renders a View (not Pressable) when mode="info" even with onPress', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(<Item title="Info Item" testID="item-info" mode="info" onPress={() => {}} />);
        expect(findHostNodeByTestID(screen, 'item-info')?.type).toBe('View');
    });

    it('never shows chevron when mode="info" regardless of showChevron prop', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(<Item title="Info" mode="info" showChevron={true} onPress={() => {}} />);
        expect(screen.findAllByProps({ name: 'caret-right' })).toHaveLength(0);
    });

    it('does NOT reduce opacity when mode="info" (unlike disabled)', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(<Item title="Info" testID="item-info-opacity" mode="info" />);
        const root = findHostNodeByTestID(screen, 'item-info-opacity');
        if (!root) {
            throw new Error('Expected info item host node to render');
        }
        const flattened = flattenTestStyle(root.props.style);
        expect(flattened.opacity).not.toBe(0.5);
    });

    it('projects a named polite status for asynchronously inserted info', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(
            <Item
                title="Setup status"
                subtitle="The provider credential could not be checked."
                testID="setup-status"
                mode="info"
                webRole="status"
                accessibilityLiveRegion="polite"
            />,
        );

        const root = findHostNodeByTestID(screen, 'setup-status');
        expect(root?.props.role).toBe('status');
        expect(root?.props.accessibilityLiveRegion).toBe('polite');
        expect(root?.props['aria-live']).toBe('polite');
        expect(root?.props.accessibilityLabel).toBe(
            'Setup status. The provider credential could not be checked.',
        );
    });

    it('reduces opacity when disabled (not mode="info")', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(<Item title="Disabled" testID="item-disabled-opacity" disabled={true} onPress={() => {}} />);
        const root = findHostNodeByTestID(screen, 'item-disabled-opacity');
        if (!root) {
            throw new Error('Expected disabled item host node to render');
        }
        const styleFn = root.props.style;
        expect(typeof styleFn).toBe('function');
        const resolved = styleFn({ pressed: false });
        const flattened = flattenTestStyle(resolved);
        expect(flattened.opacity).toBe(0.5);
        expect(root.props['data-disabled']).toBe('true');
    });

    it('renders a Pressable when mode="interactive" with onPress', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(<Item title="Interactive" testID="item-interactive" mode="interactive" onPress={() => {}} />);
        expect(findHostNodeByTestID(screen, 'item-interactive')?.type).toBe('Pressable');
    });

    it('uses the middle global item density when density prop is omitted', async () => {
        uiItemDensitySetting = 'cozy';
        const { Item } = await import('../Item');

        const screen = await renderScreen(<Item title="Compact by setting" subtitle="Subtitle" />);

        const titleNode = findTextNode(screen, 'Compact by setting');
        expect(flattenTestStyle(titleNode?.props?.style)).toMatchObject({ fontSize: 14, lineHeight: 20 });
        uiItemDensitySetting = 'comfortable';
    });

    it('preserves an explicit density prop over the global item density', async () => {
        uiItemDensitySetting = 'compact';
        const { Item } = await import('../Item');

        const screen = await renderScreen(<Item title="Explicit density" subtitle="Subtitle" density="comfortable" />);

        const titleNode = findTextNode(screen, 'Explicit density');
        expect(flattenTestStyle(titleNode?.props?.style)).not.toMatchObject({ fontSize: 13, lineHeight: 18 });
        uiItemDensitySetting = 'comfortable';
    });

    it('allows a list owner to override the title line allowance', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(
            <Item title="A saved draft with a longer title" subtitle="Syncing" titleLines={2} />,
        );

        expect(findTextNode(screen, 'A saved draft with a longer title')?.props.numberOfLines).toBe(2);
    });

    it('applies the resolved density to right-side detail text', async () => {
        uiItemDensitySetting = 'compact';
        const { Item } = await import('../Item');

        const screen = await renderScreen(<Item title="Detail row" detail="Compact detail" />);

        const detailNode = findTextNode(screen, 'Compact detail');
        expect(detailNode?.props?.style).toEqual(expect.arrayContaining([expect.objectContaining({ fontSize: 13, lineHeight: 18 })]));
        uiItemDensitySetting = 'comfortable';
    });

    it('reserves horizontal space for the primary label when right-side detail is long', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(
            <Item
                title="OpenAI Realtime"
                subtitle="Use a saved API key or an explicitly selected OpenAI account."
                detail="The provider credential could not be checked."
            />,
        );

        const titleNode = findTextNode(screen, 'OpenAI Realtime');
        const detailNode = findTextNode(screen, 'The provider credential could not be checked.');
        // The label column is the nearest container that holds both the title and its description.
        const subtitleNode = findTextNode(screen, 'Use a saved API key or an explicitly selected OpenAI account.');
        const subtitleAncestors = new Set<unknown>();
        for (let node = subtitleNode?.parent; node; node = node.parent) subtitleAncestors.add(node);
        let labelColumn = titleNode?.parent;
        while (labelColumn && !subtitleAncestors.has(labelColumn)) labelColumn = labelColumn.parent;
        expect(flattenTestStyle(labelColumn?.props.style)).toMatchObject({ flex: 1, minWidth: 0 });
        expect(flattenTestStyle(detailNode?.parent?.parent?.props.style)).toMatchObject({ maxWidth: '50%' });
        expect(flattenTestStyle(detailNode?.props.style)).toMatchObject({ flexShrink: 1 });
    });

    it('forces icon prop size to the resolved density size', async () => {
        uiItemDensitySetting = 'cozy';
        const { Item } = await import('../Item');

        const screen = await renderScreen(
            <Item
                title="Density icon"
                icon={React.createElement('Ionicons', { name: 'stack', size: 29, color: '#09f' })}
            />,
        );

        const leftIcon = screen.findAllByProps({ name: 'stack' })[0];
        expect(leftIcon?.props?.size).toBe(ITEM_ICON_GLYPH_SIZE.cozy);
        uiItemDensitySetting = 'comfortable';
    });

    it('grows the glyph column with the text scale, so the larger glyph beside the title keeps its box', async () => {
        const { Item } = await import('../Item');
        uiFontScaleSetting = 1.5;
        try {
            const screen = await renderScreen(<>
                <Item title="Glyph row" icon={React.createElement('Ionicons', { name: 'stack' })} />
                <Item title="Mark row" leftElement={React.createElement('Avatar', { name: 'mark' })} />
            </>);
            const column = (name: string) => {
                let node: ReactTestInstance | null = screen.findAllByProps({ name })[0] ?? null;
                while (node && (node.type as unknown) !== 'View') node = node.parent;
                return flattenTestStyle(node?.props.style);
            };
            expect(column('stack')).toMatchObject({ minWidth: Math.round(ITEM_ICON_BOX_SIZE.comfortable * 1.5) });
            // An identity mark keeps its own box: only a glyph beside the title grows.
            expect(column('mark').minWidth).not.toBe(Math.round(ITEM_ICON_BOX_SIZE.comfortable * 1.5));
        } finally {
            uiFontScaleSetting = 1;
        }
    });

    it('forces chevron size to the resolved density size', async () => {
        uiItemDensitySetting = 'compact';
        const { Item } = await import('../Item');

        const screen = await renderScreen(<Item title="Chevron row" onPress={() => {}} />);

        const chevronIcon = screen.findAllByProps({ name: 'caret-right' })[0];
        expect(chevronIcon?.props?.size).toBe(15);
        uiItemDensitySetting = 'comfortable';
    });

    it('draws the one disclosure caret: pointing right while closed, turned down toward the body while open', async () => {
        const { Item } = await import('../Item');
        for (const [expanded, rotate] of [[false, '0deg'], [true, '90deg']] as const) {
            const screen = await renderScreen(<Item title="Details" onPress={() => {}} accessibilityState={{ expanded }} />);
            // One glyph grammar for every disclosure row: the same caret turns, it is never swapped for up/down.
            expect(screen.findAllByProps({ name: 'caret-up' })).toHaveLength(0);
            expect(screen.findAllByProps({ name: 'caret-down' })).toHaveLength(0);
            const carets = screen.findAllByProps({ name: 'caret-right' });
            expect(carets).toHaveLength(1);
            let turn = carets[0].parent;
            while (turn && !flattenTestStyle(turn.props.style)?.transform) turn = turn.parent;
            expect(flattenTestStyle(turn?.props.style)?.transform).toEqual([{ rotate }]);
        }
    });

    it('suppresses the chevron when a rightElement is present (default)', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(
            <Item title="Badged" onPress={() => {}} rightElement={React.createElement('Text', null, 'badge')} />,
        );
        expect(screen.findAllByProps({ name: 'caret-right' })).toHaveLength(0);
    });

    it('draws no chevron on a checkbox row: a press toggles it in place instead of opening a page', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(
            <Item title="Selectable profile" onPress={() => {}} accessibilityRole="checkbox" accessibilityChecked={false} />,
        );
        expect(screen.findAllByProps({ name: 'caret-right' })).toHaveLength(0);
    });

    it('keeps the chevron alongside a rightElement when keepChevronWithRightElement is set', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(
            <Item
                title="Badged + navigates"
                onPress={() => {}}
                rightElement={React.createElement('Text', null, 'badge')}
                keepChevronWithRightElement
            />,
        );
        expect(screen.findAllByProps({ name: 'caret-right' }).length).toBeGreaterThan(0);
    });

    it('renders interactive rightElement controls outside the row Pressable when requested', async () => {
        const rowPressSpy = vi.fn();
        const rightPressSpy = vi.fn();
        const { Item } = await import('../Item');
        const { Pressable, Text } = await import('react-native');

        const screen = await renderScreen(
            <Item
                title="Plugin row"
                testID="plugin-row"
                onPress={rowPressSpy}
                rightElement={
                    <Pressable testID="plugin-row-action" onPress={rightPressSpy}>
                        <Text>Reload</Text>
                    </Pressable>
                }
                rightElementOutsidePressable
            />,
        );

        const row = findHostNodeByTestID(screen, 'plugin-row');
        const action = findHostNodeByTestID(screen, 'plugin-row-action');
        if (!row || !action) {
            throw new Error('Expected row and action host nodes to render');
        }

        expect(row.type).toBe('Pressable');
        expect(action.type).toBe('Pressable');
        expect(hasAncestor(action, row)).toBe(false);

        await act(async () => {
            row.props.onPress();
            action.props.onPress();
        });

        expect(rowPressSpy).toHaveBeenCalledTimes(1);
        expect(rightPressSpy).toHaveBeenCalledTimes(1);
    });

    it('renders requested interactive rightElement controls as row siblings on native', async () => {
        const reactNative = await import('react-native');
        const previousPlatform = reactNative.Platform.OS;
        reactNative.Platform.OS = 'ios';

        try {
            const { Item } = await import('../Item');
            const screen = await renderScreen(
                <Item
                    title="Model"
                    testID="native-model-row"
                    onPress={() => {}}
                    rightElement={(
                        <reactNative.Pressable testID="native-model-action" onPress={() => {}} />
                    )}
                    rightElementOutsidePressable
                />,
            );

            const row = findHostNodeByTestID(screen, 'native-model-row');
            const action = findHostNodeByTestID(screen, 'native-model-action');
            if (!row || !action) {
                throw new Error('Expected native row and action host nodes to render');
            }

            expect(row.type).toBe('Pressable');
            expect(action.type).toBe('Pressable');
            expect(hasAncestor(action, row)).toBe(false);
        } finally {
            reactNative.Platform.OS = previousPlatform;
        }
    });

    it('paints split-row hover and press feedback on the full surface containing both controls', async () => {
        const { Item } = await import('../Item');
        const { Pressable, Text } = await import('react-native');
        const screen = await renderScreen(
            <Item
                title="Review"
                testID="split-row"
                onPress={() => {}}
                rightElement={(
                    <Pressable testID="split-row-action" onPress={() => {}}>
                        <Text>Mark read</Text>
                    </Pressable>
                )}
                rightElementOutsidePressable
            />,
        );

        const row = () => findHostNodeByTestID(screen, 'split-row');
        const action = findHostNodeByTestID(screen, 'split-row-action');
        if (!row() || !action || !findRowSurface(row()!)) throw new Error('Expected split row surface and controls');

        const initialSurface = findRowSurface(row()!)!;
        expect(initialSurface.type).toBe('View');
        expect(hasAncestor(action, initialSurface)).toBe(true);
        expect(flattenTestStyle(initialSurface.props.style).backgroundColor).toBe('transparent');

        await act(async () => {
            row()!.props.onHoverIn();
        });
        expect(flattenTestStyle(findRowSurface(row()!)!.props.style).backgroundColor).toBe(lightTheme.colors.surface.hover);

        await act(async () => {
            row()!.props.onHoverOut();
            row()!.props.onPressIn();
        });
        expect(flattenTestStyle(findRowSurface(row()!)!.props.style).backgroundColor).toBe(lightTheme.colors.surface.pressed);

        await act(async () => {
            row()!.props.onPressOut();
        });
        expect(flattenTestStyle(findRowSurface(row()!)!.props.style).backgroundColor).toBe('transparent');
    });

    it('applies a hover background on web for interactive items', async () => {
        const { Item } = await import('../Item');
        const screen = await renderScreen(<Item title="Hover Row" testID="item-hover" onPress={() => {}} />);

        const beforeHover = findHostNodeByTestID(screen, 'item-hover');
        if (!beforeHover) {
            throw new Error('Expected hover item host node to render');
        }

        expect(typeof beforeHover.props.onHoverIn).toBe('function');
        expect(typeof beforeHover.props.onHoverOut).toBe('function');

        const beforeStyleFn = beforeHover.props.style as (state: { pressed: boolean }) => unknown;
        const beforeFlattened = flattenTestStyle(beforeStyleFn({ pressed: false }));
        expect(beforeFlattened.backgroundColor).toBe('transparent');

        await act(async () => {
            beforeHover.props.onHoverIn();
        });

        const afterHover = findHostNodeByTestID(screen, 'item-hover');
        if (!afterHover) {
            throw new Error('Expected hover item host node to render after hover');
        }

        const afterStyleFn = afterHover.props.style as (state: { pressed: boolean }) => unknown;
        const afterFlattened = flattenTestStyle(afterStyleFn({ pressed: false }));
        expect(afterFlattened.backgroundColor).toBe(lightTheme.colors.surface.hover);
    });

    it('forwards web hover events to optional callbacks', async () => {
        const hoverInSpy = vi.fn();
        const hoverOutSpy = vi.fn();
        const { Item } = await import('../Item');

        // `Item` does not currently declare hover callback props in the public type.
        // Cast narrowly so we can TDD the API addition without weakening production types.
        const ItemAny = Item as unknown as React.ComponentType<any>;

        const screen = await renderScreen(
            <ItemAny
                title="Hover callbacks"
                testID="item-hover-callbacks"
                onPress={() => {}}
                onHoverIn={hoverInSpy}
                onHoverOut={hoverOutSpy}
            />
        );

        const host = findHostNodeByTestID(screen, 'item-hover-callbacks');
        if (!host) {
            throw new Error('Expected hover item host node to render');
        }

        await act(async () => {
            host.props.onHoverIn();
            host.props.onHoverOut();
        });

        expect(hoverInSpy).toHaveBeenCalledTimes(1);
        expect(hoverOutSpy).toHaveBeenCalledTimes(1);
    });
});
