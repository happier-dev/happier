import { Fragment, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Platform, View, type ViewStyle } from 'react-native';

import type { CollectionVirtualizerHandle, CollectionVirtualizerRequest } from './collectionVirtualizer.js';
import {
  HappierRetainedScrollAnchorContextInternal,
  HappierRetainedScrollContextInternal,
  type HappierRetainedScrollAnchorReaderInternal,
  type PluginUiScrollActivityTracker,
} from '../../presentationHost/scrollActivity.js';
import { useOptionalHappierTabPanelActivityInternal } from '../navigation/Tabs.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { useOrderedCollectionTab } from './orderedCollectionTab.js';
import { CatalogDirectory } from './CatalogDirectory.js';

/**
 * `directory` is a catalog directory's row-major columns: rows window by line (a line is one cell of up to `columns` rows),
 * and a section with a single row spans its line, exactly as `CatalogDirectory` draws them without windowing.
 */
export type PageCollectionGeometry = Readonly<{
  rowHeight(key: string): number; headerHeight: number; width: number | null; defaultRowHeight: number;
  rowGapPx?: number;
  /** Independently tabbable controls in a flat row sequence. */
  rowTabOrder?: boolean;
  /** A flat sequence read down the lead column, then down the trailing column. */
  orderedColumns?: Readonly<{ gap: number; minColumnWidth: number; stackedGap: number }>;
  directory?: Readonly<{
    columns: number; columnGapPx: number; lineTestID?: string;
    /** Keep a flat directory's interactive items under one parent across column reflow. */
    flatItems?: boolean;
  }>;
}>;
/**
 * `unit`: the cells drawn together whenever any of them is near, around one sheet (a section's, a part's, or the flat
 * list's); null for a cell that windows alone. `inSheet`: the cell stands inside that sheet (its rows, a part's
 * sub-headings), not before it (its heading). `part`: the heading of a part's shared sheet.
 */
/** A cell's place in the collection apart from measurement: what it draws and its declared height. */
type Cell<Item> = Readonly<{
  key: string; index: number; count: number; columns: number; sectionIndex: number | null; declaredHeight: number;
  header: boolean; part: boolean; unit: string | null; inSheet: boolean; items: readonly Item[]; keys: readonly string[]; gap?: number;
}>;
/** Persistent 64-cell block prefix sums: O(1) reads and copy-on-write O(B + N/B) measurement updates. */
const PLACEMENT_BLOCK_SHIFT = 6;
const PLACEMENT_BLOCK_SIZE = 1 << PLACEMENT_BLOCK_SHIFT;
const PLACEMENT_BLOCK_MASK = PLACEMENT_BLOCK_SIZE - 1;

type PlacementBlock = Readonly<{
  heights: Float64Array;
  localOffsets: Float64Array;
  total: number;
}>;

/** Where the cells sit, by cell index beside the stable cells: a measured height re-places them without copying every cell. */
type CellPlacement = Readonly<{
  length: number;
  blocks: readonly PlacementBlock[];
  blockOffsets: Float64Array;
  total: number;
}>;

function placementHeightAt(placement: CellPlacement, index: number): number {
  return placement.blocks[index >> PLACEMENT_BLOCK_SHIFT]!.heights[index & PLACEMENT_BLOCK_MASK]!;
}

function placementOffsetAt(placement: CellPlacement, index: number): number {
  const blockIndex = index >> PLACEMENT_BLOCK_SHIFT;
  return placement.blockOffsets[blockIndex]! + placement.blocks[blockIndex]!.localOffsets[index & PLACEMENT_BLOCK_MASK]!;
}

function buildCellPlacement<Item>(
  cells: readonly Cell<Item>[],
  measuredHeights: ReadonlyMap<string, number>,
): CellPlacement {
  const length = cells.length;
  const blockCount = (length + PLACEMENT_BLOCK_SIZE - 1) >> PLACEMENT_BLOCK_SHIFT;
  const blocks: PlacementBlock[] = new Array(blockCount);
  const blockOffsets = new Float64Array(blockCount);
  let total = 0;
  for (let blockIndex = 0; blockIndex < blockCount; blockIndex += 1) {
    const start = blockIndex << PLACEMENT_BLOCK_SHIFT;
    const size = Math.min(PLACEMENT_BLOCK_SIZE, length - start);
    const heights = new Float64Array(size);
    const localOffsets = new Float64Array(size);
    let blockTotal = 0;
    for (let offsetInBlock = 0; offsetInBlock < size; offsetInBlock += 1) {
      const cell = cells[start + offsetInBlock]!;
      const height = measuredHeights.size === 0 ? cell.declaredHeight : (measuredHeights.get(cell.key) ?? cell.declaredHeight);
      localOffsets[offsetInBlock] = blockTotal;
      heights[offsetInBlock] = height;
      blockTotal += height;
    }
    blockOffsets[blockIndex] = total;
    blocks[blockIndex] = { heights, localOffsets, total: blockTotal };
    total += blockTotal;
  }
  return { length, blocks, blockOffsets, total };
}

