import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollView } from 'react-native';
import { useOptionalPluginUiPresentationHost } from '../../presentationHost/context.js';
import type { HappierCollectionViewport } from './useCollection.js';

/** The physical ScrollView reports both saved offsets and the shared near-viewport window. */
export function useCollectionScrollView(
  active: boolean,
  trackWindow: boolean,
  viewport: HappierCollectionViewport,
  request: Readonly<{ offset: number }>,
) {
  const scroll = useRef<ScrollView | null>(null);
  const createTracker = useOptionalPluginUiPresentationHost()?.createScrollActivityTracker;
  const tracker = useMemo(() => trackWindow ? createTracker?.(scroll, false) ?? null : null, [createTracker, trackWindow]);
  useLayoutEffect(() => {
    if (active) scroll.current?.scrollTo({ y: request.offset, animated: false });
  }, [active, request]);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    tracker?.onScroll(event);
    viewport.offsetRef.current = event.nativeEvent.contentOffset.y;
  }, [tracker, viewport]);
  return { scroll, tracker, onScroll };
}
