import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
  ManagedRunTranscriptSurface,
  type ManagedRunPresentation,
} from '@/components/sessions/pending/ManagedRunTranscriptSurface';
import { useDeviceType } from '@/utils/platform/responsive';

/**
 * The one-off machine a draft is creating, directly above its composer (owner ruling 2026-12-05): the same run
 * surface a Session's transcript draws, in the composer column, so the draft and its progress read as one thing.
 */
export function NewSessionManagedRunSlot(
  props: Readonly<{ presentation: ManagedRunPresentation | null | undefined }>,
) {
  const phone = useDeviceType() === 'phone';
  if (!props.presentation) return null;
  return (
    <View style={styles.slot} testID="new-session-managed-run">
      <ManagedRunTranscriptSurface
        presentation={props.presentation}
        phone={phone}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  slot: {
    paddingBottom: theme.space.s8,
  },
}));
