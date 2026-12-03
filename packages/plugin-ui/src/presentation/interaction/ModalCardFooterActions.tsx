import { useThemeSurfaceBinding } from '../themeSurfaceBinding.js';
import * as React from 'react';
import { StyleSheet, View } from 'react-native';

export type HappierModalCardFooterActionsProps = Readonly<{
  cancel?: React.ReactNode;
  note?: React.ReactNode;
  phoneSheet?: boolean;
  gap: number;
  children?: React.ReactNode;
}>;

/**
 * The footer's note: one line, or two short lines that stack (a cost over "Cancel any time"). Lines are each a whole
 * fact; a phone keeps them on one line, joined, so its actions keep their room.
 */
export type HappierModalCardFooterNote = string | readonly [string, string];

/** The note's drawn lines: a wide footer stacks a two-line note; a phone joins it into one line. */
export function resolveHappierModalCardFooterNoteLines(
  note: HappierModalCardFooterNote | null | undefined,
  compact: boolean,
): readonly string[] {
  if (note === null || note === undefined || note === '') return [];
  if (typeof note === 'string') return [note];
  const lines = note.filter((line) => line !== '');
  return compact && lines.length > 1 ? [lines.join(' · ')] : lines;
}

/** One short-form footer: quiet dismissal first, primary last; phone sheets keep only full-width actions. */
export function HappierModalCardFooterActions(props: HappierModalCardFooterActionsProps) {
  const surfaceBinding = useThemeSurfaceBinding({ surface: 'dialog', part: 'footer' });
  if (props.phoneSheet) {
    const actions = React.Children.toArray(props.children);
    // Two actions share one line: the quiet one keeps its own width and the primary takes the rest, so its full
    // label fits ("Create Worker and deploy", never "Create Worker and de…"). Three or more stack, each at full width
    // with the primary last (nearest the thumb), so no label clips to "Initialize rep…" at a phone width.
    const stacked = actions.length > 2;
    return <View {...{ dataSet: surfaceBinding.dataSet }} style={[stacked ? styles.phoneStack : styles.phoneRow, { gap: props.gap }, surfaceBinding.style]}>
      {actions.map((child, index) => <View key={index}
        style={stacked ? null : actions.length > 1 && index < actions.length - 1 ? styles.phoneQuietAction : styles.phoneAction}>{child}</View>)}
    </View>;
  }
  return <View {...{ dataSet: surfaceBinding.dataSet }} style={[styles.row, { gap: props.gap }, surfaceBinding.style]}>
    {props.cancel}
    <View style={styles.lead}>{props.note}</View>
    {props.children}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  lead: { flex: 1, minWidth: 0 },
  phoneRow: { flexDirection: 'row' },
  phoneStack: { flexDirection: 'column', alignItems: 'stretch' },
  phoneAction: { flex: 1 },
  phoneQuietAction: { flexShrink: 0 },
});
