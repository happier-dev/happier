import { StyleSheet } from 'react-native-unistyles';

/**
 * The sentence's layout (lab round 1116c `.sv`, `.svl`): one clause per line, words and chips wrapping
 * like prose within it. The trigger owner's When lines and the view's own lines share it.
 */
export const workflowSentenceStyles = StyleSheet.create((theme) => ({
  sentence: {
    gap: theme.space.s8,
  },
  line: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s6,
    rowGap: theme.space.s8,
    minWidth: 0,
  },
  /** A line inside a `WorkflowSentenceUnit` gives way to the card's width, so a longer language wraps instead of leaving the card. */
  lineInUnit: {
    flexShrink: 1,
  },
  /** A clock time typed inside the sentence (`FieldTextInput` `presentation="inline"`): as wide as its five digits. */
  timeField: {
    width: 72,
  },
  /** A loop's, a lane's, a Group's or a failure handler's own steps indent under the step that owns them. */
  nested: (depth: number) => ({
    paddingStart: theme.space.s16 * depth,
  }),
}));
