import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Platform, View, type ViewStyle } from 'react-native';
import { HappierResizeHandle } from '../layout/resize/HappierResizeHandle.js';
import { HappierPageBarFrameProvider } from '../layout/pageBarFrame.js';
import { useResizableListDetailGeometry, type HappierCollectionRailSizingProps } from './useResizableListDetailGeometry.js';

import type { HappierLayoutChangeEvent, HappierStyleProp } from '../portableTypes.js';
import {
  HappierCollectionDetailWidthContext,
  HappierCollectionLayoutContext,
  HappierListPaneContext,
  resolveHappierCollectionLayoutState,
} from './collectionLayout.js';
import {
  type HappierListDetailLayoutState,
} from './listDetailGeometry.js';

export type { HappierListDetailLayoutState } from './listDetailGeometry.js';

export type HappierListDetailLayoutProps = HappierCollectionRailSizingProps & Readonly<{
  labels?: Readonly<{ resize: string; resizeHint?: string; resizeValue?: (px: number) => string }>;
  /** Receives the same measured layout used by the panes; null before measurement. */
  list: ReactNode | ((layout: HappierListDetailLayoutState | null) => ReactNode);
  detail: ReactNode;
  /**
   * The page's own header (a Project band over its Environments) above both panes. Where the panes stack and the
   * detail is the page, the detail's header names it, so this one steps aside: one place names a page on a phone.
   * Pass `null` rather than leaving it out while it is only hidden, so the panes keep their hosts.
   */
  header?: ReactNode;
  /** Keep a route outlet mounted while no detail is selected. Defaults to detail != null. */
  detailActive?: boolean;
  /**
   * A quiet stand-in for the detail pane while nothing is selected. Where both
   * panes fit it holds the split, so the first selection fills a pane that is
   * already there instead of reflowing the list under the pointer. Where they
   * do not fit the list stays the page and this is not shown.
   */
  idleDetail?: ReactNode;
  /** Which pane remains visible when both panes cannot fit. Defaults to detail. */
  stackedPane?: 'list' | 'detail';
  /** Minimum readable pane widths, including the caller's own text scaling and insets. */
  minListWidth: number;
  minDetailWidth: number;
  /** Preferred share of available pane width, from zero to one, clamped by both minima. */
  preferredListRatio: number;
  gap?: number;
  testID?: string;
  listTestID?: string;
  detailTestID?: string;
  style?: HappierStyleProp;
  listStyle?: HappierStyleProp;
  detailStyle?: HappierStyleProp;
}>;

const fillStyle: ViewStyle = { flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden' };
const hiddenStyle: ViewStyle = { display: 'none' };
/** The detail's minimum, never more than the row that holds it. Only the browser can say so in one length. */
const detailFloor = (px: number): number => Platform.OS === 'web' ? `min(${px}px, 100%)` as unknown as number : px;
/** The divider's drawn width; the handle grows its own target to the pointer floor around it. */
const SEAM_HANDLE_WIDTH_PX = 10;

/**
 * Where the panes stack, the list comes back when the detail it pushed goes away (Back). The detail's focused
 * control is hidden or gone by then, so focus returns to the list entry that last held it (the one that opened the
 * detail) instead of falling to the document. Focus the person has already placed elsewhere stays where it is.
 */
function useStackedBackFocusReturn(listPaneRef: RefObject<View | null>, detailPaneRef: RefObject<View | null>, listVisible: boolean): void {
  const opener = useRef<HTMLElement | null>(null);
  const listWasHidden = useRef(!listVisible);
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return;
    const list = listPaneRef.current as unknown as HTMLElement | null;
    if (typeof list?.addEventListener !== 'function') return;
    const remember = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) opener.current = event.target;
    };
    list.addEventListener('focusin', remember);
    return () => list.removeEventListener('focusin', remember);
  }, [listPaneRef]);
  useLayoutEffect(() => {
    const returning = listWasHidden.current && listVisible;
    listWasHidden.current = !listVisible;
    if (Platform.OS !== 'web' || !returning) return;
    const entry = opener.current;
    const list = listPaneRef.current as unknown as HTMLElement | null;
    if (entry === null || typeof list?.contains !== 'function' || !list.contains(entry)) return;
    const active = entry.ownerDocument.activeElement;
    const detail = detailPaneRef.current as unknown as HTMLElement | null;
    if (active === null || active === entry.ownerDocument.body || detail?.contains(active) === true) entry.focus();
  }, [detailPaneRef, listPaneRef, listVisible]);
}

/**
 * The Collection's `split` geometry: a measured composition, not a selection or navigation owner.
 * Both pane hosts keep their identity across split/stacked transitions. Inactive content stays
 * mounted but has no layout, pointer target or accessibility presence.
 *
 * It is also the one owner of the Collection's layout mode: everything inside reads it through
 * `useHappierCollectionLayout`, in the same render that measured it.
 */
