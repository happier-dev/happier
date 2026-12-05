import * as React from 'react';
import { View } from 'react-native';

import {
  ManagedRunTranscriptSurface,
  type ManagedRunPresentation,
} from '@/components/sessions/pending/ManagedRunTranscriptSurface';
import { useDeviceType } from '@/utils/platform/responsive';

/**
 * The one-off machine a draft is creating, in its composer's status region (owner ruling 2026-12-05; the composer's
 * `statusCard` places it under the status row, a standard gap above the input): the same run surface a Session's
 * transcript draws, so the draft and its progress read as one thing.
 */
export function NewSessionManagedRunSlot(
  props: Readonly<{ presentation: ManagedRunPresentation | null | undefined }>,
) {
  const phone = useDeviceType() === 'phone';
  if (!props.presentation) return null;
  return (
    <View testID="new-session-managed-run">
      <ManagedRunTranscriptSurface
        presentation={props.presentation}
        phone={phone}
      />
    </View>
  );
}
