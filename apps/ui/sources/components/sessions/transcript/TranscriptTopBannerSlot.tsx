import * as React from 'react';
import { View } from 'react-native';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { TRANSCRIPT_TOP_GUTTER_PX } from '@/components/sessions/transcript/_constants';

/** History takes space in the measured list header. Only the pinned plan step floats. */
export function TranscriptTopBannerSlot(
  props: Readonly<{ testID: string; children: React.ReactNode; inList?: boolean; onHeightChange?: (height: number) => void }>,
) {
  const { onHeightChange } = props;
  React.useLayoutEffect(() => () => onHeightChange?.(0), [onHeightChange]);
  return (
    <View
      testID={props.testID}
      // `box-none` so the banner stays pressable while the surrounding overlay area
      // keeps passing scroll gestures through to the list underneath.
      pointerEvents="box-none"
      style={props.inList ? LIST_STYLE : SLOT_STYLE}
      onLayout={onHeightChange ? event => onHeightChange(event.nativeEvent.layout.height) : undefined}
    >
      <View style={BANNER_STYLE}>{props.children}</View>
    </View>
  );
}

const LIST_STYLE = {
  alignItems: 'center',
  paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx,
  paddingBottom: TRANSCRIPT_TOP_GUTTER_PX,
} as const;

const SLOT_STYLE = {
  alignItems: 'center',
  left: 0,
  paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx,
  position: 'absolute',
  right: 0,
  top: TRANSCRIPT_TOP_GUTTER_PX,
  zIndex: 2,
} as const;

const BANNER_STYLE = { width: '100%', maxWidth: 560 } as const;
