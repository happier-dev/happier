import { useThemeSurfaceBinding } from '../themeSurfaceBinding.js';
import * as React from 'react';
import { StyleSheet, View } from 'react-native';

export type HappierModalCardFooterActionsProps = Readonly<{
  cancel?: React.ReactNode;
  note?: React.ReactNode;
  phoneSheet?: boolean;
  preservePhoneActionOrder?: boolean;
  /** A phone sheet leaves `cancel` to its head's X. This keeps it in the footer too: left of the one main action, or last under several. */
  phoneCancel?: boolean;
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

/** One footer action as the footer counts it: the node and the stable key its row slot carries. */
export type HappierModalCardFooterAction = Readonly<{ key: string; action: React.ReactNode }>;

/**
 * The footer's actions one by one. This is the single decision of what counts as one action: a Fragment a caller groups
 * actions in is no action of its own, so grouped and separately supplied actions are counted, ordered and shrunk
 * identically (`Children.toArray` alone leaves a Fragment as one item). Keys are composed through nested Fragments.
 */
export function flattenHappierModalCardFooterActions(node: React.ReactNode, keyPrefix = ''): readonly HappierModalCardFooterAction[] {
  return React.Children.toArray(node).flatMap((child, index) => {
    const key = `${keyPrefix}${React.isValidElement(child) && child.key !== null ? child.key : index}`;
    return React.isValidElement<{ children?: React.ReactNode }>(child) && child.type === React.Fragment
      ? flattenHappierModalCardFooterActions(child.props.children, `${key}/`)
      : [{ key, action: child }];
  });
}

/** One short-form footer: quiet dismissal first, primary last; phone sheets keep only full-width actions. */
export function HappierModalCardFooterActions(props: HappierModalCardFooterActionsProps) {
  const surfaceBinding = useThemeSurfaceBinding({ surface: 'dialog', part: 'footer' });
  return <FooterActionsLayout {...props} surfaceBinding={surfaceBinding}
    actions={flattenHappierModalCardFooterActions(props.children)} />;
}

/** Shared footer geometry for dialogs and Approval decision bars. */
export function FooterActionsLayout(props: Omit<HappierModalCardFooterActionsProps, 'children'> & Readonly<{
  actions: readonly HappierModalCardFooterAction[];
  surfaceBinding?: ReturnType<typeof useThemeSurfaceBinding>;
  wrapping?: 'fit' | 'fillPair' | 'fillLast' | 'fillRow';
  testID?: string;
}>) {
  const { actions, surfaceBinding, testID, gap } = props;
  if (props.phoneSheet) {
    // Phone pairs normally put the primary first. A result sheet can keep its declared reading order.
    const stacked = actions.length > 1;
    const cancel = props.phoneCancel && props.cancel ? [{ key: 'cancel', action: props.cancel }] : [];
    // Side by side while both fit whole; otherwise the main action stands above Cancel.
    if (cancel.length > 0 && actions.length === 1) return <View testID={testID} {...{ dataSet: surfaceBinding?.dataSet }}
      style={[styles.row, styles.wrappingPair, { gap }, surfaceBinding?.style]}>
      {[...cancel, ...actions].map(({ key, action }) => <View key={key} style={styles.fillPairAction}>{action}</View>)}
    </View>;
    const ordered = [...(actions.length === 2 && !props.preservePhoneActionOrder ? [...actions].reverse() : actions), ...cancel];
    return <View testID={testID} {...{ dataSet: surfaceBinding?.dataSet }}
      style={[stacked ? styles.phoneStack : styles.phoneRow, { gap }, surfaceBinding?.style]}>
      {ordered.map(({ key, action }) => <View key={key}
        style={stacked ? null : styles.phoneAction}>{action}</View>)}
    </View>;
  }
  const fillLast = props.wrapping === 'fillLast' && actions.length === 2;
  const fillPair = fillLast || props.wrapping === 'fillPair' && actions.length === 2;
  return <View testID={testID} {...{ dataSet: surfaceBinding?.dataSet }}
    style={[styles.row, fillPair ? styles.wrappingPair : props.wrapping && styles.wrappingRow, { gap }, surfaceBinding?.style]}>
    {props.note != null || !props.wrapping ? <View style={styles.lead}>{props.note}</View> : null}
    {props.cancel ? <View style={styles.fixedAction}>{props.cancel}</View> : null}
    {actions.map(({ key, action }, index) => (
      <View key={key} style={(fillPair && !(fillLast && index === 0)) || props.wrapping === 'fillRow' ? styles.fillPairAction : props.wrapping ? styles.wrappingAction
        : index === actions.length - 1 ? styles.primaryAction : styles.fixedAction}>{action}</View>
    ))}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end' },
  wrappingRow: { flexWrap: 'wrap' },
  // Keep the primary trailing when the pair fits, and above its partner when it wraps.
  wrappingPair: { flexWrap: 'wrap-reverse' },
  wrappingAction: { minWidth: 0, maxWidth: '100%' },
  fillPairAction: { flexGrow: 1, flexShrink: 0, maxWidth: '100%' },
  lead: { flex: 1, minWidth: 0 },
  fixedAction: { flexShrink: 0 },
  primaryAction: { flexShrink: 1, minWidth: 0 },
  phoneRow: { flexDirection: 'row' },
  phoneStack: { flexDirection: 'column', alignItems: 'stretch' },
  phoneAction: { flex: 1 },
});