export function HappierListDetailLayout({
  list,
  detail,
  header,
  detailActive = detail != null,
  idleDetail,
  stackedPane = 'detail',
  minListWidth,
  minDetailWidth,
  preferredListRatio,
  gap = 0,
  testID,
  listTestID,
  detailTestID,
  style,
  listStyle,
  detailStyle,
  labels,
  ...sizing
}: HappierListDetailLayoutProps): ReactElement {
  const viewportRef = useRef<View>(null);
  const [availableWidth, setAvailableWidth] = useState<number | null>(null);
  // RNW's onLayout follows ResizeObserver. Read the same layout width before the first paint.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return;
    const width = (viewportRef.current as (View & Pick<HTMLElement, 'offsetWidth'>) | null)?.offsetWidth;
    if (width) setAvailableWidth(width);
  }, []);
  const onLayout = useCallback((event: HappierLayoutChangeEvent) => {
    setAvailableWidth(event.nativeEvent.layout.width);
  }, []);
  const { layout, resize } = useResizableListDetailGeometry({
    ...sizing, availableWidth, minListWidth, minDetailWidth, preferredListRatio, gap,
  });
  const idle = !detailActive && idleDetail !== undefined && idleDetail !== null && layout?.mode === 'split';
  const collectionLayout = useMemo(() => resolveHappierCollectionLayoutState(layout, detailActive || idle), [detailActive, idle, layout]);
  const split = (detailActive || idle) && layout?.mode === 'split' ? layout : null;
  const listVisible = !detailActive || split !== null || stackedPane === 'list';
  const detailVisible = idle || (detailActive && (split !== null || stackedPane === 'detail'));
  const detailIsPage = layout?.mode === 'stacked' && detailVisible && !listVisible;
  const pushes = layout?.mode === 'stacked';
  const listPane = useMemo(() => ({ pushes }), [pushes]);
  const listPaneRef = useRef<View>(null);
  const detailPaneRef = useRef<View>(null);
  useStackedBackFocusReturn(listPaneRef, detailPaneRef, listVisible);

  const panes = (
      <View {...(header === undefined ? { ref: viewportRef, testID, onLayout } : {})}
        style={[fillStyle, { flexDirection: 'row', gap }, header === undefined ? style : null]}>
        <View
          ref={listPaneRef}
          testID={listTestID}
          aria-hidden={!listVisible || undefined}
          accessibilityElementsHidden={!listVisible}
          importantForAccessibility={listVisible ? 'auto' : 'no-hide-descendants'}
          style={[fillStyle, listStyle, { flex: split?.listRatio ?? 1 }, !listVisible && hiddenStyle]}
        >
          {/* Each pane is the frame its own bottom bar floats over (a rail's selection bar stands under the rail). */}
          <HappierListPaneContext.Provider value={listPane}><HappierPageBarFrameProvider>
            {typeof list === 'function' ? list(layout) : list}
          </HappierPageBarFrameProvider></HappierListPaneContext.Provider>
        </View>
        {split && resize.canResize && labels && availableWidth !== null ? <HappierResizeHandle
          // It resizes the list's trailing edge and its target reaches past that seam over the detail, so it sits in this
          // row, outside the list pane's clip, and after the list in focus order.
          axis="x" edge="end" labels={{ label: labels.resize, hint: labels.resizeHint, value: labels.resizeValue }}
          testID={testID ? `${testID}-resize-handle` : undefined}
          interactionProps={Platform.OS === 'web' ? resize.webHandleProps : resize.panHandlers}
          accessibilityHandleProps={resize.accessibilityHandleProps}
          showIndicator={false}
          active={resize.dragging}
          style={{
            position: 'absolute', top: 0, bottom: 0, width: SEAM_HANDLE_WIDTH_PX, zIndex: 1000,
            left: (availableWidth - gap) * split.listRatio - SEAM_HANDLE_WIDTH_PX,
          }}
        /> : null}
        <View
          ref={detailPaneRef}
          testID={detailTestID}
          aria-hidden={!detailVisible || undefined}
          accessibilityElementsHidden={!detailVisible}
          importantForAccessibility={detailVisible ? 'auto' : 'no-hide-descendants'}
          // The browser lays out a narrower host before the panes are measured again. The list gives way then: a detail
          // squeezed below its minimum would wrap and move its rows under the pointer. A host narrower than that minimum (a
          // window made phone-sized) is the detail's whole width, or its trailing edge would be cut off.
          style={[fillStyle, detailStyle, split ? { flex: 1 - split.listRatio, minWidth: detailFloor(minDetailWidth) } : { flex: 1 }, !detailVisible && hiddenStyle]}
        >
          <HappierCollectionDetailWidthContext.Provider value={layout?.mode === 'split' ? layout.detailWidthPx : null}><HappierPageBarFrameProvider>
            {idle ? idleDetail : detail}
          </HappierPageBarFrameProvider></HappierCollectionDetailWidthContext.Provider>
        </View>
      </View>
  );
  return (
    <HappierCollectionLayoutContext.Provider value={collectionLayout}>
      {header === undefined ? panes : (
        // The header spans the panes' width, so the frame that holds both is the one measured.
        <View ref={viewportRef} testID={testID} onLayout={onLayout} style={[fillStyle, style]}>
          {detailIsPage ? null : header}
          {panes}
        </View>
      )}
    </HappierCollectionLayoutContext.Provider>
  );
}
