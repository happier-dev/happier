import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderScreen } from '@/dev/testkit';
import { installDropdownCommonModuleMocks } from './dropdownTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installDropdownCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: { OS: 'web' },
        });
    },
});

const realSelectionContext = React.createContext<{ selectableItemCount: number } | null>(null);
const observedContextIdentities: Array<{ selectableItemCount: number } | null> = [];

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroupSelectionContext: realSelectionContext,
}));

vi.mock('@/components/ui/lists/ItemGroupRowPosition', () => ({
    ItemGroupRowPositionBoundary: ({ children }: any) => children,
}));

const ProbeItem = React.memo(function ProbeItem(props: any) {
    const ctx = React.useContext(realSelectionContext);
    if (props.title === 'Item 19') {
        observedContextIdentities.push(ctx);
    }
    return React.createElement('Item', { title: props.title, selected: props.selected });
});

vi.mock('@/components/ui/lists/Item', () => ({
    Item: ProbeItem,
}));

describe('SelectableMenuResults context identity stability cost contract', () => {
    it('keeps ItemGroupSelectionContext value identity stable across 15 arrow-key highlight moves', async () => {
        observedContextIdentities.length = 0;
        const { SelectableMenuResults } = await import('./SelectableMenuResults');
        const items = Array.from({ length: 20 }, (_, i) => ({ id: `item-${i}`, title: `Item ${i}` }));
        const categories = [{ id: 'cat', title: 'Items', items }];
        const onSelectionChange = vi.fn();
        const onPressItem = vi.fn();

        const screen = await renderScreen(
            <SelectableMenuResults
                categories={categories}
                selectedIndex={0}
                onSelectionChange={onSelectionChange}
                onPressItem={onPressItem}
                rowKind="item"
                rowVariant="default"
                emptyLabel="Empty"
            />,
        );

        try {
            expect(observedContextIdentities.length).toBeGreaterThan(0);
            const initialContext = observedContextIdentities[0];
            expect(initialContext).toEqual({ selectableItemCount: 20 });

            // Move highlight across items 1..15; Item 19 is unaffected and must observe the exact same context reference.
            for (let idx = 1; idx <= 15; idx += 1) {
                await act(async () => {
                    await screen.update(
                        <SelectableMenuResults
                            categories={categories}
                            rowVariant="default"
                            selectedIndex={idx}
                            onSelectionChange={onSelectionChange}
                            onPressItem={onPressItem}
                            rowKind="item"
                            emptyLabel="Empty"
                        />,
                    );
                });
            }

            const distinctIdentities = new Set(observedContextIdentities);
            expect(distinctIdentities.size).toBe(1);
        } finally {
            await screen.unmount();
        }
    });
});
