import * as React from 'react';
import { act, memo, useContext, useState } from 'react';
import { Text, View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import type { ResourceContent } from '@happier-dev/plugin-sdk/ui';

import { mountThroughReactNativeWeb } from './rnwMount.testSupport.js';
import { HappierUiEnvironmentProvider } from './environment/context.js';
import { projectHappierUiEnvironment } from './environment/projectEnvironment.js';
import { createSurfaceContext } from './surfaceFixture.testSupport.js';
import { createPluginUiResourceStore, type PluginUiResourceProjection } from './hostApi/resourceStore.js';
import { ListItemFrame, useHappierListRowHovered } from './presentation/collection/ListItemFrame.js';
import { CollectionCards } from './components/CollectionCards.js';
import { ListItemSelectionContext, type ListItemSelectionContextValue } from './components/List.js';
import { useHappierCollection } from './presentation/collection/useCollection.js';

const encodeJson = (value: unknown, digest: string): ResourceContent => ({
    contentType: 'application/json',
    digest,
    bytes: new TextEncoder().encode(JSON.stringify(value)),
});

describe('W27-G Plugin-UI Core SDK performance contracts', () => {
    it('reuses resource entry facades and memoizes selector evaluations per projection snapshot', async () => {
        let version = 1;
        const store = createPluginUiResourceStore({
            client: {
                readResource: async () => encodeJson({ count: version }, `d-${version}`),
            },
        });
        try {
            const firstEntry = store.getEntry('summary');
            const secondEntry = store.getEntry('summary');
            // BEFORE: getEntry allocates a brand-new frozen facade every call.
            expect(secondEntry).toBe(firstEntry);

            const projection: PluginUiResourceProjection<{ count: number }> = {
                decode: (content) => JSON.parse(new TextDecoder().decode(content.bytes)) as { count: number },
            };
            const selector = vi.fn((snapshot: { value?: { count: number }; pending: string }) => ({
                count: snapshot.value?.count ?? 0,
                pending: snapshot.pending,
            }));
            const selection = firstEntry.select(projection, selector);
            const unsubscribe = selection.subscribe(() => {}, false);
            try {
                await vi.waitFor(() => expect(selection.getSnapshot().count).toBe(1));
                selector.mockClear();

                const snap1 = selection.getSnapshot();
                for (let i = 0; i < 40; i += 1) {
                    const nextSnap = selection.getSnapshot();
                    expect(nextSnap).toBe(snap1);
                }
                // BEFORE: 41 selector invocations + 41 fresh objects for an unchanged snapshot!
                expect(selector).toHaveBeenCalledTimes(0);

                version = 2;
                await firstEntry.refresh();
                const snap2 = selection.getSnapshot();
                expect(snap2.count).toBe(2);
                expect(snap2).not.toBe(snap1);
                // Refresh transitions through two distinct snapshots (pending='refresh' -> pending='idle', count=2).
                expect(selector).toHaveBeenCalledTimes(2);
                for (let i = 0; i < 20; i += 1) {
                    expect(selection.getSnapshot()).toBe(snap2);
                }
                expect(selector).toHaveBeenCalledTimes(2);
            } finally {
                unsubscribe();
            }
        } finally {
            store.dispose();
        }
    });

    it('keeps ListItemFrame RowInteractionContext stable across parent re-renders when hover/reveal state is unchanged', () => {
        let leafRenders = 0;
        const HoverObserverLeaf = memo(function HoverObserverLeaf() {
            leafRenders += 1;
            const hovered = useHappierListRowHovered();
            return <Text testID="hover-leaf">{hovered ? 'hovered' : 'rest'}</Text>;
        });

        let triggerParentRender!: () => void;
        function Harness() {
            const [tick, setTick] = useState(0);
            triggerParentRender = () => setTick((v) => v + 1);
            return (
                <View data-tick={tick}>
                    <ListItemFrame
                        testID="frame"
                        hoverEnabled
                        restingFill="#ffffff"
                        hoverFill="#f0f0f0"
                        actionsRevealed={false}
                        replaceTrailingValue={false}
                    >
                        <HoverObserverLeaf />
                    </ListItemFrame>
                </View>
            );
        }

        const view = mountThroughReactNativeWeb(<Harness />);
        try {
            expect(leafRenders).toBe(1);
            for (let i = 0; i < 15; i += 1) {
                act(() => { triggerParentRender(); });
            }
            // BEFORE: 16 renders because RowInteractionContext.Provider passes inline `value={{ ... }}`.
            expect(leafRenders).toBe(1);

            const frame = view.container.querySelector<HTMLElement>('[data-testid="frame"]')!;
            act(() => { frame.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
            expect(leafRenders).toBe(2);
            expect(view.container.querySelector('[data-testid="hover-leaf"]')?.textContent).toBe('hovered');
        } finally {
            view.unmount();
        }
    });

    it('keeps GridCard ListItemSelectionContext stable across card re-renders with unchanged selection state', () => {
        const seenSelectionContexts: Array<ListItemSelectionContextValue | null> = [];
        const environment = projectHappierUiEnvironment(createSurfaceContext());
        const items = [{ id: 'card-1', title: 'One' }, { id: 'card-2', title: 'Two' }] as const;
        const keyOf = (item: (typeof items)[number]) => item.id;
        const onOpenChange = () => {};

        const SelectionContextProbe = memo(function SelectionContextProbe() {
            seenSelectionContexts.push(useContext(ListItemSelectionContext));
            return <Text>probe</Text>;
        });

        let bumpSubtitle!: () => void;
        function Harness() {
            const [tick, setTick] = useState(0);
            bumpSubtitle = () => setTick((v) => v + 1);
            const model = useHappierCollection({
                items,
                keyOf,
                openKey: null,
                onOpenChange,
            });
            // Passing a fresh anatomy forces GridCardView to re-render while its selection/focus/row facts are unchanged.
            const anatomy = {
                glyph: (item: (typeof items)[number]) => item.id === 'card-1' ? <SelectionContextProbe /> : null,
                title: (item: (typeof items)[number]) => item.title,
                subtitle: () => `sub-${tick}`,
                accessibilityLabel: (item: (typeof items)[number]) => item.title,
            };
            return (
                <HappierUiEnvironmentProvider environment={environment}>
                    <CollectionCards
                        presentation="grid"
                        model={model}
                        anatomy={anatomy}
                        width={600}
                    />
                </HappierUiEnvironmentProvider>
            );
        }

        const view = mountThroughReactNativeWeb(<Harness />);
        try {
            expect(seenSelectionContexts.length).toBe(1);
            expect(seenSelectionContexts[0]).not.toBeNull();
            for (let i = 0; i < 8; i += 1) {
                act(() => { bumpSubtitle(); });
            }
            // BEFORE: GridCardView renders inline `ListItemSelectionContext.Provider value={{ ... }}`,
            // forcing SelectionContextProbe to re-render 9 times even though selection/focus/row facts never changed.
            expect(seenSelectionContexts.length).toBe(1);
        } finally {
            view.unmount();
        }
    });
});
