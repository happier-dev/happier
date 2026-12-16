import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useHappierPageSection } from '@happier-dev/plugin-ui/presentation';

/**
 * The hairline between the rows of a cell grid in a page section (a machine's Vitals, a plan's limits). On a
 * card it runs edge to edge, as the card's own grid lines do. Laid flat on the page, the grid's box reaches into the
 * margin by the row inset (so hover and cell padding keep the text edge), and its line stops on the section's text
 * edges, where the section's title rule starts and ends (DESIGN.md: row dividers run from the text edge, R4-8).
 */
export function SectionGridRule(props: Readonly<{ testID?: string }>) {
  const section = useHappierPageSection();
  const insetPx = section?.framed === false ? section.rowInsetPx : 0;
  return (
    <View
      testID={props.testID}
      pointerEvents="none"
      style={[styles.rule, insetPx > 0 ? { marginHorizontal: insetPx } : null]}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  rule: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: theme.colors.border.subtle,
  },
}));
