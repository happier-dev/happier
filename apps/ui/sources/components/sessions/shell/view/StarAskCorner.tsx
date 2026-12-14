import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ComposerKeyboardFloatingInset, useComposerKeyboardLayoutContext } from '@/components/sessions/keyboardAvoidance';
import { ReportTranscriptCornerClearanceContext } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardContext';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useDeviceType } from '@/utils/platform/responsive';

/**
 * The compact card's width (lab `sp3Star`, `sp3Prompt`): one for both asks, so the Supporter prompt
 * reads as the star ask's sibling. A phone has no corner to spare: the card spans it, close to its edges.
 */
const CORNER_CARD_MAX_PX = 300;
const CORNER_INSET_PX = 24;
const PHONE_INSET_PX = 12;

/**
 * Pins a Star Ask card to the bottom-right corner of the surface it is placed in (the transcript
 * column, or the window for the developer preview), clear of the safe area, floating over it like a
 * toast. Only the card takes touches; the rest of the surface stays interactive.
 */
export function StarAskCorner(
  props: Readonly<{ children: React.ReactNode }>,
): React.ReactElement {
  const insets = useChromeSafeAreaInsets();
  const composerLayout = useComposerKeyboardLayoutContext();
  const reportClearance = React.useContext(ReportTranscriptCornerClearanceContext);
  const phone = useDeviceType() === 'phone';
  const inset = phone ? PHONE_INSET_PX : CORNER_INSET_PX;
  const bottom = inset + (composerLayout ? 0 : insets.bottom);
  const [height, setHeight] = React.useState(0);
  const onLayout = React.useCallback((event: LayoutChangeEvent) => setHeight(event.nativeEvent.layout.height), []);
  React.useLayoutEffect(() => {
    if (!reportClearance || height === 0) return undefined;
    reportClearance(bottom + height);
    return () => reportClearance(0);
  }, [bottom, height, reportClearance]);

  return (
    <ComposerKeyboardFloatingInset
      baseBottom={bottom}
      testID="star-ask-corner"
      onLayout={reportClearance ? onLayout : undefined}
      style={[
        styles.lane,
        {
          left: insets.left + inset,
          right: insets.right + inset,
        },
      ]}
    >
      <View
        pointerEvents="box-none"
        style={[styles.card, phone ? null : styles.corner]}
      >
        {props.children}
      </View>
    </ComposerKeyboardFloatingInset>
  );
}

const styles = StyleSheet.create(() => ({
  // The lane spans the surface between both insets so the card can shrink on a narrow one; it
  // passes every touch through and the card keeps to the right edge.
  lane: {
    position: 'absolute',
    alignItems: 'flex-end',
  },
  card: {
    width: '100%',
  },
  corner: {
    maxWidth: CORNER_CARD_MAX_PX,
  },
}));
