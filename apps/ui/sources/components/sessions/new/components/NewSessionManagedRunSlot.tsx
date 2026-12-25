import * as React from 'react';
import { View } from 'react-native';

import {
  ManagedRunTranscriptSurface,
  type ManagedRunPresentation,
} from '@/components/sessions/pending/ManagedRunTranscriptSurface';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { resolveInboxItemPageRoute } from '@/components/inbox/inboxItemFocus';
import { useDeviceType } from '@/utils/platform/responsive';

/**
 * The one-off machine a draft is creating, in its composer's status region (owner ruling 2026-12-05; the composer's
 * `statusCard` places it under the status row, a standard gap above the input): the same run surface a Session's
 * transcript draws, so the draft and its progress read as one thing.
 */
export function NewSessionManagedRunSlot(
  props: Readonly<{
    presentation: ManagedRunPresentation | null | undefined;
    /** The composer's Send, for a Retry that sends the draft as it is now. */
    onSend?: () => void;
  }>,
) {
  const phone = useDeviceType() === 'phone';
  const router = useRouter();
  if (!props.presentation) return null;
  const opens = props.presentation.kind === 'run' ? props.presentation.opensMachine : undefined;
  const presentation = props.presentation.kind === 'run' && props.presentation.retrySends
    ? { ...props.presentation, onRetry: props.onSend }
    : props.presentation.kind === 'run' && opens ? { ...props.presentation, onOpenMachine: () => router.push(resolveInboxItemPageRoute({
      kind: 'managed_machine', serverId: opens.serverId, id: opens.managedId }) as never) } : props.presentation;
  return (
    <View testID="new-session-managed-run">
      <ManagedRunTranscriptSurface
        presentation={presentation}
        phone={phone}
      />
    </View>
  );
}
