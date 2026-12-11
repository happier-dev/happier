import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { FlatList, Platform, SectionList, type FlatListProps, type ListRenderItemInfo, type NativeScrollEvent, type NativeSyntheticEvent, type SectionListRenderItemInfo, type ViewToken } from 'react-native';

import { useContainingHappierMaterialRole } from '../layout/Surface.js';
import { useOptionalPluginUiPresentationHost } from '../../presentationHost/context.js';
import { PluginUiScrollActivityProvider, useOptionalPluginUiScrollActivityTracker } from '../../presentationHost/scrollActivity.js';
import type { CollectionVirtualizer, CollectionVirtualizerHandle, CollectionVirtualizerRequest } from './collectionVirtualizer.js';
import { HAPPIER_COLUMN_HEAD_LIST_HEADER_STYLE, HappierColumnScrollHeadContext, renderHappierColumnHeadListHeader, useHappierColumnScrollHead } from './columnScrollHead.js';

// RN treats <=16 as unthrottled. The viewport owner needs the latest offset
// before a content-size transition; this is a platform adapter fact.
const SCROLL_EVENT_THROTTLE_MS = 16;

function NativeCollectionVirtualizer<Item>({ request }: Readonly<{ request: CollectionVirtualizerRequest<Item> }>) {
  const flat = useRef<FlatList<Item> | null>(null);
  const grouped = useRef<SectionList<Item, Readonly<{ key: string }>> | null>(null);
  const sectioned = request.kind === 'sections';
  const host = useOptionalPluginUiPresentationHost();
  const createTracker = host?.createScrollActivityTracker;
  const renderScrollRoot = host?.renderCollectionScrollRoot;
  const inheritedTracker = useOptionalPluginUiScrollActivityTracker();
  const scrollRef = useMemo<RefObject<unknown>>(() => ({
    get current() { return sectioned ? grouped.current?.getScrollResponder() : flat.current?.getScrollResponder(); },
  }), [sectioned]);
  // Collection already requests physical scroll metrics; a plain List need not add an event stream.
  const observesScroll = request.onScroll !== undefined;
  const tracker = useMemo(() => Platform.OS === 'web' || !observesScroll ? null : createTracker?.(scrollRef, false) ?? null,
    [createTracker, observesScroll, scrollRef]);
  const getScrollNode = useCallback(() => (sectioned ? grouped.current : flat.current)?.getScrollableNode() ?? null, [sectioned]);
  const pendingReveal = useRef<{
    key: string;
    failed: boolean;
  } | null>(null);
  const requestRef = useRef(request);
  requestRef.current = request;
  // The platform already measures clipping for its viewability projection, including partially visible edge rows.
  const visibleRowCount = useRef(0);
  const onViewableItemsChanged = useCallback(({ viewableItems }: Readonly<{ viewableItems: ViewToken<Item>[] }>) => {
    visibleRowCount.current = viewableItems.filter(item => item.isViewable && item.index !== null).length;
  }, []);
  const viewabilityConfig = useMemo(() => ({ itemVisiblePercentThreshold: 0 }), []);
  const handle = useMemo<CollectionVirtualizerHandle>(() => ({
    reveal: (location) => {
      const { index, sectionIndex } = location;
      const current = requestRef.current;
      const item = current.kind === 'sections' ? current.sections[sectionIndex ?? 0]?.data[index] : current.items[index];
      if (item === undefined) { pendingReveal.current = null; return; }
      const attempt = { key: current.keyForItem(item, index), failed: false };
      pendingReveal.current = attempt;
      if (sectioned) {
        grouped.current?.scrollToLocation({ sectionIndex: sectionIndex ?? 0, itemIndex: index, animated: false, viewPosition: 0.5 });
      } else {
        flat.current?.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
      }
      // Both native virtualizers report an unmeasured index synchronously.
      if (!attempt.failed) pendingReveal.current = null;
    },
    scrollToOffset: (offset) => {
      if (sectioned) grouped.current?.getScrollResponder()?.scrollTo({ y: offset, animated: false });
      else flat.current?.scrollToOffset({ offset, animated: false });
    },
    scrollToEnd: () => { flat.current?.scrollToEnd({ animated: false }); },
    resolvePageTarget: (location, direction) => {
      const count = visibleRowCount.current;
      if (count === 0) return null;
      const current = requestRef.current;
      if (current.kind === 'flat') return { index: Math.max(0, Math.min(current.items.length - 1, location.index + direction * count)) };
      let from = location.index;
      let total = 0;
      current.sections.forEach((section, index) => {
        if (index < (location.sectionIndex ?? 0)) from += section.data.length;
        total += section.data.length;
      });
      let target = Math.max(0, Math.min(total - 1, from + direction * count));
      for (const [sectionIndex, section] of current.sections.entries()) {
        if (target < section.data.length) return { sectionIndex, index: target };
        target -= section.data.length;
      }
      return null;
    },
  }), [sectioned]);
  useLayoutEffect(() => {
    request.onHandle(handle);
    return () => request.onHandle(null);
  }, [handle, request.onHandle]);
  const authorSections = request.kind === 'sections' ? request.sections : undefined;
  const sections = useMemo(() => authorSections?.map(section => ({
    ...section,
    // RN/RNW also key synthetic header/footer view tokens. Their section-local
    // index is null; only actual rows may reach the author's row key extractor.
    keyExtractor: (item: Item, index: number | null) => index === null
      ? section.key : requestRef.current.keyForItem(item, index),
  })), [authorSections]);
  const sectionIndices = useMemo(() => new Map<Readonly<{ key: string }>, number>(
    sections?.map((section, index) => [section, index]),
  ), [sections]);
  // RNW truncates the unmeasured tail spacer. Its list footer can therefore appear at the end
  // of the measured window and move while the reader is trying to press it. The last section's
  // footer is a real virtualized cell after all its rows.
  const lastWebSection = Platform.OS === 'web' ? sections?.at(-1) : undefined;
  const endContent = request.endContent;
  const renderSectionFooter = useCallback(({ section }: Readonly<{ section: Readonly<{ key: string }> }>) =>
    section === lastWebSection ? <>{endContent}</> : null, [endContent, lastWebSection]);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    tracker?.onScroll(event);
    request.onScroll?.(event.nativeEvent.contentOffset.y);
  }, [request.onScroll, tracker]);
  const onContentSizeChange = useCallback((width: number, height: number) => {
    tracker?.onContentSizeChange(width, height);
    request.onContentSizeChange?.(width, height);
    const pending = pendingReveal.current;
    if (!pending?.failed) return;
    // Measurement may arrive after filtering, sorting or regrouping. Retain the
    // row's identity, never the position it occupied in the previous window.
    const current = requestRef.current;
    if (current.kind === 'sections') {
      for (const [sectionIndex, section] of current.sections.entries()) {
        const index = section.data.findIndex((item, index) => current.keyForItem(item, index) === pending.key);
        if (index !== -1) { handle.reveal({ sectionIndex, index }); return; }
      }
    } else {
      const index = current.items.findIndex((item, index) => current.keyForItem(item, index) === pending.key);
      if (index !== -1) { handle.reveal({ index }); return; }
    }
    pendingReveal.current = null;
  }, [handle, request.onContentSizeChange, tracker]);
  const renderItem = request.renderItem;
  const renderFlatItem = useCallback(({ item, index }: ListRenderItemInfo<Item>) => (
    <>{renderItem(item, index, null)}</>
  ), [renderItem]);
  const renderGroupedItem = useCallback(({ item, index, section }: SectionListRenderItemInfo<Item, Readonly<{ key: string }>>) => (
    <>{renderItem(item, index, sectionIndices.get(section) ?? 0)}</>
  ), [renderItem, sectionIndices]);
  // A heading stays pinned only where it can paint its ground: a translucent material (a glass dialog) owns its
  // plane, so there the heading scrolls with its rows rather than letting them print through it.
  const materialPlane = useContainingHappierMaterialRole() !== undefined;
  // In a navigation column on the web, the column's head scrolls with these rows, its title row pinned (owner
  // 2026-12-10). Its group labels then scroll too: a label pinned at the top would slide under the title.
  const columnHead = useHappierColumnScrollHead(Platform.OS === 'web');
  const stickyHeaders = !materialPlane && columnHead === null;
  const renderHeader = request.kind === 'sections' ? request.renderSectionHeader : undefined;
  const renderSectionHeader = useCallback(({ section }: Readonly<{ section: Readonly<{ key: string; data: readonly Item[] }> }>) => (
    <>{renderHeader?.(sectionIndices.get(section) ?? 0)}</>
  ), [renderHeader, sectionIndices]);
  const props = {
    accessibilityRole: request.accessibilityRole,
    'aria-rowcount': request.role === 'grid' || request.role === 'treegrid' ? request.rowCount : undefined,
    'aria-multiselectable': request.multiSelectable,
    accessibilityCollection: request.nativeCollection,
    accessibilityLabel: request.accessibilityLabel,
    testID: request.testID,
    style: request.style,
    contentContainerStyle: request.contentContainerStyle,
    keyboardShouldPersistTaps: 'handled' as const,
    extraData: request.extraData,
    onViewableItemsChanged,
    viewabilityConfig,
    // Keep overscan below the platform default; mounted work is characterized
    // against collection size, including the platform's retained initial batch.
    windowSize: 3,
    ListHeaderComponent: columnHead === null ? undefined : renderHappierColumnHeadListHeader(columnHead),
    ListHeaderComponentStyle: columnHead === null ? undefined : HAPPIER_COLUMN_HEAD_LIST_HEADER_STYLE,
    ListFooterComponent: endContent === undefined || lastWebSection !== undefined ? undefined : <>{endContent}</>,
    maintainVisibleContentPosition: request.preserveVisibleContentPositionOnPrepend && Platform.OS !== 'web'
      ? { minIndexForVisible: 0 } : undefined,
    onScroll: request.onScroll === undefined ? undefined : onScroll,
    scrollEventThrottle: request.onScroll === undefined ? undefined : SCROLL_EVENT_THROTTLE_MS,
    onLayout: tracker?.onLayout,
    onContentSizeChange,
    // Approach an unmeasured cell using the platform's measured average. The
    // initial average can be zero, so content measurement finishes the reveal.
    // List still owns physical focus until that row publishes its target.
    onScrollToIndexFailed: (info: Readonly<{ averageItemLength: number; index: number }>) => {
      if (pendingReveal.current !== null) pendingReveal.current.failed = true;
      handle.scrollToOffset(info.averageItemLength * info.index);
    },
    keyExtractor: request.keyForItem,
  } satisfies Omit<FlatListProps<Item>, 'role' | 'data' | 'renderItem'> & Readonly<{
    'aria-rowcount'?: number;
    'aria-multiselectable'?: boolean;
    accessibilityCollection?: CollectionVirtualizerRequest<Item>['nativeCollection'];
  }>;
  const list = request.kind === 'sections' ? (
    <SectionList<Item, Readonly<{ key: string }>>
      {...props}
      // @ts-expect-error RN's role union omits RNW's standard listbox role.
      role={request.role}
      ref={grouped}
      sections={sections!}
      stickySectionHeadersEnabled={stickyHeaders}
      renderItem={renderGroupedItem}
      renderSectionHeader={renderSectionHeader}
      renderSectionFooter={lastWebSection === undefined || endContent === undefined ? undefined : renderSectionFooter}
    />
  ) : (
    <FlatList<Item> {...props} ref={flat} data={request.items}
      // @ts-expect-error RN's role union omits RNW's standard listbox role.
      role={request.role} renderItem={renderFlatItem} />
  );
  // Keep the row tree stable when scroll demand changes, preserving the inherited context where it already applied.
  // The rows never claim the column's head again (a nested list inside a row).
  const content = <PluginUiScrollActivityProvider tracker={tracker ?? inheritedTracker}>
    <HappierColumnScrollHeadContext.Provider value={null}>{list}</HappierColumnScrollHeadContext.Provider>
  </PluginUiScrollActivityProvider>;
  // This list is its rows' one vertical scroller: a disclosed diff windows against it (QB-81). A flat/grouped switch
  // mounts a new scroller, so the scope that binds it is keyed with it.
  return renderScrollRoot === undefined ? content
    : <Fragment key={request.kind}>{renderScrollRoot({ getScrollNode, children: content })}</Fragment>;
}

/** @internal The incumbent RN/RNW fallback, consumed through the same injected interface. */
export const NATIVE_COLLECTION_VIRTUALIZER: CollectionVirtualizer = {
  render: (request) => <NativeCollectionVirtualizer request={request} />,
};
