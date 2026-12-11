import type * as React from 'react';

import type { ViewToken } from 'react-native';

import type { VirtualizedListProps, VirtualizedListRenderItemInfo } from './virtualizedListTypes';

/**
 * A navigation column's head drawn among a virtualized list's items (owner 2026-12-10: one scroll per sidebar column).
 * Legend pins only data items (`stickyHeaderIndices`), so the claimed title row is the list's first item and pinned
 * there, and the head's further lines with the caller's own list header follow as the second. Both live only here: the
 * caller keeps its own indices, and every index the list hands out or takes is shifted once, at this boundary.
 */
const COLUMN_HEAD_ITEM = Symbol('columnHeadItem');
export const COLUMN_HEAD_ITEM_COUNT = 2;
/** Pins the column's title row (the first item). */
export const COLUMN_HEAD_STICKY_INDICES: number[] = [0];
/** The title row's first estimate: the column's title row (`HappierCollectionList`); Legend measures it after. */
const COLUMN_HEAD_ESTIMATE_PX = 36;

export type ColumnHeadItem = Readonly<{
  [COLUMN_HEAD_ITEM]: 'head' | 'below';
  node: React.ReactNode;
}>;

export function createColumnHeadItem(
  part: 'head' | 'below',
  node: React.ReactNode,
): ColumnHeadItem {
  return { [COLUMN_HEAD_ITEM]: part, node };
}

export function isColumnHeadItem(item: unknown): item is ColumnHeadItem {
  return typeof item === 'object' && item !== null && COLUMN_HEAD_ITEM in item;
}

type Shifted<T> = Readonly<{
  keyExtractor: (item: T | ColumnHeadItem, index: number) => string;
  getItemType: (
    item: T | ColumnHeadItem,
    index: number,
  ) => string | number | undefined;
  getFixedItemSize:
    | ((
        item: T | ColumnHeadItem,
        index: number,
        type?: string | number,
      ) => number | undefined)
    | undefined;
  getEstimatedItemSize: (
    item: T | ColumnHeadItem,
    index: number,
    type?: string | number,
  ) => number | undefined;
  renderItem: (
    info: VirtualizedListRenderItemInfo<T | ColumnHeadItem>,
  ) => React.ReactElement | null;
  onViewableItemsChanged:
    | ((info: { viewableItems: ViewToken[]; changed: ViewToken[] }) => void)
    | undefined;
}>;

/** The caller's index functions, seen through the two head items in front of its data. */
export function shiftColumnHeadIndexFunctions<T>(
  input: Readonly<{
    keyExtractor: (item: T, index: number) => string;
    getItemType?: (item: T, index: number) => string | number | undefined;
    getFixedItemSize?: VirtualizedListProps<T>['getFixedItemSize'];
    getEstimatedItemSize?: VirtualizedListProps<T>['getEstimatedItemSize'];
    estimatedItemSize: number;
    renderItem: (
      info: VirtualizedListRenderItemInfo<T>,
    ) => React.ReactElement | null;
    renderHeadItem: (item: ColumnHeadItem) => React.ReactElement | null;
    onViewableItemsChanged?: VirtualizedListProps<T>['onViewableItemsChanged'];
  }>,
): Shifted<T> {
  const n = COLUMN_HEAD_ITEM_COUNT;
  const {
    getFixedItemSize,
    getEstimatedItemSize,
    getItemType,
    onViewableItemsChanged,
  } = input;
  const unshiftToken = (token: ViewToken): ViewToken | null =>
    isColumnHeadItem(token.item)
      ? null
      : {
          ...token,
          index:
            typeof token.index === 'number' ? token.index - n : token.index,
        };
  return {
    keyExtractor: (item, index) =>
      isColumnHeadItem(item)
        ? `column-head:${item[COLUMN_HEAD_ITEM]}`
        : input.keyExtractor(item, index - n),
    getItemType: (item, index) =>
      isColumnHeadItem(item)
        ? `column-head:${item[COLUMN_HEAD_ITEM]}`
        : getItemType?.(item, index - n),
    getFixedItemSize: getFixedItemSize
      ? (item, index, type) =>
          isColumnHeadItem(item)
            ? undefined
            : getFixedItemSize(item, index - n, type)
      : undefined,
    getEstimatedItemSize: (item, index, type) =>
      isColumnHeadItem(item)
        ? item[COLUMN_HEAD_ITEM] === 'head'
          ? COLUMN_HEAD_ESTIMATE_PX
          : 1
        : (getEstimatedItemSize?.(item, index - n, type) ??
          input.estimatedItemSize),
    renderItem: (info) =>
      isColumnHeadItem(info.item)
        ? input.renderHeadItem(info.item)
        : input.renderItem({ ...info, item: info.item, index: info.index - n }),
    onViewableItemsChanged: onViewableItemsChanged
      ? (info) =>
          onViewableItemsChanged({
            viewableItems: info.viewableItems
              .map(unshiftToken)
              .filter((token): token is ViewToken => token !== null),
            changed: info.changed
              .map(unshiftToken)
              .filter((token): token is ViewToken => token !== null),
          })
      : undefined,
  };
}
