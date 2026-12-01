import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useReportSessionCockpitTranscriptBottomClearance } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';

/**
 * Where the selection bar sits beside a wide transcript: floating just above the composer stack, taking no height
 * (owner 06), so starting a selection never pushes the transcript or the composer. It does cover the transcript's
 * end, so it reports what it covers (its height and the gap to the composer) to the transcript clearance band: the
 * last message scrolls clear of it (owner 12-01 P2). On a phone the bar takes the tab bar's slot instead, leaving
 * this seat empty, so it covers and reports nothing. Only the bar takes pointer input; the empty band around it
 * passes presses through to the transcript.
 */
export function TranscriptSelectionToolbarSeat(
  props: Readonly<{ children: React.ReactNode }>,
) {
  const { theme } = useUnistyles();
  const report = useReportSessionCockpitTranscriptBottomClearance(true);
  const gap = theme.space.s8;
  const onLayout = React.useCallback((event: LayoutChangeEvent) => {
    const height = event.nativeEvent.layout.height;
    report(height > 0 ? height + gap : 0);
  }, [gap, report]);
  return (
    <View
      testID="transcript-selection-toolbar-seat"
      pointerEvents="box-none"
      onLayout={onLayout}
      style={[styles.seat, { marginBottom: gap }]}
    >
      {props.children}
    </View>
  );
}

const styles = StyleSheet.create({
  seat: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: '100%',
    alignItems: 'center',
    zIndex: 1,
  },
});
