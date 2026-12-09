import * as React from 'react';
import { act, memo, useContext, useState } from 'react';
import { Text, View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from './rnwMount.testSupport.js';
import { HappierUiEnvironmentProvider } from './environment/context.js';
import { projectHappierUiEnvironment } from './environment/projectEnvironment.js';
import { createSurfaceContext } from './surfaceFixture.testSupport.js';
import { List, ListItemSelectionContext } from './components/List.js';
import { HappierItemGroupBehavior, useHappierItemGroupItemBehavior } from './presentation/collection/ItemGroup.js';

describe('W31-T Plugin-UI Render & Context Pass 3 performance cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('VirtualizedListRow preserves ListItemSelectionContext identity when selection/roving props are unchanged', () => {
        let contextObserverRenders = 0;
        const SelectionLeaf = memo(function SelectionLeaf() {
            contextObserverRenders += 1;
            const ctx = useContext(ListItemSelectionContext);
            return <Text testID="sel-leaf">{ctx?.selected ? 'selected' : 'idle'}</Text>;
        });
        const stableLeaf = <SelectionLeaf />;

        const env = projectHappierUiEnvironment(createSurfaceContext());
        type RowItem = Readonly<{ id: string; label: string }>;
        const keyExtractor = (item: RowItem) => item.id;
        const renderItem = (item: RowItem) => (
            <View testID={`row-${item.id}`}>
                <Text>{item.label}</Text>
                {item.id === 'a' ? stableLeaf : null}
            </View>
        );

        const onSelect = () => {};
        const selection = { selectedKey: 'b', onSelectedKeyChange: onSelect };
        let bumpLabel!: () => void;
        function Harness() {
            const [tick, setTick] = useState(0);
            bumpLabel = () => setTick((v) => v + 1);
            const items: readonly RowItem[] = [
                { id: 'a', label: `Alpha ${tick}` },
                { id: 'b', label: 'Beta' },
            ];
            return (
                <HappierUiEnvironmentProvider environment={env}>
                    <List
                        accessibilityLabel="Items"
                        items={items}
                        keyForItem={keyExtractor}
                        selection={selection}
                        renderItem={renderItem}
                    />
                </HappierUiEnvironmentProvider>
            );
        }

        const view = mountThroughReactNativeWeb(<Harness />);
        try {
            expect(contextObserverRenders).toBe(1);
            for (let i = 0; i < 12; i += 1) {
                act(() => { bumpLabel(); });
            }
            // BEFORE: VirtualizedListRow.render() builds a fresh `selection` object literal on every
            // render -> 13 renders of SelectionLeaf even though none of its selection/roving facts changed!
            expect(contextObserverRenders).toBe(1);
        } finally {
            view.unmount();
        }
    });

    it('HappierUiEnvironmentProvider memoizes JSON.stringify(theme) across re-renders and shared frozen theme mounts', () => {
        const baseContext = createSurfaceContext();
        const baseEnv = projectHappierUiEnvironment(baseContext);
        const frozenTheme = Object.freeze({
            ...baseEnv.theme,
            colors: Object.freeze({ ...baseEnv.theme.colors }),
            spacing: Object.freeze({ ...baseEnv.theme.spacing }),
            radii: Object.freeze({ ...baseEnv.theme.radii }),
            typography: Object.freeze({ ...baseEnv.theme.typography }),
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        stringifySpy.mockClear();

        let bumpInsets!: () => void;
        function Harness() {
            const [top, setTop] = useState(0);
            bumpInsets = () => setTop((v) => v + 1);
            const env = {
                ...baseEnv,
                theme: frozenTheme,
                insets: { safeArea: { top, right: 0, bottom: 0, left: 0 } },
            };
            return (
                <>
                    <HappierUiEnvironmentProvider environment={env}>
                        <Text>Surface A</Text>
                    </HappierUiEnvironmentProvider>
                    <HappierUiEnvironmentProvider environment={env}>
                        <Text>Surface B</Text>
                    </HappierUiEnvironmentProvider>
                </>
            );
        }

        const view = mountThroughReactNativeWeb(<Harness />);
        try {
            for (let i = 0; i < 20; i += 1) {
                act(() => { bumpInsets(); });
            }
            // BEFORE: 2 surfaces * 21 renders = 42 JSON.stringify(theme) calls!
            // AFTER: 1 JSON.stringify(theme) call total across both surfaces and all 21 renders!
            expect(stringifySpy).toHaveBeenCalledTimes(1);
        } finally {
            view.unmount();
        }
    });

    it('HappierItemGroupBehavior keeps radiogroup context stable across parent re-renders when selection is unchanged', async () => {
        let radioRenders = 0;
        const RadioLeaf = memo(function RadioLeaf(props: Readonly<{
            accessibilityRole?: string;
            selected?: boolean;
            onPress?: () => void;
            itemGroupRadioIndex?: number;
        }>) {
            radioRenders += 1;
            const behavior = useHappierItemGroupItemBehavior({
                role: 'radio',
                itemGroupRadioIndex: props.itemGroupRadioIndex,
            });
            return <Text testID={`radio-${props.itemGroupRadioIndex}`}>{String(behavior.tabStopIndex)}</Text>;
        });

        const noop = () => {};
        const renderTree = (tick: number) => (
            <View data-tick={tick}>
                <HappierItemGroupBehavior
                    accessibilityRole="radiogroup"
                    selectableItemCount={2}
                    renderContent={(children) => <View>{children}</View>}
                >
                    <RadioLeaf key="r0" accessibilityRole="radio" selected onPress={noop} />
                    <RadioLeaf key="r1" accessibilityRole="radio" selected={false} onPress={noop} />
                </HappierItemGroupBehavior>
            </View>
        );

        const view = mountThroughReactNativeWeb(renderTree(0));
        try {
            expect(radioRenders).toBe(2);
            for (let i = 1; i <= 10; i += 1) {
                await view.render(renderTree(i));
            }
            // BEFORE: fresh props.children rebuilds projection.entries -> rebuilds `move` -> rebuilds
            // `radioGroup` context value -> re-renders EVERY RadioLeaf on EVERY parent render (22 renders!).
            // AFTER: `move` stays stable via refs -> context value stays === -> RadioLeaf never re-renders (still 2!).
            expect(radioRenders).toBe(2);
        } finally {
            view.unmount();
        }
    });
});
