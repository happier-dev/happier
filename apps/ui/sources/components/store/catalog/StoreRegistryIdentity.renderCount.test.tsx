import * as React from 'react';
import { expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { StoreRegistryIdentityProvider, useStoreRegistryIdentity } from './StoreRegistryIdentity';

it('updates only the card whose Store listing summary arrives', async () => {
    const items = Array.from({ length: 100 }, (_, index) => ({
        type: 'registryItem' as const, kind: 'app' as const, sourceId: 'catalog',
        itemId: `app-${index}`, title: `App ${index}`,
    }));
    const renders = new Map<string, number>();
    const displayed = new Map<string, string>();
    const Card = React.memo(function Card({ item }: { item: typeof items[number] }) {
        const identity = useStoreRegistryIdentity(item);
        renders.set(item.itemId, (renders.get(item.itemId) ?? 0) + 1);
        displayed.set(item.itemId, identity?.title ?? item.title);
        return null;
    });
    const cards = items.map(item => <Card key={item.itemId} item={item} />);
    const screen = await renderScreen(<StoreRegistryIdentityProvider items={items}>{cards}</StoreRegistryIdentityProvider>);
    try {
        renders.clear();
        const [first, ...rest] = items;
        await screen.update(<StoreRegistryIdentityProvider items={[{ ...first!, title: 'Updated app' }, ...rest]}>
            {cards}
        </StoreRegistryIdentityProvider>);
        expect(displayed.get('app-0')).toBe('Updated app');
        expect(displayed.get('app-99')).toBe('App 99');
        expect([...renders.values()].reduce((sum, count) => sum + count, 0)).toBe(1);
    } finally {
        await screen.unmount();
    }
});
