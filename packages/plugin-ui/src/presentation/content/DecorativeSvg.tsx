import type { ReactNode } from 'react';
import { Platform } from 'react-native';
import { Svg } from 'react-native-svg';

import type { HappierStyleProp } from '../portableTypes.js';

type HappierDecorativeSvgProps = Readonly<{
  children?: ReactNode;
  width?: number | string;
  height?: number | string;
  viewBox?: string;
  preserveAspectRatio?: string;
  style?: HappierStyleProp;
  color?: string;
  opacity?: number | string;
  pointerEvents?: 'auto' | 'none' | 'box-none' | 'box-only';
  accessibilityLabel?: string;
  id?: string;
  testID?: string;
}>;

/** Decorative drawing ink; the caller presents its meaning through accessible text or controls. */
export function HappierDecorativeSvg(props: HappierDecorativeSvgProps) {
  // react-native-svg forwards native accessibility props verbatim to the web DOM.
  return <Svg {...props} aria-hidden {...(Platform.OS === 'web' ? {} : {
    accessible: false, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const,
  })} />;
}
