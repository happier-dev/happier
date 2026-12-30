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
  /**
   * A loop's, a lane's, a Group's or a failure handler's own steps stand under the step that owns them, along a rule
   * (lab workflow-canvas-v2 `.sx-l.nest`: the first rule 9 in, each further level a rule and its text inset deeper).
   */
  nested: (depth: number) => ({
    marginStart: 9 + (depth - 1) * 26,
    paddingStart: theme.space.s16,
    borderStartWidth: 2,
    borderStartColor: theme.colors.border.divider,
  }),
  /** The first of the workflow's end clauses stands a little apart from the steps before it. */
  endLead: {
    marginTop: theme.space.s8,
  },
}));
