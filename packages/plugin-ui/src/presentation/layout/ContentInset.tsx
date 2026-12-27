import { createContext, useMemo, type ReactNode } from 'react';
import { View } from 'react-native';

import type { HappierStyleProp } from '../portableTypes.js';
import { HappierColumnEdgeContext, useHappierColumnEdgePx } from './columnEdge.js';
import { HAPPIER_PAGE_METRICS } from './pageMetrics.js';
import { HappierPageSectionContext, useHappierPageSection } from './PageSection.js';

/** @internal The padding a pinned detail footer reaches back across to span its body. */
export const HappierContentInsetPaddingContext = createContext(0);

export function resolveHappierContentInsetEdgePx(columnEdgePx: number): number {
  return Math.max(columnEdgePx, HAPPIER_PAGE_METRICS.pageTextInsetPx);
}

/**
 * Text anatomy draws only the part of its edge the enclosing column has not already drawn. Among a page section's rows
 * (its card, or its rows laid flat, which reach into the margin) the section has placed the content instead: free
 * content takes the rows' own inset, once, so a form stands on the text edge of the rows around it.
 */
export function HappierContentInset(props: Readonly<{
  children?: ReactNode;
  inset?: boolean;
  style?: HappierStyleProp;
  testID?: string;
}>) {
  const columnEdgePx = useHappierColumnEdgePx();
  const section = useHappierPageSection();
  // `inset` is a pane or page body's own answer: a column of its own, never content among a section's rows.
  const amongRows = props.inset === undefined && section !== null && Boolean(section.framed || section.flushRows) && section.rowInsetPx > 0;
  const insetSection = useMemo(() => (amongRows && section ? { ...section, rowInsetPx: 0 } : section), [amongRows, section]);
  const edgePx = props.inset === false ? 0 : resolveHappierContentInsetEdgePx(columnEdgePx);
  const paddingPx = props.inset === false ? 0 : amongRows ? section.rowInsetPx : edgePx - columnEdgePx;
  const content = amongRows
    ? <HappierPageSectionContext.Provider value={insetSection}>{props.children}</HappierPageSectionContext.Provider>
    : props.children;
  return (
    <View testID={props.testID} style={[{ paddingHorizontal: paddingPx }, props.style]}>
      <HappierColumnEdgeContext.Provider value={edgePx}>
        <HappierContentInsetPaddingContext.Provider value={paddingPx}>
          {content}
        </HappierContentInsetPaddingContext.Provider>
      </HappierColumnEdgeContext.Provider>
    </View>
  );
}
