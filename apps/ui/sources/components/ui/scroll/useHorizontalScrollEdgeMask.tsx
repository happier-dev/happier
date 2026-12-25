import * as React from 'react';
import {
  Platform,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { DEFAULT_SCROLL_EDGE_MASK_SIZE, resolveHappierBarEdgeMaskOptions, type HappierStyleProp } from '@happier-dev/plugin-ui/presentation';

import { HorizontalScrollEdgeMask } from './HorizontalScrollEdgeMask';
import { resolveHorizontalScrollEdgeMaskRamps, resolveHorizontalScrollEdgeMaskStyle, type ResolveHorizontalScrollEdgeMaskStyleOptions } from './resolveScrollEdgeMaskStyle';
import { useScrollEdgeFades } from './useScrollEdgeFades';

export type HorizontalScrollEdgeMaskBinding<Style extends StyleProp<ViewStyle> = StyleProp<ViewStyle>> = Readonly<{
  /** Replaces the scroller's own style: a wrapper that masks natively takes its place in the row. */
  scrollerStyle: Array<Style | ReturnType<typeof resolveHorizontalScrollEdgeMaskStyle> | undefined> | null;
  wrapScroller: (scroller: React.ReactElement) => React.ReactElement;
  onScroll: (event: Readonly<{ nativeEvent: unknown }>) => void;
  onViewportLayout: (event: LayoutChangeEvent) => void;
  onContentSizeChange: (width: number, height: number) => void;
  /** Recompute the shared item-edge geometry after a measured item's layout changes. */
  onItemsLayout: () => void;
}>;

const FADE_EDGES = { left: true, right: true } as const;

/**
 * A sideways-scrolling row's edge fade: the mask fades the row's own pixels at the edge that hides more, so a
 * cut-off item reads as more on every surface the row sits on (web: a CSS mask; native: `HorizontalScrollEdgeMask`).
 */
export function useHorizontalScrollEdgeMask<Style extends StyleProp<ViewStyle> & HappierStyleProp>(input: Readonly<{
  fadePx?: number;
  style?: Style;
  /** Keeps a retained or virtual scroller mounted when horizontal overflow changes on native. */
  keepNativeMaskMounted?: boolean;
  /** Content-coordinate item boxes, in visual order, for bars that keep a half-item peek or hide a sliver. */
  getItems?: () => readonly Readonly<{ x: number; width: number }>[];
}>): HorizontalScrollEdgeMaskBinding<Style> {
  const { fadePx = DEFAULT_SCROLL_EDGE_MASK_SIZE, style, getItems, keepNativeMaskMounted } = input;
  const fades = useScrollEdgeFades({ enabledEdges: FADE_EDGES, overflowThreshold: 4, edgeThreshold: 2 });
  const [nativeViewportWidth, setNativeViewportWidth] = React.useState(0);
  const viewport = React.useRef(0);
  const offset = React.useRef(0);
  const [clips, setClips] = React.useState<ResolveHorizontalScrollEdgeMaskStyleOptions>({});
  const onItemsLayout = React.useCallback(() => {
    if (!getItems) return;
    const next = resolveHappierBarEdgeMaskOptions({ items: getItems(), viewportWidth: viewport.current, scrollLeft: offset.current, fadeSize: fadePx });
    setClips(current => current.startClip?.clearUntilPx === next.startClip?.clearUntilPx
      && current.startClip?.solidFromPx === next.startClip?.solidFromPx
      && current.endClip?.solidUntilPx === next.endClip?.solidUntilPx
      && current.endClip?.clearFromPx === next.endClip?.clearFromPx ? current : next);
  }, [fadePx, getItems]);
  React.useEffect(onItemsLayout, [onItemsLayout]);
  const options = React.useMemo(() => ({ ...clips, fadeSize: fadePx }), [clips, fadePx]);
  const webMask = React.useMemo(
    () => (Platform.OS === 'web' ? resolveHorizontalScrollEdgeMaskStyle(fades.visibility, options) : null),
    [fades.visibility, options],
  );
  const nativeRamps = React.useMemo(
    () => (Platform.OS === 'web' ? null : resolveHorizontalScrollEdgeMaskRamps(fades.visibility, options)),
    [fades.visibility, options],
  );
  const { onViewportLayout } = fades;
  const onScroll = React.useCallback((event: Readonly<{ nativeEvent: unknown }>) => {
    // Native ScrollView owns this payload; portable hosts expose only its nativeEvent boundary.
    const nativeEvent = event.nativeEvent as NativeScrollEvent | undefined;
    offset.current = nativeEvent?.contentOffset?.x ?? offset.current;
    viewport.current = nativeEvent?.layoutMeasurement?.width ?? viewport.current;
    fades.onScroll(event);
    onItemsLayout();
  }, [fades.onScroll, onItemsLayout]);
  const onContentSizeChange = React.useCallback((width: number, height: number) => {
    fades.onContentSizeChange(width, height);
    onItemsLayout();
  }, [fades.onContentSizeChange, onItemsLayout]);
  const handleViewportLayout = React.useCallback((event: LayoutChangeEvent) => {
    viewport.current = event.nativeEvent.layout.width;
    onViewportLayout(event);
    onItemsLayout();
    if (Platform.OS !== 'web') setNativeViewportWidth(event.nativeEvent.layout.width);
  }, [onItemsLayout, onViewportLayout]);
  const maskedNatively = Platform.OS !== 'web' && (keepNativeMaskMounted || fades.canScrollX);
  return React.useMemo(() => ({
    scrollerStyle: maskedNatively ? null : [style, webMask],
    // The alpha shape stays solid until the row hides content at an edge.
    wrapScroller: (scroller: React.ReactElement) => (maskedNatively
      ? <HorizontalScrollEdgeMask ramps={nativeRamps} width={nativeViewportWidth} style={style}>{scroller}</HorizontalScrollEdgeMask>
      : scroller),
    onScroll,
    onViewportLayout: handleViewportLayout,
    onContentSizeChange,
    onItemsLayout,
  }), [handleViewportLayout, maskedNatively, nativeRamps, nativeViewportWidth, onContentSizeChange, onItemsLayout, onScroll, style, webMask]);
}