function updateCellPlacement(
  previous: CellPlacement,
  updates: ReadonlyMap<number, number>,
): CellPlacement {
  const dirtyBlocks = new Map<number, Array<readonly [number, number]>>();
  for (const [cellIndex, height] of updates) {
    if (cellIndex < 0 || cellIndex >= previous.length) continue;
    const blockIndex = cellIndex >> PLACEMENT_BLOCK_SHIFT;
    let list = dirtyBlocks.get(blockIndex);
    if (list === undefined) {
      list = [];
      dirtyBlocks.set(blockIndex, list);
    }
    list.push([cellIndex & PLACEMENT_BLOCK_MASK, height] as const);
  }
  if (dirtyBlocks.size === 0) return previous;
  const blocks = previous.blocks.slice();
  for (const [blockIndex, blockUpdates] of dirtyBlocks) {
    const prevBlock = previous.blocks[blockIndex]!;
    const heights = new Float64Array(prevBlock.heights);
    for (const [offsetInBlock, height] of blockUpdates) {
      heights[offsetInBlock] = height;
    }
    const localOffsets = new Float64Array(heights.length);
    let blockTotal = 0;
    for (let i = 0; i < heights.length; i += 1) {
      localOffsets[i] = blockTotal;
      blockTotal += heights[i]!;
    }
    blocks[blockIndex] = { heights, localOffsets, total: blockTotal };
  }
  const blockOffsets = new Float64Array(blocks.length);
  let total = 0;
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    blockOffsets[blockIndex] = total;
    total += blocks[blockIndex]!.total;
  }
  return { length: previous.length, blocks, blockOffsets, total };
}
// The key owns anchoring for these rows. Letting the browser also anchor them applies the same shift twice.
const webKeyedAnchorStyle: ViewStyle & { overflowAnchor: 'none' } = { overflowAnchor: 'none' };
const NO_MEASUREMENTS: ReadonlyMap<string, number> = new Map();
const subscribeWhileHidden = () => () => {};
function sameMeasuredGeometry(left: PageCollectionGeometry, right: PageCollectionGeometry) {
  return left.width === right.width && left.headerHeight === right.headerHeight && left.defaultRowHeight === right.defaultRowHeight
    && left.directory?.columns === right.directory?.columns && left.rowGapPx === right.rowGapPx;
}

/** The first index in `[0, length)` for which `past` holds; `past` is false then true along the ordered parts. */
function lowerBound(length: number, past: (index: number) => boolean): number {
  let start = 0;
  let end = length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (past(middle)) end = middle;
    else start = middle + 1;
  }
  return start;
}

function usePageWindowSpan(tracker: PluginUiScrollActivityTracker, presented: boolean, readPinnedHeaderHeight?: () => number) {
  const root = useRef<View | null>(null);
  const [span, setSpan] = useState<Readonly<{ top: number; pinnedHeaderHeight: number }> | null>(null);
  const lastMeasuredSpan = useRef(span);
  const active = useRef(presented);
  useLayoutEffect(() => { active.current = presented; }, [presented]);
  const readSpan = useCallback(async () => {
    if (!active.current) return;
    const node = root.current;
    const measured = await tracker.measureSpan(node);
    if (!active.current || node !== root.current || measured === null) return;
    const pinnedHeaderHeight = readPinnedHeaderHeight?.() ?? 0;
    const previous = lastMeasuredSpan.current;
    if (previous?.top === measured.top && previous.pinnedHeaderHeight === pinnedHeaderHeight) return;
    const next = { top: measured.top, pinnedHeaderHeight };
    lastMeasuredSpan.current = next;
    setSpan(next);
  }, [readPinnedHeaderHeight, tracker]);
  const scheduled = useRef(false);
  const latestRead = useRef(readSpan);
  useLayoutEffect(() => { latestRead.current = readSpan; }, [readSpan]);
  const measure = useCallback(() => {
    if (Platform.OS !== 'web') {
      void latestRead.current();
      return;
    }
    if (scheduled.current) return;
    scheduled.current = true;
    // The host can deliver a content-size revision in the commit's microtasks.
    queueMicrotask(() => queueMicrotask(() => {
      scheduled.current = false;
      void latestRead.current();
    }));
  }, []);
  useLayoutEffect(() => {
    if (!presented) return;
    let revision = tracker.getLayoutRevision();
    const unsubscribe = tracker.subscribe(() => {
      const nextRevision = tracker.getLayoutRevision();
      if (revision === nextRevision) return;
      revision = nextRevision;
      void measure();
    });
    void measure();
    return unsubscribe;
  }, [measure, presented, readSpan, tracker]);
  return { root, span, measure };
}

function readPageRange(
  window: ReturnType<PluginUiScrollActivityTracker['getWindow']>, top: number, count: number,
  offsetAt: (index: number) => number, heightAt: (index: number) => number,
): readonly [number, number] {
  return window === null ? [0, count - 1] : [
    lowerBound(count, index => top + offsetAt(index) + heightAt(index) >= window.top),
    lowerBound(count, index => top + offsetAt(index) > window.bottom) - 1,
  ];
}

