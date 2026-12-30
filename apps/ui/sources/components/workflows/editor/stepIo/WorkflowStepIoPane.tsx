import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { formatWorkflowProblemMessage } from '../../presentation/workflowProblemPresentation';

/** The heading every Step I/O column opens with: its name, what it holds, then the column's one control at the line's end. */
export function WorkflowStepIoPaneHeading(props: Readonly<{ title: string; note?: string; action?: React.ReactNode }>) {
  return (
    <View style={styles.headerRow}>
      <Text style={styles.headerTitle} numberOfLines={1}>{props.title}</Text>
      {props.note === undefined ? <View style={styles.headerRoom} /> : <Text style={styles.headerNote} numberOfLines={1}>{props.note}</Text>}
      {props.action ?? null}
    </View>
  );
}

/** A Step I/O column with nothing to list: its heading over one quiet line. */
export function WorkflowStepIoPaneNote(props: Readonly<{ title?: string; note: string; testID?: string }>) {
  return (
    <View testID={props.testID}>
      {props.title === undefined ? null : <WorkflowStepIoPaneHeading title={props.title} />}
      <View style={styles.note}><Text style={styles.noteText}>{props.note}</Text></View>
    </View>
  );
}

export function WorkflowStepIoReadFailure(props: Readonly<{ failure: unknown; retry: () => void }>) {
  return (
    <SurfaceStateCard
      kind="error"
      size="line"
      title={formatWorkflowProblemMessage(props.failure)}
      action={{ label: t('common.retry'), onPress: props.retry }}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    // The compact tab bar's height, so a column with a control and one without open on the same line.
    minHeight: theme.space.s24,
    marginHorizontal: theme.space.s16,
    marginTop: theme.space.s16,
    marginBottom: theme.space.s4,
  },
  headerTitle: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.primary,
    flexShrink: 0,
  },
  headerRoom: { flex: 1 },
  // The note gives way first.
  headerNote: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    flex: 1,
    minWidth: 0,
  },
  note: { paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s8 },
  noteText: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
