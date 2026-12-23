import { createContext, useContext, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';

import { useHappierColumnEdgePx } from '../presentation/layout/columnEdge.js';
import { useOptionalPluginUiPresentationHost } from './context.js';

/** An enclosing plain list already stands on the place's edge: what is inside it adds nothing. */
const PlainListEdgeDrawnContext = createContext(false);

/**
 * What a plain List (or its loading rows) adds around itself so its text stands on the text edge of the place it is in
 * (a side pane's title). `ownInsetPx` is what its rows already draw; `null` where something else lays it out.
 */
export function usePlainListEdgeRemainderPx(ownInsetPx: number | null): number {
  const placeEdgePx = useOptionalPluginUiPresentationHost()?.usePlainListTextEdgePx?.();
  const columnEdgePx = useHappierColumnEdgePx();
  const drawn = useContext(PlainListEdgeDrawnContext);
  return ownInsetPx === null || placeEdgePx === undefined || drawn ? 0 : Math.max(0, placeEdgePx - columnEdgePx - ownInsetPx);
}

export function PlainListEdgeDrawn(props: Readonly<{ edgePx: number; children: ReactNode }>): ReactElement {
  const drawn = useContext(PlainListEdgeDrawnContext);
  return <PlainListEdgeDrawnContext.Provider value={drawn || props.edgePx > 0}>{props.children}</PlainListEdgeDrawnContext.Provider>;
}

/** The box of a body that has no element of its own to pad (loading rows). */
export function PlainListEdgeBox(props: Readonly<{ edgePx: number; children: ReactElement }>): ReactElement {
  return props.edgePx > 0 ? <View style={{ paddingHorizontal: props.edgePx }}>{props.children}</View> : props.children;
}