/** The measured span and near parts of a block in its owning physical page. */
export function usePageWindow(tracker: PluginUiScrollActivityTracker, presented = true, readPinnedHeaderHeight?: () => number) {
  const measured = usePageWindowSpan(tracker, presented, readPinnedHeaderHeight);
  const lastWindow = useRef<ReturnType<PluginUiScrollActivityTracker['getWindow']>>(null);
  const readLastWindow = useCallback(() => lastWindow.current, []);
  const readWindow = presented ? tracker.getWindow : readLastWindow;
  const window = useSyncExternalStore(presented ? tracker.subscribe : subscribeWhileHidden, readWindow, readWindow);
  useLayoutEffect(() => { if (presented) lastWindow.current = window; }, [presented, window]);
  const top = measured.span?.top ?? 0;
  const near = (offset: number, height: number) => window === null || (top + offset + height >= window.top && top + offset <= window.bottom);
  const nearRange = (count: number, offsetAt: (index: number) => number, heightAt: (index: number) => number) =>
    readPageRange(window, top, count, offsetAt, heightAt);
  return { ...measured, window, near, nearRange };
}

type PageRowAnchor = Readonly<{ key: string; inset: number }>;
/** A drawn layout: its top, its cells and which cell each row key sits in (`indexCells`). */
type PageCollectionLayout<Item> = Readonly<{
  top: number;
  cells: readonly Cell<Item>[];
  placement: CellPlacement;
  offsetAt(index: number): number;
  leadingCount: number;
  cellOfKey: ReadonlyMap<string, number>;
}>;

function readRowAnchor<Item>(layout: PageCollectionLayout<Item>, offset: number): PageRowAnchor | undefined {
  const { cells, placement, offsetAt, leadingCount, top } = layout;
  const at = offset - top;
  if (at < 0) return undefined;
  // Anchor in the leading column wherever it reaches the reading edge. The trailing column can extend below it.
  const endsBelow = (index: number) => offsetAt(index) + placementHeightAt(placement, index) > at;
  const leading = lowerBound(leadingCount, endsBelow);
  const index = leading < leadingCount ? leading
    : leadingCount + lowerBound(cells.length - leadingCount, index => endsBelow(leadingCount + index));
  const key = cells[index]?.keys[0];
  return key === undefined ? undefined : { key, inset: at - offsetAt(index) };
}

function resolveRowAnchor<Item>(layout: PageCollectionLayout<Item>, anchor: PageRowAnchor): number | undefined {
  const at = layout.cellOfKey.get(anchor.key);
  return at === undefined || at >= layout.cells.length ? undefined : Math.max(0, layout.top + layout.offsetAt(at) + anchor.inset);
}

/**
 * The cells' draw units, read once per layout: each run of one sheet (`unit`) or a lone cell, its cells before the
 * sheet (its heading), where its in-sheet cells start, and which unit and cell each row key sits in. A window update then
 * walks only the units and cells it draws.
 */
type CellSegment = Readonly<{ start: number; end: number; unit: string | null; outside: readonly number[]; inSheetFrom: number | null }>;
type CellIndex = Readonly<{ segments: readonly CellSegment[]; segmentOf: readonly number[]; cellOfKey: ReadonlyMap<string, number> }>;
function indexCells<Item>(cells: readonly Cell<Item>[]): CellIndex {
  const segments: CellSegment[] = [];
  const segmentOf: number[] = new Array(cells.length);
  const cellOfKey = new Map<string, number>();
  for (let at = 0; at < cells.length;) {
    const unit = cells[at]!.unit;
    let end = at + 1;
    if (unit !== null) while (end < cells.length && cells[end]!.unit === unit) end += 1;
    const outside: number[] = [];
    let inSheetFrom: number | null = null;
    for (let index = at; index < end; index += 1) {
      const cell = cells[index]!;
      segmentOf[index] = segments.length;
      if (!cell.header) for (const key of cell.keys) cellOfKey.set(key, index);
      if (unit === null) continue;
      if (cell.inSheet) inSheetFrom ??= index;
      else outside.push(index);
    }
    segments.push({ start: at, end, unit, outside, inSheetFrom });
    at = end;
  }
  return { segments, segmentOf, cellOfKey };
}

type PageCollectionVirtualizerProps<Item> = Readonly<{
  request: CollectionVirtualizerRequest<Item>;
  geometry: PageCollectionGeometry;
  tracker: PluginUiScrollActivityTracker;
  tabStopKey: string | null;
  /** Rows a live interaction anchors to (a deep link's popover); they stay mounted wherever the viewport is. */
  retainedKeys?: ReadonlySet<string>;
  /** A host may pause a retained widget independently of tab navigation. */
  active?: boolean;
  /** Items in the prebuild range, excluding cells mounted only for a retained interaction. */
  onWindowItemsChange?(items: readonly Item[]): void;
}>;

/** List's positioning adapter for rows inside an already-owned physical page, never another scroller. */
export function PageCollectionVirtualizer<Item>(props: PageCollectionVirtualizerProps<Item>) {
  const presented = useOptionalHappierTabPanelActivityInternal()?.active !== false && props.active !== false;
  const lastPresented = useRef(props);
  useLayoutEffect(() => { if (presented) lastPresented.current = props; }, [presented, props]);
  const content = presented ? props : lastPresented.current;
  return useMemo(() => <PageCollectionWindow {...content} presented={presented} />, [content, presented]);
}

