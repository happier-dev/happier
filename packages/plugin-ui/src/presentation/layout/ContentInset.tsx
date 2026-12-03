import { createContext, type ReactNode } from 'react';
import { View } from 'react-native';

import type { HappierStyleProp } from '../portableTypes.js';
import { HappierColumnEdgeContext, useHappierColumnEdgePx } from './columnEdge.js';
import { HAPPIER_PAGE_METRICS } from './pageMetrics.js';

/** @internal The padding a pinned detail footer reaches back across to span its body. */
export const HappierContentInsetPaddingContext = createContext(0);

/** Text anatomy draws only the part of its edge the enclosing column has not already drawn. */
export function HappierContentInset(props: Readonly<{
  children?: ReactNode;
  inset?: boolean;
  style?: HappierStyleProp;
  testID?: string;
}>) {
  const columnEdgePx = useHappierColumnEdgePx();
  const edgePx = props.inset === false ? 0 : Math.max(columnEdgePx, HAPPIER_PAGE_METRICS.pageTextInsetPx);
  const paddingPx = props.inset === false ? 0 : edgePx - columnEdgePx;
  return (
    <View testID={props.testID} style={[{ paddingHorizontal: paddingPx }, props.style]}>
      <HappierColumnEdgeContext.Provider value={edgePx}>
        <HappierContentInsetPaddingContext.Provider value={paddingPx}>
          {props.children}
        </HappierContentInsetPaddingContext.Provider>
      </HappierColumnEdgeContext.Provider>
    </View>
  );
}
