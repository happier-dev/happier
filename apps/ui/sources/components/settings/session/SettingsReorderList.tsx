import * as React from 'react';
import {
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSharedValue } from 'react-native-reanimated';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import type { VirtualizedListRef } from '@/components/ui/lists/virtualized';
import {
  EntityFlatReorderList,
  EntityFlatReorderRow,
  type EntityFlatReorderBinding,
} from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';

/**
 * A Settings page whose rows are a person's ordered collection (Manage spaces, Sections): the page header
 * scrolls with a virtualized, drag/keyboard/chooser-reorderable list. Rows and their actions belong to the page.
 */
export function SettingsReorderList<TItem extends Readonly<{ id: string }>>(
  props: Readonly<{
    testID: string;
    items: readonly TItem[];
    reorder: EntityFlatReorderBinding;
    header: React.ReactNode;
    /** Rendered after the organize control. */
    footer?: React.ReactNode;
    /** A row whose open form or menu anchors to it stays mounted while scrolled away. */
    retainedId?: string | null;
    renderRow(
      item: TItem,
      renderHandle: (testID: string) => React.ReactNode,
    ): React.ReactElement;
    /** Wraps the first row (or the empty list) in the page's search anchor. */
    wrapItems(children: React.ReactElement): React.ReactElement;
    overlay?: React.ReactNode;
  }>,
) {
  const listRef = React.useRef<VirtualizedListRef | null>(null);
  const offsetY = useSharedValue(0);
  const contentHeight = useSharedValue(0);
  const scrollMetrics = React.useMemo(
    () => ({ offsetY, contentHeight }),
    [offsetY, contentHeight],
  );
  const onScroll = React.useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      offsetY.value = event.nativeEvent.contentOffset.y;
      contentHeight.value = event.nativeEvent.contentSize.height;
    },
    [offsetY, contentHeight],
  );
  const onContentSizeChange = React.useCallback(
    (_width: number, height: number) => {
      contentHeight.value = height;
    },
    [contentHeight],
  );
  const onScrollToOffset = React.useCallback((offset: number) => {
    void listRef.current?.scrollToOffset({ offset, animated: false });
  }, []);
  const itemsById = React.useMemo(
    () => new Map(props.items.map((item) => [item.id, item])),
    [props.items],
  );
  return (
    <View style={FILL_STYLE}>
      <EntityFlatReorderList
        binding={props.reorder}
        testID={`${props.testID}.reorder`}
        fill
        scrollRef={listRef}
        scrollMetrics={scrollMetrics}
        onScrollToOffset={onScrollToOffset}
      >
        {({ order, retainedItemKeys, organizeControl }) => (
          <SettingsReorderVirtualizedBody
            listRef={listRef}
            testID={props.testID}
            itemsById={itemsById}
            order={order}
            retainedId={props.retainedId}
            retainedItemKeys={retainedItemKeys}
            organizeControl={organizeControl}
            header={props.header}
            footer={props.footer}
            wrapItems={props.wrapItems}
            renderRow={props.renderRow}
            onScroll={onScroll}
            onContentSizeChange={onContentSizeChange}
          />
        )}
      </EntityFlatReorderList>
      {props.overlay}
    </View>
  );
}

function SettingsReorderVirtualizedBody<T extends Readonly<{ id: string }>>(props: Readonly<{
  listRef: React.RefObject<VirtualizedListRef | null>;
  testID: string;
  itemsById: ReadonlyMap<string, T>;
  order: readonly string[];
  retainedId?: string | null;
  retainedItemKeys: readonly string[];
  organizeControl: React.ReactNode;
  header: React.ReactNode;
  footer?: React.ReactNode;
  wrapItems: (children: React.ReactElement) => React.ReactElement;
  renderRow: (item: T, renderHandle: () => React.ReactNode) => React.ReactNode;
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onContentSizeChange: (width: number, height: number) => void;
}>): React.ReactElement {
  const { itemsById, order, retainedId, retainedItemKeys, organizeControl, header, footer, wrapItems, renderRow } = props;
  const items = React.useMemo(() => order.flatMap((id) => itemsById.get(id) ?? []), [itemsById, order]);
  const retained = React.useMemo(
    () =>
      retainedId && itemsById.has(retainedId) && !retainedItemKeys.includes(retainedId)
        ? [...retainedItemKeys, retainedId]
        : retainedItemKeys,
    [itemsById, retainedId, retainedItemKeys],
  );
  const listHeader = React.useMemo(() => <>{header}</>, [header]);
  const listFooter = React.useMemo(
    () => (
      <>
        {organizeControl}
        {footer}
      </>
    ),
    [footer, organizeControl],
  );
  const listEmpty = React.useMemo(() => wrapItems(<ItemGroup>{null}</ItemGroup>), [wrapItems]);
  const itemCount = items.length;
  const renderItem = React.useCallback(
    ({ item, index }: Readonly<{ item: T; index: number }>) => {
      const row = (
        <ItemGroup
          virtualizedSegment={{
            first: index === 0,
            last: index === itemCount - 1,
          }}
        >
          <EntityFlatReorderRow id={item.id}>
            {({ renderHandle }) => renderRow(item, renderHandle)}
          </EntityFlatReorderRow>
        </ItemGroup>
      );
      return index === 0 ? wrapItems(row) : row;
    },
    [itemCount, renderRow, wrapItems],
  );

  return (
    <VirtualizedItemList
      ref={props.listRef}
      testID={props.testID}
      style={REORDER_LIST_STYLE}
      data={items}
      keyExtractor={itemKey}
      estimatedItemSize={56}
      extraData={retainedId}
      retainedItemKeys={retained}
      onScroll={props.onScroll}
      onContentSizeChange={props.onContentSizeChange}
      ListHeaderComponent={listHeader}
      ListFooterComponent={listFooter}
      ListEmptyComponent={listEmpty}
      renderItem={renderItem}
    />
  );
}

const itemKey = (item: Readonly<{ id: string }>) => item.id;
const FILL_STYLE = { flex: 1, minHeight: 0 } as const;
const REORDER_LIST_STYLE = { paddingTop: 0 } as const;