function PageCollectionWindow<Item>({ request, geometry, tracker, tabStopKey, retainedKeys, onWindowItemsChange, presented }:
  PageCollectionVirtualizerProps<Item> & Readonly<{ presented: boolean }>) {
  const scroller = useContext(HappierRetainedScrollContextInternal);
  const scroll = scroller?.tracker === tracker ? scroller : null;
  useLayoutEffect(() => presented ? scroll?.claimPageScrollAnchor?.() : undefined, [presented, scroll]);
  const { root, span, measure } = usePageWindowSpan(tracker, presented, scroll?.readPinnedHeaderHeight);
  const anchors = useContext(HappierRetainedScrollAnchorContextInternal);
  const orderedColumns = request.kind === 'flat' && request.renderRows === undefined ? geometry.orderedColumns : undefined;
  const [laidOutWidth, setLaidOutWidth] = useState<number | null>(null);
  const width = geometry.width ?? (orderedColumns === undefined ? null : laidOutWidth);
  const measurementGeometry = useMemo(() => width === geometry.width ? geometry : { ...geometry, width }, [geometry, width]);
  // Measured cell heights, kept in one Map that an accepted measurement updates in place; the revision is what tells
  // the offset pass it changed. Recomposition and text scaling change the owning geometry, and old cell measurements
  // no longer describe it, so a measurement under a new geometry starts a new Map.
  const [measurements] = useState(() => ({ geometry: measurementGeometry, heights: new Map<string, number>(), itemHeights: new Map<string, number>() }));
  const [measurementRevision, setMeasurementRevision] = useState(0);
  const measuredHeights: ReadonlyMap<string, number> = sameMeasuredGeometry(measurements.geometry, measurementGeometry)
    ? measurements.heights : NO_MEASUREMENTS;
  // Topology follows the items and the owning geometry only: a measured row height re-places the cells below it and
  // never re-reads keys or rebuilds the descriptors and their index.
  const cells = useMemo(() => {
    const result: Cell<Item>[] = [];
    const append = (cell: Omit<Cell<Item>, 'declaredHeight'>, declaredHeight: number) => {
      result.push({ ...cell, declaredHeight });
    };
    const heading = (key: string, sectionIndex: number, part: boolean, unit: string | null, inSheet: boolean) => ({
      key, index: -1, count: 0, columns: 1, sectionIndex, header: true, part, unit, inSheet, items: [], keys: [],
    });
    // A section's rows, one cell each, or one cell per line of the directory's columns.
    const appendRows = (data: readonly Item[], sectionIndex: number | null, qualify: (key: string) => string, unit: string | null) => {
      const lineSize = geometry.directory === undefined || data.length < 2 ? 1 : Math.max(1, geometry.directory.columns);
      for (let start = 0; start < data.length; start += lineSize) {
        const items = data.slice(start, start + lineSize);
        const keys = items.map((item, offsetInLine) => request.keyForItem(item, start + offsetInLine));
        const gap = start + lineSize < data.length ? geometry.rowGapPx ?? 0 : 0;
        append({ key: qualify(keys[0]!), index: start, count: items.length, columns: lineSize, sectionIndex, header: false, part: false,
          unit, inSheet: unit !== null, items, keys, gap }, Math.max(...keys.map(key => geometry.rowHeight(key))) + gap);
      }
    };
    if (request.kind === 'flat') {
      appendRows(request.items, null, key => key, request.renderRows === undefined ? null : 'sheet');
    } else {
      const sheets = request.renderSectionRows !== undefined;
      let partUnit: string | null = null;
      request.sections.forEach((section, sectionIndex) => {
        const part = sheets ? section.section : undefined;
        if (part === undefined) {
          partUnit = null;
        } else if (partUnit === null || request.sections[sectionIndex - 1]?.section?.key !== part.key) {
          // A part's run of sections: its heading, then each group's sub-heading and rows on its one sheet.
          partUnit = `part:${part.key}:${section.key}`;
          append(heading(partUnit, sectionIndex, true, partUnit, false), part.title === '' ? 0 : geometry.headerHeight);
        }
        const unit = partUnit ?? (sheets ? `section:${section.key}` : null);
        append(heading(`header:${section.key}`, sectionIndex, false, unit, partUnit !== null), section.title === '' ? 0 : geometry.headerHeight);
        appendRows(section.data, sectionIndex, key => `${section.key}:${key}`, unit);
      });
    }
    return result;
  }, [geometry, request.kind, request.kind === 'flat' ? request.items : request.sections, request.keyForItem,
    request.kind === 'flat' ? request.renderRows === undefined : request.renderSectionRows === undefined]);
  const cellIndex = useMemo(() => indexCells(cells), [cells]);
  const pendingMeasurements = useRef<Map<number, number>>(new Map());
  const cachedPlacement = useRef<Readonly<{
    cells: readonly Cell<Item>[];
    measuredHeights: ReadonlyMap<string, number>;
    placement: CellPlacement;
  }> | null>(null);
  // Persistent block prefix sums: a measured height updates only its 64-cell block and block offsets
  // instead of probing every cell key in `measuredHeights` and reallocating full-inventory arrays.
  const placement = useMemo<CellPlacement>(() => {
    const previous = cachedPlacement.current;
    let next: CellPlacement;
    if (previous !== null && previous.cells === cells && previous.measuredHeights === measuredHeights) {
      if (pendingMeasurements.current.size > 0) {
        next = updateCellPlacement(previous.placement, pendingMeasurements.current);
        pendingMeasurements.current.clear();
      } else {
        next = previous.placement;
      }
    } else {
      pendingMeasurements.current.clear();
      next = buildCellPlacement(cells, measuredHeights);
    }
    cachedPlacement.current = { cells, measuredHeights, placement: next };
    return next;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the revision invalidates incremental measurements
  }, [cells, measuredHeights, measurementRevision]);
  const split = orderedColumns === undefined || cells.length < 2 ? cells.length : Math.ceil(cells.length / 2);
  const hasTrailing = split < cells.length;
  const sideBySide = orderedColumns !== undefined && hasTrailing
    && (width === null || width >= 2 * orderedColumns.minColumnWidth + orderedColumns.gap);
  const leadHeight = hasTrailing ? placementOffsetAt(placement, split) : placement.total;
  const stackedGap = hasTrailing && !sideBySide ? orderedColumns?.stackedGap ?? 0 : 0;
  const orderedOffsetAt = useCallback((at: number) => placementOffsetAt(placement, at)
    + (at < split ? 0 : sideBySide ? -leadHeight : stackedGap), [leadHeight, placement, sideBySide, split, stackedGap]);
  const totalHeight = sideBySide ? Math.max(leadHeight, placement.total - leadHeight) : placement.total + stackedGap;
  const lastLayout = useRef<PageCollectionLayout<Item> | null>(null);
  const wasPresented = useRef(false);
  const captureAnchor = useCallback<HappierRetainedScrollAnchorReaderInternal>(offset => {
    const previous = lastLayout.current;
    const anchor = previous === null ? undefined : readRowAnchor(previous, offset);
    if (anchor === undefined) return undefined;
    return () => lastLayout.current === null ? undefined : resolveRowAnchor(lastLayout.current, anchor);
  }, []);
  useLayoutEffect(() => {
    if (anchors === null || anchors.scroll !== scroll) return;
    anchors.readers.add(captureAnchor);
    return () => {
      anchors.readers.delete(captureAnchor);
      lastLayout.current = null;
    };
  }, [anchors, captureAnchor, scroll]);
  const scrollToOffset = scroll?.scrollToOffset ?? tracker.scrollToOffset;
  const top = span?.top;
  // Once the reading edge reaches the list, the pinned header covers this much of the viewport.
  const readingTop = span === null ? undefined : span.top - span.pinnedHeaderHeight;
  useLayoutEffect(() => {
    const continuous = wasPresented.current;
    wasPresented.current = presented;
    if (!presented || readingTop === undefined) return;
    const previous = lastLayout.current;
    const layout = { top: readingTop, cells, placement, offsetAt: orderedOffsetAt,
      leadingCount: sideBySide ? split : cells.length, cellOfKey: cellIndex.cellOfKey };
    lastLayout.current = layout;
    // A returning panel restores the anchor it saved on leave, independent of the outgoing tab's scroll.
    if (!continuous || previous === null || (previous.offsetAt === orderedOffsetAt && previous.top === readingTop)) return;
    const offset = scroll?.readOffset() ?? tracker.getVisibleWindow?.()?.top;
    if (offset === undefined) return;
    const anchor = readRowAnchor(previous, offset);
    const target = anchor === undefined ? undefined : resolveRowAnchor(layout, anchor);
    if (target !== undefined && target !== offset) scrollToOffset?.(target);
  }, [cellIndex, cells, orderedOffsetAt, placement, presented, readingTop, scroll, scrollToOffset, sideBySide, split, tracker]);
  const position = useCallback((offset: number) => {
    if (presented && top !== undefined) scrollToOffset?.(Math.max(0, top + offset));
  }, [presented, scrollToOffset, top]);
  const positionRow = useCallback((key: string) => {
    const at = cellIndex.cellOfKey.get(key);
    if (at !== undefined) position(orderedOffsetAt(at));
  }, [cellIndex, orderedOffsetAt, position]);
  const requestRef = useRef(request);
  requestRef.current = request;
  const handle = useMemo<CollectionVirtualizerHandle>(() => {
    const keyAtLocation = (location: Parameters<CollectionVirtualizerHandle['reveal']>[0]) => {
      if (location.key !== undefined) return location.key;
      const current = requestRef.current;
      const item = current.kind === 'flat' ? current.items[location.index]
        : current.sections[location.sectionIndex ?? 0]?.data[location.index];
      return item === undefined ? undefined : current.keyForItem(item, location.index);
    };
    return {
      reveal: location => {
        const key = keyAtLocation(location);
        if (key !== undefined) positionRow(key);
      },
      scrollToOffset: position,
      scrollToEnd: () => {
        let last = cells.length - 1;
        while (last >= 0 && cells[last]!.header) last -= 1;
        position(last < 0 ? 0 : orderedOffsetAt(last));
      },
      resolvePageTarget: (location, direction) => {
        const viewport = tracker.getVisibleWindow?.();
        if (viewport == null) return null;
        const height = viewport.bottom - viewport.top - (span?.pinnedHeaderHeight ?? 0);
        if (height <= 0) return null;
        // The row cells searched in place from the edge the page moves toward; headings are skipped.
        const key = keyAtLocation(location);
        if (key === undefined) return null;
        const fromAt = cellIndex.cellOfKey.get(key);
        if (fromAt === undefined) return null;
        const from = cells[fromAt]!;
        const offset = placementOffsetAt(placement, fromAt) + direction * height;
        let target: Cell<Item> | undefined;
        if (direction === 1) {
          const startAt = lowerBound(cells.length, at => placementOffsetAt(placement, at) >= offset);
          for (let at = startAt; at < cells.length; at += 1) {
            const cell = cells[at]!;
            if (!cell.header) { target = cell; break; }
          }
          if (target === undefined) {
            for (let at = cells.length - 1; at >= 0; at -= 1) {
              const cell = cells[at]!;
              if (!cell.header) { target = cell; break; }
            }
          }
        } else {
          const startAt = lowerBound(cells.length, at => placementOffsetAt(placement, at) > offset) - 1;
          for (let at = Math.min(cells.length - 1, startAt); at >= 0; at -= 1) {
            const cell = cells[at]!;
            if (!cell.header) { target = cell; break; }
          }
          if (target === undefined) {
            for (let at = 0; at < cells.length; at += 1) {
              const cell = cells[at]!;
              if (!cell.header) { target = cell; break; }
            }
          }
        }
        if (target === undefined) return null;
        return { index: target.index + Math.min(from.keys.indexOf(key), target.count - 1),
          ...(target.sectionIndex === null ? {} : { sectionIndex: target.sectionIndex }) };
      },
    };
  }, [cellIndex, cells, orderedOffsetAt, placement, position, positionRow, span?.pinnedHeaderHeight, tracker]);
  useLayoutEffect(() => {
    request.onHandle(handle);
    return () => request.onHandle(null);
  }, [handle, request.onHandle]);

  // A group of authored row controls uses the page's Tab order, outside List's roving focus owner.
  const flatRowTabs = geometry.rowTabOrder === true && request.kind === 'flat'
    && request.renderRows === undefined && geometry.directory === undefined;
  const rowTabs = orderedColumns !== undefined || flatRowTabs;
  const orderedTab = useOrderedCollectionTab({
    active: rowTabs && cells.length > 0 && presented, root, index: cellIndex.cellOfKey,
    keyAt: at => cells[at]?.keys[0], reveal: positionRow,
  });

  const flatDirectory = request.kind === 'flat' && request.renderRows === undefined && geometry.directory?.flatItems === true
    ? geometry.directory : undefined;
  const halfColumnGap = flatDirectory && flatDirectory.columns > 1 ? flatDirectory.columnGapPx / 2 : 0;
  const recordHeight = useCallback((at: number, height: number, key?: string) => {
    if (!presented || height <= 0) return;
    if (!sameMeasuredGeometry(measurements.geometry, measurementGeometry)) {
      measurements.geometry = measurementGeometry;
      measurements.heights = new Map();
      measurements.itemHeights = new Map();
    }
    const cell = cells[at]!;
    if (key !== undefined) {
      measurements.itemHeights.set(key, height);
      height = Math.max(...cell.keys.map(itemKey => measurements.itemHeights.get(itemKey) ?? geometry.rowHeight(itemKey) + (cell.gap ?? 0)));
    }
    if (height === placementHeightAt(placement, at)) return;
    measurements.heights.set(cell.key, height);
    pendingMeasurements.current.set(at, height);
    setMeasurementRevision(revision => revision + 1);
  }, [cells, geometry, measurementGeometry, measurements, placement, presented]);
  // Publish a new snapshot when membership changes, even when the tracker reports exact pixel offsets.
  const lastViewport = useRef<ReturnType<PluginUiScrollActivityTracker['getWindow']>>(null);
  const heldRanges = useRef<readonly [number, number, number, number]>([0, -1, 0, -1]);
  const readRanges = useCallback(() => {
    if (presented) lastViewport.current = tracker.getWindow();
    const viewport = lastViewport.current;
    const heightAt = (at: number) => placementHeightAt(placement, at);
    const [first, last] = readPageRange(viewport, top ?? 0, sideBySide ? split : cells.length, orderedOffsetAt, heightAt);
    const [trailingFirst, trailingLast] = sideBySide
      ? readPageRange(viewport, top ?? 0, cells.length - split, at => orderedOffsetAt(split + at), at => heightAt(split + at))
      : [0, -1];
    const firstTrailing = split + trailingFirst;
    const lastTrailing = split + trailingLast;
    const ranges = heldRanges.current;
    if (first !== ranges[0] || last !== ranges[1] || firstTrailing !== ranges[2] || lastTrailing !== ranges[3]) {
      heldRanges.current = [first, last, firstTrailing, lastTrailing];
    }
    return heldRanges.current;
  }, [cells.length, orderedOffsetAt, placement, presented, sideBySide, split, top, tracker]);
  const [first, last, firstTrailing, lastTrailing] =
    useSyncExternalStore(presented ? tracker.subscribe : subscribeWhileHidden, readRanges, readRanges);
  const outsideWindow = useCallback((at: number) =>
    (at < first || at > last) && (at < firstTrailing || at > lastTrailing),
  [first, last, firstTrailing, lastTrailing]);
  const retainedPins = useMemo(() => {
    const pinned = new Set<number>();
    const pin = (key: string) => {
      const at = cellIndex.cellOfKey.get(key);
      if (at !== undefined && outsideWindow(at)) pinned.add(at);
    };
    retainedKeys?.forEach(pin);
    // Browser Tab enters at the logical endpoints, even after an independent scroll.
    if (Platform.OS === 'web' && rowTabs && cells.length > 0) {
      pin(cells[0]!.keys[0]!);
      pin(cells[cells.length - 1]!.keys[0]!);
    }
    return pinned;
  }, [cellIndex, cells, outsideWindow, retainedKeys, rowTabs]);
  // Moving focus within the window does not change the physically drawn cells.
  const readInteractionPin = (key: string | null) => {
    const at = key === null ? undefined : cellIndex.cellOfKey.get(key);
    return at !== undefined && outsideWindow(at) ? at : undefined;
  };
  const tabStopPin = readInteractionPin(tabStopKey);
  const focusedPin = readInteractionPin(orderedTab.focused);
  const requestedPin = readInteractionPin(orderedTab.requested);
  const presentedFocusPin = orderedColumns === undefined ? undefined : focusedPin;
  const presentedRevealPin = orderedColumns === undefined ? undefined : requestedPin;
  const heldPins = useRef<readonly number[]>([]);
  const pinnedCells = useMemo(() => {
    const pinned = new Set(retainedPins);
    if (tabStopPin !== undefined) pinned.add(tabStopPin);
    if (focusedPin !== undefined) pinned.add(focusedPin);
    if (requestedPin !== undefined) pinned.add(requestedPin);
    const next = [...pinned].sort((left, right) => left - right);
    const previous = heldPins.current;
    if (previous.length === next.length && previous.every((at, index) => at === next[index])) return previous;
    heldPins.current = next;
    return next;
  }, [focusedPin, requestedPin, retainedPins, tabStopPin]);
  const windowItems = useMemo(() => {
    if (onWindowItemsChange === undefined) return null;
    const items: Item[] = [];
    for (let at = first; at <= last; at += 1) items.push(...cells[at]!.items);
    for (let at = firstTrailing; at <= lastTrailing; at += 1) items.push(...cells[at]!.items);
    return items;
  }, [cells, first, last, firstTrailing, lastTrailing, onWindowItemsChange]);
  useLayoutEffect(() => {
    if (presented && windowItems !== null) onWindowItemsChange?.(windowItems);
  }, [onWindowItemsChange, presented, windowItems]);
  const content = useMemo(() => {
    const renderCell = (at: number) => {
      const cell = cells[at]!;
      return (
      <View key={cell.key} {...(rowTabs ? { dataSet: { collectionRow: cell.key } } : undefined)}
        style={cell.gap ? { paddingBottom: cell.gap } : undefined}
        onLayout={(event: HappierLayoutChangeEvent) => recordHeight(at, event.nativeEvent.layout.height)}>
        {cell.header && request.kind === 'sections'
          ? cell.part ? request.renderPartHeading?.(cell.sectionIndex!) ?? null : request.renderSectionHeader(cell.sectionIndex!)
          : geometry.directory === undefined ? (cell.items[0] === undefined ? null : request.renderItem(cell.items[0], cell.index, cell.sectionIndex))
          : <CatalogDirectory columns={cell.columns}
              columnGapPx={geometry.directory.columnGapPx} spanLoneRow={false}
              {...(geometry.directory.lineTestID === undefined ? {} : { lineTestID: geometry.directory.lineTestID })}
              rows={cell.items.map((item, inLine) => <Fragment key={cell.keys[inLine]}>{request.renderItem(item, cell.index + inLine, cell.sectionIndex)}</Fragment>)} />}
      </View>
      );
    };
    const spacer = (key: string, height: number) => (
      <View key={key} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ height, ...(flatDirectory === undefined ? {} : { width: '100%' }) }} />
    );

    const content: ReactNode[] = [];
    if (orderedColumns !== undefined) {
      // All cells are siblings in reading order, even when a membership change moves one across the split.
      const drawn = new Set(pinnedCells);
      for (let at = first; at <= last; at += 1) drawn.add(at);
      for (let at = firstTrailing; at <= lastTrailing; at += 1) drawn.add(at);
      for (const at of [...drawn].sort((left, right) => left - right)) {
        const cell = cells[at]!;
        const column: ViewStyle = !sideBySide ? { start: 0, end: 0 }
          : at < split ? { start: 0, end: '50%', marginEnd: orderedColumns.gap / 2 }
          : { start: '50%', end: 0, marginStart: orderedColumns.gap / 2 };
        content.push(
          <View key={cell.key} {...{ dataSet: { collectionRow: cell.key } }}
            style={{ ...column, position: 'absolute', top: orderedOffsetAt(at) }}
            onLayout={(event: HappierLayoutChangeEvent) => recordHeight(at, event.nativeEvent.layout.height)}>
            {request.renderItem(cell.items[0]!, cell.index, null,
              !outsideWindow(at) || at === presentedFocusPin || at === presentedRevealPin)}
          </View>,
        );
      }
      content.push(spacer('end', totalHeight));
    } else {
      const visit: number[] = [];
      if (first <= last) for (let segment = cellIndex.segmentOf[first]!; segment <= cellIndex.segmentOf[last]!; segment += 1) visit.push(segment);
      for (const at of pinnedCells) visit.push(cellIndex.segmentOf[at]!);
      // The ungrouped list's one sheet stays drawn: its bar and footer are not cells, so dropping it would move the page.
      if (request.kind === 'flat' && cellIndex.segments[0]?.unit != null) visit.push(0);
      const segments = [...new Set(visit)].sort((left, right) => left - right);
      let renderedEnd = 0;
      const gapTo = (key: string, offset: number) => {
        if (offset > renderedEnd) content.push(spacer(`gap:${key}`, offset - renderedEnd));
      };
      for (const segmentIndex of segments) {
        const segment = cellIndex.segments[segmentIndex]!;
        const lead = segment.start;
        if (segment.unit === null) {
          gapTo(cells[lead]!.key, placementOffsetAt(placement, lead));
          if (flatDirectory === undefined) {
            content.push(renderCell(lead));
          } else {
            const cell = cells[lead]!;
            cell.items.forEach((item, index) => {
              const key = cell.keys[index]!;
              content.push(
                <View key={key} style={{ width: `${100 / cell.columns}%`, minWidth: 0,
                  paddingHorizontal: halfColumnGap, paddingBottom: cell.gap }}
                  onLayout={(event: HappierLayoutChangeEvent) => recordHeight(lead, event.nativeEvent.layout.height, key)}>
                  {request.renderItem(item, cell.index + index, null)}
                </View>,
              );
            });
          }
          renderedEnd = placementOffsetAt(placement, lead) + placementHeightAt(placement, lead);
          continue;
        }
        // A sheet is drawn whenever any of its cells is near: its heading before it, and inside it the windowed cells
        // and their spacers, so the sheet's edges stay at its full extent.
        gapTo(segment.unit, placementOffsetAt(placement, lead));
        const sheetCells: ReactNode[] = [];
        const from = segment.inSheetFrom;
        if (from !== null) {
          const drawnInSheet: number[] = [];
          for (let at = Math.max(from, first); at <= Math.min(segment.end - 1, last); at += 1) drawnInSheet.push(at);
          for (const at of pinnedCells) if (at >= from && at < segment.end) drawnInSheet.push(at);
          drawnInSheet.sort((left, right) => left - right);
          let cursor = placementOffsetAt(placement, from);
          for (const at of drawnInSheet) {
            const cell = cells[at]!;
            if (!cell.inSheet) continue;
            const cellOffset = placementOffsetAt(placement, at);
            if (cellOffset > cursor) sheetCells.push(spacer(`gap:${cell.key}`, cellOffset - cursor));
            sheetCells.push(renderCell(at));
            cursor = cellOffset + placementHeightAt(placement, at);
          }
          const unitEnd = placementOffsetAt(placement, segment.end - 1) + placementHeightAt(placement, segment.end - 1);
          if (unitEnd > cursor) sheetCells.push(spacer('end', unitEnd - cursor));
        }
        const tail = segment.end - 1;
        content.push(
          <Fragment key={segment.unit}>
            {segment.outside.map(renderCell)}
            {from === null ? null
              : request.kind === 'flat' ? request.renderRows?.(sheetCells)
              : request.renderSectionRows?.(cells[from]!.sectionIndex!, sheetCells)}
          </Fragment>,
        );
        renderedEnd = placementOffsetAt(placement, tail) + placementHeightAt(placement, tail);
      }
      if (totalHeight > renderedEnd) content.push(spacer('end', totalHeight - renderedEnd));
    }
    return content;
  }, [cellIndex, cells, first, last, firstTrailing, lastTrailing, flatDirectory, geometry.directory, halfColumnGap,
    orderedColumns, orderedOffsetAt, outsideWindow, presentedFocusPin, presentedRevealPin, pinnedCells, placement, recordHeight, request,
    rowTabs, sideBySide, split, totalHeight]);
  // A flat list's own sheet (`renderRows`) holds its rows' collection element, beside the sheet's totals.
  const semantics = request.kind === 'flat' && request.renderRows !== undefined ? null : request;
  return (
    <View ref={root} onLayout={(event: HappierLayoutChangeEvent) => {
      if (orderedColumns !== undefined && geometry.width === null) {
        const measuredWidth = event.nativeEvent.layout.width;
        if (measuredWidth > 0) setLaidOutWidth(measuredWidth);
      }
      void measure();
    }}
      accessibilityRole={semantics?.accessibilityRole}
      // @ts-expect-error RN's role union omits RNW's standard listbox role.
      role={semantics?.role}
      aria-rowcount={semantics?.rowCount} aria-multiselectable={semantics?.multiSelectable}
      accessibilityCollection={semantics?.nativeCollection} accessibilityLabel={semantics?.accessibilityLabel}
      testID={request.testID} style={[request.style, request.contentContainerStyle,
        Platform.OS === 'web' && scroll?.claimPageScrollAnchor === undefined ? webKeyedAnchorStyle : undefined]}>
      {flatDirectory === undefined ? content
        : <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -halfColumnGap }}>{content}</View>}
      {request.endContent}
    </View>
  );
}
