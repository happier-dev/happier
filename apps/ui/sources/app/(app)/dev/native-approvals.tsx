import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';

import {
  NativeApprovalSpecimen,
  type NativeApprovalSpecimenState,
} from '@/components/dev/approvals/NativeApprovalSpecimen';
import { ComposerStartFailureSpecimen } from '@/components/dev/sessions/ComposerStartFailureSpecimen';

const STATES: readonly NativeApprovalSpecimenState[] = [
  'two',
  'four',
  'six',
  'long',
  'shared',
  'child',
  'push',
  'script',
  'scriptUntold',
  'waiting',
  'waitingOffline',
  'taken',
  'refused',
  'asleep',
  'asleepStays',
  'answered',
];

/**
 * Dev-only: offered native approval choices, credential-free for visual QA. `surface=composer` mounts the real
 * composer with the request in its attention tray; otherwise the card alone, as the Inbox and transcript draw it.
 */
export default function NativeApprovalsDevScreen() {
  const params = useLocalSearchParams<{ state?: string; surface?: string }>();
  // A waiting message instead of a waiting answer: this route needs no account, the start failures' route does.
  if (params.state === 'olderTerminal') return <ComposerStartFailureSpecimen cause="olderTerminal" />;
  const state =
    STATES.find((candidate) => candidate === params.state) ?? 'four';
  const surface = params.surface === 'composer' ? 'composer' : 'card';
  return (
    <View style={styles.container} testID="dev-native-approvals-screen">
      <View style={[styles.column, surface === 'composer' ? styles.composerColumn : null]}>
        <NativeApprovalSpecimen state={state} surface={surface} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    justifyContent: 'flex-end',
    alignItems: 'center',
    padding: theme.space.s16,
    backgroundColor: theme.colors.background.canvas,
  },
  column: {
    width: '100%',
    maxWidth: 944,
  },
  // The composer sits in the transcript's reading column, as in a Session.
  composerColumn: {
    maxWidth: PAGE_LIST_METRICS.columnMaxWidthPx.reading,
  },
}));
