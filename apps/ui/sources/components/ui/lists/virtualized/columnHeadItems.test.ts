import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { COLUMN_HEAD_ITEM_COUNT, createColumnHeadItem, shiftColumnHeadIndexFunctions } from './columnHeadItems';

type Row = Readonly<{ id: string }>;

describe('column head items in front of a list', () => {
    const head = createColumnHeadItem('head', 'title');
    const below = createColumnHeadItem('below', 'band');
    const rows: Row[] = [{ id: 'a' }, { id: 'b' }];
    const data = [head, below, ...rows];

    it('shows the caller only its own items at its own indices, in and out', () => {
        const seen: Array<[string, number]> = [];
        const viewable: Array<Array<number | null>> = [];
        const shifted = shiftColumnHeadIndexFunctions<Row>({
            keyExtractor: (row, index) => { seen.push([row.id, index]); return `row:${row.id}`; },
            getFixedItemSize: (_row, index) => 40 + index,
            estimatedItemSize: 56,
            renderItem: ({ item, index }) => React.createElement('row', { id: item.id, index }),
            renderHeadItem: (item) => React.createElement('head', { node: item.node }),
            onViewableItemsChanged: ({ viewableItems }) => { viewable.push(viewableItems.map((token) => token.index)); },
        });

        expect(data.map((item, index) => shifted.keyExtractor(item, index)))
            .toEqual(['column-head:head', 'column-head:below', 'row:a', 'row:b']);
        expect(seen).toEqual([['a', 0], ['b', 1]]);
        expect(data.map((item, index) => shifted.getFixedItemSize?.(item, index))).toEqual([undefined, undefined, 40, 41]);
        const rendered = data.map((item, index) => shifted.renderItem({ item, index })!.props as Record<string, unknown>);
        expect(rendered.map((props) => props.index ?? props.node)).toEqual(['title', 'band', 0, 1]);

        const token = (item: unknown, index: number) => ({ item, index, key: String(index), isViewable: true });
        shifted.onViewableItemsChanged?.({
            viewableItems: [token(head, 0), token(below, 1), token(rows[0], 2), token(rows[1], 3)],
            changed: [],
        });
        expect(viewable).toEqual([[0, 1]]);
        expect(COLUMN_HEAD_ITEM_COUNT).toBe(2);
    });
});
