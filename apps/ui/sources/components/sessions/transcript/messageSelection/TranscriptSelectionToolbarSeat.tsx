import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useReportSessionCockpitTranscriptBottomClearance } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';

/**
 * Where the selection bar sits beside the transcript at every width: floating just above the composer stack, taking
 * no height (owner 06, 12-02), so starting a selection moves neither the transcript nor the composer. It covers the
 * transcript's end, so it reports what it covers (its height and the gap to the composer) to the transcript clearance
 * band, which the list keeps as end room: a short scroll brings the last message clear of it and no row moves. A
 * phone's collapsed bar takes the tab bar's slot instead, leaving this seat empty, so it covers and reports nothing.
 * Only the bar takes pointer input; the empty band around it passes presses through to the transcript.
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
