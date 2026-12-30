import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

const styles = StyleSheet.create((theme) => ({
  // The selected tab's full height (the capsule's own padding is the gap to its rim) and a step narrower than
  // the tab, so it hugs the glyph round-ish (42 x 36 at regular, as in 0.2) rather than filling the slot as a
  // wide rounded rectangle. A subtle overlay of the foreground colour so it reads softly over the glass material.
  pill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: theme.space.s4,
    right: theme.space.s4,
    backgroundColor: theme.colors.text.primary,
    opacity: 0.05,
  },
  // A tab with its name is as wide as the name: the mark spans it, as it spans the tab's height.
  named: { left: 0, right: 0 },
}));

/**
 * The floating tab bars' one selection mark, drawn behind the selected tab's content: every bar of the glass
 * family (the phone tab bars, More standing for its open item, the remote viewer's keys) marks "on" with it.
 * `radius` is the tab bar metrics' `activePillRadius`, concentric with the capsule.
 */
export function TabBarSelectionPill(
  props: Readonly<{ radius: number; named?: boolean; testID?: string }>,
) {
  return (
    <View
      pointerEvents="none"
      testID={props.testID}
      style={[styles.pill, props.named ? styles.named : null, { borderRadius: props.radius }]}
    />
  );
}
